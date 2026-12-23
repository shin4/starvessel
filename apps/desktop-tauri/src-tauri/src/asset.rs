use serde_json::Value;
use std::{
    fs,
    path::{Path, PathBuf},
    sync::{Arc, RwLock},
};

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

#[cfg(windows)]
pub fn local_disk(path: &Path) -> bool {
    use std::path::{Component, Prefix};
    matches!(path.components().next(), Some(Component::Prefix(p))
        if matches!(p.kind(), Prefix::Disk(_) | Prefix::VerbatimDisk(_)))
}

// A Markdown image can only select an existing file in the file manager.
// No URL protocol, MIME detection or file bytes cross into the WebView.
impl AssetScope {
    pub fn resolve_file(&self, raw: &str) -> Option<PathBuf> {
        if raw.split(['/', '\\']).any(|part| part == "..") {
            return None;
        }
        let mut path = PathBuf::from(raw);
        if path.is_relative() {
            path = self.workspace.as_ref()?.join(path);
        }
        #[cfg(windows)]
        if !local_disk(&path) {
            return None;
        }
        let path = fs::canonicalize(path).ok()?;
        #[cfg(windows)]
        if !local_disk(&path) {
            return None;
        }
        let allowed = [&self.workspace, &self.blobs_dir]
            .into_iter()
            .flatten()
            .any(|root| path.starts_with(root));
        (allowed && path.is_file()).then_some(path)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn scoped_assets() {
        let temp = tempfile::tempdir().unwrap();
        let ws = temp.path().join("work");
        let blobs = temp.path().join("session.blobs");
        let outside = temp.path().join("work-other.png");
        for dir in [&ws, &blobs] {
            fs::create_dir(dir).unwrap();
            fs::write(dir.join("星 舟.png"), b"image").unwrap();
        }
        fs::write(&outside, b"private").unwrap();
        let scope = AssetScope::from_daemon(&json!({"workspace": ws, "blobsDir": blobs}));
        for dir in [&ws, &blobs] {
            let image = dir.join("星 舟.png");
            let path = image.to_str().unwrap();
            assert_eq!(
                scope.resolve_file(path),
                Some(image.canonicalize().unwrap())
            );
            assert_eq!(AssetScope::default().resolve_file(path), None);
        }
        assert_eq!(
            scope.resolve_file("星 舟.png"),
            Some(ws.join("星 舟.png").canonicalize().unwrap())
        );
        for path in [
            outside.to_str().unwrap(),
            "../work/星 舟.png",
            r"..\work\星 舟.png",
            ".",
        ] {
            assert_eq!(scope.resolve_file(path), None);
        }
        let link = ws.join("link.png");
        #[cfg(unix)]
        std::os::unix::fs::symlink(&outside, &link).unwrap();
        #[cfg(windows)]
        std::os::windows::fs::symlink_file(&outside, &link).unwrap();
        assert_eq!(scope.resolve_file("link.png"), None);
    }
}
