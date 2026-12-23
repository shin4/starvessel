//! Pure policy over runtime-supplied facts. No action here executes a command.
use serde::Deserialize;
use std::collections::{BTreeSet, HashMap};
use sv_types::{RuleActionKind::*, RuleScope::*, RuleSlot::*, *};
use thiserror::Error;

pub(crate) const TIMEOUT: u64 = 30;
pub(crate) const LIMIT: u32 = 2;

#[derive(Debug, Error, PartialEq, Eq)]
pub enum RuleValidationError {
    #[error("项目规则无权使用此动作")]
    ProjectRuleForbidden,
    #[error("此挂点不支持该动作")]
    InvalidSlotAction,
    #[error("规则命令必须提供静态参数和有效的程序名")]
    InvalidArgv,
    #[error("规则命令超时不得超过 30 秒")]
    TimeoutExceeded,
    #[error("每轮最多触发两次")]
    TriggerLimitExceeded,
}
pub fn validate_rule(rule: &Rule) -> Result<(), RuleValidationError> {
    use RuleValidationError::*;
    let kind = rule.action_kind;
    if rule.scope == Project && matches!(kind, Allow | EditArgs | Pause) {
        return Err(ProjectRuleForbidden);
    }
    match (rule.slot, kind) {
        (BeforePrompt, AddContext)
        | (BeforeTool, Allow | Ask | Skip | EditArgs)
        | (AfterTool, AddHint | Run)
        | (OnStuck, ContinueWithHint | Pause)
        | (BeforeStop, ContinueWithHint | Run | Pause) => {}
        _ => return Err(InvalidSlotAction),
    }
    if rule.max_triggers_per_run.is_some_and(|n| n > LIMIT) {
        return Err(TriggerLimitExceeded);
    }
    if kind == Run {
        let args = rule.argv.as_deref().unwrap_or_default();
        let invalid = |s: &String| s.contains('\0') || s.contains("${") || s.contains("{{");
        if args.first().is_none_or(|s| s.trim().is_empty()) || args.iter().any(invalid) {
            return Err(InvalidArgv);
        }
        if rule.timeout_secs.is_some_and(|n| n > TIMEOUT) {
            return Err(TimeoutExceeded);
        }
    }
    Ok(())
}

#[derive(Debug, Error, PartialEq, Eq)]
pub enum ProjectConfigError {
    #[error("项目不得覆盖模型服务配置")]
    ProvidersOverrideForbidden,
}
pub fn validate_project_providers_override() -> Result<(), ProjectConfigError> {
    Err(ProjectConfigError::ProvidersOverrideForbidden)
}

