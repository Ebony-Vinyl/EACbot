import { WorkspaceTabs } from "../workbench/WorkspaceTabs";
import type { ReactNode } from "react";
import { t } from "@/lib/i18n";
import { Button } from "@/components/ui/button";

import { useAuth } from "../../../packages/client-runtime/api.ts";
import { PersonalAgentPage } from "../personal/PersonalAgentPage.tsx";
import type { NewPage } from "@/state/store";
import { CloudComputerScreen } from "../settings/CloudComputerScreen.tsx";
import { PairingGate } from "./PairingGate.tsx";

export type CommandPage = NewPage;

/** A page's frame: the app's pane colour, the scroll boundary, and the gate. */
function PageFrame({ testId, children }: { readonly testId: string; readonly children: ReactNode }): ReactNode {
  return (
    <main
      data-testid={testId}
      className="relative flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-app text-ink"
    >
      {children}
    </main>
  );
}

/** Renders one command-centre page, or the pairing gate when this device has
 * no session yet. */
export function CommandPageView({ page, onBackToChat }: { readonly page: CommandPage; readonly onBackToChat: () => void }): ReactNode {
  const auth = useAuth();
  if (page !== "computers" && auth.status !== "paired") {
    return (
      <PageFrame testId={`command-page-${page}`}>
        <header className="neutral-page-header flex items-center justify-between border-b border-hairline px-6 py-5">
          <h1 className="text-[22px] font-semibold tracking-tight">{page === "workbench" ? t("workspaceUi.copy20") : t(`sidebar.nav.${page}`)}</h1>
          <Button onClick={onBackToChat}>返回聊天</Button>
        </header>
        {auth.sameOrigin ? <div role={auth.error ? "alert" : "status"} className="m-auto p-6 text-ink-secondary">{auth.error ?? "正在连接本机任务服务…"}</div> : <PairingGate key={page} />}
      </PageFrame>
    );
  }
  return <PageFrame testId={`command-page-${page}`}>{content(page)}</PageFrame>;
}

function content(page: CommandPage): ReactNode {
  switch (page) {
    case "workbench": return <WorkspaceTabs />;
    case "hermes": return <PersonalAgentPage />;
    case "computers": return <CloudComputerScreen />;
  }
}
