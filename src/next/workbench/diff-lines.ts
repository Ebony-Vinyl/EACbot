export type Line = { text: string; side: "旧" | "新"; number: number };
export function diffLines(patch: string, truncated: boolean) {
  const lines: Line[] = [];
  let left = 0,
    right = 0,
    oldCount = 0,
    newCount = 0;
  const rows = patch.split("\n");
  if (truncated) rows.pop();
  for (const text of rows) {
    const range = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(text);
    if (range) {
      left = Number(range[1]);
      right = Number(range[3]);
      oldCount = Number(range[2] ?? 1);
      newCount = Number(range[4] ?? 1);
      continue;
    }
    if (text.startsWith("\\")) continue;
    if (!oldCount && !newCount) continue;
    if (text.startsWith("-") && oldCount) {
      lines.push({ text, side: "旧", number: left++ });
      oldCount--;
    } else if (text.startsWith("+") && newCount) {
      lines.push({ text, side: "新", number: right++ });
      newCount--;
    } else if (text.startsWith(" ") && oldCount && newCount) {
      lines.push({ text, side: "新", number: right++ });
      left++;
      oldCount--;
      newCount--;
    } else {
      oldCount = 0;
      newCount = 0;
    }
  }
  return lines;
}
