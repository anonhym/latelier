//! The bridge's run loop (X27 section 4.2): one thread owns the client's stdout and the app's socket,
//! and everything else (stdin, each connection's reader and writer) only sends it events.
//!
//! The loop connects to the app, and keeps trying while the app is away, with a growing wait between
//! tries. Lines go through `Session`, which says what to write where; the loop writes it.
//!
//! Exit codes: 0 a clean close, 1 the stream broke, 2 the token is missing or malformed (decided
//! before the loop starts), 3 the app was never reachable and the client closed its input, 4 the app
//! refused the session, 5 the pipe is not served by the current user's process (Windows only).

use std::io::{self, Read, Write};
use std::process::ExitCode;
use std::sync::mpsc::{self, Receiver, RecvTimeoutError, Sender};
use std::thread;
use std::time::{Duration, Instant};

use crate::diagnostics;
use crate::endpoint::{self, Env, Platform, Resolved};
use crate::relay::{is_closed, Refusal, RunError};
use crate::scan::LineBuffer;
use crate::session::{Action, Session};
use crate::transport;

/// What the loop is told, by the threads that wait on something.
#[derive(Debug)]
pub enum Event {
    /// Bytes from the client's stdin.
    Stdin(Vec<u8>),
    /// Stdin ended, or failed (`Some`).
    StdinEnd(Option<io::Error>),
    /// Bytes from the app, on the connection numbered `conn`.
    App { conn: u64, data: Vec<u8> },
    /// The app's end of connection `conn` is over.
    AppEnd { conn: u64 },
}

/// What the loop holds for an open connection: where to send bytes to the app.
pub struct Link {
    to_app: Option<Sender<Vec<u8>>>,
}

impl Link {
    pub fn new(to_app: Sender<Vec<u8>>) -> Link {
        Link { to_app: Some(to_app) }
    }

    /// Queues bytes for the app. A connection whose writer has already stopped has also reported its
    /// end, so the loop learns of it from that event and the bytes have nowhere to go.
    pub fn send(&self, bytes: Vec<u8>) {
        if let Some(sender) = &self.to_app {
            let _ = sender.send(bytes);
        }
    }

    /// Tells the app the client is done: the socket's write side is shut once what was queued is written.
    pub fn close_write(&mut self) {
        self.to_app = None;
    }
}

/// How long the loop waits for things.
pub struct Timing {
    /// The wait before the second try, doubling after each failed one.
    pub first_retry: Duration,
    /// The longest wait between tries.
    pub retry_cap: Duration,
    /// After the app closed a session, how long before the loop looks for it again. Long enough that an
    /// app which is quitting has stopped accepting.
    pub probe_delay: Duration,
    /// After the client closed its input, how long the app gets to answer what is in flight.
    pub drain: Duration,
    /// How long a new socket gets to answer the replayed `initialize`, while the client's lines wait.
    pub replay: Duration,
}

pub const TIMING: Timing = Timing {
    first_retry: Duration::from_millis(250),
    retry_cap: Duration::from_secs(5),
    probe_delay: Duration::from_millis(250),
    drain: Duration::from_secs(2),
    replay: Duration::from_secs(10),
};

/// The wait after `current`, doubled up to the cap.
fn next_wait(current: Duration, timing: &Timing) -> Duration {
    (current * 2).min(timing.retry_cap)
}

/// Prints one line to stderr. It is advice for a person, so a stderr that is closed or full is not worth a crash.
fn note(line: &str) {
    let _ = writeln!(io::stderr(), "{line}");
}

fn spawn_stdin(events: Sender<Event>) {
    thread::spawn(move || {
        let mut stdin = io::stdin().lock();
        let mut buf = [0u8; 16 * 1024];
        loop {
            match stdin.read(&mut buf) {
                Ok(0) => {
                    let _ = events.send(Event::StdinEnd(None));
                    return;
                }
                Ok(n) => {
                    if events.send(Event::Stdin(buf[..n].to_vec())).is_err() {
                        return;
                    }
                }
                Err(e) if e.kind() == io::ErrorKind::Interrupted => continue,
                Err(e) => {
                    let _ = events.send(Event::StdinEnd(Some(e)));
                    return;
                }
            }
        }
    });
}

