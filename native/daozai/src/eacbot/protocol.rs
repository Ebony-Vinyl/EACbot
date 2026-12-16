use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashSet;

pub const DAOZAI_PROTOCOL: u64 = 1;
pub const MAX_FRAME: usize = 262_144;
pub const MAX_LIST: usize = 100;
pub const MAX_TITLE: usize = 160;
pub const MAX_PREVIEW: usize = 600;
pub const MAX_INPUT: usize = 8_000;
pub const SNAPSHOTS_PER_SECOND: u64 = 4;
pub const PENDING_WRITE_BYTES: usize = 1_048_576;
pub const PENDING_WRITE_FRAMES: usize = 128;
pub const HANDSHAKE_MS: u64 = 5_000;
pub const HEARTBEAT_MS: u64 = 5_000;
pub const OFFLINE_MS: u64 = 15_000;
pub const ACTION_PROCESSING_MS: u64 = 2_000;
pub const ACTION_UNKNOWN_MS: u64 = 15_000;
pub const SHUTDOWN_MS: u64 = 3_000;
pub const RESTART_ATTEMPTS: usize = 3;
pub const RESTART_BACKOFF_MS: [u64; 3] = [1_000, 3_000, 10_000];
pub const RESTART_STABLE_MS: u64 = 300_000;
pub const MAX_SAFE_INTEGER: u64 = 9_007_199_254_740_991;

pub const ACTION_OPERATIONS: &[&str] = &["open", "stop", "resolve", "submit-input", "continue", "cancel", "quick-ask", "music-control", "focus", "todo", "file-handoff"];
pub const LOCAL_OPERATIONS: &[&str] = &["todo.list", "todo.add", "todo.complete", "calendar.list", "focus.status", "focus.start", "focus.pause", "focus.reset", "device.summary", "shelf.list-shared"];
pub const SOURCES: &[&str] = &["bot", "group", "mission", "herdr", "routine", "task", "inbox", "eacbot-music", "system-music", "files", "usage", "notifications", "focus", "todo", "calendar", "device", "shelf"];

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum ErrorCode {
    FrameTooLarge, InvalidJson, UnknownProtocol, InvalidSchema, StaleGeneration, UnknownType,
    DuplicateAction, PreconditionMismatch, UnsupportedCapability, DesktopUnavailable, ResultUnknown,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct ProtocolError {
    pub code: ErrorCode,
    pub message: String,
}

impl ProtocolError {
    pub fn new(code: ErrorCode) -> Self {
        let message = match code {
            ErrorCode::FrameTooLarge => "The frame exceeds the UTF-8 byte budget.",
            ErrorCode::InvalidJson => "The frame must contain valid UTF-8 JSON.",
            ErrorCode::UnknownProtocol => "The desktop protocol version is incompatible.",
            ErrorCode::InvalidSchema => "The message does not match the desktop contract.",
            ErrorCode::StaleGeneration => "The message belongs to a different workspace generation.",
            ErrorCode::UnknownType => "The message type is unsupported.",
            ErrorCode::DuplicateAction => "The identifier already belongs to a different intent.",
            ErrorCode::PreconditionMismatch => "The authoritative precondition has changed.",
            ErrorCode::UnsupportedCapability => "The source does not currently permit this operation.",
            ErrorCode::DesktopUnavailable => "The desktop connection is unavailable.",
            ErrorCode::ResultUnknown => "The authoritative result is unknown; reconcile before retrying.",
        };
        Self { code, message: message.into() }
    }
}

impl std::fmt::Display for ProtocolError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result { formatter.write_str(&self.message) }
}
impl std::error::Error for ProtocolError {}
pub type Check<T = ()> = Result<T, ProtocolError>;

