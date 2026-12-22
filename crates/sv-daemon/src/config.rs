use crate::{DaemonError::Invalid, Result};
use serde::{Deserialize, Serialize};
use serde_json::json;
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, BTreeSet},
    fs,
    path::{Path, PathBuf},
};
use sv_core::rules::*;
use sv_runtime::storage::atomic_write_with_retry;
use sv_types::{Rule, RuleActionKind, RuleScope, TrustMode};

#[derive(Clone, Deserialize, Serialize)]
#[serde(default)]
pub struct DaemonConfig {
    pub trust_modes: BTreeMap<String, TrustMode>,
    pub shell_override: Option<String>,
    pub scrub_wildcard_secrets: bool,
    pub active_model: String,
    pub active_provider: String,
}

impl Default for DaemonConfig {
    fn default() -> Self {
        Self {
            trust_modes: BTreeMap::new(),
            shell_override: None,
            scrub_wildcard_secrets: false,
            active_model: "deepseek-flash".into(),
            active_provider: "deepseek".into(),
        }
    }
}

fn read<T: serde::de::DeserializeOwned + Default>(path: PathBuf) -> Result<T> {
    if !path.try_exists()? {
        return Ok(T::default());
    }
    toml::from_str(&fs::read_to_string(path)?).map_err(|_| Invalid)
}
fn save(path: PathBuf, data: &impl Serialize) -> Result<()> {
    Ok(atomic_write_with_retry(&path, toml::to_string(data).map_err(|_| Invalid)?.as_bytes())?)
}
impl DaemonConfig {
    pub fn load(home: &Path) -> Result<Self> {
        read(home.join("config.toml"))
    }
    pub fn save(&self, home: &Path) -> Result<()> {
        save(home.join("config.toml"), self)
    }
    pub fn default_target(&self) -> sv_types::ModelTarget {
        sv_types::ModelTarget { provider: self.active_provider.clone(), model: self.active_model.clone() }
    }
    pub fn trust_mode(&self, workspace: Option<&str>) -> TrustMode {
        workspace.and_then(|w| self.trust_modes.get(w)).copied().unwrap_or_default()
    }
}

#[derive(Deserialize, Serialize)]
#[serde(remote = "TrustedProjectState")]
struct Trust {
    workspace_sha256: Option<String>,
    #[serde(default)]
    confirmed_run_rule_hashes: BTreeSet<String>,
}
#[derive(Deserialize, Serialize)]
#[serde(transparent)]
pub struct TrustedProjects(pub BTreeMap<String, ProjectTrust>);
#[derive(Deserialize, Serialize)]
pub struct ProjectTrust(#[serde(with = "Trust")] pub TrustedProjectState);

impl TrustedProjects {
    pub fn load(home: &Path) -> Result<Self> {
        Ok(Self(read(home.join("trusted-projects.toml"))?))
    }
    pub fn save(&self, home: &Path) -> Result<()> {
        save(home.join("trusted-projects.toml"), self)
    }
}

fn files(dir: &Path) -> Result<Vec<PathBuf>> {
    let mut files = vec![];
    if dir.try_exists()? && !dir.is_symlink() {
        for entry in fs::read_dir(dir)? {
            let path = entry?.path();
            if path.extension().is_some_and(|s| s == "toml") {
                files.push(path);
            }
        }
        files.sort();
    }
    Ok(files)
}

#[derive(Default)]
pub struct RuleLoader {
    pub rules: Vec<Rule>,
    pub blocked_project_rules: Vec<PathBuf>,
    pub blocked_project_providers_override: bool,
    pub workspace_rules_sha256: String,
}

impl RuleLoader {
    pub fn global(home: &Path) -> Result<Vec<Rule>> {
        files(&home.join("rules"))?
            .iter()
            .map(|p| {
                if !p.symlink_metadata()?.is_file() {
                    return Err(Invalid);
                }
                parse_rule_toml(&fs::read_to_string(p)?, RuleScope::Global, None).map_err(|_| Invalid)
            })
            .collect()
    }
    pub fn load(home: &Path, workspace: &Path) -> Result<Self> {
        let root = workspace.canonicalize()?;
        let trusted = TrustedProjects::load(home)?;
        Self::project(Self::global(home)?, &root, trusted.0.get(root.to_str().ok_or(Invalid)?).map(|s| &s.0))
    }
    pub(crate) fn project(global: Vec<Rule>, root: &Path, state: Option<&TrustedProjectState>) -> Result<Self> {
        let mut out = Self { rules: global, ..Self::default() };
        let dir = root.join(".starvessel");
        if dir.join("providers.toml").symlink_metadata().is_ok() {
            out.blocked_project_providers_override = validate_project_providers_override().is_err();
        }
        if dir.is_symlink() {
            return Ok(out);
        }
        let mut hash = Sha256::new();
        let mut parsed = Vec::new();
        for path in files(&dir.join("rules"))? {
            if !path.symlink_metadata()?.is_file() {
                out.blocked_project_rules.push(path);
                continue;
            }
            let bytes = fs::read(&path)?;
            let digest = Sha256::digest(&bytes);
            hash.update(path.file_name().unwrap().as_encoded_bytes());
            hash.update([0]);
            hash.update(digest);
            let rule = std::str::from_utf8(&bytes)
                .ok()
                .and_then(|s| parse_rule_toml(s, RuleScope::Project, Some(hex::encode(digest))).ok());
            parsed.push((path, rule));
        }
        out.workspace_rules_sha256 = hex::encode(hash.finalize());
        let trusted =
            state.filter(|s| evaluate_project_trust(&out.workspace_rules_sha256, s) == ProjectTrustStatus::Trusted);
        for (path, rule) in parsed {
            if let (Some(s), Some(mut rule)) = (trusted, rule) {
                if rule.action_kind != RuleActionKind::Run
                    || rule.sha256.as_ref().is_some_and(|h| s.confirmed_run_rule_hashes.contains(h))
                {
                    rule.hash_confirmed = Some(true);
                    out.rules.push(rule);
                    continue;
                }
            }
            out.blocked_project_rules.push(path);
        }
        Ok(out)
    }
}

pub fn save_global_rule(home: &Path, r: &Rule) -> Result<()> {
    validate_rule(r).map_err(|_| Invalid)?;
    if r.scope != RuleScope::Global
        || r.id.is_empty()
        || !r.id.chars().all(|c| c.is_alphanumeric() || matches!(c, '-' | '_'))
    {
        return Err(Invalid);
    }
    let mut doc = json!({"id":r.id,"name":r.name,"slot":r.slot,"enabled":r.enabled,"description":r.description,
        "when":{"tool_name":r.tool_name,"path_glob":r.path_glob,"command_pattern":r.command_pattern,"modified_glob":r.modified_glob,"max_triggers_per_run":r.max_triggers_per_run},
        "action":{"kind":r.action_kind,"content":r.content,"argv":r.argv,"timeout_secs":r.timeout_secs,"on_nonzero":r.on_nonzero}});
    for k in ["when", "action"] {
        doc[k].as_object_mut().unwrap().retain(|_, v| !v.is_null());
    }
    let dir = home.join("rules");
    if dir.is_symlink() {
        return Err(Invalid);
    }
    save(dir.join(format!("{}.toml", r.id)), &doc)
}
