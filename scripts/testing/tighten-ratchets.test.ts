import { describe, expect, it } from "vitest";

import { tightenRoutes, tightenSizes } from "../tighten-ratchets.mjs";
import { countedSource, serverLines } from "../source-files.mjs";

const SIZES = `const LINES: Record<string, number> = {
  "server/index.ts": 16200,
  "src/a.tsx": 1300,
  "src/b.ts": 1100,
  "src/gone.ts": 1200,
};
`;

describe("tighten-ratchets", () => {
  it("counts the new packages and core separately from the server total, excluding tests and fixtures", () => {
    const files = ["server/main.ts", "server/nested/a.mjs", "server/testing/fake.ts", "server/thing.test.ts",
      "core/a.ts", "packages/p/index.mjs", "packages/p/goldens/sample.ts", "electron/vendor/pkg.js"].filter(countedSource);
    expect(files).toEqual(["server/main.ts", "server/nested/a.mjs", "core/a.ts", "packages/p/index.mjs"]);
    expect(serverLines(files, () => 7)).toBe(14);
  });

  it("can tighten the server total without raising it or changing the per-file caps", () => {
    const text = "const SERVER_LINES = 15000;\n" + SIZES;
    expect(tightenSizes(text, () => 20000, 14800).text).toBe("const SERVER_LINES = 14800;\n" + SIZES);
    expect(tightenSizes(text, () => 20000, 15001).text).toBe(text);
  });

  it("lowers a shrunk file's number, keeps a grown one, and drops files gone or under 1,000 lines", () => {
    const counts: Record<string, number | null> = { "server/index.ts": 16150, "src/a.tsx": 1310, "src/b.ts": 900, "src/gone.ts": null };
    const { text, changes } = tightenSizes(SIZES, (file: string) => counts[file] ?? null);
    expect(text).toBe(`const LINES: Record<string, number> = {
  "server/index.ts": 16150,
  "src/a.tsx": 1300,
};
`);
    expect(changes).toEqual(["server/index.ts: 16200 → 16150", "src/b.ts: removed (900 lines)", "src/gone.ts: removed (gone)"]);
  });

  it("lowers a route needle's number, whichever quotes it is written in, and never raises one", () => {
    const routes = `const EXACT: Record<string, number> = {
  // a comment stays
  'path === "/': 92,
  "path.match(": 26,
};
`;
    const times: Record<string, number> = { 'path === "/': 90, "path.match(": 30 };
    const { text, changes } = tightenRoutes(routes, (needle: string) => times[needle]!);
    expect(text).toContain(`  // a comment stays\n  'path === "/': 90,\n  "path.match(": 26,`);
    expect(changes).toEqual(['path === "/: 92 → 90']);
  });
});
