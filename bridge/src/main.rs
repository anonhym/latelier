//! `latelier-agent-bridge`: pipes an Agent client's stdio to L'Atelier's local socket (X27 section 4.2).
//!
//! Reads `LATELIER_AGENT_TOKEN`, finds the endpoint, sends one handshake line carrying the token and
//! the working folder, then relays the client's messages to the app and the app's to the client until
//! the client closes its input. It keeps the client's session alive across the app's absence: while the
//! app is away it answers for it, and when the app is back it reconnects and replays the client's
//! `initialize` (`session.rs`, `driver.rs`). It opens no window, database or Mongo client, never starts
//! the app, and never prints the token.
//!
//! Two flags: `--version`, and `--doctor`, which sends the token to the app and nowhere else, asks it
//! for a discovery reply, and says whether the token was accepted (X27 section 17.8).
//!
//! Exit codes: 0 a clean close, 1 the stream broke, 2 the token is missing or malformed, 3 the app was
//! never reachable and the client closed its input (and `--doctor`'s code for an unreachable app), 4 the
//! app refused the session (an unknown or revoked token, a protocol it does not speak, or a session it
//! could not record), 5 the pipe is not served by the current user's process (Windows only; the token
//! was not sent).

mod diagnostics;
mod driver;
mod endpoint;
mod peer;
mod relay;
mod scan;
mod session;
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

/// Reports on the token, the endpoint, the connection and the token's standing with the app. It sends
/// the token to the app, as a start does, and nowhere else; it never prints it. Exits as a normal start would.
fn doctor() -> ExitCode {
    // `var` fails on a value that is not valid Unicode; a token never is. Only parsed, never printed.
    let raw = std::env::var(TOKEN_ENV).unwrap_or_default();
    let platform = Platform::current();
    let resolved = endpoint::resolve(platform, &Env::from_process(), |path| std::fs::read_to_string(path));
    let report = diagnostics::doctor(&raw, platform, &resolved, |endpoint, request| {
        transport::exchange(endpoint, request, diagnostics::DOCTOR_TIMEOUT)
    });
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

    // Display-only in the app, so a path that is not valid Unicode is sent lossily rather than not at all.
    let folder = std::env::current_dir().ok().map(|dir| dir.to_string_lossy().into_owned());
    driver::run(token.handshake(folder.as_deref()).into_bytes())
}
