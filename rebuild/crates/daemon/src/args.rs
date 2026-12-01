//! The daemon's arguments. Hand-rolled: the surface is `serve` plus two flags, and a dependency for that would cost
//! more than it saves.

use std::net::{IpAddr, Ipv4Addr, SocketAddr};
use std::path::PathBuf;

pub(crate) const USAGE: &str = "\
usage: darksoulseekd [serve] --data-dir <PATH> [--bind <ADDR>]

  serve       run the headless app (the default)
  --data-dir  the folder holding app.db (required)
  --bind      where to listen (default 127.0.0.1:8080)
  -h, --help  this text";

/// Loopback by default: the daemon answers a login, but it is still one person's tool on one person's box.
pub(crate) const DEFAULT_BIND: SocketAddr = SocketAddr::new(IpAddr::V4(Ipv4Addr::LOCALHOST), 8080);

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Serve {
    pub(crate) data_dir: PathBuf,
    pub(crate) bind: SocketAddr,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum Mode {
    Serve(Serve),
    Help,
}

pub(crate) fn parse(args: impl Iterator<Item = String>) -> Result<Mode, String> {
    let mut data_dir: Option<PathBuf> = None;
    let mut bind: Option<SocketAddr> = None;
    let mut command: Option<String> = None;
    let mut args = args;
    while let Some(arg) = args.next() {
        match arg.as_str() {
            "-h" | "--help" => return Ok(Mode::Help),
            "--data-dir" => {
                let value = args.next().ok_or("--data-dir needs a path")?;
                data_dir = Some(PathBuf::from(value));
            }
            "--bind" => {
                let value = args.next().ok_or("--bind needs an address")?;
                bind = Some(
                    value
                        .parse()
                        .map_err(|_error| format!("`{value}` is not an address (host:port)"))?,
                );
            }
            flag if flag.starts_with('-') => return Err(format!("unknown flag `{flag}`")),
            positional => {
                if command.replace(positional.to_owned()).is_some() {
                    return Err(format!("unexpected argument `{positional}`"));
                }
            }
        }
    }

    match command.as_deref().unwrap_or("serve") {
        "serve" => {
            let data_dir = data_dir.ok_or("serve needs --data-dir <PATH>")?;
            Ok(Mode::Serve(Serve {
                data_dir,
                bind: bind.unwrap_or(DEFAULT_BIND),
            }))
        }
        other => Err(format!("unknown command `{other}`")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn parse_words(words: &[&str]) -> Result<Mode, String> {
        parse(words.iter().map(|word| (*word).to_owned()))
    }

    #[test]
    fn serve_is_the_default_and_loopback_is_the_address() {
        let Mode::Serve(serve) = parse_words(&["--data-dir", "/data"]).expect("it parses") else {
            panic!("expected serve");
        };
        assert_eq!(serve.data_dir, PathBuf::from("/data"));
        assert_eq!(serve.bind, DEFAULT_BIND);
        assert_eq!(DEFAULT_BIND.to_string(), "127.0.0.1:8080");
    }

    #[test]
    fn the_bind_and_the_explicit_command_are_honoured() {
        let Mode::Serve(serve) =
            parse_words(&["serve", "--data-dir", "/data", "--bind", "0.0.0.0:9000"])
                .expect("it parses")
        else {
            panic!("expected serve");
        };
        assert_eq!(serve.bind, "0.0.0.0:9000".parse().unwrap());
    }

    #[test]
    fn a_data_dir_is_required() {
        let refused = parse_words(&["serve"]).expect_err("no data dir");
        assert!(refused.contains("--data-dir"), "{refused}");
    }

    #[test]
    fn a_bad_address_says_which_value_was_wrong() {
        let refused = parse_words(&["--data-dir", "/data", "--bind", "localhost"])
            .expect_err("not an address");
        assert!(refused.contains("localhost"), "{refused}");
    }

    #[test]
    fn unknown_words_are_refused() {
        assert!(parse_words(&["--data-dir", "/data", "--verbose"]).is_err());
        assert!(parse_words(&["sync", "--data-dir", "/data"]).is_err());
        assert!(parse_words(&["--data-dir", "/data", "extra"]).is_err());
    }

    #[test]
    fn help_wins_over_everything() {
        assert_eq!(
            parse_words(&["serve", "--data-dir", "/data", "--help"]).unwrap(),
            Mode::Help
        );
    }
}
