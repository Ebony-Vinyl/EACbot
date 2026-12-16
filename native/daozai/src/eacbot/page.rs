use super::{protocol::*, state::BridgeState};
use crate::{
    app::Cmd,
    paint::{Card, H},
    theme::{self, W},
};
use eframe::egui;
use serde_json::{json, Value};
use std::collections::HashMap;

#[derive(Clone, Debug, PartialEq)]
pub struct ActionIntent {
    pub request: ActionRequest,
}

pub struct State {
    snapshot: Option<Snapshot>,
    connection: String,
    generation: Option<u64>,
    workspace: Option<String>,
    draft: String,
    target: Option<Target>,
    answers: HashMap<String, String>,
    tab: usize,
    serial: u64,
    action_status: String,
    unresolved: Vec<(Target, u64)>,
    composition: bool,
    cancel_input_focus: bool,
    pub input_focused: bool,
}

impl Default for State {
    fn default() -> Self {
        Self {
            snapshot: None,
            connection: "binding".into(),
            generation: None,
            workspace: None,
            draft: String::new(),
            target: None,
            answers: HashMap::new(),
            tab: 0,
            serial: 0,
            action_status: String::new(),
            unresolved: Vec::new(),
            composition: false,
            cancel_input_focus: false,
            input_focused: false,
        }
    }
}

impl State {
    pub fn sync(&mut self, bridge: &BridgeState) {
        let status = bridge.status();
        let previous_decisions = self
            .snapshot
            .as_ref()
            .map(|snapshot| snapshot.counts.needs_decision_count)
            .unwrap_or(0);
        if !self.input_focused
            && bridge
                .last_snapshot
                .as_ref()
                .is_some_and(|snapshot| snapshot.counts.needs_decision_count > previous_decisions)
        {
            self.tab = 0;
        }
        if self.generation != bridge.generation || self.workspace != bridge.workspace_id {
            self.target = None;
            self.draft.clear();
            self.answers.clear();
            self.cancel_focus();
        }
        self.generation = bridge.generation;
        self.workspace = bridge.workspace_id.clone();
        self.connection = status.connection;
        self.snapshot = bridge.last_snapshot.clone();
        self.unresolved = bridge
            .actions
            .values()
            .filter(|action| {
                matches!(
                    action.status.as_str(),
                    "pending" | "processing" | "accepted" | "queued" | "unknown"
                )
            })
            .map(|action| (action.request.target.clone(), action.request.sequence))
            .collect();
        self.action_status = bridge
            .actions
            .values()
            .max_by_key(|action| action.queued_at)
            .map(|action| {
                match action.status.as_str() {
                    "accepted" => crate::tr!("已受理，等待结果", "Accepted; awaiting result"),
                    "queued" => crate::tr!("已排队，等待执行", "Queued; awaiting execution"),
                    "completed" => crate::tr!("操作已完成", "Action completed"),
                    "unknown" => {
                        crate::tr!("结果未知，请打开核对", "Result unknown; open to reconcile")
                    }
                    "failed" | "rejected" => crate::tr!(
                        "操作未完成，请打开查看",
                        "Action did not complete; open for details"
                    ),
                    _ => crate::tr!("处理中…", "Processing…"),
                }
                .into()
            })
            .unwrap_or_default();
    }

    pub fn cancel_focus(&mut self) {
        self.input_focused = false;
        self.cancel_input_focus = true;
        self.composition = false;
    }
    pub fn clear_sent_draft(&mut self) {
        self.draft.clear();
    }
    pub fn priority(&self) -> bool {
        self.input_focused
            || self
                .snapshot
                .as_ref()
                .is_some_and(|snapshot| snapshot.counts.needs_decision_count > 0)
    }

