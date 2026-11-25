import React from "react";
import { createRoot } from "react-dom/client";
import { RemoteHostSetup } from "../../src/next/settings/RemoteHostSetup";
import { RemoteHostNode } from "../../src/next/settings/RemoteHostNode";
import "../../src/styles.css";
createRoot(document.getElementById("root")!).render(<main className="min-h-dvh bg-app p-6 text-ink"><h1 className="text-lg font-semibold">专用测试服务器</h1><RemoteHostSetup hostId="fixture-host" /><RemoteHostNode hostId="fixture-host" /></main>);
