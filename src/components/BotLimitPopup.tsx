import { useEffect } from "react";
import { createPortal } from "react-dom";
import { X } from "lucide-react";
import { botRoom, closeBotLimit, useBotLimitOpen } from "@/lib/bot-limit";
import { cn } from "@/lib/cn";
import { t } from "@/lib/i18n";
import { useStore } from "@/state/store";
import { MascotAvatar } from "./Avatar";
import { PRIMARY_BUTTON } from "./NoticeCard";

const POPUP = "[data-bot-limit-popup]";
const TITLE = "bot-limit-title";
const LAYER = "z-[80]";

export function BotLimitPopup() {
  return useBotLimitOpen() ? <BotLimitDialog onClose={closeBotLimit} /> : null;
}

function BotLimitDialog({ onClose }: { onClose: () => void }) {
  const { state } = useStore();
  const limit = state.config?.botLimit;
  const noRoom = limit !== undefined && botRoom(state) === 0;

  useEffect(() => {
    document.querySelector<HTMLElement>(`${POPUP} button`)?.focus();
  }, []);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const root = document.querySelector<HTMLElement>(POPUP);
      if (!root) return;
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        onClose();
        return;
      }
      if (event.key !== "Tab") return;
      event.preventDefault();
      event.stopPropagation();
      const controls = [...root.querySelectorAll<HTMLButtonElement>("button")].filter((button) => !button.disabled);
      const at = controls.indexOf(document.activeElement as HTMLButtonElement), step = event.shiftKey ? -1 : 1;
      controls[at === -1 ? (step > 0 ? 0 : controls.length - 1) : (at + step + controls.length) % controls.length]?.focus();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onClose]);

  const title = noRoom ? t("botLimit.title", { count: limit }) : t("botLimit.titleTooMany");

  return createPortal(<>
      <div className={cn("ui-scrim fixed inset-0 flex items-center justify-center p-4 motion-reduce:animate-none", LAYER)}>
        <div role="dialog" aria-modal="true" aria-labelledby={TITLE} data-bot-limit-popup=""
          className="ui-modal animate-pop-in relative flex w-[min(380px,calc(100vw-32px))] flex-col items-center border-0 px-6 pb-3 pt-8 text-center text-ink motion-reduce:animate-none">
          <div aria-hidden="true"><MascotAvatar color="chrome" size={52} state="idle" animated={false} /></div>
          <h2 id={TITLE} className="mt-5 text-[19px] font-semibold text-ink">{title}</h2>
          <button type="button" onClick={onClose} className={cn(PRIMARY_BUTTON, "mt-5 w-full justify-center")}>{t("common.close")}</button>
          <button type="button" onClick={onClose} aria-label={t("common.close")} className="ui-icon-button absolute end-3 top-3"><X size={16} /></button>
        </div>
      </div>
  </>, document.body);
}
