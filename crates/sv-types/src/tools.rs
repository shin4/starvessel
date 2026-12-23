//! One declaration drives argument decoding, schema generation and access checks.
use crate::FileChangeItem;
use serde::Deserialize;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Access {
    Read,
    Write,
    Exec,
}

pub struct Builtin {
    pub name: &'static str,
    pub access: Access,
    pub fields: &'static [&'static str],
    pub description: &'static str,
}

macro_rules! builtins {
    ($($name:literal => $variant:ident($access:ident, $desc:literal) {
        $($(#[$attr:meta])* $field:ident),+
    }),+ $(,)?) => {
        #[derive(Deserialize)]
        #[serde(deny_unknown_fields)]
        pub enum ToolArgs {
            $(#[serde(rename = $name)]
              $variant { $($(#[$attr])* $field: String),+ }),+
        }
        pub const BUILTINS: &[Builtin] = &[
            $(Builtin {
                name: $name, access: Access::$access,
                fields: &[$(stringify!($field)),+], description: $desc,
            }),+
        ];
    };
}

// Models receive the canonical required fields. Retain aliases and omitted search roots for old calls.
builtins! {
    "read" => Read(Read, "读取文件") { path },
    "write" => Write(Write, "创建或覆盖文件") { path, #[serde(alias = "content")] text },
    "edit" => Edit(Write, "精确替换唯一匹配的文本") { path, #[serde(alias = "old_text")] old, #[serde(alias = "new_text")] new },
    "grep" => Grep(Read, "按正则搜索内容") { #[serde(default = "workspace_path")] path, pattern },
    "find" => Find(Read, "按通配符查找文件") { #[serde(default = "workspace_path")] path, #[serde(alias = "pattern")] glob },
    "exec" => Exec(Exec, "以当前用户权限运行本地命令，无系统沙箱") { command },
}

fn workspace_path() -> String {
    ".".into()
}

pub fn access(name: &str) -> Option<Access> {
    BUILTINS.iter().find(|t| t.name == name).map(|t| t.access)
}

#[derive(Debug, Default, Clone, PartialEq)]
pub struct ToolExecutionResult {
    pub call_id: String,
    pub tool_name: String,
    pub ok: bool,
    pub identity: Option<(String, u64)>,
    pub changes: Option<Vec<FileChangeItem>>,
    pub summary: Option<String>,
    pub output: String,
    pub duration_ms: u64,
    pub blob: Option<String>,
    pub modified_paths: Vec<String>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct PathFactsRequest {
    pub call_id: String,
    pub path: String,
}

pub fn tool_target<'a>(tool: &str, args: &'a serde_json::Value) -> &'a str {
    match (tool, args.as_object()) {
        ("grep" | "find", Some(m)) if !m.contains_key("path") => ".",
        ("exec", _) => args["command"].as_str().unwrap_or_default(),
        _ => args["path"].as_str().unwrap_or_default(),
    }
}
