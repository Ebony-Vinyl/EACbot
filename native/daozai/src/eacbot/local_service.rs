use super::protocol::*;
use serde::Serialize;
use serde_json::{json, Value};
use std::collections::{HashMap, VecDeque};

const MAX_WRITES: usize = 1_024;

pub trait LocalService {
    fn todo_list(&self) -> Check<Domain<TodoItem>>;
    fn todo_add(&mut self, request_id: &str, title: &str, target: Option<Target>, at: &str) -> Check<WriteData<TodoItem>>;
    fn todo_complete(&mut self, request_id: &str, item_id: &str, expected_revision: u64, at: &str) -> Check<WriteData<TodoItem>>;
    fn calendar_list(&self, from: &str, to: &str) -> Check<Domain<CalendarItem>>;
    fn focus_status(&self) -> Check<Domain<FocusItem>>;
    fn focus_start(&mut self, request_id: &str, expected_revision: u64, title: &str, duration_seconds: u64, target: Option<Target>, at: &str) -> Check<WriteData<FocusItem>>;
    fn focus_pause(&mut self, request_id: &str, session_id: &str, expected_revision: u64, at: &str) -> Check<WriteData<FocusItem>>;
    fn focus_reset(&mut self, request_id: &str, session_id: &str, expected_revision: u64, at: &str) -> Check<WriteData<FocusItem>>;
    fn device_summary(&self) -> Check<Domain<DeviceSummary>>;
    fn shelf_list_shared(&self) -> Check<Domain<FileItem>>;
}

#[derive(Default)]
pub struct InMemoryLocalService {
    pub todos: Vec<TodoItem>,
    pub calendar: Vec<CalendarItem>,
    pub focus: Option<FocusItem>,
    pub shared_shelf: Vec<FileItem>,
    events: VecDeque<NativeEventData>,
    completed_events: HashMap<String, NativeEventData>,
    writes: HashMap<String, (Value, Value)>,
    next_item: u64,
    next_session: u64,
    next_receipt: u64,
}

impl InMemoryLocalService {
    pub fn new() -> Self { Self::default() }
    fn replay<T: serde::de::DeserializeOwned>(&self, request_id: &str, intent: &Value) -> Check<Option<T>> {
        if let Some((prior, result)) = self.writes.get(request_id) {
            if prior != intent { return Err(ProtocolError::new(ErrorCode::DuplicateAction)); }
            return serde_json::from_value(result.clone()).map(Some).map_err(|_| ProtocolError::new(ErrorCode::InvalidSchema));
        }
        if self.writes.len() >= MAX_WRITES { return Err(ProtocolError::new(ErrorCode::DesktopUnavailable)); }
        Ok(None)
    }
    fn remember<T: Serialize>(&mut self, request_id: &str, intent: Value, result: &T) -> Check {
        let result = serde_json::to_value(result).map_err(|_| ProtocolError::new(ErrorCode::InvalidSchema))?;
        self.writes.insert(request_id.into(), (intent, result)); Ok(())
    }
    fn receipt(&mut self, item_id: &str, revision: u64, at: &str) -> Receipt {
        self.next_receipt += 1;
        Receipt { receipt_id: format!("local-receipt-{}", self.next_receipt), item_id: item_id.into(), revision, at: at.into() }
    }
    pub fn take_event(&mut self) -> Option<NativeEventData> { self.events.pop_front() }
    fn emit(&mut self, event: NativeEventData) {
        if !self.completed_events.contains_key(&event.event_id) {
            self.completed_events.insert(event.event_id.clone(), event.clone()); self.events.push_back(event);
        }
    }
    pub fn complete_focus(&mut self, session_id: &str, expected_revision: u64, at: &str) -> Check<NativeEventData> {
        instant_value(at)?;
        let item = self.focus.as_ref().ok_or_else(|| ProtocolError::new(ErrorCode::PreconditionMismatch))?;
        if item.session_id != session_id || (item.revision != expected_revision && !(item.status == "completed" && expected_revision.checked_add(1) == Some(item.revision))) { return Err(ProtocolError::new(ErrorCode::PreconditionMismatch)); }
        let event_id = format!("focus-completed-{}", item.session_id);
        if let Some(event) = self.completed_events.get(&event_id) { return Ok(event.clone()); }
        if item.session_id != session_id || item.revision != expected_revision || item.status != "running" || item.revision >= MAX_SAFE_INTEGER { return Err(ProtocolError::new(ErrorCode::PreconditionMismatch)); }
        let mut item = item.clone(); item.revision += 1; item.status = "completed".into(); item.remaining_seconds = 0; item.updated_at = at.into();
        let event = NativeEventData { kind: "focus.completed".into(), event_id, at: at.into(), session_id: item.session_id.clone(), item_id: item.item_id.clone(), target: item.target.clone() };
        self.focus = Some(item); self.emit(event.clone()); Ok(event)
    }
    fn change_focus(&mut self, request_id: &str, session_id: &str, expected_revision: u64, command: &str, at: &str) -> Check<WriteData<FocusItem>> {
        let intent = json!([command, session_id, expected_revision]);
        if let Some(result) = self.replay(request_id, &intent)? { return Ok(result); }
        instant_value(at)?;
        let item = self.focus.as_ref().ok_or_else(|| ProtocolError::new(ErrorCode::PreconditionMismatch))?;
        if item.session_id != session_id || item.revision != expected_revision || item.revision >= MAX_SAFE_INTEGER { return Err(ProtocolError::new(ErrorCode::PreconditionMismatch)); }
        if command == "pause" && item.status != "running" { return Err(ProtocolError::new(ErrorCode::PreconditionMismatch)); }
        let mut item = item.clone(); item.revision += 1; item.updated_at = at.into();
        if command == "pause" { item.status = "paused".into(); } else { item.status = "idle".into(); item.remaining_seconds = item.duration_seconds; }
        validate_focus(&item)?;
        let result = WriteData { receipt: self.receipt(&item.item_id, item.revision, at), item: item.clone() };
        self.remember(request_id, intent, &result)?; self.focus = Some(item); Ok(result)
    }
}

