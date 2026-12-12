import { useEffect, useState } from "react";
import { activeLocale, t } from "@/lib/i18n";
import { DEFAULT_DAOZAI_PREFS, daozaiDesktopSupported, getPrefs, onStatus, setPrefs, status, type DaozaiPrefs, type DaozaiStatus } from "@/lib/daozai/prefs";
import { Card, SettingRow, SettingsRows, Switch } from "./SettingsPrimitives";
import { Select } from "./Select";

const words = (english: string, chinese: string) => activeLocale().startsWith("zh") ? chinese : english;
export const daozaiSettingsTitle = () => words("Desktop island", "灵动岛");

const PAGES = [
  ["work", "Work", "工作"], ["needs-you", "Needs you", "需要我"], ["quick-ask", "Quick ask", "快捷提问"],
  ["tasks", "Tasks and routines", "任务与自动化"], ["music", "Music", "音乐"], ["focus", "Focus", "专注"],
  ["files", "Files", "文件"], ["notifications", "Notifications", "通知"], ["usage", "Usage", "用量"],
] as const;
const SKINS = [
  ["classic", "Classic", "经典"], ["cream", "Cream", "奶油"], ["glass_light", "Light glass", "浅色毛玻璃"],
  ["glass", "Dark glass", "深色毛玻璃"], ["fluid", "Floating cloud", "悬浮云"], ["star_rain", "Star rain", "星雨"],
  ["glass_lens", "Glass lens", "玻璃透镜"], ["deep_sea", "Deep sea", "深海"],
] as const;

function orderedPages(order: readonly string[]): string[] {
  return [...new Set([...order, ...PAGES.map(([id]) => id)])].slice(0, 32);
}

