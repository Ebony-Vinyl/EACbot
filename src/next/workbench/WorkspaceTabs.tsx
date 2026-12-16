import { DeviceGrants } from "./DeviceGrants";
import { DesktopTab } from "./DesktopTab";
import { MachinePicker } from "./MachinePicker";
import { t } from "@/lib/i18n";
import { useEffect, useState } from "react";
import { useStore } from "@/state/store";
import { selectMission, useDaozaiNavigation } from "@/lib/daozai/navigation";
import { MissionCenter } from "../personal/MissionCenter";
import { HerdrPage } from "./HerdrPage";
import { Workbench } from "./Workbench";

const tabs = ["workspaceTabs.conversation", "workspaceTabs.missions", "workspaceTabs.nativeTerminal", "sidebar.nav.computers"] as const;
type Tab = typeof tabs[number];

export function WorkspaceTabs() {
  const { dispatch } = useStore();
  const navigation = useDaozaiNavigation();
  const [requested, request] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>(navigation?.kind === "herdr" ? "workspaceTabs.nativeTerminal" : "workspaceTabs.conversation");
  const [visited, visit] = useState(() => new Set<Tab>([tab]));
  function open(next: Tab) {
    visit(current => new Set(current).add(next));
    setTab(next);
  }
  useEffect(() => {
    if (navigation?.kind === "herdr") open("workspaceTabs.nativeTerminal");
  }, [navigation]);
  function task(id: string | null) {
    if (id !== null) {
      request(id);
      open("workspaceTabs.conversation");
      return;
    }
    selectMission(null, true);
    dispatch({ type: "showNewPage", page: "hermes" });
  }
  return <>
    <nav aria-label={t("workspaceTabs.views")} className="flex flex-wrap gap-1 border-b border-edge p-2">
      <MachinePicker />
      <DeviceGrants />
      {tabs.map(label => <button key={label} type="button" aria-pressed={tab === label}
        className="rounded-lg px-3 py-1.5 text-sm text-ink hover:bg-raised aria-pressed:bg-raised"
        onClick={() => open(label)}>{t(label)}</button>)}
    </nav>
    {tabs.map(label => visited.has(label) && <section key={label} aria-label={t(label)}
      hidden={tab !== label} inert={tab !== label} className={tab === label ? "flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden" : "hidden"}>
      {label === "sidebar.nav.computers" ? (tab === label ? <DesktopTab /> : null) : label === "workspaceTabs.conversation" ? <Workbench requestedMission={requested} onOpened={() => request(null)} /> : label === "workspaceTabs.nativeTerminal" ? <HerdrPage /> :
        <MissionCenter selectedId={navigation?.kind === "mission" ? navigation.missionId : null}
          onSelect={task} onCreate={() => task(null)} />}
    </section>)}
  </>;
}
