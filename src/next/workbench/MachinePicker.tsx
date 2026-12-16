import { useEffect, useState } from "react";
import {
  createApiClient,
  remoteMachine,
} from "../../../packages/client-runtime/http";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/field";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";

type Host = { id: string; label: string; hostKeyFingerprint?: string };
type Peer = {
  id: string;
  version: string;
  localVersion: string;
  paired: boolean;
};
const local = createApiClient({ baseUrl: "/api/v1" });
function switchTo(id?: string) {
  const url = new URL(location.href);
  if (id) url.searchParams.set("sshMachine", id);
  else url.searchParams.delete("sshMachine");
  location.assign(url.href);
}
function mismatch(peer?: Peer) {
  if (!peer || peer.localVersion === peer.version) return "";
  return (
    "只读，请升级" +
    (peer.localVersion.localeCompare(peer.version, "en", { numeric: true }) < 0
      ? "本机"
      : "远端") +
    " core（本机 " +
    peer.localVersion +
    "，远端 " +
    peer.version +
    "）"
  );
}
export function MachinePicker({ environment }: { environment?: string } = {}) {
  const [open, show] = useState(false);
  const [hosts, setHosts] = useState<Host[]>([]);
  const [selected, select] = useState(environment ?? "");
  const [peer, setPeer] = useState<Peer>();
  const [error, fail] = useState("");
  const [notice, setNotice] = useState("");
  const [ports, setPorts] = useState<Record<string,number>>({});
  const [port,setPort] = useState("8789");
  const [code, setCode] = useState("");
  const [busy, wait] = useState(false);
  const host = hosts.find((h) => h.id === selected);
  useEffect(() => {
    let live = true;
    void Promise.all([
      local.request<{ environments: Host[] }>("/environments"),
      local.request<{ machines: { id: string; environment: string; corePort: number }[] }>(
        "/machines",
      ),
    ])
      .then(async ([data, links]) => {
        if (!live) return;
        setHosts(data.environments.filter((h) => h.hostKeyFingerprint && (!environment || h.id === environment)));
        const saved = Object.fromEntries(links.machines.map(m => [m.environment,m.corePort]));
        setPorts(saved);
        if (environment) setPort(String(saved[environment] ?? 8789));
        const key = links.machines.find(
          (link) => link.id === remoteMachine,
        )?.environment;
        const current = data.environments.find((h) => h.id === key);
        if (current) {
          const result = await local.request<Peer>("/machines/connect", {
            method: "POST",
            body: { environment: key, corePort: saved[current.id], fingerprint: current.hostKeyFingerprint },
          });
          if (live)
            setNotice(
              mismatch(result) || (!result.paired ? "需要重新配对" : ""),
            );
        }
      })
      .catch((e) => {
        if (live) fail(String(e));
      });
    return () => {
      live = false;
    };
  }, [open, environment]);
  async function connect(pair: boolean) {
    if (!host || busy) return;
    wait(true);
    fail("");
    try {
      const result = await local.request<Peer>("/machines/connect", {
        method: "POST",
        body: {
          corePort: Number(port),
          environment: host.id,
          fingerprint: host.hostKeyFingerprint,
          ...(pair ? { id: peer?.id, code } : {}),
        },
      });
      setPeer(result);
    } catch (e) {
      fail(String(e));
    } finally {
      setCode("");
      wait(false);
    }
  }
  return (
    <>
      <Button type="button" className="max-w-full" onClick={() => show(true)}>
        <span className="truncate" title={remoteMachine ?? "本机"}>
          {environment ? "连接此机的 Agent" : remoteMachine ? "SSH · " + remoteMachine : "本机 · 切换机器"}
        </span>
      </Button>
      {remoteMachine && (
        <>
          <Button onClick={() => switchTo()}>返回本机</Button>
          <span role="status">{notice || error}</span>
        </>
      )}
      <Dialog
        open={open}
        onOpenChange={(value) => {
          if (!busy) {
            show(value);
            setCode("");
            setPeer(undefined);
          }
        }}
      >
        <DialogContent>
          <DialogTitle>工作台运行位置</DialogTitle>
          <p>
            在电脑设置中登记 SSH 主机并核对指纹。远端需自行安装同版本 EACbot 和
            Agent，登录 Agent，配置 core.json 并常驻运行 core。主人配对码仅可使用一次，10 分钟内有效。
          </p>
          <code className="break-all">
            EAC_CORE_DATA_DIR=/path/to/core-data EAC_CORE_HOST=127.0.0.1
            EAC_CORE_PAIR_SCOPE=owner EAC_CORE_PORT={Number(port) || 8789} node --experimental-strip-types
            core/bootstrap/main.ts
          </code>
          <select
            aria-label="已登记的主机"
            value={selected}
            disabled={busy || !!environment}
            onChange={(e) => {
              select(e.target.value);
              setPort(String(ports[e.target.value] ?? 8789));
              setPeer(undefined);
              setCode("");
              fail("");
            }}
          >
            <option value="">选择 SSH 主机</option>
            {hosts.map((h) => (
              <option key={h.id} value={h.id}>
                {h.label}
              </option>
            ))}
          </select>
          {host && (
            <>
              <label>远端 core 端口
                <Input type="number" min={1} max={65535} value={port} disabled={busy}
                  onChange={e=>{setPort(e.target.value);setPeer(undefined);setCode("")}} />
              </label>
              <code className="break-all">{host.hostKeyFingerprint}</code>
              <Button disabled={busy} onClick={() => void connect(false)}>
                连接并核对机器 ID
              </Button>
            </>
          )}
          {peer && (
            <>
              <p className="break-all">
                远端机器 {peer.id} {mismatch(peer)}
              </p>
              {peer.paired && (
                <Button onClick={() => switchTo(peer.id)}>
                  进入远端工作台
                </Button>
              )}
              <Input
                aria-label="远端配对码"
                type="password"
                autoComplete="off"
                placeholder="远端 core 启动时显示的配对码"
                value={code}
                onChange={(e) => setCode(e.target.value)}
              />
              <Button
                disabled={busy || !code}
                onClick={() => void connect(true)}
              >
                确认机器并配对
              </Button>
            </>
          )}
          {error && <p role="alert">{error}</p>}
        </DialogContent>
      </Dialog>
    </>
  );
}
