//! macOS and Linux: a Unix domain socket, a reader thread and a writer thread per connection.
//!
//! A socket is full duplex and `try_clone` hands each thread its own handle, so neither direction can
//! stall the other. The threads only move bytes between the socket and the driver's channels: reading
//! lines, tracking requests and answering the client are the driver's and the session's business.

use std::io::{self, Read, Write};
use std::net::Shutdown;
use std::os::unix::net::UnixStream;
use std::sync::mpsc::{self, Sender};
use std::thread;
use std::time::Duration;

use crate::driver::{Event, Link};
use crate::relay::RunError;

/// What `connect` hands to `open`.
pub type Stream = UnixStream;

/// Opens the endpoint and writes nothing, so a probe can use it without the token leaving the process.
pub fn connect(endpoint: &str) -> Result<Stream, RunError> {
    UnixStream::connect(endpoint).map_err(|_| RunError::Unreachable)
}

/// Starts moving bytes for one connection: what the app writes arrives as `Event::App` for `conn`,
/// its end as `Event::AppEnd`, and what is sent on the returned link goes to the app. Dropping the
/// link's sender (or `close_write`) shuts the socket's write side, which tells the app the client is done.
pub fn open(stream: Stream, conn: u64, events: Sender<Event>) -> io::Result<Link> {
    let mut to_app = stream.try_clone()?;
    let mut from_app = stream;
    let (send, outgoing) = mpsc::channel::<Vec<u8>>();

    let reader_events = events.clone();
    thread::spawn(move || {
        let mut buf = [0u8; 16 * 1024];
        loop {
            match from_app.read(&mut buf) {
                Ok(0) => break,
                Ok(n) => {
                    if reader_events.send(Event::App { conn, data: buf[..n].to_vec() }).is_err() {
                        return;
                    }
                }
                Err(e) if e.kind() == io::ErrorKind::Interrupted => continue,
                // A reset or any other read failure ends the connection the same way a close does: the
                // loop's answer is the same, and which one it was is no use to anybody.
                Err(_) => break,
            }
        }
        // The loop may be gone already (the client left), and then nobody is waiting for this.
        let _ = reader_events.send(Event::AppEnd { conn });
    });

    thread::spawn(move || {
        let mut failed = false;
        for chunk in outgoing {
            if to_app.write_all(&chunk).is_err() {
                failed = true;
                break;
            }
        }
        // Tells the app the client is done, so it can end its side.
        let _ = to_app.shutdown(Shutdown::Write);
        if failed {
            // The app hung up while it was being written to: say so, the reader may not have noticed.
            let _ = events.send(Event::AppEnd { conn });
        }
    });

    Ok(Link::new(send))
}

/// `--doctor`: connects, writes `request` (the handshake and one request), and reads the app's first
/// line, giving up after `timeout`. The line has no newline.
pub fn exchange(endpoint: &str, request: &[u8], timeout: Duration) -> Result<Vec<u8>, RunError> {
    let mut stream = connect(endpoint)?;
    stream.set_read_timeout(Some(timeout)).map_err(RunError::Io)?;
    stream.set_write_timeout(Some(timeout)).map_err(RunError::Io)?;
    stream.write_all(request).map_err(RunError::Io)?;
    let line = read_first_line(&mut stream).map_err(RunError::Io)?;
    // Hang up politely: the app sees the client leave, not a reset.
    let _ = stream.shutdown(Shutdown::Both);
    Ok(line)
}

