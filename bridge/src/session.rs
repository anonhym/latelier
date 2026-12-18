//! What the bridge says and does for the Agent client, as a state machine with no I/O (X27 section 4.2
//! and 17.8).
//!
//! The bridge keeps the client's MCP session alive across the app's absence. While the app is away it
//! answers the client's requests itself, so the client sees a working server whose tools say the app
//! is not running. When the app is there it relays every line, remembers the client's `initialize`,
//! and tracks which requests have no reply yet. When the app comes back it replays that `initialize`
//! on the new socket, so the session in the app is a fresh one but the client's is unbroken, and it
//! tells the client to list the tools again. When the app drops while requests are in flight, each of
//! them gets one `UNREACHABLE` answer instead of silence.
//!
//! `Session` takes one line at a time and returns what to write where; the I/O loop (`driver.rs`)
//! does the writing. Nothing here touches the token: the handshake line is the driver's.

use crate::relay::{classify_first_line, Refusal, RECORD_FAILED_PREFIX};
use crate::scan::{classify, Id, Kind};

/// The text of the one error the bridge gives for itself, in the form every error result takes
/// (`<CODE>: <message>`, X27 section 9.4).
pub const UNREACHABLE_TEXT: &str = "UNREACHABLE: L'Atelier is not running. Ask the user to open it.";

/// What a client that starts while the app is away reads in `initialize`, where it shows its servers' instructions.
const AWAY_INSTRUCTIONS: &str = "L'Atelier is not running. Ask the user to open it; the tools appear when it is.";

/// Answered when the client's `initialize` names no protocol version of its own.
const DEFAULT_PROTOCOL_VERSION: &str = "2025-06-18";

const METHOD_NOT_FOUND: i32 = -32601;
const UNREACHABLE_CODE: i32 = -32000;

/// The longest first line looked at for a refusal. A refusal line is under 100 bytes; an MCP reply is not examined.
const MAX_FIRST_LINE: usize = 1024;

/// What the I/O loop does next, in order.
#[derive(Debug, PartialEq, Eq)]
pub enum Action {
    /// Write to the app's socket. The bytes are one whole line, as the client wrote it or as the bridge made it.
    ToApp(Vec<u8>),
    /// Write to the client's stdout.
    ToClient(Vec<u8>),
    /// The app refused the session: print the refusal's line, exit 4. Whatever came before it in the
    /// list, the refusal line itself included, has been written to the client by then.
    Refused(Refusal),
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Link {
    /// No app socket: the bridge answers.
    Away,
    /// A new socket, and the replayed `initialize` has not been answered yet. The client's lines wait.
    Replaying,
    /// A socket the client's lines go straight to.
    Live,
}

/// The client's `initialize`, kept so a new socket can be brought to the state the client is in.
struct Initialize {
    line: Vec<u8>,
    id_span: std::ops::Range<usize>,
}

/// A request the app has not answered. Enough to answer it for the app if the socket drops first.
struct InFlight {
    id: Id,
    method: String,
    protocol_version: Option<Vec<u8>>,
}

pub struct Session {
    link: Link,
    /// Whether the next line from the app is the first of its socket: a refusal is only looked for there.
    first_app_line: bool,
    initialize: Option<Initialize>,
    /// The client's `notifications/initialized`, as it wrote it.
    initialized: Option<Vec<u8>>,
    in_flight: Vec<InFlight>,
    /// The id of the `initialize` the bridge replayed, whose answer is for the bridge and not the client.
    replay_id: Option<Id>,
    replays: u64,
    /// The client's lines held back while the replay is answered; each is already in `in_flight` if it asks for a reply.
    held: Vec<Vec<u8>>,
}

impl Default for Session {
    fn default() -> Self {
        Session::new()
    }
}

impl Session {
    pub fn new() -> Session {
        Session {
            link: Link::Away,
            first_app_line: true,
            initialize: None,
            initialized: None,
            in_flight: Vec::new(),
            replay_id: None,
            replays: 0,
            held: Vec::new(),
        }
    }

    /// Whether there is no socket to the app, so the bridge is answering.
    #[cfg(test)]
    fn is_away(&self) -> bool {
        self.link == Link::Away
    }

