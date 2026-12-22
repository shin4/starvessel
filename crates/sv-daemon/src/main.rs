use clap::{Parser, Subcommand};
use serde_json::{json, Value};
use std::io::{IsTerminal, Write};
use std::{io, path::PathBuf, time::Duration};
use sv_daemon::{config::DaemonConfig, ChannelPrivilege::PrivilegedStdio};
use sv_daemon::{ipc::*, keychain::OsKeyringBackend, lock::DaemonLock, EffectExecutor, LiveLlmPort, LiveRuntimePort};
use sv_types::*;
use tokio::{
    io::{AsyncBufReadExt, BufReader},
    sync::watch,
};

#[derive(Parser)]
#[command(name = "sv", version, about = "星舟本地服务")]
struct Cli {
    #[command(subcommand)]
    command: Action,
    #[arg(long, global = true)]
    socket: Option<PathBuf>,
}

#[derive(Subcommand)]
enum Action {
    Daemon {
        #[arg(long, required = true)]
        stdio: bool,
        #[arg(long)]
        home: Option<PathBuf>,
        #[arg(long)]
        external_socket: Option<PathBuf>,
        #[arg(long, default_value_t = IDLE_GRACE.as_secs())]
        idle_secs: u64,
    },
    /// 前台运行。本地命令以当前用户权限执行，未启用系统沙箱。
    Run {
        prompt: String,
        #[arg(long)]
        workspace: Option<String>,
        #[arg(long)]
        home: Option<PathBuf>,
        #[arg(long)]
        provider: Option<String>,
        #[arg(long)]
        model: Option<String>,
        #[arg(long, value_parser=["ask","workspace","trust"])]
        trust_mode: Option<String>,
        /// 自动允许普通操作。配置写入和高影响命令仍须手动确认。
        #[arg(long)]
        yes: bool,
    },
    Inspect,
    Steer {
        session_id: String,
        text: String,
    },
    Cancel {
        session_id: String,
    },
}

fn decide(req: &ConfirmRequest, yes: bool) -> io::Result<ConfirmDecision> {
    let allow = ConfirmDecision::Approve { upgrade_trust_mode: None };
    if yes
        && req.is_config_write == Some(false)
        && req.is_high_impact == Some(false)
        && matches!(req.tool_name.as_str(), "write" | "edit" | "exec")
        && req.reason == "需要确认本次操作"
    {
        return Ok(allow);
    }
    eprintln!("\n{} · {}\n{}", req.title, req.reason, req.args_json);
    loop {
        eprint!("[y] 允许 / [n] 跳过 / [c] 取消  ");
        io::stderr().flush()?;
        let mut line = String::new();
        if !io::stdin().is_terminal() || io::stdin().read_line(&mut line)? == 0 {
            return Ok(ConfirmDecision::Cancel);
        }
        match line.trim().to_ascii_lowercase().as_str() {
            "y" => return Ok(allow),
            "n" => return Ok(ConfirmDecision::Skip { reason: "用户跳过".into() }),
            "c" => return Ok(ConfirmDecision::Cancel),
            _ => {}
        }
    }
}

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let cli = Cli::parse();
    let foreground = matches!(cli.command, Action::Run { .. });
    let runtime = tokio::runtime::Runtime::new()?;
    let result = runtime.block_on(run(cli));
    if foreground {
        // The run has settled, but Ctrl+C cannot abort a blocking terminal read.
        runtime.shutdown_background();
    }
    result
}

