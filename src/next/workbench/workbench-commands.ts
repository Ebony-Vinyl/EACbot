export const shortcuts = {
  palette: ["工作台命令", "P"],
  create: ["新建任务", "M"],
  switch: ["切换会话", "J"],
  horizontal: ["左右分屏", "H"],
  vertical: ["上下分屏", "V"],
  approvals: ["待审批与提问", "A"],
} as const;

export type Command = keyof typeof shortcuts;

export function shortcut(event: KeyboardEvent): Command | undefined {
  if (event.defaultPrevented || event.repeat || event.isComposing || !event.shiftKey || !event.altKey || event.ctrlKey || event.metaKey) return;
  if (event.target instanceof Element && event.target.closest("input,textarea,select,[contenteditable],.xterm,[role=textbox]")) return;
  return (Object.keys(shortcuts) as Command[]).find(id => event.code === "Key" + shortcuts[id][1]);
}
