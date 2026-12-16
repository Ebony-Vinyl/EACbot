import { pasteMenuItem } from "./paste-menu-item.mjs";

export function showEditContextMenu(win, params, { Menu, clipboard, nativeT }) {
  if (!params.isEditable && !params.linkURL && !params.misspelledWord && !params.selectionText) return;
  const menuItems = [];
  if (params.misspelledWord) {
    for (const suggestion of params.dictionarySuggestions.slice(0, 5)) {
      menuItems.push({
        label: suggestion,
        click: () => win.webContents.replaceMisspelling(suggestion),
      });
    }
    if (menuItems.length) menuItems.push({ type: "separator" });
  }
  if (params.linkURL) {
    menuItems.push(
      { label: nativeT("native.context.copyLink"), click: () => clipboard.writeText(params.linkURL) },
      { type: "separator" },
    );
  }
  menuItems.push(
    { label: nativeT("native.role.undo"), role: "undo", enabled: params.editFlags.canUndo },
    { label: nativeT("native.role.redo"), role: "redo", enabled: params.editFlags.canRedo },
    { type: "separator" },
    { label: nativeT("native.role.cut"), role: "cut", enabled: params.editFlags.canCut },
    { label: nativeT("native.role.copy"), role: "copy", enabled: params.editFlags.canCopy },
    pasteMenuItem(params, clipboard, win.webContents, nativeT),
    { label: nativeT("native.role.pasteAndMatchStyle"), role: "pasteAndMatchStyle", enabled: params.editFlags.canPaste },
    { type: "separator" },
    { label: nativeT("native.role.selectAll"), role: "selectAll", enabled: params.editFlags.canSelectAll },
  );
  Menu.buildFromTemplate(menuItems).popup({ window: win, frame: params.frame });
}
