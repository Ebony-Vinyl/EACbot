export const hostFeatures = ["health", "home", "music"] as const;
export type HostFeature = (typeof hostFeatures)[number];
export type FeatureState = Record<HostFeature, boolean>;
export function builtin<T extends { dispose(): void | Promise<void> }>(
  create: () => T,
) {
  let instance: T | undefined;
  let closing: Promise<void> | undefined;
  return {
    get() {
      if (closing) throw Error("插件正在停止");
      return (instance ??= create());
    },
    async stop() {
      if (!instance) return closing;
      const current = instance;
      instance = undefined;
      closing = Promise.resolve().then(() => current.dispose());
      try {
        await closing;
      } finally {
        closing = undefined;
      }
    },
  };
}
