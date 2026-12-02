//! The daemon's arguments. Hand-rolled: six commands and six flags, and a dependency for that would cost more than it
//! saves.

use std::net::{IpAddr, Ipv4Addr, SocketAddr};
use std::path::PathBuf;

pub(crate) const USAGE: &str = "\
usage: darksoulseekd [command] --data-dir <PATH> [--bind <ADDR>]

  serve       run the headless app (the default)
  status      print the release counts of a stopped store
  doctor      run the integrity checks; exits non-zero when one fails
  migrate     bring a store (or a new folder) up to the current schema, without starting the app
  backup      snapshot the database and secrets (default: <data-dir>/backups)
  health      ask the running daemon's /healthz; exits non-zero when it is not green
  passwd      create the account (reads the password from stdin; --username, default admin)
  --data-dir  the folder holding app.db (required)
  --bind      where to listen (serve only; default 127.0.0.1:6767)
  --assets    the built web folder to serve (serve only)
  --insecure  accept that a non-loopback bind sends the password in cleartext
  --trust-proxy-cidr <CIDR>  believe X-Forwarded-Proto only from this network (repeatable)
  --bootstrap-admin  on a store with no account, create admin/admin for the first sign-in
  --username  the account passwd creates (default admin)
  -h, --help  this text";

/// Loopback by default: the daemon answers a login, but it is still one person's tool on one person's box.
pub(crate) const DEFAULT_BIND: SocketAddr = SocketAddr::new(IpAddr::V4(Ipv4Addr::LOCALHOST), 6767);

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Serve {
    pub(crate) data_dir: PathBuf,
    pub(crate) bind: SocketAddr,
    /// The built SPA. Optional: without it the daemon is a JSON API only.
    pub(crate) assets: Option<PathBuf>,
    /// A non-loopback bind without a TLS proxy is refused unless this names the risk.
    pub(crate) insecure: bool,
    /// The networks whose `X-Forwarded-Proto` is believed. Empty: none.
    pub(crate) trusted_proxies: Vec<crate::cidr::Cidr>,
    /// First start on a deployed store: create `admin`/`admin` so the browser can sign in and be forced to change it.
    pub(crate) bootstrap_admin: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum Mode {
    Serve(Serve),
    Status {
        data_dir: PathBuf,
    },
    Doctor {
        data_dir: PathBuf,
    },
    Migrate {
        data_dir: PathBuf,
    },
    Backup {
        data_dir: PathBuf,
        dest: Option<PathBuf>,
    },
    Health {
        data_dir: PathBuf,
    },
    Passwd {
        data_dir: PathBuf,
        username: Option<String>,
    },
    Help,
}

impl Mode {
    /// The folder this command works on, when it names one: `--help` does not.
    pub(crate) fn data_dir(&self) -> Option<&std::path::Path> {
        match self {
            Self::Serve(config) => Some(&config.data_dir),
            Self::Status { data_dir }
            | Self::Doctor { data_dir }
            | Self::Migrate { data_dir }
            | Self::Passwd { data_dir, .. }
            | Self::Health { data_dir }
            | Self::Backup { data_dir, .. } => Some(data_dir),
            Self::Help => None,
        }
    }
}

pub(crate) fn parse(args: impl Iterator<Item = String>) -> Result<Mode, String> {
    let mut data_dir: Option<PathBuf> = None;
    let mut bind: Option<SocketAddr> = None;
    let mut assets: Option<PathBuf> = None;
    let mut insecure = false;
    let mut trusted_proxies = Vec::new();
    let mut username: Option<String> = None;
    let mut bootstrap_admin = false;
    let mut command: Option<String> = None;
    let mut dest: Option<PathBuf> = None;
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
            "--assets" => {
                let value = args.next().ok_or("--assets needs a path")?;
                assets = Some(PathBuf::from(value));
            }
            "--username" => {
                let value = args.next().ok_or("--username needs a name")?;
                username = Some(value);
            }
            "--insecure" => insecure = true,
            "--bootstrap-admin" => bootstrap_admin = true,
            "--trust-proxy-cidr" => {
                let value = args.next().ok_or("--trust-proxy-cidr needs a network")?;
                trusted_proxies.push(
                    value
                        .parse()
                        .map_err(|reason| format!("--trust-proxy-cidr: {reason}"))?,
                );
            }
            flag if flag.starts_with('-') => return Err(format!("unknown flag `{flag}`")),
            positional => {
                if command.is_none() {
                    command = Some(positional.to_owned());
                } else if command.as_deref() == Some("backup") && dest.is_none() {
                    dest = Some(PathBuf::from(positional));
                } else {
                    return Err(format!("unexpected argument `{positional}`"));
                }
            }
        }
    }

    let command = command.as_deref().unwrap_or("serve");
    let data_dir = data_dir.ok_or_else(|| format!("{command} needs --data-dir <PATH>"))?;
    match command {
        "serve" => Ok(Mode::Serve(Serve {
            data_dir,
            bind: bind.unwrap_or(DEFAULT_BIND),
            assets,
            insecure,
            trusted_proxies,
            bootstrap_admin,
        })),
        "status" | "doctor" | "migrate" | "passwd" | "health" | "backup" => {
            if bind.is_some() {
                return Err("--bind only applies to serve".to_owned());
            }
            if assets.is_some() {
                return Err("--assets only applies to serve".to_owned());
            }
            if insecure {
                return Err("--insecure only applies to serve".to_owned());
            }
            if !trusted_proxies.is_empty() {
                return Err("--trust-proxy-cidr only applies to serve".to_owned());
            }
            if bootstrap_admin {
                return Err("--bootstrap-admin only applies to serve".to_owned());
            }
            if username.is_some() && command != "passwd" {
                return Err("--username only applies to passwd".to_owned());
            }
            Ok(match command {
                "status" => Mode::Status { data_dir },
                "doctor" => Mode::Doctor { data_dir },
                "migrate" => Mode::Migrate { data_dir },
                "health" => Mode::Health { data_dir },
                "backup" => Mode::Backup { data_dir, dest },
                _ => Mode::Passwd { data_dir, username },
            })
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
        assert_eq!(DEFAULT_BIND.to_string(), "127.0.0.1:6767");
    }

    #[test]
    fn bootstrap_admin_is_a_serve_flag() {
        let Mode::Serve(serve) =
            parse_words(&["serve", "--data-dir", "/data", "--bootstrap-admin"]).expect("it parses")
        else {
            panic!("expected serve");
        };
        assert!(serve.bootstrap_admin);
        let Mode::Serve(plain) = parse_words(&["--data-dir", "/data"]).expect("it parses") else {
            panic!("expected serve");
        };
        assert!(!plain.bootstrap_admin);
        assert!(
            parse_words(&["status", "--data-dir", "/data", "--bootstrap-admin"]).is_err(),
            "a bootstrap flag on a one-shot command is a mistake"
        );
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
    fn the_admin_commands_need_only_a_data_dir() {
        assert_eq!(
            parse_words(&["status", "--data-dir", "/data"]).unwrap(),
            Mode::Status {
                data_dir: PathBuf::from("/data")
            }
        );
        assert_eq!(
            parse_words(&["doctor", "--data-dir", "/data"]).unwrap(),
            Mode::Doctor {
                data_dir: PathBuf::from("/data")
            }
        );
        assert_eq!(
            parse_words(&["migrate", "--data-dir", "/data"]).unwrap(),
            Mode::Migrate {
                data_dir: PathBuf::from("/data")
            }
        );
        assert!(
            parse_words(&["status", "--data-dir", "/data", "--bind", "0.0.0.0:1"]).is_err(),
            "a listener flag on a one-shot command is a mistake"
        );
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