    /// A socket to the app is open, and its handshake has been sent. If the client has already
    /// initialized, the new socket is brought to the same state before the client's lines reach it.
    pub fn connected(&mut self) -> Vec<Action> {
        self.first_app_line = true;
        let Some(initialize) = &self.initialize else {
            self.link = Link::Live;
            return Vec::new();
        };
        self.replays += 1;
        let id = Id::bridge_owned(&format!("latelier-bridge-replay-{}", self.replays));
        let mut line = Vec::with_capacity(initialize.line.len() + id.raw.len());
        line.extend_from_slice(&initialize.line[..initialize.id_span.start]);
        line.extend_from_slice(&id.raw);
        line.extend_from_slice(&initialize.line[initialize.id_span.end..]);
        ensure_newline(&mut line);
        self.replay_id = Some(id);
        self.link = Link::Replaying;
        vec![Action::ToApp(line)]
    }

    /// One line from the client, with its newline if it had one.
    pub fn client_line(&mut self, line: &[u8]) -> Vec<Action> {
        let message = classify(line);
        let method = message.as_ref().and_then(|m| m.method.as_deref());
        let kind = message.as_ref().map(|m| m.kind);

        // What the new socket will need if the app goes away and comes back.
        if let (Some(message), Some("initialize"), Some(Kind::Request)) = (&message, method, kind) {
            if let Some(span) = &message.id_span {
                let mut kept = line.to_vec();
                ensure_newline(&mut kept);
                self.initialize = Some(Initialize { line: kept, id_span: span.clone() });
            }
        }
        let is_initialized = method == Some("notifications/initialized") && kind == Some(Kind::Notification);
        if is_initialized {
            let mut kept = line.to_vec();
            ensure_newline(&mut kept);
            self.initialized = Some(kept);
        }

        let request = match (&message, kind) {
            (Some(m), Some(Kind::Request)) => m.id.clone().zip(m.method.clone()).map(|(id, method)| InFlight {
                id,
                method,
                protocol_version: m.protocol_version.clone(),
            }),
            _ => None,
        };

        match self.link {
            Link::Away => match request {
                Some(request) => vec![Action::ToClient(away_reply(&request))],
                // A notification or a reply to nothing: there is nobody to tell.
                None => Vec::new(),
            },
            Link::Replaying => {
                // The replay sends the remembered one, which this line has just refreshed.
                if is_initialized {
                    return Vec::new();
                }
                self.in_flight.extend(request);
                self.held.push(line.to_vec());
                Vec::new()
            }
            Link::Live => {
                self.in_flight.extend(request);
                vec![Action::ToApp(line.to_vec())]
            }
        }
    }

    /// One line from the app, with its newline if it had one.
    pub fn app_line(&mut self, line: &[u8]) -> Vec<Action> {
        let first = std::mem::replace(&mut self.first_app_line, false);
        let refusal = if line.starts_with(RECORD_FAILED_PREFIX) {
            Some(Refusal::SessionRecord)
        } else if first && line.len() <= MAX_FIRST_LINE {
            classify_first_line(line)
        } else {
            None
        };
        if let Some(refusal) = refusal {
            // The client sees the app's line as it always did; the exit says what it means.
            return vec![Action::ToClient(line.to_vec()), Action::Refused(refusal)];
        }

        if let Some(message) = classify(line) {
            if message.kind == Kind::Response {
                if let Some(id) = message.id {
                    if self.replay_id.as_ref() == Some(&id) {
                        self.replay_id = None;
                        return self.replay_answered();
                    }
                    self.in_flight.retain(|pending| pending.id != id);
                }
            }
        }
        vec![Action::ToClient(line.to_vec())]
    }

    /// The new socket is in the state the client is in: finish what the client expects, then let its held lines through.
    fn replay_answered(&mut self) -> Vec<Action> {
        self.link = Link::Live;
        let mut actions = Vec::new();
        if let Some(initialized) = &self.initialized {
            actions.push(Action::ToApp(initialized.clone()));
        }
        // The tools the client listed before may not be the ones this app has, so it is asked to list them again.
        actions.push(Action::ToClient(b"{\"jsonrpc\":\"2.0\",\"method\":\"notifications/tools/list_changed\"}\n".to_vec()));
        actions.extend(self.held.drain(..).map(Action::ToApp));
        actions
    }

