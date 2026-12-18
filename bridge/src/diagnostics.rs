//! Every line the bridge prints for a person (X27 section 17.8), and the `--doctor` report, as pure
//! functions so a unit test can pin each one without starting a process.
//!
//! The Agent client shows the stderr lines to the user, so each line has to say what to fix. While the
//! app is away the bridge also answers the client's requests itself (`session.rs`); these lines are
//! what a person reads in the client's log.
//!
//! Nothing here ever receives the token's value, only whether it parsed.

use std::io;
use std::time::Duration;

use crate::endpoint::{EndpointError, Platform, Resolved};
use crate::relay::{classify_first_line, Refusal, RunError, RECORD_FAILED_PREFIX};
use crate::token::{Token, TokenError, PROTOCOL};

/// Where the line for an app that cannot be reached starts. A cause in parentheses follows (`not_running`).
pub const NOT_RUNNING: &str = "L'Atelier is not running or Agent Access is off";

/// Printed on exit 4. Never names the token, or why the app refused it.
pub const TOKEN_REFUSED: &str = "L'Atelier refused this Agent token. Copy the setup again from L'Atelier \u{2192} Agents (Copy setup again\u{2026}) and paste it into your Agent client.";

/// Also exit 4, but the token is fine: the app could not record the session (X27 section 16.2).
pub const RECORD_FAILED: &str = "L'Atelier could not start this session; see its log";

/// Printed when the app closes the socket while the client's input is still open and the app still
/// answers, then exit 0: the app ended the session on purpose. An app that quit is waited for instead.
pub const SESSION_ENDED: &str = "L'Atelier ended this session (the token was revoked, or the user ended the session).";

pub const UNKNOWN_ARGUMENT: &str = "Unknown argument. Use --version or --doctor, or no argument to run.";

/// The line for an app that cannot be reached (and `--doctor`'s exit 3): the fixed start, then the cause.
pub fn not_running(cause: &str) -> String {
    format!("{NOT_RUNNING} ({cause})")
}

/// Printed on exit 4 when the app refused the protocol this bridge sent.
pub fn protocol_refused() -> String {
    format!(
        "L'Atelier does not support this bridge's protocol version (this bridge speaks protocol {PROTOCOL}). Update L'Atelier, or restart your Agent client so it starts the bridge L'Atelier installed."
    )
}

/// What `--version` prints.
pub fn version() -> String {
    format!("latelier-agent-bridge {} (handshake protocol {PROTOCOL})", env!("CARGO_PKG_VERSION"))
}

/// What the command line asked for.
#[derive(Debug, PartialEq, Eq)]
pub enum Mode {
    Run,
    Version,
    Doctor,
    Unknown,
}

/// The arguments after the program name. A client starts the bridge with none; anything else, an
/// argument that is not valid Unicode included, is `Unknown`.
pub fn parse_args<I>(args: I) -> Mode
where
    I: IntoIterator<Item = std::ffi::OsString>,
{
    let mut args = args.into_iter();
    match (args.next(), args.next()) {
        (None, _) => Mode::Run,
        (Some(only), None) => match only.to_str() {
            Some("--version") => Mode::Version,
            Some("--doctor") => Mode::Doctor,
            _ => Mode::Unknown,
        },
        (Some(_), Some(_)) => Mode::Unknown,
    }
}

/// What `--doctor` found: the lines to print, and the exit code a normal start would have used.
#[derive(Debug, PartialEq, Eq)]
pub struct Report {
    pub lines: Vec<String>,
    pub exit: u8,
}

/// How long `--doctor` waits for the app's answer.
pub const DOCTOR_TIMEOUT: Duration = Duration::from_secs(5);

/// The request `--doctor` sends after the handshake. A discovery probe is answered whatever the Agent
/// is, and the app never counts it as a client, so a check leaves no session in the Agents page.
const DOCTOR_REQUEST: &str = "{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"server/discover\",\"params\":{\"_meta\":{\"io.modelcontextprotocol/protocolVersion\":\"2026-07-28\",\"io.modelcontextprotocol/clientCapabilities\":{}}}}\n";

/// Where the token's own line says what it is.
const TOKEN_REFUSED_LINE: &str =
    "token: refused by L'Atelier (revoked, regenerated or unknown). Copy the setup again from L'Atelier \u{2192} Agents.";