#[derive(Debug, Error)]
pub enum RuleParseError {
    #[error("规则格式错误：{0}")]
    Toml(#[from] toml::de::Error),
    #[error(transparent)]
    Validation(#[from] RuleValidationError),
}
pub fn parse_rule_toml(
    input: &str,
    scope: RuleScope,
    sha256: Option<String>,
) -> Result<Rule, RuleParseError> {
    #[derive(Deserialize)]
    #[serde(deny_unknown_fields)]
    struct Spec {
        id: String,
        name: String,
        slot: RuleSlot,
        enabled: bool,
        #[serde(default)]
        description: String,
        #[serde(default)]
        when: When,
        action: Action,
    }
    #[derive(Default, Deserialize)]
    #[serde(deny_unknown_fields)]
    struct When {
        tool_name: Option<String>,
        path_glob: Option<String>,
        command_pattern: Option<String>,
        modified_glob: Option<String>,
        max_triggers_per_run: Option<u32>,
    }
    #[derive(Deserialize)]
    #[serde(deny_unknown_fields)]
    struct Action {
        kind: RuleActionKind,
        content: Option<String>,
        argv: Option<Vec<String>>,
        timeout_secs: Option<u64>,
        on_nonzero: Option<RuleOnNonZero>,
    }
    let spec: Spec = toml::from_str(input)?;
    let (when, action) = (spec.when, spec.action);
    let run = action.kind == Run;
    let rule = Rule {
        id: spec.id,
        name: spec.name,
        description: spec.description,
        slot: spec.slot,
        enabled: spec.enabled,
        scope,
        sha256,
        hash_confirmed: (scope == Project).then_some(false),
        action_kind: action.kind,
        content: action.content,
        argv: action.argv,
        timeout_secs: action.timeout_secs.or(run.then_some(TIMEOUT)),
        on_nonzero: action.on_nonzero,
        tool_name: when.tool_name,
        path_glob: when.path_glob,
        command_pattern: when.command_pattern,
        modified_glob: when.modified_glob,
        max_triggers_per_run: when.max_triggers_per_run.or(run.then_some(LIMIT)),
    };
    validate_rule(&rule)?;
    Ok(rule)
}

#[derive(Debug, Default)]
pub struct TrustedProjectState {
    pub workspace_sha256: Option<String>,
    pub confirmed_run_rule_hashes: BTreeSet<String>,
}
#[derive(Debug, PartialEq, Eq)]
pub enum ProjectTrustStatus {
    Trusted,
    NeedsConfirmation { previous_hash: Option<String> },
}
pub fn evaluate_project_trust(hash: &str, trusted: &TrustedProjectState) -> ProjectTrustStatus {
    if !hash.is_empty() && trusted.workspace_sha256.as_deref() == Some(hash) {
        ProjectTrustStatus::Trusted
    } else {
        let previous_hash = trusted.workspace_sha256.clone();
        ProjectTrustStatus::NeedsConfirmation { previous_hash }
    }
}

// dp[i] matches the first i characters. **/ consumes zero or more whole directories.
fn glob(pattern: &str, value: &str, path: bool) -> bool {
    let normalize = |c| if path && c == '\\' { '/' } else { c };
    let mut tokens = pattern.chars().map(normalize).peekable();
    let chars: Vec<_> = value.chars().map(normalize).collect();
    let mut dp = vec![false; chars.len() + 1];
    dp[0] = true;
    while let Some(token) = tokens.next() {
        if token == '*' {
            let recursive = tokens.next_if_eq(&'*').is_some();
            let dirs = path && recursive && tokens.next_if_eq(&'/').is_some();
            let mut reachable = dp[0];
            for (i, &c) in chars.iter().enumerate() {
                reachable &= !path || recursive || c != '/';
                dp[i + 1] |= reachable && (!dirs || c == '/');
                reachable |= dp[i + 1];
            }
        } else {
            for (i, &c) in chars.iter().enumerate().rev() {
                dp[i + 1] = dp[i] && (token == c || (token == '?' && (!path || c != '/')));
            }
            dp[0] = false;
        }
    }
    dp[chars.len()]
}

#[derive(Debug, Clone, PartialEq)]
pub struct PathFactsRequest {
    pub call_id: String,
    pub path: String,
}
#[derive(Debug, Clone, PartialEq)]
pub struct ApprovedToolCall {
    pub call: ToolCallItem,
    pub path_facts: Option<PathFacts>,
}
pub fn tool_target<'a>(tool: &str, args: &'a serde_json::Value) -> &'a str {
    match (tool, args.as_object()) {
        ("grep" | "find", Some(m)) if !m.contains_key("path") => ".",
        ("exec", _) => args["command"].as_str().unwrap_or_default(),
        _ => args["path"].as_str().unwrap_or_default(),
    }
}
impl ApprovedToolCall {
    pub(crate) fn readonly(&self) -> bool {
        matches!(self.call.name.as_str(), "read" | "grep" | "find")
    }
    pub(crate) fn target(&self) -> &str {
        tool_target(&self.call.name, &self.call.args)
    }
    pub(crate) fn valid(&self, has_workspace: bool) -> bool {
        let inside = self.path_facts.as_ref().is_some_and(|f| f.inside_workspace);
        has_workspace && !self.target().trim().is_empty() && (self.call.name == "exec" || inside)
    }
    fn needs_facts(&self) -> bool {
        self.path_facts.is_none()
            && (self.readonly() || matches!(self.call.name.as_str(), "edit" | "write"))
    }
    pub(crate) fn request(&self) -> Option<PathFactsRequest> {
        self.needs_facts().then(|| PathFactsRequest {
            call_id: self.call.id.clone(),
            path: self.target().into(),
        })
    }
    pub(crate) fn set_facts(&mut self, facts: PathFacts) {
        if self.needs_facts() && facts.requested == self.target() {
            self.path_facts = Some(facts);
        }
    }
}

