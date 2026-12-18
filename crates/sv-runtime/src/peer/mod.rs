//! Outbound, one ephemeral turn per supervised stdio connection.
mod acp;
mod codex;

use crate::path_facts::{utf8, verify_within_workspace_on_open};
use crate::process::{executable, prepare, SupervisedChild, TERMINATION_GRACE};
use crate::undo::UndoManager;
use crate::{check_id, Result, RuntimeError::Invalid};
use serde_json::{json, Value};
use std::collections::{HashMap, VecDeque};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::Duration;
use sv_types::{
    ConfirmDecision, ConfirmRequest, PeerDriver, PeerEvent, PeerInfo, PeerUsage, TrustMode,
};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader, Lines};
use tokio::process::{ChildStdin, ChildStdout, Command};
use tokio::time::timeout;

pub struct HandoffSpec {
    pub session_id: String,
    pub turn_id: String,
    pub workspace_root: PathBuf,
    pub task: String,
    pub handoff_summary: String,
    pub byok_secrets: Vec<String>,
    pub scrub_wildcard_secrets: bool,
    pub undo_sessions_dir: Option<PathBuf>,
}

#[derive(Clone, Copy, Debug)]
pub struct CancelOutcome {
    pub uncertain: bool,
}

fn find(name: &str) -> Option<PathBuf> {
    if cfg!(target_os = "macos") && name == "codex" {
        let bin = PathBuf::from("/opt/homebrew/bin/codex");
        if bin.is_file() {
            return Some(bin);
        }
    }
    let binary = executable(name);
    #[cfg(windows)]
    if binary.is_none() && Path::new(name).extension().is_none() {
        return executable(&format!("{name}.cmd"));
    }
    binary
}

/// Probe paths only. Never start a CLI or wait for a version command.
pub fn discover_local_peers() -> Vec<PeerInfo> {
    [
        ("codex", "Codex"),
        ("dsh", "DSH"),
        ("opencode", "OpenCode"),
        ("gemini", "Gemini CLI"),
        ("goose", "Goose"),
        ("mcode", "MiniMax Code"),
    ]
    .into_iter()
    .map(|(id, name)| PeerInfo {
        id: id.into(),
        name: name.into(),
        available: find(id).is_some(),
        version: None,
        driver: if id == "codex" {
            PeerDriver::Codex
        } else {
            PeerDriver::Acp
        },
    })
    .collect()
}

pub struct AgentPeer {
    driver: PeerDriver,
    program: PathBuf,
    args: Vec<String>,
}

impl AgentPeer {
    pub fn codex(binary: impl Into<PathBuf>) -> Self {
        Self {
            driver: PeerDriver::Codex,
            program: binary.into(),
            args: vec!["app-server".into(), "--stdio".into()],
        }
    }

    pub fn acp(program: impl Into<PathBuf>, args: Vec<String>) -> Self {
        Self {
            driver: PeerDriver::Acp,
            program: program.into(),
            args,
        }
    }

    fn command(&self) -> Command {
        let program = self
            .program
            .to_str()
            .filter(|_| self.program.components().count() == 1);
        let mut cmd = Command::new(program.and_then(find).as_ref().unwrap_or(&self.program));
        cmd.args(&self.args)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        cmd
    }

    pub async fn start(&self, mut spec: HandoffSpec) -> Result<PeerSessionHandle> {
        check_id(&spec.session_id)?;
        check_id(&spec.turn_id)?;
        spec.workspace_root = spec.workspace_root.canonicalize()?;
        utf8(&spec.workspace_root)?;
        let mut cmd = self.command();
        prepare(
            &mut cmd,
            &spec.workspace_root,
            &spec.byok_secrets,
            spec.scrub_wildcard_secrets,
        )?;
        spec.byok_secrets.clear();
        let mut peer = self.spawn(cmd, spec)?;
        timeout(Duration::from_secs(15), async {
            match self.driver {
                PeerDriver::Codex => peer.start_codex().await,
                PeerDriver::Acp => peer.start_acp().await,
            }
        })
        .await
        .map_err(|_| Invalid("外部引擎启动超时"))??;
        Ok(peer)
    }