impl LocalService for InMemoryLocalService {
    fn todo_list(&self) -> Check<Domain<TodoItem>> { Ok(bounded_domain(&self.todos)) }
    fn todo_add(&mut self, request_id: &str, title: &str, target: Option<Target>, at: &str) -> Check<WriteData<TodoItem>> {
        let intent = json!(["todo.add", title, target]);
        if let Some(result) = self.replay(request_id, &intent)? { return Ok(result); }
        let item = TodoItem { item_id: format!("todo-{}", self.next_item + 1), revision: 1, title: title.into(), completed: false, created_at: at.into(), updated_at: at.into(), target };
        validate_todo(&item)?;
        let result = WriteData { receipt: self.receipt(&item.item_id, item.revision, at), item: item.clone() };
        self.remember(request_id, intent, &result)?; self.next_item += 1; self.todos.push(item); Ok(result)
    }
    fn todo_complete(&mut self, request_id: &str, item_id: &str, expected_revision: u64, at: &str) -> Check<WriteData<TodoItem>> {
        let intent = json!(["todo.complete", item_id, expected_revision]);
        if let Some(result) = self.replay(request_id, &intent)? { return Ok(result); }
        let index = self.todos.iter().position(|item| item.item_id == item_id).ok_or_else(|| ProtocolError::new(ErrorCode::PreconditionMismatch))?;
        let mut item = self.todos[index].clone();
        if item.revision != expected_revision || item.completed || item.revision >= MAX_SAFE_INTEGER { return Err(ProtocolError::new(ErrorCode::PreconditionMismatch)); }
        item.revision += 1; item.completed = true; item.updated_at = at.into(); validate_todo(&item)?;
        let result = WriteData { receipt: self.receipt(&item.item_id, item.revision, at), item: item.clone() };
        self.remember(request_id, intent, &result)?; self.todos[index] = item.clone();
        self.emit(NativeEventData { kind: "todo.completed".into(), event_id: format!("todo-completed-{}-{}", item.item_id, item.revision), at: at.into(), session_id: format!("todo-session-{}", item.item_id), item_id: item.item_id, target: item.target });
        Ok(result)
    }
    fn calendar_list(&self, from: &str, to: &str) -> Check<Domain<CalendarItem>> {
        let lower = instant_value(from)?; let upper = instant_value(to)?;
        if lower > upper { return Err(ProtocolError::new(ErrorCode::InvalidSchema)); }
        let items: Vec<_> = self.calendar.iter().filter(|item| instant_value(&item.starts_at).is_ok_and(|start| start <= upper) && instant_value(&item.ends_at).is_ok_and(|end| end >= lower)).cloned().collect();
        Ok(bounded_domain(&items))
    }
    fn focus_status(&self) -> Check<Domain<FocusItem>> { Ok(Domain::ready(self.focus.iter().cloned().collect())) }
    fn focus_start(&mut self, request_id: &str, expected_revision: u64, title: &str, duration_seconds: u64, target: Option<Target>, at: &str) -> Check<WriteData<FocusItem>> {
        let intent = json!(["focus.start", expected_revision, title, duration_seconds, target]);
        if let Some(result) = self.replay(request_id, &intent)? { return Ok(result); }
        let revision = self.focus.as_ref().map(|item| item.revision).unwrap_or(0);
        if revision != expected_revision || revision >= MAX_SAFE_INTEGER { return Err(ProtocolError::new(ErrorCode::PreconditionMismatch)); }
        if duration_seconds == 0 { return Err(ProtocolError::new(ErrorCode::InvalidSchema)); }
        let item = FocusItem { session_id: format!("focus-session-{}", self.next_session + 1), item_id: "focus-current".into(), revision: revision + 1, title: title.into(), status: "running".into(), duration_seconds, remaining_seconds: duration_seconds, updated_at: at.into(), target };
        validate_focus(&item)?;
        let result = WriteData { receipt: self.receipt(&item.item_id, item.revision, at), item: item.clone() };
        self.remember(request_id, intent, &result)?; self.next_session += 1; self.focus = Some(item); Ok(result)
    }
    fn focus_pause(&mut self, request_id: &str, session_id: &str, expected_revision: u64, at: &str) -> Check<WriteData<FocusItem>> { self.change_focus(request_id, session_id, expected_revision, "pause", at) }
    fn focus_reset(&mut self, request_id: &str, session_id: &str, expected_revision: u64, at: &str) -> Check<WriteData<FocusItem>> { self.change_focus(request_id, session_id, expected_revision, "reset", at) }
    fn device_summary(&self) -> Check<Domain<DeviceSummary>> { Ok(Domain { state: DomainState::Unsupported, items: vec![], truncated: None, total_count: None, message: None, error: None }) }
    fn shelf_list_shared(&self) -> Check<Domain<FileItem>> { for item in &self.shared_shelf { validate_file(item)?; } Ok(bounded_domain(&self.shared_shelf)) }
}

