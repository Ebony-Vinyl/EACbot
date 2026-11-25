export function boundWorkspaceChangeError(input: {
  bound: boolean;
  before: { cloudBackend?: string; vpsAlias?: string };
  after: { cloudBackend?: string; vpsAlias?: string };
  inheritsTeamComputer: boolean;
}): string | undefined {
  if (!input.bound) return;
  if (input.after.cloudBackend !== "vps" || input.before.vpsAlias !== input.after.vpsAlias || input.inheritsTeamComputer) {
    return "Unbind this bot from its workspace before changing its server or team computer";
  }
}

export function boundWorkspaceDispatchError(input: { bound: boolean; automatic: boolean; supportsCloud: boolean; inheritsTeamComputer: boolean }): string | undefined {
  if (!input.bound || !input.automatic) return;
  if (input.inheritsTeamComputer) return "The bound workspace conflicts with a team computer; resolve the assignment before running this bot";
  if (!input.supportsCloud) return "This model cannot use the bound workspace; choose a model with remote computer support";
}
