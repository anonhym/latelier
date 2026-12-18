//! A small scanner for one newline-delimited JSON-RPC message, and the line splitter that feeds it.
//!
//! The bridge needs four facts about a message and nothing else: whether it is a request, a
//! notification or a response, its top-level `id`, its `method`, and the `protocolVersion` an
//! `initialize` asks for. It reads them with a hand scanner so the signed binary keeps its empty
//! dependency list: one pass over the bytes, a depth counter and no recursion, so a hostile message
//! cannot overflow the stack. A line that is not a JSON object yields nothing and is relayed as it is.

use std::ops::Range;

/// A JSON-RPC id as the sender wrote it, plus a form in which two spellings of one id compare equal.
#[derive(Clone, Debug, Eq)]
pub struct Id {
    /// The id's bytes as written: a valid JSON number or string literal, safe to paste into a reply.
    pub raw: Vec<u8>,
    /// What two ids are compared by: a string's decoded text (the app may escape it differently), or a
    /// number's literal text. The prefix keeps the number 1 and the string "1" apart. Known limit: two
    /// spellings of one number (`1` and `1.0`, `1e0`) compare unequal, so such a reply would not clear
    /// its request from the in-flight list. JSON-RPC clients and servers echo an id as it was sent, so
    /// a different spelling is not seen in practice, and the cost of a miss is one extra UNREACHABLE.
    key: String,
}

/// Two ids are the same id when they decode to the same value, however each was spelled.
impl PartialEq for Id {
    fn eq(&self, other: &Id) -> bool {
        self.key == other.key
    }
}

impl Id {
    /// An id the bridge makes up itself, for the `initialize` it replays.
    pub fn bridge_owned(text: &str) -> Id {
        Id { raw: format!("\"{text}\"").into_bytes(), key: format!("s:{text}") }
    }
}

/// What a message is, going by the members the JSON-RPC envelope puts at its top level.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kind {
    /// A `method` and an `id`: it wants a reply.
    Request,
    /// A `method` and no `id`.
    Notification,
    /// A `result` or an `error` and no `method`: a reply to something that was asked.
    Response,
    /// Anything else that is a JSON object.
    Other,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Message {
    pub kind: Kind,
    pub id: Option<Id>,
    /// Where the `id` value sits in the line, so a replayed request can carry another one.
    pub id_span: Option<Range<usize>>,
    pub method: Option<String>,
    /// The `protocolVersion` a request's `params` carries, as the string literal it was written as.
    pub protocol_version: Option<Vec<u8>>,
    /// The `requestId` a `notifications/cancelled` carries: the request the client has given up on.
    pub cancelled_request: Option<Id>,
}

/// Reads the envelope of one message line. `None` when the line is not a JSON object.
pub fn classify(line: &[u8]) -> Option<Message> {
    let members = members(line)?;
    // A JSON parser keeps the last of a repeated key, so the app sees the last one: so does the bridge.
    let last = |name: &str| members.iter().rev().find(|m| m.key == name);
    let method = last("method").and_then(|m| string_value(line, &m.value)).map(|s| String::from_utf8_lossy(&s).into_owned());
    let id_member = last("id").and_then(|m| id_of(line, &m.value).map(|id| (id, m.value.clone())));
    let (id, id_span) = match id_member {
        Some((id, span)) => (Some(id), Some(span)),
        None => (None, None),
    };
    let kind = if method.is_some() {
        if id.is_some() {
            Kind::Request
        } else {
            Kind::Notification
        }
    } else if last("result").is_some() || last("error").is_some() {
        Kind::Response
    } else {
        Kind::Other
    };
    let protocol_version = if kind == Kind::Request {
        last("params").and_then(|p| members_of(line, &p.value)).and_then(|params| {
            params.iter().rev().find(|m| m.key == "protocolVersion").and_then(|m| string_literal(line, &m.value))
        })
    } else {
        None
    };
    let cancelled_request = if kind == Kind::Notification && method.as_deref() == Some("notifications/cancelled") {
        last("params").and_then(|p| members_of(line, &p.value)).and_then(|params| {
            params.iter().rev().find(|m| m.key == "requestId").and_then(|m| id_of(line, &m.value))
        })
    } else {
        None
    };
    Some(Message { kind, id, id_span, method, protocol_version, cancelled_request })
}

