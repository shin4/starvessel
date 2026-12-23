use crate::{asset::SharedScope, daemon::DaemonBridge};
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::path::{Path, PathBuf};
use tauri::{AppHandle, State};
use tauri_plugin_dialog::DialogExt;
use tokio::{process::Command, sync::oneshot};
use url::Url;

fn validate_external_url(raw: &str) -> Result<String, String> {
    let invalid = "仅允许打开带有主机名的 HTTP 或 HTTPS 链接";
    let (_, rest) = raw.split_once("://").ok_or(invalid)?;
    if rest.starts_with(['/', '\\']) || raw.chars().any(char::is_control) {
        return Err(invalid.into());
    }
    let url = Url::parse(raw).map_err(|_| invalid)?;
    if !matches!(url.scheme(), "http" | "https") || !url.has_host() {
        return Err(invalid.into());
    }
    Ok(url.into())
}

#[tauri::command]
pub async fn host_pick_folder(app: AppHandle) -> Option<String> {
    let (tx, rx) = oneshot::channel();
    app.dialog().file().pick_folder(move |folder| {
        let _ = tx.send(folder);
    });
    let path = rx.await.ok()??.into_path().ok()?;
    path.into_os_string().into_string().ok()
}

#[tauri::command]
pub async fn host_open_external(url: String) -> Result<(), String> {
    let url = validate_external_url(&url)?;
    #[cfg(target_os = "macos")]
    let mut command = Command::new("/usr/bin/open");
    #[cfg(windows)]
    let mut command = {
        let mut cmd = Command::new("rundll32.exe");
        cmd.arg("url.dll,FileProtocolHandler");
        cmd
    };
    #[cfg(target_os = "linux")]
    let mut command = Command::new("xdg-open");
    command
        .arg(url)
        .spawn()
        .map(|_| ())
        .map_err(|e| e.to_string())
}

fn resolve_reveal_path(
    raw: &str,
    workspace: Option<&Path>,
    home: Option<&Path>,
) -> Result<PathBuf, String> {
    if raw.is_empty() {
        return Err("本地路径不能为空".into());
    }
    let path = Path::new(raw);
    let (path, root) = if let Ok(rest) = path.strip_prefix("~") {
        let home = home
            .filter(|p| p.is_absolute())
            .ok_or("无法确定用户主目录")?;
        (home.join(rest), None)
    } else if path.has_root() {
        (path.to_owned(), None)
    } else {
        let root = workspace.ok_or("当前未打开工作区，无法定位相对路径")?;
        (root.join(path), Some(root))
    };
    #[cfg(windows)]
    if !path.is_absolute() || !crate::asset::local_disk(&path) {
        return Err("仅支持本地路径".into());
    }
    let path = path.canonicalize().map_err(|_| "找不到本地路径")?;
    #[cfg(windows)]
    if !crate::asset::local_disk(&path) {
        return Err("仅支持本地路径".into());
    }
    if root.is_some_and(|root| !path.starts_with(root)) {
        return Err("相对路径超出当前工作区".into());
    }
    Ok(path)
}