/// Checks the token, the endpoint, the connection and the token's standing with the app, and reports
/// each on one line.
///
/// `raw_token` is only parsed and never printed. `exchange` connects, writes the bytes it is given (the
/// handshake and one request) and returns the app's first reply line, or says why it could not. The token
/// goes to the app and nowhere else; the Windows owner check still comes before the first byte.
pub fn doctor<E>(raw_token: &str, platform: Platform, resolved: &Result<Resolved, EndpointError>, exchange: E) -> Report
where
    E: FnOnce(&str, &[u8]) -> Result<Vec<u8>, RunError>,
{
    let mut lines = Vec::new();
    let mut exit = 0;

    let token = match Token::parse(raw_token) {
        Ok(token) => {
            lines.push("token: set, well formed".to_owned());
            Some(token)
        }
        Err(TokenError::Missing) => {
            lines.push("token: not set".to_owned());
            exit = 2;
            None
        }
        Err(TokenError::Malformed) => {
            lines.push("token: malformed".to_owned());
            exit = 2;
            None
        }
    };

    match resolved {
        Err(err) => {
            lines.push(format!("endpoint: {}", err.cause(platform)));
            lines.push("connect: not tried".to_owned());
            if exit == 0 {
                exit = 3;
            }
        }
        Ok(found) => {
            lines.push(format!("endpoint: {}", found.describe()));
            match token {
                None => lines.push("connect: not tried (it needs a usable token)".to_owned()),
                Some(token) => {
                    let mut request = token.handshake(None).into_bytes();
                    request.extend_from_slice(DOCTOR_REQUEST.as_bytes());
                    let (more, code) = report_exchange(platform, exchange(&found.endpoint, &request));
                    lines.extend(more);
                    exit = code;
                }
            }
        }
    }

    Report { lines, exit }
}

