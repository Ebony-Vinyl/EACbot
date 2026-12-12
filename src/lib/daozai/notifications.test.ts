import { describe, expect, it } from "vitest";
import type { NotificationLogEntry } from "../../../shared/notification";
import { daozaiNotificationItemSchema } from "../../../shared/daozai";
import { NOTIFICATION_IDENTITY_GAP, projectNotifications, type DaozaiNotificationPreferences } from "./notifications";

const preferences: DaozaiNotificationPreferences = { sounds: true, feed: true, finished: true, hideContent: false };
const notice = (patch: Partial<NotificationLogEntry> = {}): NotificationLogEntry => ({ id: "event-1", at: 1000, read: false, kind: "done", botId: "bot-1", botName: "Scout", threadId: "thread-1", title: "Ready", body: "A summary", avatarUrl: "https://private.test/avatar", ...patch });

describe("desktop notifications", () => {
  it("preserves group identity and read state with bounded text, without copying avatar URLs", () => {
    const result = projectNotifications({ notifications: [notice({ groupId: "group-1", title: "😀".repeat(180), body: "x".repeat(5000), read: true })], workspaceId: "workspace-1" }, preferences, 2000);
    const item = result.items[0]!;
    expect(item.target).toEqual({ kind: "group-thread", groupId: "group-1", threadId: "thread-1" });
    expect([...item.title]).toHaveLength(160);
    expect(item.summary).toHaveLength(240);
    expect(item.read).toBe(true);
    expect(daozaiNotificationItemSchema.safeParse(item).success).toBe(true);
    expect(JSON.stringify(result)).not.toContain("private.test");
  });

  it("respects disabled feed and finished notices while muted sounds still allow visual notices", () => {
    const state = { notifications: [notice(), notice({ id: "approval-1", kind: "approval" })] };
    expect(projectNotifications(state, { ...preferences, feed: false }, 2000).state).toBe("forbidden");
    expect(projectNotifications(state, { ...preferences, sounds: false, finished: false }, 2000).items.map((item) => item.id)).toEqual(["approval-1"]);
  });

  it("redacts hidden and credential notifications before projection", () => {
    for (const [kind, hideContent] of [["done", true], ["secret", false], ["sign-in", false]] as const) {
      const result = projectNotifications({ notifications: [notice({ kind, title: "Sensitive title", body: "Sensitive content" })] }, { ...preferences, hideContent }, 2000);
      expect(result.items[0]).toMatchObject({ title: "EACbot notification", summary: "" });
      expect(JSON.stringify(result)).not.toContain("Sensitive");
    }
  });

  it("deduplicates notification IDs within the workspace without merging equal titles", () => {
    const result = projectNotifications({ notifications: [notice(), notice({ read: true, at: 1500 }), notice({ id: "event-2" })], workspaceId: "workspace-1" }, preferences, 2000);
    expect(result.items).toHaveLength(2);
    expect(result.items[0]?.read).toBe(true);
    expect(NOTIFICATION_IDENTITY_GAP).toContain("no source execution/event identity");
  });
});