fn bounded_domain<T: Clone>(items: &[T]) -> Domain<T> {
    if items.is_empty() { return Domain::empty(); }
    Domain { state: DomainState::Ready, items: items.iter().take(MAX_LIST).cloned().collect(), truncated: Some(items.len() > MAX_LIST), total_count: Some(items.len() as u64), message: None, error: None }
}
fn to_data<T: Serialize>(value: T) -> Check<Value> { serde_json::to_value(value).map_err(|_| ProtocolError::new(ErrorCode::InvalidSchema)) }

pub fn dispatch_local(service: &mut dyn LocalService, request: &LocalRequest, at: &str) -> LocalResult {
    let result = (|| -> Check<Value> {
        Message::LocalRequest(request.clone()).validate()?;
        let write_id = format!("{}:{}:{}", request.workspace_id, request.generation, request.request_id);
        match request.operation.as_str() {
            "todo.list" => to_data(service.todo_list()?),
            "todo.add" => to_data(service.todo_add(&write_id, request.title.as_deref().ok_or_else(|| ProtocolError::new(ErrorCode::InvalidSchema))?, request.target.clone(), at)?),
            "todo.complete" => to_data(service.todo_complete(&write_id, request.item_id.as_deref().ok_or_else(|| ProtocolError::new(ErrorCode::InvalidSchema))?, request.expected_revision.ok_or_else(|| ProtocolError::new(ErrorCode::InvalidSchema))?, at)?),
            "calendar.list" => to_data(service.calendar_list(request.from.as_deref().ok_or_else(|| ProtocolError::new(ErrorCode::InvalidSchema))?, request.to.as_deref().ok_or_else(|| ProtocolError::new(ErrorCode::InvalidSchema))?)?),
            "focus.status" => to_data(service.focus_status()?),
            "focus.start" => to_data(service.focus_start(&write_id, request.expected_revision.ok_or_else(|| ProtocolError::new(ErrorCode::InvalidSchema))?, request.title.as_deref().ok_or_else(|| ProtocolError::new(ErrorCode::InvalidSchema))?, request.duration_seconds.ok_or_else(|| ProtocolError::new(ErrorCode::InvalidSchema))?, request.target.clone(), at)?),
            "focus.pause" => to_data(service.focus_pause(&write_id, request.session_id.as_deref().ok_or_else(|| ProtocolError::new(ErrorCode::InvalidSchema))?, request.expected_revision.ok_or_else(|| ProtocolError::new(ErrorCode::InvalidSchema))?, at)?),
            "focus.reset" => to_data(service.focus_reset(&write_id, request.session_id.as_deref().ok_or_else(|| ProtocolError::new(ErrorCode::InvalidSchema))?, request.expected_revision.ok_or_else(|| ProtocolError::new(ErrorCode::InvalidSchema))?, at)?),
            "device.summary" => to_data(service.device_summary()?),
            "shelf.list-shared" => to_data(service.shelf_list_shared()?),
            _ => Err(ProtocolError::new(ErrorCode::UnsupportedCapability)),
        }
    })();
    let outcome = match result { Ok(data) => LocalOutcome::Completed { data }, Err(error) => LocalOutcome::Rejected { error } };
    let mut response = LocalResult { protocol: DAOZAI_PROTOCOL, id: format!("local-result-{}", request.request_id), workspace_id: request.workspace_id.clone(), generation: request.generation, sequence: request.sequence, request_id: request.request_id.clone(), operation: request.operation.clone(), outcome };
    if validate_local_result(&response).is_err() { response.outcome = LocalOutcome::Failed { error: ProtocolError::new(ErrorCode::InvalidSchema) }; }
    response
}

