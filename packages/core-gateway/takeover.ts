import { existsSync, readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

export function takeoverPreflight(directory: string) {
  if (process.env.EAC_CORE_TAKEOVER !== "1") return;
  if (process.env.EAC_CORE_CONFIRM_DIRECTORY !== realpathSync(directory))
    throw Error(
      "接管预检未通过。切换后的新内容不会写回旧库，回退快照将丢弃后续数据。请先确认 EAC_CORE_CONFIRM_DIRECTORY 为目标 core 的绝对路径",
    );
  const root = join(realpathSync(directory), "..");
  const file = join(root, "runtime.db");
  if (existsSync(file)) {
    const db = new DatabaseSync(file, { readOnly: true });
    try {
      const pending = db
        .prepare(
          "SELECT id FROM assignments WHERE status NOT IN ('completed','failed','cancelled') LIMIT 20",
        )
        .all();
      if (pending.length)
        throw Error(
          "接管预检未通过，请先结束旧任务：" +
            pending.map((x) => x.id).join("、"),
        );
    } finally {
      db.close();
    }
  }
  const accounts = join(root, "platforms", "accounts.json"),
    outbox = join(root, "platforms", "outbox.json");
  if (existsSync(accounts)) {
    const list = JSON.parse(readFileSync(accounts, "utf8")).accounts as {
      accountId: string;
      platform: string;
      registeredSendersOnly?: boolean;
    }[];
    const qq = list.filter((x) => x.platform === "qq");
    if (qq.some((x) => x.registeredSendersOnly === false))
      console.warn("以前允许陌生人，新版本不再允许；需要的人请登记为成员");
    if (
      existsSync(outbox) &&
      JSON.parse(readFileSync(outbox, "utf8")).messages.some(
        (m: { accountId: string }) =>
          qq.some((x) => x.accountId === m.accountId),
      )
    )
      throw Error("接管预检未通过，请关闭接管并先排空 QQ 发件箱");
  }
}