#[derive(Debug, PartialEq, Eq)]
pub struct Member {
    pub key: String,
    pub value: Range<usize>,
}

/// The members of the JSON object `bytes` holds, with the byte range of each value. `None` when
/// `bytes` is not one object (leading and trailing whitespace allowed) or is malformed on the way.
/// Nested values are skipped, not read: only the top level is looked at.
pub fn members(bytes: &[u8]) -> Option<Vec<Member>> {
    let mut cursor = Cursor { bytes, at: 0 };
    cursor.skip_whitespace();
    let found = cursor.object_members()?;
    cursor.skip_whitespace();
    if cursor.at == bytes.len() {
        Some(found)
    } else {
        None
    }
}

/// The members of the object a value range holds, when it is one.
fn members_of(line: &[u8], value: &Range<usize>) -> Option<Vec<Member>> {
    let inner = members(&line[value.clone()])?;
    Some(inner.into_iter().map(|m| Member { key: m.key, value: (m.value.start + value.start)..(m.value.end + value.start) }).collect())
}

fn string_literal(line: &[u8], value: &Range<usize>) -> Option<Vec<u8>> {
    let bytes = &line[value.clone()];
    if bytes.first() == Some(&b'"') {
        Some(bytes.to_vec())
    } else {
        None
    }
}

fn string_value(line: &[u8], value: &Range<usize>) -> Option<Vec<u8>> {
    let mut cursor = Cursor { bytes: &line[value.clone()], at: 0 };
    if cursor.peek() != Some(b'"') {
        return None;
    }
    cursor.string()
}

/// A number or a string is an id; `null`, and anything else, is not.
fn id_of(line: &[u8], value: &Range<usize>) -> Option<Id> {
    let raw = &line[value.clone()];
    match raw.first()? {
        b'"' => {
            let decoded = string_value(line, value)?;
            Some(Id { raw: raw.to_vec(), key: format!("s:{}", String::from_utf8_lossy(&decoded)) })
        }
        b'-' | b'0'..=b'9' if is_json_number(raw) => Some(Id { raw: raw.to_vec(), key: format!("n:{}", String::from_utf8_lossy(raw)) }),
        _ => None,
    }
}

/// `-? (0 | [1-9][0-9]*) (. [0-9]+)? ([eE] [+-]? [0-9]+)?`: what a reply may carry verbatim as an id.
fn is_json_number(raw: &[u8]) -> bool {
    let digits = |from: usize| raw[from..].iter().take_while(|b| b.is_ascii_digit()).count();
    let mut at = usize::from(raw.first() == Some(&b'-'));
    match raw.get(at) {
        Some(b'0') => at += 1,
        Some(b'1'..=b'9') => at += digits(at),
        _ => return false,
    }
    if raw.get(at) == Some(&b'.') {
        let fraction = digits(at + 1);
        if fraction == 0 {
            return false;
        }
        at += 1 + fraction;
    }
    if matches!(raw.get(at), Some(b'e' | b'E')) {
        at += 1;
        if matches!(raw.get(at), Some(b'+' | b'-')) {
            at += 1;
        }
        let exponent = digits(at);
        if exponent == 0 {
            return false;
        }
        at += exponent;
    }
    at == raw.len()
}

struct Cursor<'a> {
    bytes: &'a [u8],
    at: usize,
}