/// The one line for a refusal, then exit 4.
pub fn refusal_exit(refusal: Refusal) -> ExitCode {
    note(&match refusal {
        Refusal::Token => diagnostics::TOKEN_REFUSED.to_owned(),
        Refusal::Protocol => diagnostics::protocol_refused(),
        Refusal::SessionRecord => diagnostics::RECORD_FAILED.to_owned(),
    });
    ExitCode::from(4)
}

/// Prints the one line for a failed connect and gives its exit code. `resolved` says where the endpoint
/// came from, which is what an unreachable one needs to name.
fn exit_for(err: RunError, resolved: &Resolved) -> ExitCode {
    match err {
        RunError::Unreachable => {
            note(&diagnostics::not_running(&resolved.unreachable_cause()));
            ExitCode::from(3)
        }
        RunError::PeerRejected(reason) => {
            note(&format!("latelier-agent-bridge: {reason}"));
            ExitCode::from(5)
        }
        RunError::Io(err) => {
            note(&format!("latelier-agent-bridge: connection lost ({:?})", err.kind()));
            ExitCode::from(1)
        }
    }
}

struct Driver {
    handshake: Vec<u8>,
    platform: Platform,
    timing: &'static Timing,
    events: Sender<Event>,
    session: Session,
    stdin_lines: LineBuffer,
    app_lines: LineBuffer,
    link: Option<Link>,
    /// The number of the current connection, or of the last one while there is none. Events for any other are stale.
    conn: u64,
    /// Whether a connection has ever been open in this run.
    ever_connected: bool,
    /// Whether this stretch without the app has been announced on stderr yet.
    announced: bool,
    next_attempt: Option<Instant>,
    wait: Duration,
    /// Set when the app has just closed a session: the next try is not a reconnect but a look at why.
    /// An app that still answers closed the session on purpose (the user ended it, or the token went),
    /// and the bridge leaves with it; one that does not answer is gone, and the bridge waits for it.
    probe: bool,
    /// When the client closed its input: the time the app has to finish.
    draining: Option<Instant>,
    /// When the app must have answered the replayed `initialize` by, while the session waits for it.
    replay_deadline: Option<Instant>,
}

/// Runs the bridge until it has an exit code. `handshake` is the first line of every connection.
pub fn run(handshake: Vec<u8>) -> ExitCode {
    let (events, inbox) = mpsc::channel();
    spawn_stdin(events.clone());
    let mut driver = Driver {
        handshake,
        platform: Platform::current(),
        timing: &TIMING,
        events,
        session: Session::new(),
        stdin_lines: LineBuffer::default(),
        app_lines: LineBuffer::default(),
        link: None,
        conn: 0,
        ever_connected: false,
        announced: false,
        next_attempt: None,
        wait: TIMING.first_retry,
        probe: false,
        draining: None,
        replay_deadline: None,
    };
    if let Some(code) = driver.attempt() {
        return code;
    }
    driver.run_loop(&inbox)
}

impl Driver {
    fn run_loop(&mut self, inbox: &Receiver<Event>) -> ExitCode {
        loop {
            if !self.session.replaying() {
                self.replay_deadline = None;
            }
            let deadline = [self.draining, self.next_attempt, self.replay_deadline].into_iter().flatten().min();
            let received = match deadline {
                Some(at) => inbox.recv_timeout(at.saturating_duration_since(Instant::now())),
                None => inbox.recv().map_err(|_| RecvTimeoutError::Disconnected),
            };
            let outcome = match received {
                Ok(event) => self.on_event(event),
                Err(RecvTimeoutError::Timeout) => self.on_deadline(),
                // The loop holds a sender itself, so this cannot happen; if it did, nothing could ever arrive.
                Err(RecvTimeoutError::Disconnected) => {
                    note("latelier-agent-bridge: internal error (the event channel closed)");
                    Some(ExitCode::from(1))
                }
            };
            if let Some(code) = outcome {
                return code;
            }
        }
    }