macro_rules! wire {
    ($name:ident { $($field:ident : $kind:ty),* $(,)? }) => {
        #[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
        #[serde(rename_all = "camelCase", deny_unknown_fields)]
        pub struct $name { $(pub $field: $kind),* }
    };
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(tag = "kind", rename_all = "kebab-case", rename_all_fields = "camelCase", deny_unknown_fields)]
pub enum Target {
    BotThread { bot_id: String, thread_id: String },
    GroupThread { group_id: String, thread_id: String, #[serde(skip_serializing_if = "Option::is_none")] speaker_bot_id: Option<String> },
    Mission { mission_id: String, #[serde(skip_serializing_if = "Option::is_none")] run_id: Option<String> },
    Herdr { session_id: String, #[serde(skip_serializing_if = "Option::is_none")] execution_id: Option<String> },
    Routine { routine_id: String, #[serde(skip_serializing_if = "Option::is_none")] run_id: Option<String> },
    Task { board_id: String, task_id: String },
    Inbox { row_id: String, #[serde(skip_serializing_if = "Option::is_none")] bot_id: Option<String>, #[serde(skip_serializing_if = "Option::is_none")] thread_id: Option<String> },
}

impl Target {
    pub fn source(&self) -> &'static str {
        match self { Self::BotThread { .. } => "bot", Self::GroupThread { .. } => "group", Self::Mission { .. } => "mission", Self::Herdr { .. } => "herdr", Self::Routine { .. } => "routine", Self::Task { .. } => "task", Self::Inbox { .. } => "inbox" }
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Execution {
    #[serde(skip_serializing_if = "Option::is_none")] pub turn_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")] pub run_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")] pub revision: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")] pub execution_token: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Preconditions {
    #[serde(skip_serializing_if = "Option::is_none")] pub expected_execution: Option<Execution>,
    #[serde(skip_serializing_if = "Option::is_none")] pub expected_revision: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")] pub request_id: Option<String>,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "kebab-case")]
pub enum DomainState { Ready, Loading, Empty, Forbidden, Unsupported, Error, Stale }

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Domain<T> {
    pub state: DomainState,
    pub items: Vec<T>,
    #[serde(skip_serializing_if = "Option::is_none")] pub truncated: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")] pub total_count: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")] pub message: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")] pub error: Option<ProtocolError>,
}

impl<T> Domain<T> {
    pub fn empty() -> Self { Self { state: DomainState::Empty, items: vec![], truncated: None, total_count: None, message: None, error: None } }
    pub fn ready(items: Vec<T>) -> Self {
        let total_count = items.len() as u64;
        if items.is_empty() { Self::empty() } else { Self { state: DomainState::Ready, items, truncated: Some(false), total_count: Some(total_count), message: None, error: None } }
    }
}

wire!(WorkItem { target: Target, source: String, title: String, raw_status: String, display_status: String, summary: String, started_at: Option<String>, updated_at: String, execution: Execution, capabilities: Vec<String> });
wire!(PendingRequest { request_id: Option<String>, approval_id: Option<String>, revision: Option<u64>, execution_token: Option<String>, state: String, authoritative: bool });
wire!(AnswerOption { id: String, label: String });
wire!(Answer { format: String, options: Option<Vec<AnswerOption>>, max_characters: u64 });
wire!(NeedsYouItem { id: String, source: String, target: Target, kind: String, title: String, summary: String, created_at: String, expires_at: Option<String>, request: PendingRequest, actions: Vec<String>, answer: Option<Answer> });
wire!(RoutineItem { target: Target, source: String, title: String, summary: String, enabled: bool, revision: u64, next_run_at: Option<String>, updated_at: String, execution: Execution, capabilities: Vec<String> });
wire!(TaskItem { target: Target, source: String, title: String, summary: String, status: String, revision: u64, item_id: Option<String>, updated_at: String, capabilities: Vec<String> });
wire!(MusicItem { source: String, revision: u64, title: String, artist: Option<String>, playback: String, position_seconds: f64, duration_seconds: Option<f64>, volume: f64, confirmed: bool, lyric: Option<String>, updated_at: String, controls: Vec<String> });
wire!(FileItem { r#ref: String, title: String, media_type: String, size_bytes: u64, updated_at: String, expires_at: Option<String>, target: Option<Target> });
wire!(UsageItem { source: String, label: String, used: f64, limit: Option<f64>, unit: String, currency: Option<String>, observed_at: String });
wire!(NotificationItem { id: String, title: String, summary: String, created_at: String, read: bool, target: Option<Target> });
wire!(FocusItem { session_id: String, item_id: String, revision: u64, title: String, status: String, duration_seconds: u64, remaining_seconds: u64, updated_at: String, target: Option<Target> });
wire!(TodoItem { item_id: String, revision: u64, title: String, completed: bool, created_at: String, updated_at: String, target: Option<Target> });
wire!(CalendarItem { uid: String, source: String, title: String, starts_at: String, ends_at: String });
wire!(DeviceSummary { observed_at: String, battery_percent: Option<f64>, charging: Option<bool>, cpu_percent: Option<f64>, memory_used_bytes: Option<u64>, memory_total_bytes: Option<u64> });
wire!(SourceState { source: String, state: DomainState, observed_at: String, error: Option<ProtocolError> });
wire!(Connection { state: String, workspace_id: String, generation: u64, sequence: u64, observed_at: String, label: String, sources: Vec<SourceState> });
wire!(Counts { root_work_count: u64, running_execution_count: u64, needs_decision_count: u64, unread_result_count: u64 });
wire!(Snapshot { connection: Connection, capabilities: Vec<String>, counts: Counts, work: Domain<WorkItem>, needs_you: Domain<NeedsYouItem>, routines: Domain<RoutineItem>, tasks: Domain<TaskItem>, music: Domain<MusicItem>, files: Domain<FileItem>, usage: Domain<UsageItem>, notifications: Domain<NotificationItem>, focus: Domain<FocusItem> });
wire!(BuildIdentity { name: String, version: String, revision: String, target: Option<String> });
wire!(Hello { protocol: u64, id: String, build: BuildIdentity, capabilities: Vec<String> });
wire!(Ready { protocol: u64, id: String, reply_to: String, build: BuildIdentity, capabilities: Vec<String> });
wire!(WorkspaceReset { protocol: u64, id: String, workspace_id: String, generation: u64, sequence: u64, reason: String, at: String });
wire!(WorkspaceSnapshot { protocol: u64, id: String, workspace_id: String, generation: u64, sequence: u64, snapshot: Snapshot });
wire!(MusicControl { operation: String, value: Option<f64> });

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ActionRequest {
    pub protocol: u64, pub id: String, pub workspace_id: String, pub generation: u64, pub sequence: u64,
    pub action_id: String, pub target: Target, pub preconditions: Preconditions, pub operation: String,
    #[serde(skip_serializing_if = "Option::is_none")] pub approval_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")] pub decision: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")] pub answer: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")] pub request_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")] pub text: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")] pub mode: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")] pub attachments: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")] pub source: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")] pub control: Option<MusicControl>,
    #[serde(skip_serializing_if = "Option::is_none")] pub command: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")] pub session_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")] pub duration_seconds: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")] pub item_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")] pub refs: Option<Vec<String>>,
}

wire!(Receipt { receipt_id: String, item_id: String, revision: u64, at: String });
wire!(ActionResult { protocol: u64, id: String, workspace_id: String, generation: u64, sequence: u64, action_id: String, status: String, result_ref: Option<String>, message: Option<String>, retryable: Option<bool>, receipt: Option<Receipt>, error: Option<ProtocolError> });

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct LocalRequest {
    pub protocol: u64, pub id: String, pub workspace_id: String, pub generation: u64, pub sequence: u64,
    pub request_id: String, pub operation: String,
    #[serde(skip_serializing_if = "Option::is_none")] pub title: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")] pub target: Option<Target>,
    #[serde(skip_serializing_if = "Option::is_none")] pub item_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")] pub expected_revision: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")] pub from: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")] pub to: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")] pub duration_seconds: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")] pub session_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(tag = "status", rename_all = "lowercase", deny_unknown_fields)]
pub enum LocalOutcome { Completed { data: Value }, Failed { error: ProtocolError }, Rejected { error: ProtocolError }, Unknown { error: ProtocolError } }
wire!(LocalResult { protocol: u64, id: String, workspace_id: String, generation: u64, sequence: u64, request_id: String, operation: String, outcome: LocalOutcome });
wire!(NativeEventData { kind: String, event_id: String, at: String, session_id: String, item_id: String, target: Option<Target> });
wire!(NativeEvent { protocol: u64, id: String, workspace_id: String, generation: u64, sequence: u64, event: NativeEventData });
wire!(Ping { protocol: u64, id: String, at: String });
wire!(Pong { protocol: u64, id: String, reply_to: String, at: String });
wire!(Shutdown { protocol: u64, id: String, reason: String });
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct WriteData<T> { pub item: T, pub receipt: Receipt }

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(tag = "type")]
pub enum Message {
    #[serde(rename = "hello")] Hello(Hello),
    #[serde(rename = "ready")] Ready(Ready),
    #[serde(rename = "workspace.reset")] Reset(WorkspaceReset),
    #[serde(rename = "workspace.snapshot")] Snapshot(WorkspaceSnapshot),
    #[serde(rename = "action.request")] ActionRequest(ActionRequest),
    #[serde(rename = "action.result")] ActionResult(ActionResult),
    #[serde(rename = "local.request")] LocalRequest(LocalRequest),
    #[serde(rename = "local.result")] LocalResult(LocalResult),
    #[serde(rename = "native.event")] NativeEvent(NativeEvent),
    #[serde(rename = "ping")] Ping(Ping),
    #[serde(rename = "pong")] Pong(Pong),
    #[serde(rename = "shutdown")] Shutdown(Shutdown),
}

fn ensure(condition: bool) -> Check { if condition { Ok(()) } else { Err(ProtocolError::new(ErrorCode::InvalidSchema)) } }
fn text(value: &str, max: usize, nonempty: bool) -> Check { let length = value.chars().count(); ensure(length <= max && (!nonempty || length > 0)) }
fn title(value: &str) -> Check { text(value, MAX_TITLE, true) }
fn preview(value: &str) -> Check { text(value, MAX_PREVIEW, false) }
fn input(value: &str) -> Check { text(value, MAX_INPUT, true) }
fn identifier(value: &str) -> Check { text(value, 200, true)?; ensure(!value.chars().any(|character| character.is_whitespace() || character <= '\u{1f}' || character == '\u{7f}' || character == '\u{feff}')) }
fn opaque(value: &str) -> Check { ensure(!value.is_empty() && value.len() <= 200 && value.as_bytes()[0].is_ascii_alphanumeric() && value.bytes().all(|byte| byte.is_ascii_alphanumeric() || b"._:-".contains(&byte))) }
fn integer(value: u64) -> Check { ensure(value <= MAX_SAFE_INTEGER) }
pub fn instant_value(value: &str) -> Check<i64> {
    let parsed = chrono::DateTime::parse_from_rfc3339(value).map_err(|_| ProtocolError::new(ErrorCode::InvalidSchema))?;
    ensure(value.len() >= 20 && value.as_bytes().get(10) == Some(&b'T') && (value.ends_with('Z') || value.as_bytes().get(value.len().saturating_sub(6)) == Some(&b'+') || value.as_bytes().get(value.len().saturating_sub(6)) == Some(&b'-')))?;
    Ok(parsed.timestamp_millis())
}
fn instant(value: &str) -> Check { instant_value(value).map(|_| ()) }
fn optional<T>(value: &Option<T>, validate: impl FnOnce(&T) -> Check) -> Check { if let Some(value) = value { validate(value)?; } Ok(()) }
fn one_of(value: &str, values: &[&str]) -> Check { ensure(values.contains(&value)) }
fn unique_strings(values: &[String], allowed: &[&str]) -> Check {
    ensure(values.len() <= MAX_LIST)?;
    let mut seen = HashSet::new();
    for value in values { one_of(value, allowed)?; ensure(seen.insert(value))?; }
    Ok(())
}
fn capabilities(values: &[String]) -> Check {
    let mut allowed = ACTION_OPERATIONS.to_vec(); allowed.extend_from_slice(LOCAL_OPERATIONS); allowed.extend(["workspace.snapshot", "native.event"]);
    unique_strings(values, &allowed)
}
fn validate_error(error: &ProtocolError) -> Check { preview(&error.message) }
fn validate_execution(execution: &Execution, expected: bool) -> Check {
    optional(&execution.turn_id, |value| identifier(value))?; optional(&execution.run_id, |value| identifier(value))?;
    optional(&execution.execution_token, |value| opaque(value))?; optional(&execution.revision, |value| integer(*value))?;
    ensure(!expected || execution.turn_id.is_some() || execution.run_id.is_some() || execution.execution_token.is_some())
}
fn validate_target(target: &Target) -> Check {
    let value = serde_json::to_value(target).map_err(|_| ProtocolError::new(ErrorCode::InvalidSchema))?;
    for (key, entry) in value.as_object().ok_or_else(|| ProtocolError::new(ErrorCode::InvalidSchema))? {
        if key != "kind" { identifier(entry.as_str().ok_or_else(|| ProtocolError::new(ErrorCode::InvalidSchema))?)?; }
    }
    Ok(())
}
fn validate_domain<T>(domain: &Domain<T>, limit: usize, validate: impl Fn(&T) -> Check) -> Check {
    ensure(domain.items.len() <= limit)?;
    match domain.state {
        DomainState::Ready | DomainState::Stale => {
            ensure(domain.truncated.is_some() && domain.error.is_none() && (domain.state != DomainState::Ready || (!domain.items.is_empty() && domain.message.is_none())))?;
            if let Some(count) = domain.total_count { integer(count)?; ensure(count >= domain.items.len() as u64 && domain.truncated == Some(count > domain.items.len() as u64))?; }
        }
        _ => {
            ensure(domain.items.is_empty() && domain.truncated.is_none() && domain.total_count.is_none())?;
            ensure((domain.state == DomainState::Error) == domain.error.is_some())?;
            if matches!(domain.state, DomainState::Empty | DomainState::Loading | DomainState::Error) { ensure(domain.message.is_none())?; }
        }
    }
    optional(&domain.message, |value| preview(value))?; optional(&domain.error, validate_error)?;
    for item in &domain.items { validate(item)?; }
    Ok(())
}
fn common_item(target: &Target, item_title: &str, summary: &str, updated_at: &str, action_capabilities: &[String]) -> Check {
    validate_target(target)?; title(item_title)?; preview(summary)?; instant(updated_at)?; unique_strings(action_capabilities, ACTION_OPERATIONS)
}
fn validate_work(item: &WorkItem) -> Check {
    common_item(&item.target, &item.title, &item.summary, &item.updated_at, &item.capabilities)?;
    ensure(item.source == item.target.source())?; title(&item.raw_status)?;
    one_of(&item.display_status, &["idle", "queued", "running", "waiting", "completed", "failed", "cancelled", "unknown"])?;
    optional(&item.started_at, |value| instant(value))?; validate_execution(&item.execution, false)?;
    ensure(!matches!(item.target, Target::Herdr { .. }) || item.execution.execution_token.is_some() || item.capabilities.iter().all(|value| value == "open"))
}
fn validate_needs(item: &NeedsYouItem) -> Check {
    identifier(&item.id)?; one_of(&item.source, SOURCES)?; validate_target(&item.target)?; title(&item.title)?; preview(&item.summary)?;
    instant(&item.created_at)?; optional(&item.expires_at, |value| instant(value))?;
    one_of(&item.kind, &["approval", "question", "sign-in", "secret", "complex-review"])?; unique_strings(&item.actions, ACTION_OPERATIONS)?;
    let pending = &item.request;
    ensure(pending.state == "pending" && pending.authoritative && (pending.request_id.is_some() || pending.approval_id.is_some()))?;
    optional(&pending.request_id, |value| identifier(value))?; optional(&pending.approval_id, |value| identifier(value))?;
    optional(&pending.execution_token, |value| opaque(value))?; optional(&pending.revision, |value| integer(*value))?;
    ensure(!["sign-in", "secret", "complex-review"].contains(&item.kind.as_str()) || (item.actions.iter().all(|value| value == "open") && item.answer.is_none()))?;
    ensure(!item.actions.iter().any(|value| value == "resolve") || (pending.approval_id.is_some() && pending.revision.is_some()))?;
    ensure(!item.actions.iter().any(|value| value == "submit-input") || (pending.request_id.is_some() && pending.revision.is_some()))?;
    if let Some(answer) = &item.answer {
        one_of(&answer.format, &["text", "single-choice", "multiple-choice"])?; ensure(answer.max_characters <= MAX_INPUT as u64)?;
        if let Some(options) = &answer.options { ensure(options.len() <= MAX_LIST)?; for option in options { identifier(&option.id)?; title(&option.label)?; } }
    }
    Ok(())
}
fn validate_routine(item: &RoutineItem) -> Check {
    common_item(&item.target, &item.title, &item.summary, &item.updated_at, &item.capabilities)?;
    ensure(matches!(item.target, Target::Routine { .. }) && item.source == "routine")?; integer(item.revision)?;
    optional(&item.next_run_at, |value| instant(value))?; validate_execution(&item.execution, false)
}
fn validate_task(item: &TaskItem) -> Check {
    common_item(&item.target, &item.title, &item.summary, &item.updated_at, &item.capabilities)?;
    ensure(matches!(item.target, Target::Task { .. }))?; one_of(&item.source, &["task", "todo"])?;
    one_of(&item.status, &["open", "in-progress", "completed", "cancelled"])?; integer(item.revision)?;
    optional(&item.item_id, |value| identifier(value))?;
    ensure(item.source != "todo" || matches!(&item.target, Target::Task { task_id, .. } if Some(task_id) == item.item_id.as_ref()))
}
fn nonnegative(value: f64) -> Check { ensure(value.is_finite() && value >= 0.0) }
fn validate_music(item: &MusicItem) -> Check {
    one_of(&item.source, &["eacbot", "system"])?; integer(item.revision)?; title(&item.title)?; optional(&item.artist, |value| title(value))?;
    one_of(&item.playback, &["playing", "paused", "stopped", "unknown"])?; nonnegative(item.position_seconds)?;
    optional(&item.duration_seconds, |value| nonnegative(*value))?; ensure(item.volume.is_finite() && (0.0..=1.0).contains(&item.volume))?;
    optional(&item.lyric, |value| preview(value))?; instant(&item.updated_at)?; unique_strings(&item.controls, &["play", "pause", "toggle", "next", "previous", "seek", "volume"])
}
pub fn validate_file(item: &FileItem) -> Check {
    opaque(&item.r#ref)?; title(&item.title)?; integer(item.size_bytes)?; instant(&item.updated_at)?;
    optional(&item.expires_at, |value| instant(value))?; optional(&item.target, validate_target)?;
    let parts: Vec<_> = item.media_type.split('/').collect();
    ensure(item.media_type.len() <= 120 && parts.len() == 2 && parts.iter().all(|part| !part.is_empty() && part.bytes().all(|byte| byte.is_ascii_alphanumeric() || b"!#$&^_.+-".contains(&byte))))
}
fn validate_usage(item: &UsageItem) -> Check {
    one_of(&item.source, SOURCES)?; title(&item.label)?; nonnegative(item.used)?; optional(&item.limit, |value| nonnegative(*value))?;
    one_of(&item.unit, &["tokens", "requests", "seconds", "bytes", "currency"])?;
    optional(&item.currency, |value| ensure(value.len() == 3 && value.bytes().all(|byte| byte.is_ascii_uppercase())))?; instant(&item.observed_at)
}
fn validate_notification(item: &NotificationItem) -> Check { identifier(&item.id)?; title(&item.title)?; preview(&item.summary)?; instant(&item.created_at)?; optional(&item.target, validate_target) }
pub fn validate_focus(item: &FocusItem) -> Check {
    identifier(&item.session_id)?; identifier(&item.item_id)?; integer(item.revision)?; title(&item.title)?;
    one_of(&item.status, &["idle", "running", "paused", "completed"])?;
    ensure(item.duration_seconds <= 86_400 && item.remaining_seconds <= item.duration_seconds)?; instant(&item.updated_at)?; optional(&item.target, validate_target)
}
pub fn validate_todo(item: &TodoItem) -> Check { identifier(&item.item_id)?; integer(item.revision)?; title(&item.title)?; instant(&item.created_at)?; instant(&item.updated_at)?; optional(&item.target, validate_target) }
fn validate_calendar(item: &CalendarItem) -> Check { identifier(&item.uid)?; identifier(&item.source)?; title(&item.title)?; instant(&item.starts_at)?; instant(&item.ends_at) }
fn validate_device(item: &DeviceSummary) -> Check {
    instant(&item.observed_at)?; optional(&item.battery_percent, |value| ensure(value.is_finite() && (0.0..=100.0).contains(value)))?;
    optional(&item.cpu_percent, |value| ensure(value.is_finite() && (0.0..=100.0).contains(value)))?;
    optional(&item.memory_used_bytes, |value| integer(*value))?; optional(&item.memory_total_bytes, |value| integer(*value))
}
fn unique_keys<T>(items: &[T], key: impl Fn(&T) -> String) -> Check { let mut seen = HashSet::new(); ensure(items.iter().all(|item| seen.insert(key(item)))) }
fn target_key(target: &Target) -> String { serde_json::to_string(target).unwrap_or_default() }
pub fn validate_snapshot(snapshot: &Snapshot) -> Check {
    let connection = &snapshot.connection;
    one_of(&connection.state, &["binding", "ready", "offline", "needs-auth", "stale"])?;
    identifier(&connection.workspace_id)?; integer(connection.generation)?; integer(connection.sequence)?; instant(&connection.observed_at)?; title(&connection.label)?;
    ensure(connection.sources.len() <= MAX_LIST)?; unique_keys(&connection.sources, |item| item.source.clone())?;
    for source in &connection.sources { one_of(&source.source, SOURCES)?; instant(&source.observed_at)?; optional(&source.error, validate_error)?; ensure(source.state != DomainState::Error || source.error.is_some())?; }
    capabilities(&snapshot.capabilities)?;
    for count in [snapshot.counts.root_work_count, snapshot.counts.running_execution_count, snapshot.counts.needs_decision_count, snapshot.counts.unread_result_count] { integer(count)?; }
    validate_domain(&snapshot.work, MAX_LIST, validate_work)?; validate_domain(&snapshot.needs_you, MAX_LIST, validate_needs)?;
    validate_domain(&snapshot.routines, MAX_LIST, validate_routine)?; validate_domain(&snapshot.tasks, MAX_LIST, validate_task)?;
    validate_domain(&snapshot.music, 2, validate_music)?; validate_domain(&snapshot.files, MAX_LIST, validate_file)?;
    validate_domain(&snapshot.usage, MAX_LIST, validate_usage)?; validate_domain(&snapshot.notifications, MAX_LIST, validate_notification)?; validate_domain(&snapshot.focus, 1, validate_focus)?;
    unique_keys(&snapshot.work.items, |item| target_key(&item.target))?; unique_keys(&snapshot.routines.items, |item| target_key(&item.target))?;
    unique_keys(&snapshot.tasks.items, |item| target_key(&item.target))?; unique_keys(&snapshot.needs_you.items, |item| item.id.clone())?;
    unique_keys(&snapshot.files.items, |item| item.r#ref.clone())?; unique_keys(&snapshot.notifications.items, |item| item.id.clone())?; unique_keys(&snapshot.music.items, |item| item.source.clone())
}
fn validate_build(build: &BuildIdentity) -> Check {
    one_of(&build.name, &["eacbot", "daozai"])?; opaque(&build.revision)?;
    ensure(!build.version.is_empty() && build.version.len() <= 64 && build.version.as_bytes()[0].is_ascii_alphanumeric() && build.version.bytes().all(|byte| byte.is_ascii_alphanumeric() || b".+_-".contains(&byte)))?;
    optional(&build.target, |value| ensure(!value.is_empty() && value.len() <= 100 && value.bytes().all(|byte| byte.is_ascii_alphanumeric() || b"_-".contains(&byte))))
}
fn validate_scope(workspace: &str, generation: u64, sequence: u64) -> Check { identifier(workspace)?; integer(generation)?; integer(sequence) }
fn allowed_fields<T: Serialize>(value: &T, common: &[&str], specific: &[&str]) -> Check {
    let value = serde_json::to_value(value).map_err(|_| ProtocolError::new(ErrorCode::InvalidSchema))?;
    ensure(value.as_object().map(|object| object.keys().all(|key| common.contains(&key.as_str()) || specific.contains(&key.as_str()))).unwrap_or(false))
}
fn required_string(value: &Option<String>, validate: impl FnOnce(&str) -> Check) -> Check { validate(value.as_deref().ok_or_else(|| ProtocolError::new(ErrorCode::InvalidSchema))?) }
pub fn validate_action(action: &ActionRequest) -> Check {
    validate_scope(&action.workspace_id, action.generation, action.sequence)?; identifier(&action.action_id)?; validate_target(&action.target)?;
    optional(&action.preconditions.expected_execution, |value| validate_execution(value, true))?;
    optional(&action.preconditions.expected_revision, |value| integer(*value))?; optional(&action.preconditions.request_id, |value| identifier(value))?;
    let pinned = action.preconditions.expected_execution.is_some() || action.preconditions.expected_revision.is_some();
    let fields: &[&str] = match action.operation.as_str() {
        "open" => &[],
        "stop" | "cancel" => { ensure(action.preconditions.expected_execution.is_some())?; &[] }
        "continue" => { ensure(pinned)?; &[] }
        "resolve" => {
            ensure(action.preconditions.expected_revision.is_some())?; required_string(&action.approval_id, identifier)?;
            required_string(&action.decision, |value| one_of(value, &["allow-once", "deny", "answer"]))?;
            ensure((action.decision.as_deref() == Some("answer")) == action.answer.is_some())?; optional(&action.answer, |value| input(value))?;
            &["approvalId", "decision", "answer"]
        }
        "submit-input" => { ensure(action.preconditions.expected_revision.is_some())?; required_string(&action.request_id, identifier)?; required_string(&action.text, input)?; &["requestId", "text"] }
        "quick-ask" => {
            required_string(&action.mode, |value| one_of(value, &["new", "continue", "queue"]))?; required_string(&action.text, input)?;
            ensure(action.mode.as_deref() != Some("continue") || pinned)?;
            if let Some(refs) = &action.attachments { ensure(refs.len() <= MAX_LIST)?; for reference in refs { opaque(reference)?; } }
            &["mode", "text", "attachments"]
        }
        "music-control" => {
            ensure(action.preconditions.expected_revision.is_some())?; required_string(&action.source, |value| one_of(value, &["eacbot", "system"]))?;
            let control = action.control.as_ref().ok_or_else(|| ProtocolError::new(ErrorCode::InvalidSchema))?;
            one_of(&control.operation, &["play", "pause", "toggle", "next", "previous", "seek", "volume"])?;
            ensure(matches!(control.operation.as_str(), "seek" | "volume") == control.value.is_some())?;
            if let Some(value) = control.value { nonnegative(value)?; ensure(control.operation != "volume" || value <= 1.0)?; }
            &["source", "control"]
        }
        "focus" => {
            required_string(&action.command, |value| one_of(value, &["start", "pause", "reset", "status"]))?;
            ensure(action.command.as_deref() == Some("status") || action.preconditions.expected_revision.is_some())?;
            ensure((action.command.as_deref() == Some("start")) == action.duration_seconds.is_some())?;
            optional(&action.duration_seconds, |value| ensure((1..=86_400).contains(value)))?; optional(&action.session_id, |value| identifier(value))?;
            ensure(!matches!(action.command.as_deref(), Some("pause" | "reset")) || action.session_id.is_some())?;
            &["command", "sessionId", "durationSeconds"]
        }
        "todo" => {
            required_string(&action.command, |value| one_of(value, &["add", "complete", "list"]))?;
            ensure((action.command.as_deref() == Some("add")) == action.text.is_some())?; optional(&action.text, |value| title(value))?;
            ensure((action.command.as_deref() == Some("complete")) == action.item_id.is_some())?; optional(&action.item_id, |value| identifier(value))?;
            ensure(action.command.as_deref() != Some("complete") || action.preconditions.expected_revision.is_some())?;
            &["command", "text", "itemId"]
        }
        "file-handoff" => {
            let refs = action.refs.as_ref().ok_or_else(|| ProtocolError::new(ErrorCode::InvalidSchema))?;
            ensure(!refs.is_empty() && refs.len() <= MAX_LIST)?; for reference in refs { opaque(reference)?; } &["refs"]
        }
        _ => return Err(ProtocolError::new(ErrorCode::InvalidSchema)),
    };
    allowed_fields(action, &["protocol", "id", "workspaceId", "generation", "sequence", "actionId", "target", "preconditions", "operation"], fields)
}
pub fn validate_receipt(receipt: &Receipt) -> Check { identifier(&receipt.receipt_id)?; identifier(&receipt.item_id)?; integer(receipt.revision)?; instant(&receipt.at) }
pub fn validate_action_result(result: &ActionResult) -> Check {
    validate_scope(&result.workspace_id, result.generation, result.sequence)?; identifier(&result.action_id)?;
    one_of(&result.status, &["accepted", "queued", "completed", "failed", "unknown", "rejected"])?;
    optional(&result.result_ref, |value| opaque(value))?; optional(&result.message, |value| preview(value))?;
    optional(&result.receipt, validate_receipt)?; optional(&result.error, validate_error)?;
    ensure(!["failed", "unknown", "rejected"].contains(&result.status.as_str()) || result.error.is_some())?;
    ensure(result.status != "unknown" || (result.retryable == Some(false) && result.error.as_ref().map(|error| error.code) == Some(ErrorCode::ResultUnknown)))
}
pub fn validate_local_request(request: &LocalRequest) -> Check {
    validate_scope(&request.workspace_id, request.generation, request.sequence)?; identifier(&request.request_id)?;
    let fields: &[&str] = match request.operation.as_str() {
        "todo.list" | "focus.status" | "device.summary" | "shelf.list-shared" => &[],
        "todo.add" => { required_string(&request.title, title)?; optional(&request.target, validate_target)?; &["title", "target"] }
        "todo.complete" => { required_string(&request.item_id, identifier)?; ensure(request.expected_revision.is_some())?; &["itemId", "expectedRevision"] }
        "calendar.list" => {
            let from = request.from.as_deref().ok_or_else(|| ProtocolError::new(ErrorCode::InvalidSchema))?;
            let to = request.to.as_deref().ok_or_else(|| ProtocolError::new(ErrorCode::InvalidSchema))?;
            ensure(instant_value(from)? <= instant_value(to)?)?; &["from", "to"]
        }
        "focus.start" => {
            ensure(request.expected_revision.is_some())?; required_string(&request.title, title)?;
            ensure(request.duration_seconds.map(|value| (1..=86_400).contains(&value)).unwrap_or(false))?;
            optional(&request.target, validate_target)?; &["expectedRevision", "title", "durationSeconds", "target"]
        }
        "focus.pause" | "focus.reset" => { ensure(request.expected_revision.is_some())?; required_string(&request.session_id, identifier)?; &["sessionId", "expectedRevision"] }
        _ => return Err(ProtocolError::new(ErrorCode::InvalidSchema)),
    };
    optional(&request.expected_revision, |value| integer(*value))?;
    allowed_fields(request, &["protocol", "id", "workspaceId", "generation", "sequence", "requestId", "operation"], fields)
}
fn decode_data<T: serde::de::DeserializeOwned>(value: &Value) -> Check<T> { serde_json::from_value(value.clone()).map_err(|_| ProtocolError::new(ErrorCode::InvalidSchema)) }
pub fn validate_local_result(result: &LocalResult) -> Check {
    validate_scope(&result.workspace_id, result.generation, result.sequence)?; identifier(&result.request_id)?; one_of(&result.operation, LOCAL_OPERATIONS)?;
    match &result.outcome {
        LocalOutcome::Unknown { error } => { validate_error(error)?; ensure(error.code == ErrorCode::ResultUnknown) }
        LocalOutcome::Failed { error } | LocalOutcome::Rejected { error } => validate_error(error),
        LocalOutcome::Completed { data } => match result.operation.as_str() {
            "todo.list" => validate_domain(&decode_data::<Domain<TodoItem>>(data)?, MAX_LIST, validate_todo),
            "calendar.list" => validate_domain(&decode_data::<Domain<CalendarItem>>(data)?, MAX_LIST, validate_calendar),
            "focus.status" => validate_domain(&decode_data::<Domain<FocusItem>>(data)?, 1, validate_focus),
            "device.summary" => validate_domain(&decode_data::<Domain<DeviceSummary>>(data)?, 1, validate_device),
            "shelf.list-shared" => validate_domain(&decode_data::<Domain<FileItem>>(data)?, MAX_LIST, validate_file),
            "todo.add" | "todo.complete" => {
                let write: WriteData<TodoItem> = decode_data(data)?; validate_todo(&write.item)?; validate_receipt(&write.receipt)?;
                ensure(write.item.item_id == write.receipt.item_id && write.item.revision == write.receipt.revision)
            }
            _ => {
                let write: WriteData<FocusItem> = decode_data(data)?; validate_focus(&write.item)?; validate_receipt(&write.receipt)?;
                ensure(write.item.item_id == write.receipt.item_id && write.item.revision == write.receipt.revision)
            }
        },
    }
}
pub fn validate_native_event(event: &NativeEvent) -> Check {
    validate_scope(&event.workspace_id, event.generation, event.sequence)?; one_of(&event.event.kind, &["focus.completed", "todo.completed"])?;
    identifier(&event.event.event_id)?; identifier(&event.event.session_id)?; identifier(&event.event.item_id)?; instant(&event.event.at)?; optional(&event.event.target, validate_target)
}

impl Message {
    pub fn scope(&self) -> Option<(&str, u64, u64)> {
        match self {
            Self::Reset(value) => Some((&value.workspace_id, value.generation, value.sequence)),
            Self::Snapshot(value) => Some((&value.workspace_id, value.generation, value.sequence)),
            Self::ActionRequest(value) => Some((&value.workspace_id, value.generation, value.sequence)),
            Self::ActionResult(value) => Some((&value.workspace_id, value.generation, value.sequence)),
            Self::LocalRequest(value) => Some((&value.workspace_id, value.generation, value.sequence)),
            Self::LocalResult(value) => Some((&value.workspace_id, value.generation, value.sequence)),
            Self::NativeEvent(value) => Some((&value.workspace_id, value.generation, value.sequence)),
            _ => None,
        }
    }
    pub fn validate(&self) -> Check {
        let value = serde_json::to_value(self).map_err(|_| ProtocolError::new(ErrorCode::InvalidSchema))?;
        ensure(value.get("protocol").and_then(Value::as_u64) == Some(DAOZAI_PROTOCOL))?;
        identifier(value.get("id").and_then(Value::as_str).ok_or_else(|| ProtocolError::new(ErrorCode::InvalidSchema))?)?;
        match self {
            Self::Hello(value) => { validate_build(&value.build)?; capabilities(&value.capabilities) }
            Self::Ready(value) => { identifier(&value.reply_to)?; validate_build(&value.build)?; capabilities(&value.capabilities) }
            Self::Reset(value) => { validate_scope(&value.workspace_id, value.generation, value.sequence)?; ensure(value.sequence == 0)?; one_of(&value.reason, &["switched", "disconnected", "signed-out", "disabled", "rebind"])?; instant(&value.at) }
            Self::Snapshot(value) => {
                validate_scope(&value.workspace_id, value.generation, value.sequence)?; ensure(value.sequence >= 1)?;
                let connection = &value.snapshot.connection;
                ensure(value.workspace_id == connection.workspace_id && value.generation == connection.generation && value.sequence == connection.sequence)?;
                validate_snapshot(&value.snapshot)
            }
            Self::ActionRequest(value) => validate_action(value), Self::ActionResult(value) => validate_action_result(value),
            Self::LocalRequest(value) => validate_local_request(value), Self::LocalResult(value) => validate_local_result(value), Self::NativeEvent(value) => validate_native_event(value),
            Self::Ping(value) => instant(&value.at), Self::Pong(value) => { identifier(&value.reply_to)?; instant(&value.at) }
            Self::Shutdown(value) => one_of(&value.reason, &["quit", "disabled", "upgrade", "incompatible", "host-unavailable"]),
        }
    }
}

fn omit_nulls(value: &mut Value) {
    match value {
        Value::Object(object) => { object.retain(|_, value| !value.is_null()); for value in object.values_mut() { omit_nulls(value); } }
        Value::Array(items) => for value in items { omit_nulls(value); },
        _ => (),
    }
}
fn has_null(value: &Value) -> bool { match value { Value::Null => true, Value::Object(object) => object.values().any(has_null), Value::Array(items) => items.iter().any(has_null), _ => false } }

pub fn parse_frame(frame: &[u8]) -> Check<Message> {
    if frame.len() > MAX_FRAME { return Err(ProtocolError::new(ErrorCode::FrameTooLarge)); }
    if frame.starts_with(&[0xef, 0xbb, 0xbf]) { return Err(ProtocolError::new(ErrorCode::InvalidJson)); }
    let decoded = std::str::from_utf8(frame).map_err(|_| ProtocolError::new(ErrorCode::InvalidJson))?;
    let value: Value = serde_json::from_str(decoded).map_err(|_| ProtocolError::new(ErrorCode::InvalidJson))?;
    let object = value.as_object().ok_or_else(|| ProtocolError::new(ErrorCode::InvalidSchema))?;
    let version = object.get("protocol").and_then(Value::as_f64).ok_or_else(|| ProtocolError::new(ErrorCode::InvalidSchema))?;
    let kind = object.get("type").and_then(Value::as_str).ok_or_else(|| ProtocolError::new(ErrorCode::InvalidSchema))?;
    if version != DAOZAI_PROTOCOL as f64 { return Err(ProtocolError::new(ErrorCode::UnknownProtocol)); }
    if !["hello", "ready", "workspace.reset", "workspace.snapshot", "action.request", "action.result", "local.request", "local.result", "native.event", "ping", "pong", "shutdown"].contains(&kind) { return Err(ProtocolError::new(ErrorCode::UnknownType)); }
    ensure(!has_null(&value))?;
    let message: Message = serde_json::from_value(value).map_err(|_| ProtocolError::new(ErrorCode::InvalidSchema))?;
    message.validate()?;
    Ok(message)
}

pub fn encode_message(message: &Message) -> Check<String> {
    message.validate()?;
    let mut value = serde_json::to_value(message).map_err(|_| ProtocolError::new(ErrorCode::InvalidSchema))?;
    omit_nulls(&mut value);
    let encoded = serde_json::to_string(&value).map_err(|_| ProtocolError::new(ErrorCode::InvalidSchema))?;
    if encoded.len() > MAX_FRAME { return Err(ProtocolError::new(ErrorCode::FrameTooLarge)); }
    Ok(encoded)
}

pub fn truncate_text(value: &str, limit: usize) -> String { value.chars().take(limit).collect() }
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BoundedList<T> { pub items: Vec<T>, pub total_count: usize, pub truncated: bool }
pub fn bounded_list<T: Clone>(items: &[T], limit: usize) -> Check<BoundedList<T>> {
    ensure(limit <= MAX_LIST)?;
    Ok(BoundedList { items: items.iter().take(limit).cloned().collect(), total_count: items.len(), truncated: items.len() > limit })
}

pub fn duplicate_action(action: &ActionRequest, previous: &[ActionRequest]) -> Check<bool> {
    fn intent(action: &ActionRequest) -> Check<Value> {
        let mut value = serde_json::to_value(action).map_err(|_| ProtocolError::new(ErrorCode::InvalidSchema))?;
        if let Some(object) = value.as_object_mut() { object.remove("id"); object.remove("sequence"); }
        Ok(value)
    }
    let desired = intent(action)?; let mut replay = false;
    for prior in previous.iter().filter(|prior| prior.action_id == action.action_id) {
        if intent(prior)? != desired { return Err(ProtocolError::new(ErrorCode::DuplicateAction)); }
        replay = true;
    }
    Ok(replay)
}

fn matches_execution(expected: &Execution, actual: Option<&Execution>) -> bool {
    actual.map(|actual| expected.turn_id.as_ref().is_none_or(|value| Some(value) == actual.turn_id.as_ref())
        && expected.run_id.as_ref().is_none_or(|value| Some(value) == actual.run_id.as_ref())
        && expected.revision.is_none_or(|value| Some(value) == actual.revision)
        && expected.execution_token.as_ref().is_none_or(|value| Some(value) == actual.execution_token.as_ref())).unwrap_or(false)
}
fn refusal(code: ErrorCode) -> Check { Err(ProtocolError::new(code)) }

/// Projection checks never replace the source's atomic permission and execution checks.
pub fn action_preconditions(action: &ActionRequest, snapshot: &Snapshot) -> Check {
    validate_action(action)?;
    let connection = &snapshot.connection;
    if action.workspace_id != connection.workspace_id || action.generation != connection.generation { return refusal(ErrorCode::StaleGeneration); }
    if action.sequence > connection.sequence { return refusal(ErrorCode::PreconditionMismatch); }
    let work = snapshot.work.items.iter().find(|item| item.target == action.target);
    let routine = snapshot.routines.items.iter().find(|item| item.target == action.target);
    let task = snapshot.tasks.items.iter().find(|item| item.target == action.target);
    let decisions: Vec<_> = snapshot.needs_you.items.iter().filter(|item| item.target == action.target).collect();
    let referenced = snapshot.files.items.iter().any(|item| item.target.as_ref() == Some(&action.target)) || snapshot.notifications.items.iter().any(|item| item.target.as_ref() == Some(&action.target)) || snapshot.focus.items.iter().any(|item| item.target.as_ref() == Some(&action.target));
    if work.is_none() && routine.is_none() && task.is_none() && decisions.is_empty() && !referenced { return refusal(ErrorCode::PreconditionMismatch); }
    if !snapshot.capabilities.contains(&action.operation) { return refusal(ErrorCode::UnsupportedCapability); }
    let pending = decisions.iter().copied().find(|item| (action.operation == "resolve" && item.request.approval_id == action.approval_id) || (action.operation == "submit-input" && item.request.request_id == action.request_id));
    let pending_execution = pending.and_then(|item| item.request.execution_token.as_ref().map(|token| Execution { execution_token: Some(token.clone()), revision: item.request.revision, ..Execution::default() }));
    let execution = work.map(|item| &item.execution).or(routine.map(|item| &item.execution)).or(pending_execution.as_ref());
    if action.preconditions.expected_execution.as_ref().is_some_and(|expected| !matches_execution(expected, execution)) { return refusal(ErrorCode::PreconditionMismatch); }
    let mut revision = task.map(|item| item.revision).or(routine.map(|item| item.revision)).or(execution.and_then(|item| item.revision));
    if action.operation == "open" {
        revision = revision.or(decisions.first().and_then(|item| item.request.revision));
        return if action.preconditions.expected_revision.is_some_and(|value| Some(value) != revision) { refusal(ErrorCode::PreconditionMismatch) } else { Ok(()) };
    }
    if connection.state != "ready" { return refusal(ErrorCode::DesktopUnavailable); }
    if matches!(action.target, Target::Herdr { .. }) {
        let token = work.and_then(|item| item.execution.execution_token.as_ref());
        if token.is_none() { return refusal(ErrorCode::UnsupportedCapability); }
        if action.preconditions.expected_execution.as_ref().and_then(|item| item.execution_token.as_ref()) != token { return refusal(ErrorCode::PreconditionMismatch); }
    }
    let mut source = work.map(|item| item.source.as_str()).or(routine.map(|item| item.source.as_str())).or(task.map(|item| item.source.as_str()));
    let mut available = work.map(|item| item.capabilities.as_slice()).or(routine.map(|item| item.capabilities.as_slice())).or(task.map(|item| item.capabilities.as_slice())).unwrap_or(&[]);
    let mut domain_ready = if work.is_some() { snapshot.work.state == DomainState::Ready } else if routine.is_some() { snapshot.routines.state == DomainState::Ready } else { snapshot.tasks.state == DomainState::Ready };
    let music_capability = vec!["music-control".to_owned()]; let focus_capability = vec!["focus".to_owned()]; let todo_capability = vec!["todo".to_owned()];
    match action.operation.as_str() {
        "resolve" | "submit-input" => {
            let decision = pending.ok_or_else(|| ProtocolError::new(ErrorCode::PreconditionMismatch))?;
            if decision.expires_at.as_ref().is_some_and(|expires| instant_value(expires).unwrap_or(i64::MIN) <= instant_value(&connection.observed_at).unwrap_or(i64::MAX)) { return refusal(ErrorCode::PreconditionMismatch); }
            if action.operation == "resolve" && !matches!((decision.kind.as_str(), action.decision.as_deref()), ("question", Some("answer" | "deny")) | ("approval", Some("allow-once" | "deny"))) { return refusal(ErrorCode::PreconditionMismatch); }
            let answer = if action.operation == "submit-input" { action.text.as_ref() } else { action.answer.as_ref() };
            if answer.zip(decision.answer.as_ref()).is_some_and(|(answer, budget)| answer.chars().count() as u64 > budget.max_characters) { return refusal(ErrorCode::PreconditionMismatch); }
            if action.preconditions.request_id.as_ref().is_some_and(|value| Some(value) != decision.request.request_id.as_ref()) { return refusal(ErrorCode::PreconditionMismatch); }
            if decision.request.execution_token.is_some() && action.preconditions.expected_execution.as_ref().and_then(|item| item.execution_token.as_ref()) != decision.request.execution_token.as_ref() { return refusal(ErrorCode::PreconditionMismatch); }
            revision = decision.request.revision; source = Some(&decision.source); available = &decision.actions; domain_ready = snapshot.needs_you.state == DomainState::Ready;
        }
        "music-control" => {
            let music = snapshot.music.items.iter().find(|item| Some(&item.source) == action.source.as_ref()).ok_or_else(|| ProtocolError::new(ErrorCode::UnsupportedCapability))?;
            let control = action.control.as_ref().ok_or_else(|| ProtocolError::new(ErrorCode::InvalidSchema))?;
            if !music.controls.contains(&control.operation) { return refusal(ErrorCode::UnsupportedCapability); }
            if control.operation == "seek" && control.value.zip(music.duration_seconds).is_some_and(|(value, duration)| value > duration) { return refusal(ErrorCode::PreconditionMismatch); }
            revision = Some(music.revision); source = Some(if music.source == "eacbot" { "eacbot-music" } else { "system-music" }); available = &music_capability; domain_ready = snapshot.music.state == DomainState::Ready;
        }
        "focus" => {
            let focus = snapshot.focus.items.first();
            if action.session_id.as_ref().is_some_and(|value| Some(value) != focus.map(|item| &item.session_id)) { return refusal(ErrorCode::PreconditionMismatch); }
            revision = Some(focus.map(|item| item.revision).unwrap_or(0)); source = Some("focus"); available = &focus_capability;
            domain_ready = snapshot.focus.state == DomainState::Ready || (matches!(action.command.as_deref(), Some("start" | "status")) && snapshot.focus.state == DomainState::Empty);
        }
        "todo" => {
            if action.command.as_deref() == Some("complete") && task.and_then(|item| item.item_id.as_ref()) != action.item_id.as_ref() { return refusal(ErrorCode::PreconditionMismatch); }
            source = Some("todo"); available = if action.command.as_deref() == Some("complete") { task.map(|item| item.capabilities.as_slice()).unwrap_or(&[]) } else { &todo_capability };
            domain_ready = snapshot.tasks.state == DomainState::Ready || (action.command.as_deref() != Some("complete") && snapshot.tasks.state == DomainState::Empty);
        }
        "file-handoff" => { if !valid_refs(action.refs.as_deref().unwrap_or(&[]), snapshot) { return refusal(ErrorCode::PreconditionMismatch); } }
        _ => (),
    }
    if action.operation == "quick-ask" && action.attachments.as_ref().is_some_and(|refs| !refs.is_empty() && !valid_refs(refs, snapshot)) { return refusal(ErrorCode::PreconditionMismatch); }
    if action.preconditions.expected_revision.is_some_and(|value| Some(value) != revision) { return refusal(ErrorCode::PreconditionMismatch); }
    let source_state = connection.sources.iter().find(|item| Some(item.source.as_str()) == source).map(|item| item.state);
    let can_empty = (action.operation == "todo" && action.command.as_deref() != Some("complete")) || (action.operation == "focus" && matches!(action.command.as_deref(), Some("start" | "status")));
    if !domain_ready || !available.contains(&action.operation) || source.is_none() || !(source_state == Some(DomainState::Ready) || (can_empty && source_state == Some(DomainState::Empty))) { return refusal(ErrorCode::UnsupportedCapability); }
    Ok(())
}
fn valid_refs(refs: &[String], snapshot: &Snapshot) -> bool {
    snapshot.files.state == DomainState::Ready && refs.iter().all(|reference| snapshot.files.items.iter().any(|item| &item.r#ref == reference && item.expires_at.as_ref().is_none_or(|expires| instant_value(expires).unwrap_or(i64::MIN) > instant_value(&snapshot.connection.observed_at).unwrap_or(i64::MAX))))
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    pub const SNAPSHOT: &str = include_str!("../../../../shared/daozai-fixtures/valid-snapshot.json");
    pub const ACTIONS: &str = include_str!("../../../../shared/daozai-fixtures/valid-actions.json");
    pub fn snapshot() -> WorkspaceSnapshot { match parse_frame(SNAPSHOT.as_bytes()).unwrap() { Message::Snapshot(value) => value, _ => panic!("snapshot expected") } }
    pub fn actions() -> Vec<ActionRequest> { serde_json::from_str::<Vec<Value>>(ACTIONS).unwrap().into_iter().map(|value| match parse_frame(serde_json::to_string(&value).unwrap().as_bytes()).unwrap() { Message::ActionRequest(value) => value, _ => panic!("action expected") }).collect() }
    #[test]
    fn shared_valid_fixtures_and_round_trip() {
        let snapshot = snapshot();
        for action in actions() { action_preconditions(&action, &snapshot.snapshot).unwrap(); let encoded = encode_message(&Message::ActionRequest(action)).unwrap(); assert!(!encoded.contains(['\r', '\n'])); parse_frame(encoded.as_bytes()).unwrap(); }
        let encoded = encode_message(&Message::Snapshot(snapshot)).unwrap(); parse_frame(encoded.as_bytes()).unwrap();
    }
    #[test]
    fn shared_invalid_fixtures_have_contract_errors() {
        assert_eq!(parse_frame(include_bytes!("../../../../shared/daozai-fixtures/invalid-unknown-version.json")).unwrap_err().code, ErrorCode::UnknownProtocol);
        assert_eq!(parse_frame(include_bytes!("../../../../shared/daozai-fixtures/oversized-frame.txt")).unwrap_err().code, ErrorCode::FrameTooLarge);
        for (source, expected) in [(include_str!("../../../../shared/daozai-fixtures/invalid-stale-generation.json"), ErrorCode::StaleGeneration), (include_str!("../../../../shared/daozai-fixtures/invalid-revision-conflict.json"), ErrorCode::PreconditionMismatch)] {
            let Message::ActionRequest(action) = parse_frame(source.as_bytes()).unwrap() else { panic!("action expected") };
            assert_eq!(action_preconditions(&action, &snapshot().snapshot).unwrap_err().code, expected);
        }
        let values: Vec<Value> = serde_json::from_str(include_str!("../../../../shared/daozai-fixtures/invalid-duplicate-action.json")).unwrap();
        let parsed: Vec<_> = values.into_iter().map(|value| match parse_frame(serde_json::to_string(&value).unwrap().as_bytes()).unwrap() { Message::ActionRequest(value) => value, _ => panic!("action expected") }).collect();
        assert_eq!(duplicate_action(&parsed[1], &parsed[..1]).unwrap_err().code, ErrorCode::DuplicateAction);
    }
    #[test]
    fn unicode_and_strict_wire_validation() {
        assert_eq!(truncate_text("a🚀中", 2), "a🚀"); assert!(bounded_list(&[1, 2, 3], 2).unwrap().truncated);
        assert_eq!(parse_frame(&[0xff]).unwrap_err().code, ErrorCode::InvalidJson);
        assert_eq!(parse_frame(b"\xef\xbb\xbf{}").unwrap_err().code, ErrorCode::InvalidJson);
        for change in ["unknown", "null", "domain", "identity", "token"] {
            let mut value: Value = serde_json::from_str(SNAPSHOT).unwrap();
            match change { "unknown" => value["snapshot"]["work"]["items"][0]["extra"] = true.into(), "null" => value["snapshot"]["work"]["items"][0]["startedAt"] = Value::Null, "domain" => value["snapshot"]["work"]["state"] = "empty".into(), "identity" => value["snapshot"]["connection"]["sequence"] = 20.into(), _ => { value["snapshot"]["work"]["items"][3]["execution"].as_object_mut().unwrap().remove("executionToken"); } }
            assert_eq!(parse_frame(serde_json::to_string(&value).unwrap().as_bytes()).unwrap_err().code, ErrorCode::InvalidSchema);
        }
    }
}
