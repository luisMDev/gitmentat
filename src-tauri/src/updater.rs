//! In-app updates from GitHub releases.
//!
//! The release workflow uploads a `latest.json` manifest with every release;
//! the endpoint in tauri.conf.json (`plugins.updater`) points at the one of the
//! latest release. The UI asks for a check (`update_check`) on startup and
//! every few hours, shows a notice when a newer version exists, and only
//! installs it when the user clicks "Update and restart" (`update_install`).
//! Every download is checked against the public key in tauri.conf.json before
//! it is installed; after a successful install on Linux the UI relaunches the
//! app with the process plugin (on Windows the installer does).
//!
//! Only the NSIS installer (Windows) and the AppImage (Linux) can be replaced
//! in place. For .deb and .msi installs `update_check` still reports a newer
//! version, with `canInstall: false`, so the UI links to the release instead.

use std::sync::{Arc, Mutex};

use serde::Serialize;
use tauri::ipc::Channel;
use tauri::utils::config::BundleType;
use tauri::utils::platform::bundle_type;
use tauri::{AppHandle, Context, Runtime, State, Url};
use tauri_plugin_updater::{Update, UpdaterExt};

use crate::Sidecar;

/// Testing only: points the updater at a manifest served from this machine,
/// e.g. `GITMENTAT_UPDATER_ENDPOINT=http://127.0.0.1:8765/latest.json`. Only
/// loopback URLs are accepted, and downloads must still be signed with the
/// release key, so the override cannot be used to install anything else.
const ENDPOINT_OVERRIDE_ENV: &str = "GITMENTAT_UPDATER_ENDPOINT";

/// The update found by the last check, kept until it is installed.
#[derive(Default)]
pub struct PendingUpdate(Mutex<Option<Update>>);

/// What the UI is told about an available update.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateInfo {
    version: String,
    current_version: String,
    /// The release notes from latest.json (markdown).
    notes: Option<String>,
    /// RFC 3339 publish date.
    date: Option<String>,
    /// False when this install cannot be updated in place (.deb, .msi, or a
    /// binary that was not installed from a bundle).
    can_install: bool,
}

/// The result of a check: the running version, and the newer one if any.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CheckResult {
    current_version: String,
    update: Option<UpdateInfo>,
}

/// Download progress streamed to the UI while an update is installed.
#[derive(Clone, Serialize)]
#[serde(tag = "event", content = "data", rename_all = "camelCase")]
pub enum UpdateProgress {
    #[serde(rename_all = "camelCase")]
    Started {
        content_length: Option<u64>,
    },
    #[serde(rename_all = "camelCase")]
    Progress {
        chunk_length: usize,
    },
    Finished,
}

/// True for the installs the updater can replace in place.
fn can_install_in_place() -> bool {
    match bundle_type() {
        Some(BundleType::Nsis) => true,
        // The updater rewrites the AppImage file itself, found through $APPIMAGE.
        Some(BundleType::AppImage) => std::env::var_os("APPIMAGE").is_some(),
        _ => false,
    }
}

fn is_loopback(url: &Url) -> bool {
    matches!(url.scheme(), "http" | "https")
        && matches!(
            url.host_str(),
            Some("127.0.0.1") | Some("localhost") | Some("[::1]")
        )
}

/// Applies GITMENTAT_UPDATER_ENDPOINT (see ENDPOINT_OVERRIDE_ENV) to the
/// updater configuration before the plugin reads it.
pub fn apply_endpoint_override<R: Runtime>(context: &mut Context<R>) {
    let Some(raw) = std::env::var_os(ENDPOINT_OVERRIDE_ENV) else {
        return;
    };
    let raw = raw.to_string_lossy().into_owned();
    let url = match Url::parse(&raw) {
        Ok(url) if is_loopback(&url) => url,
        _ => {
            eprintln!("[gitmentat] ignoring {ENDPOINT_OVERRIDE_ENV}={raw}: only loopback http(s) URLs are allowed");
            return;
        }
    };
    let plugins = &mut context.config_mut().plugins.0;
    let Some(updater) = plugins.get_mut("updater").and_then(|v| v.as_object_mut()) else {
        return;
    };
    eprintln!("[gitmentat] updater endpoint overridden: {url}");
    updater.insert("endpoints".into(), serde_json::json!([url.as_str()]));
    // A local test server speaks plain http; the signature check still applies.
    updater.insert(
        "dangerousInsecureTransportProtocol".into(),
        serde_json::Value::Bool(url.scheme() == "http"),
    );
}

/// Checks the release manifest. Resolves the running version and the newer
/// one, `update: null` when the app is up to date.
#[tauri::command]
pub async fn update_check(
    app: AppHandle,
    pending: State<'_, PendingUpdate>,
    sidecar: State<'_, Arc<Sidecar>>,
) -> Result<CheckResult, String> {
    let exit_app = app.clone();
    let exit_sidecar = sidecar.inner().clone();
    let updater = app
        .updater_builder()
        // Windows only: runs right before the installer starts and this
        // process exits. The installer must be able to overwrite the server
        // binary, so the server is stopped first.
        .on_before_exit(move || {
            exit_sidecar.stop();
            exit_app.cleanup_before_exit();
        })
        .build()
        .map_err(|e| e.to_string())?;
    let update = updater.check().await.map_err(|e| e.to_string())?;
    let info = update.as_ref().map(|u| UpdateInfo {
        version: u.version.clone(),
        current_version: u.current_version.clone(),
        notes: u.body.clone(),
        date: u.date.and_then(|d| {
            d.format(&time::format_description::well_known::Rfc3339)
                .ok()
        }),
        can_install: can_install_in_place(),
    });
    *pending.0.lock().unwrap() = update;
    Ok(CheckResult {
        current_version: app.package_info().version.to_string(),
        update: info,
    })
}

/// Downloads, verifies and installs the update found by the last check. On
/// Linux it resolves once the AppImage is replaced and the UI relaunches the
/// app; on Windows the installer takes over and this process exits.
#[tauri::command]
pub async fn update_install(
    pending: State<'_, PendingUpdate>,
    on_event: Channel<UpdateProgress>,
) -> Result<(), String> {
    if !can_install_in_place() {
        return Err("This installation cannot update itself. Download the new version from the release page.".into());
    }
    let update = pending
        .0
        .lock()
        .unwrap()
        .clone()
        .ok_or("No update to install: check for updates first.")?;
    let mut started = false;
    update
        .download_and_install(
            |chunk_length, content_length| {
                if !started {
                    started = true;
                    let _ = on_event.send(UpdateProgress::Started { content_length });
                }
                let _ = on_event.send(UpdateProgress::Progress { chunk_length });
            },
            || {
                let _ = on_event.send(UpdateProgress::Finished);
            },
        )
        .await
        .map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_loopback_endpoints_are_accepted() {
        let ok = |s: &str| is_loopback(&Url::parse(s).unwrap());
        assert!(ok("http://127.0.0.1:8765/latest.json"));
        assert!(ok("http://localhost:8765/latest.json"));
        assert!(ok("https://[::1]/latest.json"));
        assert!(!ok("https://example.com/latest.json"));
        assert!(!ok("http://127.0.0.1.example.com/latest.json"));
        assert!(!ok("file:///tmp/latest.json"));
    }
}