#[cfg(test)]
mod tests {
    use super::*;
    const AT: &str = "2026-12-11T03:04:05Z";
    #[test]
    fn stable_todo_receipts_and_request_idempotency() {
        let mut service = InMemoryLocalService::new();
        let added = service.todo_add("add", "验证 🚀", None, AT).unwrap(); assert_eq!(added.item.item_id, added.receipt.item_id); assert_eq!(added.item.revision, added.receipt.revision);
        assert_eq!(service.todo_add("add", "验证 🚀", None, AT).unwrap(), added); assert_eq!(service.todos.len(), 1);
        assert_eq!(service.todo_add("add", "different", None, AT).unwrap_err().code, ErrorCode::DuplicateAction);
        assert!(service.todo_complete("wrong", &added.item.item_id, 99, AT).is_err()); assert!(!service.todos[0].completed);
        let completed = service.todo_complete("complete", &added.item.item_id, 1, AT).unwrap(); assert!(completed.item.completed); assert_eq!(completed.receipt.revision, 2);
        assert_eq!(service.todo_complete("complete", &added.item.item_id, 1, AT).unwrap(), completed); assert!(service.take_event().is_some()); assert!(service.take_event().is_none());
    }
    #[test]
    fn focus_revision_session_and_completion_identity() {
        let mut service = InMemoryLocalService::new(); let started = service.focus_start("start", 0, "Focus", 60, None, AT).unwrap();
        assert!(service.focus_pause("bad", &started.item.session_id, 0, AT).is_err());
        let paused = service.focus_pause("pause", &started.item.session_id, 1, AT).unwrap(); assert_eq!(paused.item.revision, 2); assert_eq!(paused.item.status, "paused");
        let reset = service.focus_reset("reset", &started.item.session_id, 2, AT).unwrap(); assert_eq!(reset.item.status, "idle");
        let restarted = service.focus_start("restart", 3, "Focus", 60, None, AT).unwrap(); assert_ne!(started.item.session_id, restarted.item.session_id);
        let event = service.complete_focus(&restarted.item.session_id, 4, AT).unwrap(); assert_eq!(service.complete_focus(&restarted.item.session_id, 4, AT).unwrap(), event);
        assert!(service.take_event().is_some()); assert!(service.take_event().is_none());
    }
    #[test]
    fn dispatch_and_bridge_validate_local_receipts() {
        let mut state = super::super::state::tests::bound(); let mut service = InMemoryLocalService::new();
        let mut request: LocalRequest = serde_json::from_value(json!({"protocol":1,"id":"frame-local","workspaceId":"workspace-fixture","generation":3,"sequence":21,"requestId":"add-local","operation":"todo.add","title":"Fixture"})).unwrap();
        state.queue_local(request.clone()).unwrap(); let result = dispatch_local(&mut service, &request, AT); state.apply_local_result(result.clone()).unwrap();
        let mut invalid = result; if let LocalOutcome::Completed { data } = &mut invalid.outcome { data["receipt"]["revision"] = 9.into(); }
        assert_eq!(state.apply_local_result(invalid).unwrap_err().code, ErrorCode::InvalidSchema);
        request.operation = "todo.complete".into(); request.request_id = "bad-complete".into(); request.title = None; request.item_id = Some("absent".into()); request.expected_revision = Some(0);
        assert!(matches!(dispatch_local(&mut service, &request, AT).outcome, LocalOutcome::Rejected { .. }));
    }
}
