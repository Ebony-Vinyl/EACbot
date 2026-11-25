import { expect, it, vi } from "vitest";
import type { EnvironmentRecord } from "../../core/environments/types.ts";
import { checkOwnedHost, installOwnedHost, ownedHostSetupPlan } from "./setup.ts";
vi.mock("../../core/environments/ssh.ts", () => ({ defaultSshRunner: vi.fn(), sshCommandPlan: (_target: unknown, args: string[]) => ({ command: "ssh", args }) }));
const record = { id: "host", kind: "ssh", user: "deploy", host: "fixture.test", port: 22, knownHostsFile: "/tmp/fixture-known-hosts", hostKeyFingerprint: "fixture", identityFileRef: null } as EnvironmentRecord;
const report = { os: "Linux", architecture: "x86_64", dockerInstalled: true, dockerAccessible: true, freeBytes: 1000000000 };
it("requires the current installation digest before making an SSH call", async () => {
  const runner = vi.fn();
  await expect(installOwnedHost(record, "old-digest", runner)).rejects.toThrow("confirm");
  expect(runner).not.toHaveBeenCalled();
  expect(ownedHostSetupPlan(record).digest).toMatch(/^[a-f0-9]{64}$/);
});
it("checks readiness after successful installation using a new SSH command", async () => {
  const runner = vi.fn().mockResolvedValueOnce({ code: 0, stdout: "Installation complete", stderr: "" }).mockResolvedValueOnce({ code: 0, stdout: JSON.stringify(report), stderr: "" });
  expect(await installOwnedHost(record, ownedHostSetupPlan(record).digest, runner)).toEqual(report);
  expect(runner.mock.calls[0][0].plan.args).toEqual(["sudo", "-n", "sh", "-s", "--", "--install", "deploy"]);
  expect(runner.mock.calls[1][0].plan.args).toEqual(["sh", "-s", "--", "--check"]);
  expect(runner.mock.calls[0][0].stdin).toContain("usermod -aG docker");
});
it("does not confuse missing Docker with successful readiness", async () => {
  const runner = vi.fn().mockResolvedValue({ code: 1, stdout: JSON.stringify({ ...report, dockerInstalled: false, dockerAccessible: false }), stderr: "" });
  expect((await checkOwnedHost(record, runner)).dockerAccessible).toBe(false);
});
