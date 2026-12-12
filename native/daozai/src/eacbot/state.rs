use super::protocol::*;
use std::collections::{HashMap, HashSet, VecDeque};
use std::time::{Duration, Instant};

const MAX_HISTORY: usize = 1_024;

#[derive(Debug, Clone, PartialEq)]
pub struct BridgeStatus {
    pub connection: String,
    pub workspace: Option<String>,
    pub generation: Option<u64>,
    pub last_snapshot_at: Option<Instant>,
    pub action_pending: usize,
    pub last_error: Option<ProtocolError>,
}

#[derive(Debug, Clone)]
pub struct PendingAction { pub request: ActionRequest, pub queued_at: Instant, pub status: String, pub result: Option<ActionResult> }

fn same_local_intent(left: &LocalRequest, right: &LocalRequest) -> bool {
    left.protocol == right.protocol && left.workspace_id == right.workspace_id && left.generation == right.generation
        && left.request_id == right.request_id && left.operation == right.operation && left.title == right.title
        && left.target == right.target && left.item_id == right.item_id && left.expected_revision == right.expected_revision
        && left.from == right.from && left.to == right.to && left.duration_seconds == right.duration_seconds
        && left.session_id == right.session_id
}

pub struct BridgeState {
    pub workspace_id: Option<String>,
    pub generation: Option<u64>,
    pub last_sequence: u64,
    pub last_snapshot: Option<Snapshot>,
    pub draft_binding: Option<Target>,
    pub local_results: HashMap<String, LocalResult>,
    pub native_events: VecDeque<NativeEvent>,
    pub actions: HashMap<String, PendingAction>,
    inbound_local: VecDeque<LocalRequest>,
    inbound_local_history: HashMap<String, LocalRequest>,
    status: BridgeStatus,
    outbound: VecDeque<Message>,
    outbound_bytes: usize,
    action_history: VecDeque<ActionRequest>,
    event_ids: HashSet<String>,
    event_order: VecDeque<String>,
    local_requests: HashMap<String, LocalRequest>,
    last_received: Instant,
    last_ping: Instant,
    hello_id: Option<String>,
    hello_at: Instant,
    local_build: BuildIdentity,
    peer_hello: Option<Hello>,
    offered: Vec<String>,
    negotiated: Option<HashSet<String>>,
    handshake_ready: bool,
    serial: u64,
}

impl Default for BridgeState { fn default() -> Self { Self::new() } }