    fn request(
        &mut self,
        target: &Target,
        preconditions: Preconditions,
        operation: &str,
        fields: Value,
    ) -> Option<ActionIntent> {
        if self.connection != "ready" {
            return None;
        }
        let snapshot = self.snapshot.as_ref()?;
        if operation != "open"
            && snapshot
                .work
                .items
                .iter()
                .any(|item| &item.target == target && item.display_status == "unknown")
        {
            return None;
        }
        if operation != "open"
            && self.unresolved.iter().any(|(pending_target, sequence)| {
                pending_target == target && snapshot.connection.sequence <= *sequence
            })
        {
            return None;
        }
        self.serial = self.serial.checked_add(1)?;
        let action_id = format!(
            "island-{}-{}-{}",
            std::process::id(),
            snapshot.connection.generation,
            self.serial
        );
        let mut value = json!({"protocol":DAOZAI_PROTOCOL,"id":format!("frame-{action_id}"),
            "workspaceId":snapshot.connection.workspace_id,"generation":snapshot.connection.generation,
            "sequence":snapshot.connection.sequence,"actionId":action_id,"target":target,
            "preconditions":preconditions,"operation":operation});
        if let (Some(value), Some(fields)) = (value.as_object_mut(), fields.as_object()) {
            for (key, field) in fields {
                value.insert(key.clone(), field.clone());
            }
        }
        let request: ActionRequest = serde_json::from_value(value).ok()?;
        action_preconditions(&request, snapshot).ok()?;
        Some(ActionIntent { request })
    }

    fn emit(
        &mut self,
        target: &Target,
        preconditions: Preconditions,
        operation: &str,
        fields: Value,
        commands: &mut Vec<Cmd>,
    ) {
        if let Some(intent) = self.request(target, preconditions, operation, fields) {
            commands.push(Cmd::Eacbot(intent));
        }
    }
}

fn domain_label(state: DomainState) -> &'static str {
    match state {
        DomainState::Ready => crate::tr!("已连接", "Ready"),
        DomainState::Loading => crate::tr!("加载中", "Loading"),
        DomainState::Empty => crate::tr!("暂无内容", "Empty"),
        DomainState::Forbidden => crate::tr!("无权访问", "Access denied"),
        DomainState::Unsupported => crate::tr!("暂不支持", "Unsupported"),
        DomainState::Error => crate::tr!("暂不可用", "Unavailable"),
        DomainState::Stale => crate::tr!("摘要已过期", "Stale summary"),
    }
}

fn execution_preconditions(execution: &Execution) -> Preconditions {
    let has_execution = execution.turn_id.is_some()
        || execution.run_id.is_some()
        || execution.execution_token.is_some();
    Preconditions {
        expected_execution: has_execution.then(|| execution.clone()),
        expected_revision: execution.revision,
        request_id: None,
    }
}

fn pending_preconditions(item: &NeedsYouItem) -> Preconditions {
    Preconditions {
        expected_revision: item.request.revision,
        request_id: item.request.request_id.clone(),
        expected_execution: item
            .request
            .execution_token
            .as_ref()
            .map(|token| Execution {
                execution_token: Some(token.clone()),
                ..Default::default()
            }),
    }
}

fn elapsed_label(item: &WorkItem, observed_at: &str) -> String {
    let elapsed = item
        .started_at
        .as_deref()
        .and_then(|at| chrono::DateTime::parse_from_rfc3339(at).ok())
        .and_then(|at| {
            chrono::DateTime::parse_from_rfc3339(
                if matches!(
                    item.display_status.as_str(),
                    "running" | "queued" | "waiting"
                ) {
                    observed_at
                } else {
                    &item.updated_at
                },
            )
            .ok()
            .map(|observed| observed.signed_duration_since(at).num_seconds().max(0))
        });
    elapsed
        .map(|seconds| format!("{}:{:02}", seconds / 60, seconds % 60))
        .unwrap_or_else(|| "—".into())
}

fn heading(ui: &mut egui::Ui, title: &str, summary: &str) {
    ui.label(egui::RichText::new(title).strong().color(theme::WHITE));
    if !summary.is_empty() {
        ui.label(
            egui::RichText::new(truncate_text(summary, 180))
                .small()
                .color(theme::GRAY),
        );
    }
}

