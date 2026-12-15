//! Desktop shell for GitMentat.
//!
//! The app starts the compiled Bun server (the "sidecar", `gat-server`) on a
//! free loopback port, tells the webview where it is through an
//! initialization script, and stops the server when the app exits. The
//! webview talks to the server over HTTP and WebSocket; its only IPC
//! permission is the native folder picker of the dialog plugin ("Add
//! repository") and the relaunch after an update. External links are opened
//! in the system browser from here. In-app updates live in `updater`.

use std::collections::VecDeque;
use std::io::{BufRead, BufReader, Read};
use std::net::{Ipv4Addr, TcpListener};
use std::path::PathBuf;
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use tauri::webview::{NewWindowResponse, PageLoadEvent};
use tauri::{AppHandle, Manager, RunEvent, Url, WebviewUrl, WebviewWindowBuilder};
use tauri_plugin_opener::OpenerExt;
use tauri_plugin_window_state::StateFlags;

mod updater;

const MAIN_WINDOW: &str = "main";
const SIDECAR_NAME: &str = "gat-server";
/// How many of the server's last output lines are kept to show if it dies.
const LOG_LINES: usize = 40;

/// The running server process and what the window needs to know about it.
pub(crate) struct Sidecar {
    child: Mutex<Option<Child>>,
    /// Held open for the server's lifetime: when this pipe closes (the app
    /// exits or crashes), the server exits too (GAT_EXIT_ON_STDIN_EOF).
    stdin: Mutex<Option<ChildStdin>>,
    log: Mutex<VecDeque<String>>,
    /// Set once the server exited on its own: JS that tells the page.
    exit_script: Mutex<Option<String>>,
    /// True while the app is shutting down, so the exit is not reported.
    stopping: AtomicBool,
}

impl Sidecar {
    fn push_log(&self, line: String) {
        let mut log = self.log.lock().unwrap();
        if log.len() == LOG_LINES {
            log.pop_front();
        }
        log.push_back(line);
    }

    /// Stops the server: SIGTERM, a short grace period, then SIGKILL.
    pub(crate) fn stop(&self) {
        self.stopping.store(true, Ordering::SeqCst);
        drop(self.stdin.lock().unwrap().take());
        let Some(mut child) = self.child.lock().unwrap().take() else {
            return;
        };
        #[cfg(unix)]
        unsafe {
            libc::kill(child.id() as libc::pid_t, libc::SIGTERM);
        }
        let deadline = Instant::now() + Duration::from_millis(1500);
        while Instant::now() < deadline {
            if matches!(child.try_wait(), Ok(Some(_))) {
                return;
            }
            thread::sleep(Duration::from_millis(50));
        }
        let _ = child.kill();
        let _ = child.wait();
    }
}

/// Asks the OS for a free loopback port. The listener is closed right away and
/// the port handed to the server; the window between the two is tiny, and if
/// another process takes the port the server exits and the window says so.
fn free_port() -> std::io::Result<u16> {
    Ok(TcpListener::bind((Ipv4Addr::LOCALHOST, 0))?
        .local_addr()?
        .port())
}

/// The sidecar sits next to the app binary (Tauri copies `externalBin` there
/// in dev and in bundles, without the target-triple suffix).
fn sidecar_path() -> std::io::Result<PathBuf> {
    let exe = std::env::current_exe()?;
    let dir = exe
        .parent()
        .ok_or_else(|| std::io::Error::other("app binary has no parent directory"))?;
    let name = if cfg!(windows) {
        format!("{SIDECAR_NAME}.exe")
    } else {
        SIDECAR_NAME.to_string()
    };
    Ok(dir.join(name))
}

fn spawn_sidecar(port: u16) -> std::io::Result<Child> {
    let mut cmd = Command::new(sidecar_path()?);
    cmd.env("GAT_PORT", port.to_string())
        .env("GAT_HOST", "127.0.0.1")
        .env("GAT_EXIT_ON_STDIN_EOF", "1")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        // The server is a console program; without this, Windows opens an
        // empty console window next to the app for as long as it runs.
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    #[cfg(target_os = "linux")]
    {
        use std::os::unix::process::CommandExt;
        // Belt and braces with the stdin pipe: the kernel kills the server
        // when the thread that started it (the main thread) dies. SIGKILL,
        // not SIGTERM: when an AppImage dies its FUSE mount goes away, and a
        // server running from it can hang in its own signal handler.
        unsafe {
            cmd.pre_exec(|| {
                if libc::prctl(libc::PR_SET_PDEATHSIG, libc::SIGKILL) == -1 {
                    return Err(std::io::Error::last_os_error());
                }
                Ok(())
            });
        }
    }
    cmd.spawn()
}

