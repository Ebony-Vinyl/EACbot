/** Public host inventory; contains no credentials or filesystem credential paths. */
export interface RemoteHostCatalogEntry {
  readonly id: string;
  /** Registered SSH environment, absent on legacy desktop-only aliases. */
  readonly environmentId?: string;
  readonly label: string;
  readonly source: "environment" | "vps";
  readonly connection: "unknown" | "online" | "unavailable";
  readonly workspaces: readonly {
    readonly id: string;
    readonly name: string;
    readonly state: string;
    readonly botId: string | null;
    readonly revision?: number;
  }[];
}