fn needs_you(ui: &mut egui::Ui, state: &mut State, snapshot: &Snapshot, commands: &mut Vec<Cmd>) {
    if snapshot.needs_you.state != DomainState::Ready {
        ui.label(domain_label(snapshot.needs_you.state));
    }
    for item in &snapshot.needs_you.items {
        ui.push_id((&item.id, snapshot.connection.generation), |ui| {
            egui::Frame::group(ui.style()).show(ui, |ui| {
                heading(ui, &item.title, &item.summary);
                ui.label(egui::RichText::new(format!("{} · {}", item.source, item.kind)).small().color(theme::CYAN));
                ui.horizontal_wrapped(|ui| {
                    if ui.small_button(crate::tr!("打开", "Open")).clicked() {
                        state.emit(&item.target, Preconditions::default(), "open", json!({}), commands);
                    }
                    if item.kind == "approval" && item.actions.iter().any(|operation| operation == "resolve") {
                        for (label, decision) in [(crate::tr!("允许一次", "Allow once"), "allow-once"), (crate::tr!("拒绝", "Deny"), "deny")] {
                            if ui.small_button(label).clicked() {
                                state.emit(&item.target, pending_preconditions(item), "resolve",
                                    json!({"approvalId":item.request.approval_id,"decision":decision}), commands);
                            }
                        }
                    }
                });
                if item.kind != "question" { return; }
                if item.actions.iter().any(|op| op == "resolve") && ui.small_button(crate::tr!("拒绝回答", "Decline")).clicked() {
                    state.emit(&item.target, pending_preconditions(item), "resolve",
                        json!({"approvalId":item.request.approval_id,"decision":"deny"}), commands);
                    return;
                }
                let Some(answer) = &item.answer else { return; };
                if answer.format != "text" {
                    if let Some(options) = &answer.options {
                        let selection = state.answers.entry(item.id.clone()).or_default();
                        if answer.format == "single-choice" {
                            for option in options { ui.selectable_value(selection, option.id.clone(), &option.label); }
                        } else { ui.label(crate::tr!("请打开以选择多个答案", "Open to select multiple answers")); }
                    }
                } else {
                    let response = ui.add(egui::TextEdit::multiline(state.answers.entry(item.id.clone()).or_default())
                        .id_salt(("eacbot-answer", &item.id)).desired_rows(2).char_limit(answer.max_characters.min(MAX_INPUT as u64) as usize)
                        .hint_text(crate::tr!("回答问题", "Answer the question")));
                    state.input_focused |= response.has_focus();
                    if response.gained_focus() { commands.push(Cmd::Focus); }
                    if state.cancel_input_focus { response.surrender_focus(); }
                }
                let answer = state.answers.get(&item.id).cloned().unwrap_or_default();
                if !answer.trim().is_empty() && ui.small_button(crate::tr!("提交回答", "Submit answer")).clicked() {
                    if item.actions.iter().any(|operation| operation == "submit-input") {
                        state.emit(&item.target, pending_preconditions(item), "submit-input",
                            json!({"requestId":item.request.request_id,"text":answer}), commands);
                    } else if item.actions.iter().any(|operation| operation == "resolve") {
                        state.emit(&item.target, pending_preconditions(item), "resolve",
                            json!({"approvalId":item.request.approval_id,"decision":"answer","answer":answer}), commands);
                    }
                }
            });
        });
    }
}