/// Copies a server output stream to our stderr and into the log ring.
fn pump<R: Read + Send + 'static>(stream: R, sidecar: Arc<Sidecar>) {
    thread::spawn(move || {
        for line in BufReader::new(stream).lines() {
            let Ok(line) = line else { break };
            eprintln!("[gat-server] {line}");
            sidecar.push_log(line);
        }
    });
}

fn exit_script(code: Option<i32>, log: &VecDeque<String>) -> String {
    let payload = serde_json::json!({
        "code": code,
        "log": log.iter().cloned().collect::<Vec<_>>().join("\n"),
    });
    format!("window.__GAT_SERVER_EXIT__ = {payload}; window.dispatchEvent(new Event(\"gat:server-exit\"));")
}

/// Waits for the server to exit; if that was not part of shutting down, tells
/// the page (now and on every later page load) so it can say so.
fn watch_exit(app: AppHandle, sidecar: Arc<Sidecar>) {
    thread::spawn(move || loop {
        thread::sleep(Duration::from_millis(250));
        let status = {
            let mut guard = sidecar.child.lock().unwrap();
            let Some(child) = guard.as_mut() else { return };
            match child.try_wait() {
                Ok(Some(status)) => {
                    guard.take();
                    status
                }
                Ok(None) => continue,
                Err(e) => {
                    eprintln!("[gitmentat] cannot wait for the server: {e}");
                    return;
                }
            }
        };
        if sidecar.stopping.load(Ordering::SeqCst) {
            return;
        }
        eprintln!("[gitmentat] server exited: {status}");
        // Let the output pumps drain the last lines before reporting.
        thread::sleep(Duration::from_millis(200));
        let script = exit_script(status.code(), &sidecar.log.lock().unwrap());
        *sidecar.exit_script.lock().unwrap() = Some(script.clone());
        if let Some(win) = app.get_webview_window(MAIN_WINDOW) {
            let _ = win.eval(script);
        }
        return;
    });
}

/// The app's own pages: the bundled UI (tauri://localhost, or
/// http(s)://tauri.localhost on Windows) and, in development, the Vite server.
fn is_app_url(url: &Url, dev_url: Option<&Url>) -> bool {
    if url.scheme() == "tauri" && url.host_str() == Some("localhost") {
        return true;
    }
    if matches!(url.scheme(), "http" | "https") && url.host_str() == Some("tauri.localhost") {
        return true;
    }
    if let Some(dev) = dev_url {
        return url.origin() == dev.origin();
    }
    false
}

/// Hands an http(s) link to the system browser. Anything else is dropped.
fn open_external(app: &AppHandle, url: &Url) {
    if matches!(url.scheme(), "http" | "https") {
        if let Err(e) = app.opener().open_url(url.as_str(), None::<&str>) {
            eprintln!("[gitmentat] cannot open {url}: {e}");
        }
    }
}

fn create_main_window(
    app: &AppHandle,
    server_url: &str,
    sidecar: Arc<Sidecar>,
) -> tauri::Result<()> {
    let dev_url = app
        .config()
        .build
        .dev_url
        .clone()
        .filter(|_| cfg!(debug_assertions));
    let nav_app = app.clone();
    let nav_dev = dev_url.clone();
    let popup_app = app.clone();
    let init = format!(
        "window.__GAT_SERVER_URL__ = {};",
        serde_json::to_string(server_url).unwrap()
    );

    WebviewWindowBuilder::new(app, MAIN_WINDOW, WebviewUrl::App("index.html".into()))
        .title("GitMentat")
        .inner_size(1440.0, 900.0)
        .min_inner_size(900.0, 560.0)
        .initialization_script(init)
        .on_navigation(move |url| {
            if is_app_url(url, nav_dev.as_ref()) {
                return true;
            }
            open_external(&nav_app, url);
            false
        })
        .on_new_window(move |url, _features| {
            // target="_blank" links: never a second webview.
            open_external(&popup_app, &url);
            NewWindowResponse::Deny
        })
        .on_page_load(move |win, payload| {
            if payload.event() == PageLoadEvent::Finished {
                if let Some(script) = sidecar.exit_script.lock().unwrap().clone() {
                    let _ = win.eval(script);
                }
            }
        })
        .build()?;
    Ok(())
}

