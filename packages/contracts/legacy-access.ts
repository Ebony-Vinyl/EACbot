import { z } from "zod";
export const capability = z.enum(["computerUse", "images", "tools"]);
export const decision = z
  .object({
    id: z.string(),
    source: z.string(),
    revoke: z.boolean().optional(),
    origin: z.string(),
    action: z.union([capability, z.literal("confirm"), z.literal("reload")]),
  })
  .strict();
