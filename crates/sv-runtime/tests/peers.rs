//! Same executable for the test runner, both stdio fixtures and the sleeping grandchild.
mod common;
use serde_json::{json, Value};
use std::{env, fs, io, path::Path, process::Command, time::Duration};
use sv_runtime::{undo::UndoTurnManifest, AgentPeer, HandoffSpec, Result};
use sv_types::{ConfirmDecision, PeerEvent, PeerUsage};
use tokio::time::timeout;

fn main() {
    match env::args().nth(1).as_deref() {
        Some("app-server") => {
            assert_eq!(env::args().nth(2).unwrap(), "--stdio");
            return mock(true);
        }
        Some("acp") => return mock(false),
        Some("sleep") => return std::thread::sleep(Duration::from_secs(60)),
        _ => {}
    }
    // Set only before creating any threads; the parent cargo environment is unchanged.
    env::set_var("StarVessel_PRIVATE", "private");
    env::set_var("SV_TEST_URL", "https://fixture-token@example.invalid");
    env::set_var("SV_TEST_TOKEN", "kept");
    tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap()
        .block_on(async {
            timeout(Duration::from_secs(30), async {
                for task in ["approve", "decline", "disconnect", "cancel", "forced"] {
                    let (codex, acp) = tokio::join!(exercise(true, task), exercise(false, task));
                    codex.unwrap();
                    acp.unwrap();
                    println!("Codex + ACP {task} ... ok");
                }
            })
            .await
            .expect("peer test timed out");
        });
}