impl Cursor<'_> {
    fn peek(&self) -> Option<u8> {
        self.bytes.get(self.at).copied()
    }

    fn skip_whitespace(&mut self) {
        while matches!(self.peek(), Some(b' ' | b'\t' | b'\r' | b'\n')) {
            self.at += 1;
        }
    }

    /// At the opening brace: every member's key and value range, up to and including the closing brace.
    fn object_members(&mut self) -> Option<Vec<Member>> {
        if self.peek() != Some(b'{') {
            return None;
        }
        self.at += 1;
        let mut found = Vec::new();
        self.skip_whitespace();
        if self.peek() == Some(b'}') {
            self.at += 1;
            return Some(found);
        }
        loop {
            self.skip_whitespace();
            if self.peek() != Some(b'"') {
                return None;
            }
            let key = String::from_utf8_lossy(&self.string()?).into_owned();
            self.skip_whitespace();
            if self.peek() != Some(b':') {
                return None;
            }
            self.at += 1;
            self.skip_whitespace();
            let start = self.at;
            self.skip_value()?;
            found.push(Member { key, value: start..self.at });
            self.skip_whitespace();
            match self.peek()? {
                b',' => self.at += 1,
                b'}' => {
                    self.at += 1;
                    return Some(found);
                }
                _ => return None,
            }
        }
    }

    /// At an opening quote: the string's decoded bytes, with the cursor after the closing quote.
    fn string(&mut self) -> Option<Vec<u8>> {
        self.at += 1;
        let mut out = Vec::new();
        loop {
            let byte = self.peek()?;
            self.at += 1;
            match byte {
                b'"' => return Some(out),
                b'\\' => {
                    let escaped = self.peek()?;
                    self.at += 1;
                    match escaped {
                        b'"' | b'\\' | b'/' => out.push(escaped),
                        b'b' => out.push(0x08),
                        b'f' => out.push(0x0c),
                        b'n' => out.push(b'\n'),
                        b'r' => out.push(b'\r'),
                        b't' => out.push(b'\t'),
                        b'u' => {
                            let ch = self.unicode_escape()?;
                            let mut buf = [0u8; 4];
                            out.extend_from_slice(ch.encode_utf8(&mut buf).as_bytes());
                        }
                        _ => return None,
                    }
                }
                other => out.push(other),
            }
        }
    }

    /// After `\u`: the code point, joining a surrogate pair; a lone surrogate is U+FFFD.
    fn unicode_escape(&mut self) -> Option<char> {
        let unit = self.hex4()?;
        if !(0xD800..0xDC00).contains(&unit) {
            return Some(char::from_u32(unit).unwrap_or(char::REPLACEMENT_CHARACTER));
        }
        if self.bytes.get(self.at) == Some(&b'\\') && self.bytes.get(self.at + 1) == Some(&b'u') {
            let before = self.at;
            self.at += 2;
            let low = self.hex4()?;
            if (0xDC00..0xE000).contains(&low) {
                return char::from_u32(0x10000 + ((unit - 0xD800) << 10) + (low - 0xDC00));
            }
            // Not the other half: leave it to be read as its own escape.
            self.at = before;
        }
        Some(char::REPLACEMENT_CHARACTER)
    }

    fn hex4(&mut self) -> Option<u32> {
        let digits = self.bytes.get(self.at..self.at + 4)?;
        let text = std::str::from_utf8(digits).ok()?;
        let value = u32::from_str_radix(text, 16).ok()?;
        self.at += 4;
        Some(value)
    }

    /// Past one value of any kind. Brackets are counted, not matched: this is a scanner, not a validator.
    fn skip_value(&mut self) -> Option<()> {
        match self.peek()? {
            b'"' => self.string().map(drop),
            b'{' | b'[' => {
                let mut depth = 0usize;
                loop {
                    match self.peek()? {
                        b'"' => {
                            self.string()?;
                        }
                        b'{' | b'[' => {
                            depth += 1;
                            self.at += 1;
                        }
                        b'}' | b']' => {
                            depth -= 1;
                            self.at += 1;
                            if depth == 0 {
                                return Some(());
                            }
                        }
                        _ => self.at += 1,
                    }
                }
            }
            _ => {
                let start = self.at;
                while matches!(self.peek(), Some(b'-' | b'+' | b'.' | b'0'..=b'9' | b'a'..=b'z' | b'A'..=b'Z')) {
                    self.at += 1;
                }
                if self.at == start {
                    None
                } else {
                    Some(())
                }
            }
        }
    }
}

