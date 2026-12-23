use clap::{Parser, Subcommand};
use serde_json::{json, Value};
use std::{io, path::PathBuf, time::Duration};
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
    Inspect,
    Steer {
        session_id: String,
        text: String,
    },
    Cancel {
        session_id: String,
    },
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let cli = Cli::parse();
    let default_home = std::env::home_dir().ok_or(io::Error::from(io::ErrorKind::NotFound))?.join(".starvessel");
    let command = match cli.command {
        Action::Daemon { stdio: _, home, external_socket, idle_secs } => {
            #[cfg(target_os = "macos")]
            sv_runtime::adopt_login_path();
            let home = home.unwrap_or(default_home);
            let lock = DaemonLock::acquire(&home)?;
            let server = ExternalServer::bind(lock, &external_socket.unwrap_or_else(|| default_socket(&home)))?;
            let executor = EffectExecutor::new(
                &home,
                LiveLlmPort(sv_llm::LlmClient::new()?),
                LiveRuntimePort(sv_runtime::storage::SessionStore::new(&home)),
                OsKeyringBackend,
            )?;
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