    /// The app's socket is gone. Each request it had not answered gets its one answer here, and the
    /// bridge is the client's server until the app is back.
    pub fn app_closed(&mut self) -> Vec<Action> {
        self.link = Link::Away;
        self.replay_id = None;
        self.held.clear();
        self.in_flight.drain(..).map(|request| Action::ToClient(away_reply(&request))).collect()
    }
}

fn ensure_newline(line: &mut Vec<u8>) {
    if line.last() != Some(&b'\n') {
        line.push(b'\n');
    }
}

/// What the bridge answers for the app. Results carry the 2026-07-28 era's `resultType` and cache
/// fields: the 2025 era ignores them, and a client of the newer one requires them.
fn away_reply(request: &InFlight) -> Vec<u8> {
    let id = String::from_utf8_lossy(&request.id.raw);
    let line = match request.method.as_str() {
        "initialize" => {
            let version = request
                .protocol_version
                .as_deref()
                .map_or_else(|| format!("\"{DEFAULT_PROTOCOL_VERSION}\""), |raw| String::from_utf8_lossy(raw).into_owned());
            format!(
                "{{\"jsonrpc\":\"2.0\",\"id\":{id},\"result\":{{\"protocolVersion\":{version},\"capabilities\":{{\"tools\":{{\"listChanged\":true}}}},\"serverInfo\":{{\"name\":\"latelier\",\"version\":\"{}\"}},\"instructions\":\"{AWAY_INSTRUCTIONS}\"}}}}",
                env!("CARGO_PKG_VERSION")
            )
        }
        "tools/list" => result(&id, "\"tools\":[],\"resultType\":\"complete\",\"ttlMs\":0,\"cacheScope\":\"private\""),
        "tools/call" => result(
            &id,
            &format!("\"content\":[{{\"type\":\"text\",\"text\":\"{UNREACHABLE_TEXT}\"}}],\"isError\":true,\"resultType\":\"complete\""),
        ),
        "ping" => result(&id, "\"resultType\":\"complete\""),
        // A client that probes for the newer era falls back to `initialize` on this error.
        "server/discover" => error(&id, METHOD_NOT_FOUND, "Method not found"),
        _ => error(&id, UNREACHABLE_CODE, UNREACHABLE_TEXT),
    };
    let mut bytes = line.into_bytes();
    bytes.push(b'\n');
    bytes
}

fn result(id: &str, body: &str) -> String {
    format!("{{\"jsonrpc\":\"2.0\",\"id\":{id},\"result\":{{{body}}}}}")
}

fn error(id: &str, code: i32, message: &str) -> String {
    format!("{{\"jsonrpc\":\"2.0\",\"id\":{id},\"error\":{{\"code\":{code},\"message\":\"{message}\"}}}}")
}

#[cfg(test)]
mod tests {
    use super::*;

    const INIT: &str = "{\"jsonrpc\":\"2.0\",\"id\":0,\"method\":\"initialize\",\"params\":{\"protocolVersion\":\"2025-06-18\",\"capabilities\":{},\"clientInfo\":{\"name\":\"host\",\"version\":\"1\"}}}\n";
    const INITIALIZED: &str = "{\"jsonrpc\":\"2.0\",\"method\":\"notifications/initialized\"}\n";
    const LIST: &str = "{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"tools/list\"}\n";
    const CALL_2: &str = "{\"jsonrpc\":\"2.0\",\"id\":2,\"method\":\"tools/call\",\"params\":{\"name\":\"find\"}}\n";
    const CALL_3: &str = "{\"jsonrpc\":\"2.0\",\"id\":\"c3\",\"method\":\"tools/call\",\"params\":{\"name\":\"count\"}}\n";
    const LIST_CHANGED: &str = "{\"jsonrpc\":\"2.0\",\"method\":\"notifications/tools/list_changed\"}\n";

    fn text(actions: &[Action]) -> Vec<String> {
        actions
            .iter()
            .map(|a| match a {
                Action::ToApp(b) => format!("app> {}", String::from_utf8_lossy(b)),
                Action::ToClient(b) => format!("client> {}", String::from_utf8_lossy(b)),
                Action::Refused(r) => format!("refused {r:?}"),
            })
            .collect()
    }

    fn client(session: &mut Session, line: &str) -> Vec<String> {
        text(&session.client_line(line.as_bytes()))
    }

