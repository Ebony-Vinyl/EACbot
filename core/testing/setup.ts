import { rm } from "node:fs/promises";
import { join } from "node:path";
import { afterAll } from "vitest";
import { createTestHome } from "../../scripts/testing/test-home.ts";

const home = createTestHome();
process.env.EAC_CORE_DATA_DIR = join(home, "core");
delete process.env.EAC_SSH_IDENTITY_REGISTRY;
afterAll(() => rm(home, { recursive: true, force: true, maxRetries: 10 }));