fn mock(codex: bool) {
    assert!(env::var_os("StarVessel_PRIVATE").is_none() && env::var_os("SV_TEST_URL").is_none());
    assert_eq!(env::var("SV_TEST_TOKEN").unwrap(), "kept");
    let recv = |method: &str| {
        let mut line = String::new();
        io::stdin().read_line(&mut line).unwrap();
        let frame: Value = serde_json::from_str(&line).unwrap();
        assert_eq!(frame["method"].as_str().unwrap_or_default(), method);
        if !codex {
            assert_eq!(frame["jsonrpc"], "2.0");
        }
        frame
    };
    let send = |mut frame: Value| {
        if !codex {
            frame["jsonrpc"] = json!("2.0");
        }
        println!("{frame}");
    };
    let init = recv("initialize");
    assert_eq!(init["id"], 1);
    let mut info = json!({"name":"starvessel","version":"2.0.0"});
    if codex {
        info["title"] = json!("StarVessel");
    }
    assert_eq!(init["params"]["clientInfo"], info);
    let root = env::current_dir().unwrap().canonicalize().unwrap();
    let input = if codex {
        send(json!({"id":1,"result":{}}));
        assert!(recv("initialized")["id"].is_null());
        assert_eq!(
            recv("thread/start")["params"],
            json!({"cwd":root,"ephemeral":true,
            "approvalPolicy":"on-request","approvalsReviewer":"user"})
        );
        send(json!({"jsonrpc":"2.0","id":2,"result":{"thread":{"id":"tid"}}}));
        let start = recv("turn/start");
        assert_eq!(start["params"]["threadId"], "tid");
        send(json!({"method":"turn/started","params":{"threadId":"tid"}}));
        send(json!({"id":3,"result":{"turn":{"id":"turn"}}}));
        start["params"]["input"][0].clone()
    } else {
        assert_eq!(init["params"]["protocolVersion"], 1);
        send(json!({"id":1,"result":{"protocolVersion":1}}));
        assert_eq!(
            recv("session/new")["params"],
            json!({"cwd":root,"mcpServers":[]})
        );
        send(json!({"id":2,"result":{"sessionId":"sid"}}));
        let prompt = recv("session/prompt");
        assert_eq!(prompt["params"]["sessionId"], "sid");
        send(
            json!({"method":"session/update","params":{"sessionId":"sid","update":{
            "sessionUpdate":"plan","entries":[{"content":"计划"}]}}}),
        );
        prompt["params"]["prompt"][0].clone()
    };
    assert_eq!(input["type"], "text");
    let task = input["text"].as_str().unwrap();
    let mut leaf = Command::new(env::current_exe().unwrap())
        .arg("sleep")
        .spawn()
        .unwrap();
    let text = format!("{} {}", std::process::id(), leaf.id());
    if codex {
        send(json!({"method":"item/agentMessage/delta","params":{"delta":text}}));
    } else {
        send(
            json!({"method":"session/update","params":{"sessionId":"sid","update":{
            "sessionUpdate":"agent_message_chunk","content":{"type":"text","text":text}}}}),
        );
    }
    if task == "disconnect" {
        while !Path::new("exit").exists() {
            std::thread::sleep(Duration::from_millis(10));
        }
        std::process::exit(1);
    }
    if matches!(task, "cancel" | "forced") {
        if codex {
            let interrupt = recv("turn/interrupt");
            assert_eq!(
                interrupt["params"],
                json!({"threadId":"tid","turnId":"turn"})
            );
            send(json!({"id":interrupt["id"],"result":{}}));
        } else {
            let cancel = recv("session/cancel");
            assert!(cancel["id"].is_null());
            assert_eq!(cancel["params"], json!({"sessionId":"sid"}));
        }
        fs::write("cancelled", "yes").unwrap();
        if task == "forced" {
            leaf.wait().unwrap();
            return;
        }
        if codex {
            send(
                json!({"method":"turn/completed","params":{"turn":{"id":"turn","status":"interrupted"}}}),
            );
        } else {
            send(json!({"id":3,"result":{"stopReason":"cancelled"}}));
        }
        leaf.wait().unwrap();
        return;
    }
    let target = root.join("a");
    if codex {
        let steer = recv("turn/steer");
        assert_eq!(
            steer["params"],
            json!({"threadId":"tid","expectedTurnId":"turn",
            "input":[{"type":"text","text":"继续"}]})
        );
        send(json!({"id":steer["id"],"result":{}}));
        send(
            json!({"id":"req","method":"item/fileChange/requestApproval",
            "params":{"grantRoot":root,"path":target,"commandActions":[{"path":"b"},{"path":"../escape"}]}}),
        );
    } else {
        send(
            json!({"id":3,"method":"session/request_permission","params":{"sessionId":"sid",
            "toolCall":{"title":"编辑","locations":[{"path":target},{"path":"b"},{"path":"../escape"}]},
            "options":[{"kind":"allow_always","optionId":"always"},{"kind":"allow_once","optionId":"once"}]}}),
        );
    }
    let reply = recv("");
    let approve = task == "approve";
    if codex {
        assert_eq!(reply["id"], "req");
        assert_eq!(
            reply["result"]["decision"],
            if approve { "accept" } else { "decline" }
        );
    } else {
        assert_eq!(reply["id"], 3);
        assert_eq!(
            reply["result"]["outcome"],
            if approve {
                json!({"outcome":"selected","optionId":"once"})
            } else {
                json!({"outcome":"cancelled"})
            }
        );
    }
    // Inspect on the peer side immediately after receiving permission, before editing.
    let dir = Path::new("../sessions/s.undo/t");
    if approve {
        let manifest: UndoTurnManifest =
            serde_json::from_slice(&fs::read(dir.join("manifest.json")).unwrap()).unwrap();
        assert_eq!(manifest.entries.len(), 2);
        for item in manifest.entries {
            assert!(matches!(item.path.as_str(), "a" | "b"));
            assert_eq!(
                fs::read_to_string(dir.join(item.backup_file.unwrap())).unwrap(),
                item.path
            );
            fs::write(item.path, "edited").unwrap();
        }
    } else {
        assert!(!dir.exists());
    }
    if codex {
        send(
            json!({"method":"thread/tokenUsage/updated","params":{"tokenUsage":{
            "total":{"inputTokens":13,"outputTokens":7}}}}),
        );
        send(
            json!({"method":"turn/completed","params":{"turn":{"id":"turn","status":"completed"}}}),
        );
    } else {
        send(json!({"id":3,"result":{"stopReason":"end_turn"}}));
    }
    leaf.wait().unwrap();
}

