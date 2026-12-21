use crate::{DaemonError::*, Result};
use keyring::Entry;
use serde::{Deserialize, Serialize};
use std::{
    collections::BTreeMap,
    fs,
    path::{Path, PathBuf},
};
use sv_core::rules::check_provider_host_binding;
use sv_llm::validate_host_binding;
use sv_runtime::storage::atomic_write_with_retry;
use sv_types::KeychainStatus;

pub trait SecretBackend: Send + 'static {
    fn read(&self, provider: &str) -> Result<Option<String>>;
    fn write(&mut self, provider: &str, value: &str) -> Result<()>;
    fn delete(&mut self, provider: &str) -> Result<()>;
}

pub struct OsKeyringBackend;
fn entry(provider: &str) -> Result<Entry> {
    Entry::new("dev.shinlab.starvessel", provider).map_err(|_| Keychain)
}
impl SecretBackend for OsKeyringBackend {
    fn read(&self, provider: &str) -> Result<Option<String>> {
        match entry(provider)?.get_password() {
            Ok(v) => Ok(Some(v)),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(_) => Err(Keychain),
        }
    }
    fn write(&mut self, provider: &str, value: &str) -> Result<()> {
        entry(provider)?.set_password(value).map_err(|_| Keychain)
    }
    fn delete(&mut self, provider: &str) -> Result<()> {
        match entry(provider)?.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(_) => Err(Keychain),
        }
    }
}

#[derive(Default)]
pub struct MemorySecretBackend(BTreeMap<String, String>);
impl SecretBackend for MemorySecretBackend {
    fn read(&self, provider: &str) -> Result<Option<String>> {
        Ok(self.0.get(provider).cloned())
    }
    fn write(&mut self, provider: &str, value: &str) -> Result<()> {
        self.0.insert(provider.into(), value.into());
        Ok(())
    }
    fn delete(&mut self, provider: &str) -> Result<()> {
        self.0.remove(provider);
        Ok(())
    }
}

// Never implement Debug or Serialize for credentials.
pub struct BoundSecret {
    pub(crate) key: String,
    pub(crate) host: String,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Metadata {
    allowed_host: String,
    hint: String,
}

pub struct KeychainStore<B> {
    path: PathBuf,
    backend: B,
    loaded: BTreeMap<String, String>,
}

fn normalize(host: &str) -> Result<String> {
    // Preserve explicitly bound default ports when canonicalizing the authority.
    let scheme = if host.rsplit_once(':').is_some_and(|(_, p)| p.parse() == Ok(443u16)) { "http" } else { "https" };
    let url = format!("{scheme}://{host}");
    validate_host_binding(&url, Some(host)).map_err(|_| Invalid)?;
    check_provider_host_binding(&url, host).map_err(|_| Invalid)
}

fn hint(key: &str) -> String {
    let n = key.chars().count();
    if n <= 10 {
        return "••••".into();
    }
    format!("{}••••{}", key.chars().take(3).collect::<String>(), key.chars().skip(n - 4).collect::<String>())
}

impl<B: SecretBackend> KeychainStore<B> {
    pub fn new(home: &Path, backend: B) -> Self {
        Self { path: home.join("keychain-meta.json"), backend, loaded: BTreeMap::new() }
    }
    fn metadata(&self) -> Result<BTreeMap<String, Metadata>> {
        if !self.path.try_exists()? {
            return Ok(BTreeMap::new());
        }
        Ok(serde_json::from_slice(&fs::read(&self.path)?)?)
    }
    fn save(&self, meta: &BTreeMap<String, Metadata>) -> Result<()> {
        atomic_write_with_retry(&self.path, &serde_json::to_vec(meta)?)?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&self.path, fs::Permissions::from_mode(0o600))?;
        }
        Ok(())
    }
    pub fn status(&mut self, provider: &str) -> Result<KeychainStatus> {
        let mut masked = None;
        if let Some(m) = self.metadata()?.get(provider) {
            if let Some(secret) = self.load(provider, &m.allowed_host)? {
                masked = Some(hint(&secret.key));
            }
        }
        Ok(KeychainStatus { configured: masked.is_some(), hint: masked })
    }
    pub fn set(&mut self, provider: &str, api_key: &str, allowed_host: &str) -> Result<()> {
        if provider.trim().is_empty() || api_key.trim().is_empty() || api_key.contains(['\r', '\n', '\0']) {
            return Err(Invalid);
        }
        let host = normalize(allowed_host)?;
        let mut meta = self.metadata()?;
        meta.insert(provider.into(), Metadata { allowed_host: host.clone(), hint: hint(api_key) });
        // Bind in the credential too. A torn metadata update or an edited file cannot rebind a key.
        self.backend.write(provider, &format!("{host}\n{api_key}"))?;
        self.loaded.insert(provider.into(), api_key.into());
        self.save(&meta)
    }
    pub fn delete(&mut self, provider: &str) -> Result<()> {
        self.backend.delete(provider)?;
        self.loaded.remove(provider);
        let mut meta = self.metadata()?;
        meta.remove(provider);
        self.save(&meta)
    }
    fn load(&mut self, provider: &str, allowed: &str) -> Result<Option<BoundSecret>> {
        let Some(raw) = self.backend.read(provider)? else {
            return Ok(None);
        };
        let (host, key) = raw.split_once('\n').ok_or(Keychain)?;
        if host != allowed {
            return Err(HostMismatch);
        }
        self.loaded.insert(provider.into(), key.into());
        Ok(Some(BoundSecret { host: host.into(), key: key.into() }))
    }
    pub(crate) fn resolve_for_request(&mut self, provider: &str, base_url: &str) -> Result<BoundSecret> {
        let host = self.metadata()?.remove(provider).ok_or(Keychain)?.allowed_host;
        check_provider_host_binding(base_url, &host).map_err(|_| HostMismatch)?;
        validate_host_binding(base_url, Some(&host)).map_err(|_| HostMismatch)?;
        self.load(provider, &host)?.ok_or(Keychain)
    }
    pub fn loaded_secrets(&self) -> Vec<String> {
        self.loaded.values().cloned().collect()
    }
}
