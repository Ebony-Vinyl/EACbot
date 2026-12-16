export const MESSAGE_PAGE_SIZE = 200;
export const sidebarSnapshot = "/api/bots?messages=1&sidebar=1";

type Owner = { threadId?: string; messages?: readonly { id: string }[]; hasMore?: boolean };
type Page<T> = { messages: T[]; hasMore?: boolean };

export class ThreadPages<T> {
  private pending = new Map<string, number>();
  private previews = new Map<string, string>();

  reset(owners: readonly Owner[]) {
    this.pending = new Map();
    this.previews.clear();
    for (const owner of owners) {
      const first = owner.messages?.[0];
      if (owner.hasMore && first && owner.threadId) this.previews.set(owner.threadId, first.id);
    }
  }

  needsPage(owner: Owner) {
    return (
      !!owner.threadId &&
      !!owner.hasMore &&
      !!owner.messages?.length &&
      this.previews.get(owner.threadId) === owner.messages[0]?.id
    );
  }

  async older(
    threadId: string,
    generation: number,
    before: string | undefined,
    read: (url: string) => Promise<Page<T>>,
    receive: (page: Page<T>) => void,
    fail: (reason: unknown) => void,
  ) {
    if (this.pending.get(threadId) === generation) return;
    const pending = this.pending;
    pending.set(threadId, generation);
    this.previews.delete(threadId);
    try {
      const page = before
        ? await read(
            "/api/threads/" +
              encodeURIComponent(threadId) +
              "/messages?limit=" +
              MESSAGE_PAGE_SIZE +
              "&before=" +
              encodeURIComponent(before),
          )
        : { messages: [], hasMore: false };
      if (this.pending === pending && pending.get(threadId) === generation) receive(page);
    } catch (error) {
      if (this.pending === pending && pending.get(threadId) === generation) fail(error);
    } finally {
      if (pending.get(threadId) === generation) pending.delete(threadId);
    }
  }
}

export function summaryFor<T extends { id: string }>(owner: {
  threadId: string;
  messages: T[];
  sidebarSummary?: import("../../shared/sidebar-summary").SidebarSummary<T>;
}) {
  const summary = owner.sidebarSummary;
  return summary?.threadId === owner.threadId && summary.anchor === owner.messages[0]?.id ? summary : undefined;
}
