"use client";

import { useActionState } from "react";
import { startGuestExperienceAction, type GuestEntryState } from "./guest-actions";

export function GuestEntryButton({
  variant,
  disabled = false,
}: {
  variant: "hero" | "panel";
  disabled?: boolean;
}) {
  const [state, formAction, pending] = useActionState<GuestEntryState, FormData>(
    startGuestExperienceAction,
    null,
  );
  const hero = variant === "hero";
  const busy = pending || disabled;

  return (
    <form action={formAction} className={hero ? "gate-guest-form" : "guest-entry-panel"}>
      <button
        type="submit"
        disabled={busy}
        tabIndex={disabled ? -1 : 0}
        className={hero ? "gate-cta gate-cta-guest" : "ac-btn ac-btn-ghost guest-panel-btn"}
      >
        {pending ? "正在准备体验…" : "免注册体验（5 小时）"}
      </button>
      {state?.error && <p className="msg-err mt-2 text-center text-xs">{state.error}</p>}
    </form>
  );
}