#[derive(Debug, Default)]
pub struct ToolEvalContext<'a> {
    pub tool_name: &'a str,
    pub command: Option<&'a str>,
    pub path_facts: Option<&'a PathFacts>,
    pub has_workspace: bool,
    pub trust_mode: TrustMode,
    pub rules: &'a [Rule],
    pub project_hash: Option<&'a str>,
    pub trusted_project: Option<&'a TrustedProjectState>,
    pub modified_paths: &'a [&'a str],
    /// Number of prior activations per rule in this run.
    pub trigger_counts: Option<&'a HashMap<String, u32>>,
}
impl ToolEvalContext<'_> {
    fn trusted(&self, r: &Rule) -> bool {
        if r.scope == Global {
            return r.action_kind != Run || self.has_workspace;
        }
        let (Some(hash), Some(state)) = (self.project_hash, self.trusted_project) else {
            return false;
        };
        let approved = |h: &String| !h.is_empty() && state.confirmed_run_rule_hashes.contains(h);
        self.has_workspace
            && evaluate_project_trust(hash, state) == ProjectTrustStatus::Trusted
            && (r.action_kind != Run
                || (r.hash_confirmed == Some(true) && r.sha256.as_ref().is_some_and(approved)))
    }

    fn matching(&self, slot: RuleSlot) -> impl Iterator<Item = &Rule> {
        let matches = |pat: &Option<String>, value: Option<&str>, path| {
            let test = |p: &String| value.is_some_and(|s| glob(p, s, path));
            pat.as_ref().is_none_or(test)
        };
        let path = self
            .path_facts
            .map(|p| p.relative_to_workspace.as_deref().unwrap_or(&p.requested));
        let modified = |p: &String| self.modified_paths.iter().any(|s| glob(p, s, true));
        self.rules.iter().filter(move |r| {
            r.enabled
                && r.slot == slot
                && validate_rule(r).is_ok()
                && self.trusted(r)
                && matches(&r.tool_name, Some(self.tool_name), false)
                && matches(&r.path_glob, path, true)
                && matches(&r.command_pattern, self.command, false)
                && r.modified_glob.as_ref().is_none_or(modified)
        })
    }
    pub(crate) fn hooks(&self, slot: RuleSlot) -> impl Iterator<Item = Hook<'_>> {
        self.matching(slot).filter_map(move |rule| {
            let run = rule.action_kind == Run;
            let kind = if run { HookKind::Run } else { HookKind::Hint };
            if run || slot == BeforeStop {
                let prior = self.trigger_counts.and_then(|m| m.get(&rule.id));
                if prior.copied().unwrap_or(0) >= rule.max_triggers_per_run.unwrap_or(LIMIT) {
                    return None;
                }
            }
            Some(Hook { rule, kind })
        })
    }
}

/// Eligible hooks only. Run argv still needs execution policy and runtime supervision.
#[derive(Debug)]
pub struct Hook<'a> {
    pub kind: HookKind,
    pub rule: &'a Rule,
}
pub(crate) fn rule_text(r: &Rule) -> &str {
    r.content.as_deref().unwrap_or(&r.description)
}

pub fn evaluate_before_prompt<'a>(ctx: &'a ToolEvalContext) -> Vec<Hook<'a>> {
    ctx.hooks(BeforePrompt).collect()
}
pub fn evaluate_after_tool<'a>(ctx: &'a ToolEvalContext) -> Vec<Hook<'a>> {
    ctx.hooks(AfterTool).collect()
}
pub fn evaluate_on_stuck<'a>(ctx: &'a ToolEvalContext, interventions: u32) -> Vec<Hook<'a>> {
    let remaining = LIMIT.saturating_sub(interventions);
    ctx.hooks(OnStuck).take(remaining as usize).collect()
}
pub fn evaluate_before_stop<'a>(ctx: &'a ToolEvalContext) -> Vec<Hook<'a>> {
    ctx.hooks(BeforeStop).collect()
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum HighImpactMatch {
    ConfigPath,
    SshPath,
    DestructiveCommand,
    RemoteScript,
}

