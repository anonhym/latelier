//! macOS and Linux: a Unix domain socket, two threads.
//!
//! A socket is full duplex and `try_clone` hands each thread its own handle,
//! so one thread copies stdin to the socket while the other copies the socket
//! to stdout, and neither can stall the other.

use std::io::{self, Read, Write};
use std::net::Shutdown;
use std::os::unix::net::UnixStream;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{mpsc, Arc};
use std::thread;
use std::time::Duration;

use crate::relay::{copy_flushing, is_closed, HandshakeVerdict, ReplyTap, RunError, SessionEnd};

/// After stdin ends, how long the app gets to answer what is in flight before the bridge leaves.
const DRAIN_GRACE: Duration = Duration::from_secs(2);

/// What `connect` hands to `run`.
pub type Stream = UnixStream;

/// Opens the endpoint and writes nothing, so `--doctor` can use it without the token leaving the process.
pub fn connect(endpoint: &str) -> Result<Stream, RunError> {
    UnixStream::connect(endpoint).map_err(|_| RunError::Unreachable)
}

pub fn run(stream: Stream, handshake: &[u8]) -> Result<SessionEnd, RunError> {
    let verdict = HandshakeVerdict::default();
    let result = relay(stream, handshake, io::stdin(), ReplyTap::new(io::stdout(), verdict.clone()));
    // A refusal wins over whatever the close after it looked like: the app sent its line and hung up.
    match verdict.get() {
        Some(refusal) => Err(RunError::Refused(refusal)),
        None => result,
    }
}

enum Finished {
    /// The input ended or failed; the socket's write side is already shut.
    Input(io::Result<()>),
    /// The socket ended or failed.
    Socket(io::Result<()>),
}

/// Passes writes through and records that one failed, so a socket-to-stdout copy that ended on a write
/// error (the client closed its stdout) is told apart from one that ended on the socket.
struct WriteWatch<W> {
    inner: W,
    failed: Arc<AtomicBool>,
}

impl<W: Write> Write for WriteWatch<W> {
    fn write(&mut self, data: &[u8]) -> io::Result<usize> {
        self.inner.write(data).inspect_err(|_| self.failed.store(true, Ordering::SeqCst))
    }

    fn flush(&mut self) -> io::Result<()> {
        self.inner.flush().inspect_err(|_| self.failed.store(true, Ordering::SeqCst))
    }
}

/// Who closed, when the socket's end reached the channel before the input's did. The input's end can
/// trail the app's by a moment even when it came first, since the app answers it, so the flag the
/// input thread sets before it tells the app decides. A client whose stdout went away has left too,
/// whatever the socket did.
fn socket_end(input_done: bool, output_failed: bool) -> SessionEnd {
    if input_done || output_failed {
        SessionEnd::ClientClosed
    } else {
        SessionEnd::AppClosed
    }
}

