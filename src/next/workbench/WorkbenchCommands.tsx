import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import type { Mission } from "../../../packages/contracts/mission";
import type { CreateEnvironment } from "../personal/CreateMission";
import { ApprovalQueue } from "./ApprovalQueue";
import { shortcut, shortcuts, type Command } from "./workbench-commands";
const Create = lazy(() => import("../personal/CreateMission").then((m) => ({ default: m.CreateMission })));
type Props = {
  collapsed: boolean;
  missions: readonly Mission[];
  environments: readonly CreateEnvironment[];
  openMission: (id: string, task?: Mission) => void;
  split: (axis: "horizontal" | "vertical") => void;
  refresh: () => Promise<readonly Mission[]>;
};
export function WorkbenchCommands({ collapsed, missions, environments, openMission, split, refresh }: Props) {
  const [page, show] = useState<Command>();
  const [query, search] = useState("");
  const [cursor, move] = useState(0);
  const [environment, choose] = useState("");
  const trigger = useRef<HTMLButtonElement>(null);
  const input = useRef<HTMLInputElement>(null);
  function run(id: Command) {
    search("");
    move(0);
    if (id === "horizontal" || id === "vertical") {
      show(undefined);
      split(id);
    } else show(id);
  }
  useEffect(() => {
    function handle(event: KeyboardEvent) {
      const id = shortcut(event);
      if (
        !id ||
        page ||
        !trigger.current?.getClientRects().length ||
        trigger.current.closest("[hidden],[inert]") ||
        document.querySelector('[role="alertdialog"],[role="dialog"],dialog[open]')
      )
        return;
      event.preventDefault();
      run(id);
    }
    window.addEventListener("keydown", handle);
    return () => window.removeEventListener("keydown", handle);
  });
  useEffect(() => {
    input.current?.focus();
  }, [page]);
  const rows =
    page === "switch"
      ? missions.map((m) => ({
          id: m.id,
          name: m.title + " · " + m.environment.label,
          execute: () => {
            show(undefined);
            openMission(m.id);
          },
        }))
      : (Object.keys(shortcuts) as Command[])
          .filter((id) => id !== "palette")
          .map((id) => ({
            id,
            name: shortcuts[id][0] + " · Alt Shift " + shortcuts[id][1],
            execute: () => run(id),
          }));
  const filtered = rows.filter((r) => r.name.toLowerCase().includes(query.trim().toLowerCase()));
  const selected = environments.find((e) => e.id === environment) ?? environments[0] ?? null;
  return (
    <>
      <button
        ref={trigger}
        type="button"
        className={collapsed ? "wb-icon-button" : "wb-button"}
        aria-label="工作台命令" title="工作台命令 · Alt Shift P"
        aria-keyshortcuts="Alt+Shift+P"
        onClick={() => run("palette")}
      >
        {collapsed ? "⌘" : "工作台命令 · Alt Shift P"}
      </button>
      <Dialog
        open={!!page}
        onOpenChange={(open) => {
          if (!open) show(undefined);
        }}
      >
        <DialogContent
          aria-describedby={undefined}
          className="max-h-[85dvh] w-[min(92vw,32rem)] overflow-y-auto text-ink"
          onCloseAutoFocus={(e) => {
            e.preventDefault();
            trigger.current?.focus();
          }}
        >
          <DialogTitle>{page && shortcuts[page][0]}</DialogTitle>
          {page === "create" ? (
            <>
              <select
                className="w-full bg-app"
                aria-label="运行电脑"
                value={selected?.id ?? ""}
                onChange={(e) => choose(e.target.value)}
              >
                {environments.map((e) => (
                  <option key={e.id} value={e.id}>
                    {e.label}
                  </option>
                ))}
              </select>
              <Suspense fallback="加载中…">
                <Create
                  environment={selected}
                  onCancel={() => show(undefined)}
                  onCreated={async (id) => {
                    show(undefined);
                    const list = await refresh();
                    const task = list.find((m) => m.id === id);
                    if (task) openMission(id, task);
                  }}
                />
              </Suspense>
            </>
          ) : page === "approvals" ? (
            <ApprovalQueue missions={missions} refresh={() => void refresh()} />
          ) : (
            <>
              <input
                ref={input}
                aria-label="筛选命令或会话"
                placeholder="输入关键词，方向键选择，回车执行"
                className="my-2 w-full rounded-lg bg-app p-2"
                value={query}
                onChange={(e) => {
                  search(e.target.value);
                  move(0);
                }}
                onKeyDown={(e) => {
                  if (e.nativeEvent.isComposing || !filtered.length) return;
                  if (e.key === "Enter") {
                    e.preventDefault();
                    filtered[cursor]?.execute();
                  }
                  if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                    e.preventDefault();
                    move((cursor + (e.key === "ArrowDown" ? 1 : -1) + filtered.length) % filtered.length);
                  }
                }}
              />
              {filtered.map((row, i) => (
                <button
                  key={row.id}
                  aria-current={cursor === i}
                  ref={(el) => {
                    if (cursor === i) el?.scrollIntoView?.({ block: "nearest" });
                  }}
                  className="block w-full rounded-lg p-2 text-left hover:bg-app aria-[current=true]:bg-app"
                  onClick={row.execute}
                >
                  {row.name}
                </button>
              ))}
              {!filtered.length && <p>没有匹配项</p>}
            </>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}
