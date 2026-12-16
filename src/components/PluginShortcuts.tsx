import { ChevronRight, Puzzle, Users } from "lucide-react";
import { t } from "@/lib/i18n";

export function PluginShortcuts({ extensions, platforms }: { extensions: () => void; platforms: () => void }) {
  return (
    <div className="mb-4 grid gap-2 @container sm:grid-cols-2">
      <button
        type="button"
        data-apps-entry="extensions"
        onClick={extensions}
        className="flex items-center gap-3 rounded-xl border border-hairline/40 bg-control/30 px-3.5 py-3 text-left transition-colors hover:bg-raised"
      >
        <Puzzle size={20} className="shrink-0 text-accent" />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[14px] font-semibold text-ink">{t("extensions.title")}</span>
          <span className="block truncate text-[12px] text-ink-secondary">{t("extensions.subtitle")}</span>
        </span>
        <ChevronRight size={16} aria-hidden="true" className="shrink-0 text-ink-secondary rtl:-scale-x-100" />
      </button>
      <button
        type="button"
        data-apps-entry="platforms"
        onClick={platforms}
        className="flex items-center gap-3 rounded-xl border border-hairline/40 bg-control/30 px-3.5 py-3 text-left transition-colors hover:bg-raised"
      >
        <Users size={20} className="shrink-0 text-accent" />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[14px] font-semibold text-ink">{t("platforms.title")}</span>
          <span className="block truncate text-[12px] text-ink-secondary">{t("platforms.subtitle")}</span>
        </span>
        <ChevronRight size={16} aria-hidden="true" className="shrink-0 text-ink-secondary rtl:-scale-x-100" />
      </button>
    </div>
  );
}
