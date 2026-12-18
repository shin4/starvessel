use super::*;

impl PeerSessionHandle {
    pub(super) async fn start_acp(&mut self) -> Result<()> {
        let params = json!({
            "protocolVersion": 1,
            "clientInfo": {"name":"starvessel","version":"2.0.0"}
        });
        let init = self.call("initialize", params).await?;
        if init["protocolVersion"] != 1 {
            return Err(Invalid("不支持的 ACP 版本"));
        }
        let session = self
            .call(
                "session/new",
                json!({"cwd":self.spec.workspace_root,"mcpServers":[]}),
            )
            .await?;
        self.remote = required(&session["sessionId"])?;
        let prompt = json!({
            "sessionId": self.remote,
            "prompt": [{"type":"text","text":self.spec.task}]
        });
        self.prompt_id = Some(self.request("session/prompt", prompt).await?);
        Ok(())
    }

    pub(super) fn prompt_result(&self, msg: &Value) -> bool {
        self.prompt_id.is_some()
            && msg["id"].as_u64() == self.prompt_id
            && msg["method"].is_null()
            && msg.get("result").is_some()
    }

    pub(super) fn acp_event(&mut self, method: &str, msg: &Value) -> Option<PeerEvent> {
        let track_id = self.track.clone();
        let p = &msg["params"];
        if p["sessionId"].as_str().is_some_and(|id| id != self.remote) {
            return None;
        }
        if self.prompt_result(msg) {
            let result = &msg["result"];
            return Some(if result["stopReason"] == "cancelled" {
                PeerEvent::Cancelled {
                    track_id,
                    uncertain: false,
                }
            } else {
                PeerEvent::Completed {
                    track_id,
                    summary: "处理完成".into(),
                    usage: exact(&result["usage"]),
                }
            });
        }
        match method {
            "session/request_permission" => {
                let paths = p["toolCall"]["locations"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter_map(|v| v["path"].as_str().map(String::from))
                    .collect();
                let allow = p["options"]
                    .as_array()?
                    .iter()
                    .find(|v| v["kind"] == "allow_once")
                    .and_then(|v| v["optionId"].as_str())
                    .map(String::from);
                self.confirm(msg, paths, allow)
            }
            "session/update" => {
                let update = &p["update"];
                Some(match update["sessionUpdate"].as_str()? {
                    "agent_message_chunk" => PeerEvent::OutputChunk {
                        track_id,
                        text: update["content"]["text"].as_str()?.into(),
                    },
                    "tool_call" | "tool_call_update" => self.progress(
                        update["title"]
                            .as_str()
                            .or(update["status"].as_str())
                            .unwrap_or("调用工具"),
                    ),
                    "plan" => self.progress(
                        update["entries"][0]["content"]
                            .as_str()
                            .unwrap_or("更新计划"),
                    ),
                    _ => return None,
                })
            }
            _ => None,
        }
    }
}
