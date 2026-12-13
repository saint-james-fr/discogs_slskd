//! Version check against a published `dist-manifest.json` (Help → About). Pure parse + compare; shells fetch bytes.

use serde::{Deserialize, Serialize};
use specta::Type;

/// Where the latest manifest lives. Shells fetch this; the UI never talks to GitHub.
pub const MANIFEST_URL: &str =
    "https://github.com/saint-james-fr/discogs_slskd/releases/latest/download/dist-manifest.json";

const COMPOSE_HINT: &str = "docker compose pull && docker compose up -d";

/// Which artifact this process should offer. The shell picks it; the UI does not.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, Type)]
#[serde(rename_all = "kebab-case")]
pub enum UpdateChannel {
    DesktopMacosAarch64,
    DesktopMacosX64,
    DesktopWindowsNsis,
    DaemonLinuxX64,
    DaemonMacosArm64,
    DaemonMacosX64,
    DaemonWindowsX64,
    ServerGhcr,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum UpdateStatusDto {
    UpToDate,
    Available,
    Unknown,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Type)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum UpdateActionDto {
    OpenUrl { url: String },
    ShowPull { image: String, compose_hint: String },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct UpdateCheckDto {
    pub status: UpdateStatusDto,
    pub current: String,
    pub latest: Option<String>,
    pub notes_url: Option<String>,
    pub action: Option<UpdateActionDto>,
    /// Set when `status` is `unknown`: parse/network detail for diagnostics, not a toast.
    pub detail: Option<String>,
}

#[derive(Debug, Deserialize)]
struct Manifest {
    version: String,
    notes_url: String,
    channels: Channels,
}

#[derive(Debug, Deserialize)]
struct Channels {
    #[serde(rename = "desktop-macos-aarch64")]
    desktop_macos_aarch64: Option<Artifact>,
    #[serde(rename = "desktop-macos-x64")]
    desktop_macos_x64: Option<Artifact>,
    #[serde(rename = "desktop-windows-nsis")]
    desktop_windows_nsis: Option<Artifact>,
    #[serde(rename = "daemon-linux-x64")]
    daemon_linux_x64: Option<Artifact>,
    #[serde(rename = "daemon-macos-arm64")]
    daemon_macos_arm64: Option<Artifact>,
    #[serde(rename = "daemon-macos-x64")]
    daemon_macos_x64: Option<Artifact>,
    #[serde(rename = "daemon-windows-x64")]
    daemon_windows_x64: Option<Artifact>,
    #[serde(rename = "server-ghcr")]
    server_ghcr: Option<ImageChannel>,
}

#[derive(Debug, Deserialize)]
struct Artifact {
    url: String,
}

#[derive(Debug, Deserialize)]
struct ImageChannel {
    image: String,
}

/// Compare the running version to a manifest body. No I/O.
#[must_use]
pub fn evaluate(current: &str, channel: UpdateChannel, body: &str) -> UpdateCheckDto {
    let current = current.trim().trim_start_matches('v');
    let parsed = match serde_json::from_str::<Manifest>(body) {
        Ok(manifest) => manifest,
        Err(error) => {
            return UpdateCheckDto {
                status: UpdateStatusDto::Unknown,
                current: current.to_owned(),
                latest: None,
                notes_url: None,
                action: None,
                detail: Some(format!("manifest: {error}")),
            };
        }
    };

    let latest = parsed.version.trim().trim_start_matches('v').to_owned();
    let Some(order) = cmp_semver(&latest, current) else {
        return UpdateCheckDto {
            status: UpdateStatusDto::Unknown,
            current: current.to_owned(),
            latest: Some(latest),
            notes_url: Some(parsed.notes_url),
            action: None,
            detail: Some("could not compare versions".to_owned()),
        };
    };

    if order != std::cmp::Ordering::Greater {
        return UpdateCheckDto {
            status: UpdateStatusDto::UpToDate,
            current: current.to_owned(),
            latest: Some(latest),
            notes_url: Some(parsed.notes_url),
            action: None,
            detail: None,
        };
    }

    let action = match channel_action(channel, &parsed.channels) {
        Ok(action) => Some(action),
        Err(detail) => {
            return UpdateCheckDto {
                status: UpdateStatusDto::Unknown,
                current: current.to_owned(),
                latest: Some(latest),
                notes_url: Some(parsed.notes_url),
                action: None,
                detail: Some(detail),
            };
        }
    };

    UpdateCheckDto {
        status: UpdateStatusDto::Available,
        current: current.to_owned(),
        latest: Some(latest),
        notes_url: Some(parsed.notes_url),
        action,
        detail: None,
    }
}

fn channel_action(channel: UpdateChannel, channels: &Channels) -> Result<UpdateActionDto, String> {
    match channel {
        UpdateChannel::ServerGhcr => {
            let image = channels
                .server_ghcr
                .as_ref()
                .ok_or_else(|| "manifest missing channel server-ghcr".to_owned())?;
            Ok(UpdateActionDto::ShowPull {
                image: image.image.clone(),
                compose_hint: COMPOSE_HINT.to_owned(),
            })
        }
        UpdateChannel::DesktopMacosAarch64 => open_url(
            channels.desktop_macos_aarch64.as_ref(),
            "desktop-macos-aarch64",
        ),
        UpdateChannel::DesktopMacosX64 => {
            open_url(channels.desktop_macos_x64.as_ref(), "desktop-macos-x64")
        }
        UpdateChannel::DesktopWindowsNsis => open_url(
            channels.desktop_windows_nsis.as_ref(),
            "desktop-windows-nsis",
        ),
        UpdateChannel::DaemonLinuxX64 => {
            open_url(channels.daemon_linux_x64.as_ref(), "daemon-linux-x64")
        }
        UpdateChannel::DaemonMacosArm64 => {
            open_url(channels.daemon_macos_arm64.as_ref(), "daemon-macos-arm64")
        }
        UpdateChannel::DaemonMacosX64 => {
            open_url(channels.daemon_macos_x64.as_ref(), "daemon-macos-x64")
        }
        UpdateChannel::DaemonWindowsX64 => {
            open_url(channels.daemon_windows_x64.as_ref(), "daemon-windows-x64")
        }
    }
}

fn open_url(artifact: Option<&Artifact>, key: &str) -> Result<UpdateActionDto, String> {
    let artifact = artifact.ok_or_else(|| format!("manifest missing channel {key}"))?;
    Ok(UpdateActionDto::OpenUrl {
        url: artifact.url.clone(),
    })
}

fn cmp_semver(left: &str, right: &str) -> Option<std::cmp::Ordering> {
    Some(parse_semver(left)?.cmp(&parse_semver(right)?))
}

fn parse_semver(value: &str) -> Option<(u64, u64, u64)> {
    let core = value.split(['-', '+']).next()?;
    let mut parts = core.split('.');
    let major = parts.next()?.parse().ok()?;
    let minor = parts.next()?.parse().ok()?;
    let patch = parts.next()?.parse().ok()?;
    if parts.next().is_some() {
        return None;
    }
    Some((major, minor, patch))
}

#[cfg(test)]
mod tests {
    use super::*;

    const FIXTURE: &str = r#"{
      "version": "2.2.0",
      "notes_url": "https://github.com/saint-james-fr/discogs_slskd/releases/tag/v2.2.0",
      "channels": {
        "desktop-macos-aarch64": {
          "url": "https://github.com/saint-james-fr/discogs_slskd/releases/download/v2.2.0/darksoulseek_2.2.0_aarch64.dmg",
          "sha256": "abc"
        },
        "server-ghcr": {
          "image": "ghcr.io/saint-james-fr/darksoulseek:2.2.0"
        }
      }
    }"#;

    #[test]
    fn available_opens_the_channel_url() {
        let result = evaluate("2.1.0", UpdateChannel::DesktopMacosAarch64, FIXTURE);
        assert_eq!(result.status, UpdateStatusDto::Available);
        assert_eq!(result.latest.as_deref(), Some("2.2.0"));
        assert_eq!(
            result.action,
            Some(UpdateActionDto::OpenUrl {
                url: "https://github.com/saint-james-fr/discogs_slskd/releases/download/v2.2.0/darksoulseek_2.2.0_aarch64.dmg"
                    .to_owned()
            })
        );
    }

    #[test]
    fn server_channel_shows_pull() {
        let result = evaluate("2.1.0", UpdateChannel::ServerGhcr, FIXTURE);
        assert_eq!(result.status, UpdateStatusDto::Available);
        assert_eq!(
            result.action,
            Some(UpdateActionDto::ShowPull {
                image: "ghcr.io/saint-james-fr/darksoulseek:2.2.0".to_owned(),
                compose_hint: COMPOSE_HINT.to_owned(),
            })
        );
    }

    #[test]
    fn same_version_is_up_to_date() {
        let result = evaluate("2.2.0", UpdateChannel::DesktopMacosAarch64, FIXTURE);
        assert_eq!(result.status, UpdateStatusDto::UpToDate);
        assert!(result.action.is_none());
    }

    #[test]
    fn missing_channel_is_unknown() {
        let result = evaluate("2.1.0", UpdateChannel::DesktopWindowsNsis, FIXTURE);
        assert_eq!(result.status, UpdateStatusDto::Unknown);
        assert!(result.detail.is_some());
    }

    #[test]
    fn bad_json_is_unknown() {
        let result = evaluate("2.1.0", UpdateChannel::DesktopMacosAarch64, "{");
        assert_eq!(result.status, UpdateStatusDto::Unknown);
    }
}
