import { DeviceGrants } from "./DeviceGrants";
import { DesktopTab } from "./DesktopTab";
import { MachinePicker } from "./MachinePicker";
import { t } from "@/lib/i18n";
import { useEffect, useState } from "react";
import { CreateMission } from "../personal/CreateMission";
import { useEnvironments } from "../personal/foundation";
import { selectMission, useDaozaiNavigation } from "@/lib/daozai/navigation";
import { HermesView } from "../personal/HermesView";
import { MissionCenter } from "../personal/MissionCenter";
import { HerdrPage } from "./HerdrPage";
import { Workbench } from "./Workbench";

const tabs = ["workspaceTabs.conversation", "workspaceTabs.missions", "workspaceTabs.nativeTerminal", "sidebar.nav.computers"] as const;
type Tab = typeof tabs[number];

function CreateTask({created}: {created:(id:string)=>void}) {
  const environments = useEnvironments();
  const local = environments.status === "ready" ? environments.data.find(e => e.kind === "local" && e.id === "local") : undefined;
  return <div className="min-h-0 overflow-auto p-4"><CreateMission environment={local ?? null} onCreated={created} onCancel={() => selectMission(null)} /></div>;
}

export function WorkspaceTabs() {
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
    else if (navigation?.kind === "mission") open("workspaceTabs.missions");
    else open("workspaceTabs.conversation");
  }, [navigation]);
  function task(id: string | null) {
    if (id !== null) {
      request(id);
      open("workspaceTabs.conversation");
      return;
    }
    selectMission(null, true);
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
        navigation?.kind === "mission" && navigation.creating ?
          <CreateTask created={id => selectMission(id)} /> :
        navigation?.kind === "mission" && navigation.missionId ?
          <>
            <button type="button" className="wb-button self-start" onClick={() => selectMission(null)}>← {t("workspaceTabs.missions")}</button>
            <HermesView key={navigation.missionId} missionId={navigation.missionId} onSelectMission={id => selectMission(id)} />
          </> :
        <MissionCenter selectedId={null}
          onSelect={task} onCreate={() => task(null)} />}
    </section>)}
  </>;
}
