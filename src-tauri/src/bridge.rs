use std::env;
use std::io::{BufRead, BufReader, Read};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::{mpsc, Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};

const HANDSHAKE_TIMEOUT: Duration = Duration::from_secs(15);
const GRACEFUL_EXIT_WAIT: Duration = Duration::from_millis(250);
const STDERR_TAIL_MAX_BYTES: usize = 2048;
const FALLBACK_UV_PATHS: &[&str] = &["/opt/homebrew/bin/uv", "/usr/local/bin/uv"];

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct BridgeConfig {
    pub port: u16,
    pub token: String,
}

pub fn parse_handshake_line(line: &str) -> Result<BridgeConfig, String> {
    let trimmed = line.trim();
    if trimmed.is_empty() {
        return Err("Python bridge sent an empty handshake line.".to_string());
    }
    let config: BridgeConfig = serde_json::from_str(trimmed)
        .map_err(|err| format!("Invalid Python bridge handshake JSON: {err}"))?;
    if config.port == 0 {
        return Err("Python bridge handshake port must be greater than 0.".to_string());
    }
    if config.token.trim().is_empty() {
        return Err("Python bridge handshake token must be non-empty.".to_string());
    }
    Ok(config)
}

fn is_executable_file(path: &Path) -> bool {
    if !path.is_file() {
        return false;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if let Ok(metadata) = path.metadata() {
            return metadata.permissions().mode() & 0o111 != 0;
        }
        return false;
    }
    #[cfg(not(unix))]
    {
        true
    }
}

fn resolve_uv_binary_from(
    path_var: Option<&std::ffi::OsStr>,
    home_dir: Option<&Path>,
) -> Result<PathBuf, String> {
    if let Some(path_var) = path_var {
        for dir in env::split_paths(path_var) {
            let candidate = dir.join("uv");
            if is_executable_file(&candidate) {
                return Ok(candidate);
            }
        }
    }
    let mut fallbacks: Vec<PathBuf> = FALLBACK_UV_PATHS.iter().map(PathBuf::from).collect();
    if let Some(home) = home_dir {
        fallbacks.push(home.join(".local/bin/uv"));
        fallbacks.push(home.join(".cargo/bin/uv"));
    }
    for candidate in &fallbacks {
        if is_executable_file(candidate) {
            return Ok(candidate.clone());
        }
    }
    let checked: Vec<String> = fallbacks
        .iter()
        .map(|p| p.display().to_string())
        .collect();
    Err(format!(
        "Could not locate `uv` binary (checked PATH and {}).",
        checked.join(", ")
    ))
}

pub fn resolve_uv_binary() -> Result<PathBuf, String> {
    let path_var = env::var_os("PATH");
    let home_dir = env::var_os("HOME").map(PathBuf::from);
    resolve_uv_binary_from(path_var.as_deref(), home_dir.as_deref())
}

fn append_stderr_tail(tail: &Arc<Mutex<Vec<u8>>>, chunk: &[u8]) {
    let Ok(mut buf) = tail.lock() else {
        return;
    };
    buf.extend_from_slice(chunk);
    if buf.len() > STDERR_TAIL_MAX_BYTES {
        let excess = buf.len() - STDERR_TAIL_MAX_BYTES;
        buf.drain(0..excess);
    }
}

fn format_error_with_stderr(
    base: String,
    stderr_tail: &Arc<Mutex<Vec<u8>>>,
    stderr_thread: Option<thread::JoinHandle<()>>,
) -> String {
    if let Some(handle) = stderr_thread {
        let _ = handle.join();
    }
    let tail_text = stderr_tail
        .lock()
        .map(|buf| String::from_utf8_lossy(&buf).trim().to_string())
        .unwrap_or_default();
    if tail_text.is_empty() {
        base
    } else {
        format!("{base}\nBridge stderr:\n{tail_text}")
    }
}

fn has_pyproject(dir: &Path) -> bool {
    dir.join("pyproject.toml").is_file()
}

