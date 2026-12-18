use crate::{Result, RuntimeError, RuntimeError::OutsideWorkspace};
use std::fs::{self, File};
use std::io::ErrorKind;
use std::path::{Component, Path, PathBuf};
use sv_types::PathFacts;

pub(crate) fn utf8(path: &Path) -> Result<&str> {
    path.to_str()
        .ok_or(RuntimeError::Invalid("路径不是有效的 UTF-8"))
}

pub(crate) fn relative(path: &Path, root: &Path) -> Result<String> {
    let name = utf8(path.strip_prefix(root).map_err(|_| OutsideWorkspace)?)?;
    Ok(name.replace(std::path::MAIN_SEPARATOR, "/"))
}

fn is_link(meta: &fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        use windows_sys::Win32::Storage::FileSystem::FILE_ATTRIBUTE_REPARSE_POINT;
        meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0
    }
    #[cfg(not(windows))]
    meta.is_symlink()
}

// Resolve links before processing '..'. A broken link is never a creatable leaf.
fn target(path: &Path, base: Option<&Path>) -> Result<(PathBuf, bool, bool)> {
    let mut current = base.unwrap_or(Path::new("")).to_owned();
    let mut missing = 0usize;
    let mut linked = false;
    for component in path.components() {
        match component {
            Component::CurDir => continue,
            Component::ParentDir => {
                if base == Some(&current) || !current.pop() {
                    return Err(OutsideWorkspace);
                }
                missing = missing.saturating_sub(1);
            }
            Component::Normal(name) => {
                #[cfg(windows)]
                if name.to_string_lossy().contains(':')
                    || name.to_string_lossy().ends_with(['.', ' '])
                {
                    return Err(OutsideWorkspace);
                }
                current.push(name);
                if missing > 0 {
                    missing += 1;
                    continue;
                }
                match fs::symlink_metadata(&current) {
                    Ok(meta) if is_link(&meta) => {
                        linked = true;
                        current = current.canonicalize()?;
                    }
                    Ok(_) => {}
                    Err(e) if e.kind() == ErrorKind::NotFound => missing = 1,
                    Err(e) => return Err(e.into()),
                }
            }
            _ if base.is_some() => return Err(OutsideWorkspace),
            _ => current.push(component),
        }
    }
    let ancestor = current.ancestors().nth(missing).ok_or(OutsideWorkspace)?;
    let mut canonical = ancestor.canonicalize()?;
    if missing > 0 {
        canonical.push(
            current
                .strip_prefix(ancestor)
                .map_err(|_| OutsideWorkspace)?,
        );
    }
    Ok((canonical, missing == 0, linked))
}

fn is_home_path(path: &Path, home: &Path) -> bool {
    if !cfg!(any(target_os = "macos", windows)) {
        return path.starts_with(home);
    }
    // Canonicalization preserves the requested spelling of missing components.
    let mut parts = path.iter();
    home.iter().all(|expected| {
        parts.next().is_some_and(|part| {
            part == expected
                || part.to_string_lossy().to_lowercase()
                    == expected.to_string_lossy().to_lowercase()
        })
    })
}

pub fn resolve_path_facts(
    requested: &str,
    workspace_root: Option<&Path>,
    starvessel_home: &Path,
) -> Result<PathFacts> {
    let root = workspace_root.map(fs::canonicalize).transpose()?;
    let path = Path::new(requested);
    let cwd = std::env::current_dir()?;
    let base = (!path.is_absolute()).then_some(root.as_deref().unwrap_or(&cwd));
    let (canonical, exists, is_symlink) = target(path, base)?;
    let inside_workspace = root.as_ref().is_some_and(|r| canonical.starts_with(r));
    let relative_to_workspace = root
        .as_ref()
        .filter(|_| inside_workspace)
        .map(|r| relative(&canonical, r))
        .transpose()?;
    let home = starvessel_home
        .canonicalize()
        .or_else(|_| target(&cwd.join(starvessel_home), None).map(|t| t.0))?;
    let is_config_path = is_home_path(&canonical, &home)
        || root.as_ref().is_some_and(|root| {
            let config = root.join(".starvessel");
            let rel = relative_to_workspace.as_deref().unwrap_or_default();
            rel.split('/')
                .next()
                .is_some_and(|s| s.eq_ignore_ascii_case(".starvessel"))
                || config
                    .canonicalize()
                    .is_ok_and(|p| canonical.starts_with(p))
                || base.unwrap_or(Path::new("")).join(path).starts_with(config)
        });
    Ok(PathFacts {
        requested: requested.into(),
        canonical: utf8(&canonical)?.into(),
        relative_to_workspace,
        inside_workspace,
        exists,
        is_symlink,
        is_config_path,
    })
}

pub fn verify_within_workspace_on_open(
    requested: &str,
    workspace_root: &Path,
    starvessel_home: &Path,
) -> Result<PathFacts> {
    let facts = resolve_path_facts(requested, Some(workspace_root), starvessel_home)?;
    if !facts.inside_workspace {
        return Err(OutsideWorkspace);
    }
    Ok(facts)
}

// Re-check a previously resolved relative target, including redirects within the workspace.
pub(crate) fn checked_path(rel: &str, root: &Path, home: &Path) -> Result<PathBuf> {
    let facts = verify_within_workspace_on_open(rel, root, home)?;
    if facts.relative_to_workspace.as_deref() != Some(rel) || rel.is_empty() {
        return Err(OutsideWorkspace);
    }
    Ok(facts.canonical.into())
}

pub(crate) fn open_file(path: &Path) -> Result<File> {
    let mut options = File::options();
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        #[cfg(target_os = "macos")]
        options.custom_flags(libc::O_NOFOLLOW_ANY | libc::O_NONBLOCK);
        #[cfg(not(target_os = "macos"))]
        options.custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK);
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        options.custom_flags(windows_sys::Win32::Storage::FileSystem::FILE_FLAG_OPEN_REPARSE_POINT);
    }
    let file = options.read(true).open(path)?;
    let meta = file.metadata()?;
    if is_link(&meta) || !meta.is_file() {
        return Err(RuntimeError::Invalid("需要普通文件"));
    }
    Ok(file)
}
