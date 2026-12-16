package com.eacbot.mobile

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import com.eacbot.mobile.core.*
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

@Composable
internal fun DeviceTasks(api: CoreApi, changes: Map<String, Mission>, connected: Boolean, forget: () -> Unit) {
    var selected by remember { mutableStateOf<String?>(null) }
    var refresh by remember { mutableIntStateOf(0) }
    var inbox by remember { mutableStateOf(DeviceInbox(emptyList(), emptyList())) }
    var rows by remember { mutableStateOf(emptyList<Mission>()) }
    var history by remember { mutableStateOf(emptyList<MissionLogEntry>()) }
    var pages by remember(selected) { mutableIntStateOf(1) }
    var pending by remember { mutableStateOf(false) }
    var message by remember { mutableStateOf("") }
    val scope = rememberCoroutineScope()
    val id = selected
    BackHandler(id != null) { selected = null }
    LaunchedEffect(id, changes, connected, refresh, pages) {
        while (true) {
            val data = withContext(Dispatchers.IO) {
                runCatching {
                    val list = api.missions()
                    val events = if (id != null && list.any { it.id == id }) buildList<MissionLogEntry> {
                        var cursor = 0L
                        for (page in 1..pages) {
                            val batch = api.history(id, cursor, 200)
                            addAll(batch.events)
                            if (batch.nextSeq <= cursor || batch.events.size < 200) break
                            cursor = batch.nextSeq
                        }
                    } else emptyList()
                    Triple(list, api.deviceInbox(), events)
                }.getOrNull()
            }
            rows = data?.first.orEmpty()
            inbox = data?.second ?: DeviceInbox(emptyList(), emptyList())
            history = data?.third.orEmpty()
            if (data == null) message = "读取失败，请检查连接和授权"
            if (id != null && rows.none { it.id == id }) selected = null
            delay(15000)
        }
    }
    val mission = rows.find { it.id == id }
    Column(Modifier.fillMaxSize().padding(16.dp)) {
        Row {
            if (id != null) TextButton(onClick = { selected = null }) { Text("返回") }
            TextButton(onClick = { message = ""; refresh++ }) { Text("刷新") }
            TextButton(onClick = { scope.launch { withContext(Dispatchers.IO) { forget() } } }) { Text("解除配对") }
        }
        if (message.isNotEmpty()) Text(message, color = MaterialTheme.colorScheme.error)
        key(id) {
            LazyColumn(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                item { Text("需要我", style = MaterialTheme.typography.titleLarge) }
                items(inbox.facts.filter { id == null || it.id == id }) { fact ->
                    val title = rows.find { it.id == fact.id }?.title ?: return@items
                    TextButton(onClick = { selected = fact.id }) {
                        Text(title + when (fact.reason) {
                            "dispatch" -> " · 派发请在电脑上确认"
                            "interrupted" -> " · 请在电脑上处理恢复"
                            "input" -> " · 请在电脑上输入"
                            else -> " · 等待处理"
                        })
                    }
                }
                if (id == null) {
                    item { Text("会话", style = MaterialTheme.typography.titleLarge) }
                    if (rows.isEmpty()) item { Text("暂无可见任务。请在电脑的工作台中检查设备授权。") }
                    items(rows, key = { it.id }) { row ->
                        OutlinedButton(onClick = { history = emptyList(); selected = row.id }) { Text(row.title) }
                    }
                } else if (mission != null) {
                    item { Text(mission.title, style = MaterialTheme.typography.titleLarge); Text(mission.prompt) }
                    items(inbox.requests.filter { it.missionId == id }, key = { it.approvalId }) { request ->
                        var answer by remember(request.requestId) { mutableStateOf("") }
                        fun respond(choice: String) {
                            if (pending) return
                            pending = true
                            val text = if (choice == "answer") answer else null
                            scope.launch {
                                val success = withContext(Dispatchers.IO) {
                                    runCatching { api.respondDevice(request, choice, text) }.isSuccess
                                }
                                message = if (success) "" else "请求已变化或未获授权，请刷新"
                                inbox = DeviceInbox(emptyList(),emptyList())
                                pending = false
                                refresh++
                            }
                        }
                        Text(request.title)
                        Text(request.summary)
                        if (!request.actionable) Text("请在电脑上处理")
                        else when (request.kind) {
                            "approval" -> Row {
                                Button(enabled = !pending, onClick = { respond("allow") }) { Text("允许一次") }
                                TextButton(enabled = !pending, onClick = { respond("deny") }) { Text("拒绝") }
                            }
                            "question" -> {
                                OutlinedTextField(value = answer, onValueChange = { answer = it }, label = { Text("回答") })
                                Row {
                                    Button(enabled = !pending && answer.isNotBlank(), onClick = { respond("answer") }) { Text("回答") }
                                    TextButton(enabled = !pending, onClick = { respond("deny") }) { Text("拒绝回答") }
                                }
                            }
                            else -> Text("请在电脑上处理")
                        }
                    }
                    val events = history.filter { it.missionId == id }
                    items(ConversationFolder.fold(ConversationFolder.empty(), events, false).items) { entry ->
                        when (entry) {
                            is ConversationItem.AssistantText -> Text(entry.text)
                            is ConversationItem.StreamText -> Text(entry.text)
                            is ConversationItem.ToolCard -> Text(entry.tool + " " + entry.input)
                            else -> Unit
                        }
                    }
                    if (events.size == pages * 200) item {
                        TextButton(onClick = { pages++ }) { Text("继续读取会话") }
                    }
                    items(events.mapNotNull { it.runId }.distinct()) { run ->
                        TurnReview(api, id, run)
                    }
                }
            }
        }
    }
}

@Composable
private fun TurnReview(api: CoreApi, id: String, run: String) {
    var open by remember(run) { mutableStateOf(false) }
    var file by remember(run) { mutableStateOf<String?>(null) }
    var diff by remember(run) { mutableStateOf<DeviceDiff?>(null) }
    var failed by remember(run) { mutableStateOf(false) }
    TextButton(onClick = { open = !open }) { Text("只读差异 · " + run.take(8)) }
    if (!open) return
    LaunchedEffect(run, file) {
        diff = null
        failed = false
        diff = withContext(Dispatchers.IO) { runCatching { api.deviceDiff(id, run, file) }.getOrNull() }
        failed = diff == null
    }
    if (failed) Text("此回合没有可用差异")
    diff?.let { result ->
        if (result.files.isEmpty()) Text("此会话没有差异")
        else Text("可能包含同期的其他改动")
        result.files.forEach { name -> TextButton(onClick = { file = name }) { Text(name) } }
        Text(result.patch)
        if (result.truncated) Text("内容已截断")
    }
}