export function DaozaiSettings() {
  const supported = daozaiDesktopSupported();
  const [prefs, updatePrefs] = useState<DaozaiPrefs>(() => ({ ...DEFAULT_DAOZAI_PREFS, pageOrder: [] }));
  const [saved, updateSaved] = useState<DaozaiPrefs | null>(null);
  const [nativeStatus, updateStatus] = useState<DaozaiStatus | null>(null);
  const [loading, setLoading] = useState(supported);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [botIds, setBotIds] = useState("");

  useEffect(() => {
    if (!supported) return;
    let mounted = true;
    const unsubscribe = onStatus((next) => { if (mounted) updateStatus(next); });
    void Promise.all([getPrefs(), status()]).then(([preferences, current]) => {
      if (!mounted) return;
      if (!preferences.supported || !current.supported) throw new Error("unsupported");
      updatePrefs(preferences.value);
      updateSaved(preferences.value);
      setBotIds(preferences.value.islandBotIds.join(", "));
      updateStatus(current.value);
    }).catch(() => { if (mounted) setError(words("Desktop island settings could not be loaded.", "无法读取灵动岛设置。")); })
      .finally(() => { if (mounted) setLoading(false); });
    return () => { mounted = false; unsubscribe(); };
  }, [supported]);

  const change = <Key extends keyof DaozaiPrefs>(key: Key, value: DaozaiPrefs[Key]) => {
    updatePrefs((current) => ({ ...current, [key]: value }));
    setError(null);
  };
  const save = async () => {
    setSaving(true);
    setError(null);
    try {
      const islandBotIds = [...new Set(botIds.split(/[,，]/u).map(value => value.trim()).filter(Boolean))];
      const result = await setPrefs({ ...prefs, islandBotIds });
      if (!result.supported || !result.value.ok) throw new Error("save failed");
      updatePrefs(result.value.prefs);
      updateSaved(result.value.prefs);
      setBotIds(result.value.prefs.islandBotIds.join(", "));
      const current = await status();
      if (current.supported) updateStatus(current.value);
    } catch {
      setError(words("Settings could not be saved. Your changes are still here.", "设置保存失败，当前修改已保留。"));
    } finally {
      setSaving(false);
    }
  };
  const disabled = !supported || loading || saving || saved === null;
  const toggle = (key: keyof Pick<DaozaiPrefs, "enabled" | "startHidden" | "showWork" | "showNeedsYou" | "hideContent" | "reduceMotion" | "allowLocalTools" | "allowNotifications" | "allowFileHandoff">, english: string, chinese: string, subtitle?: string) => (
    <SettingRow key={key} title={words(english, chinese)} subtitle={subtitle}>
      <Switch aria-label={words(english, chinese)} checked={prefs[key]} disabled={disabled} onClick={() => change(key, !prefs[key])} />
    </SettingRow>
  );
  const pages = orderedPages(prefs.pageOrder);
  const movePage = (index: number, offset: number) => {
    const moved = [...pages];
    const destination = index + offset;
    if (destination < 0 || destination >= moved.length) return;
    [moved[index], moved[destination]] = [moved[destination]!, moved[index]!];
    change("pageOrder", moved);
  };
  const statusLabel = nativeStatus ? {
    stopped: words("Off", "已关闭"), starting: words("Starting", "正在启动"), ready: words("Ready", "已就绪"),
    stopping: words("Stopping", "正在停止"), "failed-to-stop": words("Desktop component did not exit", "桌面组件尚未退出"),
    offline: words("Offline", "已离线"), missing: words("Desktop component unavailable", "桌面组件不可用"), error: words("Error", "发生错误"),
    unsupported: words("Desktop component cannot be verified", "桌面组件身份未通过验证"),
    incompatible: words("Desktop component version is incompatible", "桌面组件版本不兼容"),
  }[nativeStatus.state] : words("Loading", "正在读取");

  return <Card title={daozaiSettingsTitle()} subtitle={words("A desktop companion for the current workspace. Closing the island keeps EACbot running; Quit EACbot closes the app.", "当前工作区的桌面入口。关闭灵动岛后，EACbot 继续运行；退出 EACbot 才会关闭应用。 ")}>
    {!supported ? <p role="status" className="text-[13px] text-ink-secondary">{words("The desktop island is available in the desktop app.", "灵动岛需要桌面客户端支持。")}</p> : <>
      <p role="status" className="mb-4 text-[13px] text-ink-secondary">{statusLabel}</p>
      <SettingsRows>
        {toggle("enabled", "Enable desktop island", "启用灵动岛")}
        {toggle("startHidden", "Start hidden", "启动时隐藏")}
        <SettingRow title={words("Dock", "停靠位置")}><Select aria-label={words("Dock", "停靠位置")} disabled={disabled} value={prefs.dock} onChange={(event) => change("dock", event.target.value as DaozaiPrefs["dock"])}>
          {([ ["top", "Top", "顶部"], ["bottom", "Bottom", "底部"], ["left", "Left", "左侧"], ["right", "Right", "右侧"] ] as const).map(([value, english, chinese]) => <option key={value} value={value}>{words(english, chinese)}</option>)}
        </Select></SettingRow>
        <SettingRow title={words("Shape", "形状")}><Select aria-label={words("Shape", "形状")} disabled={disabled} value={prefs.shape} onChange={(event) => change("shape", event.target.value as DaozaiPrefs["shape"])}>
          <option value="notch">{words("Notch", "刘海")}</option><option value="pill">{words("Pill", "胶囊")}</option>
        </Select></SettingRow>
        <SettingRow title={t("settings.skin.title")}><Select aria-label={t("settings.skin.title")} disabled={disabled} value={prefs.skin} onChange={(event) => change("skin", event.target.value as DaozaiPrefs["skin"])}>
          {SKINS.map(([value, english, chinese]) => <option key={value} value={value}>{words(english, chinese)}</option>)}
        </Select></SettingRow>
        {toggle("showWork", "Show work", "显示工作")}
        {toggle("showNeedsYou", "Show needs you", "显示需要我")}
        {toggle("hideContent", "Hide content", "隐藏内容", words("Hide titles and previews before they reach the island.", "在发送到灵动岛前隐藏标题和摘要。"))}
        {toggle("reduceMotion", "Reduce motion", "减少动态")}
        {toggle("allowLocalTools", "Allow local tools", "授权本地工具", words("Allow the approved local tools to use island data. Off by default.", "允许已批准的本地工具使用灵动岛数据，默认关闭。"))}
        <SettingRow title={words("Bots allowed to use local island capabilities", "允许使用本机岛能力的 Bot")} subtitle={words("Enter Bot IDs separated by commas. An empty list denies access. Allows tasks, focus, device summary and shared shelf reads; desktop sharing must also be granted.", "输入 Bot ID，以逗号分隔；留空则拒绝。允许待办、专注、设备摘要及共享架读取，同时需要明确授权桌面共享。 ")}>
          <input aria-label={words("Bots allowed to use local island capabilities", "允许使用本机岛能力的 Bot")} className="ui-input w-full min-w-0 text-[13px]" disabled={disabled} value={botIds} onChange={event => { setBotIds(event.target.value); setError(null); }} />
        </SettingRow>
        {toggle("allowNotifications", "Allow island notifications", "允许灵动岛通知", words("Also follows this device's notification feed and sound settings.", "同时遵循此设备的通知列表和声音设置。"))}
        {toggle("allowFileHandoff", "Allow file handoff", "允许文件交接", words("Only explicitly shared, authorized file references can be handed off.", "仅可交接明确共享且仍获授权的文件引用。"))}
      </SettingsRows>
      <div role="group" aria-label={words("Page order", "页面顺序")} className="mt-4">
        <div className="mb-2 text-[14px] font-medium text-ink">{words("Page order", "页面顺序")}</div>
        <ol className="flex flex-col gap-2">{pages.map((id, index) => {
          const page = PAGES.find(([candidate]) => candidate === id);
          const title = page ? words(page[1], page[2]) : words("Additional page", "附加页面");
          return <li key={id} className="flex items-center gap-3 text-[13px] text-ink"><span className="flex-1">{title}</span>
            <button type="button" className="ui-button px-3 py-1 disabled:opacity-40" disabled={disabled || index === 0} aria-label={words(`Move ${title} up`, `上移${title}`)} onClick={() => movePage(index, -1)}>↑</button>
            <button type="button" className="ui-button px-3 py-1 disabled:opacity-40" disabled={disabled || index === pages.length - 1} aria-label={words(`Move ${title} down`, `下移${title}`)} onClick={() => movePage(index, 1)}>↓</button>
          </li>;
        })}</ol>
      </div>
      <div className="mt-4 flex items-center gap-3"><button type="button" className="ui-button ui-button-primary px-4 py-2 disabled:opacity-40" disabled={disabled || (JSON.stringify(saved) === JSON.stringify(prefs) && botIds === (saved?.islandBotIds.join(", ") ?? ""))} onClick={() => void save()}>{saving ? words("Saving…", "正在保存…") : t("common.save")}</button></div>
    </>}
    {error && <p role="alert" className="mt-3 text-[13px] text-danger">{error}</p>}
  </Card>;
}
