//! Single `sv` CLI and daemon entrypoint.

use clap::{Parser, Subcommand};

#[derive(Debug, Parser)]
#[command(
    name = "sv",
    version,
    about = "StarVessel v2 local-first Agent Harness"
)]
struct Cli {
    #[command(subcommand)]
    command: Option<Commands>,
}

#[derive(Debug, Subcommand)]
enum Commands {
    /// Run the StarVessel daemon (`--stdio` for parent desktop shell privileged pipe).
    Daemon {
        #[arg(long)]
        stdio: bool,
    },
}

#[tokio::main]
async fn main() {
    let cli = Cli::parse();
    match cli.command {
        Some(Commands::Daemon { stdio }) => {
            let _ = (stdio, sv_daemon::KERNEL_PROTO_VERSION);
        }
        None => {
            println!(
                "sv {} (proto v{})",
                env!("CARGO_PKG_VERSION"),
                sv_daemon::KERNEL_PROTO_VERSION
            );
        }
    }
}