    fn on_deadline(&mut self) -> Option<ExitCode> {
        if self.draining.is_some() {
            // The client left and the app did not finish in time.
            return Some(ExitCode::SUCCESS);
        }
        let now = Instant::now();
        if self.replay_deadline.is_some_and(|at| at <= now) {
            self.replay_deadline = None;
            let actions = self.session.replay_timed_out();
            return self.perform(actions);
        }
        if self.link.is_none() && self.next_attempt.is_some_and(|at| at <= now) {
            return self.attempt();
        }
        None
    }

    fn on_event(&mut self, event: Event) -> Option<ExitCode> {
        match event {
            Event::Stdin(data) => {
                for line in self.stdin_lines.push(&data) {
                    if let Some(code) = self.client_line(&line) {
                        return Some(code);
                    }
                }
                None
            }
            Event::StdinEnd(error) => self.on_stdin_end(error),
            Event::App { conn, data } if conn == self.conn && self.link.is_some() => {
                for line in self.app_lines.push(&data) {
                    let actions = self.session.app_line(&line);
                    if let Some(code) = self.perform(actions) {
                        return Some(code);
                    }
                }
                None
            }
            Event::AppEnd { conn } if conn == self.conn && self.link.is_some() => self.on_app_end(),
            // The end of a connection the loop has already moved on from.
            Event::App { .. } | Event::AppEnd { .. } => None,
        }
    }

    fn client_line(&mut self, line: &[u8]) -> Option<ExitCode> {
        let actions = self.session.client_line(line);
        self.perform(actions)
    }

    fn on_stdin_end(&mut self, error: Option<io::Error>) -> Option<ExitCode> {
        if let Some(rest) = self.stdin_lines.finish() {
            if let Some(code) = self.client_line(&rest) {
                return Some(code);
            }
        }
        if let Some(err) = error {
            if !is_closed(&err) {
                note(&format!("latelier-agent-bridge: cannot read stdin ({:?})", err.kind()));
                return Some(ExitCode::from(1));
            }
        }
        match &mut self.link {
            Some(link) => {
                // Gives the app a moment to finish what it is answering, then the bridge leaves.
                link.close_write();
                self.draining = Some(Instant::now() + self.timing.drain);
                None
            }
            // Never reached the app during this run: that is what the old exit code was for.
            None if !self.ever_connected => Some(ExitCode::from(3)),
            None => Some(ExitCode::SUCCESS),
        }
    }

    fn on_app_end(&mut self) -> Option<ExitCode> {
        if let Some(rest) = self.app_lines.finish() {
            let actions = self.session.app_line(&rest);
            if let Some(code) = self.perform(actions) {
                return Some(code);
            }
        }
        self.link = None;
        if self.draining.is_some() {
            // The client had left, and the app ended its side in answer.
            return Some(ExitCode::SUCCESS);
        }
        // Every request the app left unanswered gets its answer now.
        let actions = self.session.app_closed();
        if let Some(code) = self.perform(actions) {
            return Some(code);
        }
        self.probe = true;
        self.next_attempt = Some(Instant::now() + self.timing.probe_delay);
        None
    }

    /// Lets go of a socket the session gave up on, and looks for the app again after the usual wait.
    /// The session has already answered the client for what was in flight. Events from the old
    /// connection are stale from here, so its reader may report whatever it likes.
    fn drop_app(&mut self) {
        self.link = None;
        self.probe = false;
        self.next_attempt = Some(Instant::now() + self.wait);
        self.wait = next_wait(self.wait, self.timing);
    }

