import React from "react";
import { createRoot } from "react-dom/client";
import { RemoteWorkspaceStatus } from "../../src/next/settings/RemoteWorkspaceStatus";
import "../../src/styles.css";
createRoot(document.getElementById("root")!).render(<main className="min-h-dvh bg-app p-6 text-ink"><RemoteWorkspaceStatus hostId="fixture-host" workspaceId="fixture-workspace" name="迁移验收工作区" /></main>);