fn resolve_bridge_dir_with_override(
    env_override: Option<&Path>,
    resource_dir: Option<&Path>,
) -> Result<PathBuf, String> {
    if let Some(override_path) = env_override {
        if has_pyproject(override_path) {
            return Ok(override_path.to_path_buf());
        }
        return Err(format!(
            "MAKE_IT_TIDY_BRIDGE_DIR ({}) does not contain pyproject.toml.",
            override_path.display()
        ));
    }

    if let Some(res_dir) = resource_dir {
        let bundled = res_dir.join("bridge");
        if has_pyproject(&bundled) {
            return Ok(bundled);
        }
    }

    let dev_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../bridge");
    if has_pyproject(&dev_dir) {
        return Ok(dev_dir);
    }

    Err(format!(
        "Could not locate Python bridge directory containing pyproject.toml (checked MAKE_IT_TIDY_BRIDGE_DIR, bundled resources, and {}).",
        dev_dir.display()
    ))
}

pub fn resolve_bridge_dir(resource_dir: Option<&Path>) -> Result<PathBuf, String> {
    let env_override = env::var_os("MAKE_IT_TIDY_BRIDGE_DIR")
        .filter(|value| !value.is_empty())
        .map(PathBuf::from);
    resolve_bridge_dir_with_override(env_override.as_deref(), resource_dir)
}

#[cfg(unix)]
const SIGKILL: i32 = 9;

#[cfg(unix)]
extern "C" {
    fn kill(pid: i32, sig: i32) -> i32;
}

#[cfg(unix)]
fn kill_process_group(pid: u32) {
    if let Ok(pgid) = i32::try_from(pid) {
        if pgid > 0 {
            // SAFETY: Negative PID targets the child's dedicated process group created via
            // `process_group(0)` while `child` has not yet been reaped.
            unsafe {
                kill(-pgid, SIGKILL);
            }
        }
    }
}

fn shutdown_child(child: &mut Child, stdin: &mut Option<ChildStdin>) {
    // Closing stdin triggers the bridge's EOF watcher for graceful cleanup.
    drop(stdin.take());

    let deadline = Instant::now() + GRACEFUL_EXIT_WAIT;
    loop {
        match child.try_wait() {
            Ok(Some(_)) => return,
            Ok(None) => {
                if Instant::now() >= deadline {
                    break;
                }
                thread::sleep(Duration::from_millis(10));
            }
            Err(_) => break,
        }
    }

    #[cfg(unix)]
    kill_process_group(child.id());
    let _ = child.kill();
    let _ = child.wait();
}

pub struct BridgeProcess {
    child: Option<Child>,
    stdin: Option<ChildStdin>,
    config: BridgeConfig,
}

impl BridgeProcess {
    fn spawn_command(mut command: Command, timeout: Duration) -> Result<Self, String> {
        // Put the bridge in its own process group so forced shutdown kills both `uv` and
        // its grandchild `python` process on Unix.
        #[cfg(unix)]
        {
            use std::os::unix::process::CommandExt;
            command.process_group(0);
        }

        let mut child = command
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|err| format!("Failed to spawn Python bridge: {err}"))?;

        let mut stdin = child.stdin.take();
        let stderr_tail = Arc::new(Mutex::new(Vec::<u8>::new()));
        let stderr_thread = child.stderr.take().and_then(|mut stderr| {
            let tail = Arc::clone(&stderr_tail);
            thread::Builder::new()
                .name("make-it-tidy-bridge-stderr".to_string())
                .spawn(move || {
                    let mut chunk = [0u8; 512];
                    loop {
                        match stderr.read(&mut chunk) {
                            Ok(0) | Err(_) => break,
                            Ok(n) => append_stderr_tail(&tail, &chunk[..n]),
                        }
                    }
                })
                .ok()
        });

        let stdout = match child.stdout.take() {
            Some(stdout) => stdout,
            None => {
                shutdown_child(&mut child, &mut stdin);
                return Err(format_error_with_stderr(
                    "Failed to capture Python bridge stdout pipe.".to_string(),
                    &stderr_tail,
                    stderr_thread,
                ));
            }
        };

        let (tx, rx) = mpsc::channel();
        if let Err(err) = thread::Builder::new()
            .name("make-it-tidy-bridge-stdout".to_string())
            .spawn(move || {
                let mut reader = BufReader::new(stdout);
                let mut first_line = String::new();
                let result = match reader.read_line(&mut first_line) {
                    Ok(0) => Err("Python bridge exited before sending handshake.".to_string()),
                    Ok(_) => parse_handshake_line(&first_line),
                    Err(err) => Err(format!("Failed reading Python bridge handshake: {err}")),
                };
                let _ = tx.send(result);

                // Drain any subsequent stdout so the child never blocks on a full pipe.
                let mut sink = String::new();
                loop {
                    sink.clear();
                    match reader.read_line(&mut sink) {
                        Ok(0) | Err(_) => break,
                        Ok(_) => {}
                    }
                }
            })
        {
            shutdown_child(&mut child, &mut stdin);
            return Err(format_error_with_stderr(
                format!("Failed to spawn Python bridge stdout reader thread: {err}"),
                &stderr_tail,
                stderr_thread,
            ));
        }

