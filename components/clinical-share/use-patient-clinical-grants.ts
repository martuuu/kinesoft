"use client";

/**
 * BC2 W3 · U-VIS · lee con quién comparte quien mira (`listPatientClinicalGrants`: ids y nombres de profesionales,
 * nunca contenido) y los destinatarios posibles. Es una lectura de la pantalla, no una escritura: no va por
 * `useSaveAction`. Un throw (red caída) queda como `error` en el estado, nunca llega al error boundary del perfil.
 * `patientId` null = no llama (el caller todavía no sabe si quien mira comparte).
 */
import { useCallback, useEffect, useState } from "react";
import { listPatientClinicalGrants } from "@/lib/clinical-grants";
import { CLINICAL_SHARE_COPY } from "./logic";
import type { PatientClinicalGrantsState, PatientClinicalGrantsView } from "./types";

type Inner =
  | { status: "loading"; view: null; error: null }
  | { status: "ready"; view: PatientClinicalGrantsView; error: null }
  | { status: "error"; view: null; error: string };

export function usePatientClinicalGrants(patientId: string | null): PatientClinicalGrantsState {
  const [tick, setTick] = useState(0);
  const [state, setState] = useState<Inner>({ status: "loading", view: null, error: null });
  const reload = useCallback(() => setTick((t) => t + 1), []);

  useEffect(() => {
    if (!patientId) return;
    let alive = true;
    // Recargar mantiene la vista anterior mientras llega la nueva (sin parpadeo de «Cargando…» tras revocar).
    listPatientClinicalGrants({ patientId }).then(
      (r) => {
        if (!alive) return;
        setState(r.ok ? { status: "ready", view: r.data, error: null } : { status: "error", view: null, error: r.error });
      },
      () => {
        if (alive) setState({ status: "error", view: null, error: CLINICAL_SHARE_COPY.loadError });
      }
    );
    return () => {
      alive = false;
    };
  }, [patientId, tick]);

  return { ...state, reload } as PatientClinicalGrantsState;
}
