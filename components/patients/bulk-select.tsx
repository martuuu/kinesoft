"use client";

import { createContext, useContext, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Button } from "@/components/ui/button";
import { DownloadButton } from "@/components/ui/download-button";
import { useToast } from "@/components/ui/toast";
import { useConfirm, type ConfirmOptions } from "@/components/ui/confirm-dialog";
import { useSaveAction, type SaveAction } from "@/hooks/use-save-action";
import { bulkArchivePatients } from "@/lib/patients";
import { bulkAssignPatients } from "@/lib/patients-bulk-assign";
import { IMPORT_BADGES } from "@/lib/patient-import/badges";
import styles from "./patients-directory.module.css";
import { useTenantModules } from "@/components/layout/tenant-modules-context";
import {
  ArchivePatientDialog,
  shouldAskArchivePlans,
  type ArchivePatientResult,
} from "@/components/patients/archive-patient-dialog";
import type { PatientArchivePlansAction } from "@/lib/plans-lifecycle-state";
import { PATIENTS_EXPORT_STATUS_MESSAGES } from "@/lib/patients-export-copy";

/**
 * S32a (ES4): ¿«Archivar» masivo pasa por la pregunta L9? Antes la barra llamaba
 * a `bulkArchivePatients` sin `plansAction` y el server pausaba los planes sin
 * preguntar (AUDIT `archivar-paciente-lista-sin-L9`). En bulk no se conocen los
 * planes vivos de la selección (`livePlanCount: null`): con el módulo `planes`
 * se pregunta siempre y el copy lo dice en condicional. Restaurar no toca planes.
 */
export function bulkArchiveStep(input: { archived: boolean; plansEnabled: boolean }): "ask-plans" | "direct" {
  if (!input.archived) return "direct";
  return shouldAskArchivePlans({ plansEnabled: input.plansEnabled, livePlanCount: null }) ? "ask-plans" : "direct";
}

/** La action que dispara el diálogo L9 de la barra (todo-o-nada, A2b). */
export async function bulkArchiveWithPlans(
  ids: string[],
  plansAction: PatientArchivePlansAction,
): Promise<ArchivePatientResult> {
  const r = await bulkArchivePatients({ ids, archived: true, plansAction });
  if (!r.ok) return { ok: false, error: r.error };
  // PF-0d: sin `router.refresh()`; la action revalida "/pacientes". PP-W3F7: el aviso de la plata a resolver viaja.
  return r.notice ? { ok: true, notice: r.notice } : { ok: true };
}

/**
 * Lightweight client context that lets row checkboxes opt into the
 * bulk-action flow on the Pacientes directory. The page stays a server
 * component; only the rows + the floating action bar are client-side.
 *
 * Usage:
 *   <BulkSelectProvider>
 *     <BulkSelectCheckbox patientId={p.id} />          // per row
 *     ...
 *     <BulkActionBar archivedView={false} />           // floating bar
 *   </BulkSelectProvider>
 */
type Ctx = {
  selected: Set<string>;
  toggle: (id: string) => void;
  clear: () => void;
  setMany: (ids: string[], on: boolean) => void;
};

const BulkCtx = createContext<Ctx | null>(null);