        let config = match rx.recv_timeout(timeout) {
            Ok(Ok(cfg)) => cfg,
            Ok(Err(err)) => {
                shutdown_child(&mut child, &mut stdin);
                return Err(format_error_with_stderr(err, &stderr_tail, stderr_thread));
            }
            Err(mpsc::RecvTimeoutError::Timeout) => {
                shutdown_child(&mut child, &mut stdin);
                return Err(format_error_with_stderr(
                    format!(
                        "Timed out after {}s waiting for Python bridge handshake.",
                        timeout.as_secs()
                    ),
                    &stderr_tail,
                    stderr_thread,
                ));
            }
            Err(mpsc::RecvTimeoutError::Disconnected) => {
                shutdown_child(&mut child, &mut stdin);
                return Err(format_error_with_stderr(
                    "Python bridge stdout reader disconnected unexpectedly.".to_string(),
                    &stderr_tail,
                    stderr_thread,
                ));
            }
        };

        // Keep stderr_thread running detached so the child never blocks on a full stderr pipe.
        drop(stderr_thread);

        Ok(Self {
            child: Some(child),
            stdin,
            config,
        })
    }

    pub fn spawn(resource_dir: Option<&Path>) -> Result<Self, String> {
        let uv_bin = resolve_uv_binary()?;
        let bridge_dir = resolve_bridge_dir(resource_dir)?;
        let mut command = Command::new(&uv_bin);
        command.current_dir(&bridge_dir).arg("run");
        if bridge_dir.join(".venv").is_dir() {
            command.arg("--no-sync");
        }
        command
            .arg("--project")
            .arg(&bridge_dir)
            .args(["python", "-m", "make_it_tidy"]);
        Self::spawn_command(command, HANDSHAKE_TIMEOUT)
    }

    pub fn config(&self) -> BridgeConfig {
        self.config.clone()
    }

    pub fn shutdown(&mut self) {
        if let Some(mut child) = self.child.take() {
            shutdown_child(&mut child, &mut self.stdin);
        } else {
            drop(self.stdin.take());
        }
    }
}

