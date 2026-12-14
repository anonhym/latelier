//! Every line the bridge prints for a person (X27 section 17.8), and the `--doctor` report, as pure
//! functions so a unit test can pin each one without starting a process.
//!
//! The Agent client shows the stderr lines to the user when the bridge exits. That is why the bridge
//! does not answer MCP itself when the app is away: a client already shows a server that exited with
//! its stderr line, so these lines are the whole message and have to say what to fix.
//!
//! Nothing here ever receives the token's value, only whether it parsed.

use crate::endpoint::{EndpointError, Platform, Resolved};
use crate::relay::RunError;
use crate::token::{Token, TokenError, PROTOCOL};

/// Where the exit-3 line starts. A cause in parentheses follows (`not_running`).
pub const NOT_RUNNING: &str = "L'Atelier is not running or Agent Access is off";

/// Printed on exit 4. Never names the token, or why the app refused it.
pub const TOKEN_REFUSED: &str = "L'Atelier refused this Agent token. Copy the setup again from L'Atelier \u{2192} Agents (Copy setup again\u{2026}) and paste it into your Agent client.";

/// Also exit 4, but the token is fine: the app could not record the session (X27 section 16.2).
pub const RECORD_FAILED: &str = "L'Atelier could not start this session; see its log";

/// Printed when the app closes the socket while the client's input is still open, then exit 0.
pub const SESSION_ENDED: &str =
    "L'Atelier ended this session (it quit, Agent Access was turned off, the token was revoked, or the user ended the session).";

pub const UNKNOWN_ARGUMENT: &str = "Unknown argument. Use --version or --doctor, or no argument to run.";

/// The exit-3 line: the fixed start, then the cause.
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

/// Checks the token, the endpoint and the connection, and reports each on one line.
///
/// `raw_token` is only parsed and never printed. `connect` opens the endpoint and drops what it
/// opened without writing a byte: the handshake line is the token, so it is never sent.
pub fn doctor<C>(raw_token: &str, platform: Platform, resolved: &Result<Resolved, EndpointError>, connect: C) -> Report
where
    C: FnOnce(&str) -> Result<(), RunError>,
{
    let mut lines = Vec::new();
    let mut exit = 0;

    match Token::parse(raw_token) {
        Ok(_) => lines.push("token: set, well formed".to_owned()),
        Err(TokenError::Missing) => {
            lines.push("token: not set".to_owned());
            exit = 2;
        }
        Err(TokenError::Malformed) => {
            lines.push("token: malformed".to_owned());
            exit = 2;
        }
    }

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
            match connect(&found.endpoint) {
                Ok(()) => {
                    lines.push("connect: ok".to_owned());
                    if platform == Platform::Windows {
                        lines.push("owner check: ok".to_owned());
                    }
                }
                Err(RunError::Unreachable) => {
                    lines.push("connect: nothing answers".to_owned());
                    if exit == 0 {
                        exit = 3;
                    }
                }
                Err(RunError::PeerRejected(reason)) => {
                    lines.push("connect: ok".to_owned());
                    lines.push(format!("owner check: {reason}"));
                    if exit == 0 {
                        exit = 5;
                    }
                }
                Err(other) => {
                    lines.push(format!("connect: failed ({other:?})"));
                    if exit == 0 {
                        exit = 1;
                    }
                }
            }
        }
    }

    Report { lines, exit }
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

    #[test]
    fn doctor_reports_a_healthy_setup_and_exits_0() {
        let report = doctor(SECRET, Platform::Mac, &file_endpoint(), |endpoint| {
            assert_eq!(endpoint, "/s/a.sock");
            Ok(())
        });
        assert_eq!(
            report,
            Report {
                lines: vec![
                    "token: set, well formed".to_owned(),
                    "endpoint: /s/a.sock (from /x/agent/endpoint)".to_owned(),
                    "connect: ok".to_owned(),
                ],
                exit: 0,
            }
        );
    }

    #[test]
    fn doctor_never_prints_the_token_whatever_it_is() {
        for raw in [SECRET, "bad token with spaces", ""] {
            let report = doctor(raw, Platform::Linux, &file_endpoint(), |_| Ok(()));
            assert!(report.lines.iter().all(|l| !l.contains(raw) || raw.is_empty()), "{raw:?}: {:?}", report.lines);
        }
    }

    #[test]
    fn doctor_tells_a_missing_token_from_a_malformed_one_and_exits_2() {
        let missing = doctor("", Platform::Mac, &file_endpoint(), |_| Ok(()));
        assert_eq!(missing.lines[0], "token: not set");
        assert_eq!(missing.exit, 2);
        let malformed = doctor("bad token", Platform::Mac, &file_endpoint(), |_| Ok(()));
        assert_eq!(malformed.lines[0], "token: malformed");
        assert_eq!(malformed.exit, 2);
    }

    #[test]
    fn doctor_names_the_override_when_that_is_where_the_endpoint_came_from() {
        let resolved = Ok(Resolved { endpoint: "/s/a.sock".into(), source: EndpointSource::Override });
        let report = doctor(SECRET, Platform::Mac, &resolved, |_| Ok(()));
        assert_eq!(report.lines[1], "endpoint: LATELIER_AGENT_SOCKET=/s/a.sock");
    }

    #[test]
    fn doctor_gives_the_resolve_failure_as_the_endpoint_and_does_not_connect() {
        let resolved = Err(EndpointError::NoEndpointFile(PathBuf::from("/x/agent/endpoint")));
        let report = doctor(SECRET, Platform::Mac, &resolved, |_| panic!("must not connect without an endpoint"));
        assert_eq!(
            report.lines,
            vec!["token: set, well formed", "endpoint: no endpoint file at /x/agent/endpoint", "connect: not tried"]
        );
        assert_eq!(report.exit, 3);
    }

    #[test]
    fn doctor_says_nothing_answers_and_exits_3() {
        let report = doctor(SECRET, Platform::Mac, &file_endpoint(), |_| Err(RunError::Unreachable));
        assert_eq!(report.lines[2], "connect: nothing answers");
        assert_eq!(report.exit, 3);
    }

    #[test]
    fn doctor_reports_the_windows_owner_check_both_ways() {
        let ok = doctor(SECRET, Platform::Windows, &file_endpoint(), |_| Ok(()));
        assert_eq!(&ok.lines[2..], ["connect: ok", "owner check: ok"]);
        assert_eq!(ok.exit, 0);
        let rejected = doctor(SECRET, Platform::Windows, &file_endpoint(), |_| Err(RunError::PeerRejected("served by another user".into())));
        assert_eq!(&rejected.lines[2..], ["connect: ok", "owner check: served by another user"]);
        assert_eq!(rejected.exit, 5);
    }

    #[test]
    fn a_token_problem_outranks_an_unreachable_app_in_the_exit_code() {
        let report = doctor("", Platform::Mac, &file_endpoint(), |_| Err(RunError::Unreachable));
        assert_eq!(report.exit, 2);
        assert_eq!(report.lines[2], "connect: nothing answers");
    }

    #[test]
    fn any_other_connect_failure_exits_1() {
        let report = doctor(SECRET, Platform::Mac, &file_endpoint(), |_| Err(RunError::Io(io::Error::from(io::ErrorKind::TimedOut))));
        assert_eq!(report.exit, 1);
        assert!(report.lines[2].starts_with("connect: failed"));
    }
}
