#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn keychain_smoke() -> Result<(), &'static str> {
    let entry = keyring::Entry::new("dev.shinlab.starvessel.m0_smoke", "probe")
        .map_err(|_| "无法初始化钥匙串")?;
    let probe = format!("sv-m0-{}", std::process::id());
    entry.set_password(&probe).map_err(|_| "钥匙串写入失败")?;
    let matched = entry.get_password().is_ok_and(|value| value == probe);
    entry
        .delete_credential()
        .map_err(|_| "钥匙串探针清理失败")?;
    matched.then_some(()).ok_or("钥匙串读回校验失败")
}

fn main() -> Result<(), &'static str> {
    if std::env::args_os().any(|arg| arg == "--keychain-smoke") {
        return keychain_smoke();
    }
    starvessel_desktop::run();
    Ok(())
}

#[test]
fn in_memory_keychain_smoke() {
    keyring::set_default_credential_builder(keyring::mock::default_credential_builder());
    keychain_smoke().unwrap();
}
