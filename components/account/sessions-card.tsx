"use client";

/**
 * GA SET-3U1 (C-SET19, C-SET22; enmienda de Martin del 21-nov) · «Otras sesiones»: cerrar la sesión en los otros
 * dispositivos. Mismo componente en `/cuenta/seguridad` y en la pestaña «Seguridad» de Configuración.
 *
 * El cierre es EN EL ACTO (M42b `UserProfile.sessionsValidAfter`: todo token anterior se rechaza en el servidor), así
 * que la pantalla dice `ACCOUNT_COPY.sessionsClosed` y nunca «puede tardar hasta una hora» (el copy de C-SET19 que la
 * enmienda reemplazó). Si GoTrue no llegó a revocar las otras sesiones (`othersClosed: false`), se dice y se ofrece el
 * botón de nuevo (C-SET14.7): sin la revocación, un dispositivo con su refresh token vivo podría volver a entrar.
 *
 * `useCloseOtherSessions` lo usa también `PasswordCard` para el mismo aviso después de cambiar la contraseña.
 */
import { useCallback, useState } from "react";
import { Button } from "@/components/ui/button";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { useSaveAction } from "@/hooks/use-save-action";
import { signOutOtherSessions } from "@/lib/account-security";
import { ACCOUNT_COPY, LOGIN_REASON } from "@/lib/account-security-types";
import { PathHintLink } from "@/components/ui/path-hint-link";
import { PATH_HINTS } from "@/lib/path-hints";
import { SecurityNotice, SecurityRow } from "./security-parts";

export const SESSIONS_COPY = {
  title: "Otras sesiones",
  hint: "Por si perdiste el celular o entraste desde una compu ajena.",
  button: "Cerrar sesión en los otros dispositivos",
  busy: "Cerrando…",
  confirmTitle: "¿Cerrar sesión en los otros dispositivos?",
  confirmMessage: "Seguís con esta sesión. En los demás dispositivos hay que volver a entrar.",
  confirmLabel: "Cerrar las otras sesiones",
  notClosed:
    "No pudimos cerrar tu sesión en todos los otros dispositivos. Probá de nuevo: hasta que salga, alguno podría seguir entrando.",
  errorTitle: "No se cerraron las otras sesiones",
  /** C7-ZA-8: antes de «Dispositivos de Avisos» (link). */
  pushNote: "Los avisos al celular de los otros dispositivos se quitan en",
} as const;

/** C7-ZA-6: sin esta sesión (corte global), al login con el aviso «se cerró tu sesión». */
export const SESSIONS_LOGIN_HREF = `/login?reason=${LOGIN_REASON.sessionClosed}`;

/**
 * Lo que devuelve `signOutOtherSessions` (SET-3A): `othersClosed` (GoTrue revocó las otras, [S23]) y `sessionKept`
 * (esta sesión siguió del lado bueno del corte). Puro, para el test.
 */
export function sessionsOutcomeOf(data: { othersClosed: boolean; sessionKept: boolean }): { othersClosed: boolean; currentKept: boolean } {
  return { othersClosed: data.othersClosed, currentKept: data.sessionKept };
}

/** El cierre de las otras sesiones, con su confirmación, su aviso y el «Cerrando…» del botón. */
export function useCloseOtherSessions(onChanged?: () => void) {
  const confirm = useConfirm();
  const save = useSaveAction({ errorTitle: SESSIONS_COPY.errorTitle });
  const [notClosed, setNotClosed] = useState(false);

  const run = useCallback(
    async (opts?: { skipConfirm?: boolean }) => {
      // CF5-E2E2: confirmar ANTES de `save.run` (un diálogo adentro de la transición se cuelga).
      if (!opts?.skipConfirm) {
        const ok = await confirm({
          title: SESSIONS_COPY.confirmTitle,
          message: SESSIONS_COPY.confirmMessage,
          confirmLabel: SESSIONS_COPY.confirmLabel,
        });
        if (!ok) return;
      }
      const out = await save.run(() => signOutOtherSessions(), {
        key: "sessions",
        stepUp: true,
        success: (data) => (sessionsOutcomeOf(data).othersClosed ? ACCOUNT_COPY.sessionsClosed : null),
        // Si el server no pudo conservar ESTA sesión (corte global), al login: lo que sigue ya no tiene sesión.
        navigateTo: (data) => (sessionsOutcomeOf(data).currentKept ? null : { href: SESSIONS_LOGIN_HREF, replace: true }),
      });
      if (out.kind !== "ok") return;
      setNotClosed(!sessionsOutcomeOf(out.data).othersClosed);
      onChanged?.();
    },
    [confirm, save, onChanged]
  );

  return { run, busy: save.isBusy("sessions"), anyBusy: save.busy, notClosed, setNotClosed };
}

export function SessionsCard({ onChanged }: { onChanged?: () => void }) {
  const sessions = useCloseOtherSessions(onChanged);
  return (
    <SecurityRow title={SESSIONS_COPY.title} hint={SESSIONS_COPY.hint} data-set-home="sesiones" data-security-row="sesiones">
      <div style={{ display: "grid", gap: 10 }}>
        {sessions.notClosed && <SecurityNotice data-security-notice="others-not-closed">{SESSIONS_COPY.notClosed}</SecurityNotice>}
        <p style={{ margin: 0, fontSize: 12.5, color: "var(--navy-500)", lineHeight: 1.5 }} data-sessions-push-note="">
          {SESSIONS_COPY.pushNote} <PathHintLink hint={PATH_HINTS["avisos#dispositivos"]} />.
        </p>
        <div>
          <Button
            variant="ghost"
            onClick={() => void sessions.run()}
            busy={sessions.busy}
            busyText={SESSIONS_COPY.busy}
            disabled={sessions.anyBusy}
          >
            {SESSIONS_COPY.button}
          </Button>
        </div>
      </div>
    </SecurityRow>
  );
}