    fn spawn(&self, mut cmd: Command, spec: HandoffSpec) -> Result<PeerSessionHandle> {
        let mut child = SupervisedChild::spawn(&mut cmd)?;
        let track = format!("{:08x}", rand::random::<u32>());
        let name = self.program.file_stem().unwrap_or_default();
        let started = PeerEvent::Started {
            track_id: track.clone(),
            peer_id: match self.driver {
                PeerDriver::Codex => "codex".into(),
                PeerDriver::Acp => name.to_string_lossy().into(),
            },
            handoff_summary: spec.handoff_summary.clone(),
            handoff_dir: spec.workspace_root.to_string_lossy().into(),
        };
        Ok(PeerSessionHandle {
            input: child.child.stdin.take().unwrap(),
            lines: BufReader::new(child.child.stdout.take().unwrap()).lines(),
            child,
            spec,
            track,
            driver: self.driver,
            next_id: 1,
            remote: String::new(),
            turn: String::new(),
            prompt_id: None,
            queue: VecDeque::from([started]),
            pending: HashMap::new(),
            usage: PeerUsage::Unknown,
            outcome: None,
        })
    }
}

struct Approval {
    id: Value,
    paths: Vec<String>,
    allow: Option<String>,
}

pub struct PeerSessionHandle {
    child: SupervisedChild,
    input: ChildStdin,
    lines: Lines<BufReader<ChildStdout>>,
    driver: PeerDriver,
    spec: HandoffSpec,
    track: String,
    remote: String,
    turn: String,
    next_id: u64,
    prompt_id: Option<u64>,
    queue: VecDeque<PeerEvent>,
    pending: HashMap<String, Approval>,
    usage: PeerUsage,
    outcome: Option<CancelOutcome>,
}

fn required(value: &Value) -> Result<String> {
    value
        .as_str()
        .filter(|s| !s.is_empty())
        .map(String::from)
        .ok_or(Invalid("外部引擎响应缺少标识"))
}

fn exact(value: &Value) -> PeerUsage {
    match (
        value["inputTokens"].as_u64(),
        value["outputTokens"].as_u64(),
    ) {
        (Some(input_tokens), Some(output_tokens)) => PeerUsage::Exact {
            input_tokens,
            output_tokens,
        },
        _ => PeerUsage::Unknown,
    }
}

impl PeerSessionHandle {
    async fn send(&mut self, mut frame: Value) -> Result<()> {
        if self.driver == PeerDriver::Acp {
            frame["jsonrpc"] = json!("2.0");
        }
        let mut bytes = serde_json::to_vec(&frame)?;
        bytes.push(b'\n');
        self.input.write_all(&bytes).await?;
        self.input.flush().await?;
        Ok(())
    }

    async fn request(&mut self, method: &str, params: Value) -> Result<u64> {
        let id = self.next_id;
        self.next_id += 1;
        self.send(json!({"id":id,"method":method,"params":params}))
            .await?;
        Ok(id)
    }

    async fn read(&mut self) -> Result<Value> {
        // A dead peer may have left stdout open in a grandchild. Reap the group
        // while still draining any complete frames already in the pipe.
        let line = tokio::select! {
            line = self.lines.next_line() => line?,
            exit = self.child.wait() => { exit?; self.lines.next_line().await? }
        }
        .ok_or(Invalid("外部引擎连接中断"))?;
        Ok(serde_json::from_str(&line)?)
    }

