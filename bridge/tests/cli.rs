//! Runs the built bridge as a process: exit codes, the exact stderr line, the
//! handshake bytes on the wire, and what the token does and does not touch.

#[cfg(unix)]
use std::io::Write;
use std::path::PathBuf;
use std::process::{Command, Output, Stdio};

const BIN: &str = env!("CARGO_BIN_EXE_latelier-agent-bridge");
const NOT_RUNNING: &str = "L'Atelier is not running or Agent Access is off";
#[cfg(unix)]
const TOKEN_REFUSED: &str = "L'Atelier refused this Agent token. Copy the setup again from L'Atelier \u{2192} Agents (Copy setup again\u{2026}) and paste it into your Agent client.\n";
#[cfg(unix)]
const PROTOCOL_REFUSED: &str = "L'Atelier does not support this bridge's protocol version (this bridge speaks protocol 2). Update L'Atelier, or restart your Agent client so it starts the bridge L'Atelier installed.\n";
#[cfg(unix)]
const RECORD_FAILED: &str = "L'Atelier could not start this session; see its log\n";
#[cfg(unix)]
const SESSION_ENDED: &str = "L'Atelier ended this session (the token was revoked, or the user ended the session).\n";
const UNKNOWN_ARGUMENT: &str = "Unknown argument. Use --version or --doctor, or no argument to run.\n";
#[cfg(windows)]
const MISSING_HOME: &str = "APPDATA";
#[cfg(not(windows))]
const MISSING_HOME: &str = "HOME";

/// The exit-3 line for a cause: the fixed start, then the cause in parentheses, then a newline.
fn not_running(cause: &str) -> String {
    format!("{NOT_RUNNING} ({cause})\n")
}
const SECRET: &str = "s3cret-Token_0123456789";

#[cfg(unix)]
const MISSING_ENDPOINT: &str = "/nonexistent-dir-for-the-bridge-cli-test/agent.sock";
#[cfg(windows)]
const MISSING_ENDPOINT: &str = r"\\.\pipe\latelier-agent-bridge-cli-test-nothing-listens-here";

/// A bridge with a scrubbed environment, so nothing of the developer's own leaks in.
fn bridge() -> Command {
    let mut cmd = Command::new(BIN);
    cmd.env_clear();
    cmd
}

fn run(mut cmd: Command) -> Output {
    cmd.stdin(Stdio::null()).output().unwrap()
}

fn stderr(out: &Output) -> String {
    String::from_utf8_lossy(&out.stderr).into_owned()
}

#[test]
fn a_missing_token_exits_2() {
    let out = run(bridge());
    assert_eq!(out.status.code(), Some(2));
    assert!(stderr(&out).contains("LATELIER_AGENT_TOKEN"));
}

#[test]
fn an_empty_token_exits_2() {
    let mut cmd = bridge();
    cmd.env("LATELIER_AGENT_TOKEN", "");
    assert_eq!(run(cmd).status.code(), Some(2));
}

#[test]
fn a_token_outside_the_alphabet_exits_2_and_is_never_echoed() {
    for bad in ["has space", "quote\"inside", "new\nline", "caf\u{e9}", "a.b", "tok;rm", "back\\slash"] {
        let mut cmd = bridge();
        cmd.env("LATELIER_AGENT_TOKEN", bad).env("LATELIER_AGENT_SOCKET", MISSING_ENDPOINT);
        let out = run(cmd);
        assert_eq!(out.status.code(), Some(2), "{bad:?}");
        assert!(!stderr(&out).contains(bad), "{bad:?} was echoed");
    }
}

#[test]
fn a_token_check_comes_before_the_endpoint_check() {
    let mut cmd = bridge();
    cmd.env("LATELIER_AGENT_TOKEN", "bad token").env("LATELIER_AGENT_SOCKET", MISSING_ENDPOINT);
    assert_eq!(run(cmd).status.code(), Some(2));
}

#[test]
fn an_unreachable_endpoint_exits_3_with_exactly_the_documented_line() {
    let mut cmd = bridge();
    cmd.env("LATELIER_AGENT_TOKEN", SECRET).env("LATELIER_AGENT_SOCKET", MISSING_ENDPOINT);
    let out = run(cmd);
    assert_eq!(out.status.code(), Some(3));
    assert_eq!(
        stderr(&out),
        not_running(&format!("nothing answers at LATELIER_AGENT_SOCKET={MISSING_ENDPOINT}; unset it to use L'Atelier's default"))
    );
    assert!(out.stdout.is_empty());
    assert!(!stderr(&out).contains(SECRET));
}

/// Electron's default endpoint file for a bridge whose environment is only `home`.
fn endpoint_file_under(home: &std::path::Path) -> PathBuf {
    let user_data = if cfg!(target_os = "macos") {
        home.join("Library").join("Application Support").join("L'Atelier")
    } else {
        // Windows reads APPDATA and Linux XDG_CONFIG_HOME, which the no-override tests below both set to `home`.
        home.join("L'Atelier")
    };
    user_data.join("agent").join("endpoint")
}

