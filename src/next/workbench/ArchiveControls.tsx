import { useState, useEffect } from "react";
import { apiClient } from "../../../packages/client-runtime/api";
type BotRow = {
  id: string;
  title: string;
  active?: boolean;
  changed?: boolean;
};
type Report = {
  proof: string;
  blocked: string | null;
  warnings: string[];
  active: string[];
  reason: string;
  strict: boolean;
  tighter: boolean;
};
type Service = {
  kind: string;
  name: string;
  masked: string;
  copy: boolean;
  description: string;
};
type Instance = { id: string; kind: string };
function Services({ path, source }: { path: string; source: string }) {
  const [services, list] = useState<Service[]>([]);
  const [error, fail] = useState("");
  const [busy, lock] = useState(false);
  useEffect(() => {
    let live = true;
    void apiClient()
      .request<{ services: Service[] }>(path)
      .then(
        (d) => {
          if (live) list(d.services);
        },
        () => {
          if (live) fail("无法读取绑定状态");
        },
      );
    return () => {
      live = false;
    };
  }, [path]);
  return (
    <details>
      <summary>逐项重新绑定</summary>
      <p>
        绑定 MCP
        可能启动本地程序或把资料发给外部服务。只确认你核对过的服务。新配置将替换这一项的现有绑定。
      </p>
      {error && <p role="alert">{error}</p>}
      {services.map((s) => (
        <form
          key={s.kind + s.name}
          onSubmit={async (e) => {
            e.preventDefault();
            const form = e.currentTarget,
              d = new FormData(form);
            const copy = d.get("mode") === "copy";
            lock(true);
            fail("");
            try {
              const config = copy
                ? undefined
                : JSON.parse(String(d.get("config")));
              const result = await apiClient().request<{ services: Service[] }>(
                path,
                {
                  method: "POST",
                  body: {
                    kind: s.kind,
                    name: s.name,
                    confirm: d.has("confirm"),
                    ...(copy ? { copy, source } : { config }),
                  },
                },
              );
              list(result.services);
              form.reset();
            } catch {
              fail("绑定未完成，请核对副本摘要、配置和原会话");
            } finally {
              lock(false);
            }
          }}
        >
          <fieldset disabled={busy}>
            <legend>
              {s.kind} · {s.name} · {s.description} · {s.masked}
            </legend>
            <select name="mode" aria-label="绑定方式">
              <option value="manual">重新填写</option>
              {s.copy && source && (
                <option value="copy">核对并读取所选副本</option>
              )}
            </select>
            <input
              type="password"
              autoComplete="off"
              name="config"
              aria-label="服务 JSON"
              placeholder={
                s.kind === "mcp"
                  ? "MCP 配置 JSON"
                  : "apiKey、sessionId、userId 的 JSON"
              }
            />
            <label>
              <input type="checkbox" required name="confirm" />
              我已核对并确认绑定 {s.name}
            </label>
            <button>仅绑定此服务</button>
          </fieldset>
        </form>
      ))}
    </details>
  );
}
export function ArchiveControls({
  row,
  source,
  done,
}: {
  row: BotRow;
  source: string;
  done: () => void;
}) {
  const path = "/legacy/" + row.id;
  const [instances, set] = useState<Instance[]>([]);
  const [preview, show] = useState<Report>();
  const [error, fail] = useState("");
  const [busy, lock] = useState(false);
  async function load() {
    try {
      const data = await apiClient().request<{ instances: Instance[] }>(
        "/agents",
      );
      set(
        data.instances.filter((i) => ["claudeCode", "codex"].includes(i.kind)),
      );
    } catch {
      fail("无法读取本机实例");
    }
  }
  if (row.active) return <Services path={path + "/services"} source={source} />;
  return (
    <details
      onToggle={(e) => {
        if (e.currentTarget.open && !instances.length) void load();
      }}
    >
      <summary>
        {row.changed ? "保留了首次版本 · 选择并激活" : "只读 · 激活助手"}
      </summary>
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          const d = new FormData(e.currentTarget);
          const i = instances[Number(d.get("instance"))];
          if (!i || !source) return;
          lock(true);
          fail("");
          try {
            const result = await apiClient().request<
              Report & { activated?: boolean }
            >(path + "/activate", {
              method: "POST",
              body: {
                copy: true,
                source,
                name: d.get("name"),
                version: d.get("version"),
                agent: i.kind,
                instance: i.id,
                ...(preview
                  ? {
                      proof: preview.proof,
                      confirm: d.has("confirm"),
                      interrupt: d.has("interrupt"),
                      relax: d.has("relax"),
                    }
                  : {}),
              },
            });
            if (result.activated) done();
            else show(result);
          } catch (e) {
            fail(e instanceof Error ? e.message : "请重新预检");
            show(undefined);
          } finally {
            lock(false);
          }
        }}
      >
        <fieldset disabled={busy}>
          <input
            name="name"
            required
            aria-label="助手名称"
            maxLength={128}
            defaultValue={row.title}
            onChange={() => show(undefined)}
          />
          <select
            name="version"
            aria-label="选择档案版本"
            onChange={() => show(undefined)}
          >
            <option value="first">首次版本</option>
            {row.changed && (
              <option value="latest">最新版本（含人格、开关及权限）</option>
            )}
          </select>
          <select
            required
            name="instance"
            defaultValue=""
            onChange={() => show(undefined)}
            aria-label="实际运行实例"
          >
            <option value="">选择本机实例</option>
            {instances.map((i, index) => (
              <option key={i.id} value={index}>
                {i.kind} · {i.id}
              </option>
            ))}
          </select>
          {!source && <p>请先选择并确认离线副本。</p>}
          {preview && (
            <section key={preview.proof}>
              <p>
                {preview.blocked ||
                  preview.reason ||
                  (preview.strict
                    ? "按原设置禁用全部工具"
                    : "按新版审批规则运行")}
              </p>
              {preview.tighter && <p>新版本不再自动批准。</p>}
              {preview.active.map((s) => (
                <p key={s}>{s}</p>
              ))}
              {!!preview.active.length && (
                <label>
                  <input required name="interrupt" type="checkbox" />
                  以中断状态保留以上任务，不自动重试
                </label>
              )}
              {!!preview.warnings.length && (
                <details open={!preview.strict}>
                  <summary>权限变更</summary>
                  {preview.warnings.map((s) => (
                    <p key={s}>{s}</p>
                  ))}
                  <label>
                    <input
                      required={!preview.strict}
                      name="relax"
                      type="checkbox"
                    />
                    仅对这个助手按新版默认权限启用
                  </label>
                </details>
              )}
              {!preview.blocked && (
                <label>
                  <input required name="confirm" type="checkbox" />
                  确认激活此助手，新内容不写回旧库
                </label>
              )}
            </section>
          )}
          <button disabled={!source || !!preview?.blocked}>
            {preview ? "确认激活" : "激活预检"}
          </button>
          {preview && (
            <button type="button" onClick={() => show(undefined)}>
              重新预检
            </button>
          )}
          {error && <p role="alert">{error}</p>}
        </fieldset>
      </form>
    </details>
  );
}
export function ArchiveMessages({ id }: { id: string }) {
  const path = "/legacy/" + id + "/message";
  const [items, set] = useState<
    { id: string; prompt: string; status: string }[]
  >([]);
  const [request, renew] = useState(() => crypto.randomUUID());
  const [busy, lock] = useState(false);
  const [error, fail] = useState("");
  useEffect(() => {
    let live = true;
    void apiClient()
      .request<{ messages: typeof items }>(path)
      .then(
        (d) => {
          if (live) set(d.messages);
        },
        () => {
          if (live) fail("读取后续任务失败");
        },
      );
    return () => {
      live = false;
    };
  }, [path, request]);
  return (
    <section>
      {items.map((m) => (
        <p key={m.id}>
          {m.prompt} · {m.status}
        </p>
      ))}
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          const form = e.currentTarget;
          lock(true);
          fail("");
          try {
            await apiClient().request(path, {
              method: "POST",
              body: { message: new FormData(form).get("message"), request },
            });
            renew(crypto.randomUUID());
            form.reset();
          } catch {
            fail("未发送，请核对接管和激活状态");
          } finally {
            lock(false);
          }
        }}
      >
        <p>新消息进入独立回合，不重放旧记录。回复可在 Bot 主页查看。</p>
        <textarea
          required
          name="message"
          disabled={busy}
          maxLength={12000}
          aria-label="归档后续消息"
        />
        <button disabled={busy}>发送新消息</button>
        {error && <p role="alert">{error}</p>}
      </form>
    </section>
  );
}