impl BridgeState {
    pub fn new() -> Self {
        let now = Instant::now();
        Self { workspace_id: None, generation: None, last_sequence: 0, last_snapshot: None, draft_binding: None,
            local_results: HashMap::new(), native_events: VecDeque::new(), actions: HashMap::new(),
            inbound_local: VecDeque::new(),
            inbound_local_history: HashMap::new(),
            status: BridgeStatus { connection: "binding".into(), workspace: None, generation: None, last_snapshot_at: None, action_pending: 0, last_error: None },
            outbound: VecDeque::new(), outbound_bytes: 0, action_history: VecDeque::new(), event_ids: HashSet::new(), event_order: VecDeque::new(),
            local_requests: HashMap::new(), last_received: now, last_ping: now, hello_id: None, hello_at: now,
            local_build: BuildIdentity { name: "daozai".into(), version: env!("CARGO_PKG_VERSION").into(), revision: option_env!("EACBOT_DAOZAI_REVISION").unwrap_or("development").into(), target: None }, peer_hello: None,
            offered: ACTION_OPERATIONS.iter().chain(LOCAL_OPERATIONS).copied().chain(["workspace.snapshot", "native.event"]).map(str::to_owned).collect(), negotiated: None, handshake_ready: false, serial: 0 }
    }
    pub fn status(&self) -> BridgeStatus {
        let mut status = self.status.clone();
        status.action_pending = self.actions.values().filter(|pending| matches!(pending.status.as_str(), "pending" | "processing" | "accepted" | "queued")).count();
        status
    }
    pub fn mark_offline(&mut self, error: ProtocolError) { self.status.connection = "offline".into(); self.status.last_error = Some(error); }
    fn scope(&self, workspace: &str, generation: u64, sequence: u64) -> Check {
        if self.workspace_id.as_deref() != Some(workspace) || self.generation != Some(generation) { return Err(ProtocolError::new(ErrorCode::StaleGeneration)); }
        if self.last_snapshot.is_none() || sequence > self.last_sequence { return Err(ProtocolError::new(ErrorCode::PreconditionMismatch)); }
        Ok(())
    }
    fn enqueue(&mut self, message: Message) -> Check {
        let bytes = encode_message(&message)?.len() + 1;
        if self.outbound.len() >= PENDING_WRITE_FRAMES || self.outbound_bytes + bytes > PENDING_WRITE_BYTES { return Err(ProtocolError::new(ErrorCode::DesktopUnavailable)); }
        self.outbound_bytes += bytes; self.outbound.push_back(message); Ok(())
    }
    pub fn take_outbound(&mut self) -> Option<Message> {
        let message = self.outbound.pop_front()?;
        self.outbound_bytes = self.outbound_bytes.saturating_sub(encode_message(&message).map(|frame| frame.len() + 1).unwrap_or(0));
        Some(message)
    }
    pub fn begin_handshake(&mut self, hello: Hello) -> Check {
        self.enqueue(Message::Hello(hello.clone()))?; self.hello_id = Some(hello.id); self.local_build = hello.build; self.offered = hello.capabilities;
        self.peer_hello = None; self.negotiated = None; self.hello_at = Instant::now(); self.handshake_ready = false; Ok(())
    }
    fn capability_intersection(&self, capabilities: &[String]) -> Vec<String> {
        self.offered.iter().filter(|capability| capabilities.contains(capability) && self.negotiated.as_ref().is_none_or(|negotiated| negotiated.contains(*capability))).cloned().collect()
    }
    pub fn apply_reset(&mut self, reset: WorkspaceReset) -> Check<bool> {
        Message::Reset(reset.clone()).validate()?;
        if self.generation.is_some_and(|generation| reset.generation <= generation) { return Err(ProtocolError::new(ErrorCode::StaleGeneration)); }
        self.workspace_id = Some(reset.workspace_id.clone()); self.generation = Some(reset.generation); self.last_sequence = 0;
        self.last_snapshot = None; self.draft_binding = None; self.actions.clear(); self.local_requests.clear(); self.local_results.clear(); self.native_events.clear(); self.inbound_local.clear(); self.inbound_local_history.clear(); self.event_ids.clear(); self.event_order.clear();
        self.outbound.retain(|message| message.scope().is_none()); self.outbound_bytes = self.outbound.iter().filter_map(|message| encode_message(message).ok()).map(|frame| frame.len() + 1).sum();
        self.status.workspace = Some(reset.workspace_id); self.status.generation = Some(reset.generation); self.status.connection = "binding".into(); self.status.last_snapshot_at = None; self.status.last_error = None;
        Ok(true)
    }
    pub fn apply_snapshot(&mut self, message: WorkspaceSnapshot) -> Check<bool> {
        Message::Snapshot(message.clone()).validate()?;
        if self.workspace_id.as_deref() != Some(&message.workspace_id) || self.generation != Some(message.generation) { return Err(ProtocolError::new(ErrorCode::StaleGeneration)); }
        if message.sequence <= self.last_sequence { return Ok(false); }
        self.last_sequence = message.sequence; self.status.connection = message.snapshot.connection.state.clone(); self.status.last_snapshot_at = Some(Instant::now());
        self.last_snapshot = Some(message.snapshot); self.status.last_error = None; Ok(true)
    }
    pub fn queue_action(&mut self, action: ActionRequest) -> Check<bool> {
        Message::ActionRequest(action.clone()).validate()?; self.scope(&action.workspace_id, action.generation, action.sequence)?;
        if !self.handshake_ready { return Err(ProtocolError::new(ErrorCode::DesktopUnavailable)); }
        let previous: Vec<_> = self.action_history.iter().cloned().collect();
        if duplicate_action(&action, &previous)? { return Ok(false); }
        if self.negotiated.as_ref().is_some_and(|set| !set.contains(&action.operation)) { return Err(ProtocolError::new(ErrorCode::UnsupportedCapability)); }
        action_preconditions(&action, self.last_snapshot.as_ref().ok_or_else(|| ProtocolError::new(ErrorCode::DesktopUnavailable))?)?;
        if self.action_history.len() >= MAX_HISTORY { return Err(ProtocolError::new(ErrorCode::DesktopUnavailable)); }
        self.enqueue(Message::ActionRequest(action.clone()))?;
        self.action_history.push_back(action.clone()); self.actions.insert(action.action_id.clone(), PendingAction { request: action, queued_at: Instant::now(), status: "pending".into(), result: None });
        Ok(true)
    }
    pub fn queue_local(&mut self, request: LocalRequest) -> Check<bool> {
        Message::LocalRequest(request.clone()).validate()?; self.scope(&request.workspace_id, request.generation, request.sequence)?;
        if !self.handshake_ready { return Err(ProtocolError::new(ErrorCode::DesktopUnavailable)); }
        let snapshot = self.last_snapshot.as_ref().ok_or_else(|| ProtocolError::new(ErrorCode::DesktopUnavailable))?;
        if snapshot.connection.state != "ready" { return Err(ProtocolError::new(ErrorCode::DesktopUnavailable)); }
        if !snapshot.capabilities.contains(&request.operation) || self.negotiated.as_ref().is_some_and(|set| !set.contains(&request.operation)) { return Err(ProtocolError::new(ErrorCode::UnsupportedCapability)); }
        if let Some(prior) = self.local_requests.get(&request.request_id) {
            let mut prior = prior.clone(); prior.id = request.id.clone(); prior.sequence = request.sequence;
            if prior != request { return Err(ProtocolError::new(ErrorCode::DuplicateAction)); } return Ok(false);
        }
        if self.local_requests.len() >= MAX_HISTORY { return Err(ProtocolError::new(ErrorCode::DesktopUnavailable)); }
        self.enqueue(Message::LocalRequest(request.clone()))?; self.local_requests.insert(request.request_id.clone(), request); Ok(true)
    }
    pub fn apply_inbound_local(&mut self, request: LocalRequest) -> Check<bool> {
        Message::LocalRequest(request.clone()).validate()?; self.scope(&request.workspace_id, request.generation, request.sequence)?;
        if !self.handshake_ready { return Err(ProtocolError::new(ErrorCode::DesktopUnavailable)); }
        let snapshot = self.last_snapshot.as_ref().ok_or_else(|| ProtocolError::new(ErrorCode::DesktopUnavailable))?;
        if snapshot.connection.state != "ready" { return Err(ProtocolError::new(ErrorCode::DesktopUnavailable)); }
        if !snapshot.capabilities.contains(&request.operation) || self.negotiated.as_ref().is_some_and(|set| !set.contains(&request.operation)) { return Err(ProtocolError::new(ErrorCode::UnsupportedCapability)); }
        if let Some(prior) = self.inbound_local_history.get(&request.request_id) {
            return if same_local_intent(prior, &request) { Ok(false) } else { Err(ProtocolError::new(ErrorCode::DuplicateAction)) };
        }
        if self.inbound_local.len() >= MAX_HISTORY { return Err(ProtocolError::new(ErrorCode::DesktopUnavailable)); }
        if self.inbound_local_history.len() >= MAX_HISTORY { return Err(ProtocolError::new(ErrorCode::DesktopUnavailable)); }
        self.inbound_local_history.insert(request.request_id.clone(), request.clone());
        self.inbound_local.push_back(request); Ok(true)
    }
    pub fn take_inbound_local(&mut self) -> Option<LocalRequest> { self.inbound_local.pop_front() }
    pub fn apply_action_result(&mut self, result: ActionResult) -> Check<bool> {
        Message::ActionResult(result.clone()).validate()?; self.scope(&result.workspace_id, result.generation, result.sequence)?;
        let pending = self.actions.get_mut(&result.action_id).ok_or_else(|| ProtocolError::new(ErrorCode::PreconditionMismatch))?;
        if matches!(pending.status.as_str(), "completed" | "failed" | "rejected") { return Ok(false); }
        if let Some(receipt) = &result.receipt {
            if pending.request.operation == "todo" && pending.request.command.as_deref() == Some("complete") && (pending.request.item_id.as_ref() != Some(&receipt.item_id) || pending.request.preconditions.expected_revision.is_none_or(|revision| receipt.revision != revision + 1)) { return Err(ProtocolError::new(ErrorCode::PreconditionMismatch)); }
        }
        pending.status = result.status.clone(); pending.result = Some(result); Ok(true)
    }
    pub fn apply_local_result(&mut self, result: LocalResult) -> Check<bool> {
        Message::LocalResult(result.clone()).validate()?; self.scope(&result.workspace_id, result.generation, result.sequence)?;
        let request = self.local_requests.get(&result.request_id).ok_or_else(|| ProtocolError::new(ErrorCode::PreconditionMismatch))?;
        if request.operation != result.operation { return Err(ProtocolError::new(ErrorCode::PreconditionMismatch)); }
        if let LocalOutcome::Completed { data } = &result.outcome {
            if matches!(result.operation.as_str(), "todo.complete" | "focus.start" | "focus.pause" | "focus.reset") {
                let receipt: Receipt = serde_json::from_value(data.get("receipt").cloned().unwrap_or_default()).map_err(|_| ProtocolError::new(ErrorCode::InvalidSchema))?;
                if request.expected_revision.is_none_or(|revision| receipt.revision != revision + 1) || (result.operation == "todo.complete" && request.item_id.as_ref() != Some(&receipt.item_id)) { return Err(ProtocolError::new(ErrorCode::PreconditionMismatch)); }
                if matches!(result.operation.as_str(), "focus.pause" | "focus.reset") && data.get("item").and_then(|item| item.get("sessionId")).and_then(serde_json::Value::as_str) != request.session_id.as_deref() { return Err(ProtocolError::new(ErrorCode::PreconditionMismatch)); }
            }
        }
        if self.local_results.get(&result.request_id) == Some(&result) { return Ok(false); }
        self.local_results.insert(result.request_id.clone(), result); Ok(true)
    }
    pub fn apply_native_event(&mut self, event: NativeEvent) -> Check<bool> {
        Message::NativeEvent(event.clone()).validate()?; self.scope(&event.workspace_id, event.generation, event.sequence)?;
        if self.event_ids.contains(&event.event.event_id) { return Ok(false); }
        if self.event_order.len() >= MAX_HISTORY { return Err(ProtocolError::new(ErrorCode::DesktopUnavailable)); }
        self.event_ids.insert(event.event.event_id.clone()); self.event_order.push_back(event.event.event_id.clone()); self.native_events.push_back(event); Ok(true)
    }
    pub fn apply_message(&mut self, message: Message) -> Check<bool> {
        message.validate()?; self.last_received = Instant::now();
        match message {
            Message::Reset(value) => self.apply_reset(value), Message::Snapshot(value) => self.apply_snapshot(value), Message::ActionResult(value) => self.apply_action_result(value), Message::LocalResult(value) => self.apply_local_result(value), Message::NativeEvent(value) => self.apply_native_event(value),
            Message::LocalRequest(value) => self.apply_inbound_local(value),
            Message::Hello(value) => {
                if let Some(previous) = &self.peer_hello {
                    return if previous == &value { Ok(false) } else { Err(ProtocolError::new(ErrorCode::PreconditionMismatch)) };
                }
                let capabilities = self.capability_intersection(&value.capabilities);
                self.enqueue(Message::Ready(Ready { protocol: DAOZAI_PROTOCOL, id: format!("ready-{}", self.serial), reply_to: value.id.clone(), build: self.local_build.clone(), capabilities: capabilities.clone() }))?;
                self.serial += 1; self.peer_hello = Some(value); self.negotiated = Some(capabilities.into_iter().collect());
                if self.hello_id.is_none() { self.handshake_ready = true; }
                Ok(true)
            }
            Message::Ready(value) => {
                let expected = self.hello_id.as_ref().or_else(|| self.peer_hello.as_ref().map(|hello| &hello.id));
                if expected != Some(&value.reply_to) { return Err(ProtocolError::new(ErrorCode::PreconditionMismatch)); }
                let capabilities = self.capability_intersection(&value.capabilities).into_iter().collect();
                let changed = !self.handshake_ready || self.negotiated.as_ref() != Some(&capabilities);
                self.negotiated = Some(capabilities); self.handshake_ready = true; Ok(changed)
            }
            Message::Ping(value) => { self.enqueue(Message::Pong(Pong { protocol: DAOZAI_PROTOCOL, id: format!("pong-{}", self.serial), reply_to: value.id, at: value.at }))?; self.serial += 1; Ok(true) }
            Message::Pong(_) => Ok(true),
            Message::Shutdown(_) => { self.mark_offline(ProtocolError::new(ErrorCode::DesktopUnavailable)); Ok(true) }
            _ => Err(ProtocolError::new(ErrorCode::UnsupportedCapability)),
        }
    }
    pub fn tick(&mut self, now: Instant, at: &str) -> Check {
        if (!self.handshake_ready && self.hello_id.is_some() && now.saturating_duration_since(self.hello_at) >= Duration::from_millis(HANDSHAKE_MS)) || now.saturating_duration_since(self.last_received) >= Duration::from_millis(OFFLINE_MS) { self.mark_offline(ProtocolError::new(ErrorCode::DesktopUnavailable)); }
        for pending in self.actions.values_mut() {
            if matches!(pending.status.as_str(), "pending" | "processing" | "accepted" | "queued") {
                let elapsed = now.saturating_duration_since(pending.queued_at);
                if elapsed >= Duration::from_millis(ACTION_UNKNOWN_MS) {
                    pending.status = "unknown".into(); pending.result = Some(ActionResult { protocol: DAOZAI_PROTOCOL, id: format!("unknown-{}", pending.request.action_id), workspace_id: pending.request.workspace_id.clone(), generation: pending.request.generation, sequence: self.last_sequence, action_id: pending.request.action_id.clone(), status: "unknown".into(), result_ref: None, message: None, retryable: Some(false), receipt: None, error: Some(ProtocolError::new(ErrorCode::ResultUnknown)) });
                } else if elapsed >= Duration::from_millis(ACTION_PROCESSING_MS) && pending.status == "pending" { pending.status = "processing".into(); }
            }
        }
        if self.handshake_ready && self.status.connection != "offline" && now.saturating_duration_since(self.last_ping) >= Duration::from_millis(HEARTBEAT_MS) {
            self.enqueue(Message::Ping(Ping { protocol: DAOZAI_PROTOCOL, id: format!("heartbeat-{}", self.serial), at: at.into() }))?; self.serial += 1; self.last_ping = now;
        }
        Ok(())
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use super::super::protocol::tests::{snapshot, actions};
    fn hello(id: &str, name: &str, capabilities: &[&str]) -> Hello {
        Hello { protocol: DAOZAI_PROTOCOL, id: id.into(), build: BuildIdentity { name: name.into(), version: "1.0".into(), revision: "fixture".into(), target: None }, capabilities: capabilities.iter().map(|capability| (*capability).into()).collect() }
    }
    fn ready(reply_to: &str, capabilities: &[&str]) -> Ready {
        Ready { protocol: DAOZAI_PROTOCOL, id: "peer-ready".into(), reply_to: reply_to.into(), build: hello("peer", "eacbot", capabilities).build, capabilities: capabilities.iter().map(|capability| (*capability).into()).collect() }
    }
    fn negotiated(capabilities: &[&str]) -> Option<HashSet<String>> {
        Some(capabilities.iter().map(|capability| (*capability).into()).collect())
    }
    #[test]
    fn active_hello_accepts_correlated_ready_and_negotiates_capabilities() {
        let mut state = BridgeState::new(); let offer = hello("local-hello", "daozai", &["open", "stop"]);
        state.begin_handshake(offer.clone()).unwrap();
        assert_eq!(state.take_outbound(), Some(Message::Hello(offer)));
        assert!(!state.handshake_ready);
        assert!(state.apply_message(Message::Ready(ready("local-hello", &["open", "todo"]))).unwrap());
        assert!(state.handshake_ready); assert_eq!(state.negotiated, negotiated(&["open"])); assert!(state.status().last_error.is_none());
    }
    #[test]
    fn passive_hello_emits_ready_with_local_build_and_capability_intersection() {
        let mut state = BridgeState::new(); state.offered = vec!["open".into(), "stop".into()];
        let local_build = state.local_build.clone();
        assert!(state.apply_message(Message::Hello(hello("peer-hello", "eacbot", &["open", "todo"]))).unwrap());
        let Some(Message::Ready(reply)) = state.take_outbound() else { panic!("Expected a Ready reply"); };
        assert_eq!(reply.reply_to, "peer-hello"); assert_eq!(reply.build, local_build); assert_eq!(reply.capabilities, vec!["open".to_owned()]);
        Message::Ready(reply).validate().unwrap(); assert!(state.handshake_ready); assert_eq!(state.negotiated, negotiated(&["open"]));
        assert!(!state.apply_message(Message::Ready(ready("peer-hello", &["open", "todo"]))).unwrap());
        assert!(state.handshake_ready); assert!(state.status().last_error.is_none());
    }
    #[test]
    fn simultaneous_hellos_both_emit_and_accept_ready() {
        let mut shell = BridgeState::new(); let mut desktop = BridgeState::new();
        let shell_hello = hello("shell-hello", "daozai", &["open", "stop"]); let desktop_hello = hello("desktop-hello", "eacbot", &["open", "todo"]);
        shell.begin_handshake(shell_hello.clone()).unwrap(); desktop.begin_handshake(desktop_hello.clone()).unwrap();
        let shell_offer = shell.take_outbound().unwrap(); let desktop_offer = desktop.take_outbound().unwrap();
        shell.apply_message(desktop_offer).unwrap(); desktop.apply_message(shell_offer).unwrap();
        assert!(!shell.handshake_ready && !desktop.handshake_ready);
        let Some(Message::Ready(shell_reply)) = shell.take_outbound() else { panic!("Expected shell Ready"); };
        let Some(Message::Ready(desktop_reply)) = desktop.take_outbound() else { panic!("Expected desktop Ready"); };
        assert_eq!(shell_reply.reply_to, desktop_hello.id); assert_eq!(shell_reply.build, shell_hello.build);
        assert_eq!(desktop_reply.reply_to, shell_hello.id); assert_eq!(desktop_reply.build, desktop_hello.build);
        shell.apply_message(Message::Ready(desktop_reply)).unwrap(); desktop.apply_message(Message::Ready(shell_reply)).unwrap();
        assert!(shell.handshake_ready && desktop.handshake_ready); assert_eq!(shell.negotiated, negotiated(&["open"])); assert_eq!(desktop.negotiated, shell.negotiated);
        let after_handshake_deadline = Instant::now() + Duration::from_millis(HANDSHAKE_MS + 1);
        shell.tick(after_handshake_deadline, "2026-12-11T03:04:11Z").unwrap(); desktop.tick(after_handshake_deadline, "2026-12-11T03:04:11Z").unwrap();
        assert_ne!(shell.status().connection, "offline"); assert_ne!(desktop.status().connection, "offline");
        assert!(shell.status().last_error.is_none() && desktop.status().last_error.is_none());
    }
    #[test]
    fn repeated_hello_and_ready_are_idempotent() {
        let mut state = BridgeState::new(); state.begin_handshake(hello("local-hello", "daozai", &["open", "stop"])).unwrap(); state.take_outbound().unwrap();
        let peer_hello = Message::Hello(hello("peer-hello", "eacbot", &["open", "stop"]));
        assert!(state.apply_message(peer_hello.clone()).unwrap()); state.take_outbound().unwrap();
        assert!(!state.apply_message(peer_hello.clone()).unwrap()); assert!(state.take_outbound().is_none()); assert!(!state.handshake_ready);
        let peer_ready = Message::Ready(ready("local-hello", &["open"]));
        assert!(state.apply_message(peer_ready.clone()).unwrap());
        assert!(!state.apply_message(peer_ready).unwrap()); assert!(!state.apply_message(peer_hello).unwrap());
        assert!(state.handshake_ready); assert_eq!(state.negotiated, negotiated(&["open"])); assert!(state.take_outbound().is_none());
    }
    #[test]
    fn unsolicited_or_uncorrelated_ready_is_rejected() {
        let mut state = BridgeState::new();
        assert_eq!(state.apply_message(Message::Ready(ready("unexpected", &["open"]))).unwrap_err().code, ErrorCode::PreconditionMismatch);
        assert!(!state.handshake_ready && state.negotiated.is_none());
        state.apply_message(Message::Hello(hello("peer-hello", "eacbot", &["open"]))).unwrap(); state.take_outbound().unwrap();
        assert_eq!(state.apply_message(Message::Ready(ready("unexpected", &["open"]))).unwrap_err().code, ErrorCode::PreconditionMismatch);
        state.begin_handshake(hello("local-hello", "daozai", &["open"])).unwrap(); state.take_outbound().unwrap();
        state.apply_message(Message::Hello(hello("peer-hello", "eacbot", &["open"]))).unwrap(); state.take_outbound().unwrap();
        assert_eq!(state.apply_message(Message::Ready(ready("peer-hello", &["open"]))).unwrap_err().code, ErrorCode::PreconditionMismatch);
        assert!(!state.handshake_ready); assert!(state.apply_message(Message::Ready(ready("local-hello", &["open"]))).unwrap());
    }
    #[test]
    fn invalid_handshake_versions_builds_and_capabilities_are_rejected() {
        let valid = hello("peer-hello", "eacbot", &["open"]);
        let mut protocol = valid.clone(); protocol.protocol = DAOZAI_PROTOCOL + 1;
        let mut version = valid.clone(); version.build.version.clear();
        let mut build = valid.clone(); build.build.name = "unknown".into();
        let mut capability = valid.clone(); capability.capabilities = vec!["unknown".into()];
        let mut duplicate = valid; duplicate.capabilities.push("open".into());
        for invalid in [protocol, version, build, capability, duplicate] {
            let mut state = BridgeState::new();
            assert_eq!(state.apply_message(Message::Hello(invalid.clone())).unwrap_err().code, ErrorCode::InvalidSchema);
            assert!(state.take_outbound().is_none()); assert!(!state.handshake_ready && state.negotiated.is_none() && state.peer_hello.is_none());
            state.begin_handshake(hello("local-hello", "daozai", &["open"])).unwrap(); state.take_outbound().unwrap();
            let invalid_ready = Ready { protocol: invalid.protocol, id: "peer-ready".into(), reply_to: "local-hello".into(), build: invalid.build, capabilities: invalid.capabilities };
            assert_eq!(state.apply_message(Message::Ready(invalid_ready)).unwrap_err().code, ErrorCode::InvalidSchema);
            assert!(!state.handshake_ready && state.negotiated.is_none());
        }
    }
    #[test]
    fn changed_hello_cannot_replace_an_accepted_offer() {
        let mut state = BridgeState::new(); let peer = hello("peer-hello", "eacbot", &["open"]);
        state.apply_message(Message::Hello(peer.clone())).unwrap(); state.take_outbound().unwrap();
        let mut changed = peer; changed.capabilities.push("stop".into());
        assert_eq!(state.apply_message(Message::Hello(changed)).unwrap_err().code, ErrorCode::PreconditionMismatch);
        assert!(state.handshake_ready); assert_eq!(state.negotiated, negotiated(&["open"])); assert!(state.take_outbound().is_none());
    }
    #[test]
    fn beginning_another_handshake_clears_previous_negotiation() {
        let mut state = BridgeState::new();
        state.apply_message(Message::Hello(hello("peer-hello", "eacbot", &["open"]))).unwrap(); state.take_outbound().unwrap();
        state.begin_handshake(hello("new-hello", "daozai", &["stop"])).unwrap(); state.take_outbound().unwrap();
        assert!(!state.handshake_ready && state.negotiated.is_none() && state.peer_hello.is_none());
        assert!(state.apply_message(Message::Ready(ready("new-hello", &["stop"]))).unwrap()); assert_eq!(state.negotiated, negotiated(&["stop"]));
    }
    pub fn bound() -> BridgeState {
        let sample = snapshot(); let mut state = BridgeState::new();
        let build = BuildIdentity { name: "daozai".into(), version: "1.0".into(), revision: "fixture".into(), target: None };
        state.begin_handshake(Hello { protocol: 1, id: "hello-fixture".into(), build: build.clone(), capabilities: sample.snapshot.capabilities.clone() }).unwrap(); state.take_outbound().unwrap();
        state.apply_message(Message::Ready(Ready { protocol: 1, id: "ready-fixture".into(), reply_to: "hello-fixture".into(), build, capabilities: sample.snapshot.capabilities.clone() })).unwrap();
        state.apply_reset(WorkspaceReset { protocol: 1, id: "reset".into(), workspace_id: sample.workspace_id.clone(), generation: sample.generation, sequence: 0, reason: "rebind".into(), at: sample.snapshot.connection.observed_at.clone() }).unwrap(); state.apply_snapshot(sample).unwrap(); state
    }
    #[test]
    fn reset_order_duplicate_snapshots_and_generation() {
        let mut state = BridgeState::new(); assert_eq!(state.apply_snapshot(snapshot()).unwrap_err().code, ErrorCode::StaleGeneration);
        state = bound(); assert!(!state.apply_snapshot(snapshot()).unwrap());
        let mut older = snapshot(); older.sequence -= 1; older.snapshot.connection.sequence -= 1; assert!(!state.apply_snapshot(older).unwrap());
        let mut future = snapshot(); future.generation += 1; future.snapshot.connection.generation += 1; assert!(state.apply_snapshot(future).is_err());
        state.queue_action(actions()[1].clone()).unwrap(); state.draft_binding = Some(actions()[0].target.clone());
        state.apply_reset(WorkspaceReset { protocol: 1, id: "reset-new".into(), workspace_id: "other".into(), generation: 4, sequence: 0, reason: "switched".into(), at: "2026-12-11T03:04:05Z".into() }).unwrap();
        assert!(state.last_snapshot.is_none() && state.actions.is_empty() && state.draft_binding.is_none() && state.take_outbound().is_none());
        assert_eq!(state.queue_action(actions()[1].clone()).unwrap_err().code, ErrorCode::StaleGeneration);
    }
    #[test]
    fn exact_action_preconditions_and_unknown_never_replay() {
        let mut state = bound(); let mut stop = actions()[1].clone(); stop.preconditions.expected_execution = None; assert!(state.queue_action(stop).is_err());
        let mut resolve = actions()[4].clone(); resolve.preconditions.expected_revision = None; assert!(state.queue_action(resolve).is_err());
        let mut herdr = actions()[3].clone(); herdr.preconditions.expected_execution.as_mut().unwrap().execution_token = None; assert_eq!(state.queue_action(herdr).unwrap_err().code, ErrorCode::PreconditionMismatch);
        let action = actions()[1].clone(); state.queue_action(action.clone()).unwrap(); state.take_outbound().unwrap();
        state.tick(Instant::now() + Duration::from_millis(ACTION_UNKNOWN_MS + 1), "2026-12-11T03:04:21Z").unwrap();
        assert_eq!(state.actions[&action.action_id].status, "unknown"); assert!(!state.queue_action(action).unwrap()); assert!(state.take_outbound().is_none());
    }
    #[test]
    fn future_and_old_results_rejected() {
        let mut state = bound(); let action = actions()[1].clone(); state.queue_action(action.clone()).unwrap();
        let mut result = ActionResult { protocol: 1, id: "result".into(), workspace_id: action.workspace_id, generation: action.generation, sequence: action.sequence + 1, action_id: action.action_id, status: "accepted".into(), result_ref: None, message: None, retryable: None, receipt: None, error: None };
        assert_eq!(state.apply_action_result(result.clone()).unwrap_err().code, ErrorCode::PreconditionMismatch);
        result.sequence -= 1; result.generation -= 1; assert_eq!(state.apply_action_result(result).unwrap_err().code, ErrorCode::StaleGeneration);
    }
}