    fn app(session: &mut Session, line: &str) -> Vec<String> {
        text(&session.app_line(line.as_bytes()))
    }

    /// A session that is connected and has served the client's handshake.
    fn live() -> Session {
        let mut s = Session::new();
        assert!(s.connected().is_empty());
        client(&mut s, INIT);
        app(&mut s, "{\"result\":{},\"jsonrpc\":\"2.0\",\"id\":0}\n");
        client(&mut s, INITIALIZED);
        s
    }

    // ---- while the app is away

    #[test]
    fn a_new_session_is_away() {
        assert!(Session::new().is_away());
    }

    #[test]
    fn initialize_is_answered_with_the_clients_version_and_says_the_app_is_not_running() {
        let mut s = Session::new();
        let out = client(&mut s, INIT);
        assert_eq!(out.len(), 1);
        let reply = out[0].strip_prefix("client> ").unwrap();
        assert!(reply.ends_with('\n'));
        assert!(reply.contains("\"id\":0,"));
        assert!(reply.contains("\"protocolVersion\":\"2025-06-18\""));
        assert!(reply.contains("\"capabilities\":{\"tools\":{\"listChanged\":true}}"));
        assert!(reply.contains(&format!("\"serverInfo\":{{\"name\":\"latelier\",\"version\":\"{}\"}}", env!("CARGO_PKG_VERSION"))));
        assert!(reply.contains("L'Atelier is not running. Ask the user to open it"));
    }

    #[test]
    fn an_initialize_without_a_version_gets_the_default_one() {
        let mut s = Session::new();
        let out = client(&mut s, "{\"jsonrpc\":\"2.0\",\"id\":\"i\",\"method\":\"initialize\"}\n");
        assert!(out[0].contains("\"id\":\"i\","));
        assert!(out[0].contains("\"protocolVersion\":\"2025-06-18\""));
    }

    #[test]
    fn tools_list_is_empty_and_a_call_says_unreachable_as_an_error_result() {
        let mut s = Session::new();
        let list = client(&mut s, LIST);
        assert!(list[0].contains("\"id\":1,\"result\":{\"tools\":[]"));
        let call = client(&mut s, CALL_3);
        assert!(call[0].contains("\"id\":\"c3\","));
        assert!(call[0].contains("\"isError\":true"));
        assert!(call[0].contains("\"text\":\"UNREACHABLE: L'Atelier is not running. Ask the user to open it.\""));
    }

    #[test]
    fn ping_is_answered_and_any_other_request_is_a_json_rpc_error() {
        let mut s = Session::new();
        assert!(client(&mut s, "{\"jsonrpc\":\"2.0\",\"id\":9,\"method\":\"ping\"}\n")[0].contains("\"id\":9,\"result\":{"));
        let other = client(&mut s, "{\"jsonrpc\":\"2.0\",\"id\":10,\"method\":\"resources/list\"}\n");
        assert!(other[0].contains("\"id\":10,\"error\":{\"code\":-32000,\"message\":\"UNREACHABLE: L'Atelier is not running."));
    }

    #[test]
    fn a_discovery_probe_gets_method_not_found_so_the_client_falls_back_to_initialize() {
        let mut s = Session::new();
        let out = client(&mut s, "{\"jsonrpc\":\"2.0\",\"id\":0,\"method\":\"server/discover\"}\n");
        assert!(out[0].contains("\"error\":{\"code\":-32601,"));
    }

    #[test]
    fn notifications_and_replies_to_nothing_are_dropped_while_away() {
        let mut s = Session::new();
        assert!(client(&mut s, "{\"jsonrpc\":\"2.0\",\"method\":\"notifications/cancelled\",\"params\":{}}\n").is_empty());
        assert!(client(&mut s, "{\"jsonrpc\":\"2.0\",\"id\":1,\"result\":{}}\n").is_empty());
        assert!(client(&mut s, "not json\n").is_empty());
    }

