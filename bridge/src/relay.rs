use std::io::{self, ErrorKind};

/// Why reaching the app, or talking to it, failed.
#[derive(Debug)]
pub enum RunError {
    /// The endpoint could not be reached: the app is not running, or Agent Access is off.
    Unreachable,
    /// The stream broke after it was connected.
    Io(io::Error),
    /// The pipe is not served by this user's process (or that could not be established), so the
    /// token was never sent. The text is the one line to print. Windows only.
    #[cfg_attr(not(windows), allow(dead_code))]
    PeerRejected(String),
}

/// How a poll loop ended: which side closed first.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SessionEnd {
    /// The Agent client closed its input (or its output went away), and the app was given a moment to finish.
    ClientClosed,
    /// The app closed the socket while the client's input was still open: it quit, Agent Access was
    /// turned off, the token was revoked, or the user ended the session.
    AppClosed,
}

/// What the app's refusal line said (`REFUSED_CODE`, `UNSUPPORTED_PROTOCOL_CODE` and
/// `SESSION_RECORD_FAILED_CODE` in `electron/agent/handshake.ts`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Refusal {
    /// -32001: the token is unknown, revoked, regenerated, or the handshake was malformed.
    Token,
    /// -32002: the app does not speak the protocol version this bridge sent.
    Protocol,
    /// -32003: the app could not record the session, so it would not start it (X27 section 16.2).
    SessionRecord,
}

/// The exact start of the app's session-record failure line (`SESSION_RECORD_FAILED_PREFIX` in
/// `electron/agent/handshake.ts`). The app writes that line by hand, `error` first, so it starts with
/// these 24 bytes; it may come after other replies, so it is looked for at the start of every line.
pub const RECORD_FAILED_PREFIX: &[u8] = b"{\"error\":{\"code\":-32003,";

/// Reads the app's first line for a handshake refusal (-32001 or -32002). The app writes it with
/// `JSON.stringify`, so the form is fixed (`"error"` and `"code":-32001`, no whitespace). The reply to
/// the client's first request (`initialize` in the 2025 era, usually `server/discover` in 2026-07-28) is
/// a `result` and carries neither, and a database value inside one is JSON-escaped (`\"code\":-32001`),
/// so a legitimate first message is never mistaken for a refusal. The -32003 line is not looked for
/// here: it can come after a discovery reply, so `Session::app_line` checks the start of every line for it.
pub fn classify_first_line(line: &[u8]) -> Option<Refusal> {
    let text = std::str::from_utf8(line).ok()?;
    if !text.contains("\"error\"") {
        return None;
    }
    if text.contains("\"code\":-32001") {
        Some(Refusal::Token)
    } else if text.contains("\"code\":-32002") {
        Some(Refusal::Protocol)
    } else {
        None
    }
}

/// A peer that went away. A client or an app closing is the normal way a
/// session ends, so none of these is an error.
pub fn is_closed(err: &io::Error) -> bool {
    matches!(
        err.kind(),
        ErrorKind::BrokenPipe | ErrorKind::ConnectionReset | ErrorKind::ConnectionAborted | ErrorKind::UnexpectedEof
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    const REFUSAL: &[u8] = b"{\"jsonrpc\":\"2.0\",\"id\":null,\"error\":{\"code\":-32001,\"message\":\"Agent token refused\"}}\n";
    const UNSUPPORTED: &[u8] = b"{\"jsonrpc\":\"2.0\",\"id\":null,\"error\":{\"code\":-32002,\"message\":\"Agent protocol not supported\"}}\n";

    #[test]
    fn the_refusal_lines_are_recognised() {
        assert_eq!(classify_first_line(REFUSAL), Some(Refusal::Token));
        assert_eq!(classify_first_line(UNSUPPORTED), Some(Refusal::Protocol));
    }

    #[test]
    fn a_reply_to_initialize_is_not_a_refusal() {
        let reply: &[u8] = b"{\"result\":{\"protocolVersion\":\"2025-06-18\",\"instructions\":\"-32001 \\\"code\\\":-32001\"},\"jsonrpc\":\"2.0\",\"id\":0}\n";
        assert_eq!(classify_first_line(reply), None);
    }

    #[test]
    fn a_reply_to_server_discover_is_not_a_refusal() {
        let reply: &[u8] = b"{\"result\":{\"resultType\":\"complete\",\"supportedVersions\":[\"2026-07-28\"],\"capabilities\":{\"tools\":{}},\"serverInfo\":{\"name\":\"latelier\",\"version\":\"1\"},\"instructions\":\"\\\"error\\\" \\\"code\\\":-32001\"},\"jsonrpc\":\"2.0\",\"id\":0}\n";
        assert_eq!(classify_first_line(reply), None);
    }

    #[test]
    fn an_error_that_is_not_a_refusal_is_not_one() {
        let other: &[u8] = b"{\"jsonrpc\":\"2.0\",\"id\":3,\"error\":{\"code\":-32602,\"message\":\"x\"}}\n";
        assert_eq!(classify_first_line(other), None);
    }

    #[test]
    fn a_line_that_is_not_text_is_not_a_refusal() {
        assert_eq!(classify_first_line(&[0xff, 0xfe, b'\n']), None);
    }

    #[test]
    fn the_prefix_is_the_24_bytes_the_app_writes() {
        let line: &[u8] = b"{\"error\":{\"code\":-32003,\"message\":\"L'Atelier could not record this session\"},\"jsonrpc\":\"2.0\",\"id\":2}\n";
        assert_eq!(RECORD_FAILED_PREFIX.len(), 24);
        assert!(line.starts_with(RECORD_FAILED_PREFIX));
    }

    #[test]
    fn a_vanished_peer_is_closed_and_other_errors_are_not() {
        for kind in [ErrorKind::BrokenPipe, ErrorKind::ConnectionReset, ErrorKind::ConnectionAborted, ErrorKind::UnexpectedEof] {
            assert!(is_closed(&io::Error::from(kind)), "{kind:?}");
        }
        for kind in [ErrorKind::PermissionDenied, ErrorKind::TimedOut, ErrorKind::NotFound, ErrorKind::Other] {
            assert!(!is_closed(&io::Error::from(kind)), "{kind:?}");
        }
    }
}
