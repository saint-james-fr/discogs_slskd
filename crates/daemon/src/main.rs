//! `darksoulseekd`: the headless app. One process, one store, one HTTP surface — the desktop app's loops without a
//! window.

mod admin;
mod args;
mod assets;
mod auth;
mod backup;
mod cidr;
mod events;
mod health;
mod http;
mod logging;
mod port;
mod serve;

use dss_runtime::Paths;

#[expect(
    clippy::print_stdout,
    clippy::print_stderr,
    reason = "--help and a usage error are a CLI's stdout and stderr"
)]
fn main() -> anyhow::Result<()> {
    // Parsed first so the log file lands in the data dir the command names.
    let mode = args::parse(std::env::args().skip(1));
    logging::init(mode.as_ref().ok().and_then(args::Mode::data_dir));

    match mode {
        Ok(args::Mode::Serve(config)) => serve::run(config),
        Ok(args::Mode::Status { data_dir }) => {
            println!("{}", admin::status(&data_dir)?);
            Ok(())
        }
        Ok(args::Mode::Backup { data_dir, dest }) => {
            let paths = Paths::daemon(&data_dir);
            let root = dest.unwrap_or_else(|| data_dir.join("backups"));
            let folder = backup::write(&paths.db(), &root, "backup")?;
            println!("wrote {}", folder.display());
            Ok(())
        }
        Ok(args::Mode::Migrate { data_dir }) => {
            std::fs::create_dir_all(&data_dir)?;
            let paths = Paths::daemon(&data_dir);
            // Opening the store runs the migrations, which is the whole command.
            dss_core::store::open(&paths.db())?;
            println!(
                "{} is at schema v{}",
                paths.db().display(),
                dss_core::store::LATEST_VERSION
            );
            Ok(())
        }
        Ok(args::Mode::Health { data_dir }) => {
            let bind = health::check(&data_dir)?;
            println!("healthy at {bind}");
            Ok(())
        }
        Ok(args::Mode::Passwd { data_dir, username }) => {
            std::fs::create_dir_all(&data_dir)?;
            let auth = auth::Auth::new(&data_dir);
            let mut password = String::new();
            std::io::stdin().read_line(&mut password)?;
            let username = username.unwrap_or_else(|| auth::DEFAULT_USERNAME.to_owned());
            auth.set_account(&username, password.trim_end())?;
            println!("account `{username}` set for {}", data_dir.display());
            Ok(())
        }
        Ok(args::Mode::Doctor { data_dir }) => {
            let (text, ok) = admin::doctor(&data_dir)?;
            println!("{text}");
            if ok {
                Ok(())
            } else {
                std::process::exit(1);
            }
        }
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
