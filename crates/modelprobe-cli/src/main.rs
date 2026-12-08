mod test_cmd;

use std::process::ExitCode;

use clap::{Parser, Subcommand};
use tracing_subscriber::EnvFilter;

#[derive(Parser, Debug)]
#[command(
    name = "modelprobe",
    version,
    about = "ModelProbe — AI endpoint verification CLI"
)]
struct Args {
    #[command(subcommand)]
    command: Command,
}

#[derive(Subcommand, Debug)]
enum Command {
    /// Detect and probe an AI API endpoint (OpenAI Chat / Responses / Anthropic / Gemini).
    Test(test_cmd::TestCommandArgs),
}

/// Exit codes: 0 = every probed model passed, 1 = at least one model failed
/// (or mismatched under `--strict`), 2 = the run itself could not complete
/// (bad arguments, endpoint unreachable, nothing to test).
#[tokio::main]
async fn main() -> ExitCode {
    tracing_subscriber::fmt()
        .with_env_filter(
            EnvFilter::try_from_env("MODELPROBE_LOG").unwrap_or_else(|_| "warn".into()),
        )
        .with_writer(std::io::stderr)
        .init();

    let result = match Args::parse().command {
        Command::Test(args) => test_cmd::run_test_command(args).await,
    };
    match result {
        Ok(test_cmd::TestOutcome::AllPassed) => ExitCode::SUCCESS,
        Ok(test_cmd::TestOutcome::SomeFailed) => ExitCode::from(1),
        Err(error) => {
            eprintln!("error: {error:#}");
            ExitCode::from(2)
        }
    }
}