/// Sends the handshake, then copies both ways until either side closes.
pub fn relay<R, W>(stream: UnixStream, handshake: &[u8], mut input: R, output: W) -> Result<SessionEnd, RunError>
where
    R: Read + Send + 'static,
    W: Write + Send + 'static,
{
    let mut to_app = stream.try_clone().map_err(RunError::Io)?;
    let mut from_app = stream;
    to_app.write_all(handshake).map_err(RunError::Io)?;

    let (tx, rx) = mpsc::channel();
    let tx_input = tx.clone();
    // Set before the app is told the client is done, so that the app ending its side in answer is
    // never taken for the app closing first, whichever event reaches the channel first.
    let input_done = Arc::new(AtomicBool::new(false));
    let input_done_by_input = Arc::clone(&input_done);
    thread::spawn(move || {
        let copied = copy_flushing(&mut input, &mut to_app).map(|_| ());
        if copied.is_ok() {
            input_done_by_input.store(true, Ordering::SeqCst);
        }
        // Tells the app the Agent client is done, so it can end its side.
        let _ = to_app.shutdown(Shutdown::Write);
        let _ = tx_input.send(Finished::Input(copied));
    });
    let output_failed = Arc::new(AtomicBool::new(false));
    let output_failed_by_socket = Arc::clone(&output_failed);
    thread::spawn(move || {
        let mut watched = WriteWatch { inner: output, failed: output_failed_by_socket };
        let copied = copy_flushing(&mut from_app, &mut watched).map(|_| ());
        let _ = tx.send(Finished::Socket(copied));
    });

    let settle = |result: io::Result<()>, end: SessionEnd| match result {
        Err(e) if !is_closed(&e) => Err(RunError::Io(e)),
        _ => Ok(end),
    };
    match rx.recv() {
        // The socket ended first: the app hung up while the client was still there, unless the client's
        // input had already ended and the app was only answering that.
        Ok(Finished::Socket(result)) => settle(result, socket_end(input_done.load(Ordering::SeqCst), output_failed.load(Ordering::SeqCst))),
        // Stdin is never a socket, so a closed-peer error out of the input copy is a failed write to the
        // socket: the app hung up while the client was still sending.
        Ok(Finished::Input(Err(e))) if is_closed(&e) => Ok(SessionEnd::AppClosed),
        Ok(Finished::Input(Err(e))) => settle(Err(e), SessionEnd::ClientClosed),
        // The client closed stdin: give the app a moment to finish replying, then go.
        Ok(Finished::Input(Ok(()))) => match rx.recv_timeout(DRAIN_GRACE) {
            Ok(Finished::Socket(result)) => settle(result, SessionEnd::ClientClosed),
            _ => Ok(SessionEnd::ClientClosed),
        },
        Err(_) => Ok(SessionEnd::ClientClosed),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{BufRead, BufReader, Cursor};
    use std::os::unix::net::UnixListener;
    use std::sync::{Arc, Mutex};

    /// A `Write` that keeps what it is given where the test can read it.
    #[derive(Clone, Default)]
    struct Shared(Arc<Mutex<Vec<u8>>>);

    impl Write for Shared {
        fn write(&mut self, data: &[u8]) -> io::Result<usize> {
            self.0.lock().unwrap().extend_from_slice(data);
            Ok(data.len())
        }
        fn flush(&mut self) -> io::Result<()> {
            Ok(())
        }
    }

    fn socket_pair() -> (UnixStream, UnixStream) {
        UnixStream::pair().unwrap()
    }

    /// How long a stand-in app waits on the bridge before the test fails. On macOS a peer blocked in
    /// `read` is now and then not woken by the bridge's `shutdown(Shutdown::Write)`; without a bound
    /// that is a test that never finishes, and with one it is a failure that says what was missed.
    const APP_PATIENCE: Duration = Duration::from_secs(5);

    /// The app's end of a socket pair, set to give up waiting after `APP_PATIENCE`.
    fn impatient(server: &UnixStream) {
        server.set_read_timeout(Some(APP_PATIENCE)).unwrap();
    }

    const MISSED_WAKE_UP: &str = "the app never saw the bridge's shutdown of its write side (a missed wake-up, or the bridge never shut it)";

    #[test]
    fn the_handshake_goes_first_then_input_is_forwarded_and_replies_come_back() {
        let (client, server) = socket_pair();
        let server_thread = thread::spawn(move || {
            impatient(&server);
            let mut reader = BufReader::new(server.try_clone().unwrap());
            let mut first = String::new();
            reader.read_line(&mut first).unwrap();
            let mut second = String::new();
            reader.read_line(&mut second).unwrap();
            // Answers only once the bridge has shut its write side, as the app does: closing earlier
            // would be the app ending the session before the client had.
            let mut rest = Vec::new();
            reader.read_to_end(&mut rest).expect(MISSED_WAKE_UP);
            let mut writer = server;
            writer.write_all(format!("echo:{second}").as_bytes()).unwrap();
            (first, second)
        });
        let out = Shared::default();
        let end = relay(client, b"HELLO\n", Cursor::new(b"ping\n".to_vec()), out.clone()).unwrap();
        assert_eq!(end, SessionEnd::ClientClosed);
        let (first, second) = server_thread.join().unwrap();
        assert_eq!(first, "HELLO\n");
        assert_eq!(second, "ping\n");
        assert_eq!(out.0.lock().unwrap().as_slice(), b"echo:ping\n");
    }

    #[test]
    fn the_app_closing_ends_the_relay_even_while_stdin_stays_open() {
        struct Blocked(mpsc::Receiver<()>);
        impl Read for Blocked {
            fn read(&mut self, _: &mut [u8]) -> io::Result<usize> {
                // Never yields until the test is over: an open stdin.
                let _ = self.0.recv();
                Ok(0)
            }
        }
        let (client, server) = socket_pair();
        let (keep_open, blocked) = mpsc::channel::<()>();
        let server_thread = thread::spawn(move || {
            let mut reader = BufReader::new(server.try_clone().unwrap());
            let mut line = String::new();
            reader.read_line(&mut line).unwrap();
            let mut writer = server;
            writer.write_all(b"bye\n").unwrap();
            // Dropping both halves closes the socket.
        });
        let out = Shared::default();
        let end = relay(client, b"HELLO\n", Blocked(blocked), out.clone()).unwrap();
        server_thread.join().unwrap();
        assert_eq!(out.0.lock().unwrap().as_slice(), b"bye\n");
        // The socket ended first while the input was still open: the app closed the session.
        assert_eq!(end, SessionEnd::AppClosed);
        drop(keep_open);
    }

    #[test]
    fn a_socket_that_ends_after_the_input_did_is_the_clients_close() {
        assert_eq!(socket_end(true, false), SessionEnd::ClientClosed);
        assert_eq!(socket_end(false, false), SessionEnd::AppClosed);
        assert_eq!(socket_end(false, true), SessionEnd::ClientClosed);
    }

    #[test]
    fn a_write_the_closed_socket_refuses_is_the_apps_close() {
        // The app reads the handshake, sends a byte and hangs up. Its byte is stuck in a writer that
        // never returns, so the socket reader raises no event, and the input's failed write to the
        // closed socket is the only thing that can end the relay.
        struct Stuck(mpsc::Receiver<()>);
        impl Write for Stuck {
            fn write(&mut self, data: &[u8]) -> io::Result<usize> {
                let _ = self.0.recv();
                Ok(data.len())
            }
            fn flush(&mut self) -> io::Result<()> {
                Ok(())
            }
        }
        struct AfterTheAppLeft(mpsc::Receiver<()>);
        impl Read for AfterTheAppLeft {
            fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
                let _ = self.0.recv();
                let request = b"a request";
                buf[..request.len()].copy_from_slice(request);
                Ok(request.len())
            }
        }
        let (client, server) = socket_pair();
        let (left, after_it_left) = mpsc::channel::<()>();
        let (release, stuck) = mpsc::channel::<()>();
        let server_thread = thread::spawn(move || {
            let mut line = String::new();
            BufReader::new(server.try_clone().unwrap()).read_line(&mut line).unwrap();
            let mut writer = server;
            writer.write_all(b"x").unwrap();
            // Both halves are dropped here, then the input is let go.
            drop(writer);
            left.send(()).unwrap();
        });
        let end = relay(client, b"HELLO\n", AfterTheAppLeft(after_it_left), Stuck(stuck)).unwrap();
        server_thread.join().unwrap();
        assert_eq!(end, SessionEnd::AppClosed);
        drop(release);
    }

    #[test]
    fn a_client_whose_stdout_went_away_is_the_clients_close() {
        struct Gone;
        impl Write for Gone {
            fn write(&mut self, _: &[u8]) -> io::Result<usize> {
                Err(io::Error::from(io::ErrorKind::BrokenPipe))
            }
            fn flush(&mut self) -> io::Result<()> {
                Ok(())
            }
        }
        struct Open(mpsc::Receiver<()>);
        impl Read for Open {
            fn read(&mut self, _: &mut [u8]) -> io::Result<usize> {
                let _ = self.0.recv();
                Ok(0)
            }
        }
        let (client, server) = socket_pair();
        let (keep_open, open) = mpsc::channel::<()>();
        let (done, hold) = mpsc::channel::<()>();
        let server_thread = thread::spawn(move || {
            let mut line = String::new();
            BufReader::new(server.try_clone().unwrap()).read_line(&mut line).unwrap();
            let mut writer = server;
            writer.write_all(b"a reply").unwrap();
            // Stays up: the socket never ends, only the client's stdout fails.
            let _ = hold.recv();
        });
        let end = relay(client, b"HELLO\n", Open(open), Gone).unwrap();
        assert_eq!(end, SessionEnd::ClientClosed);
        drop(done);
        server_thread.join().unwrap();
        drop(keep_open);
    }

    #[test]
    fn a_real_error_on_the_input_is_an_error() {
        struct Failing;
        impl Read for Failing {
            fn read(&mut self, _: &mut [u8]) -> io::Result<usize> {
                Err(io::Error::from(io::ErrorKind::PermissionDenied))
            }
        }
        let (client, _server) = socket_pair();
        let err = relay(client, b"HELLO\n", Failing, Shared::default()).unwrap_err();
        assert!(matches!(err, RunError::Io(e) if e.kind() == io::ErrorKind::PermissionDenied));
    }

    #[test]
    fn stdin_ending_shuts_the_write_side_so_the_app_sees_the_end() {
        let (client, server) = socket_pair();
        let server_thread = thread::spawn(move || {
            impatient(&server);
            let mut all = Vec::new();
            let mut reader = server.try_clone().unwrap();
            // read_to_end returns only once the bridge has shut its write side.
            reader.read_to_end(&mut all).expect(MISSED_WAKE_UP);
            let mut writer = server;
            writer.write_all(b"done").unwrap();
            all
        });
        let out = Shared::default();
        relay(client, b"HELLO\n", Cursor::new(b"abc".to_vec()), out.clone()).unwrap();
        assert_eq!(server_thread.join().unwrap(), b"HELLO\nabc");
        assert_eq!(out.0.lock().unwrap().as_slice(), b"done");
    }

    #[test]
    fn both_directions_move_a_megabyte_at_once() {
        let (client, server) = socket_pair();
        let payload: Vec<u8> = (0..1_048_576u32).map(|i| (i % 251) as u8).collect();
        let expected = payload.clone();
        let server_thread = thread::spawn(move || {
            let mut reader = server.try_clone().unwrap();
            let mut writer = server;
            // Echo while still reading: the app writing and reading at the same time.
            let mut hello = [0u8; 6];
            impatient(&writer);
            reader.read_exact(&mut hello).unwrap();
            let mut buf = [0u8; 8192];
            loop {
                let n = reader.read(&mut buf).expect(MISSED_WAKE_UP);
                if n == 0 {
                    return;
                }
                writer.write_all(&buf[..n]).unwrap();
            }
        });
        let out = Shared::default();
        relay(client, b"HELLO\n", Cursor::new(payload), out.clone()).unwrap();
        server_thread.join().unwrap();
        assert_eq!(*out.0.lock().unwrap(), expected);
    }

    #[test]
    fn a_refusal_line_then_a_close_is_a_refusal_and_the_line_is_still_forwarded() {
        let dir = std::env::temp_dir().join(format!("lb-refuse-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("s.sock");
        let listener = UnixListener::bind(&path).unwrap();
        let server = thread::spawn(move || {
            let (stream, _) = listener.accept().unwrap();
            let mut line = String::new();
            BufReader::new(stream.try_clone().unwrap()).read_line(&mut line).unwrap();
            let mut writer = stream;
            writer
                .write_all(b"{\"jsonrpc\":\"2.0\",\"id\":null,\"error\":{\"code\":-32001,\"message\":\"Agent token refused\"}}\n")
                .unwrap();
        });
        // `run` reads the real stdin, which a test harness gives /dev/null: it ends at once, and the app's line is still waited for.
        let result = run(connect(path.to_str().unwrap()).unwrap(), b"HELLO\n");
        server.join().unwrap();
        std::fs::remove_dir_all(&dir).unwrap();
        assert!(matches!(result, Err(RunError::Refused(crate::relay::Refusal::Token))), "{result:?}");
    }

    #[test]
    fn a_missing_socket_is_unreachable() {
        let err = connect("/nonexistent-dir-for-the-bridge-test/agent.sock").unwrap_err();
        assert!(matches!(err, RunError::Unreachable));
    }

    #[test]
    fn a_stale_socket_file_is_unreachable() {
        let dir = std::env::temp_dir().join(format!("lb-stale-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("s.sock");
        drop(UnixListener::bind(&path).unwrap());
        let err = connect(path.to_str().unwrap()).unwrap_err();
        std::fs::remove_dir_all(&dir).unwrap();
        assert!(matches!(err, RunError::Unreachable));
    }
}