#[test]
fn no_override_and_no_endpoint_file_exits_3() {
    let home = TempDir::new("nohome");
    let mut cmd = bridge();
    cmd.env("LATELIER_AGENT_TOKEN", SECRET)
        .env("HOME", home.path())
        .env("USERPROFILE", home.path())
        .env("APPDATA", home.path())
        .env("XDG_CONFIG_HOME", home.path());
    let out = run(cmd);
    assert_eq!(out.status.code(), Some(3));
    let file = endpoint_file_under(home.path());
    assert_eq!(stderr(&out), not_running(&format!("no endpoint file at {}", file.display())));
}

#[test]
fn an_empty_endpoint_file_exits_3_and_names_it() {
    let home = TempDir::new("empty");
    let file = endpoint_file_under(home.path());
    std::fs::create_dir_all(file.parent().unwrap()).unwrap();
    std::fs::write(&file, "\n").unwrap();
    let mut cmd = bridge();
    cmd.env("LATELIER_AGENT_TOKEN", SECRET)
        .env("HOME", home.path())
        .env("USERPROFILE", home.path())
        .env("APPDATA", home.path())
        .env("XDG_CONFIG_HOME", home.path());
    let out = run(cmd);
    assert_eq!(out.status.code(), Some(3));
    assert_eq!(stderr(&out), not_running(&format!("the endpoint file at {} is empty", file.display())));
}

#[test]
fn no_override_and_no_home_at_all_exits_3() {
    let mut cmd = bridge();
    cmd.env("LATELIER_AGENT_TOKEN", SECRET);
    let out = run(cmd);
    assert_eq!(out.status.code(), Some(3));
    assert_eq!(stderr(&out), not_running(&format!("cannot find L'Atelier's data folder: {MISSING_HOME} is not set")));
}

#[test]
fn version_prints_the_crate_version_and_the_protocol_and_needs_no_token() {
    let mut cmd = bridge();
    cmd.arg("--version");
    let out = run(cmd);
    assert_eq!(out.status.code(), Some(0));
    assert_eq!(String::from_utf8_lossy(&out.stdout), format!("latelier-agent-bridge {} (handshake protocol 2)\n", env!("CARGO_PKG_VERSION")));
    assert_eq!(stderr(&out), "");
}

#[test]
fn an_unknown_argument_exits_2_with_the_hint_and_does_not_start() {
    for args in [&["--help"][..], &["-v"], &["--doctor", "--version"], &["serve"]] {
        let mut cmd = bridge();
        // A reachable-looking setup, so a start that ignored the argument would not exit 2 by accident.
        cmd.args(args).env("LATELIER_AGENT_TOKEN", SECRET).env("LATELIER_AGENT_SOCKET", MISSING_ENDPOINT);
        let out = run(cmd);
        assert_eq!(out.status.code(), Some(2), "{args:?}");
        assert_eq!(stderr(&out), UNKNOWN_ARGUMENT, "{args:?}");
        assert!(out.stdout.is_empty(), "{args:?}");
    }
}

#[test]
fn doctor_reports_each_check_and_exits_3_when_nothing_answers() {
    let mut cmd = bridge();
    cmd.arg("--doctor").env("LATELIER_AGENT_TOKEN", SECRET).env("LATELIER_AGENT_SOCKET", MISSING_ENDPOINT);
    let out = run(cmd);
    assert_eq!(out.status.code(), Some(3));
    assert_eq!(
        String::from_utf8_lossy(&out.stdout),
        format!(
            "token: set, well formed\nendpoint: LATELIER_AGENT_SOCKET={MISSING_ENDPOINT}\nconnect: nothing answers\ntoken: not checked ({NOT_RUNNING})\n"
        )
    );
    assert_eq!(stderr(&out), "");
}

#[test]
fn doctor_tells_the_token_states_apart_and_exits_2_without_echoing_it() {
    for (value, line) in [(None, "token: not set"), (Some("has space"), "token: malformed")] {
        let mut cmd = bridge();
        cmd.arg("--doctor").env("LATELIER_AGENT_SOCKET", MISSING_ENDPOINT);
        if let Some(value) = value {
            cmd.env("LATELIER_AGENT_TOKEN", value);
        }
        let out = run(cmd);
        assert_eq!(out.status.code(), Some(2), "{value:?}");
        let stdout = String::from_utf8_lossy(&out.stdout).into_owned();
        assert_eq!(stdout.lines().next(), Some(line), "{value:?}");
        if let Some(value) = value {
            assert!(!stdout.contains(value) && !stderr(&out).contains(value), "{value:?} was echoed");
        }
    }
}

#[test]
fn doctor_names_the_endpoint_cause_when_there_is_no_endpoint_file() {
    let home = TempDir::new("docnofile");
    let mut cmd = bridge();
    cmd.arg("--doctor")
        .env("LATELIER_AGENT_TOKEN", SECRET)
        .env("HOME", home.path())
        .env("USERPROFILE", home.path())
        .env("APPDATA", home.path())
        .env("XDG_CONFIG_HOME", home.path());
    let out = run(cmd);
    assert_eq!(out.status.code(), Some(3));
    let file = endpoint_file_under(home.path());
    assert_eq!(
        String::from_utf8_lossy(&out.stdout),
        format!("token: set, well formed\nendpoint: no endpoint file at {}\nconnect: not tried\n", file.display())
    );
}