/// Splits a byte stream into lines, keeping each line's own newline so a relayed line is exactly what
/// was read. The rest, a line still waiting for its newline, is held until more arrives or the stream ends.
#[derive(Default)]
pub struct LineBuffer {
    held: Vec<u8>,
}

impl LineBuffer {
    pub fn push(&mut self, data: &[u8]) -> Vec<Vec<u8>> {
        let mut lines = Vec::new();
        let mut start = 0;
        while let Some(offset) = data[start..].iter().position(|&b| b == b'\n') {
            let end = start + offset + 1;
            self.held.extend_from_slice(&data[start..end]);
            lines.push(std::mem::take(&mut self.held));
            start = end;
        }
        self.held.extend_from_slice(&data[start..]);
        lines
    }

    /// What is left when the stream ends: a last line that never got its newline.
    pub fn finish(&mut self) -> Option<Vec<u8>> {
        if self.held.is_empty() {
            None
        } else {
            Some(std::mem::take(&mut self.held))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn msg(text: &str) -> Message {
        classify(text.as_bytes()).unwrap_or_else(|| panic!("not an object: {text}"))
    }

    #[test]
    fn a_request_has_a_method_and_an_id() {
        let m = msg(r#"{"jsonrpc":"2.0","id":7,"method":"tools/list"}"#);
        assert_eq!(m.kind, Kind::Request);
        assert_eq!(m.method.as_deref(), Some("tools/list"));
        assert_eq!(m.id.unwrap().raw, b"7");
    }

    #[test]
    fn a_notification_has_a_method_and_no_id() {
        let m = msg(r#"{"jsonrpc":"2.0","method":"notifications/initialized"}"#);
        assert_eq!(m.kind, Kind::Notification);
        assert_eq!(m.id, None);
    }

    #[test]
    fn a_result_or_an_error_with_no_method_is_a_response() {
        assert_eq!(msg(r#"{"result":{},"jsonrpc":"2.0","id":3}"#).kind, Kind::Response);
        assert_eq!(msg(r#"{"jsonrpc":"2.0","id":3,"error":{"code":-1,"message":"x"}}"#).kind, Kind::Response);
        let refusal = msg(r#"{"jsonrpc":"2.0","id":null,"error":{"code":-32001,"message":"x"}}"#);
        assert_eq!((refusal.kind, refusal.id), (Kind::Response, None));
    }

    #[test]
    fn an_object_with_none_of_those_is_other() {
        assert_eq!(msg(r#"{"jsonrpc":"2.0"}"#).kind, Kind::Other);
        assert_eq!(msg("{}").kind, Kind::Other);
    }

    #[test]
    fn a_line_that_is_not_one_json_object_yields_nothing() {
        for bad in ["", "[]", "[{\"id\":1}]", "hello", "{", "{\"id\"", "{\"id\":}", "{\"id\":1,}", "{\"a\":1} {\"b\":2}", "{\"a\" 1}", "{1:2}", "{\"a\":\"\\x\"}"] {
            assert_eq!(classify(bad.as_bytes()), None, "{bad:?}");
        }
    }

    #[test]
    fn only_the_top_level_counts_an_id_inside_params_is_not_the_requests() {
        let m = msg(r#"{"jsonrpc":"2.0","method":"tools/call","params":{"id":99,"method":"x","arguments":{"id":98}},"id":5}"#);
        assert_eq!(m.id.unwrap().raw, b"5");
        assert_eq!(m.method.as_deref(), Some("tools/call"));
        let nested_only = msg(r#"{"jsonrpc":"2.0","params":{"id":1,"method":"initialize"}}"#);
        assert_eq!((nested_only.kind, nested_only.id, nested_only.method), (Kind::Other, None, None));
    }

    #[test]
    fn braces_and_quotes_inside_strings_do_not_confuse_the_depth() {
        let m = msg(r#"{"params":{"q":"}\"}{","r":["]","\\"]},"id":"a\"b","method":"m"}"#);
        assert_eq!((m.kind, m.method.as_deref()), (Kind::Request, Some("m")));
        assert_eq!(m.id.unwrap().raw, br#""a\"b""#);
    }

    #[test]
    fn a_key_spelled_with_escapes_is_the_key_it_decodes_to() {
        let m = msg(r#"{"\u0069d":4,"meth\u006fd":"ping"}"#);
        assert_eq!((m.kind, m.method.as_deref()), (Kind::Request, Some("ping")));
        assert_eq!(m.id.unwrap().raw, b"4");
    }

    #[test]
    fn the_last_of_a_repeated_key_wins_as_it_does_in_a_json_parser() {
        let m = msg(r#"{"id":1,"id":2,"method":"a","method":"b"}"#);
        assert_eq!(m.id.unwrap().raw, b"2");
        assert_eq!(m.method.as_deref(), Some("b"));
    }

    #[test]
    fn ids_that_are_not_numbers_or_strings_are_not_ids() {
        for text in [r#"{"id":null,"method":"m"}"#, r#"{"id":true,"method":"m"}"#, r#"{"id":{"a":1},"method":"m"}"#, r#"{"id":[1],"method":"m"}"#, r#"{"id":1.,"method":"m"}"#, r#"{"id":01,"method":"m"}"#, r#"{"id":-,"method":"m"}"#, r#"{"id":1e,"method":"m"}"#, r#"{"id":abc,"method":"m"}"#] {
            let m = msg(text);
            assert_eq!((m.kind, m.id), (Kind::Notification, None), "{text}");
        }
    }

    #[test]
    fn numbers_in_every_json_form_are_ids() {
        for text in ["0", "-0", "12", "-12", "1.5", "-1.5e3", "2E+10", "7e-2", "0.0"] {
            let m = msg(&format!(r#"{{"id":{text},"method":"m"}}"#));
            assert_eq!(m.id.unwrap().raw, text.as_bytes(), "{text}");
        }
    }

    #[test]
    fn the_same_id_spelled_two_ways_compares_equal_and_a_number_is_not_its_string() {
        let a = msg(r#"{"id":"A\u0042","method":"m"}"#).id.unwrap();
        let b = msg(r#"{"id":"AB","method":"m"}"#).id.unwrap();
        assert_eq!(a, b);
        assert_ne!(a.raw, b.raw);
        let number = msg(r#"{"id":1,"method":"m"}"#).id.unwrap();
        let text = msg(r#"{"id":"1","method":"m"}"#).id.unwrap();
        assert_ne!(number, text);
    }

    #[test]
    fn a_surrogate_pair_decodes_and_a_lone_surrogate_does_not_break_the_scan() {
        let pair = msg(r#"{"id":"\ud83d\ude00","method":"m"}"#).id.unwrap();
        assert_eq!(pair.key, "s:\u{1F600}");
        let lone = msg(r#"{"id":"\ud83dx","method":"m"}"#).id.unwrap();
        assert_eq!(lone.key, "s:\u{FFFD}x");
        let split = msg(r#"{"id":"\ud83d\u0041","method":"m"}"#).id.unwrap();
        assert_eq!(split.key, "s:\u{FFFD}A");
    }

    #[test]
    fn the_id_span_points_at_the_value_so_a_replay_can_swap_it() {
        let line = br#"{"jsonrpc":"2.0", "id" : 12 ,"method":"initialize"}"#;
        let span = classify(line).unwrap().id_span.unwrap();
        assert_eq!(&line[span], b"12");
    }

    #[test]
    fn a_cancellation_names_the_request_it_gives_up_on() {
        let m = msg(r#"{"jsonrpc":"2.0","method":"notifications/cancelled","params":{"reason":"x","requestId":"a\u0062"}}"#);
        assert_eq!(m.cancelled_request, Some(Id::bridge_owned("ab")));
        let number = msg(r#"{"jsonrpc":"2.0","method":"notifications/cancelled","params":{"requestId":7}}"#);
        assert_eq!(number.cancelled_request.unwrap().raw, b"7");
        let none = msg(r#"{"jsonrpc":"2.0","method":"notifications/cancelled","params":{}}"#);
        assert_eq!(none.cancelled_request, None);
        // Another notification, or a request, that happens to carry a requestId is not a cancellation.
        let other = msg(r#"{"jsonrpc":"2.0","method":"notifications/progress","params":{"requestId":7}}"#);
        assert_eq!(other.cancelled_request, None);
        let request = msg(r#"{"jsonrpc":"2.0","id":1,"method":"notifications/cancelled","params":{"requestId":7}}"#);
        assert_eq!(request.cancelled_request, None);
    }

    #[test]
    fn the_protocol_version_of_a_request_is_read_from_its_params() {
        let m = msg(r#"{"jsonrpc":"2.0","id":0,"method":"initialize","params":{"capabilities":{"protocolVersion":"no"},"protocolVersion":"2025-06-18","clientInfo":{}}}"#);
        assert_eq!(m.protocol_version.as_deref(), Some(&br#""2025-06-18""#[..]));
        let none = msg(r#"{"jsonrpc":"2.0","id":0,"method":"initialize","params":{}}"#);
        assert_eq!(none.protocol_version, None);
        let not_text = msg(r#"{"jsonrpc":"2.0","id":0,"method":"initialize","params":{"protocolVersion":5}}"#);
        assert_eq!(not_text.protocol_version, None);
    }

    #[test]
    fn a_method_that_is_not_a_string_is_no_method() {
        let m = msg(r#"{"id":1,"method":5}"#);
        assert_eq!((m.kind, m.method), (Kind::Other, None));
    }

    #[test]
    fn deep_nesting_is_scanned_without_recursion() {
        let depth = 200_000;
        let line = format!(r#"{{"id":1,"method":"m","params":{}{}}}"#, "[".repeat(depth), "]".repeat(depth));
        let m = msg(&line);
        assert_eq!(m.kind, Kind::Request);
    }

    #[test]
    fn a_nested_unterminated_value_is_not_a_message() {
        assert_eq!(classify(br#"{"id":1,"params":{"a":[1,2}"#), None);
    }

    #[test]
    fn whitespace_around_the_object_is_fine_and_text_after_it_is_not() {
        assert!(classify(b"  {\"id\":1,\"method\":\"m\"}\r\n").is_some());
        assert_eq!(classify(b"{\"id\":1,\"method\":\"m\"} x"), None);
    }

    fn pushed(buffer: &mut LineBuffer, data: &[u8]) -> Vec<String> {
        buffer.push(data).into_iter().map(|l| String::from_utf8(l).unwrap()).collect()
    }

    #[test]
    fn lines_keep_their_newline_and_a_split_line_is_joined() {
        let mut buffer = LineBuffer::default();
        assert_eq!(pushed(&mut buffer, b"ab"), Vec::<String>::new());
        assert_eq!(pushed(&mut buffer, b"c\nde\nf"), ["abc\n", "de\n"]);
        assert_eq!(pushed(&mut buffer, b"\n"), ["f\n"]);
        assert_eq!(buffer.finish(), None);
    }

    #[test]
    fn a_line_without_a_newline_comes_out_at_the_end_exactly_as_it_was() {
        let mut buffer = LineBuffer::default();
        assert_eq!(pushed(&mut buffer, b"{\"a\":1}"), Vec::<String>::new());
        assert_eq!(buffer.finish().as_deref(), Some(&b"{\"a\":1}"[..]));
        assert_eq!(buffer.finish(), None);
    }

    #[test]
    fn empty_lines_and_a_lone_newline_are_lines() {
        let mut buffer = LineBuffer::default();
        assert_eq!(pushed(&mut buffer, b"\n\n"), ["\n", "\n"]);
    }

    #[test]
    fn a_newline_inside_a_chunk_boundary_is_not_missed() {
        let mut buffer = LineBuffer::default();
        let mut all = Vec::new();
        for byte in b"one\ntwo\n" {
            all.extend(buffer.push(&[*byte]));
        }
        assert_eq!(all, [b"one\n".to_vec(), b"two\n".to_vec()]);
    }
}