// Reminders for common command forms, not a shell interpreter or OS sandbox.
pub fn detect_high_impact_command(cmd: &str) -> Option<HighImpactMatch> {
    use HighImpactMatch::*;
    let unquoted = cmd.to_ascii_lowercase().replace(['"', '\''], "");
    let text = unquoted.replace('\\', "/");
    if text.contains(".starvessel") {
        return Some(ConfigPath);
    }
    if text.contains("/.ssh") {
        return Some(SshPath);
    }
    for chain in text.split([';', '&', '\n', '(', ')']) {
        let mut download = false;
        for stage in chain.split('|') {
            let words: Vec<_> = stage.split_whitespace().collect();
            for (i, &word) in words.iter().enumerate() {
                if word.starts_with('-') || word.contains('=') || matches!(word, "/c" | "/k") {
                    continue;
                }
                let exe = word.rsplit('/').next()?.trim_end_matches(".exe");
                let args = &words[i + 1..];
                let has = |flag| args.contains(&flag);
                let prefix = |p: &str| args.iter().any(|s| s.starts_with(p));
                let short = |flag: char| {
                    args.iter()
                        .any(|s| s.starts_with('-') && !s.starts_with("--") && s.contains(flag))
                };
                let recursive = || short('r') || has("--recursive");
                let quiet = || (has("/s") && has("/q")) || has("/s/q") || has("/q/s");
                let dangerous = match exe {
                    "sudo" | "icacls" | "schtasks" | "format" | "diskpart" | "mkfs" => true,
                    "rm" | "ri" | "del" | "remove-item" if has("-recurse") && has("-force") => true,
                    "rm" => recursive() && (short('f') || has("--force")),
                    "rd" | "rmdir" | "del" | "erase" => quiet(),
                    "reg" => has("delete"),
                    "git" => has("push") && (has("-f") || prefix("--force")),
                    "chmod" => recursive(),
                    "dd" => prefix("if="),
                    "sh" | "bash" | "zsh" | "iex" | "invoke-expression" if download => {
                        return Some(RemoteScript)
                    }
                    "curl" | "wget" | "iwr" | "invoke-webrequest" => {
                        download = true;
                        break;
                    }
                    "sh" | "bash" | "zsh" | "cmd" | "pwsh" | "powershell" | "env" | "time"
                    | "command" | "exec" | "nohup" | "xargs" => continue,
                    _ => exe.starts_with("mkfs."),
                };
                if dangerous {
                    return Some(DestructiveCommand);
                }
                break;
            }
        }
    }
    None
}