    /// One try at reaching the app. `None` means the loop goes on, connected or waiting.
    fn attempt(&mut self) -> Option<ExitCode> {
        let resolved = endpoint::resolve(self.platform, &Env::from_process(), |path| std::fs::read_to_string(path));
        let failure = match &resolved {
            Err(err) => err.cause(self.platform),
            Ok(found) => match transport::connect(&found.endpoint) {
                Ok(stream) => return self.connected(stream),
                Err(RunError::Unreachable) => found.unreachable_cause(),
                Err(other) => return Some(exit_for(other, found)),
            },
        };
        // A probe that finds nobody is the usual end of an app: the wait for it begins.
        self.probe = false;
        if !self.announced {
            self.announced = true;
            note(&diagnostics::not_running(&failure));
        }
        self.next_attempt = Some(Instant::now() + self.wait);
        self.wait = next_wait(self.wait, self.timing);
        None
    }

    fn connected(&mut self, stream: transport::Stream) -> Option<ExitCode> {
        if self.probe {
            // The app answers, so it closed the session on purpose. This socket never sent a word.
            drop(stream);
            note(diagnostics::SESSION_ENDED);
            return Some(ExitCode::SUCCESS);
        }
        self.conn += 1;
        let link = match transport::open(stream, self.conn, self.events.clone()) {
            Ok(link) => link,
            Err(err) => {
                note(&format!("latelier-agent-bridge: cannot use the connection ({:?})", err.kind()));
                return Some(ExitCode::from(1));
            }
        };
        link.send(self.handshake.clone());
        self.link = Some(link);
        self.ever_connected = true;
        self.announced = false;
        self.next_attempt = None;
        self.wait = self.timing.first_retry;
        self.app_lines = LineBuffer::default();
        let actions = self.session.connected();
        if self.session.replaying() {
            self.replay_deadline = Some(Instant::now() + self.timing.replay);
        }
        self.perform(actions)
    }

    /// Does what the session said, in order. An exit code ends the run.
    fn perform(&mut self, actions: Vec<Action>) -> Option<ExitCode> {
        for action in actions {
            match action {
                Action::ToClient(bytes) => {
                    let mut stdout = io::stdout().lock();
                    if let Err(err) = stdout.write_all(&bytes).and_then(|()| stdout.flush()) {
                        // A stdout that went away is the client leaving.
                        if is_closed(&err) {
                            return Some(ExitCode::SUCCESS);
                        }
                        note(&format!("latelier-agent-bridge: cannot write to stdout ({:?})", err.kind()));
                        return Some(ExitCode::from(1));
                    }
                }
                Action::ToApp(bytes) => match &self.link {
                    Some(link) => link.send(bytes),
                    None => {
                        note("latelier-agent-bridge: internal error (a line for the app with no connection)");
                        return Some(ExitCode::from(1));
                    }
                },
                Action::Refused(refusal) => return Some(refusal_exit(refusal)),
                Action::DropApp => self.drop_app(),
            }
        }
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_wait_doubles_to_the_cap_and_stays_there() {
        let mut wait = TIMING.first_retry;
        let mut seen = vec![wait];
        for _ in 0..8 {
            wait = next_wait(wait, &TIMING);
            seen.push(wait);
        }
        let millis: Vec<u128> = seen.iter().map(Duration::as_millis).collect();
        assert_eq!(millis, [250, 500, 1000, 2000, 4000, 5000, 5000, 5000, 5000]);
    }

    #[test]
    fn a_link_with_its_sender_closed_sends_nothing_and_does_not_panic() {
        let (tx, rx) = mpsc::channel();
        let mut link = Link::new(tx);
        link.send(b"a".to_vec());
        link.close_write();
        link.send(b"b".to_vec());
        assert_eq!(rx.iter().collect::<Vec<_>>(), [b"a".to_vec()]);
    }

    #[test]
    fn sending_to_a_writer_that_has_gone_is_not_an_error() {
        let (tx, rx) = mpsc::channel();
        drop(rx);
        Link::new(tx).send(b"a".to_vec());
    }
}
