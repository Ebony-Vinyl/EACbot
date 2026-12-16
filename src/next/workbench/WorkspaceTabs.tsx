import { useEffect, useState } from "react";
import { useStore } from "@/state/store";
import { selectMission, useDaozaiNavigation } from "@/lib/daozai/navigation";
import { MissionCenter } from "../personal/MissionCenter";
import { HerdrPage } from "./HerdrPage";
import { Workbench } from "./Workbench";

const tabs = ["会话与分屏", "任务", "原生终端"] as const;
type Tab = typeof tabs[number];

export function WorkspaceTabs() {
  const { dispatch } = useStore();
  const navigation = useDaozaiNavigation();
  const [requested, request] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>(navigation?.kind === "herdr" ? "原生终端" : "会话与分屏");
  const [visited, visit] = useState(() => new Set<Tab>([tab]));
  function open(next: Tab) {
    visit(current => new Set(current).add(next));
    setTab(next);
  }
  useEffect(() => {
    if (navigation?.kind === "herdr") open("原生终端");
  }, [navigation]);
  function task(id: string | null) {
    if (id !== null) {
      request(id);
      open("会话与分屏");
      return;
    }
    selectMission(null, true);
    dispatch({ type: "showNewPage", page: "hermes" });
  }
  return <>
    <nav aria-label="工作台视图" className="flex flex-wrap gap-1 border-b border-edge p-2">
      {tabs.map(label => <button key={label} type="button" aria-pressed={tab === label}
        className="rounded-lg px-3 py-1.5 text-sm text-ink hover:bg-raised aria-pressed:bg-raised"
        onClick={() => open(label)}>{label}</button>)}
    </nav>
    {tabs.map(label => visited.has(label) && <section key={label} aria-label={label}
      hidden={tab !== label} inert={tab !== label} className={tab === label ? "flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden" : "hidden"}>
      {label === "会话与分屏" ? <Workbench requestedMission={requested} onOpened={() => request(null)} /> : label === "原生终端" ? <HerdrPage /> :
        <MissionCenter selectedId={navigation?.kind === "mission" ? navigation.missionId : null}
          onSelect={task} onCreate={() => task(null)} />}
    </section>)}
  </>;
}
