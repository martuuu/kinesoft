"use client";

/**
 * BC2 W3 · U-PAT · «Compartir mi historia clínica con…» del hero del paciente (atajo AUTHOR, decisión 8 de Martin:
 * lo cargado y lo que venga de QUIEN COMPARTE sobre este paciente; C-HCR5).
 *
 * Antes (Sprint 16 → FC-UI-D8) era «Compartir con un profesional»: el a cargo o un rol con `tenant.sensitive` abría TODA
 * la HC del paciente (`PatientShare`). Desde M32 cada autor comparte lo SUYO, así que:
 *  - el botón lo ve solo quien lee HC y atiende (`canShareMyHc`); los no clínicos tienen el hero administrativo y nunca
 *    llegan acá (C-HCR10);
 *  - del picker sale quien mira (no el a cargo): el a cargo puede no ver mi HC.
 *
 * Bundle: este archivo entra ESTÁTICO al first load de `/pacientes/[id]` (≈179 de 180 kB). Acá queda solo el botón;
 * el panel (con `useSaveAction`, `useConfirm`, las actions de K-GRANT y su zod) baja con `next/dynamic` al primer click
 * y se precarga en hover/foco (`[CF5-P4]` vigila que el hook del guardado no entre estático).
 */
import { useCallback, useRef, useState } from "react";
import dynamic from "next/dynamic";
import { Button } from "@/components/ui/button";
import { SHARE_MY_HC_COPY, canShareMyHc, hasOtherPractitioners } from "./share-patient-logic";

import heroStyles from "./profile/hero.module.css";

const loadPanel = () => import("./share-patient-panel");
function preloadPanel() {
  void loadPanel().catch(() => {});
}
const SharePatientPanel = dynamic(() => loadPanel().then((m) => m.SharePatientPanel), {
  ssr: false,
  loading: () => null,
});

type PractitionerOption = { id: string; name: string };

export function SharePatientButton({
  patientId,
  viewerPractitionerId,
  capabilities,
  practitioners,
}: {
  patientId: string;
  /** `actor.practitionerId`: el autor de lo que se comparte (y el que sale del picker). */
  viewerPractitionerId: string | null;
  /** Capabilities del MIEMBRO (las del hero): sin `clinical.read` no hay HC propia que compartir. */
  capabilities: readonly string[];
  /** Profesionales del consultorio: sin otro que quien mira, no hay con quién compartir (no se pinta). */
  practitioners: readonly PractitionerOption[];
}) {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);
  // Al cerrar con Escape o «Cerrar» el foco vuelve al botón (`Button` no reenvía `ref`: se busca adentro); con un click
  // afuera no, el foco es de lo que se clickeó.
  const close = useCallback((opts?: { restoreFocus?: boolean }) => {
    setOpen(false);
    if (opts?.restoreFocus !== false) wrapRef.current?.querySelector<HTMLButtonElement>("button[aria-haspopup]")?.focus();
  }, []);

  if (!canShareMyHc(capabilities, viewerPractitionerId) || !hasOtherPractitioners(practitioners, viewerPractitionerId)) {
    return null;
  }

  return (
    <div ref={wrapRef} style={{ position: "relative" }}>
      <Button
        variant="ghost"
        onClick={() => setOpen((v) => !v)}
        onPointerEnter={preloadPanel}
        onFocus={preloadPanel}
        aria-expanded={open}
        aria-haspopup="dialog"
        className={heroStyles.action}
        style={{ fontSize: 12.5 }}
      >
        {/* FC-UI-D8: nunca «Compartir» a secas (choca con «Compartir con el paciente» de la ficha). */}
        {SHARE_MY_HC_COPY.trigger}
      </Button>
      {open && viewerPractitionerId && (
        <SharePatientPanel
          patientId={patientId}
          viewerPractitionerId={viewerPractitionerId}
          anchorRef={wrapRef}
          onClose={close}
        />
      )}
    </div>
  );
}
