use super::*;

impl PeerSessionHandle {
    async fn open_thread(&mut self) -> Result<()> {
        let info = json!({"name":"starvessel","title":"StarVessel","version":"2.0.0"});
        self.call("initialize", json!({"clientInfo":info})).await?;
        self.send(json!({"method":"initialized"})).await?;
        let result = self
            .call(
                "thread/start",
                json!({
                    "cwd":self.spec.workspace_root, "ephemeral":true,
                    "approvalPolicy":"on-request", "approvalsReviewer":"user"
                }),
            )
            .await?;
        self.remote = required(&result["thread"]["id"])?;
        Ok(())
    }

    pub(super) async fn start_codex(&mut self) -> Result<()> {
        self.open_thread().await?;
        let params = json!({
            "threadId": self.remote,
            "input": [{"type":"text", "text":self.spec.task}]
        });
        let result = self.call("turn/start", params).await?;
        self.turn = required(&result["turn"]["id"])?;
        Ok(())
    }

    pub(super) fn completed(&self, msg: &Value) -> bool {
        self.driver == PeerDriver::Codex
            && msg["method"] == "turn/completed"
            && msg["params"]["threadId"]
                .as_str()
                .is_none_or(|id| self.remote == id)
            && msg["params"]["turn"]["id"]
                .as_str()
                .is_none_or(|id| self.turn.is_empty() || self.turn == id)
    }

    pub(super) fn codex_event(&mut self, method: &str, msg: &Value) -> Option<PeerEvent> {
        let p = &msg["params"];
        let track_id = self.track.clone();
        if p["threadId"]
            .as_str()
            .is_some_and(|id| !self.remote.is_empty() && self.remote != id)
        {
            return None;
        }
        Some(match method {
            "item/commandExecution/requestApproval"
            | "item/fileChange/requestApproval"
            | "execCommandApproval"
            | "applyPatchApproval" => {
                let mut paths = Vec::new();
                for value in [&p["grantRoot"], &p["path"]] {
                    if let Some(path) = value.as_str() {
                        paths.push(path.to_owned());
                    }
                }
                for key in ["commandActions", "changes"] {
                    for action in p[key].as_array().into_iter().flatten() {
                        if let Some(path) = action["path"].as_str() {
                            paths.push(path.to_owned());
                        }
                    }
                }
                if let Some(changes) = p["fileChanges"].as_object() {
                    paths.extend(changes.keys().cloned());
                }
                return self.confirm(msg, paths, None);
            }
            "item/agentMessage/delta"
            | "item/commandExecution/outputDelta"
            | "item/fileChange/outputDelta" => PeerEvent::OutputChunk {
                track_id,
                text: p["delta"].as_str()?.into(),
            },
            "item/started" | "item/completed" => self.progress(
                p["item"]["command"]
                    .as_str()
                    .or(p["item"]["type"].as_str())
                    .unwrap_or("处理任务"),
            ),
            "item/reasoning/summaryTextDelta" => self.progress(p["delta"].as_str()?),
            "turn/started" => self.progress("开始处理"),
            "thread/tokenUsage/updated" => {
                let usage = &p["tokenUsage"];
                self.usage = exact(
                    usage
                        .get("total")
                        .or_else(|| usage.get("last"))
                        .unwrap_or(usage),
                );
                return None;
            }
            "turn/completed" if self.completed(msg) => {
                let turn = &p["turn"];
                if !turn["error"].is_null() || turn["status"] == "failed" {
                    self.failed(&turn["error"])
                } else if turn["status"] == "interrupted" {
                    PeerEvent::Cancelled {
                        track_id,
                        uncertain: false,
                    }
                } else {
                    PeerEvent::Completed {
                        track_id,
                        summary: "处理完成".into(),
                        usage: self.usage.clone(),
                    }
                }
            }
            "error" => self.failed(&p["error"]),
            _ => return None,
        })
    }
}

#[cfg(test)]
#[tokio::test]
async fn live_codex_thread_without_credentials() -> Result<()> {
    let Some(binary) = find("codex") else {
        eprintln!("Skipping local Codex handshake (CLI unavailable)");
        return Ok(());
    };
    let tmp = tempfile::tempdir()?;
    let root = tmp.path().canonicalize()?;
    let agent = AgentPeer::codex(&binary);
    let mut cmd = agent.command();
    cmd.env_clear()
        .current_dir(&root)
        .env("CODEX_HOME", &root)
        .env("HOME", &root)
        .env("USERPROFILE", &root);
    for key in ["PATH", "SystemRoot", "TEMP", "TMP", "TMPDIR"] {
        if let Some(value) = std::env::var_os(key) {
            cmd.env(key, value);
        }
    }
    let mut handle = agent.spawn(
        cmd,
        HandoffSpec {
            workspace_root: root,
            session_id: "test".into(),
            turn_id: "t".into(),
            task: String::new(),
            handoff_summary: String::new(),
            byok_secrets: vec![],
            scrub_wildcard_secrets: false,
            undo_sessions_dir: None,
        },
    )?;
    let pid = handle.child.id().unwrap();
    timeout(Duration::from_secs(15), handle.open_thread())
        .await
        .unwrap()?;
    assert!(!handle.remote.is_empty());
    handle.child.terminate(TERMINATION_GRACE).await?;
    assert!(handle.child.id().is_none());
    #[cfg(unix)]
    {
        timeout(TERMINATION_GRACE, async {
            loop {
                if unsafe { libc::kill(-(pid as i32), 0) } == -1
                    && std::io::Error::last_os_error().raw_os_error() == Some(libc::ESRCH)
                {
                    break;
                }
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .expect("Codex process group survived shutdown");
    }
    eprintln!(
        "{} stdio thread/start OK, PID {pid} reaped",
        binary.display()
    );
    Ok(())
}