    // Requests and notifications may arrive before the matching startup response.
    async fn call(&mut self, method: &str, params: Value) -> Result<Value> {
        let id = self.request(method, params).await?;
        loop {
            let frame = self.read().await?;
            if frame["method"].is_null() && frame["id"] == id {
                return frame
                    .get("result")
                    .cloned()
                    .ok_or(Invalid("外部引擎拒绝请求"));
            }
            if let Some(event) = self.event(&frame) {
                self.queue.push_back(event);
            }
        }
    }

    fn event(&mut self, msg: &Value) -> Option<PeerEvent> {
        if msg["method"].is_null() && !msg["error"].is_null() {
            return Some(self.failed(&msg["error"]));
        }
        let method = msg["method"].as_str().unwrap_or_default();
        match self.driver {
            PeerDriver::Codex => self.codex_event(method, msg),
            PeerDriver::Acp => self.acp_event(method, msg),
        }
    }

    fn failed(&self, error: &Value) -> PeerEvent {
        PeerEvent::Failed {
            track_id: self.track.clone(),
            uncertain: false,
            error: error["message"]
                .as_str()
                .or(error.as_str())
                .unwrap_or("外部引擎执行失败")
                .into(),
        }
    }

    fn progress(&self, message: &str) -> PeerEvent {
        PeerEvent::Progress {
            track_id: self.track.clone(),
            message: message.into(),
            files_touched: 0,
            files_planned: 0,
        }
    }

    fn confirm(
        &mut self,
        msg: &Value,
        paths: Vec<String>,
        allow: Option<String>,
    ) -> Option<PeerEvent> {
        let id = msg.get("id")?.clone();
        let params = &msg["params"];
        let label = match &params["command"] {
            Value::String(command) => command.clone(),
            Value::Array(_) => params["command"].to_string(),
            _ => params["toolCall"]["title"]
                .as_str()
                .map(str::to_owned)
                .unwrap_or_else(|| paths.join(", ")),
        };
        let req = ConfirmRequest {
            id: format!("{}-{:08x}", self.track, rand::random::<u32>()),
            session_id: self.spec.session_id.clone(),
            tool_name: msg["method"].as_str()?.into(),
            title: "外部引擎请求确认".into(),
            command_or_path: label,
            args_json: params.to_string(),
            trust_mode: TrustMode::Ask,
            reason: params["reason"].as_str().unwrap_or("仅允许本次操作").into(),
            is_high_impact: None,
            is_config_write: None,
            can_upgrade_to_workspace: Some(false),
        };
        self.pending.insert(
            req.id.clone(),
            Approval {
                id,
                paths: paths.clone(),
                allow,
            },
        );
        Some(PeerEvent::ConfirmRequested {
            track_id: self.track.clone(),
            req,
            target_paths: paths,
        })
    }

    pub async fn respond_confirm(
        &mut self,
        confirm_id: &str,
        decision: ConfirmDecision,
    ) -> Result<()> {
        let approval = self
            .pending
            .get(confirm_id)
            .ok_or(Invalid("确认请求已失效"))?;
        let choice = match decision {
            ConfirmDecision::Approve { .. } => "accept",
            ConfirmDecision::Skip { .. } => "decline",
            ConfirmDecision::Cancel => "cancel",
            ConfirmDecision::EditAndApprove { .. } => {
                return Err(Invalid("外部引擎不支持修改后批准"))
            }
        };
        let result = match self.driver {
            PeerDriver::Codex => json!({"decision":choice}),
            PeerDriver::Acp if choice == "accept" => {
                let option = approval
                    .allow
                    .as_ref()
                    .ok_or(Invalid("未提供单次允许选项"))?;
                json!({"outcome":{"outcome":"selected","optionId":option}})
            }
            PeerDriver::Acp => json!({"outcome":{"outcome":"cancelled"}}),
        };
        if choice == "accept" {
            backup(&self.spec, &approval.paths).await?;
        }
        let request = self.pending.remove(confirm_id).unwrap();
        self.send(json!({"id":request.id,"result":result})).await
    }

