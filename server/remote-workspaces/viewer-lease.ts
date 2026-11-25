export function remoteViewerLease(input: {
  readonly target: string;
  readonly botId: string;
  readonly backend: string | undefined;
  readonly alias: string | null;
  readonly currentAlias: () => string | null;
  readonly currentBackend: () => string | undefined;
  readonly ownsLease: () => boolean;
}): (() => boolean) | undefined {
  if (!input.alias || input.backend !== "vps" || input.target !== `vps/${input.botId}`) return;
  const live = () => input.currentBackend() === "vps" && input.currentAlias() === input.alias && input.ownsLease();
  return live() ? live : undefined;
}

export function boundRemoteViewerLease(input: {
  target: string; botId: string; workspaceId: string; revision: number;
  current: () => { id: string; revision: number } | undefined;
  currentBackend: () => string | undefined;
  ownsLease: () => boolean;
}): (() => boolean) | undefined {
  const live = () => {
    const current = input.current();
    return input.target === `vps/${input.botId}` && input.currentBackend() === "vps" && current?.id === input.workspaceId
      && current.revision === input.revision && input.ownsLease();
  };
  return live() ? live : undefined;
}