async fn run(cli: Cli) -> Result<(), Box<dyn std::error::Error>> {
    let default_home = std::env::home_dir().ok_or(io::Error::from(io::ErrorKind::NotFound))?.join(".starvessel");
    let live = |home: &std::path::Path, config| {
        EffectExecutor::with_config(
            home,
            LiveLlmPort(sv_llm::LlmClient::new()?),
            LiveRuntimePort(sv_runtime::storage::SessionStore::new(home)),
            OsKeyringBackend,
            config,
        )
    };
    let command = match cli.command {
        Action::Run { prompt, workspace, home, provider, model, trust_mode, yes } => {
            let home = home.unwrap_or(default_home);
            let _lock = DaemonLock::acquire(&home)?;
            let mut config = DaemonConfig::load(&home)?;
            config.active_model = model.unwrap_or(config.active_model);
            config.active_provider = provider.unwrap_or(config.active_provider);
            let executor = live(&home, config)?;
            let send = |cmd| executor.dispatch(PrivilegedStdio, cmd);
            let row = send(Command::CreateSession { workspace }).await?.result;
            let session_id = row["id"].as_str().ok_or("会话创建失败")?.to_owned();
            if let Some(mode) = trust_mode {
                let mode = serde_json::from_value(json!(mode))?;
                send(Command::SetTrustMode { session_id: session_id.clone(), mode, scope: TrustScope::Session })
                    .await?;
            }
            let mut events = executor.events();
            send(Command::SendMessage {
                session_id: session_id.clone(),
                text: prompt,
                attachments: None,
                expected: None,
            })
            .await?;
            let interrupt = tokio::signal::ctrl_c();
            tokio::pin!(interrupt);
            let mut cancelling = false;
            let mut prompt = None;
            loop {
                let event = tokio::select! {
                    biased;
                    signal = &mut interrupt, if !cancelling => {
                        signal?;
                        cancelling = true;
                        prompt = None;
                        send(Command::CancelRun { session_id: session_id.clone() }).await?;
                        continue;
                    }
                    answer = async { prompt.as_mut().unwrap().await }, if prompt.is_some() => {
                        prompt = None;
                        send(answer??).await?;
                        continue;
                    }
                    event = events.recv() => event?.1,
                };
                match event {
                    ServerEvent::Delta { delta: StreamDelta::TextDelta { chunk, .. }, .. } => {
                        print!("{chunk}");
                        io::stdout().flush()?;
                    }
                    ServerEvent::LoopBeat { beat, .. } => {
                        eprintln!("· {}", beat.headline);
                        if beat.state == LoopBeatKind::Done {
                            println!();
                            return beat.rationale.map_or(Ok(()), |msg| Err(msg.into()));
                        }
                        if let Some(msg) = beat.rationale {
                            eprintln!("{msg}");
                        }
                    }
                    ServerEvent::HookApplied { hook, .. } => match hook.exit_code {
                        Some(code) => eprintln!("⚙️ {} · 退出码 {code}", hook.rule_name),
                        None => eprintln!("💬 {} · {}", hook.rule_name, hook.summary),
                    },
                    ServerEvent::PeerTrack { update, .. } => {
                        eprintln!("{} · {}", update.peer_name, update.progress_text)
                    }
                    ServerEvent::ConfirmNeeded { req, .. } if !cancelling => {
                        prompt = Some(tokio::task::spawn_blocking(move || {
                            decide(&req, yes).map(|decision| Command::ResolveConfirm { id: req.id, decision })
                        }));
                    }
                    _ => {}
                }
            }
        }
        Action::Daemon { stdio: _, home, external_socket, idle_secs } => {
            #[cfg(target_os = "macos")]
            sv_runtime::adopt_login_path();
            let home = home.unwrap_or(default_home);
            let lock = DaemonLock::acquire(&home)?;
            let server = ExternalServer::bind(lock, &external_socket.unwrap_or_else(|| default_socket(&home)))?;
            let executor = live(&home, DaemonConfig::load(&home)?)?;
            let (_tx, rx) = watch::channel(false);
            let idle = Duration::from_secs(idle_secs);
            tokio::select! {
                result = server.serve(executor.clone()) => result?,
                result = serve_stdio(executor, tokio::io::stdin(), tokio::io::stdout(), idle, rx) => result?,
            };
            return Ok(());
        }
        Action::Inspect => Command::ListSessions,
        Action::Steer { session_id, text } => Command::Steer { session_id, text },
        Action::Cancel { session_id } => Command::CancelRun { session_id },
    };
    let stream = connect_external_ipc(&cli.socket.unwrap_or_else(|| default_socket(&default_home))).await?;
    let (r, mut w) = tokio::io::split(stream);
    let mut lines = BufReader::new(r).lines();
    for (id, command) in [hello(), command].into_iter().enumerate() {
        write_frame(&mut w, json!({"id":id,"command":command})).await?;
        let reply: Value =
            serde_json::from_str(&lines.next_line().await?.ok_or(io::Error::from(io::ErrorKind::UnexpectedEof))?)?;
        if reply["id"] != id || reply["ok"] != true {
            return Err(reply["error"].to_string().into());
        }
        if id == 1 {
            println!("{}", reply["result"]);
        }
    }
    Ok(())
}