    #[test]
    fn every_synthesized_reply_is_one_line_of_valid_looking_json_with_the_requests_own_id() {
        let mut s = Session::new();
        for (id, method) in [("7", "tools/list"), ("\"a\\\"b\"", "tools/call"), ("1.5", "ping"), ("-3", "x/y")] {
            let out = client(&mut s, &format!("{{\"jsonrpc\":\"2.0\",\"id\":{id},\"method\":\"{method}\"}}\n"));
            let reply = out[0].strip_prefix("client> ").unwrap();
            assert_eq!(reply.matches('\n').count(), 1, "{reply}");
            assert!(reply.contains(&format!("\"id\":{id},")), "{reply}");
            assert!(crate::scan::classify(reply.as_bytes()).is_some(), "{reply}");
        }
    }

    // ---- connecting

    #[test]
    fn a_session_with_nothing_to_replay_goes_straight_to_relaying() {
        let mut s = Session::new();
        assert!(s.connected().is_empty());
        assert!(!s.is_away());
        assert_eq!(client(&mut s, INIT), [format!("app> {INIT}")]);
    }

    #[test]
    fn a_new_socket_gets_the_clients_initialize_with_an_id_of_the_bridges_own() {
        let mut s = Session::new();
        client(&mut s, INIT);
        client(&mut s, INITIALIZED);
        let out = text(&s.connected());
        assert_eq!(out.len(), 1);
        assert!(out[0].starts_with("app> {\"jsonrpc\":\"2.0\",\"id\":\"latelier-bridge-replay-1\",\"method\":\"initialize\""));
        assert!(out[0].contains("\"clientInfo\":{\"name\":\"host\",\"version\":\"1\"}"));
        assert!(out[0].ends_with("}}\n"));
    }

    #[test]
    fn each_replay_has_its_own_id() {
        let mut s = Session::new();
        client(&mut s, INIT);
        assert!(text(&s.connected())[0].contains("replay-1"));
        s.app_closed();
        assert!(text(&s.connected())[0].contains("replay-2"));
    }

    #[test]
    fn the_replays_answer_is_swallowed_then_initialized_goes_and_the_client_is_told_to_list_again() {
        let mut s = Session::new();
        client(&mut s, INIT);
        client(&mut s, INITIALIZED);
        s.connected();
        let out = app(&mut s, "{\"result\":{\"protocolVersion\":\"2025-06-18\"},\"jsonrpc\":\"2.0\",\"id\":\"latelier-bridge-replay-1\"}\n");
        assert_eq!(out, [format!("app> {INITIALIZED}"), format!("client> {LIST_CHANGED}")]);
        assert_eq!(client(&mut s, LIST), [format!("app> {LIST}")]);
    }

    #[test]
    fn an_error_answering_the_replay_is_swallowed_too() {
        let mut s = Session::new();
        client(&mut s, INIT);
        s.connected();
        let out = app(&mut s, "{\"jsonrpc\":\"2.0\",\"id\":\"latelier-bridge-replay-1\",\"error\":{\"code\":-32603,\"message\":\"x\"}}\n");
        assert_eq!(out, [format!("client> {LIST_CHANGED}")]);
    }

    #[test]
    fn the_replay_answer_is_matched_by_id_so_another_reply_first_is_not_taken_for_it() {
        let mut s = Session::new();
        client(&mut s, INIT);
        s.connected();
        let other = app(&mut s, "{\"result\":{},\"jsonrpc\":\"2.0\",\"id\":0}\n");
        assert_eq!(other, ["client> {\"result\":{},\"jsonrpc\":\"2.0\",\"id\":0}\n".to_owned()]);
        assert!(!app(&mut s, "{\"result\":{},\"jsonrpc\":\"2.0\",\"id\":\"latelier-bridge-replay-1\"}\n").is_empty());
    }

    #[test]
    fn the_clients_lines_wait_for_the_replay_and_then_go_in_order() {
        let mut s = Session::new();
        client(&mut s, INIT);
        client(&mut s, INITIALIZED);
        s.connected();
        assert!(client(&mut s, LIST).is_empty());
        assert!(client(&mut s, CALL_2).is_empty());
        let out = app(&mut s, "{\"result\":{},\"jsonrpc\":\"2.0\",\"id\":\"latelier-bridge-replay-1\"}\n");
        assert_eq!(out, [format!("app> {INITIALIZED}"), format!("client> {LIST_CHANGED}"), format!("app> {LIST}"), format!("app> {CALL_2}")]);
    }

