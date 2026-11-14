"use client";

/**
 * BC2 W3 · U-FICHA · permisos de historia clínica del paciente para la HC del perfil, con UNA lectura por paciente.
 *
 * Por qué no `usePatientClinicalGrants` de U-VIS directo: ese hook lee al montar, uno por instancia. En la línea de
 * tiempo cada ficha propia pinta su chip y el composer necesita los destinatarios: con el hook suelto serían N lecturas
 * por visita. Acá la lectura (`listPatientClinicalGrants`, solo ids y nombres de profesionales, C-HCR5) se comparte
 * por `patientId` entre todos los que la piden y `reloadFichaGrants` la vuelve a pedir después de compartir o revocar.
 *
 * Vive en módulos diferidos (`ficha-form.tsx`, `ficha-timeline-parts.tsx`): no suma al first load del perfil ni de
 * /agenda. `enabled = false` no lee (p. ej. no hay ninguna ficha propia en pantalla).
 */
import { useEffect, useState } from "react";
import { listPatientClinicalGrants } from "@/lib/clinical-grants";
import type { PatientClinicalGrantsState, PatientClinicalGrantsView } from "@/components/clinical-share/types";

type Entry = {
  state: "loading" | "ready" | "error";
  view: PatientClinicalGrantsView | null;
  error: string | null;
  listeners: Set<() => void>;
  seq: number;
};

const entries = new Map<string, Entry>();

function notify(e: Entry) {
  for (const l of e.listeners) l();
}

function load(patientId: string, e: Entry) {
  const mine = ++e.seq;
  // W3-REV: al recargar (después de compartir o revocar) se mantiene la vista anterior hasta que llega la nueva. Pasar a
  // «loading» desmontaba el panel del Modal «Quién ve esta ficha» (el foco caía al body y el chip parpadeaba).
  if (!e.view) {
    e.state = "loading";
    e.error = null;
    notify(e);
  }
  listPatientClinicalGrants({ patientId })
    .then((res) => {
      if (mine !== e.seq) return;
      if (res.ok) {
        e.state = "ready";
        e.view = res.data;
      } else {
        e.state = "error";
        e.error = res.error;
      }
      notify(e);
    })
    .catch(() => {
      if (mine !== e.seq) return;
      e.state = "error";
      e.error = "network";
      notify(e);
    });
}

function entryFor(patientId: string): Entry {
  let e = entries.get(patientId);
  if (!e) {
    e = { state: "loading", view: null, error: null, listeners: new Set(), seq: 0 };
    entries.set(patientId, e);
    load(patientId, e);
  }
  return e;
}

/** Vuelve a leer los permisos del paciente (después de compartir o revocar): todos los chips se actualizan. */
export function reloadFichaGrants(patientId: string) {
  const e = entries.get(patientId);
  if (e) load(patientId, e);
}

/** Solo tests: vacía la caché entre casos. */
export function __resetFichaGrantsForTests() {
  entries.clear();
}

export function useFichaGrants(patientId: string | null, enabled = true): PatientClinicalGrantsState {
  const [, force] = useState(0);
  const active = enabled && !!patientId;
  useEffect(() => {
    if (!active || !patientId) return;
    const e = entryFor(patientId);
    const l = () => force((n) => n + 1);
    e.listeners.add(l);
    l();
    return () => {
      e.listeners.delete(l);
      // Sin nadie mirando, la entrada se descarta (al volver al perfil se lee de nuevo: otra persona pudo compartir o
      // revocar). En un tick y no en el acto: un re-render que desmonta y monta los chips no dispara otra lectura.
      setTimeout(() => {
        if (e.listeners.size === 0 && entries.get(patientId) === e) entries.delete(patientId);
      }, 0);
    };
  }, [active, patientId]);
  const reload = () => {
    if (patientId) reloadFichaGrants(patientId);
  };
  const e = active && patientId ? entries.get(patientId) : undefined;
  if (e?.state === "ready" && e.view) return { status: "ready", view: e.view, error: null, reload };
  if (e?.state === "error") return { status: "error", view: null, error: e.error ?? "", reload };
  return { status: "loading", view: null, error: null, reload };
}