export function BulkSelectProvider({
  children,
  initialSelected,
}: {
  children: React.ReactNode;
  /** Solo para el render test (SSR no corre `onChange`): la página no lo pasa. */
  initialSelected?: string[];
}) {
  const [selected, setSelected] = useState<Set<string>>(() => new Set(initialSelected ?? []));
  const toggle = (id: string) => {
    setSelected((s) => {
      const next = new Set(s);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };
  const clear = () => setSelected(new Set());
  const setMany = (ids: string[], on: boolean) => {
    setSelected((s) => {
      const next = new Set(s);
      for (const id of ids) {
        if (on) next.add(id);
        else next.delete(id);
      }
      return next;
    });
  };
  return <BulkCtx.Provider value={{ selected, toggle, clear, setMany }}>{children}</BulkCtx.Provider>;
}

/**
 * HD-10 (PV §27): con el directorio paginado (50 por página) la selección es SOLO de la página que se ve: «todos»
 * nunca puede significar «los 1.234», porque archivar masivo sobre filas que la Secretaría no está viendo es el error
 * caro. Por eso la casilla y el contador lo dicen («de esta página») y la página remonta el provider por URL (`key`),
 * así cambiar de página o de filtro arranca sin selección. `ids` = las filas `full` de la página (las básicas no
 * tienen casilla).
 */
export function BulkSelectPageCheckbox({ ids }: { ids: string[] }) {
  const ctx = useContext(BulkCtx);
  if (!ctx || ids.length === 0) return null;
  const count = ids.filter((id) => ctx.selected.has(id)).length;
  const all = count === ids.length;
  return (
    <input
      type="checkbox"
      checked={all}
      ref={(el) => {
        // Parcial = indeterminado (no es un atributo HTML: solo la propiedad del DOM).
        if (el) el.indeterminate = count > 0 && !all;
      }}
      onChange={() => ctx.setMany(ids, !all)}
      aria-label="Seleccionar todos los de esta página"
      title="Seleccionar todos los de esta página"
      style={{ cursor: "pointer", width: 16, height: 16 }}
    />
  );
}

/** HD-10: contador de la barra, por página. */
/**
 * CF5-P (diseño §1d: archivar / en lote → toast). Antes el éxito no decía nada: la barra desaparecía y la lista se
 * recargaba, sin confirmar cuántos se archivaron.
 */
export function bulkArchiveToast(n: number, archived: boolean): string {
  const verb = archived ? "archivado" : "reactivado";
  return n === 1 ? `1 paciente ${verb}` : `${n} pacientes ${verb}s`;
}

// ── BC1 IMP-UI3 (C-IMP7) · «Asignar a…» en lote ────────────────────────────────────────────────────────────────

/** Destino de «Asignar a…»: un profesional o `id: null` = «Consultorio común» (sin profesional a cargo). */
export type BulkAssignTarget = { id: string | null; name: string };
export const BULK_ASSIGN_COMMON: BulkAssignTarget = { id: null, name: IMPORT_BADGES.common };

function pacientes(n: number): string {
  return n === 1 ? "1 paciente" : `${n} pacientes`;
}

/**
 * Confirmación (antes del `save.run`: ratchet CF5-ZF6). Reasignar decide quién ve la HC completa (T3-Z M2), por eso se
 * confirma aunque sea reversible. «Consultorio común» lo dice explícito porque además APAGA la auto-asignación al primer
 * turno de los importados (C-IMP7: «los que el consultorio dejó comunes a propósito siguen comunes»).
 */
export function bulkAssignConfirm(n: number, target: BulkAssignTarget): ConfirmOptions {
  if (target.id === null) {
    return {
      title: `¿Pasar ${pacientes(n)} a «${IMPORT_BADGES.common}»?`,
      message:
        "Quedan sin profesional a cargo. Si alguno se importó y esperaba su primer turno para asignarse solo, ya no lo va a hacer.",
      confirmLabel: "Pasar a común",
    };
  }
  return {
    title: `¿Asignar ${pacientes(n)} a ${target.name}?`,
    message: `${target.name} queda como profesional a cargo. Los que ya estaban con ${target.name} no cambian.`,
    confirmLabel: "Asignar",
  };
}

/** Toast con lo que cambió de verdad: `bulkAssignPatients` no cuenta (ni audita) los que ya tenían ese destino. */
export function bulkAssignToast(updated: number, target: BulkAssignTarget): string {
  if (updated === 0) return "Ya estaban asignados así";
  if (target.id === null) {
    return updated === 1
      ? `1 paciente pasó a «${IMPORT_BADGES.common}»`
      : `${updated} pacientes pasaron a «${IMPORT_BADGES.common}»`;
  }
  return updated === 1 ? `1 paciente asignado a ${target.name}` : `${updated} pacientes asignados a ${target.name}`;
}

export function bulkSelectionLabel(n: number): string {
  return n === 1 ? "1 paciente de esta página seleccionado" : `${n} pacientes de esta página seleccionados`;
}

export function BulkSelectCheckbox({ patientId }: { patientId: string }) {
  const ctx = useContext(BulkCtx);
  if (!ctx) return null;
  const checked = ctx.selected.has(patientId);
  return (
    <input
      type="checkbox"
      checked={checked}
      onClick={(e) => e.stopPropagation()}
      onChange={() => ctx.toggle(patientId)}
      aria-label="Seleccionar paciente"
      style={{ cursor: "pointer", width: 16, height: 16 }}
    />
  );
}

export function BulkActionBar({
  archivedView = false,
  assignTo,
}: {
  archivedView?: boolean;
  /**
   * BC1 IMP-UI3: profesionales reservables para «Asignar a…» (la página los pasa solo con `tenant.sensitive` y sin
   * soporte, el mismo gate que `bulkAssignPatients`). Ausente = sin el botón. En «Archivados» no se ofrece.
   */
  assignTo?: { id: string; name: string }[];
}) {
  const ctx = useContext(BulkCtx);
  const save = useSaveAction();
  const toast = useToast();
  const pending = save.busy;
  const [askPlans, setAskPlans] = useState(false);
  const plansEnabled = useTenantModules().has("planes");
  if (!ctx) return null;
  const ids = Array.from(ctx.selected);
  if (ids.length === 0) return null;

  const archive = (archived: boolean) => {
    if (bulkArchiveStep({ archived, plansEnabled }) === "ask-plans") {
      setAskPlans(true);
      return;
    }
    // Todo-o-nada (A2b): si un paciente de la selección no se puede tocar (acceso básico, de otro tenant), no se
    // archiva ninguno y sale el toast de error. PF-0d: sin `router.refresh()`: `bulkArchivePatients` revalida
    // "/pacientes" en el OK y la lista nueva llega con la respuesta.
    const n = ids.length;
    void save
      .run(() => bulkArchivePatients({ ids, archived }), {
        key: archived ? "archive" : "restore",
        success: bulkArchiveToast(n, archived),
        errorTitle: archived ? "No pudimos archivar" : "No pudimos reactivar",
      })
      .then((outcome) => {
        if (outcome.kind === "ok") ctx.clear();
      });
  };

  // GA · LOAD-PAC1 (relevamiento LOAD-0 §2.e): antes `window.open(…, "_blank")`: pestaña en blanco hasta que llegaba
  // el CSV y un 413/429 abría una página de texto plano. `DownloadButton` baja con `fetch` + blob, dice «Preparando…»
  // mientras el server lo arma y el error legible va al toast (sobre la barra navy un texto rojo no se lee).
  const exportHref = `/api/pacientes/export?${new URLSearchParams({ ids: ids.join(",") }).toString()}`;

  return (
    <>
    <div
      role="region"
      aria-label="Acciones masivas"
      style={{
        position: "fixed",
        // MB-1d: sobre la barra inferior si estuviera (`--k-bottom-nav-h` vale 0 en escritorio = como antes).
        bottom: "calc(22px + var(--k-bottom-nav-h, 0px))",
        left: "50%",
        transform: "translateX(-50%)",
        zIndex: 30,
        padding: "10px 14px",
        borderRadius: 16,
        background: "var(--navy-900)",
        color: "#fff",
        boxShadow: "0 16px 36px rgba(15,30,51,0.32)",
        display: "flex",
        gap: 12,
        alignItems: "center",
        minWidth: 360,
      }}
    >
      <span style={{ fontSize: 13, fontWeight: 700 }}>{bulkSelectionLabel(ids.length)}</span>
      <div style={{ flex: 1 }} />
      {assignTo && !archivedView ? (
        <BulkAssignMenu ids={ids} practitioners={assignTo} save={save} onDone={ctx.clear} />
      ) : null}
      <DownloadButton
        href={exportHref}
        filename="pacientes.csv"
        statusMessages={PATIENTS_EXPORT_STATUS_MESSAGES}
        disabled={pending}
        className={styles.bulkPill}
        onError={(message) => toast.error("No pudimos exportar", { description: message })}
      >
        Exportar CSV
      </DownloadButton>
      {archivedView ? (
        <Button variant="primary" onClick={() => archive(false)} disabled={pending} busy={save.isBusy("restore")} busyText="Restaurando…">
          Restaurar
        </Button>
      ) : (
        <Button variant="primary" onClick={() => archive(true)} disabled={pending} busy={save.isBusy("archive")} busyText="Archivando…">
          Archivar
        </Button>
      )}
      <button
        type="button"
        onClick={() => ctx.clear()}
        aria-label="Cancelar"
        style={pillBtn}
      >
        Cancelar
      </button>
    </div>
    {/* Portal a body: la barra es `position: fixed` con `transform` y un Modal
        adentro quedaría atrapado en ella. Montado solo abierto (arranca en pausar). */}
    {askPlans && typeof document !== "undefined"
      ? createPortal(
          <ArchivePatientDialog
            open
            onClose={() => setAskPlans(false)}
            count={ids.length}
            livePlanCount={null}
            successToast={bulkArchiveToast(ids.length, true)}
            onConfirm={async (plansAction) => {
              const r = await bulkArchiveWithPlans(ids, plansAction);
              if (r.ok) ctx.clear();
              return r;
            }}
          />,
          document.body,
        )
      : null}
    </>
  );
}

/**
 * «Asignar a…» (C-IMP7): menú hacia arriba (la barra está pegada abajo) con «Consultorio común» y los profesionales.
 * Elegir → `useConfirm` → `save.run`. Montado solo con destinos: `useConfirm` exige el provider y los render tests
 * viejos de la barra no lo montan. Comparte el `save` de la barra: mientras asigna, archivar y exportar quedan
 * deshabilitados (y al revés).
 */
function BulkAssignMenu({
  ids,
  practitioners,
  save,
  onDone,
}: {
  ids: string[];
  practitioners: { id: string; name: string }[];
  save: SaveAction;
  onDone: () => void;
}) {
  const confirm = useConfirm();
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (!open) return;
    // Revisión W3 (teclado): al abrir, el foco va al primer destino (si no, con Tab se salía de la barra sin pasar por
    // el menú); Escape lo devuelve al botón.
    wrapRef.current?.querySelector<HTMLButtonElement>('[role="menuitem"]')?.focus();
    const onDown = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setOpen(false);
        triggerRef.current?.focus();
      }
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const assign = async (target: BulkAssignTarget) => {
    setOpen(false);
    // Copia de la selección: si el usuario destilda algo mientras el diálogo está abierto, se asigna lo que confirmó.
    const batch = [...ids];
    // CF5-ZF6: confirmar ANTES de `save.run` (adentro de la transition el diálogo no se pintaría y se colgaría).
    if (!(await confirm(bulkAssignConfirm(batch.length, target)))) return;
    // Todo-o-nada en el server (un id ajeno rechaza el lote). Revalida "/pacientes": la columna «Profesional» llega
    // con la respuesta; la selección se limpia acá.
    const outcome = await save.run(() => bulkAssignPatients({ ids: batch, practitionerId: target.id }), {
      key: "assign",
      success: (d) => bulkAssignToast(d.updated, target),
      errorTitle: "No pudimos asignar",
    });
    if (outcome.kind === "ok") onDone();
  };

  return (
    <div ref={wrapRef} style={{ position: "relative" }}>
      <button
        ref={triggerRef}
        type="button"
        onClick={() => setOpen((v) => !v)}
        disabled={save.busy}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-busy={save.isBusy("assign") || undefined}
        style={{ ...pillBtn, background: open ? "rgba(255,255,255,0.12)" : "transparent" }}
      >
        {save.isBusy("assign") ? "Asignando…" : "Asignar a…"}
      </button>
      {open && (
        <div
          role="menu"
          aria-label="Asignar a"
          className="k-glass-strong"
          style={{
            position: "absolute",
            bottom: "calc(100% + 10px)",
            left: 0,
            width: 240,
            maxHeight: 300,
            overflowY: "auto",
            borderRadius: 12,
            padding: 4,
            color: "var(--navy-900)",
          }}
        >
          {/* load-ok: el menú se cierra al elegir; «Asignando…» (con aria-busy) lo dice el disparador «Asignar a…». */}
          <button type="button" role="menuitem" onClick={() => void assign(BULK_ASSIGN_COMMON)} className={styles.assignItem}>
            <span style={{ display: "block", fontWeight: 600 }}>{BULK_ASSIGN_COMMON.name}</span>
            <span style={{ display: "block", fontSize: 11, color: "var(--navy-500)" }}>Sin profesional a cargo</span>
          </button>
          {practitioners.length > 0 && (
            <div role="separator" style={{ height: 1, margin: "4px 8px", background: "rgba(15,30,51,0.08)" }} />
          )}
          {practitioners.map((p) => (
            <button
              // load-ok: el menú se cierra al elegir; «Asignando…» (con aria-busy) lo dice el disparador «Asignar a…».
              key={p.id}
              type="button"
              role="menuitem"
              onClick={() => void assign({ id: p.id, name: p.name })}
              className={styles.assignItem}
            >
              {p.name}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

const pillBtn: React.CSSProperties = {
  background: "transparent",
  border: "1px solid rgba(255,255,255,0.2)",
  borderRadius: 999,
  padding: "6px 12px",
  fontSize: 12,
  fontWeight: 600,
  color: "#fff",
  cursor: "pointer",
};
