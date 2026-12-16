type Row = Record<string, unknown>;
const record = (value: unknown): value is Row =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const rows = (value: unknown): Row[] =>
  Array.isArray(value) ? value.filter(record) : [];
const ownBot = (bot: Row): boolean =>
  record(bot.defaultBot) &&
  typeof bot.defaultBot.person === "string" &&
  bot.defaultBot.person.trim() !== "";

const PERSON = /^p_[\w-]{22}$/;
export function classifyTeam(
  starters: unknown,
  groups: unknown,
  roster: unknown,
  markers: ReadonlySet<string>,
) {
  const rooms = new Set<string>();

  if (!Array.isArray(groups) || !Array.isArray(roster))
    throw Error("无法核对团队会话归属");
  for (const group of rows(groups)) {
    if (typeof group.threadId === "string") rooms.add(group.threadId);
    for (const task of rows(group.tasks))
      if (typeof task.threadId === "string") rooms.add(task.threadId);
  }
  const threads = new Set<string>();

  if (!record(starters)) throw Error("团队私聊归属表缺失或损坏，不能导出");
  for (const [threadId, person] of Object.entries(
    record(starters) ? starters : {},
  )) {
    if (typeof person !== "string" || !PERSON.test(person))
      throw Error("会话归属无效 " + threadId);
    if (markers.has(person)) rooms.add(threadId);
    else if (!rooms.has(threadId)) threads.add(threadId);
  }
  const complete = Object.keys(starters).length < 50_000;
  const bots = new Set<string>();
  for (const bot of rows(roster)) {
    if (typeof bot.id !== "string") throw Error("团队 Bot 缺少编号");
    if (!ownBot(bot)) {
      for (const id of [
        bot.threadId,
        ...rows(bot.tasks).map((t) => t.threadId),
      ]) {
        if (typeof id === "string" && !Object.hasOwn(starters, id) && complete)
          rooms.add(id);
      }
      continue;
    }
    bots.add(bot.id);
    if (typeof bot.threadId === "string") threads.add(bot.threadId);
    for (const task of rows(bot.tasks))
      if (typeof task.threadId === "string") threads.add(task.threadId);
  }
  return { threads, bots, shared: rooms, attachments: new Set<string>() };
}
