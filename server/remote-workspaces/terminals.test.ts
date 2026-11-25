import { expect, it, vi } from "vitest";
import * as vps from "../vps-computer.ts";
import { WorkspaceTerminals } from "./terminals.ts";
it("does not launch a terminal after its owner is revoked during inspection", async () => {
  let answer!: (status: vps.VpsComputerStatus) => void;
  const inspect = vi.spyOn(vps, "vpsComputerStatus").mockImplementation(() => new Promise(resolve => { answer = resolve; }));
  const release = vi.fn();
  try {
    const terminals = new WorkspaceTerminals();
    const opening = terminals.open({}, "workspace", "owner", release);
    terminals.closeOwner("owner");
    answer({ ready: true, managed: true, container_id: "fixture", sshAlias: "fixture" } as vps.VpsComputerStatus);
    await expect(opening).rejects.toThrow("revoked");
    expect(release).toHaveBeenCalledOnce();
  } finally { inspect.mockRestore(); }
});