/// A directory removed when dropped. Names stay short: a Unix socket path has a small limit.
struct TempDir(PathBuf);

impl TempDir {
    fn new(tag: &str) -> TempDir {
        use std::sync::atomic::{AtomicU32, Ordering};
        static COUNTER: AtomicU32 = AtomicU32::new(0);
        let n = COUNTER.fetch_add(1, Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!("lb-{}-{}-{}", std::process::id(), n, tag));
        std::fs::create_dir_all(&dir).unwrap();
        TempDir(dir)
    }
    fn path(&self) -> &std::path::Path {
        &self.0
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

#[cfg(unix)]
mod over_a_socket {
    use super::*;
    use std::io::{BufRead, BufReader, Read};
    use std::os::unix::net::UnixListener;
    use std::thread;

    /// An app stand-in: reads the handshake, reports it, then echoes what it is sent until the bridge shuts its write side.
    fn echo_server(listener: UnixListener) -> thread::JoinHandle<String> {
        thread::spawn(move || {
            let (stream, _) = listener.accept().unwrap();
            let mut reader = BufReader::new(stream.try_clone().unwrap());
            let mut handshake = String::new();
            reader.read_line(&mut handshake).unwrap();
            let mut writer = stream;
            let mut rest = Vec::new();
            reader.read_to_end(&mut rest).unwrap();
            writer.write_all(&rest).unwrap();
            handshake
        })
    }

    fn spawn_with(cmd: &mut Command) -> std::process::Child {
        cmd.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped()).spawn().unwrap()
    }

    #[test]
    fn the_handshake_is_the_first_line_and_the_stream_is_piped_both_ways() {
        let dir = TempDir::new("echo");
        let sock = dir.path().join("a.sock");
        let server = echo_server(UnixListener::bind(&sock).unwrap());
        // The folder the client started the bridge in, with a quote to escape.
        let cwd = TempDir::new("pro\"ject");
        let mut cmd = bridge();
        cmd.env("LATELIER_AGENT_TOKEN", SECRET).env("LATELIER_AGENT_SOCKET", &sock).current_dir(cwd.path());
        let mut child = spawn_with(&mut cmd);
        let mut stdin = child.stdin.take().unwrap();
        // No trailing newline: a flush bug would hold this back.
        stdin.write_all(b"{\"jsonrpc\":\"2.0\"}").unwrap();
        drop(stdin);
        let out = child.wait_with_output().unwrap();
        assert_eq!(out.status.code(), Some(0));
        assert_eq!(out.stdout, b"{\"jsonrpc\":\"2.0\"}");
        // The OS reports the working directory resolved: on macOS /var is /private/var.
        let reported = std::fs::canonicalize(cwd.path()).unwrap().to_str().unwrap().replace('"', "\\\"");
        assert_eq!(
            server.join().unwrap(),
            format!("{{\"agentToken\":\"{SECRET}\",\"protocol\":2,\"folder\":\"{reported}\"}}\n")
        );
        assert!(!String::from_utf8_lossy(&out.stderr).contains(SECRET));
    }

    #[test]
    fn the_endpoint_file_under_the_default_user_data_is_followed() {
        let home = TempDir::new("home");
        let user_data = if cfg!(target_os = "macos") {
            home.path().join("Library").join("Application Support").join("L'Atelier")
        } else {
            home.path().join(".config").join("L'Atelier")
        };
        std::fs::create_dir_all(user_data.join("agent")).unwrap();
        let sock = TempDir::new("sock");
        let sock_path = sock.path().join("a.sock");
        let server = echo_server(UnixListener::bind(&sock_path).unwrap());
        std::fs::write(user_data.join("agent").join("endpoint"), format!("{}\n", sock_path.display())).unwrap();
        let mut cmd = bridge();
        cmd.env("LATELIER_AGENT_TOKEN", SECRET).env("HOME", home.path());
        let mut child = spawn_with(&mut cmd);
        let mut stdin = child.stdin.take().unwrap();
        stdin.write_all(b"ping\n").unwrap();
        drop(stdin);
        let out = child.wait_with_output().unwrap();
        assert_eq!(out.status.code(), Some(0));
        assert_eq!(out.stdout, b"ping\n");
        assert!(server.join().unwrap().contains(SECRET));
    }

    #[test]
    fn an_endpoint_file_naming_a_dead_socket_exits_3() {
        let home = TempDir::new("dead");
        let user_data = if cfg!(target_os = "macos") {
            home.path().join("Library").join("Application Support").join("L'Atelier")
        } else {
            home.path().join(".config").join("L'Atelier")
        };
        std::fs::create_dir_all(user_data.join("agent")).unwrap();
        // A socket file nothing listens on: bound, then dropped.
        let sock = TempDir::new("gone");
        let sock_path = sock.path().join("a.sock");
        drop(UnixListener::bind(&sock_path).unwrap());
        std::fs::write(user_data.join("agent").join("endpoint"), format!("{}\n", sock_path.display())).unwrap();
        let mut cmd = bridge();
        cmd.env("LATELIER_AGENT_TOKEN", SECRET).env("HOME", home.path());
        let out = run(cmd);
        assert_eq!(out.status.code(), Some(3));
        assert_eq!(stderr(&out), not_running(&format!("nothing answers at {}", sock_path.display())));
    }

    /// An app stand-in that answers the handshake with `line` and hangs up.
    fn refusing_server(listener: UnixListener, line: &'static str) -> thread::JoinHandle<()> {
        thread::spawn(move || {
            let (stream, _) = listener.accept().unwrap();
            let mut handshake = String::new();
            BufReader::new(stream.try_clone().unwrap()).read_line(&mut handshake).unwrap();
            let mut writer = stream;
            writer.write_all(line.as_bytes()).unwrap();
        })
    }

    const REFUSAL_LINE: &str = "{\"jsonrpc\":\"2.0\",\"id\":null,\"error\":{\"code\":-32001,\"message\":\"Agent token refused\"}}\n";
    const UNSUPPORTED_LINE: &str = "{\"jsonrpc\":\"2.0\",\"id\":null,\"error\":{\"code\":-32002,\"message\":\"Agent protocol not supported\"}}\n";

    #[test]
    fn a_refused_token_exits_4_with_one_line_and_still_forwards_the_apps_line() {
        let dir = TempDir::new("refuse");
        let sock = dir.path().join("a.sock");
        let server = refusing_server(UnixListener::bind(&sock).unwrap(), REFUSAL_LINE);
        let mut cmd = bridge();
        cmd.env("LATELIER_AGENT_TOKEN", SECRET).env("LATELIER_AGENT_SOCKET", &sock);
        let out = run(cmd);
        server.join().unwrap();
        assert_eq!(out.status.code(), Some(4));
        assert_eq!(stderr(&out), TOKEN_REFUSED);
        assert_eq!(out.stdout, REFUSAL_LINE.as_bytes());
        assert!(!String::from_utf8_lossy(&out.stdout).contains(SECRET));
    }

    #[test]
    fn an_unsupported_protocol_exits_4_with_its_own_line() {
        let dir = TempDir::new("proto");
        let sock = dir.path().join("a.sock");
        let server = refusing_server(UnixListener::bind(&sock).unwrap(), UNSUPPORTED_LINE);
        let mut cmd = bridge();
        cmd.env("LATELIER_AGENT_TOKEN", SECRET).env("LATELIER_AGENT_SOCKET", &sock);
        let out = run(cmd);
        server.join().unwrap();
        assert_eq!(out.status.code(), Some(4));
        assert_eq!(stderr(&out), PROTOCOL_REFUSED);
    }

    const DISCOVER_REPLY: &str = "{\"result\":{\"resultType\":\"complete\"},\"jsonrpc\":\"2.0\",\"id\":1}\n";
    const RECORD_FAILED_LINE: &str =
        "{\"error\":{\"code\":-32003,\"message\":\"L'Atelier could not record this session\"},\"jsonrpc\":\"2.0\",\"id\":2}\n";

    #[test]
    fn a_session_the_app_could_not_record_exits_4_with_its_own_line_after_a_discovery_reply() {
        let dir = TempDir::new("record");
        let sock = dir.path().join("a.sock");
        let both: &'static str = Box::leak(format!("{DISCOVER_REPLY}{RECORD_FAILED_LINE}").into_boxed_str());
        let server = refusing_server(UnixListener::bind(&sock).unwrap(), both);
        let mut cmd = bridge();
        cmd.env("LATELIER_AGENT_TOKEN", SECRET).env("LATELIER_AGENT_SOCKET", &sock);
        let out = run(cmd);
        server.join().unwrap();
        assert_eq!(out.status.code(), Some(4));
        assert_eq!(stderr(&out), RECORD_FAILED);
        // Both lines still reach the Agent client.
        assert_eq!(out.stdout, both.as_bytes());
    }

    #[test]
    fn a_session_the_app_could_not_record_exits_4_when_it_is_the_first_line() {
        let dir = TempDir::new("record1");
        let sock = dir.path().join("a.sock");
        let server = refusing_server(UnixListener::bind(&sock).unwrap(), RECORD_FAILED_LINE);
        let mut cmd = bridge();
        cmd.env("LATELIER_AGENT_TOKEN", SECRET).env("LATELIER_AGENT_SOCKET", &sock);
        let out = run(cmd);
        server.join().unwrap();
        assert_eq!(out.status.code(), Some(4));
        assert_eq!(stderr(&out), RECORD_FAILED);
    }

    #[test]
    fn a_close_with_no_refusal_line_is_still_a_clean_exit() {
        // The app ends its side in answer to the client closing stdin, which is how a session normally ends.
        let dir = TempDir::new("quiet");
        let sock = dir.path().join("a.sock");
        let server = echo_server(UnixListener::bind(&sock).unwrap());
        let mut cmd = bridge();
        cmd.env("LATELIER_AGENT_TOKEN", SECRET).env("LATELIER_AGENT_SOCKET", &sock);
        let out = run(cmd);
        server.join().unwrap();
        assert_eq!(out.status.code(), Some(0));
        assert_eq!(stderr(&out), "");
    }

    #[test]
    fn an_app_that_closes_the_session_but_still_answers_ends_the_bridge_with_0_while_stdin_stays_open() {
        let dir = TempDir::new("close");
        let sock = dir.path().join("a.sock");
        let listener = UnixListener::bind(&sock).unwrap();
        let (finished, done) = std::sync::mpsc::channel::<()>();
        let server = thread::spawn(move || {
            let (stream, _) = listener.accept().unwrap();
            let mut line = String::new();
            BufReader::new(stream).read_line(&mut line).unwrap();
            // The session is dropped, as when the user ends it; the listener stays up until the test is over.
            let _ = done.recv_timeout(std::time::Duration::from_secs(10));
        });
        let mut cmd = bridge();
        cmd.env("LATELIER_AGENT_TOKEN", SECRET).env("LATELIER_AGENT_SOCKET", &sock);
        let mut child = spawn_with(&mut cmd);
        let held_open = child.stdin.take().unwrap();
        let status = wait_within(&mut child, 10);
        drop(held_open);
        finished.send(()).unwrap();
        server.join().unwrap();
        assert_eq!(status.code(), Some(0));
        let mut err = String::new();
        child.stderr.take().unwrap().read_to_string(&mut err).unwrap();
        // The client's input was still open, so the app ended this session, and the bridge says so.
        assert_eq!(err, SESSION_ENDED);
        assert!(!err.contains(SECRET));
    }

    #[test]
    fn a_client_closing_stdin_first_prints_no_close_line() {
        let dir = TempDir::new("clientfirst");
        let sock = dir.path().join("a.sock");
        let server = echo_server(UnixListener::bind(&sock).unwrap());
        let mut cmd = bridge();
        cmd.env("LATELIER_AGENT_TOKEN", SECRET).env("LATELIER_AGENT_SOCKET", &sock);
        let mut child = spawn_with(&mut cmd);
        drop(child.stdin.take());
        let out = child.wait_with_output().unwrap();
        server.join().unwrap();
        assert_eq!(out.status.code(), Some(0));
        assert_eq!(stderr(&out), "");
    }

    /// An app stand-in for `--doctor`: reads the handshake and one request, answers with `reply`, and
    /// reports what it was sent.
    fn doctor_app(listener: UnixListener, reply: &'static str) -> thread::JoinHandle<(String, String)> {
        thread::spawn(move || {
            let (stream, _) = listener.accept().unwrap();
            let mut reader = BufReader::new(stream.try_clone().unwrap());
            let mut handshake = String::new();
            reader.read_line(&mut handshake).unwrap();
            let mut request = String::new();
            reader.read_line(&mut request).unwrap();
            let mut writer = stream;
            writer.write_all(reply.as_bytes()).unwrap();
            // Waits for the bridge to hang up, as the app sees it.
            let mut rest = Vec::new();
            let _ = reader.read_to_end(&mut rest);
            (handshake, request)
        })
    }

    const DISCOVER_OK: &str = "{\"result\":{\"resultType\":\"complete\",\"supportedVersions\":[\"2026-07-28\"]},\"jsonrpc\":\"2.0\",\"id\":1}\n";

    #[test]
    fn doctor_sends_the_token_to_the_app_only_and_reports_it_accepted() {
        let dir = TempDir::new("doctor");
        let sock = dir.path().join("a.sock");
        let server = doctor_app(UnixListener::bind(&sock).unwrap(), DISCOVER_OK);
        let mut cmd = bridge();
        cmd.arg("--doctor").env("LATELIER_AGENT_TOKEN", SECRET).env("LATELIER_AGENT_SOCKET", &sock);
        let out = run(cmd);
        let (handshake, request) = server.join().unwrap();
        assert_eq!(out.status.code(), Some(0));
        assert_eq!(handshake, format!("{{\"agentToken\":\"{SECRET}\",\"protocol\":2}}\n"));
        assert!(request.contains("\"method\":\"server/discover\""), "{request}");
        assert_eq!(
            String::from_utf8_lossy(&out.stdout),
            format!(
                "token: set, well formed\nendpoint: LATELIER_AGENT_SOCKET={}\nconnect: ok\ntoken: accepted by L'Atelier (Agent Access is on)\n",
                sock.display()
            )
        );
        assert_eq!(stderr(&out), "");
        assert!(!String::from_utf8_lossy(&out.stdout).contains(SECRET));
    }

    #[test]
    fn doctor_with_a_revoked_token_says_so_and_exits_4() {
        let dir = TempDir::new("docrevoked");
        let sock = dir.path().join("a.sock");
        let server = doctor_app(UnixListener::bind(&sock).unwrap(), REFUSAL_LINE);
        let mut cmd = bridge();
        cmd.arg("--doctor").env("LATELIER_AGENT_TOKEN", SECRET).env("LATELIER_AGENT_SOCKET", &sock);
        let out = run(cmd);
        // The app refuses at the handshake and never reads a request, so it may not see the second line.
        let _ = server.join();
        assert_eq!(out.status.code(), Some(4));
        let stdout = String::from_utf8_lossy(&out.stdout).into_owned();
        assert!(stdout.contains("token: refused by L'Atelier (revoked, regenerated or unknown). Copy the setup again from L'Atelier \u{2192} Agents.\n"), "{stdout}");
        assert!(!stdout.contains(SECRET) && !stderr(&out).contains(SECRET));
    }

    #[test]
    fn doctor_names_a_protocol_the_app_refuses_and_exits_4() {
        let dir = TempDir::new("docproto");
        let sock = dir.path().join("a.sock");
        let server = doctor_app(UnixListener::bind(&sock).unwrap(), UNSUPPORTED_LINE);
        let mut cmd = bridge();
        cmd.arg("--doctor").env("LATELIER_AGENT_TOKEN", SECRET).env("LATELIER_AGENT_SOCKET", &sock);
        let out = run(cmd);
        let _ = server.join();
        assert_eq!(out.status.code(), Some(4));
        assert!(String::from_utf8_lossy(&out.stdout).contains("protocol: L'Atelier does not support this bridge's protocol version"));
    }

    #[test]
    fn doctor_follows_the_endpoint_file_and_says_where_it_came_from() {
        let home = TempDir::new("dochome");
        let user_data = if cfg!(target_os = "macos") {
            home.path().join("Library").join("Application Support").join("L'Atelier")
        } else {
            home.path().join(".config").join("L'Atelier")
        };
        std::fs::create_dir_all(user_data.join("agent")).unwrap();
        let sock = TempDir::new("docsock");
        let sock_path = sock.path().join("a.sock");
        let server = doctor_app(UnixListener::bind(&sock_path).unwrap(), DISCOVER_OK);
        let file = user_data.join("agent").join("endpoint");
        std::fs::write(&file, format!("{}\n", sock_path.display())).unwrap();
        let mut cmd = bridge();
        cmd.arg("--doctor").env("LATELIER_AGENT_TOKEN", SECRET).env("HOME", home.path());
        let out = run(cmd);
        server.join().unwrap();
        assert_eq!(out.status.code(), Some(0));
        assert_eq!(
            String::from_utf8_lossy(&out.stdout),
            format!(
                "token: set, well formed\nendpoint: {} (from {})\nconnect: ok\ntoken: accepted by L'Atelier (Agent Access is on)\n",
                sock_path.display(),
                file.display()
            )
        );
    }

    // ---- keeping the client's session alive across the app's absence

    use std::os::unix::net::UnixStream;
    use std::process::{Child, ChildStdin, ChildStdout, ExitStatus};
    use std::sync::mpsc::Receiver;
    use std::time::{Duration, Instant};

    const PATIENCE: Duration = Duration::from_secs(10);

    fn wait_within(child: &mut Child, secs: u64) -> ExitStatus {
        let deadline = Instant::now() + Duration::from_secs(secs);
        loop {
            if let Some(status) = child.try_wait().unwrap() {
                return status;
            }
            if Instant::now() > deadline {
                child.kill().unwrap();
                panic!("the bridge did not exit within {secs} seconds");
            }
            thread::sleep(Duration::from_millis(20));
        }
    }

    /// The bridge's stdout, one line at a time, with a bound on every wait.
    struct Lines(Receiver<String>);

    impl Lines {
        fn new(stdout: ChildStdout) -> Lines {
            let (tx, rx) = std::sync::mpsc::channel();
            thread::spawn(move || {
                for line in BufReader::new(stdout).lines() {
                    if tx.send(line.unwrap()).is_err() {
                        return;
                    }
                }
            });
            Lines(rx)
        }

        fn next(&self) -> String {
            self.next_within(PATIENCE)
        }

        fn next_within(&self, patience: Duration) -> String {
            self.0.recv_timeout(patience).expect("the bridge wrote nothing in time")
        }
    }

    fn send(stdin: &mut ChildStdin, line: &str) {
        writeln!(stdin, "{line}").unwrap();
        stdin.flush().unwrap();
    }

    /// The app's side of one connection.
    struct AppConn {
        reader: BufReader<UnixStream>,
        writer: UnixStream,
    }

    impl AppConn {
        fn line(&mut self) -> String {
            let mut line = String::new();
            self.reader.read_line(&mut line).expect("the bridge sent nothing in time");
            line
        }

        fn say(&mut self, line: &str) {
            self.writer.write_all(line.as_bytes()).unwrap();
        }
    }

    fn accept_within(listener: &UnixListener) -> AppConn {
        listener.set_nonblocking(true).unwrap();
        let deadline = Instant::now() + PATIENCE;
        loop {
            match listener.accept() {
                Ok((stream, _)) => {
                    stream.set_nonblocking(false).unwrap();
                    stream.set_read_timeout(Some(PATIENCE)).unwrap();
                    return AppConn { reader: BufReader::new(stream.try_clone().unwrap()), writer: stream };
                }
                Err(e) if e.kind() == std::io::ErrorKind::WouldBlock && Instant::now() < deadline => thread::sleep(Duration::from_millis(20)),
                Err(e) => panic!("the bridge never connected: {e}"),
            }
        }
    }

    const INITIALIZE: &str = "{\"jsonrpc\":\"2.0\",\"id\":0,\"method\":\"initialize\",\"params\":{\"protocolVersion\":\"2025-06-18\",\"capabilities\":{},\"clientInfo\":{\"name\":\"t\",\"version\":\"1\"}}}";
    const INITIALIZED: &str = "{\"jsonrpc\":\"2.0\",\"method\":\"notifications/initialized\"}";
    const REPLAY_ANSWER: &str = "{\"result\":{\"protocolVersion\":\"2025-06-18\"},\"jsonrpc\":\"2.0\",\"id\":\"latelier-bridge-replay-1\"}\n";
    const LIST_CHANGED: &str = "{\"jsonrpc\":\"2.0\",\"method\":\"notifications/tools/list_changed\"}";

    fn call(id: u32) -> String {
        format!("{{\"jsonrpc\":\"2.0\",\"id\":{id},\"method\":\"tools/call\",\"params\":{{\"name\":\"list_connections\",\"arguments\":{{}}}}}}")
    }

    fn answer(id: u32) -> String {
        format!("{{\"result\":{{\"content\":[{{\"type\":\"text\",\"text\":\"answer {id}\"}}]}},\"jsonrpc\":\"2.0\",\"id\":{id}}}\n")
    }

    /// Starts the bridge with a socket path and a held-open stdin; returns the child's pieces.
    fn start(sock: &std::path::Path) -> (Child, ChildStdin, Lines) {
        let mut cmd = bridge();
        cmd.env("LATELIER_AGENT_TOKEN", SECRET).env("LATELIER_AGENT_SOCKET", sock);
        let mut child = spawn_with(&mut cmd);
        let stdin = child.stdin.take().unwrap();
        let lines = Lines::new(child.stdout.take().unwrap());
        (child, stdin, lines)
    }

    /// The connection's opening: handshake with the token, the replayed initialize, its answer, `initialized`.
    fn serve_replay(app: &mut AppConn) {
        let handshake = app.line();
        assert!(handshake.contains(SECRET) && handshake.contains("\"protocol\":2"), "{handshake}");
        let replay = app.line();
        assert!(replay.contains("\"id\":\"latelier-bridge-replay-1\"") && replay.contains("\"method\":\"initialize\""), "{replay}");
        assert!(replay.contains("\"clientInfo\":{\"name\":\"t\",\"version\":\"1\"}"), "{replay}");
        app.say(REPLAY_ANSWER);
        assert!(app.line().contains("notifications/initialized"));
    }

    #[test]
    fn a_bridge_started_before_the_app_answers_for_it_and_connects_when_it_appears() {
        let dir = TempDir::new("late");
        let sock = dir.path().join("a.sock");
        let (mut child, mut stdin, lines) = start(&sock);

        send(&mut stdin, INITIALIZE);
        let init = lines.next();
        assert!(init.contains("\"id\":0,") && init.contains("\"protocolVersion\":\"2025-06-18\"") && init.contains("L'Atelier is not running or Agent Access is off"), "{init}");
        send(&mut stdin, INITIALIZED);
        send(&mut stdin, "{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"tools/list\"}");
        assert!(lines.next().contains("\"id\":1,\"result\":{\"tools\":[]"));
        send(&mut stdin, &call(2));
        let unreachable = lines.next();
        assert!(unreachable.contains("\"id\":2,") && unreachable.contains("\"isError\":true") && unreachable.contains("UNREACHABLE: L'Atelier is not running or Agent Access is off. Ask the user to open L'Atelier and check Agent Access."), "{unreachable}");

        // The app starts. The bridge finds it on its own and brings the new socket to the client's state.
        let listener = UnixListener::bind(&sock).unwrap();
        let mut app = accept_within(&listener);
        serve_replay(&mut app);
        assert_eq!(lines.next(), LIST_CHANGED);

        send(&mut stdin, &call(3));
        assert!(app.line().contains("\"id\":3"));
        app.say(&answer(3));
        assert!(lines.next().contains("answer 3"));

        drop(stdin);
        // The app ends its side once the client has gone, as it does.
        let mut rest = String::new();
        app.reader.read_to_string(&mut rest).unwrap();
        drop(app);
        assert_eq!(wait_within(&mut child, 10).code(), Some(0));
    }

    #[test]
    fn a_new_socket_that_never_answers_the_replay_is_let_go_and_the_next_one_is_used() {
        let dir = TempDir::new("wedged");
        let sock = dir.path().join("a.sock");
        let (mut child, mut stdin, lines) = start(&sock);
        send(&mut stdin, INITIALIZE);
        assert!(lines.next().contains("\"id\":0,"));
        send(&mut stdin, INITIALIZED);

        // An app that takes the connection and the replay and says nothing.
        let listener = UnixListener::bind(&sock).unwrap();
        let mut wedged = accept_within(&listener);
        assert!(wedged.line().contains(SECRET));
        assert!(wedged.line().contains("\"method\":\"initialize\""));
        send(&mut stdin, &call(2));
        // The call waits behind the replay for ten seconds, then is answered by the bridge.
        let gave_up = lines.next_within(Duration::from_secs(20));
        assert!(gave_up.contains("\"id\":2,") && gave_up.contains("UNREACHABLE"), "{gave_up}");
        // The bridge let go of that socket: its write side is shut, so the app reads the end of the stream.
        assert_eq!(wedged.line(), "");

        // It looks again, and a socket that does answer is used, as a second replay.
        let mut healthy = accept_within(&listener);
        assert!(healthy.line().contains(SECRET));
        assert!(healthy.line().contains("\"id\":\"latelier-bridge-replay-2\""));
        healthy.say(&REPLAY_ANSWER.replace("replay-1", "replay-2"));
        assert!(healthy.line().contains("notifications/initialized"));
        assert_eq!(lines.next(), LIST_CHANGED);
        send(&mut stdin, &call(3));
        assert!(healthy.line().contains("\"id\":3"));
        healthy.say(&answer(3));
        assert!(lines.next().contains("answer 3"));

        drop(stdin);
        let mut rest = String::new();
        healthy.reader.read_to_string(&mut rest).unwrap();
        drop(healthy);
        assert_eq!(wait_within(&mut child, 10).code(), Some(0));
    }

    #[test]
    fn an_app_that_quits_mid_session_answers_what_was_in_flight_and_the_next_call_works_after_it_reopens() {
        let dir = TempDir::new("quit");
        let sock = dir.path().join("a.sock");
        let listener = UnixListener::bind(&sock).unwrap();
        let (mut child, mut stdin, lines) = start(&sock);

        let mut app = accept_within(&listener);
        assert!(app.line().contains(SECRET));
        send(&mut stdin, INITIALIZE);
        assert!(app.line().contains("\"method\":\"initialize\""));
        app.say("{\"result\":{\"protocolVersion\":\"2025-06-18\"},\"jsonrpc\":\"2.0\",\"id\":0}\n");
        assert!(lines.next().contains("\"id\":0"));
        send(&mut stdin, INITIALIZED);
        assert!(app.line().contains("notifications/initialized"));
        send(&mut stdin, &call(2));
        send(&mut stdin, &call(3));
        assert!(app.line().contains("\"id\":2"));
        assert!(app.line().contains("\"id\":3"));
        app.say(&answer(2));
        assert!(lines.next().contains("answer 2"));

        // The app quits with call 3 unanswered: its listener goes, then the sessions.
        drop(listener);
        std::fs::remove_file(&sock).unwrap();
        drop(app);
        let lost = lines.next();
        assert!(lost.contains("\"id\":3,") && lost.contains("\"isError\":true") && lost.contains("UNREACHABLE"), "{lost}");

        // While it is gone the bridge answers, and the host never sees the server fail.
        send(&mut stdin, &call(4));
        assert!(lines.next().contains("UNREACHABLE"));

        // Opened again a moment later. The bridge was not told: it looks for it.
        thread::sleep(Duration::from_millis(700));
        let listener = UnixListener::bind(&sock).unwrap();
        let mut app = accept_within(&listener);
        serve_replay(&mut app);
        // This client started with the app open, and the app's initialize did not say tools may change,
        // so no notification comes: the next line is the answer to the next call.
        send(&mut stdin, &call(5));
        assert!(app.line().contains("\"id\":5"));
        app.say(&answer(5));
        assert!(lines.next().contains("answer 5"));

        drop(stdin);
        let mut rest = String::new();
        app.reader.read_to_string(&mut rest).unwrap();
        drop(app);
        assert_eq!(wait_within(&mut child, 10).code(), Some(0));
    }

    #[test]
    fn a_token_revoked_while_the_app_was_away_is_refused_on_reconnect_and_the_bridge_exits_4() {
        let dir = TempDir::new("revoked");
        let sock = dir.path().join("a.sock");
        let (mut child, mut stdin, lines) = start(&sock);
        send(&mut stdin, INITIALIZE);
        lines.next();

        let listener = UnixListener::bind(&sock).unwrap();
        let mut app = accept_within(&listener);
        app.line();
        app.say(REFUSAL_LINE);
        drop(app);
        assert_eq!(wait_within(&mut child, 10).code(), Some(4));
        assert_eq!(lines.next(), REFUSAL_LINE.trim_end());
        let mut err = String::new();
        child.stderr.take().unwrap().read_to_string(&mut err).unwrap();
        assert_eq!(err, format!("{NOT_RUNNING} (nothing answers at LATELIER_AGENT_SOCKET={}; unset it to use L'Atelier's default)\n{TOKEN_REFUSED}", sock.display()));
        drop(stdin);
    }

    #[test]
    fn closing_stdin_with_the_app_never_reached_exits_3_after_the_bridge_answered_for_it() {
        let dir = TempDir::new("never");
        let sock = dir.path().join("a.sock");
        let (mut child, mut stdin, lines) = start(&sock);
        send(&mut stdin, INITIALIZE);
        assert!(lines.next().contains("L'Atelier is not running"));
        drop(stdin);
        assert_eq!(wait_within(&mut child, 10).code(), Some(3));
    }
}