/// What is remembered about the window between runs. Under Wayland only the
/// maximized state: apps cannot place their windows there, and with
/// client-side decorations the reported size includes the title bar and
/// shadow, so restoring it would grow the window on every start (seen under
/// WSLg). Elsewhere, size and position too.
fn window_state_flags() -> StateFlags {
    if cfg!(target_os = "linux") && std::env::var_os("WAYLAND_DISPLAY").is_some() {
        StateFlags::MAXIMIZED
    } else {
        StateFlags::all() - StateFlags::VISIBLE
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
/// Commands of the gitmentat CLI (src/cli/commands.ts). The CLI lives in the
/// sidecar (`gat-server <command>`); `gitmentat <command>` forwards to it.
const CLI_COMMANDS: &[&str] = &[
    "info", "state", "repo", "tab", "status", "ci", "agents", "prs", "timeline", "snapshot",
    "focus", "settings", "serve", "version", "help", "cli",
];

/// `gitmentat <command> ...` runs the CLI instead of opening a window, so the
/// installed app's binary (on PATH from the .deb, or the AppImage) is also
/// the CLI. `gitmentat cli <command>` is the same, for scripts that want to be
/// explicit. Unix only: on Windows the app is a GUI program without a
/// console, so the CLI is `gat-server.exe` next to it (docs/cli.md).
#[cfg(unix)]
fn forward_cli_args() {
    use std::os::unix::process::CommandExt;
    let args: Vec<std::ffi::OsString> = std::env::args_os().skip(1).collect();
    let Some(first) = args.first().and_then(|a| a.to_str()) else {
        return;
    };
    if !CLI_COMMANDS.contains(&first) {
        return;
    }
    let rest = if first == "cli" {
        &args[1..]
    } else {
        &args[..]
    };
    let err = match sidecar_path() {
        Ok(path) => Command::new(path).args(rest).exec(),
        Err(e) => e,
    };
    eprintln!("gitmentat: cannot start the CLI ({SIDECAR_NAME}): {err}");
    std::process::exit(1);
}

pub fn run() {
    #[cfg(unix)]
    forward_cli_args();
    let sidecar = Arc::new(Sidecar {
        child: Mutex::new(None),
        stdin: Mutex::new(None),
        log: Mutex::new(VecDeque::new()),
        exit_script: Mutex::new(None),
        stopping: AtomicBool::new(false),
    });
    let setup_sidecar = sidecar.clone();
    let mut context = tauri::generate_context!();
    updater::apply_endpoint_override(&mut context);

    let app = tauri::Builder::default()
        // Native folder picker for "Add repository" (capability: dialog:allow-open).
        .plugin(tauri_plugin_dialog::init())
        // Links are handled natively (on_navigation / on_new_window below); the
        // plugin's injected click handler would need IPC, which the page lacks.
        .plugin(
            tauri_plugin_opener::Builder::new()
                .open_js_links_on_click(false)
                .build(),
        )
        .plugin(
            tauri_plugin_window_state::Builder::default()
                .with_state_flags(window_state_flags())
                .build(),
        )
        // In-app updates: the UI checks and installs through the commands in
        // `updater`, and relaunches with the process plugin
        // (capability: process:allow-restart).
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .manage(updater::PendingUpdate::default())
        .manage(sidecar.clone())
        .invoke_handler(tauri::generate_handler![
            updater::update_check,
            updater::update_install
        ])
        .setup(move |app| {
            let sidecar = setup_sidecar;
            let port = free_port()?;
            match spawn_sidecar(port) {
                Ok(mut child) => {
                    if let Some(out) = child.stdout.take() {
                        pump(out, sidecar.clone());
                    }
                    if let Some(err) = child.stderr.take() {
                        pump(err, sidecar.clone());
                    }
                    *sidecar.stdin.lock().unwrap() = child.stdin.take();
                    *sidecar.child.lock().unwrap() = Some(child);
                    watch_exit(app.handle().clone(), sidecar.clone());
                }
                Err(e) => {
                    // Show the window anyway, with the reason the server is missing.
                    let msg = format!(
                        "Could not start the server ({}): {e}",
                        sidecar_path()
                            .map(|p| p.display().to_string())
                            .unwrap_or_default()
                    );
                    eprintln!("[gitmentat] {msg}");
                    sidecar.push_log(msg);
                    *sidecar.exit_script.lock().unwrap() =
                        Some(exit_script(None, &sidecar.log.lock().unwrap()));
                }
            }
            create_main_window(app.handle(), &format!("http://127.0.0.1:{port}"), sidecar)?;
            Ok(())
        })
        .build(context)
        .expect("error while building the GitMentat app");

    app.run(move |_app, event| {
        if let RunEvent::Exit = event {
            sidecar.stop();
        }
    });
}
