import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { launchVerificationServer } from "../scripts/control-omb.ts";
import { fixtureApi } from "../scripts/testing/preview-fixture.ts";

it("keeps unknown QQ senders out of the model and delivers both registered roles", async () => {
  const fixture = await launchVerificationServer({ FAKE_CLAUDE_VERSION: "2.1.319", FAKE_CLAUDE_TOOL_CALLS: "[]" });
  try {
    const api = fixtureApi(fixture.info.url, { headers: { origin: fixture.info.url } });
    const { bots: [bot] } = await api("GET", "/api/bots");
    const { account } = await api("POST", "/api/platforms/accounts", { platform: "qq", externalAccountId: "999", displayName: "Fixture QQ" });
    const path = `/api/platforms/accounts/${account.accountId}`;
    await api("POST", path + "/bind", { mode: "existing", botId: bot.id });
    await api("POST", path + "/identities", { externalPersonId: "101", personId: "owner", role: "owner" });
    await api("POST", path + "/members", { externalPersonId: "102", displayName: "Fixture member" });
    const post = (id: string, text: string, kind = "group") => api("POST", "/api/platforms/inbound", {
      eventId: text, platform: "qq", accountId: account.accountId, conversation: { kind, id: kind === "group" ? "202" : id },
      sender: { id, name: "Fixture" }, text, receivedAt: new Date().toISOString(),
    });
    const unknown = await post("103", "QQ_UNKNOWN");
    expect(unknown.route).toMatchObject({ action: "ignored", reason: "unregistered-sender" });
    expect(unknown).not.toHaveProperty("threadId");
    expect(existsSync(join(fixture.info.dataDir, "platforms", "threads.json"))).toBe(false);
    expect(existsSync(fixture.fixtureDumpPath)).toBe(false);
    const replyIds = async () => (await api("GET", path + "/outbox")).messages.map((reply: { replyToEventId: string }) => reply.replyToEventId);
    expect(await replyIds()).toEqual([]);
    for (const [id, kind, marker] of [["101", "owner", "QQ_OWNER"], ["102", "guest", "QQ_REGISTERED_MEMBER"]] as const) {
      const accepted = await post(id, marker);
      expect(accepted).toMatchObject({ accepted: true, route: { action: "delivered", known: true, principal: { kind } } });
      await expect.poll(replyIds, { timeout: 30_000 }).toContain(marker);
      const dump = JSON.parse(readFileSync(fixture.fixtureDumpPath, "utf8"));
      expect(JSON.stringify(dump.prompt)).toContain(marker);
      expect(JSON.stringify(dump.prompt)).not.toContain("QQ_UNKNOWN");
    }
    expect((await post("103", "QQ_UNKNOWN_DM", "direct")).route).toMatchObject({ action: "ignored", reason: "unregistered-sender" });
    expect(await replyIds()).toEqual(["QQ_OWNER", "QQ_REGISTERED_MEMBER"]);
    expect(await api("DELETE", path + "/members/102")).toEqual({ removed: true });
    expect((await post("102", "QQ_REVOKED")).route).toMatchObject({ action: "ignored", reason: "unregistered-sender" });
    expect(await replyIds()).toEqual(["QQ_OWNER", "QQ_REGISTERED_MEMBER"]);
    await api("POST", path + "/sender-policy", { registeredSendersOnly: false });
    expect((await post("103", "QQ_UNKNOWN")).route).toMatchObject({ action: "ignored", reason: "duplicate" });
    expect(await post("103", "QQ_GUEST_OPT_IN", "direct")).toMatchObject({ accepted: true, route: { known: false, principal: { kind: "guest" } } });
    await expect.poll(replyIds, { timeout: 30_000 }).toContain("QQ_GUEST_OPT_IN");
  } finally {
    await fixture.close();
  }
}, 120_000);