    #[test]
    fn an_initialized_that_arrives_during_the_replay_is_sent_once_not_twice() {
        let mut s = Session::new();
        client(&mut s, INIT);
        s.connected();
        assert!(client(&mut s, INITIALIZED).is_empty());
        let out = app(&mut s, "{\"result\":{},\"jsonrpc\":\"2.0\",\"id\":\"latelier-bridge-replay-1\"}\n");
        assert_eq!(out.iter().filter(|l| l.contains("notifications/initialized")).count(), 1);
    }

    #[test]
    fn a_client_that_never_initialized_gets_no_list_changed() {
        let mut s = Session::new();
        s.connected();
        assert!(app(&mut s, "{\"result\":{},\"jsonrpc\":\"2.0\",\"id\":5}\n").iter().all(|l| !l.contains("list_changed")));
    }

    // ---- relaying and the drop

    #[test]
    fn a_live_socket_gets_the_clients_lines_exactly_as_written() {
        let mut s = live();
        assert_eq!(client(&mut s, LIST), [format!("app> {LIST}")]);
        assert_eq!(client(&mut s, "not json at all"), ["app> not json at all"]);
        assert_eq!(app(&mut s, "{\"result\":{\"tools\":[]},\"jsonrpc\":\"2.0\",\"id\":1}\n"), ["client> {\"result\":{\"tools\":[]},\"jsonrpc\":\"2.0\",\"id\":1}\n"]);
    }

    #[test]
    fn a_drop_answers_every_request_still_waiting_once_and_only_those() {
        let mut s = live();
        client(&mut s, LIST);
        client(&mut s, CALL_2);
        client(&mut s, CALL_3);
        // The list was answered; the two calls were not.
        app(&mut s, "{\"result\":{\"tools\":[]},\"jsonrpc\":\"2.0\",\"id\":1}\n");
        let out = text(&s.app_closed());
        assert_eq!(out.len(), 2);
        assert!(out[0].contains("\"id\":2,") && out[0].contains("UNREACHABLE: L'Atelier is not running"));
        assert!(out[1].contains("\"id\":\"c3\",") && out[1].contains("\"isError\":true"));
        assert!(s.is_away());
        assert!(s.app_closed().is_empty());
    }

    #[test]
    fn a_reply_whose_id_is_spelled_differently_still_answers_its_request() {
        let mut s = live();
        client(&mut s, "{\"jsonrpc\":\"2.0\",\"id\":\"\\u0041\",\"method\":\"tools/call\"}\n");
        app(&mut s, "{\"result\":{},\"jsonrpc\":\"2.0\",\"id\":\"A\"}\n");
        assert!(s.app_closed().is_empty());
    }

    #[test]
    fn an_initialize_in_flight_at_the_drop_is_answered_as_the_bridge_would_have() {
        let mut s = Session::new();
        s.connected();
        client(&mut s, INIT);
        let out = text(&s.app_closed());
        assert_eq!(out.len(), 1);
        assert!(out[0].contains("\"protocolVersion\":\"2025-06-18\"") && out[0].contains("\"id\":0,"));
    }

    #[test]
    fn requests_held_during_a_replay_are_answered_if_the_socket_drops_before_it_ends() {
        let mut s = Session::new();
        client(&mut s, INIT);
        s.connected();
        client(&mut s, CALL_2);
        let out = text(&s.app_closed());
        assert_eq!(out.len(), 1);
        assert!(out[0].contains("\"id\":2,"));
        // And what was held is not sent to the next socket.
        s.connected();
        let next = app(&mut s, "{\"result\":{},\"jsonrpc\":\"2.0\",\"id\":\"latelier-bridge-replay-2\"}\n");
        assert!(next.iter().all(|l| !l.contains("\"id\":2")));
    }

    #[test]
    fn a_requests_second_life_after_a_reconnect_is_tracked_again() {
        let mut s = live();
        s.app_closed();
        s.connected();
        app(&mut s, "{\"result\":{},\"jsonrpc\":\"2.0\",\"id\":\"latelier-bridge-replay-1\"}\n");
        client(&mut s, CALL_2);
        assert_eq!(s.app_closed().len(), 1);
    }

    #[test]
    fn a_reply_to_a_server_request_or_a_notification_is_never_in_flight() {
        let mut s = live();
        client(&mut s, "{\"jsonrpc\":\"2.0\",\"id\":5,\"result\":{}}\n");
        client(&mut s, "{\"jsonrpc\":\"2.0\",\"method\":\"notifications/cancelled\",\"params\":{\"requestId\":1}}\n");
        assert!(s.app_closed().is_empty());
    }

