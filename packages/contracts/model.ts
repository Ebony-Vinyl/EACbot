import type { AgentKind, ModelRef } from "./agents.ts";

/** A bare model uses the agent as provider. A qualified id can contain further slashes. */
export function providerModel(ref: ModelRef) {
  const slash = ref.model.indexOf("/");
  return {
    providerId: slash > 0 ? ref.model.slice(0, slash) : ref.agent,
    modelId: slash > 0 ? ref.model.slice(slash + 1) : ref.model,
    ...(ref.variant !== undefined ? { variant: ref.variant } : {}),
  };
}

export type ProviderModel = ReturnType<typeof providerModel>;

export function qualifiedModelId(model: ProviderModel): string {
  return `${model.providerId}/${model.modelId}`;
}

export function modelRef(agent: AgentKind, model: ProviderModel): ModelRef {
  return {
    agent,
    model: qualifiedModelId(model),
    ...(model.variant !== undefined ? { variant: model.variant } : {}),
  };
}
