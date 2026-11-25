import { expect, it } from "vitest";
import { boundWorkspaceChangeError } from "./binding-policy.ts";
it("requires unbinding before server changes and team computer inheritance", () => {
  const input = { bound: true, before: { cloudBackend: "vps", vpsAlias: "original" }, after: { cloudBackend: "vps", vpsAlias: "original" }, inheritsTeamComputer: false };
  expect(boundWorkspaceChangeError(input)).toBeUndefined();
  expect(boundWorkspaceChangeError({ ...input, after: { cloudBackend: "box" } })).toContain("Unbind");
  expect(boundWorkspaceChangeError({ ...input, after: { cloudBackend: "vps", vpsAlias: "other" } })).toContain("Unbind");
  expect(boundWorkspaceChangeError({ ...input, inheritsTeamComputer: true })).toContain("Unbind");
  expect(boundWorkspaceChangeError({ ...input, bound: false, after: { cloudBackend: "box" } })).toBeUndefined();
});
it("refuses unsupported automatic dispatch instead of allowing local fallback", async () => {
  const { boundWorkspaceDispatchError } = await import("./binding-policy.ts");
  const input = { bound: true, automatic: true, supportsCloud: false, inheritsTeamComputer: false };
  expect(boundWorkspaceDispatchError(input)).toContain("cannot use the bound workspace");
  expect(boundWorkspaceDispatchError({ ...input, supportsCloud: true, inheritsTeamComputer: true })).toContain("conflicts");
  expect(boundWorkspaceDispatchError({ ...input, supportsCloud: true })).toBeUndefined();
  expect(boundWorkspaceDispatchError({ ...input, automatic: false })).toBeUndefined();
  expect(boundWorkspaceDispatchError({ ...input, bound: false })).toBeUndefined();
});
