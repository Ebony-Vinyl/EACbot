// Every source file over 1,000 lines is listed here with its line count, and
// a count may only go down: a PR that grows one of these files, or adds a new
// file over 1,000 lines, fails here. A PR that shrinks a file leaves its number
// alone: scripts/tighten-ratchets.mjs lowers the numbers (and drops files under
// 1,000 lines) at each release, so two such PRs never conflict here. The split program
// (server/host/README.md) moves server/index.ts into modules of under 1,500
// lines; nothing new may exceed HARD_CAP, and the files listed above the cap
// are the ones that program takes apart. Tests, fixtures, goldens and
// vendored code are not counted.
import { describe, expect, it } from "vitest";
import { lineCount, serverLines, sourceFiles } from "../source-files.mjs";

const HARD_CAP = 2000;
const LISTED_FROM = 1000;
const SERVER_LINES = 250090;

const LINES: Record<string, number> = {
  "server/index.ts": 15764,
  "src/state/store.tsx": 3383,
  "electron/main.mjs": 3232,
  "server/store.ts": 2307,
  "server/drivers/claude.ts": 2095,
  "src/components/ComputerPanel.tsx": 1817,
  "server/drivers/acp/core.ts": 1738,
  "server/drivers/codex.ts": 1730,
  "src/components/Sidebar.tsx": 1693,
  "src/components/RoutineCalendarPage.tsx": 1622,
  "server/routines.ts": 1589,
  "server/routine-requests.ts": 1474,
  "src/components/LocalComputerSection.tsx": 1452,
  "scripts/mcp-server.ts": 1418,
  "server/config.ts": 1394,
  "server/skills.ts": 1379,
  "server/vps-computer.ts": 1369,
  "src/components/CursorAvatar.tsx": 1324,
  "src/components/ChatView.tsx": 1306,
  "server/boat.ts": 1258,
  "server/container-computer.ts": 1231,
  "src/components/GroupView.tsx": 1220,
  "src/components/AttachmentPreview.tsx": 1104,
  "src/components/PhoneSetupFlow.tsx": 1104,
  "server/composio.ts": 1091,
  "server/cli.ts": 1070,
  "server/plan-usage.ts": 1046,
  "src/components/ModelPicker.tsx": 1039,
  "server/drivers/pi.ts": 1033,
  "src/components/PluginsPanel.tsx": 1027,
  "shared/wire.ts": 1006,
};

describe("source files stay a readable size", () => {
  const files = sourceFiles();
  const counts = new Map<string, number>(files.map((file: string) => [file, lineCount(file)]));

  it("server/ total source lines may only decrease", () => {
    const total = serverLines(files, (file: string) => counts.get(file)!);
    expect(total, `server/ source total: ${total} lines (limit ${SERVER_LINES})`).toBeLessThanOrEqual(SERVER_LINES);
  });

  it("no listed file grows, and no new file over 1,000 lines goes unlisted", () => {
    const problems: string[] = [];
    for (const [file, lines] of counts) {
      const pinned = LINES[file];
      if (pinned !== undefined) {
        if (lines > pinned) problems.push(`${file} grew to ${lines} lines (listed at ${pinned}): move code out, do not add here`);
      } else if (lines > LISTED_FROM) {
        problems.push(lines > HARD_CAP
          ? `${file} is ${lines} lines, over the ${HARD_CAP}-line cap: split it`
          : `${file} is ${lines} lines: a new file over ${LISTED_FROM} lines needs a line here and a reason in the PR`);
      }
    }
    expect(problems, "See server/host/README.md").toEqual([]);
  });
});
