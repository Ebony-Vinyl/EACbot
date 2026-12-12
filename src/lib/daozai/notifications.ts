import { finishedNotificationsEnabled, notificationFeedEnabled, notificationSoundsEnabled } from "@/lib/notification-preferences";
import { boundedList, daozaiNotificationItemSchema, truncateText, type DaozaiSnapshot } from "../../../shared/daozai";
import type { NotificationLogEntry } from "../../../shared/notification";

export type DaozaiNotificationPreferences = { sounds: boolean; feed: boolean; finished: boolean; hideContent: boolean };
export const NOTIFICATION_IDENTITY_GAP = "NotificationLogEntry has no source execution/event identity; deduplication is limited to workspace and notification ID.";

export function readNotificationPreferences(hideContent = true): DaozaiNotificationPreferences {
  return { sounds: notificationSoundsEnabled(), feed: notificationFeedEnabled(), finished: finishedNotificationsEnabled(), hideContent };
}

export function projectNotifications(
  state: { notifications: readonly NotificationLogEntry[]; workspaceId?: string },
  preferences: DaozaiNotificationPreferences,
  now: number,
): DaozaiSnapshot["notifications"] {
  if (!preferences.feed) return { state: "forbidden", items: [], message: "The notification feed is disabled." };
  if (!Number.isFinite(now)) return { state: "error", items: [], error: { code: "invalid_schema", message: "Notification observation time is unavailable." } };
  const unique = new Map<string, DaozaiSnapshot["notifications"]["items"][number]>();
  for (const notification of [...state.notifications].sort((left, right) => right.at - left.at)) {
    if (!preferences.finished && notification.kind === "done") continue;
    if (!Number.isFinite(notification.at) || Math.abs(notification.at) > 8.64e15 || notification.at > now) continue;
    const hidden = preferences.hideContent || notification.kind === "secret" || notification.kind === "sign-in";
    const target = notification.groupId
      ? { kind: "group-thread", groupId: notification.groupId, threadId: notification.threadId }
      : notification.botId && notification.threadId ? { kind: "bot-thread", botId: notification.botId, threadId: notification.threadId } : undefined;
    const parsed = daozaiNotificationItemSchema.safeParse({
      id: notification.id, title: hidden ? "EACbot notification" : truncateText(notification.title || "EACbot notification", 160),
      summary: hidden ? "" : truncateText(notification.body, 240), createdAt: new Date(notification.at).toISOString(), read: notification.read,
      ...(target ? { target } : {}),
    });
    const key = JSON.stringify([state.workspaceId ?? "", "notifications", notification.id]);
    if (parsed.success && !unique.has(key)) unique.set(key, parsed.data);
  }
  return unique.size ? { state: "ready", ...boundedList([...unique.values()]) } : { state: "empty", items: [] };
}