impl Drop for BridgeProcess {
    fn drop(&mut self) {
        self.shutdown();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_valid_handshake_json() {
        let cfg = parse_handshake_line(r#"{"port":54321,"token":"abc123"}"#).unwrap();
        assert_eq!(cfg.port, 54321);
        assert_eq!(cfg.token, "abc123");
    }

    #[test]
    fn rejects_invalid_handshake_json() {
        assert!(parse_handshake_line("not json").is_err());
        assert!(parse_handshake_line(r#"{"port":0,"token":""}"#).is_err());
        assert!(parse_handshake_line(r#"{"port":54321,"token":"   "}"#).is_err());
        assert!(parse_handshake_line("").is_err());
    }

    #[test]
    fn resolves_bridge_dir_and_rejects_bad_override() {
        let dev_dir = resolve_bridge_dir_with_override(None, None).unwrap();
        assert!(dev_dir.join("pyproject.toml").is_file());

        let valid_override = resolve_bridge_dir_with_override(Some(&dev_dir), None).unwrap();
        assert_eq!(valid_override, dev_dir);

        let bad_override = Path::new("/nonexistent/make-it-tidy-bridge");
        let err = resolve_bridge_dir_with_override(Some(bad_override), None).unwrap_err();
        assert!(err.contains("MAKE_IT_TIDY_BRIDGE_DIR"));
    }

    #[test]
    fn spawns_reads_handshake_and_shuts_down_child() {
        let mut cmd = Command::new("sh");
        cmd.args(["-c", r#"echo '{"port":54321,"token":"abc123"}'; exec sleep 30"#]);
        let mut process = BridgeProcess::spawn_command(cmd, Duration::from_secs(5)).unwrap();
        assert_eq!(process.config().port, 54321);
        assert_eq!(process.config().token, "abc123");
        assert!(process.stdin.is_some());

        // Child must still be running while BridgeProcess is alive.
        assert!(process.child.as_mut().unwrap().try_wait().unwrap().is_none());

        process.shutdown();
        assert!(process.stdin.is_none());
        assert!(process.child.is_none());
    }

    #[test]
    fn times_out_and_cleans_up_silent_child() {
        let mut cmd = Command::new("sh");
        cmd.args(["-c", "exec sleep 30"]);
        let err = match BridgeProcess::spawn_command(cmd, Duration::from_millis(200)) {
            Ok(_) => panic!("expected handshake timeout error"),
            Err(err) => err,
        };
        assert!(err.contains("Timed out"));
    }

    #[test]
    fn rejects_invalid_handshake_from_child() {
        let mut cmd = Command::new("sh");
        cmd.args(["-c", "echo 'not json'; exec sleep 30"]);
        let err = match BridgeProcess::spawn_command(cmd, Duration::from_secs(5)) {
            Ok(_) => panic!("expected invalid handshake error"),
            Err(err) => err,
        };
        assert!(err.contains("Invalid Python bridge handshake JSON"));
    }

    #[test]
    fn captures_bounded_stderr_on_early_child_exit() {
        let mut cmd = Command::new("sh");
        cmd.args(["-c", "echo 'boom: missing pymobiledevice3' >&2; exit 1"]);
        let err = match BridgeProcess::spawn_command(cmd, Duration::from_secs(5)) {
            Ok(_) => panic!("expected early exit error"),
            Err(err) => err,
        };
        assert!(err.contains("exited before sending handshake"), "err={err}");
        assert!(err.contains("boom: missing pymobiledevice3"), "err={err}");

        let tail = Arc::new(Mutex::new(Vec::<u8>::new()));
        let prefix = vec![b'a'; STDERR_TAIL_MAX_BYTES + 200];
        append_stderr_tail(&tail, &prefix);
        append_stderr_tail(&tail, b"FINAL_LINE");
        let guard = tail.lock().unwrap();
        assert_eq!(guard.len(), STDERR_TAIL_MAX_BYTES);
        assert!(guard.ends_with(b"FINAL_LINE"));
    }

    #[cfg(unix)]
    fn is_process_alive(pid: u32) -> bool {
        let Ok(signed_pid) = i32::try_from(pid) else {
            return false;
        };
        if signed_pid <= 0 {
            return false;
        }
        // SAFETY: signal 0 performs an existence check without delivering a signal.
        unsafe { kill(signed_pid, 0) == 0 }
    }

    #[cfg(unix)]
    #[test]
    fn forced_shutdown_kills_parent_and_grandchild_process_group() {
        let gpid_path = env::temp_dir().join(format!(
            "make-it-tidy-test-gpid-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let _ = std::fs::remove_file(&gpid_path);

        let mut cmd = Command::new("sh");
        cmd.env("GPID_FILE", &gpid_path).args([
            "-c",
            r#"sleep 30 & echo $! > "$GPID_FILE"; echo '{"port":54321,"token":"abc123"}'; wait"#,
        ]);

        let mut process = BridgeProcess::spawn_command(cmd, Duration::from_secs(5)).unwrap();
        let parent_pid = process.child.as_ref().unwrap().id();

        let wait_deadline = Instant::now() + Duration::from_secs(2);
        let grandchild_pid: u32 = loop {
            if let Ok(contents) = std::fs::read_to_string(&gpid_path) {
                if let Ok(pid) = contents.trim().parse::<u32>() {
                    break pid;
                }
            }
            assert!(
                Instant::now() < wait_deadline,
                "timed out waiting for grandchild pid file"
            );
            thread::sleep(Duration::from_millis(10));
        };
        let _ = std::fs::remove_file(&gpid_path);

        assert!(is_process_alive(parent_pid));
        assert!(is_process_alive(grandchild_pid));

        // Neither `sh` nor `sleep` exits on stdin EOF, so shutdown must escalate to group SIGKILL.
        process.shutdown();

        let reap_deadline = Instant::now() + Duration::from_secs(2);
        while (is_process_alive(parent_pid) || is_process_alive(grandchild_pid))
            && Instant::now() < reap_deadline
        {
            thread::sleep(Duration::from_millis(20));
        }

        assert!(
            !is_process_alive(parent_pid),
            "parent process {parent_pid} survived forced shutdown"
        );
        assert!(
            !is_process_alive(grandchild_pid),
            "grandchild process {grandchild_pid} survived forced shutdown"
        );
    }
}
