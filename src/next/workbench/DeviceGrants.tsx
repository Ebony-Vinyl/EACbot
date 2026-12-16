import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import {
  apiClient,
  remoteMachine,
} from "../../../packages/client-runtime/http";

type Grant = {
  range: "none" | "all" | "project" | "bot";
  id?: string;
  approve: boolean;
};
type Pairing = {scope:string; grant:Grant; expiresAt:number};
function describe({scope,grant}:Pairing) {
  if (scope === "owner") return "主人 · 全部权限";
  const range = {none:"不共享", all:"全部任务", project:"项目", bot:"Bot"}[grant.range];
  return [scope,range,grant.id,grant.approve?"可审批":"不可审批"].filter(Boolean).join(" · ");
}
type Device = {
  id: string;
  label: string;
  scope: string;
  grant: Grant;
  revokedAt?: string;
  expiresAt: string;
};
type Option = { id: string; name: string };
const none: Grant = { range: "none", approve: false };

export function DeviceGrants() {
  const [open, show] = useState(false);
  const [devices, setDevices] = useState<Device[]>([]);
  const [projects, setProjects] = useState<Option[]>([]);
  const [bots, setBots] = useState<Option[]>([]);
  const [target, select] = useState("");
  const [grant, set] = useState<Grant>(none);
  const [busy, wait] = useState(false);
  const [message, note] = useState("");
  const [pairing, current] = useState<Pairing|null>(null);
  useEffect(()=>{
    if (!open) return;
    let live=true;
    const timer=setInterval(()=>{
      if (busy) return;
      void apiClient().request<{pairing:Pairing|null}>("/sessions").then(result=>{
        if (!live) return;
        if (pairing?.expiresAt !== result.pairing?.expiresAt) note("");
        current(result.pairing);
      }).catch(()=>{if(live){current(null);note("配对码状态不可用")}});
    },5000);
    return ()=>{live=false;clearInterval(timer)};
  },[open,busy,pairing?.expiresAt]);
  const device = devices.find((d) => d.id === target);
  if (remoteMachine) return null;
  async function load() {
    wait(true);
    note("");
    select("");
    set(none);
    try {
      const api = apiClient();
      const [sessions, spaces, homes] = await Promise.all([
        api.request<{ sessions: Device[]; pairing:Pairing|null }>("/sessions"),
        api.request<{ workspaces: { projectId: string; directory: string }[] }>(
          "/workspaces",
        ),
        api.request<{ bots: Option[] }>("/bots"),
      ]);
      current(sessions.pairing);
      setDevices(
        sessions.sessions.filter(
          (d) =>
            d.scope !== "owner" &&
            !d.revokedAt &&
            Date.parse(d.expiresAt) > Date.now(),
        ),
      );
      setProjects([
        ...new Map(
          spaces.workspaces.map((w) => [
            w.projectId,
            { id: w.projectId, name: w.directory },
          ]),
        ).values(),
      ]);
      setBots(homes.bots);
    } catch {
      note("无法读取设备列表");
      setDevices([]);
    } finally {
      wait(false);
    }
  }
  async function save(value: Grant) {
    wait(true);
    note("");
    try {
      const result = await apiClient().request<{ code?: string; pairing?:Pairing }>(
        target
          ? "/devices/" + encodeURIComponent(target) + "/grant"
          : "/devices/code",
        { method: "POST", body: value },
      );
      if (result.pairing) current(result.pairing);
      if (target) {
        setDevices((old) =>
          old.map((d) => (d.id === target ? { ...d, grant: value } : d)),
        );
        set(value);
      }
      note(
        result.code
          ? "一次性配对码（10 分钟内有效） " + result.code
          : "已更新授权",
      );
    } catch {
      note("操作失败，请刷新后重试");
    } finally {
      wait(false);
    }
  }
  return (
    <>
      <Button
        onClick={() => {
          show(true);
          void load();
        }}
      >
        设备授权
      </Button>
      <Dialog
        open={open}
        onOpenChange={(v) => {
          if (!busy) {
            show(v);
            note("");
          }
        }}
      >
        <DialogContent>
          <DialogTitle>手机配对与任务授权</DialogTitle>
          <p>
            默认不共享任务。重启 core
            后需重新配对。读取包含会话历史和回合期间工作区的全部文件差异。
          </p>
          <p>当前配对码 · {pairing ? describe(pairing) : "无有效配对码"}</p>
          <p>生成新码会让旧码失效。</p>
          <fieldset disabled={busy} className="grid min-w-0 gap-3">
            <select
              aria-label="设备"
              value={target}
              onChange={(e) => {
                const id = e.target.value;
                select(id);
                set(devices.find((d) => d.id === id)?.grant ?? none);
                note("");
              }}
            >
              <option value="">配对新手机</option>
              {devices.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.label} · {d.id}{" "}
                  {d.grant.range === "none" ? "需要授权" : ""}
                </option>
              ))}
            </select>
            <Button
              disabled={device?.scope === "readonly"}
              onClick={() => set({ range: "all", approve: true })}
            >
              我的手机 · 全部任务及审批
            </Button>
            <select
              aria-label="读取范围"
              value={grant.range}
              onChange={(e) =>
                set({ range: e.target.value as Grant["range"], approve: false })
              }
            >
              <option value="none">不共享</option>
              <option value="all">全部任务</option>
              <option value="project">指定项目</option>
              <option value="bot">指定 Bot</option>
            </select>
            {(grant.range === "project" || grant.range === "bot") && (
              <select
                aria-label="共享资源"
                value={grant.id ?? ""}
                onChange={(e) => set({ ...grant, id: e.target.value })}
              >
                <option value="">请选择</option>
                {(grant.range === "project" ? projects : bots).map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.name} · {o.id}
                  </option>
                ))}
              </select>
            )}
            <label>
              <input
                type="checkbox"
                disabled={
                  grant.range === "none" || device?.scope === "readonly"
                }
                checked={grant.approve}
                onChange={(e) => set({ ...grant, approve: e.target.checked })}
              />
              允许处理可见任务的审批与提问
            </label>
            <Button
              disabled={["project", "bot"].includes(grant.range) && !grant.id}
              onClick={() => void save(grant)}
            >
              {target ? "保存授权" : "生成配对码"}
            </Button>
            {target && (
              <Button onClick={() => void save(none)}>撤销全部任务授权</Button>
            )}
            <Button onClick={() => void load()}>刷新设备列表</Button>
          </fieldset>
          <p role="status">{message}</p>
        </DialogContent>
      </Dialog>
    </>
  );
}