fn work(ui: &mut egui::Ui, state: &mut State, snapshot: &Snapshot, commands: &mut Vec<Cmd>) {
    if snapshot.work.state != DomainState::Ready {
        ui.label(domain_label(snapshot.work.state));
    }
    for item in &snapshot.work.items {
        ui.push_id(
            (
                "eacbot-work",
                serde_json::to_string(&item.target).unwrap_or_default(),
            ),
            |ui| {
                egui::Frame::group(ui.style()).show(ui, |ui| {
                    heading(ui, &item.title, &item.summary);
                    ui.label(
                        egui::RichText::new(format!(
                            "{} · {} · {}",
                            item.source,
                            item.display_status,
                            elapsed_label(item, &snapshot.connection.observed_at)
                        ))
                        .small()
                        .color(theme::CYAN),
                    );
                    ui.horizontal(|ui| {
                        if ui.small_button(crate::tr!("打开", "Open")).clicked() {
                            state.emit(
                                &item.target,
                                Preconditions::default(),
                                "open",
                                json!({}),
                                commands,
                            );
                        }
                        let exact = execution_preconditions(&item.execution);
                        let can_stop = snapshot.work.state == DomainState::Ready
                            && item
                                .capabilities
                                .iter()
                                .any(|operation| operation == "stop")
                            && exact.expected_execution.is_some()
                            && (!matches!(item.target, Target::Herdr { .. })
                                || item.execution.execution_token.is_some());
                        if ui
                            .add_enabled(
                                can_stop,
                                egui::Button::new(crate::tr!("停止", "Stop")).small(),
                            )
                            .clicked()
                        {
                            state.emit(&item.target, exact, "stop", json!({}), commands);
                        }
                    });
                });
            },
        );
    }
}

fn music(ui: &mut egui::Ui, state: &mut State, snapshot: &Snapshot, commands: &mut Vec<Cmd>) {
    if snapshot.music.state != DomainState::Ready {
        ui.label(domain_label(snapshot.music.state));
    }
    let target = state
        .target
        .clone()
        .or_else(|| {
            snapshot
                .work
                .items
                .iter()
                .find(|item| !matches!(item.target, Target::Herdr { .. }))
                .map(|item| item.target.clone())
        })
        .or_else(|| snapshot.tasks.items.first().map(|item| item.target.clone()))
        .or_else(|| {
            snapshot
                .routines
                .items
                .first()
                .map(|item| item.target.clone())
        });
    if target.is_none() && !snapshot.music.items.is_empty() {
        ui.label(crate::tr!(
            "等待可操作的工作区目标",
            "Waiting for an available workspace target"
        ));
    }
    for item in &snapshot.music.items {
        ui.push_id((&item.source, item.revision), |ui| {
            heading(ui, &item.title, item.artist.as_deref().unwrap_or(""));
            ui.label(format!(
                "{} · {}{}",
                if item.source == "eacbot" {
                    "EACbot"
                } else {
                    crate::tr!("系统", "System")
                },
                item.playback,
                if item.confirmed {
                    ""
                } else {
                    crate::tr!(" · 等待音频确认", " · Awaiting audio confirmation")
                }
            ));
            ui.horizontal(|ui| {
                for (label, control) in [
                    (crate::tr!("上一首", "Previous"), "previous"),
                    (crate::tr!("播放", "Play"), "play"),
                    (crate::tr!("暂停", "Pause"), "pause"),
                    (crate::tr!("下一首", "Next"), "next"),
                ] {
                    let available = target.is_some()
                        && snapshot.music.state == DomainState::Ready
                        && item.controls.iter().any(|operation| operation == control);
                    if ui
                        .add_enabled(available, egui::Button::new(label).small())
                        .clicked()
                    {
                        if let Some(target) = &target {
                            let expected_execution = snapshot
                                .work
                                .items
                                .iter()
                                .find(|work| &work.target == target)
                                .and_then(|work| {
                                    execution_preconditions(&work.execution).expected_execution
                                });
                            state.emit(
                                target,
                                Preconditions {
                                    expected_execution,
                                    expected_revision: Some(item.revision),
                                    ..Default::default()
                                },
                                "music-control",
                                json!({"source":item.source,"control":{"operation":control}}),
                                commands,
                            );
                        }
                    }
                }
            });
            ui.separator();
        });
    }
}

