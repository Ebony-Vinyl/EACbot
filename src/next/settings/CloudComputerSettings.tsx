/**
 * The cloud computer section: add a computer the person owns, test it, and
 * remove it.
 *
 * The form collects connection facts only. There is no password field and no
 * private-key field anywhere on this screen, because the environment agent
 * resolves credentials itself: a key typed into a browser is a key in a
 * browser's memory, its devtools and its crash dumps. This application owns
 * its own known-hosts file and generates it in its data directory, so a person
 * never names a path for it, and a sign-in mode belongs to an agent instance,
 * so it is chosen in Agent settings.
 */
import { useRef, useState, type ReactNode } from "react";

import { RemoteHostInventory } from "./RemoteHostInventory";
import { createApiClient } from "../../../packages/client-runtime/http";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/field";
import { cn } from "@/lib/cn";
import { t } from "@/lib/i18n";
import { actionFailureMessage, environmentActions, useEnvironments } from "../personal/foundation.ts";
import type { Loadable } from "../personal/port.ts";
import { LoadableView } from "../personal/ui.tsx";
import {
  EMPTY_DRAFT, describeConnection, environmentRequest, hasPin, hostKeyWarning, parsePort, validateDraft,
  type ConnectionReport, type DraftField, type EnvironmentRecord, type FieldErrors, type SshDraft,
} from "./environment.ts";

/** Re-reads the list after a change. A list that was not ready has nothing to
 * refresh, and its own retry is the way back. */
function refreshIfReady(state: Loadable<unknown>): void {
  if (state.status === "ready") state.refresh();
}

const STATUS_TONE: Readonly<Record<string, string>> = {
  online: "bg-success/15 text-success",
  hostKeyChanged: "bg-danger/15 text-danger",
  offline: "bg-warning/15 text-warning",
};

