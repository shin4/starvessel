use std::{
    fs::{self, File},
    io::{self, Write},
    path::Path,
};

pub struct DaemonLock(File);

impl DaemonLock {
    pub fn acquire(home: &Path) -> io::Result<Self> {
        let run = home.join("run");
        fs::create_dir_all(&run)?;
        if run.is_symlink() {
            return Err(io::ErrorKind::PermissionDenied.into());
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&run, fs::Permissions::from_mode(0o700))?;
        }
        let path = run.join("daemon.lock");
        if path.is_symlink() {
            return Err(io::ErrorKind::PermissionDenied.into());
        }
        let mut file = File::options().create(true).truncate(false).read(true).write(true).open(path)?;
        file.try_lock()?;
        file.set_len(0)?;
        writeln!(file, "{}", std::process::id())?;
        Ok(Self(file))
    }
}

impl Drop for DaemonLock {
    fn drop(&mut self) {
        // Keep the inode stable. Unlinking lets another process lock a different file.
        let _ = self.0.set_len(0);
        let _ = self.0.unlock();
    }
}
