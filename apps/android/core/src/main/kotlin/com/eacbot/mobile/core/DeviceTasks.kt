package com.eacbot.mobile.core

import java.net.URLEncoder
import java.util.UUID
import kotlinx.serialization.json.*

data class DeviceRequest(
    val missionId: String, val approvalId: String, val requestId: String, val runId: String,
    val revision: Int, val approvalRevision: Int, val kind: String, val title: String,
    val summary: String, val actionable: Boolean,
)
data class DeviceFact(val id: String, val reason: String)
data class DeviceInbox(val requests: List<DeviceRequest>, val facts: List<DeviceFact>)
data class DeviceDiff(val files: List<String>, val patch: String, val truncated: Boolean)

private fun component(s: String) = URLEncoder.encode(s, "UTF-8").replace("+", "%20")
private fun JsonObject.field(name: String) = getValue(name).jsonPrimitive.content

fun CoreApi.deviceInbox(): DeviceInbox {
    val result = mobileRead("/api/v1/missions/pending-approvals?attention=1")
    val allowed = result.getValue("actionable").jsonArray.map { it.jsonPrimitive.content }.toSet()
    val requests = result.getValue("approvals").jsonArray.map {
        val row = it.jsonObject
        val questions = row["questions"]?.jsonArray.orEmpty()
        val simple = questions.isEmpty() || (questions.size == 1 &&
            questions.first().jsonObject["multiple"]?.jsonPrimitive?.booleanOrNull != true &&
            questions.first().jsonObject["freeText"]?.jsonPrimitive?.booleanOrNull != false)
        DeviceRequest(row.field("missionId"),row.field("approvalId"),row.field("requestId"),row.field("runId"),
            row.field("revision").toInt(),row.field("approvalRevision").toInt(),row.field("kind"),
            row.field("title"),row.field("summary"),simple && row.field("approvalId") in allowed)
    }
    return DeviceInbox(requests,result.getValue("attention").jsonArray.map {
        DeviceFact(it.jsonObject.field("id"),it.jsonObject.field("reason"))
    })
}

fun CoreApi.respondDevice(row: DeviceRequest, choice: String, text: String?) {
    require(row.actionable)
    val command = MissionCommands.resolveApproval(row.missionId,row.approvalId,row.revision,choice,
        UUID.randomUUID().toString(),answer=text,requestKind=row.kind,canDecline=true)
    execute(command.copy(body=buildJsonObject {
        command.body.forEach { (key,value) -> put(key,value) }
        put("requestId",row.requestId)
        put("runId",row.runId)
        put("expectedApprovalRevision",row.approvalRevision)
    }))
}

fun CoreApi.deviceDiff(id: String, run: String, file: String?): DeviceDiff {
    val result = mobileRead("/api/v1/missions/"+component(id)+"/diff/"+component(run)+
        (file?.let { "?file="+component(it) } ?: ""))
    return DeviceDiff(result.getValue("files").jsonArray.map { it.jsonObject.field("name") },
        result.field("patch"),result.field("truncated").toBoolean())
}
