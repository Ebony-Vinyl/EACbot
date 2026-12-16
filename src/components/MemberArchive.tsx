import { useState } from "react";
export function MemberArchive() {
  const [busy, set] = useState(false),
    [error, fail] = useState("");
  async function download() {
    set(true);
    fail("");
    try {
      const response = await fetch("/api/team/my-archive", {
        credentials: "same-origin",
        cache: "no-store",
        redirect: "error",
      });
      if (!response.ok) {
        const details = await response.json();
        fail([details.error, ...(details.issues ?? [])].join("\n"));
        return;
      }
      if (
        !response.headers
          .get("content-disposition")
          ?.includes("member-archive.json")
      )
        throw Error();
      const a = document.createElement("a");
      a.href = URL.createObjectURL(await response.blob());
      a.download = "member-archive.json";
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 60000);
    } catch {
      fail("导出失败，请检查登录状态后重试。");
    } finally {
      set(false);
    }
  }
  return (
    <section>
      <p>
        离开团队后个人资料会删除。请先导出私聊、个人记忆和附件，并在个人库中核对。共享附件只保留引用。
      </p>
      <button
        type="button"
        className="ui-button"
        disabled={busy}
        onClick={download}
      >
        {busy ? "正在导出…" : "导出我的私聊"}
      </button>
      {error && (
        <p role="alert" className="whitespace-pre-wrap text-danger">
          {error}
        </p>
      )}
    </section>
  );
}
