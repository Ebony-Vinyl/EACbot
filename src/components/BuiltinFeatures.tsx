import { useState } from "react";
import { hostFeatures } from "../../packages/plugin-sdk/builtin";
import { toggleFeature, useFeatureUnavailable, useFeatures } from "@/lib/builtin-features";
import { setLive2dEnabled, useLive2dEnabled } from "@/lib/live2d";
import { t } from "@/lib/i18n";
export function BuiltinFeatures() {
  const unavailable = useFeatureUnavailable();
  const features = useFeatures();
  const live = useLive2dEnabled();
  const [busy, lock] = useState(false);
  const [error, fail] = useState(false);
  const labels = {
    music: t("sidebar.nav.music"),
    health: t("nav.health"),
    home: t("neutral.home"),
    live2d: "Live2D",
  };
  return (
    <section className="my-3 rounded-xl border border-edge p-3 text-sm text-ink">
      <h3>{t("builtin.title")}</h3>
      {([...hostFeatures, "live2d"] as const).map((id) => {
        if (unavailable && id !== "live2d") return null;
        const enabled = id === "live2d" ? live : features[id];
        return (
          <label
            key={id}
            className="flex items-center justify-between gap-2 py-2"
          >
            {labels[id]}
            <input
              type="checkbox"
              checked={enabled}
              disabled={busy}
              onChange={async () => {
                if (id === "live2d") {
                  setLive2dEnabled(!live);
                  return;
                }
                lock(true);
                fail(false);
                try {
                  await toggleFeature(id, !enabled);
                } catch {
                  fail(true);
                } finally {
                  lock(false);
                }
              }}
            />
          </label>
        );
      })}
      {unavailable && <p role="alert">{t("builtin.unavailable")}</p>}
      {error && <p role="alert">{t("builtin.error")}</p>}
      <p className="text-xs text-ink-secondary">{t("builtin.independent")}</p>
    </section>
  );
}