/// The lines and the exit code for what the exchange with the app came to.
fn report_exchange(platform: Platform, outcome: Result<Vec<u8>, RunError>) -> (Vec<String>, u8) {
    let connected = || {
        let mut lines = vec!["connect: ok".to_owned()];
        if platform == Platform::Windows {
            lines.push("owner check: ok".to_owned());
        }
        lines
    };
    match outcome {
        Ok(line) => {
            let mut lines = connected();
            let exit = if let Some(refusal) = classify_first_line(&line) {
                match refusal {
                    Refusal::Token => lines.push(TOKEN_REFUSED_LINE.to_owned()),
                    Refusal::Protocol => lines.push(format!("protocol: {}", protocol_refused())),
                    Refusal::SessionRecord => lines.push(format!("session: {RECORD_FAILED}")),
                }
                4
            } else if line.starts_with(RECORD_FAILED_PREFIX) {
                lines.push(format!("session: {RECORD_FAILED}"));
                4
            } else {
                lines.push("token: accepted by L'Atelier (Agent Access is on)".to_owned());
                0
            };
            (lines, exit)
        }
        Err(RunError::Unreachable) => (
            vec![
                "connect: nothing answers".to_owned(),
                format!("token: not checked ({NOT_RUNNING})"),
            ],
            3,
        ),
        Err(RunError::PeerRejected(reason)) => (vec!["connect: ok".to_owned(), format!("owner check: {reason}")], 5),
        Err(RunError::Io(err)) => {
            let mut lines = connected();
            let why = match err.kind() {
                io::ErrorKind::TimedOut => format!("L'Atelier did not answer within {} seconds", DOCTOR_TIMEOUT.as_secs()),
                io::ErrorKind::UnexpectedEof => "L'Atelier closed the connection without an answer".to_owned(),
                kind => format!("the connection failed: {kind:?}"),
            };
            lines.push(format!("token: not checked ({why})"));
            (lines, 1)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::endpoint::EndpointSource;
    use std::ffi::OsString;
    use std::io;
    use std::path::PathBuf;

    const SECRET: &str = "s3cret-Token_0123456789";

    fn args(list: &[&str]) -> Vec<OsString> {
        list.iter().map(OsString::from).collect()
    }

    fn file_endpoint() -> Result<Resolved, EndpointError> {
        Ok(Resolved { endpoint: "/s/a.sock".into(), source: EndpointSource::File(PathBuf::from("/x/agent/endpoint")) })
    }

    #[test]
    fn no_argument_runs_and_the_two_flags_are_recognised() {
        assert_eq!(parse_args(args(&[])), Mode::Run);
        assert_eq!(parse_args(args(&["--version"])), Mode::Version);
        assert_eq!(parse_args(args(&["--doctor"])), Mode::Doctor);
    }

    #[test]
    fn anything_else_is_unknown() {
        for bad in [&["-v"][..], &["--help"], &["version"], &["--doctor", "--version"], &["--version", "x"], &[""]] {
            assert_eq!(parse_args(args(bad)), Mode::Unknown, "{bad:?}");
        }
    }

    #[cfg(unix)]
    #[test]
    fn an_argument_that_is_not_unicode_is_unknown() {
        use std::os::unix::ffi::OsStringExt;
        assert_eq!(parse_args(vec![OsString::from_vec(vec![0xff, 0xfe])]), Mode::Unknown);
    }

    #[test]
    fn the_exit_3_line_is_the_fixed_start_then_the_cause_in_parentheses() {
        assert_eq!(
            not_running("no endpoint file at /x"),
            "L'Atelier is not running or Agent Access is off (no endpoint file at /x)"
        );
    }

    #[test]
    fn the_refusal_lines_carry_their_fix() {
        assert_eq!(
            TOKEN_REFUSED,
            "L'Atelier refused this Agent token. Copy the setup again from L'Atelier \u{2192} Agents (Copy setup again\u{2026}) and paste it into your Agent client."
        );
        assert_eq!(
            protocol_refused(),
            "L'Atelier does not support this bridge's protocol version (this bridge speaks protocol 2). Update L'Atelier, or restart your Agent client so it starts the bridge L'Atelier installed."
        );
        assert_eq!(RECORD_FAILED, "L'Atelier could not start this session; see its log");
    }

    #[test]
    fn the_version_line_names_the_crate_version_and_the_handshake_protocol() {
        assert_eq!(version(), format!("latelier-agent-bridge {} (handshake protocol 2)", env!("CARGO_PKG_VERSION")));
    }

    /// An exchange that answers with `line`.
    fn answers(line: &'static str) -> impl FnOnce(&str, &[u8]) -> Result<Vec<u8>, RunError> {
        move |_, _| Ok(line.as_bytes().to_vec())
    }

    const ACCEPTED: &str = "{\"result\":{\"resultType\":\"complete\",\"supportedVersions\":[\"2026-07-28\"]},\"jsonrpc\":\"2.0\",\"id\":1}";
    const REFUSAL: &str = "{\"jsonrpc\":\"2.0\",\"id\":null,\"error\":{\"code\":-32001,\"message\":\"Agent token refused\"}}";
    const UNSUPPORTED: &str = "{\"jsonrpc\":\"2.0\",\"id\":null,\"error\":{\"code\":-32002,\"message\":\"Agent protocol not supported\"}}";
    const RECORD_FAILED_LINE: &str = "{\"error\":{\"code\":-32003,\"message\":\"L'Atelier could not record this session\"},\"jsonrpc\":\"2.0\",\"id\":1}";

    #[test]
    fn doctor_reports_a_token_the_app_accepts_and_exits_0() {
        let report = doctor(SECRET, Platform::Mac, &file_endpoint(), |endpoint, _| {
            assert_eq!(endpoint, "/s/a.sock");
            Ok(ACCEPTED.as_bytes().to_vec())
        });
        assert_eq!(
            report,
            Report {
                lines: vec![
                    "token: set, well formed".to_owned(),
                    "endpoint: /s/a.sock (from /x/agent/endpoint)".to_owned(),
                    "connect: ok".to_owned(),
                    "token: accepted by L'Atelier (Agent Access is on)".to_owned(),
                ],
                exit: 0,
            }
        );
    }

    #[test]
    fn doctor_sends_the_handshake_and_then_a_discovery_probe_and_nothing_else() {
        doctor(SECRET, Platform::Mac, &file_endpoint(), |_, bytes| {
            let sent = String::from_utf8(bytes.to_vec()).unwrap();
            let (handshake, request) = sent.split_once('\n').unwrap();
            assert_eq!(handshake, format!("{{\"agentToken\":\"{SECRET}\",\"protocol\":2}}"));
            assert!(request.starts_with("{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"server/discover\""));
            assert!(request.ends_with("}\n"));
            assert_eq!(request.matches('\n').count(), 1);
            Ok(ACCEPTED.as_bytes().to_vec())
        });
    }

    #[test]
    fn doctor_says_a_refused_token_is_refused_and_how_to_fix_it_and_exits_4() {
        let report = doctor(SECRET, Platform::Mac, &file_endpoint(), answers(REFUSAL));
        assert_eq!(&report.lines[2..], [
            "connect: ok",
            "token: refused by L'Atelier (revoked, regenerated or unknown). Copy the setup again from L'Atelier \u{2192} Agents."
        ]);
        assert_eq!(report.exit, 4);
    }

    #[test]
    fn doctor_names_a_protocol_the_app_does_not_speak_and_exits_4() {
        let report = doctor(SECRET, Platform::Mac, &file_endpoint(), answers(UNSUPPORTED));
        assert_eq!(report.lines[3], format!("protocol: {}", protocol_refused()));
        assert_eq!(report.exit, 4);
    }

    #[test]
    fn doctor_reports_a_session_the_app_could_not_record_and_exits_4() {
        let report = doctor(SECRET, Platform::Mac, &file_endpoint(), answers(RECORD_FAILED_LINE));
        assert_eq!(report.lines[3], "session: L'Atelier could not start this session; see its log");
        assert_eq!(report.exit, 4);
    }

    #[test]
    fn doctor_never_prints_the_token_whatever_it_is_or_the_app_says() {
        for raw in [SECRET, "bad token with spaces", ""] {
            for line in [ACCEPTED, REFUSAL, UNSUPPORTED, RECORD_FAILED_LINE] {
                let report = doctor(raw, Platform::Linux, &file_endpoint(), answers(line));
                assert!(report.lines.iter().all(|l| !l.contains(raw) || raw.is_empty()), "{raw:?}: {:?}", report.lines);
            }
        }
    }

    #[test]
    fn doctor_tells_a_missing_token_from_a_malformed_one_and_exits_2_without_calling_the_app() {
        let missing = doctor("", Platform::Mac, &file_endpoint(), |_, _| panic!("no token, nothing to send"));
        assert_eq!(missing.lines[0], "token: not set");
        assert_eq!(missing.lines[2], "connect: not tried (it needs a usable token)");
        assert_eq!(missing.exit, 2);
        let malformed = doctor("bad token", Platform::Mac, &file_endpoint(), |_, _| panic!("no token, nothing to send"));
        assert_eq!(malformed.lines[0], "token: malformed");
        assert_eq!(malformed.exit, 2);
    }

    #[test]
    fn doctor_names_the_override_when_that_is_where_the_endpoint_came_from() {
        let resolved = Ok(Resolved { endpoint: "/s/a.sock".into(), source: EndpointSource::Override });
        let report = doctor(SECRET, Platform::Mac, &resolved, answers(ACCEPTED));
        assert_eq!(report.lines[1], "endpoint: LATELIER_AGENT_SOCKET=/s/a.sock");
    }

    #[test]
    fn doctor_gives_the_resolve_failure_as_the_endpoint_and_does_not_connect() {
        let resolved = Err(EndpointError::NoEndpointFile(PathBuf::from("/x/agent/endpoint")));
        let report = doctor(SECRET, Platform::Mac, &resolved, |_, _| panic!("must not connect without an endpoint"));
        assert_eq!(
            report.lines,
            vec!["token: set, well formed", "endpoint: no endpoint file at /x/agent/endpoint", "connect: not tried"]
        );
        assert_eq!(report.exit, 3);
    }

    #[test]
    fn doctor_says_nothing_answers_and_that_the_app_may_be_off_and_exits_3() {
        let report = doctor(SECRET, Platform::Mac, &file_endpoint(), |_, _| Err(RunError::Unreachable));
        assert_eq!(
            &report.lines[2..],
            ["connect: nothing answers", "token: not checked (L'Atelier is not running or Agent Access is off)"]
        );
        assert_eq!(report.exit, 3);
    }

    #[test]
    fn doctor_reports_the_windows_owner_check_both_ways() {
        let ok = doctor(SECRET, Platform::Windows, &file_endpoint(), answers(ACCEPTED));
        assert_eq!(&ok.lines[2..], ["connect: ok", "owner check: ok", "token: accepted by L'Atelier (Agent Access is on)"]);
        assert_eq!(ok.exit, 0);
        let rejected = doctor(SECRET, Platform::Windows, &file_endpoint(), |_, _| Err(RunError::PeerRejected("served by another user".into())));
        assert_eq!(&rejected.lines[2..], ["connect: ok", "owner check: served by another user"]);
        assert_eq!(rejected.exit, 5);
    }

    #[test]
    fn a_token_problem_outranks_an_unreachable_app_in_the_exit_code() {
        let report = doctor("", Platform::Mac, &file_endpoint(), |_, _| Err(RunError::Unreachable));
        assert_eq!(report.exit, 2);
    }

    #[test]
    fn doctor_says_what_happened_when_the_app_never_answers_or_hangs_up() {
        let silent = doctor(SECRET, Platform::Mac, &file_endpoint(), |_, _| Err(RunError::Io(io::Error::from(io::ErrorKind::TimedOut))));
        assert_eq!(silent.lines[3], "token: not checked (L'Atelier did not answer within 5 seconds)");
        assert_eq!(silent.exit, 1);
        let closed = doctor(SECRET, Platform::Mac, &file_endpoint(), |_, _| Err(RunError::Io(io::Error::from(io::ErrorKind::UnexpectedEof))));
        assert_eq!(closed.lines[3], "token: not checked (L'Atelier closed the connection without an answer)");
        assert_eq!(closed.exit, 1);
        let other = doctor(SECRET, Platform::Mac, &file_endpoint(), |_, _| Err(RunError::Io(io::Error::from(io::ErrorKind::PermissionDenied))));
        assert!(other.lines[3].starts_with("token: not checked (the connection failed: PermissionDenied"));
        assert_eq!(other.exit, 1);
    }

    #[test]
    fn the_session_ended_line_names_the_two_deliberate_causes() {
        assert_eq!(SESSION_ENDED, "L'Atelier ended this session (the token was revoked, or the user ended the session).");
    }
}
