import { afterAll, afterEach } from "vitest";
import { createTestHome } from "../../scripts/testing/test-home.ts";
import { removeTempDir } from "./cleanup.ts";

const home = createTestHome();

// Windows will not remove a directory holding an open SQLite database: close it before the reset.
const { closeMessageDb } = await import("../message-db.ts");
afterEach(closeMessageDb);

// Windows holds a live process's cwd, and a just-killed CLI lets go a beat after the kill returns.
afterAll(async () => {
  closeMessageDb();
  await removeTempDir(home);
});