fn overview(ui: &mut egui::Ui, state: &mut State, snapshot: &Snapshot, commands: &mut Vec<Cmd>) {
    ui.label(crate::tr!("任务 · {}", "Tasks · {}"; domain_label(snapshot.tasks.state)));
    for item in &snapshot.tasks.items {
        ui.horizontal_wrapped(|ui| {
            ui.label(format!("{} · {}", item.title, item.status));
            if ui.small_button(crate::tr!("打开", "Open")).clicked() {
                state.emit(
                    &item.target,
                    Preconditions::default(),
                    "open",
                    json!({}),
                    commands,
                );
            }
        });
    }
    ui.separator();
    ui.label(crate::tr!("自动化 · {}", "Automations · {}"; domain_label(snapshot.routines.state)));
    for item in &snapshot.routines.items {
        ui.horizontal_wrapped(|ui| {
            ui.label(format!(
                "{} · {}",
                item.title,
                if item.enabled {
                    crate::tr!("启用", "Enabled")
                } else {
                    crate::tr!("停用", "Disabled")
                }
            ));
            if ui.small_button(crate::tr!("打开", "Open")).clicked() {
                state.emit(
                    &item.target,
                    Preconditions::default(),
                    "open",
                    json!({}),
                    commands,
                );
            }
        });
    }
    ui.separator();
    ui.label(crate::tr!("用量 · {}", "Usage · {}"; domain_label(snapshot.usage.state)));
    for item in &snapshot.usage.items {
        ui.label(format!(
            "{} · {:.0}{} {}",
            item.label,
            item.used,
            item.limit
                .map(|limit| format!(" / {limit:.0}"))
                .unwrap_or_default(),
            item.unit
        ));
    }
}

fn quick_ask(ui: &mut egui::Ui, state: &mut State, snapshot: &Snapshot, commands: &mut Vec<Cmd>) {
    let choices: Vec<_> = snapshot
        .work
        .items
        .iter()
        .filter(|item| {
            item.capabilities
                .iter()
                .any(|operation| operation == "quick-ask")
                && (!matches!(item.target, Target::Herdr { .. })
                    || item.execution.execution_token.is_some())
        })
        .collect();
    if state
        .target
        .as_ref()
        .is_some_and(|target| !choices.iter().any(|item| &item.target == target))
    {
        state.target = None;
    }
    ui.horizontal(|ui| {
        let label = state
            .target
            .as_ref()
            .and_then(|target| choices.iter().find(|item| &item.target == target))
            .map(|item| item.title.as_str())
            .unwrap_or(crate::tr!("选择提问目标", "Choose a target"));
        egui::ComboBox::from_id_salt("eacbot-target")
            .width(156.0)
            .selected_text(truncate_text(label, 16))
            .show_ui(ui, |ui| {
                for item in &choices {
                    ui.selectable_value(&mut state.target, Some(item.target.clone()), &item.title);
                }
            });
        ui.label(crate::tr!("新建提问", "New question"));
    });
    let input_id = egui::Id::new("eacbot-quick-ask");
    let was_focused = ui.memory(|memory| memory.has_focus(input_id));
    let ime_event = ui.input(|input| {
        input
            .events
            .iter()
            .any(|event| matches!(event, egui::Event::Ime(_)))
    });
    let composing =
        state.composition || ime_event || ui.ctx().viewport(|viewport| viewport.ime_owns_keys);
    for event in ui.input(|input| input.events.clone()) {
        match event {
            egui::Event::Ime(egui::ImeEvent::Preedit(text)) => state.composition = !text.is_empty(),
            egui::Event::Ime(egui::ImeEvent::Commit(_))
            | egui::Event::Ime(egui::ImeEvent::Disabled) => state.composition = false,
            _ => (),
        }
    }
    let plain_enter = ui.input(|input| input.events.iter().any(is_plain_enter));
    let submit = was_focused
        && !state.cancel_input_focus
        && !composing
        && plain_enter
        && ui.input_mut(|input| input.consume_key(egui::Modifiers::NONE, egui::Key::Enter));
    let response = ui.add(
        egui::TextEdit::multiline(&mut state.draft)
            .id(input_id)
            .desired_rows(2)
            .desired_width(f32::INFINITY)
            .char_limit(MAX_INPUT)
            .hint_text(crate::tr!(
                "快捷提问 · Enter 发送 · Shift+Enter 换行",
                "Quick ask · Enter sends · Shift+Enter adds a line"
            )),
    );
    state.input_focused |= response.has_focus();
    if response.gained_focus() {
        commands.push(Cmd::Focus);
    }
    if state.cancel_input_focus {
        response.surrender_focus();
    }
    if submit && !state.draft.trim().is_empty() {
        if let Some(item) = choices
            .iter()
            .find(|item| Some(&item.target) == state.target.as_ref())
        {
            state.emit(
                &item.target,
                execution_preconditions(&item.execution),
                "quick-ask",
                json!({"mode":"new","text":state.draft}),
                commands,
            );
        }
    }
}

