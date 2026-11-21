"use client";

/**
 * GA SET-3U1 (C-SET14, C-SET22, D-SET-17) · «Contraseña»: cambiarla con la sesión iniciada. Mismo componente en
 * `/cuenta/seguridad` y en la pestaña «Seguridad» de Configuración.
 *
 * - El formulario va en un Drawer con dirty-guard (AGENTS §5). Pide la contraseña actual (T1: una sesión robada no
 *   alcanza) y, si la persona tiene 2FA, el server corta con el step-up y `useSaveAction({ stepUp: true })` abre el
 *   modal del código y reintenta UNA vez (C-SET13).
 * - Las contraseñas viven solo en el estado del Drawer y se borran al cerrar o al terminar (C-SET14.10): nada va a la
 *   URL, a un toast ni a un log.
 * - Resultado (C-SET14.6/.7): `sessionKept: false` (el camino de [S28], que cierra todas) → al login con
 *   `?reason=password_changed`; `othersClosed: false` → el aviso y el botón de cerrar las otras sesiones. El cierre es
 *   en el acto (M42b): nunca «puede tardar hasta una hora».
 * - Quien entra con Google o Facebook y nunca creó una clave (D-SET-17) puede pedir el link para crearla
 *   (`sendOwnPasswordSetupLink`, al email de la propia cuenta: no recibe ningún email del cliente).
 */
import { useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { Drawer } from "@/components/ui/drawer";
import { Field } from "@/components/ui/field";
import { PasswordInput } from "@/components/ui/password-input";
import { useSaveAction } from "@/hooks/use-save-action";
import { changeOwnPassword, sendOwnPasswordSetupLink } from "@/lib/account-security";
import { ACCOUNT_COPY, LOGIN_REASON, oauthProviderLabel } from "@/lib/account-security-types";
import { SecurityError, SecurityNotice, SecurityRow } from "./security-parts";
import { SESSIONS_COPY, useCloseOtherSessions } from "./sessions-card";

export const PASSWORD_COPY = {
  title: "Contraseña",
  hint: "La que usás para entrar con tu email.",
  open: "Cambiar contraseña",
  drawerTitle: "Cambiar contraseña",
  current: "Contraseña actual",
  next: "Contraseña nueva",
  nextHint: "Mínimo 8 caracteres, con una letra y un número.",
  save: "Guardar contraseña",
  saving: "Guardando…",
  cancel: "Cancelar",
  dirty: "Tenés una contraseña a medio escribir. Si cerrás, se borra.",
  errorTitle: "No se cambió la contraseña",
  changedTitle: "Listo, cambiaste tu contraseña",
  setupHint: (provider: string) =>
    `¿Entrás con ${oauthProviderLabel(provider)} y nunca creaste una? Te mandamos un link para crearla.`,
  setupButton: "Mandame el link",
  setupSending: "Mandando…",
  setupSent: "Te mandamos el link a tu email. Abrilo para crear tu contraseña.",
  setupErrorTitle: "No se mandó el link",
} as const;

/** Adónde va la persona si el cambio cerró TODAS las sesiones (C-SET14.6). */
export const PASSWORD_CHANGED_LOGIN = `/login?reason=${LOGIN_REASON.passwordChanged}`;

type ChangeResult = { sessionKept: boolean; othersClosed: boolean };

/** El toast del éxito según el resultado (C-SET14.6/.7). Puro, para el test. */
export function passwordChangedToast(d: ChangeResult): string | { title: string; description: string } | null {
  if (!d.sessionKept) return null; // se va al login, que lo dice
  if (!d.othersClosed) return { title: PASSWORD_COPY.changedTitle, description: SESSIONS_COPY.notClosed };
  return ACCOUNT_COPY.passwordChanged;
}

export function PasswordCard({ oauthProviders, onChanged }: { oauthProviders: readonly string[]; onChanged?: () => void }) {
  const [open, setOpen] = useState(false);
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const save = useSaveAction({ errorTo: "inline", errorTitle: PASSWORD_COPY.errorTitle });
  const setup = useSaveAction({ errorTitle: PASSWORD_COPY.setupErrorTitle });
  const sessions = useCloseOtherSessions(onChanged);
  const confirm = useConfirm();
  const dirty = current.length > 0 || next.length > 0;
  const oauth = oauthProviders[0] ?? null;

  const close = () => {
    setOpen(false);
    setCurrent("");
    setNext("");
    save.clearError();
  };

  // «Cancelar» pasa por el mismo aviso que la X, Esc y el fondo del Drawer (que lo resuelve con `dirty`).
  const cancel = async () => {
    if (dirty && !(await confirm({ title: "¿Descartar?", message: PASSWORD_COPY.dirty, confirmLabel: "Descartar", tone: "danger" }))) return;
    close();
  };

  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (save.busy || !current || !next) return;
    const out = await save.run(() => changeOwnPassword({ currentPassword: current, newPassword: next }), {
      key: "password",
      stepUp: true,
      success: (d) => passwordChangedToast(d),
      navigateTo: (d) => (d.sessionKept ? null : { href: PASSWORD_CHANGED_LOGIN, replace: true }),
    });
    if (out.kind !== "ok") return;
    close();
    sessions.setNotClosed(out.data.sessionKept && !out.data.othersClosed);
    if (out.data.sessionKept) onChanged?.();
  };

  const fe = save.fieldErrors;
  return (
    <SecurityRow title={PASSWORD_COPY.title} hint={PASSWORD_COPY.hint} data-set-home="password" data-security-row="password">
      <div style={{ display: "grid", gap: 10 }}>
        {sessions.notClosed && (
          <SecurityNotice data-security-notice="others-not-closed">
            <span>{SESSIONS_COPY.notClosed}</span>
            <div>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => void sessions.run({ skipConfirm: true })}
                busy={sessions.busy}
                busyText={SESSIONS_COPY.busy}
                disabled={sessions.anyBusy}
              >
                {SESSIONS_COPY.button}
              </Button>
            </div>
          </SecurityNotice>
        )}
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <Button variant="ghost" onClick={() => setOpen(true)} disabled={save.busy}>
            {PASSWORD_COPY.open}
          </Button>
        </div>
        {oauth && (
          <div style={{ display: "grid", gap: 6 }} data-security-row="password-setup">
            <p style={{ margin: 0, fontSize: 12.5, color: "var(--navy-500)", lineHeight: 1.45 }}>{PASSWORD_COPY.setupHint(oauth)}</p>
            <div>
              <Button
                variant="ghost"
                size="sm"
                busy={setup.isBusy("setup")}
                busyText={PASSWORD_COPY.setupSending}
                disabled={setup.busy}
                onClick={() =>
                  void setup.run(() => sendOwnPasswordSetupLink(), { key: "setup", success: PASSWORD_COPY.setupSent })
                }
              >
                {PASSWORD_COPY.setupButton}
              </Button>
            </div>
          </div>
        )}
      </div>

      <Drawer open={open} onClose={close} title={PASSWORD_COPY.drawerTitle} dirty={dirty} dirtyMessage={PASSWORD_COPY.dirty}>
        <form onSubmit={submit} style={{ display: "grid", gap: 14 }} data-security-form="password" noValidate>
          {save.error && <SecurityError>{save.error}</SecurityError>}
          <Field id="sec-current-password" label={PASSWORD_COPY.current} error={fe?.currentPassword?.[0]}>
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
          <Field id="sec-new-password" label={PASSWORD_COPY.next} hint={PASSWORD_COPY.nextHint} error={fe?.newPassword?.[0]}>
            <PasswordInput
              autoComplete="new-password"
              name="newPassword"
              value={next}
              onChange={(e) => setNext(e.target.value)}
              disabled={save.busy}
              maxLength={72}
              required
            />
          </Field>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <Button
              type="submit"
              variant="primary"
              busy={save.isBusy("password")}
              busyText={PASSWORD_COPY.saving}
              disabled={save.busy || !current || !next}
            >
              {PASSWORD_COPY.save}
            </Button>
            <Button type="button" variant="ghost" onClick={() => void cancel()} disabled={save.busy}>
              {PASSWORD_COPY.cancel}
            </Button>
          </div>
        </form>
      </Drawer>
    </SecurityRow>
  );
}
