import assert from "node:assert/strict";
import { test } from "node:test";
import { showEditContextMenu } from "./context-menu.mjs";

test("a blank area has no edit menu", () => {
  showEditContextMenu({}, {}, {});
});

test("suggestions, link copy, and native editing target the original frame", () => {
  const actions = [];
  const win = { webContents: { replaceMisspelling: word => actions.push(word) } };
  const frame = {};
  let items, shown;
  const Menu = { buildFromTemplate: template => {
    items = template;
    return { popup: options => { shown = options; } };
  } };
  const clipboard = { writeText: text => actions.push(text) };
  showEditContextMenu(win, {
    frame, isEditable: true, misspelledWord: "helo", dictionarySuggestions: ["hello", "a", "b", "c", "d", "e"],
    linkURL: "https://example.invalid/", editFlags: { canCopy: true, canPaste: true, canCut: false },
  }, { Menu, clipboard, nativeT: key => key });
  assert.equal(shown.window, win);
  assert.equal(shown.frame, frame);
  assert.equal(items[5].type, "separator");
  items[0].click();
  items.find(item => item.label === "native.context.copyLink").click();
  assert.deepEqual(actions, ["hello", "https://example.invalid/"]);
  assert.equal(items.find(item => item.role === "cut").enabled, false);
  assert.equal(items.find(item => item.role === "copy").enabled, true);
  assert.equal(items.find(item => item.role === "paste").enabled, true);
});