#[derive(Debug, PartialEq, Eq)]
pub enum PolicyDecision {
    RequireWorkspace,
    Allow,
    Ask {
        reason: &'static str,
        is_config_write: bool,
        is_high_impact: bool,
        can_upgrade_to_workspace: bool,
    },
    Skip {
        rule_id: String,
    },
    EditArgs {
        rule_id: String,
        must_revalidate: bool,
    },
}
pub fn evaluate_tool_call(ctx: &ToolEvalContext) -> PolicyDecision {
    let exec = ctx.tool_name == "exec";
    let write = matches!(ctx.tool_name, "write" | "edit");
    let file = write || matches!(ctx.tool_name, "read" | "find" | "grep");
    if !ctx.has_workspace && (write || exec) {
        return PolicyDecision::RequireWorkspace;
    }
    let command = ctx.command.filter(|_| exec);
    let impact = command.and_then(detect_high_impact_command);
    let config = ctx.path_facts.is_some_and(|p| p.is_config_path)
        || impact == Some(HighImpactMatch::ConfigPath);
    let ask = |reason, upgrade| PolicyDecision::Ask {
        reason,
        is_config_write: config,
        is_high_impact: impact.is_some(),
        can_upgrade_to_workspace: upgrade,
    };
    match ctx.path_facts {
        _ if config => return ask("涉及 StarVessel 配置目录，需要确认", false),
        _ if impact.is_some() => return ask("高影响命令，需要确认", false),
        None if file => return ask("尚未核验目标路径", false),
        Some(p) if file && !p.inside_workspace && ctx.trust_mode != TrustMode::Trust => {
            if p.is_symlink {
                return ask("符号链接指向工作区外", false);
            }
            return ask("路径位于工作区外", false);
        }
        _ if !file && command.is_none_or(|s| s.trim().is_empty()) => {
            return ask("工具或命令未明确", false)
        }
        _ => {}
    }
    let priority = [Skip, Ask, EditArgs, Allow];
    let rank = |r: &&Rule| priority.iter().position(|k| *k == r.action_kind);
    let rule = ctx.matching(BeforeTool).min_by_key(rank);
    let needs_confirm = ctx.trust_mode == TrustMode::Ask && (write || exec);
    match rule.map(|r| (r.action_kind, r.id.clone())) {
        Some((Skip, rule_id)) => PolicyDecision::Skip { rule_id },
        Some((Ask, _)) => ask("规则要求确认", false),
        Some((EditArgs, rule_id)) => PolicyDecision::EditArgs {
            rule_id,
            must_revalidate: true,
        },
        None if needs_confirm => ask("需要确认本次操作", write),
        Some((Allow, _)) | None => PolicyDecision::Allow,
        _ => unreachable!("validated before_tool action"),
    }
}

#[derive(Debug, Error, PartialEq, Eq)]
pub enum HostBindingError {
    #[error("模型服务地址无效或包含用户凭据")]
    InvalidUrl,
    #[error("授权主机为 {allowed}，发送到 {target} 前需要重新确认")]
    HostMismatch { allowed: String, target: String },
}

// Accept only unambiguous ASCII DNS names, IPv4 and bracketed IPv6 literals.
fn authority(s: &str, default: u16) -> Option<String> {
    let (host, suffix) = if let Some(rest) = s.strip_prefix('[') {
        let (ip, tail) = rest.split_once(']')?;
        let addr = ip.parse::<std::net::Ipv6Addr>().ok()?;
        (format!("[{addr}]"), tail)
    } else {
        let (name, tail) = s.split_at(s.find(':').unwrap_or(s.len()));
        let valid = |c: u8| c.is_ascii_alphanumeric() || c == b'-';
        if name.split('.').any(|s| {
            s.is_empty() || s.starts_with('-') || s.ends_with('-') || !s.bytes().all(valid)
        }) {
            return None;
        }
        (name.to_ascii_lowercase(), tail)
    };
    if suffix.is_empty() {
        return Some(host);
    }
    let digits = suffix.strip_prefix(':')?;
    if !digits.bytes().all(|c| c.is_ascii_digit()) {
        return None;
    }
    match digits.parse::<u16>().ok()? {
        0 => None,
        p if p == default => Some(host),
        p => Some(format!("{host}:{p}")),
    }
}

pub fn check_provider_host_binding(
    base_url: &str,
    allowed_host: &str,
) -> Result<String, HostBindingError> {
    use HostBindingError::*;
    let invalid = |c: char| c.is_control() || c.is_whitespace() || c == '\\';
    if base_url.chars().any(invalid) {
        return Err(InvalidUrl);
    }
    let (scheme, rest) = base_url.split_once("://").ok_or(InvalidUrl)?;
    let default = match scheme.to_ascii_lowercase().as_str() {
        "https" => 443,
        "http" => 80,
        _ => return Err(InvalidUrl),
    };
    let host = rest.split(['/', '?', '#']).next().unwrap();
    let target = authority(host, default).ok_or(InvalidUrl)?;
    let allowed = authority(allowed_host, default).ok_or(InvalidUrl)?;
    if target != allowed {
        return Err(HostMismatch { allowed, target });
    }
    Ok(target)
}
