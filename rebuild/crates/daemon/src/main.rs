//! `darksoulseekd`: the headless app. One process, one store, one HTTP surface — the desktop app's loops without a
//! window.

mod args;
mod serve;

use tracing_subscriber::EnvFilter;

#[expect(
    clippy::print_stdout,
    clippy::print_stderr,
    reason = "--help and a usage error are a CLI's stdout and stderr"
)]
fn main() -> anyhow::Result<()> {
    tracing_subscriber::fmt()
        .with_env_filter(
            EnvFilter::try_from_default_env().unwrap_or_else(|_| EnvFilter::new("info")),
        )
        .init();

    match args::parse(std::env::args().skip(1)) {
        Ok(args::Mode::Serve(config)) => serve::run(config),
        Ok(args::Mode::Help) => {
            println!("{}", args::USAGE);
            Ok(())
        }
        Err(message) => {
            eprintln!("{message}\n\n{}", args::USAGE);
            std::process::exit(2);
        }
    }
}
