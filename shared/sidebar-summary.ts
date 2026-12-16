import type { WireMessage } from "./wire.ts";

export type SidebarSummary<T> = {
  threadId: string;
  anchor: string;
  preview: T[];
  activity?: T;
  lastUserAt?: number;
  pendingApproval: boolean;
  pendingConnector: boolean;
};

type Page = {
  messages: Array<WireMessage | Record<string, unknown>>;
  hasMore?: boolean;
  activeLeafId: string | null;
};

function activePath(rows: WireMessage[], leaf: string | null) {
  if (!leaf) return rows;
  const byId = new Map(rows.map((row) => [row.id, row]));
  let row = byId.get(leaf);
  if (!row) return rows;
  const path: WireMessage[] = [];
  while (row) {
    path.push(row);
    byId.delete(row.id);
    row = row.parentId ? byId.get(row.parentId) : undefined;
  }
  return path.reverse();
}

function previewRow(row: WireMessage) {
  const {
    id,
    kind,
    role,
    at,
    text,
    from,
    peerAsk,
    helperIntro,
    connector,
    routineRun,
    goalRun,
    dataResult,
    tool,
    card,
  } = row;
  return {
    id,
    kind,
    role,
    at,
    text: text?.slice(0, 2048),
    from,
    peerAsk,
    helperIntro,
    connector: connector && { label: connector.label, status: connector.status, dismissed: connector.dismissed },
    routineRun: routineRun && { routineName: routineRun.routineName, status: routineRun.status },
    goalRun: goalRun && { status: goalRun.status, goal: goalRun.goal, detail: goalRun.detail },
    dataResult: dataResult && { title: dataResult.title },
    tool: tool && {
      name: tool.name,
      label: tool.label,
      nameCode: tool.nameCode,
      nameParams: tool.nameParams,
      summary: tool.summary,
      whose: tool.whose,
      partial: tool.partial,
      setup: tool.setup,
      claudeUpdate: tool.claudeUpdate,
    },
    card: card && {
      title: card.title,
      requestId: card.requestId,
      tool: card.tool,
      questionRequest: !!card.questionRequest,
      answered: card.answered,
      dismissed: card.dismissed,
      stopped: card.stopped,
      expired: card.expired,
    },
  };
}

export function sidebarPage(
  read: (thread: string, limit: number | undefined) => Page,
  threadId: string,
  limit: number | undefined,
  enabled: boolean,
  group = false,
) {
  if (!enabled || limit !== 1) return read(threadId, limit);
  const page = read(threadId, 200);
  const rows = page.messages as WireMessage[];
  const last = rows.at(-1);
  if (!last || rows.length < 2) return page;
  const visible = group ? rows : activePath(rows, page.activeLeafId);
  const meaningful = visible.filter((row) => !["screen", "digest", "call", "compaction"].includes(row.kind));
  const newest = meaningful.at(-1);
  const quote = meaningful.findLast((row) => row.role === "user" || row.kind !== "activity");
  const activity = group ? undefined : rows.findLast((row) => row.kind === "activity" && row.tool);
  const history = rows.slice(0, -1);
  const preview = [quote, newest]
    .filter((row, i): row is WireMessage => !!row && row.id !== last.id && (i === 0 || quote !== row))
    .map(previewRow);
  return {
    ...page,
    messages: [last],
    hasMore: true,
    sidebarSummary: {
      threadId,
      anchor: last.id,
      preview,
      pendingApproval: history.some(
        (m) => m.kind === "options" && m.card?.requestId && m.card.tool && !m.card.answered && !m.card.dismissed,
      ),
      pendingConnector: history.some(
        (m) =>
          m.kind === "connector" && m.connector && !m.connector.dismissed && m.connector.status !== "connected",
      ),
      activity: activity && activity !== last ? previewRow(activity) : undefined,
      lastUserAt: history.findLast((row) => row.role === "user")?.at,
    },
  };
}
