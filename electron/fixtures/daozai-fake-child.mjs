import { createInterface } from "node:readline";

const mode = process.argv.find(argument => argument.startsWith("--mode="))?.slice(7) ?? "normal";
const send = message => process.stdout.write(`${JSON.stringify(message)}\n`);
const base = type => ({ protocol: 1, type, id: `fake-${type}-${Date.now()}` });
let scope = null, emittedAction = false, localWrites = 0;
const input = createInterface({ input: process.stdin });
process.stderr.write("DAOZAI_SENSITIVE_SENTINEL secret-body-test\n");
input.on("line", line => {
  const message = JSON.parse(line);
  if (message.type === "hello") {
    if (mode === "no-ready") return;
    send({ ...base("ready"), protocol: mode === "incompatible" ? 2 : 1, replyTo: message.id,
      build: { name: "daozai", version: "0.2.0", revision: "fixture" }, capabilities: message.capabilities });
    if (mode === "crash") setTimeout(() => process.exit(17), 30);
  }
  if (message.type === "ping" && mode !== "no-pong") send({ ...base("pong"), replyTo: message.id, at: new Date().toISOString() });
  if (message.type === "workspace.reset") scope = { workspaceId: message.workspaceId, generation: message.generation, sequence: 0 };
  if (message.type === "workspace.snapshot" && scope) {
    scope.sequence = message.sequence;
    send({ ...base("native.event"), ...scope, event: { kind: "todo.completed", eventId: `snapshot-${message.sequence}`,
      at: new Date().toISOString(), sessionId: "fixture-session", itemId: "fixture-item" } });
    if (mode === "action" && !emittedAction) {
      emittedAction = true;
      send({ ...base("action.request"), ...scope, actionId: "fixture-action", operation: "open",
        target: { kind: "bot-thread", botId: "fixture-bot", threadId: "fixture-thread" }, preconditions: {} });
    }
  }
  if (message.type === "action.result" && scope) {
    send({ ...base("native.event"), ...scope, event: { kind: "todo.completed", eventId: `result-${message.status}`,
      at: new Date().toISOString(), sessionId: "fixture-session", itemId: "fixture-item" } });
  }
  if (message.type === "local.request" && mode !== "no-local") {
    localWrites += 1;
    send({ ...base("local.result"), workspaceId: message.workspaceId, generation: message.generation, sequence: message.sequence,
      requestId: message.requestId, operation: message.operation, outcome: { status: "completed", data: {
        item: { itemId: "fixture-todo", revision: localWrites, title: message.title ?? "Fixture", completed: false,
          createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() },
        receipt: { receiptId: `receipt-${localWrites}`, itemId: "fixture-todo", revision: localWrites, at: new Date().toISOString() },
      } } });
  }
  if (message.type === "shutdown" && mode !== "stubborn") process.exit(0);
});
input.on("close", () => process.exit(0));
