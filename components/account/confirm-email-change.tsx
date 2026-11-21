"use client";

/**
 * GA SET-3U2 (C-SET17) · el botón «Confirmar el cambio» de `/cuenta/email/confirmar`. La página (server) ya validó el
 * link en el GET y NO cambió nada (T4: un escáner de correo que abre el link no confirma); el cambio es este POST con
 * la sesión de la cuenta (T3). Con 2FA el server pide el código (C-SET17.4, segunda prueba en el momento del cambio):
 * `useSaveAction({ stepUp: true })` abre el modal y reintenta una vez.
 *
 * Si sale bien, el server ya cerró TODAS las sesiones y borró las cookies (C-SET17.10): se va al login con
 * `?reason=email_changed`. El destino lo da el server, pero solo se sigue si es el login (nunca un path ajeno).
 */
import { Button, buttonClassName } from "@/components/ui/button";
import { StepUpProvider } from "@/components/account/step-up-modal";
import { useSaveAction } from "@/hooks/use-save-action";
import { confirmOwnEmailChange } from "@/lib/account-security";
import { LOGIN_REASON } from "@/lib/account-security-types";

export const CONFIRM_EMAIL_COPY = {
  confirm: "Confirmar el cambio",
  confirming: "Confirmando…",
  cancel: "Cancelar",
  errorTitle: "No se cambió tu email",
} as const;

const EMAIL_CHANGED_LOGIN = `/login?reason=${LOGIN_REASON.emailChanged}`;

/** El destino después de confirmar: el del server si es el login; si no, el fijo. Puro, para el test. */
export function confirmRedirectOf(redirectTo: unknown): string {
  if (typeof redirectTo !== "string") return EMAIL_CHANGED_LOGIN;
  return redirectTo === "/login" || redirectTo.startsWith("/login?") ? redirectTo : EMAIL_CHANGED_LOGIN;
}

export function ConfirmEmailChange(props: { token: string; cancelHref: string }) {
  return (
    <StepUpProvider>
      <ConfirmEmailChangeInner {...props} />
    </StepUpProvider>
  );
}

function ConfirmEmailChangeInner({ token, cancelHref }: { token: string; cancelHref: string }) {
  const save = useSaveAction({ errorTo: "inline", errorTitle: CONFIRM_EMAIL_COPY.errorTitle });
  const onConfirm = () =>
    void save.run(() => confirmOwnEmailChange({ token }), {
      key: "confirm",
      stepUp: true,
      navigateTo: (d) => ({ href: confirmRedirectOf(d?.redirectTo), replace: true }),
    });
  return (
    <div style={{ display: "grid", gap: 12 }} data-confirm-email-change>
      {save.error && (
        <p role="alert" style={{ margin: 0, color: "var(--danger-fg)", fontSize: 13 }}>
          {save.error}
        </p>
      )}
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
        <Button variant="primary" onClick={onConfirm} busy={save.isBusy("confirm")} busyText={CONFIRM_EMAIL_COPY.confirming} disabled={save.busy}>
          {CONFIRM_EMAIL_COPY.confirm}
        </Button>
        <a href={cancelHref} className={buttonClassName({ variant: "ghost" })}>
          {CONFIRM_EMAIL_COPY.cancel}
        </a>
      </div>
    </div>
  );
}
