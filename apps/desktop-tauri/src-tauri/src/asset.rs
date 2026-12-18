use percent_encoding::percent_decode_str;
use serde_json::Value;
use std::{
    fs,
    path::{Path, PathBuf},
    sync::{Arc, RwLock},
};
use tauri::http::{Response, StatusCode};

pub type SharedScope = Arc<RwLock<AssetScope>>;

#[derive(Default)]
pub struct AssetScope {
    workspace: Option<PathBuf>,
    blobs_dir: Option<PathBuf>,
}

impl AssetScope {
    pub(super) fn workspace(&self) -> Option<&Path> {
        self.workspace.as_deref()
    }

    pub fn from_daemon(value: &Value) -> Self {
        let root = |key: &str| {
            let path = value[key]
                .as_str()
                .map(Path::new)
                .filter(|p| p.is_absolute())?;
            fs::canonicalize(path).ok().filter(|p| p.is_dir())
        };
        Self {
            workspace: root("workspace"),
            blobs_dir: root("blobsDir").filter(|p| p.to_string_lossy().ends_with(".blobs")),
        }
    }
}

#[derive(Debug, thiserror::Error)]
#[error("资源访问被拒绝")]
pub struct AssetError;

#[cfg(windows)]
pub fn local_disk(path: &Path) -> bool {
    use std::path::{Component, Prefix};
    matches!(path.components().next(), Some(Component::Prefix(p))
        if matches!(p.kind(), Prefix::Disk(_) | Prefix::VerbatimDisk(_)))
}

pub fn resolve_scoped_asset_path(
    scope: &AssetScope,
    request_uri: &str,
) -> Result<PathBuf, AssetError> {
    let roots = [scope.workspace.as_ref(), scope.blobs_dir.as_ref()];
    if roots == [None, None] {
        return Err(AssetError);
    }
    // URL parsers normalize dot segments before we can reject them.
    let encoded = request_uri
        .strip_prefix("sv-asset://localhost/")
        .or_else(|| request_uri.strip_prefix("https://sv-asset.localhost/"))
        .ok_or(AssetError)?;
    let decoded = percent_decode_str(encoded)
        .decode_utf8()
        .map_err(|_| AssetError)?;
    if decoded.split(['/', '\\']).any(|part| part == "..") {
        return Err(AssetError);
    }
    let mut path = PathBuf::from(decoded.as_ref());
    #[cfg(windows)]
    if decoded.starts_with('/') && decoded.as_bytes().get(2) == Some(&b':') {
        path = PathBuf::from(&decoded[1..]);
    }
    if path.is_relative() {
        path = scope.workspace.as_ref().ok_or(AssetError)?.join(path);
    }
    #[cfg(windows)]
    if !local_disk(&path) {
        return Err(AssetError);
    }
    let path = fs::canonicalize(path).map_err(|_| AssetError)?;
    if roots
        .into_iter()
        .flatten()
        .any(|root| path.starts_with(root))
        && path.is_file()
    {
        Ok(path)
    } else {
        Err(AssetError)
    }
}

pub fn serve(scope: &AssetScope, uri: &str) -> Response<Vec<u8>> {
    let response = Response::builder()
        .header("X-Content-Type-Options", "nosniff")
        .header("Cache-Control", "no-store")
        .header("Content-Security-Policy", "default-src 'none'; sandbox");
    let Ok(path) = resolve_scoped_asset_path(scope, uri) else {
        return response
            .status(StatusCode::FORBIDDEN)
            .body(Vec::new())
            .unwrap();
    };
    let ext = path.extension().unwrap_or_default().to_string_lossy();
    let mime = match ext.to_ascii_lowercase().as_str() {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "avif" => "image/avif",
        _ => "application/octet-stream",
    };
    match fs::read(path) {
        Ok(bytes) => response.header("Content-Type", mime).body(bytes),
        Err(_) => response.status(StatusCode::NOT_FOUND).body(Vec::new()),
    }
    .unwrap()
}

#[cfg(test)]
mod tests {
    use super::*;
    use percent_encoding::{utf8_percent_encode, NON_ALPHANUMERIC};
    use serde_json::json;

    #[test]
    fn scoped_assets() {
        let temp = tempfile::tempdir().unwrap();
        let ws = temp.path().join("work");
        let blobs = temp.path().join("session.blobs");
        let outside = temp.path().join("work-other.png");
        let uri = |p: &Path| {
            format!(
                "sv-asset://localhost/{}",
                utf8_percent_encode(p.to_str().unwrap(), NON_ALPHANUMERIC)
            )
        };
        for dir in [&ws, &blobs] {
            fs::create_dir(dir).unwrap();
            fs::write(dir.join("星 舟.png"), b"image").unwrap();
        }
        fs::write(&outside, b"private").unwrap();
        let scope = AssetScope::from_daemon(&json!({"workspace": ws, "blobsDir": blobs}));
        for dir in [&ws, &blobs] {
            let mac = uri(&dir.join("星 舟.png"));
            let win = mac.replace("sv-asset://localhost/", "https://sv-asset.localhost/");
            for url in [mac, win] {
                let response = serve(&scope, &url);
                assert_eq!(response.status(), 200);
                assert_eq!(response.body(), b"image");
                assert_eq!(response.headers()["Content-Type"], "image/png");
                assert_eq!(response.headers()["Cache-Control"], "no-store");
                assert_eq!(response.headers()["X-Content-Type-Options"], "nosniff");
                assert_eq!(serve(&AssetScope::default(), &url).status(), 403);
            }
        }
        for url in [
            uri(&outside),
            uri(&ws.join("../work/星 舟.png")),
            "sv-asset://localhost/..%5Cwork%5Cfoo".into(),
            "sv-asset://remote/foo".into(),
        ] {
            assert_eq!(serve(&scope, &url).status(), 403);
        }
        let link = ws.join("link.png");
        #[cfg(unix)]
        std::os::unix::fs::symlink(&outside, &link).unwrap();
        #[cfg(windows)]
        std::os::windows::fs::symlink_file(&outside, &link).unwrap();
        assert_eq!(serve(&scope, &uri(&link)).status(), 403);
    }
}
