"use client";

/**
 * GA WA2 (D-WA2-15, diseño §B «Plataforma (B7)») · las dos acciones de cada fila de `/plataforma/whatsapp`:
 *
 *   • «Resincronizar plantillas»: confirma y llama `platformResyncWhatsAppTemplates`. Idempotente: crea en Meta solo las
 *     que faltan (las de cancelación en una cuenta de antes de WA2) y asienta el estado de todas.
 *   • «Forzar desconexión»: Drawer con motivo obligatorio (dirty-guard), confirmación `useConfirm` y
 *     `platformDisconnectWhatsApp`. El motivo queda en el audit del consultorio y en el de Plataforma.
 *
 * Escrituras por `usePlatformSave` (clave `repair.run`, medium: sin re-verificación, pero si la política cambia el hook
 * ya compone el step-up). La confirmación va ANTES de `save.run` (regla CF5-E2E2). La action revalida la ruta: la tabla
 * vuelve actualizada con la respuesta, sin `router.refresh()`.
 *
 * Solo para cuentas vivas: una DISCONNECTED es historia y la fila no monta este componente.
 */
import { useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Drawer } from "@/components/ui/drawer";
import { FormField } from "@/components/ui/form-field";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { usePlatformSave } from "@/components/plataforma/use-platform-save";
import { ErrorBox } from "@/components/plataforma/tenants/detail-ui";
import { platformDisconnectWhatsApp, platformResyncWhatsAppTemplates } from "@/lib/platform-whatsapp-actions";

const REASON_MIN = 3;
const REASON_MAX = 200;

export function waReasonError(reason: string): string | null {
  const t = reason.trim();
  if (t.length < REASON_MIN) return "Escribí el motivo (al menos 3 letras).";
  if (t.length > REASON_MAX) return `El motivo puede tener hasta ${REASON_MAX} caracteres.`;
  return null;
}

/** Cuerpo controlado del Drawer «Forzar desconexión» (render test con props). */
export function DisconnectWhatsAppForm({
  label,
  coexistence,
  reason,
  error,
  serverError,
  pending,
  onChange,
  onSubmit,
  onCancel,
}: {
  label: string;
  coexistence: boolean;
  reason: string;
  error: string | null;
  serverError: string | null;
  pending: boolean;
  onChange: (v: string) => void;
  onSubmit: (e: FormEvent<HTMLFormElement>) => void;
  onCancel: () => void;
}) {
  return (
    <form onSubmit={onSubmit} style={{ display: "grid", gap: 14 }} noValidate>
      <p style={{ margin: 0, fontSize: 13, color: "var(--navy-500)", lineHeight: 1.45 }}>
        <strong style={{ color: "var(--navy-900)" }}>{label}</strong>. Se corta esta cuenta y nada más: los avisos que
        estaban en cola se cancelan y no sale ningún mensaje nuevo por este número. El consultorio puede volver a
        conectarla cuando quiera.
        {coexistence && " El número sigue en la app WhatsApp Business del celular: eso no se toca desde acá."}
      </p>
      <FormField
        as="textarea"
        rows={4}
        label="Motivo"
        required
        value={reason}
        onChange={onChange}
        hint={`Queda en el registro del consultorio y en el de Plataforma. Sin datos de pacientes. ${reason.trim().length}/${REASON_MAX}`}
        error={error ?? undefined}
        disabled={pending}
        autoFocus
      />
      {serverError && <ErrorBox>{serverError}</ErrorBox>}
      <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, flexWrap: "wrap" }}>
        <Button type="button" variant="ghost" onClick={onCancel} disabled={pending}>
          Cancelar
        </Button>
        <Button type="submit" variant="primary" disabled={pending} busy={pending}>
          {pending ? "Desconectando…" : "Desconectar"}
        </Button>
      </div>
    </form>
  );
}

export function WhatsAppAccountActions({
  accountId,
  label,
  coexistence,
}: {
  accountId: string;
  /** «Consultorio Norte · cuenta del consultorio» / «… · profesional AP». Sin teléfono. */
  label: string;
  coexistence: boolean;
}) {
  const confirm = useConfirm();
  const save = usePlatformSave({ errorTo: "inline" });
  const resync = usePlatformSave();
  const busyDisconnect = save.isBusy("wa-disconnect");
  const busyResync = resync.isBusy("wa-resync");
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);

  const onResync = async () => {
    if (resync.busy) return;
    const ok = await confirm({
      title: "¿Resincronizar las plantillas?",
      message: `${label}. Se crean en Meta las que falten y se actualiza el estado de todas. No se manda ningún mensaje.`,
      confirmLabel: "Resincronizar",
      cancelLabel: "Volver",
    });
    if (!ok) return;
    await resync.run(() => platformResyncWhatsAppTemplates({ accountId }), {
      key: "wa-resync",
      success: (d) => `Plantillas resincronizadas: ${d.templates}.`,
    });
  };

  const onSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (save.busy) return;
    const err = waReasonError(reason);
    setError(err);
    if (err) return;
    const ok = await confirm({
      title: "¿Forzar la desconexión?",
      message: `${label}. Los avisos en cola se cancelan. Para volver a mandar, el consultorio tiene que reconectar.`,
      confirmLabel: "Desconectar",
      cancelLabel: "Volver",
      tone: "danger",
    });
    if (!ok) return;
    const out = await save.run(() => platformDisconnectWhatsApp({ accountId, reason: reason.trim() }), {
      key: "wa-disconnect",
      success: (d) =>
        d.cancelledMessages > 0 ? `Cuenta desconectada. Se cancelaron ${d.cancelledMessages} avisos en cola.` : "Cuenta desconectada.",
    });
    if (out.kind === "ok") setOpen(false);
    else if (out.kind === "rejected") setError(out.fieldErrors?.reason?.[0] ?? null);
  };

  return (
    <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }} data-wa-actions={accountId}>
      <Button type="button" variant="ghost" size="sm" onClick={() => void onResync()} disabled={resync.busy} busy={busyResync}>
        {busyResync ? "Resincronizando…" : "Resincronizar plantillas"}
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        onClick={() => {
          setReason("");
          setError(null);
          save.clearError();
          setOpen(true);
        }}
      >
        Forzar desconexión
      </Button>
      <Drawer
        open={open}
        onClose={() => setOpen(false)}
        title="Forzar desconexión"
        dirty={reason.trim() !== ""}
        dirtyMessage="Tenés un motivo sin guardar. ¿Lo descartás?"
        width={460}
      >
        <DisconnectWhatsAppForm
          label={label}
          coexistence={coexistence}
          reason={reason}
          error={error}
          serverError={save.error}
          pending={busyDisconnect}
          onChange={(v) => {
            setReason(v);
            if (error) setError(null);
          }}
          onSubmit={(e) => void onSubmit(e)}
          onCancel={() => setOpen(false)}
        />
      </Drawer>
    </div>
  );
}
