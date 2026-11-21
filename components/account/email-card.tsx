"use client";

/**
 * GA SET-3U1 (C-SET15, C-SET22, D-SET-17) · «Email de acceso»: el propio, entero, y el pedido de cambio. Mismo
 * componente en `/cuenta/seguridad` y en la pestaña «Seguridad» de Configuración.
 *
 * - Pedir el cambio va en un Drawer con dirty-guard: email nuevo + contraseña actual (T1) y, con 2FA, el código
 *   (step-up, C-SET13). El email NO cambia acá: se manda un link al buzón nuevo que se confirma con la sesión iniciada
 *   (C-SET17, `app/cuenta/email/confirmar`).
 * - Sin oráculo (C-SET15.6-.7, T5): la respuesta es la misma esté libre o no el email; la pantalla muestra «Te mandamos
 *   un link a j***@dominio. Vence en una hora.» con el `sentTo` enmascarado que devuelve el server, en los dos casos.
 * - Cuentas con Google o Facebook (`canChangeEmail: false`, D-SET-17): no se ofrece el cambio y se explica por qué.
 */
import { useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { Drawer } from "@/components/ui/drawer";
import { Field } from "@/components/ui/field";
import { PasswordInput } from "@/components/ui/password-input";
import { useSaveAction } from "@/hooks/use-save-action";
import { cancelOwnEmailChange, requestOwnEmailChange } from "@/lib/account-security";
import { ACCOUNT_COPY, ACCOUNT_EVENT_LABELS, type AccountSecurityOverview } from "@/lib/account-security-types";
import { formatSecurityTime, SecurityError, SecurityNotice, SecurityRow } from "./security-parts";

export const EMAIL_COPY = {
  title: "Email de acceso",
  hint: "Con este email entrás a tu cuenta.",
  open: "Cambiar email",
  drawerTitle: "Cambiar email",
  newEmail: "Email nuevo",
  current: "Tu contraseña actual",
  explain: "Te mandamos un link a ese email para confirmarlo. Hasta que lo confirmes, seguís entrando con el de siempre.",
  send: "Mandar link",
  sending: "Mandando…",
  cancel: "Cancelar",
  dirty: "Tenés el cambio de email a medio escribir. Si cerrás, se borra.",
  errorTitle: "No se pidió el cambio",
  sentNow: (to: string) => `Te mandamos un link a ${to}. Vence en una hora.`,
  pending: (to: string, until: string) => `Te mandamos un link a ${to}. Vence a las ${until}.`,
  cancelChange: "Cancelar el cambio",
  cancelling: "Cancelando…",
  cancelErrorTitle: "No se canceló el cambio",
  retry: "Reintentar",
  retrying: "Cargando…",
} as const;

type Pending = AccountSecurityOverview["pendingEmailChange"];

/** El texto del pedido pendiente: el literal «Vence en una hora.» recién pedido; si no, la hora de vencimiento. Puro. */
export function pendingEmailText(p: NonNullable<Pending>, justSent: boolean): string {
  return justSent ? EMAIL_COPY.sentNow(p.toMasked) : EMAIL_COPY.pending(p.toMasked, formatSecurityTime(p.expiresAt));
}

/**
 * C7-ZA-1 / C7-QA-3: el texto bajo el email según por qué no se puede cambiar (`emailLocked`). Antes todo «no se puede»
 * decía «Entrás con …» (con el proveedor vacío para un paciente con portal o si Auth no respondía). Puro.
 */
export function emailLockedHint(
  emailLocked: AccountSecurityOverview["emailLocked"] | undefined,
  canChangeEmail: boolean,
  oauthProviders: readonly string[]
): string {
  if (canChangeEmail) return EMAIL_COPY.hint;
  if (emailLocked === "portal") return ACCOUNT_COPY.portalEmail;
  if (emailLocked === "unknown") return ACCOUNT_COPY.emailUnknown;
  return ACCOUNT_COPY.oauthEmail(oauthProviders[0] ?? "");
}

export function EmailCard({
  email,
  canChangeEmail,
  emailLocked = null,
  oauthProviders,
  pendingEmailChange,
  onChanged,
  onRetry,
}: Pick<AccountSecurityOverview, "email" | "canChangeEmail" | "oauthProviders" | "pendingEmailChange"> &
  Partial<Pick<AccountSecurityOverview, "emailLocked">> & {
    onChanged?: () => void;
    /** C7-ZA-1: con `emailLocked: "unknown"`, «Reintentar» vuelve a pedir el resumen (default: `onChanged`). */
    onRetry?: () => void | Promise<void>;
  }) {
  const [retrying, setRetrying] = useState(false);
  const [open, setOpen] = useState(false);
  const [newEmail, setNewEmail] = useState("");
  const [current, setCurrent] = useState("");
  // Regla (b) de `useSaveAction`: lo que devolvió la última action de ESTA pantalla manda sobre la prop (que llega con
  // la recarga del panel o el refresh de la página); sin ninguna, la prop.
  const [local, setLocal] = useState<{ value: Pending; justSent: boolean } | null>(null);
  const pending = local ?? { value: pendingEmailChange, justSent: false };
  const save = useSaveAction({ errorTo: "inline", errorTitle: EMAIL_COPY.errorTitle });
  const cancelSave = useSaveAction({ errorTitle: EMAIL_COPY.cancelErrorTitle });
  const confirm = useConfirm();
  const dirty = newEmail.length > 0 || current.length > 0;

  const close = () => {
    setOpen(false);
    setNewEmail("");
    setCurrent("");
    save.clearError();
  };
  const cancel = async () => {
    if (dirty && !(await confirm({ title: "¿Descartar?", message: EMAIL_COPY.dirty, confirmLabel: "Descartar", tone: "danger" }))) return;
    close();
  };

  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (save.busy || !newEmail.trim() || !current) return;
    const out = await save.run(() => requestOwnEmailChange({ newEmail: newEmail.trim(), currentPassword: current }), {
      key: "email",
      stepUp: true,
    });
    if (out.kind !== "ok") return;
    close();
    const value = { toMasked: out.data.sentTo, expiresAt: new Date(Date.now() + out.data.expiresInS * 1000).toISOString() };
    setLocal({ value, justSent: true });
    onChanged?.();
  };

  const cancelChange = async () => {
    const out = await cancelSave.run(() => cancelOwnEmailChange(), {
      key: "cancel",
      success: ACCOUNT_EVENT_LABELS["account.email_change_cancelled"],
    });
    if (out.kind !== "ok") return;
    setLocal({ value: null, justSent: false });
    onChanged?.();
  };

  const fe = save.fieldErrors;
  const live = pending.value;
  return (
    <SecurityRow
      title={EMAIL_COPY.title}
      hint={
        <>
          <strong style={{ color: "var(--navy-900)", fontWeight: 600, overflowWrap: "anywhere" }} data-security-email>
            {email}
          </strong>
          <br />
          {emailLockedHint(emailLocked, canChangeEmail, oauthProviders)}
        </>
      }
      data-set-home="email-acceso"
      data-security-row="email"
    >
      {!canChangeEmail && emailLocked === "unknown" && (onRetry ?? onChanged) && (
        <div>
          <Button
            variant="ghost"
            size="sm"
            busy={retrying}
            busyText={EMAIL_COPY.retrying}
            data-security-email-retry=""
            onClick={async () => {
              setRetrying(true);
              try {
                await (onRetry ?? onChanged)?.();
              } finally {
                setRetrying(false);
              }
            }}
          >
            {EMAIL_COPY.retry}
          </Button>
        </div>
      )}
      {canChangeEmail && (
        <div style={{ display: "grid", gap: 10 }}>
          {live && (
            <SecurityNotice data-security-notice="email-pending">
              <span>{pendingEmailText(live, pending.justSent)}</span>
              <div>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => void cancelChange()}
                  busy={cancelSave.isBusy("cancel")}
                  busyText={EMAIL_COPY.cancelling}
                  disabled={cancelSave.busy || save.busy}
                >
                  {EMAIL_COPY.cancelChange}
                </Button>
              </div>
            </SecurityNotice>
          )}
          <div>
            <Button variant="ghost" onClick={() => setOpen(true)} disabled={save.busy || cancelSave.busy}>
              {EMAIL_COPY.open}
            </Button>
          </div>
          <Drawer open={open} onClose={close} title={EMAIL_COPY.drawerTitle} dirty={dirty} dirtyMessage={EMAIL_COPY.dirty}>
            <form onSubmit={submit} style={{ display: "grid", gap: 14 }} data-security-form="email" noValidate>
              <p style={{ margin: 0, fontSize: 13, color: "var(--navy-700)", lineHeight: 1.5 }}>{EMAIL_COPY.explain}</p>
              {save.error && <SecurityError>{save.error}</SecurityError>}
              <Field id="sec-new-email" label={EMAIL_COPY.newEmail} error={fe?.newEmail?.[0]}>
                <input
                  className="k-input"
                  type="email"
                  inputMode="email"
                  autoComplete="email"
                  autoCapitalize="none"
                  spellCheck={false}
                  name="newEmail"
                  value={newEmail}
                  onChange={(e) => setNewEmail(e.target.value)}
                  disabled={save.busy}
                  maxLength={120}
                  required
                />
              </Field>
              <Field id="sec-email-password" label={EMAIL_COPY.current} error={fe?.currentPassword?.[0]}>
                <PasswordInput
                  autoComplete="current-password"
                  name="currentPassword"
                  value={current}
                  onChange={(e) => setCurrent(e.target.value)}
                  disabled={save.busy}
                  maxLength={200}
                  required
                />
              </Field>
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                <Button
                  type="submit"
                  variant="primary"
                  busy={save.isBusy("email")}
                  busyText={EMAIL_COPY.sending}
                  disabled={save.busy || !newEmail.trim() || !current}
                >
                  {EMAIL_COPY.send}
                </Button>
                <Button type="button" variant="ghost" onClick={() => void cancel()} disabled={save.busy}>
                  {EMAIL_COPY.cancel}
                </Button>
              </div>
            </form>
          </Drawer>
        </div>
      )}
    </SecurityRow>
  );
}
