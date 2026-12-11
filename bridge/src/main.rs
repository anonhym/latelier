//! `latelier-agent-bridge`: pipes an Agent client's stdio to L'Atelier's local socket (X27 section 4.2).
//!
//! Reads `LATELIER_AGENT_TOKEN`, finds the endpoint, sends one handshake line
//! carrying the token and the working folder, then copies bytes both ways until
//! either side closes. It opens no window, database or Mongo client, never
//! starts the app, and never prints the token.
//!
//! Two flags never touch the token's value: `--version`, and `--doctor`, which connects and hangs up
//! without sending the handshake (X27 section 17.8).
//!
//! Exit codes: 0 a clean close, 1 the stream broke after it connected, 2 the
//! token is missing or malformed, 3 the app is not reachable, 4 the app
//! refused the session (an unknown or revoked token, a protocol it does not
//! speak, or a session it could not record), 5 the pipe is not served by the
//! current user's process (Windows only; the token was not sent).

mod diagnostics;
mod endpoint;
mod peer;
mod relay;
mod token;

#[cfg(unix)]
mod pipe_unix;
#[cfg(unix)]
use pipe_unix as transport;

mod poll_relay;
#[cfg(windows)]
mod pipe_windows;
#[cfg(windows)]
use pipe_windows as transport;

#[cfg(not(any(unix, windows)))]
compile_error!("latelier-agent-bridge supports Unix and Windows only");

use std::process::ExitCode;

use diagnostics::Mode;
use endpoint::{Env, Platform};
use relay::{Refusal, RunError, SessionEnd};
use token::{Token, TokenError, TOKEN_ENV};

fn main() -> ExitCode {
    match diagnostics::parse_args(std::env::args_os().skip(1)) {
        Mode::Run => run(),
        Mode::Version => {
            println!("{}", diagnostics::version());
            ExitCode::SUCCESS
        }
        Mode::Doctor => doctor(),
        Mode::Unknown => {
            eprintln!("{}", diagnostics::UNKNOWN_ARGUMENT);
            ExitCode::from(2)
        }
    }
}

/// Reports on the token, the endpoint and the connection, and hangs up without a word: the handshake
/// line is the token, so it is never sent. Exits as a normal start would.
fn doctor() -> ExitCode {
    // `var` fails on a value that is not valid Unicode; a token never is. Only parsed, never printed.
    let raw = std::env::var(TOKEN_ENV).unwrap_or_default();
    let platform = Platform::current();
    let resolved = endpoint::resolve(platform, &Env::from_process(), |path| std::fs::read_to_string(path));
    let report = diagnostics::doctor(&raw, platform, &resolved, |endpoint| transport::connect(endpoint).map(drop));
    for line in &report.lines {
        println!("{line}");
    }
    ExitCode::from(report.exit)
}

fn run() -> ExitCode {
    // `var` fails on a value that is not valid Unicode; a token never is.
    let raw = std::env::var(TOKEN_ENV).unwrap_or_default();
    let token = match Token::parse(&raw) {
        Ok(token) => token,
        Err(TokenError::Missing) => {
            eprintln!("{TOKEN_ENV} is not set");
            return ExitCode::from(2);
        }
        Err(TokenError::Malformed) => {
            // The value is never echoed: it is a secret, or something that looks like one.
            eprintln!("{TOKEN_ENV} must be 1 to 256 characters from A-Z, a-z, 0-9, - and _");
            return ExitCode::from(2);
        }
    };
    drop(raw);

    // The Agent client shows these stderr lines to the user, which is why the bridge does not answer MCP
    // itself while the app is away (X27 section 17.11): the line has to name the cause and the fix.
    let platform = Platform::current();
    let resolved = match endpoint::resolve(platform, &Env::from_process(), |path| std::fs::read_to_string(path)) {
        Ok(resolved) => resolved,
        Err(err) => {
            eprintln!("{}", diagnostics::not_running(&err.cause(platform)));
            return ExitCode::from(3);
        }
    };
    let stream = match transport::connect(&resolved.endpoint) {
        Ok(stream) => stream,
        Err(err) => return fail(err, &resolved),
    };

    // Display-only in the app, so a path that is not valid Unicode is sent lossily rather than not at all.
    let folder = std::env::current_dir().ok().map(|dir| dir.to_string_lossy().into_owned());
    match transport::run(stream, token.handshake(folder.as_deref()).as_bytes()) {
        Ok(SessionEnd::ClientClosed) => ExitCode::SUCCESS,
        Ok(SessionEnd::AppClosed) => {
            eprintln!("{}", diagnostics::SESSION_ENDED);
            ExitCode::SUCCESS
        }
        Err(err) => fail(err, &resolved),
    }
}

/// Prints the one line for a failed run and gives its exit code. `resolved` says where the endpoint came
/// from, which is what an unreachable one needs to name.
fn fail(err: RunError, resolved: &endpoint::Resolved) -> ExitCode {
    match err {
        RunError::Unreachable => {
            eprintln!("{}", diagnostics::not_running(&resolved.unreachable_cause()));
            ExitCode::from(3)
        }
        RunError::Refused(refusal) => {
            eprintln!(
                "{}",
                match refusal {
                    Refusal::Token => diagnostics::TOKEN_REFUSED.to_owned(),
                    Refusal::Protocol => diagnostics::protocol_refused(),
                    Refusal::SessionRecord => diagnostics::RECORD_FAILED.to_owned(),
                }
            );
            ExitCode::from(4)
        }
        RunError::PeerRejected(reason) => {
            eprintln!("latelier-agent-bridge: {reason}");
            ExitCode::from(5)
        }
        RunError::Io(err) => {
            eprintln!("latelier-agent-bridge: connection lost ({:?})", err.kind());
            ExitCode::from(1)
        }
    }
}