    pub async fn steer(&mut self, text: &str) -> Result<()> {
        if self.outcome.is_some() || self.driver != PeerDriver::Codex {
            return Err(Invalid("当前无法插话"));
        }
        let params = json!({
            "threadId": self.remote, "expectedTurnId": self.turn,
            "input": [{"type":"text","text":text}]
        });
        self.request("turn/steer", params).await?;
        Ok(())
    }

    pub async fn next_event(&mut self) -> Option<PeerEvent> {
        if self.outcome.is_some() {
            return self.queue.pop_front();
        }
        let disconnected = |id: &str, e: crate::RuntimeError| PeerEvent::Failed {
            track_id: id.into(),
            error: e.to_string(),
            uncertain: true,
        };
        while self.queue.is_empty() {
            let event = match self.read().await {
                Ok(frame) => self.event(&frame),
                Err(e) => Some(disconnected(&self.track, e)),
            };
            self.queue.extend(event);
        }
        let event = self.queue.pop_front()?;
        let uncertain = match event {
            PeerEvent::Completed { .. } => false,
            PeerEvent::Failed { uncertain, .. } | PeerEvent::Cancelled { uncertain, .. } => {
                uncertain
            }
            _ => return Some(event),
        };
        if let Err(e) = self.finish(uncertain).await {
            return Some(disconnected(&self.track, e));
        }
        Some(event)
    }

    async fn finish(&mut self, uncertain: bool) -> Result<()> {
        self.outcome = Some(CancelOutcome { uncertain });
        self.pending.clear();
        self.queue.clear();
        self.child.terminate(Duration::ZERO).await?;
        Ok(())
    }

    async fn interrupt(&mut self) -> Result<()> {
        match self.driver {
            PeerDriver::Codex => {
                self.request(
                    "turn/interrupt",
                    json!({"threadId":self.remote,"turnId":self.turn}),
                )
                .await?;
            }
            PeerDriver::Acp => {
                self.send(json!({"method":"session/cancel","params":{"sessionId":self.remote}}))
                    .await?
            }
        }
        loop {
            let line = tokio::select! {
                exit = self.child.wait() => { exit?; return Ok(()); }
                line = self.lines.next_line() => line?,
            };
            let Some(line) = line else {
                self.child.wait().await?;
                return Ok(());
            };
            let msg: Value = serde_json::from_str(&line)?;
            if self.completed(&msg) || self.prompt_result(&msg) {
                return Ok(());
            }
        }
    }

    pub async fn cancel(&mut self) -> Result<CancelOutcome> {
        if let Some(outcome) = self.outcome {
            return Ok(outcome);
        }
        let uncertain = !matches!(
            timeout(TERMINATION_GRACE, self.interrupt()).await,
            Ok(Ok(()))
        );
        self.finish(uncertain).await?;
        self.queue.push_back(PeerEvent::Cancelled {
            track_id: self.track.clone(),
            uncertain,
        });
        Ok(CancelOutcome { uncertain })
    }
}

async fn backup(spec: &HandoffSpec, paths: &[String]) -> Result<()> {
    let Some(dir) = spec.undo_sessions_dir.clone() else {
        return Ok(());
    };
    let (root, paths) = (spec.workspace_root.clone(), paths.to_vec());
    let (session, turn) = (spec.session_id.clone(), spec.turn_id.clone());
    tokio::task::spawn_blocking(move || {
        let undo = UndoManager::new(&dir);
        let home = dir.parent().unwrap_or(&dir);
        for path in paths {
            let Ok(facts) = verify_within_workspace_on_open(&path, &root, home) else {
                continue;
            };
            if facts.exists && !Path::new(&facts.canonical).is_file() {
                continue;
            }
            if let Some(rel) = facts.relative_to_workspace {
                undo.backup_before_edit(&session, &turn, &root, &rel)?;
            }
        }
        Ok(())
    })
    .await
    .map_err(|_| Invalid("备份任务中断"))?
}