export function CloudComputerSettings({ revealConnections = false }: { revealConnections?: boolean }): ReactNode {
  const environments = useEnvironments();
  const [adding, setAdding] = useState(revealConnections);
  const [managing, setManaging] = useState(false);
  const operationPending = useRef(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [report, setReport] = useState<{ readonly id: string; readonly report: ConnectionReport } | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [confirmingRemove, setConfirmingRemove] = useState<EnvironmentRecord | null>(null);

  const test = async (id: string): Promise<void> => {
    if (operationPending.current) return;
    operationPending.current = true;
    setBusyId(id);
    setFailure(null);
    try {
      const result = await environmentActions.test(id);
      setReport({ id, report: result });
      refreshIfReady(environments);
    } catch (error) {
      setFailure(actionFailureMessage(error));
    } finally {
      operationPending.current = false;
      setBusyId(null);
    }
  };

  const remove = async (record: EnvironmentRecord): Promise<void> => {
    if (operationPending.current) return;
    operationPending.current = true;
    setBusyId(record.id);
    setFailure(null);
    try {
      await environmentActions.remove(record.id);
      setConfirmingRemove(null);
      refreshIfReady(environments);
    } catch (error) {
      setFailure(actionFailureMessage(error));
    } finally {
      operationPending.current = false;
      setBusyId(null);
    }
  };

  return (
    <section className="neutral-resource-page overflow-y-auto" data-testid="cloud-computer-settings">
      <header className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="flex min-w-0 flex-col gap-1">
          <h2 className="neutral-resource-title">{t("sidebar.nav.computers")}</h2>
          <p className="text-[12px] leading-relaxed text-ink-secondary">{t("cloudComputer.connectionHint")}</p>
        </div>
        {!adding && <Button variant="primary" size="sm" onClick={() => setAdding(true)}>{t("cloudComputer.configure")}</Button>}
      </header>

      {failure !== null && <Notice title="操作没有完成" detail={failure} onDismiss={() => setFailure(null)} />}

      <LoadableView state={environments} label="正在读取已连接的电脑" what="云电脑设置">
        {(records) => {
          const computers = records.filter(record => record.kind !== "local");
          return <>
            {adding && <div>
              <AddComputerForm onCancel={() => setAdding(false)} onAdded={() => {
                setAdding(false);
                refreshIfReady(environments);
              }} />
            </div>}
            {computers.length === 0 && !adding && <Card className="flex flex-col items-start gap-2 p-4" data-testid="cloud-computer-empty">
              <p className="text-[12px] font-medium text-ink">{t("cloudComputer.notConfigured")}</p>
              <p className="text-[11px] leading-relaxed text-ink-secondary">
                任何支持 SSH 的 Linux 电脑都可以。需要主机地址、端口、一个非 root 账号，以及那台电脑打印的主机指纹。
              </p>
            </Card>}
            {computers.length > 0 && <div className="mt-4 flex flex-col gap-2">
              {computers.map((record) => <ComputerRow
                key={record.id}
                record={record}
                busy={busyId !== null}
                report={report?.id === record.id ? report.report : record.lastTest}
                onTest={() => void test(record.id)}
                onRemove={() => setConfirmingRemove(record)}
              />)}
            </div>}
          </>;
        }}
      </LoadableView>

      <details className="mt-5 border-t border-hairline pt-4" onToggle={event => setManaging(event.currentTarget.open)}>
        <summary className="cursor-pointer text-sm text-ink-secondary">{t("cloudComputer.desktopManagement")}</summary>
        {managing && <div className="mt-3"><RemoteHostInventory /></div>}
      </details>

      <Dialog open={confirmingRemove !== null} onOpenChange={(open) => !open && setConfirmingRemove(null)}>
        <DialogContent className="max-w-[460px]">
          <DialogTitle>删除这台电脑？</DialogTitle>
          <p className="mt-2 text-[11px] leading-relaxed text-ink-secondary">
            {confirmingRemove === null
              ? ""
              : `删除 ${confirmingRemove.label} 会移除它的连接记录和固定的主机指纹。这台电脑上的 Agent 和任务不会被改动。要重新连接，就按同样的信息重新添加，并再次确认指纹。`}
          </p>
          <div className="mt-4 flex justify-end gap-1.5">
            <Button variant="ghost" size="sm" onClick={() => setConfirmingRemove(null)}>
              取消
            </Button>
            <Button
              variant="danger"
              size="sm"
              disabled={busyId !== null}
              onClick={() => confirmingRemove !== null && void remove(confirmingRemove)}
            >
              删除
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </section>
  );
}

function ComputerRow({
  record,
  busy,
  report,
  onTest,
  onRemove,
}: {
  readonly record: EnvironmentRecord;
  readonly busy: boolean;
  readonly report: ConnectionReport | undefined;
  readonly onTest: () => void;
  readonly onRemove: () => void;
}): ReactNode {
  const described = describeConnection(report);
  const changed = hostKeyWarning(record.status);
  return (
    <Card className="flex flex-col gap-2 p-4" data-testid={`computer-row-${record.id}`}>
      <div className="flex flex-wrap items-center gap-2">
        <span className="min-w-0 truncate text-[12px] font-medium text-ink">{record.label}</span>
        <span
          className={cn(
            "rounded-full px-2 py-0.5 text-[10px]",
            STATUS_TONE[record.status ?? "unknown"] ?? "bg-raised text-ink-secondary",
          )}
        >
          {record.status ?? "unknown"}
        </span>
        <span className="font-mono text-[10px] text-ink-secondary">
          {record.kind === "local" ? "本机 · 自动连接" : `${record.user}@${record.host}:${record.port}`}
        </span>
      </div>
      <p className="break-all font-mono text-[10px] text-ink-secondary">
        {record.kind === "local" ? "本地执行，无需 SSH 或配对码" : hasPin(record) ? record.hostKeyFingerprint : "没有记录主机指纹"}
      </p>
      <p className={cn("text-[10px]", described.tone === "success" ? "text-success" : "text-ink-secondary")}>{described.text}</p>
      {changed !== undefined && <Notice title="主机指纹变了" detail={changed} />}
      <div className="flex flex-wrap items-center gap-1.5">
        <Button variant="secondary" size="sm" disabled={busy} onClick={onTest}>
          {busy ? "测试中…" : "测试连接"}
        </Button>
        {record.kind !== "local" && <Button variant="ghost" size="sm" disabled={busy} onClick={onRemove}>
          删除
        </Button>}
      </div>
    </Card>
  );
}

function AddComputerForm({ onCancel, onAdded }: { readonly onCancel: () => void; readonly onAdded: () => void }): ReactNode {
  const [draft, setDraft] = useState<SshDraft>(EMPTY_DRAFT);
  const [errors, setErrors] = useState<FieldErrors>({});
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);

  const [pins, setPins] = useState<{ target: string; values: string[] }>();
  const target = JSON.stringify([draft.host, draft.port]);
  const set = (field: DraftField) => (value: string) => setDraft((previous) => ({ ...previous, ...(["host","port"].includes(field) ? { fingerprint: "" } : {}), [field]: value }));

  const submit = async (): Promise<void> => {
    const found = validateDraft(draft);
    setErrors(found);
    if (Object.keys(found).length > 0) return;
    setSaving(true);
    setFailure(null);
    try {
      await environmentActions.create(environmentRequest(draft));
      onAdded();
    } catch (error) {
      setFailure(actionFailureMessage(error));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Card className="min-w-0 flex flex-col gap-3 p-4 max-sm:[&_input]:text-base pointer-coarse:[&_input]:text-base" data-testid="add-computer-form">
      <h3 className="text-sm font-semibold text-ink">{t("cloudComputer.configure")}</h3>
      <p className="text-[11px] leading-relaxed text-ink-secondary">{t("cloudComputer.authenticationHint")}</p>

      <div className="grid gap-3 sm:grid-cols-2">
        <FieldRow id="computer-label" label="名称" error={errors.label} required>
          <Input id="computer-label" autoFocus value={draft.label} onChange={(event) => set("label")(event.currentTarget.value)} placeholder="我的云电脑" />
        </FieldRow>
        <FieldRow id="computer-host" label="主机" error={errors.host} required>
          <Input id="computer-host" value={draft.host} onChange={(event) => set("host")(event.currentTarget.value)} placeholder="box.example.com 或 10.0.0.4" autoCapitalize="off" autoCorrect="off" spellCheck={false} />
        </FieldRow>
        <FieldRow id="computer-port" label="端口" error={errors.port} required>
          <Input
            id="computer-port"
            inputMode="numeric"
            value={draft.port}
            onChange={(event) => set("port")(event.currentTarget.value)}
            className={parsePort(draft.port) === undefined ? "border-danger/60" : undefined}
          />
        </FieldRow>
        <FieldRow id="computer-user" label="账号" error={errors.user} required>
          <Input
            id="computer-user"
            value={draft.user}
            onChange={(event) => set("user")(event.currentTarget.value)}
            placeholder="deploy"
            autoCapitalize="off"
          />
        </FieldRow>
        <div className="sm:col-span-2">
          <Button type="button" disabled={saving || !draft.host || !parsePort(draft.port)} onClick={async () => {
            setFailure(null);
            try {
              const result = await createApiClient().request<{ fingerprints: string[] }>("/machines/fingerprint", { method: "POST", body: { host: draft.host, port: parsePort(draft.port) } });
              setPins({ target, values: result.fingerprints });
            } catch (error) { setFailure(actionFailureMessage(error)); }
          }}>读取主机指纹（不发送凭据）</Button>
          {pins?.target === target && pins.values.map(pin => <button className="block break-all text-left" key={pin} type="button" onClick={() => set("fingerprint")(pin)}>已独立核对，选择 {pin}</button>)}
          <FieldRow id="computer-fingerprint" label="主机指纹" error={errors.fingerprint} required>
            <Input
              id="computer-fingerprint"
              value={draft.fingerprint}
              onChange={(event) => set("fingerprint")(event.currentTarget.value)}
              placeholder="SHA256:…"
              autoCapitalize="off"
              autoCorrect="off"
              spellCheck={false}
            />
          </FieldRow>
        </div>
      </div>
      <p className="text-[11px] leading-relaxed text-ink-secondary">
        {t("cloudComputer.fingerprintHint")} <code className="break-all">ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub</code>
      </p>

      {failure !== null && <Notice title="没能保存" detail={failure} />}

      <div className="flex flex-wrap items-center gap-2">
        <Button variant="primary" size="sm" className="max-sm:min-h-11 pointer-coarse:min-h-11" disabled={saving} onClick={() => void submit()}>
          {saving ? "保存中…" : "保存并连接"}
        </Button>
        <Button variant="ghost" size="sm" className="max-sm:min-h-11 pointer-coarse:min-h-11" disabled={saving} onClick={onCancel}>
          取消
        </Button>
      </div>
    </Card>
  );
}

function Notice({ title, detail, onDismiss }: { readonly title: string; readonly detail: string; readonly onDismiss?: () => void }): ReactNode {
  return (
    <div role="alert" className="flex items-start gap-2 rounded-lg border border-danger/30 bg-danger/10 px-3 py-2">
      <div className="min-w-0 flex-1">
        <p className="text-[11px] font-medium text-danger">{title}</p>
        <p className="mt-0.5 text-[10px] leading-relaxed text-ink-secondary">{detail}</p>
      </div>
      {onDismiss !== undefined && (
        <button
          type="button"
          onClick={onDismiss}
          aria-label="关闭"
          className="shrink-0 cursor-pointer rounded px-1 text-[11px] text-ink-secondary transition-colors duration-150 hover:text-ink"
        >
          ×
        </button>
      )}
    </div>
  );
}

function FieldRow({
  id,
  label,
  error,
  required,
  children,
}: {
  readonly id: string;
  readonly label: string;
  readonly error: string | undefined;
  readonly required?: boolean;
  readonly children: ReactNode;
}): ReactNode {
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="text-[10px] uppercase tracking-wide text-ink-secondary">
        {label}
        {required === true && <span aria-hidden="true"> *</span>}
      </label>
      {children}
      {error !== undefined && <p className="text-[10px] text-danger">{error}</p>}
    </div>
  );
}
