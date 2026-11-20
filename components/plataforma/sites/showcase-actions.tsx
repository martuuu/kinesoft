"use client";

/**
 * GA · SIT-UP (corrida 6, W2b; §4.10, C-SIT17, D-SIT-29): ocultar / editar el motivo / mostrar un consultorio en
 * `/consultorios` desde Plataforma › Sitios. Server en `lib/platform-showcase.ts` (`directory.moderate`).
 *   - Ocultar pide motivo (3..500) en un Drawer con dirty-guard ([GA-SIT-UP4]). Ya oculto, el mismo Drawer corrige el
 *     motivo sin mostrar y volver a ocultar (eso dejaría una ventana pública).
 *   - Mostrar va con `useConfirm`: no hay nada que cargar.
 * Escritura por `usePlatformSave` (re-verificación de Plataforma si la sesión la pide). La action revalida `/consultorios`
 * y la tarjeta del consultorio, no esta página: al salir bien se refresca a mano.
 */
import { useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { Drawer } from "@/components/ui/drawer";
import { Button } from "@/components/ui/button";
import { FormField } from "@/components/ui/form-field";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { usePlatformSave } from "@/components/plataforma/use-platform-save";
import { ErrorBox } from "@/components/plataforma/tenants/detail-ui";
import { hideShowcaseTenant, showShowcaseTenant } from "@/lib/platform-showcase";
import { SITE_GRANT_REASON_MAX } from "@/lib/platform-site-grants-schemas";
import { reasonError } from "@/components/plataforma/sites/site-grant-logic";

/** Cuerpo controlado del Drawer del motivo (render test con props). */
export function ShowcaseHideForm({
  name,
  hidden,
  reason,
  initial,
  error,
  serverError,
  pending,
  onChange,
  onSubmit,
  onCancel,
}: {
  name: string;
  hidden: boolean;
  reason: string;
  initial: string;
  error: string | null;
  serverError: string | null;
  pending: boolean;
  onChange: (v: string) => void;
  onSubmit: (e: FormEvent<HTMLFormElement>) => void;
  onCancel: () => void;
}) {
  const unchanged = hidden && reason.trim() === initial.trim();
  return (
    <form onSubmit={onSubmit} style={{ display: "grid", gap: 14 }} noValidate>
      <p style={{ margin: 0, fontSize: 13, color: "var(--navy-500)", lineHeight: 1.45 }}>
        <strong style={{ color: "var(--navy-900)" }}>{name}</strong>.{" "}
        {hidden
          ? "Sigue oculto; solo cambia el motivo que ve el consultorio."
          : "Sale de la página de consultorios aunque el consultorio lo tenga prendido (su interruptor no cambia)."}
      </p>
      <FormField
        as="textarea"
        rows={4}
        label="Motivo"
        required
        value={reason}
        onChange={onChange}
        hint={`Lo ve el consultorio en «Sitio web». Sin datos de pacientes. ${reason.trim().length}/${SITE_GRANT_REASON_MAX}`}
        error={error ?? undefined}
        disabled={pending}
        autoFocus
      />
      {serverError && <ErrorBox>{serverError}</ErrorBox>}
      <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, flexWrap: "wrap" }}>
        <Button type="button" variant="ghost" onClick={onCancel} disabled={pending}>
          Cancelar
        </Button>
        <Button type="submit" variant="primary" disabled={pending || unchanged} busy={pending}>
          {pending ? "Guardando…" : hidden ? "Guardar el motivo" : "Ocultar"}
        </Button>
      </div>
    </form>
  );
}

export function ShowcaseModerationActions({
  tenantId,
  name,
  hiddenReason,
}: {
  tenantId: string;
  name: string;
  /** null = no está oculto. */
  hiddenReason: string | null;
}) {
  const router = useRouter();
  const confirm = useConfirm();
  const save = usePlatformSave({ errorTo: "inline" });
  const hidden = hiddenReason !== null;
  const initial = hiddenReason ?? "";
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState(initial);
  const [error, setError] = useState<string | null>(null);

  const openDrawer = () => {
    setReason(initial);
    setError(null);
    save.clearError();
    setOpen(true);
  };

  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (save.busy) return;
    const err = reasonError(reason);
    setError(err);
    if (err) return;
    const out = await save.run(() => hideShowcaseTenant({ tenantId, reason: reason.trim() }), {
      key: "hide",
      success: (d) => (!d.changed ? "Ya estaba así: no hubo cambios." : hidden ? "Motivo actualizado" : "Consultorio oculto de la página"),
    });
    if (out.kind === "ok") {
      setOpen(false);
      // refresh-ok: la action revalida `/consultorios` y la tarjeta del consultorio, no esta página.
      router.refresh();
    } else if (out.kind === "rejected") {
      setError(out.fieldErrors?.reason?.[0] ?? null);
    }
  };

  const show = async () => {
    const ok = await confirm({
      title: `¿Volver a mostrar ${name}?`,
      message:
        "Si el consultorio lo sigue teniendo prendido y tiene el sitio o el turnero abiertos, vuelve a aparecer en la página de consultorios. El motivo se borra (el cambio queda en Auditoría).",
      confirmLabel: "Mostrar",
      cancelLabel: "Dejarlo oculto",
    });
    if (!ok) return;
    const out = await save.run(() => showShowcaseTenant({ tenantId }), {
      key: "show",
      errorTo: "toast",
      success: (d) => (d.changed ? "El consultorio vuelve a mostrarse" : "Ya estaba así: no hubo cambios."),
    });
    // refresh-ok: misma razón que arriba.
    if (out.kind === "ok") router.refresh();
  };

  return (
    <div style={{ display: "flex", gap: 6, flexWrap: "wrap", justifyContent: "flex-end" }}>
      {hidden ? (
        <>
          <Button type="button" variant="ghost" size="sm" onClick={openDrawer} disabled={save.busy}>
            Editar motivo
          </Button>
          <Button type="button" variant="ghost" size="sm" onClick={() => void show()} disabled={save.busy} busy={save.isBusy("show")}>
            Mostrar
          </Button>
        </>
      ) : (
        <Button type="button" variant="ghost" size="sm" onClick={openDrawer} disabled={save.busy}>
          Ocultar
        </Button>
      )}
      <Drawer
        open={open}
        onClose={() => setOpen(false)}
        title={hidden ? "Editar el motivo" : "Ocultar de la página de consultorios"}
        dirty={reason.trim() !== initial.trim()}
        dirtyMessage="Tenés un motivo sin guardar. ¿Lo descartás?"
        width={460}
      >
        <ShowcaseHideForm
          name={name}
          hidden={hidden}
          reason={reason}
          initial={initial}
          error={error}
          serverError={save.error}
          pending={save.isBusy("hide")}
          onChange={(v) => {
            setReason(v);
            if (error) setError(null);
          }}
          onSubmit={(e) => void submit(e)}
          onCancel={() => setOpen(false)}
        />
      </Drawer>
    </div>
  );
}