/// Reads until the first newline. A reply the app closes on without a newline is the line; none at all is an error.
fn read_first_line<R: Read>(reader: &mut R) -> io::Result<Vec<u8>> {
    let mut line = Vec::new();
    let mut buf = [0u8; 4096];
    loop {
        let n = match reader.read(&mut buf) {
            Ok(n) => n,
            Err(e) if e.kind() == io::ErrorKind::Interrupted => continue,
            // A read timeout is `WouldBlock` on Unix; say what it was.
            Err(e) if e.kind() == io::ErrorKind::WouldBlock => return Err(io::Error::from(io::ErrorKind::TimedOut)),
            Err(e) => return Err(e),
        };
        if n == 0 {
            return if line.is_empty() { Err(io::Error::from(io::ErrorKind::UnexpectedEof)) } else { Ok(line) };
        }
        if let Some(end) = buf[..n].iter().position(|&b| b == b'\n') {
            line.extend_from_slice(&buf[..end]);
            return Ok(line);
        }
        line.extend_from_slice(&buf[..n]);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{BufRead, BufReader};
    use std::os::unix::net::UnixListener;
    use std::sync::mpsc::Receiver;

    /// How long a test waits for an event before it fails with what it was waiting for.
    const PATIENCE: Duration = Duration::from_secs(5);

    fn next(events: &Receiver<Event>) -> Event {
        events.recv_timeout(PATIENCE).expect("no event arrived in time")
    }

    /// The bytes of the `App` events up to the first `AppEnd`.
    fn drain(events: &Receiver<Event>, conn: u64) -> Vec<u8> {
        let mut data = Vec::new();
        loop {
            match next(events) {
                Event::App { conn: c, data: d } if c == conn => data.extend(d),
                Event::AppEnd { conn: c } if c == conn => return data,
                other => panic!("unexpected {other:?}"),
            }
        }
    }

    #[test]
    fn what_the_app_writes_arrives_as_events_for_that_connection_and_the_end_is_one_too() {
        let (client, server) = UnixStream::pair().unwrap();
        let (events, received) = mpsc::channel();
        let _link = open(client, 7, events).unwrap();
        let mut server = server;
        server.write_all(b"one\ntwo").unwrap();
        drop(server);
        assert_eq!(drain(&received, 7), b"one\ntwo");
    }

    #[test]
    fn what_is_sent_on_the_link_reaches_the_app_in_order_and_closing_it_shuts_the_write_side() {
        let (client, server) = UnixStream::pair().unwrap();
        server.set_read_timeout(Some(PATIENCE)).unwrap();
        let (events, _received) = mpsc::channel();
        let mut link = open(client, 1, events).unwrap();
        link.send(b"HELLO\n".to_vec());
        link.send(b"ping\n".to_vec());
        link.close_write();
        let mut seen = Vec::new();
        // Ends only because the bridge shut its write side.
        BufReader::new(server).read_to_end(&mut seen).expect("the bridge never shut its write side");
        assert_eq!(seen, b"HELLO\nping\n");
    }

    #[test]
    fn a_write_to_an_app_that_hung_up_ends_the_connection_even_if_it_never_wrote_again() {
        let (client, server) = UnixStream::pair().unwrap();
        let (events, received) = mpsc::channel();
        let link = open(client, 3, events).unwrap();
        drop(server);
        link.send(b"into the void\n".to_vec());
        assert_eq!(drain(&received, 3), b"");
    }

    #[test]
    fn exchange_sends_the_request_and_returns_the_first_line_without_its_newline() {
        let dir = std::env::temp_dir().join(format!("lb-ex-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("a.sock");
        let listener = UnixListener::bind(&path).unwrap();
        let server = thread::spawn(move || {
            let (stream, _) = listener.accept().unwrap();
            let mut reader = BufReader::new(stream.try_clone().unwrap());
            let mut first = String::new();
            reader.read_line(&mut first).unwrap();
            let mut second = String::new();
            reader.read_line(&mut second).unwrap();
            let mut writer = stream;
            writer.write_all(b"{\"result\":{}}\nmore\n").unwrap();
            (first, second)
        });
        let line = exchange(path.to_str().unwrap(), b"HANDSHAKE\nREQUEST\n", PATIENCE).unwrap();
        assert_eq!(line, b"{\"result\":{}}");
        assert_eq!(server.join().unwrap(), ("HANDSHAKE\n".to_owned(), "REQUEST\n".to_owned()));
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn exchange_with_nothing_listening_is_unreachable() {
        assert!(matches!(exchange("/nonexistent-dir-for-the-bridge-test/a.sock", b"x\n", PATIENCE), Err(RunError::Unreachable)));
    }

    #[test]
    fn exchange_gives_up_on_a_silent_app() {
        let dir = std::env::temp_dir().join(format!("lb-silent-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("a.sock");
        let listener = UnixListener::bind(&path).unwrap();
        let server = thread::spawn(move || {
            let (stream, _) = listener.accept().unwrap();
            // Held open and silent until the test is done with it.
            thread::sleep(Duration::from_millis(600));
            drop(stream);
        });
        let started = std::time::Instant::now();
        let err = exchange(path.to_str().unwrap(), b"x\n", Duration::from_millis(150)).unwrap_err();
        assert!(started.elapsed() < Duration::from_millis(550));
        assert!(matches!(&err, RunError::Io(e) if e.kind() == io::ErrorKind::TimedOut), "{err:?}");
        server.join().unwrap();
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn a_reply_with_no_newline_before_the_close_is_the_line_and_an_empty_close_is_an_error() {
        assert_eq!(read_first_line(&mut io::Cursor::new(b"abc".to_vec())).unwrap(), b"abc");
        assert_eq!(read_first_line(&mut io::Cursor::new(b"abc\ndef".to_vec())).unwrap(), b"abc");
        assert_eq!(read_first_line(&mut io::Cursor::new(Vec::new())).unwrap_err().kind(), io::ErrorKind::UnexpectedEof);
    }

    #[test]
    fn a_line_split_across_reads_is_joined() {
        struct Chunks(Vec<&'static [u8]>);
        impl Read for Chunks {
            fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
                if self.0.is_empty() {
                    return Ok(0);
                }
                let chunk = self.0.remove(0);
                buf[..chunk.len()].copy_from_slice(chunk);
                Ok(chunk.len())
            }
        }
        assert_eq!(read_first_line(&mut Chunks(vec![b"ab", b"cd", b"e\nzz"])).unwrap(), b"abcde");
    }
}
