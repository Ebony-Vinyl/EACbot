import React from "react";
import { createRoot } from "react-dom/client";
import { RemoteHostInventory } from "../../src/next/settings/RemoteHostInventory";
import "../../src/styles.css";
createRoot(document.getElementById("root")!).render(<main className="min-h-dvh bg-app p-6 text-ink"><RemoteHostInventory /></main>);