async fn exercise(codex: bool, task: &str) -> Result<()> {
    let tmp = tempfile::tempdir()?;
    let root = tmp.path().join("work");
    fs::create_dir(&root)?;
    for path in ["a", "b"] {
        fs::write(root.join(path), path)?;
    }
    let exe = env::current_exe()?;
    let agent = if codex {
        AgentPeer::codex(exe)
    } else {
        AgentPeer::acp(exe, vec!["acp".into()])
    };
    let mut peer = agent
        .start(HandoffSpec {
            session_id: "s".into(),
            turn_id: "t".into(),
            workspace_root: root.clone(),
            task: task.into(),
            handoff_summary: "测试".into(),
            byok_secrets: vec!["fixture-token".into()],
            scrub_wildcard_secrets: false,
            undo_sessions_dir: Some(tmp.path().join("sessions")),
        })
        .await?;
    assert!(matches!(
        peer.next_event().await,
        Some(PeerEvent::Started { .. })
    ));
    assert!(matches!(
        peer.next_event().await,
        Some(PeerEvent::Progress { .. })
    ));
    let PeerEvent::OutputChunk { text, .. } = peer.next_event().await.unwrap() else {
        panic!("missing output")
    };
    let pids: Vec<u32> = text.split(' ').map(|s| s.parse().unwrap()).collect();
    assert_eq!(pids.len(), 2);
    assert!(pids.iter().all(|&pid| !common::gone(pid)));
    if task == "disconnect" {
        fs::write(root.join("exit"), "")?;
        assert!(matches!(
            peer.next_event().await,
            Some(PeerEvent::Failed {
                uncertain: true,
                ..
            })
        ));
    } else if matches!(task, "cancel" | "forced") {
        let outcome = peer.cancel().await?;
        assert_eq!(outcome.uncertain, task == "forced");
        assert_eq!(peer.cancel().await?.uncertain, outcome.uncertain);
        assert!(root.join("cancelled").exists());
        assert!(
            matches!(peer.next_event().await,Some(PeerEvent::Cancelled{uncertain,..}) if uncertain == outcome.uncertain)
        );
    } else {
        assert_eq!(peer.steer("继续").await.is_ok(), codex);
        let PeerEvent::ConfirmRequested {
            req, target_paths, ..
        } = peer.next_event().await.unwrap()
        else {
            panic!("missing permission")
        };
        assert!(target_paths.iter().any(|s| Path::new(s).ends_with("a")));
        assert!(target_paths.contains(&"b".into()));
        assert!(!tmp.path().join("sessions/s.undo").exists());
        assert!(peer
            .respond_confirm("unrelated", ConfirmDecision::Cancel)
            .await
            .is_err());
        let decision = if task == "approve" {
            ConfirmDecision::Approve {
                upgrade_trust_mode: None,
            }
        } else {
            ConfirmDecision::Skip {
                reason: "skip".into(),
            }
        };
        peer.respond_confirm(&req.id, decision).await?;
        assert!(peer
            .respond_confirm(&req.id, ConfirmDecision::Cancel)
            .await
            .is_err());
        let event = peer.next_event().await.unwrap();
        let PeerEvent::Completed { usage, .. } = event else {
            panic!("unexpected event {event:?}")
        };
        assert_eq!(
            usage,
            if codex {
                PeerUsage::Exact {
                    input_tokens: 13,
                    output_tokens: 7,
                }
            } else {
                PeerUsage::Unknown
            }
        );
        assert_eq!(
            fs::read_to_string(root.join("a"))?,
            if task == "approve" { "edited" } else { "a" }
        );
    }
    assert!(peer.next_event().await.is_none());
    for pid in pids {
        common::assert_gone(pid).await;
    }
    Ok(())
}