#[cfg(any(windows, test))]
fn explorer_select_arg(path: &Path) -> Result<String, String> {
    let path = path.to_str().ok_or("本地路径编码无效")?;
    if path.contains('"') || path.chars().any(char::is_control) {
        return Err("本地路径包含无效字符".into());
    }
    let path = path.strip_prefix(r"\\?\").unwrap_or(path);
    Ok(format!(r#"/select,"{path}""#))
}

#[tauri::command]
pub async fn host_reveal_path(
    scope: State<'_, SharedScope>,
    path: String,
    scoped: Option<bool>,
) -> Result<(), String> {
    let scope = scope.read().map_err(|_| "无法读取当前工作区")?;
    let path = if scoped.unwrap_or(false) {
        scope.resolve_file(&path).ok_or("找不到文件或路径越界")?
    } else {
        let home =
            std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" }).map(PathBuf::from);
        resolve_reveal_path(&path, scope.workspace(), home.as_deref())?
    };
    drop(scope);
    #[cfg(target_os = "macos")]
    let result = Command::new("/usr/bin/open").arg("-R").arg(path).spawn();
    #[cfg(windows)]
    let result = Command::new("explorer.exe")
        .raw_arg(explorer_select_arg(&path)?)
        .spawn();
    #[cfg(target_os = "linux")]
    let result = Command::new("xdg-open")
        .arg(path.parent().unwrap_or(&path))
        .spawn();
    result.map(|_| ()).map_err(|e| e.to_string())
}

#[derive(Deserialize, Serialize)]
pub struct KeychainStatus {
    configured: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    hint: Option<String>,
}

#[tauri::command]
pub async fn host_keychain_status(
    bridge: State<'_, DaemonBridge>,
    provider: String,
) -> Result<KeychainStatus, String> {
    let status = bridge
        .rpc(json!({"kind": "keychain_status", "provider": provider}))
        .await
        .map_err(|_| "无法查询钥匙串")?;
    serde_json::from_value(status).map_err(|_| "钥匙串状态无效".into())
}

fn validate_allowed_host(raw: &str) -> Result<String, String> {
    let invalid = "授权主机名或端口无效";
    if raw.is_empty()
        || raw.contains(['/', '\\', '?', '#', '@', '%'])
        || raw.chars().any(|c| c.is_whitespace() || c.is_control())
    {
        return Err(invalid.into());
    }
    // A closing bracket terminates a bare IPv6 literal. Otherwise the last colon
    // separates an explicit port, including the default HTTP or HTTPS port.
    let (host, port) = match raw.rsplit_once(':') {
        Some((host, port)) if !raw.ends_with(']') => {
            if !port.bytes().all(|b| b.is_ascii_digit()) {
                return Err(invalid.into());
            }
            let port = port.parse::<std::num::NonZeroU16>().map_err(|_| invalid)?;
            (host, Some(port))
        }
        _ => (raw, None),
    };
    let host = url::Host::parse(host).map_err(|_| invalid)?;
    Ok(match port {
        Some(port) => format!("{host}:{port}"),
        None => host.to_string(),
    })
}

#[tauri::command]
pub async fn host_keychain_set(
    bridge: State<'_, DaemonBridge>,
    provider: String,
    api_key: String,
    allowed_host: String,
) -> Result<(), String> {
    let allowed_host = validate_allowed_host(&allowed_host)?;
    bridge
        .rpc(json!({
            "kind": "keychain_set", "provider": provider,
            "api_key": api_key, "allowed_host": allowed_host
        }))
        .await
        .map(|_| ())
        .map_err(|_| "钥匙串保存失败".into())
}

#[tauri::command]
pub async fn host_keychain_delete(
    bridge: State<'_, DaemonBridge>,
    provider: String,
) -> Result<(), String> {
    bridge
        .rpc(json!({"kind": "keychain_delete", "provider": provider}))
        .await
        .map(|_| ())
        .map_err(|_| "钥匙串删除失败".into())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::asset::AssetScope;
    use std::fs;

    #[test]
    fn reveal_relative_to_daemon_workspace() {
        let temp = tempfile::tempdir().unwrap();
        let workspace = temp.path().join("work");
        fs::create_dir_all(workspace.join("src")).unwrap();
        let file = workspace.join("src/auth.rs");
        fs::write(&file, b"").unwrap();
        let scope = AssetScope::from_daemon(&json!({"workspace": workspace}));
        assert_eq!(
            resolve_reveal_path("src/auth.rs", scope.workspace(), None).unwrap(),
            file.canonicalize().unwrap()
        );
        assert_eq!(
            resolve_reveal_path("src/auth.rs", None, None).unwrap_err(),
            "当前未打开工作区，无法定位相对路径"
        );
        assert_eq!(
            resolve_reveal_path("src/missing.rs", scope.workspace(), None).unwrap_err(),
            "找不到本地路径"
        );
    }

    #[test]
    fn reveal_rejects_workspace_escapes() {
        let temp = tempfile::tempdir().unwrap();
        let workspace = temp.path().join("work");
        fs::create_dir(&workspace).unwrap();
        let outside = temp.path().join("work-other.txt");
        fs::write(&outside, b"").unwrap();
        let scope = AssetScope::from_daemon(&json!({"workspace": workspace}));
        assert_eq!(
            resolve_reveal_path("../work-other.txt", scope.workspace(), None).unwrap_err(),
            "相对路径超出当前工作区"
        );
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(&outside, workspace.join("link")).unwrap();
            assert_eq!(
                resolve_reveal_path("link", scope.workspace(), None).unwrap_err(),
                "相对路径超出当前工作区"
            );
        }
    }

    #[test]
    fn reveal_home_and_absolute_paths_without_workspace() {
        let temp = tempfile::tempdir().unwrap();
        let home = temp.path();
        let file = home.join(".starvessel/sessions/12345678.jsonl");
        fs::create_dir_all(file.parent().unwrap()).unwrap();
        fs::write(&file, b"").unwrap();
        assert_eq!(
            resolve_reveal_path("~", None, Some(home)).unwrap(),
            home.canonicalize().unwrap()
        );
        assert_eq!(
            resolve_reveal_path("~/.starvessel/sessions/12345678.jsonl", None, Some(home)).unwrap(),
            file.canonicalize().unwrap()
        );
        assert_eq!(
            resolve_reveal_path(file.to_str().unwrap(), None, None).unwrap(),
            file.canonicalize().unwrap()
        );
        assert!(resolve_reveal_path("~/file", None, None).is_err());
    }

    #[cfg(windows)]
    #[test]
    fn reveal_rejects_unc_and_drive_relative_paths() {
        for path in [
            r"\\server\share\file",
            r"\\?\UNC\server\share\file",
            r"C:file",
        ] {
            assert_eq!(
                resolve_reveal_path(path, Some(Path::new(r"C:\work")), None).unwrap_err(),
                "仅支持本地路径"
            );
        }
    }

    #[test]
    fn explorer_select_quotes_only_the_path() {
        assert_eq!(
            explorer_select_arg(Path::new(r"\\?\C:\My Work\星,舟.txt")).unwrap(),
            r#"/select,"C:\My Work\星,舟.txt""#
        );
        for path in ["C:\\a\"b", "C:\\a\nb", "C:\\a\0b"] {
            assert!(explorer_select_arg(Path::new(path)).is_err());
        }
    }

    #[test]
    fn allowed_hosts_preserve_explicit_ports() {
        for host in [
            "api.deepseek.com",
            "127.0.0.1",
            "[::1]",
            "127.0.0.1:3425",
            "192.0.2.10:3425",
            "[::1]:3425",
            "proxy.local:8443",
            "localhost:1",
            "localhost:65535",
        ] {
            assert_eq!(validate_allowed_host(host).unwrap(), host);
        }
        assert_eq!(
            validate_allowed_host("API.DeepSeek.COM:443").unwrap(),
            "api.deepseek.com:443"
        );
    }

    #[test]
    fn reject_invalid_allowed_hosts() {
        for host in [
            "",
            " ",
            " host",
            "host ",
            "ho st",
            "ho\tst",
            "host\n",
            "http://host",
            "https://host:443",
            "host/path",
            r"host\path",
            "host?x",
            "host#x",
            "user@host",
            "user:pass@host:443",
            "host%2fpath",
            ":80",
            "host:",
            "host:0",
            "host:65536",
            "host:-1",
            "host:+1",
            "host:abc",
            "host:80:90",
            "::1",
            "[::1",
            "[::1]:0",
            "[::1]:65536",
        ] {
            assert!(validate_allowed_host(host).is_err(), "{host:?}");
        }
    }

    #[test]
    fn external_urls() {
        for url in ["http://localhost:1420/", "https://example.org/?a=1&b=2"] {
            assert_eq!(validate_external_url(url).unwrap(), url);
        }
        for url in [
            "file:///etc/passwd",
            "javascript:alert(1)",
            "smb://host/share",
            "data:text/html",
            "sv-asset://localhost/test",
            "https://",
            "http:///path",
            "",
        ] {
            assert!(validate_external_url(url).is_err(), "{url}");
        }
    }
}
