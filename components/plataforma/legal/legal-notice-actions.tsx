"use client";

/**
 * CF6c · LEG-UI (W3b; §36 Anexo C §C.4, C-LEG3) · los botones del aviso de 15 días en Plataforma › Legales.
 *
 * - «Enviar aviso» (solo si la vista lo monta con `canSend`: anunciada y vigencia ≥ hoy(AR) + 15, `noticeAvailability`):
 *   confirma con `useConfirm` ANTES de `save.run` (regla CF5-E2E2) y llama `sendLegalNoticeBatch` en loop por tandas de
 *   40 (`runNoticeLoop`) hasta `remaining = 0`, mostrando `{ sent, failed, remaining }` acumulados en una región
 *   `aria-live`. El progreso es un `setState` DESPUÉS de cada `await` (no queda retenido por la transition del hook).
 * - «Seguir mandando» (CF6d · LEG-UI-D2, `sendMode = "continue"`): el mismo botón y el mismo loop cuando el aviso ya
 *   empezó y la vigencia quedó a menos de 15 días (`continue_late`). El `useConfirm` cambia: avisa que a los que faltan
 *   les llega con menos de 15 días y que la vigencia se corre a 15 días del aviso completo. El núcleo lo deja (solo
 *   chequea la fecha en el primer envío) y el push B sigue frenado por `pre.LEG.notice`.
 * - «Reintentar los fallidos» (`canRetry`: anunciada y con reservas sin entrega): `retryLegalNoticeFailed` con el mismo
 *   loop en modo `retry` (para cuando una vuelta no reenvía a nadie: los demás esperan sus 10 minutos).
 *
 * Las dos actions son `high` (`legal.notice`): van por `usePlatformSave` (re-verificación TOTP de Plataforma + step-up,
 * `reauth-modal.tsx`), nunca por `useSaveAction` pelado. Si el modal de re-verificación aparece a mitad del loop, al
 * confirmar se vuelve a correr el loop entero: es seguro, porque el núcleo reserva por persona (L4) y quien ya lo recibió
 * no lo vuelve a recibir. Cada action revalida `/plataforma/legales`, así que los conteos de la vista (reservados,
 * entregados, completo) se actualizan solos al terminar.
 *
 * Sin PHI: solo conteos. La versión que se manda es la que la pantalla vio (`version`, D6 del núcleo).
 */
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { usePlatformSave } from "@/components/plataforma/use-platform-save";
import { retryLegalNoticeFailed, sendLegalNoticeBatch } from "@/lib/platform-legal";
import {
  LEGAL_ADMIN_COPY,
  noticeDoneText,
  noticeProgressText,
  noticeStoppedText,
  retryDoneText,
  runNoticeLoop,
  type NoticeCounts,
} from "@/components/plataforma/legal/legal-admin-logic";

export function LegalNoticeActions({
  version,
  canSend,
  canRetry,
  sendMode = "send",
}: {
  version: string;
  canSend: boolean;
  canRetry: boolean;
  /** `continue` = aviso empezado y con la vigencia a menos de 15 días (`continue_late`): «Seguir mandando». */
  sendMode?: "send" | "continue";
}) {
  const save = usePlatformSave({ errorTo: "inline" });
  const confirm = useConfirm();
  const [progress, setProgress] = useState<string | null>(null);
  const late = sendMode === "continue";
  const sendLabel = late ? LEGAL_ADMIN_COPY.continueLabel : LEGAL_ADMIN_COPY.sendLabel;

  async function onSend() {
    if (save.busy) return;
    // Regla CF5-E2E2: el confirm va ANTES de `save.run` (en los dos modos).
    const ok = await confirm({
      title: late ? LEGAL_ADMIN_COPY.continueConfirmTitle : LEGAL_ADMIN_COPY.confirmTitle,
      message: late ? LEGAL_ADMIN_COPY.continueConfirmMessage : LEGAL_ADMIN_COPY.confirmMessage,
      confirmLabel: sendLabel,
      cancelLabel: "Volver",
    });
    if (!ok) return;
    setProgress(late ? LEGAL_ADMIN_COPY.sendingContinue : LEGAL_ADMIN_COPY.sendingFirst);
    // CF6c ZB-14 (W3-REV-8, INT-W3-D2): el último conteo sobrevive a un rechazo o excepción a mitad del loop.
    let last: NoticeCounts | null = null;
    const out = await save.run(
      () =>
        runNoticeLoop(
          () => sendLegalNoticeBatch({ version }),
          (t: NoticeCounts) => {
            last = { ...t };
            setProgress(noticeProgressText(t));
          }
        ),
      // LEG-NOTICE-D3: con fallidos el aviso todavía no está completo (el `completed` espera al reintento).
      { key: "send", success: (d) => (d.remaining === 0 && d.failed === 0 ? "Aviso completo" : null) }
    );
    if (out.kind === "ok") setProgress(noticeDoneText(out.data, sendLabel));
    else if (out.kind === "rejected" || out.kind === "thrown") setProgress(last ? noticeStoppedText(last, sendLabel) : null);
    else if (out.kind === "cancelled") setProgress(null);
  }

  async function onRetry() {
    if (save.busy) return;
    setProgress(null);
    const out = await save.run(
      () =>
        runNoticeLoop(
          () => retryLegalNoticeFailed({ version }),
          () => {},
          { mode: "retry" }
        ),
      { key: "retry" }
    );
    if (out.kind === "ok") setProgress(retryDoneText(out.data));
  }

  return (
    <div style={{ display: "grid", gap: 8 }} data-testid="legal-notice-actions">
      <div role="group" aria-label="Aviso de los legales nuevos" style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
        {canSend && (
          <Button type="button" onClick={() => void onSend()} disabled={save.busy} busy={save.isBusy("send")} busyText="Mandando…">
            {sendLabel}
          </Button>
        )}
        {canRetry && (
          <Button
            type="button"
            variant="ghost"
            onClick={() => void onRetry()}
            disabled={save.busy}
            busy={save.isBusy("retry")}
            busyText="Reintentando…"
          >
            Reintentar los fallidos
          </Button>
        )}
      </div>
      <p aria-live="polite" style={{ margin: 0, fontSize: 13.5, color: "var(--navy-700)", minHeight: progress ? undefined : 0 }}>
        {progress}
      </p>
      {save.error && (
        <p role="alert" style={{ margin: 0, fontSize: 13.5, color: "var(--danger-fg)" }}>
          {save.error}
        </p>
      )}
    </div>
  );
}