fn is_plain_enter(event: &egui::Event) -> bool {
    matches!(event, egui::Event::Key { key: egui::Key::Enter, pressed: true, modifiers, .. } if modifiers.matches_exact(egui::Modifiers::NONE))
}

pub fn draw(card: &Card, state: &mut State, commands: &mut Vec<Cmd>) {
    let label = match state.connection.as_str() {
        "ready" => crate::tr!("已连接", "Connected"),
        "binding" => crate::tr!("连接中", "Connecting"),
        "needs-auth" => crate::tr!("需要登录", "Sign in required"),
        "stale" => crate::tr!("摘要过期", "Summary stale"),
        _ => crate::tr!("离线", "Offline"),
    };
    card.text(
        380.0,
        25.0,
        label,
        11.0,
        W::Regular,
        if state.connection == "ready" {
            theme::GREEN
        } else {
            theme::GRAY
        },
        H::Right,
    );
    let Some(snapshot) = state.snapshot.clone() else {
        card.text(
            38.0,
            65.0,
            crate::tr!(
                "等待 EACbot 工作区摘要",
                "Waiting for an EACbot workspace summary"
            ),
            12.0,
            W::Regular,
            theme::GRAY,
            H::Left,
        );
        return;
    };
    let counts = &snapshot.counts;
    let count_label = crate::tr!("待决定 {} · 工作 {} · 运行 {} · 未读结果 {}", "Decisions {} · Work {} · Running {} · Unread {}";
        counts.needs_decision_count, counts.root_work_count, counts.running_execution_count, counts.unread_result_count);
    card.text(
        38.0,
        43.0,
        &count_label,
        10.0,
        W::Regular,
        theme::GRAY,
        H::Left,
    );
    if !card.live {
        card.text(
            38.0,
            76.0,
            &snapshot.connection.label,
            12.0,
            W::Regular,
            theme::WHITE,
            H::Left,
        );
        card.text(
            38.0,
            207.0,
            &card.fit(&state.draft, 11.0, W::Regular, 320.0),
            11.0,
            W::Regular,
            theme::GRAY,
            H::Left,
        );
        return;
    }
    let viewport = card.rect(38.0, 49.0, 343.0, 185.0);
    let mut ui = egui::Ui::new(
        card.ui.ctx().clone(),
        egui::Id::new("eacbot-page"),
        egui::UiBuilder::new()
            .max_rect(viewport)
            .layer_id(card.painter.layer_id())
            .style(card.ui.style().clone()),
    );
    ui.set_clip_rect(viewport.intersect(card.painter.clip_rect()));
    ui.set_opacity(card.painter.opacity());
    ui.style_mut().override_font_id = Some(theme::font(11.0 * card.s, W::Regular));
    ui.spacing_mut().item_spacing = egui::vec2(4.0, 3.0) * card.s;
    state.input_focused = false;
    ui.horizontal(|ui| {
        for (tab, label) in [
            crate::tr!("需要我", "Needs you"),
            crate::tr!("工作", "Work"),
            crate::tr!("音乐", "Music"),
            crate::tr!("概览", "Overview"),
        ]
        .into_iter()
        .enumerate()
        {
            ui.selectable_value(&mut state.tab, tab, label);
        }
        if !state.action_status.is_empty() {
            ui.label(
                egui::RichText::new(&state.action_status)
                    .small()
                    .color(theme::CYAN),
            );
        }
    });
    let writable = state.connection == "ready" && snapshot.connection.state == "ready";
    egui::ScrollArea::vertical()
        .id_salt("eacbot-workspace-summary")
        .max_height(89.0 * card.s)
        .min_scrolled_height(89.0 * card.s)
        .auto_shrink([false, false])
        .show(&mut ui, |ui| {
            ui.add_enabled_ui(writable, |ui| match state.tab {
                0 => needs_you(ui, state, &snapshot, commands),
                1 => work(ui, state, &snapshot, commands),
                2 => music(ui, state, &snapshot, commands),
                _ => overview(ui, state, &snapshot, commands),
            });
        });
    ui.separator();
    ui.add_enabled_ui(writable, |ui| quick_ask(ui, state, &snapshot, commands));
    state.cancel_input_focus = false;
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn workspace_reset_discards_input_binding_and_draft() {
        let mut bridge = super::super::state::tests::bound();
        let mut page = State::default();
        page.sync(&bridge);
        page.draft = "Prior workspace input".into();
        page.target = bridge
            .last_snapshot
            .as_ref()
            .and_then(|snapshot| snapshot.work.items.first())
            .map(|item| item.target.clone());
        page.answers
            .insert("pending-request".into(), "Prior answer".into());
        page.input_focused = true;
        bridge
            .apply_reset(WorkspaceReset {
                protocol: DAOZAI_PROTOCOL,
                id: "page-reset".into(),
                workspace_id: "new-workspace".into(),
                generation: bridge.generation.unwrap() + 1,
                sequence: 0,
                reason: "switched".into(),
                at: "2026-12-11T03:04:05Z".into(),
            })
            .unwrap();
        page.sync(&bridge);
        assert!(page.draft.is_empty());
        assert!(page.answers.is_empty());
        assert!(page.target.is_none());
        assert!(!page.input_focused);
        assert!(page.snapshot.is_none());
    }

    #[test]
    fn page_switch_preserves_draft_but_cancels_focus() {
        let mut page = State::default();
        page.draft = "Unsent input".into();
        page.input_focused = true;
        page.cancel_focus();
        assert_eq!(page.draft, "Unsent input");
        assert!(!page.input_focused);
        assert!(page.cancel_input_focus);
    }

    #[test]
    fn shift_enter_is_a_newline_and_plain_enter_can_submit() {
        let mut event = egui::Event::Key {
            key: egui::Key::Enter,
            physical_key: None,
            pressed: true,
            repeat: false,
            modifiers: egui::Modifiers::SHIFT,
        };
        assert!(!is_plain_enter(&event));
        if let egui::Event::Key { modifiers, .. } = &mut event {
            *modifiers = egui::Modifiers::NONE;
        }
        assert!(is_plain_enter(&event));
        assert!(!is_plain_enter(&egui::Event::Ime(egui::ImeEvent::Commit(
            "输入".into()
        ))));
    }

    #[test]
    fn unknown_action_requires_a_new_authoritative_snapshot_before_mutation() {
        let mut bridge = super::super::state::tests::bound();
        let action = super::super::protocol::tests::actions()
            .into_iter()
            .find(|action| action.operation == "stop")
            .unwrap();
        bridge.queue_action(action.clone()).unwrap();
        bridge.actions.get_mut(&action.action_id).unwrap().status = "unknown".into();
        let mut page = State::default();
        page.sync(&bridge);
        assert!(page
            .request(
                &action.target,
                action.preconditions.clone(),
                "stop",
                json!({})
            )
            .is_none());
        assert!(page
            .request(&action.target, Preconditions::default(), "open", json!({}))
            .is_some());
    }
}