    // ---- refusals

    const REFUSAL: &str = "{\"jsonrpc\":\"2.0\",\"id\":null,\"error\":{\"code\":-32001,\"message\":\"Agent token refused\"}}\n";
    const UNSUPPORTED: &str = "{\"jsonrpc\":\"2.0\",\"id\":null,\"error\":{\"code\":-32002,\"message\":\"Agent protocol not supported\"}}\n";
    const RECORD_FAILED: &str = "{\"error\":{\"code\":-32003,\"message\":\"L'Atelier could not record this session\"},\"jsonrpc\":\"2.0\",\"id\":2}\n";

    #[test]
    fn the_first_line_being_a_refusal_is_one_and_the_client_still_gets_the_line() {
        for (line, refusal) in [(REFUSAL, Refusal::Token), (UNSUPPORTED, Refusal::Protocol)] {
            let mut s = Session::new();
            s.connected();
            assert_eq!(app(&mut s, line), [format!("client> {line}"), format!("refused {refusal:?}")]);
        }
    }

    #[test]
    fn a_refusal_code_after_the_first_line_is_an_ordinary_error() {
        let mut s = Session::new();
        s.connected();
        app(&mut s, "{\"result\":{},\"jsonrpc\":\"2.0\",\"id\":1}\n");
        assert_eq!(app(&mut s, REFUSAL), [format!("client> {REFUSAL}")]);
    }

    #[test]
    fn a_new_socket_looks_for_a_refusal_in_its_own_first_line() {
        let mut s = live();
        s.app_closed();
        s.connected();
        assert_eq!(app(&mut s, REFUSAL).last().unwrap(), "refused Token");
    }

    #[test]
    fn a_reply_to_initialize_that_mentions_the_codes_inside_a_string_is_not_a_refusal() {
        let mut s = Session::new();
        s.connected();
        let reply = "{\"result\":{\"instructions\":\"\\\"error\\\" \\\"code\\\":-32001\"},\"jsonrpc\":\"2.0\",\"id\":0}\n";
        assert_eq!(app(&mut s, reply), [format!("client> {reply}")]);
    }

    #[test]
    fn a_first_line_too_long_to_be_a_refusal_is_forwarded_and_the_next_is_not_a_first_line() {
        let mut s = Session::new();
        s.connected();
        let long = format!("{{\"result\":{{\"x\":\"{}\"}},\"jsonrpc\":\"2.0\",\"id\":1}}\n", "x".repeat(MAX_FIRST_LINE));
        assert_eq!(text(&s.app_line(long.as_bytes())).len(), 1);
        assert_eq!(app(&mut s, REFUSAL), [format!("client> {REFUSAL}")]);
    }

    #[test]
    fn the_record_failure_line_is_recognised_at_any_point_in_a_sockets_life() {
        let mut s = Session::new();
        s.connected();
        app(&mut s, "{\"result\":{},\"jsonrpc\":\"2.0\",\"id\":1}\n");
        assert_eq!(app(&mut s, RECORD_FAILED), [format!("client> {RECORD_FAILED}"), "refused SessionRecord".to_owned()]);
    }

    #[test]
    fn the_prefix_inside_a_value_or_after_other_bytes_is_not_a_record_failure() {
        let mut s = Session::new();
        s.connected();
        app(&mut s, "{\"result\":{},\"jsonrpc\":\"2.0\",\"id\":1}\n");
        let escaped = "{\"result\":{\"content\":[{\"type\":\"text\",\"text\":\"{\\\"error\\\":{\\\"code\\\":-32003,\"}]},\"jsonrpc\":\"2.0\",\"id\":4}\n";
        assert_eq!(app(&mut s, escaped), [format!("client> {escaped}")]);
        let not_at_start = " {\"error\":{\"code\":-32003,\"message\":\"x\"},\"id\":3}\n";
        assert_eq!(app(&mut s, not_at_start), [format!("client> {not_at_start}")]);
        let other_code = "{\"error\":{\"code\":-32004,\"message\":\"x\"},\"id\":3}\n";
        assert_eq!(app(&mut s, other_code), [format!("client> {other_code}")]);
    }
}
