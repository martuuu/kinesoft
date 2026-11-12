"use client";

import { createContext, useContext, useState } from "react";
import { createPortal } from "react-dom";
import { Button } from "@/components/ui/button";
import { useSaveAction } from "@/hooks/use-save-action";
import { bulkArchivePatients } from "@/lib/patients";
import { useTenantModules } from "@/components/layout/tenant-modules-context";
import {
  ArchivePatientDialog,
  shouldAskArchivePlans,
  type ArchivePatientResult,
} from "@/components/patients/archive-patient-dialog";
import type { PatientArchivePlansAction } from "@/lib/plans-lifecycle-state";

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

export function BulkActionBar({ archivedView = false }: { archivedView?: boolean }) {
  const ctx = useContext(BulkCtx);
  const save = useSaveAction();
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

  const exportCsv = () => {
    const sp = new URLSearchParams();
    sp.set("ids", ids.join(","));
    window.open(`/api/pacientes/export?${sp.toString()}`, "_blank");
  };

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
      <button
        type="button"
        onClick={exportCsv}
        disabled={pending}
        style={pillBtn}
      >
        Exportar CSV
      </button>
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
