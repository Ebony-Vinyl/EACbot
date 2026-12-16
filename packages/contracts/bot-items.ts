export const itemStates = [
  "waiting",
  "active",
  "external",
  "planned",
  "done",
] as const;
export const linkKinds = ["dispatch", "pr", "url", "file"] as const;
export type BotItem = {
  id: string;
  title: string;
  state: (typeof itemStates)[number];
  revision: number;
  links: { kind: (typeof linkKinds)[number]; value: string }[];
};
