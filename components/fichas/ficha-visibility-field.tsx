"use client";

/**
 * BC2 W3 · U-FICHA · «Quién la ve» en el formulario de la ficha (decisión 8: «Solo yo» por default o «Compartida
 * con…»). Presentacional: el estado (`ClinicalVisibilityValue`) y la lectura de permisos (`useFichaGrants`) los tiene
 * `FichaForm`, que después de crear la ficha manda `visibilityGranteeIds(value)` a `shareClinicalRecord` en el mismo
 * `save.run` (handoff de U-VIS).
 *
 * - `FichaVisibilitySelector`: el selector de U-VIS (lazy, sin SSR) con los destinatarios que da el server, y el aviso
 *   de quiénes ya la ven por el atajo «Compartir mi historia clínica con…» (salen marcados como «Ya la ve»).
 * - `FichaVisibilityToggle`: el botón compacto del composer inline («Quién la ve: Solo yo»), para no sumar una fila al
 *   composer (revisión b A1: a 1024×768 el composer no puede crecer).
 *
 * Solo viaja en módulos diferidos (`ficha-form.tsx`: chunk `hc-ssr-parts` y `FichaDrawer`).
 */
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { IconChevD } from "@/components/ui/icons";
import { Modal } from "@/components/ui/modal";
import { ClinicalShareChip } from "@/components/clinical-share/share-chip";
import { LazyClinicalRecordSharePanel, LazyClinicalVisibilitySelector } from "@/components/clinical-share/lazy";
import { recordShareState } from "@/components/clinical-share/logic";
import { reloadFichaGrants, useFichaGrants } from "@/components/fichas/use-ficha-grants";
import type { ClinicalNoteDTO } from "@/lib/clinical-notes-types";
import { FICHA_VISIBILITY_COPY as C, visibilitySummary } from "@/components/fichas/ficha-visibility-logic";
import type { ClinicalVisibilityValue, PatientClinicalGrantsState } from "@/components/clinical-share/types";

const hintStyle: React.CSSProperties = { fontSize: 12, color: "var(--navy-500)", margin: 0 };

export function FichaVisibilitySelector({
  grants,
  authorPractitionerId,
  value,
  onChange,
  disabled,
  idPrefix,
}: {
  grants: PatientClinicalGrantsState;
  authorPractitionerId: string | null;
  value: ClinicalVisibilityValue;
  onChange: (next: ClinicalVisibilityValue) => void;
  disabled?: boolean;
  idPrefix: string;
}) {
  if (grants.status === "loading") {
    return (
      <p role="status" aria-busy="true" style={hintStyle} data-testid="ficha-visibility-loading">
        {C.legend}: {C.loading}
      </p>
    );
  }
  if (grants.status === "error") {
    // Sin la lista no se puede elegir a nadie: la ficha igual se guarda «Solo yo» (el default seguro).
    return (
      <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
        <span role="alert" style={{ ...hintStyle, color: "var(--danger-fg)" }}>
          {C.loadFailed}
        </span>
        <Button type="button" variant="ghost" size="sm" onClick={grants.reload} disabled={disabled}>
          {C.retry}
        </Button>
      </div>
    );
  }
  // Los del atajo AUTHOR del autor ya ven todo lo que carga (también esta ficha nueva): «Ya la ve».
  const { viaAuthor } = recordShareState(grants.view.grants, "NOTE", "", authorPractitionerId);
  return (
    <div style={{ display: "grid", gap: 6 }} data-testid="ficha-visibility">
      <LazyClinicalVisibilitySelector
        value={value}
        onChange={onChange}
        recipients={grants.view.recipients}
        authorPractitionerId={authorPractitionerId}
        alreadySeeingIds={viaAuthor.map((p) => p.practitionerId)}
        subject="NOTE"
        disabled={disabled}
        idPrefix={idPrefix}
        legend={C.legend}
      />
      {viaAuthor.length > 0 && <p style={hintStyle}>{C.viaAuthorHint(viaAuthor.map((p) => p.name))}</p>}
    </div>
  );
}

/** Botón compacto del composer inline: dice el valor actual y abre/cierra el selector (`aria-expanded`). */
export function FichaVisibilityToggle({
  value,
  grants,
  open,
  onToggle,
  controlsId,
  disabled,
}: {
  value: ClinicalVisibilityValue;
  grants: PatientClinicalGrantsState;
  open: boolean;
  onToggle: () => void;
  controlsId: string;
  disabled?: boolean;
}) {
  const summary = visibilitySummary(value, grants.status === "ready" ? grants.view.recipients : []);
  return (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      data-testid="ficha-visibility-toggle"
      aria-expanded={open}
      // W3-REV-9 (a11y): plegado, el selector no está en el DOM; un `aria-controls` a un id inexistente es inválido.
      aria-controls={open ? controlsId : undefined}
      disabled={disabled}
      onClick={onToggle}
    >
      <span>
        {C.legend}: <strong style={{ fontWeight: 600 }}>{summary}</strong>
      </span>
      <span aria-hidden="true" style={{ display: "inline-flex" }}>
        <IconChevD size={14} style={{ transform: open ? "rotate(180deg)" : undefined }} />
      </span>
    </Button>
  );
}

/**
 * «Quién la ve» al EDITAR una ficha propia (lo pone `FichaDrawer` arriba del form, fuera del `<form>`). Una ficha ya
 * guardada se comparte o se deja de compartir en el acto (panel de U-VIS: `shareClinicalRecord`, `revokeClinicalGrant`
 * con `useConfirm` antes del await), no al «Guardar cambios».
 */
export function FichaEditShare({ note }: { note: Pick<ClinicalNoteDTO, "id" | "patientId" | "author"> }) {
  const [open, setOpen] = useState(false);
  const grants = useFichaGrants(note.patientId);
  const state = grants.status === "ready" ? recordShareState(grants.view.grants, "NOTE", note.id, note.author.practitionerId) : null;
  return (
    <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", marginBottom: 12 }} data-testid="ficha-edit-visibility">
      <span style={{ fontSize: 12, fontWeight: 600, color: "var(--navy-500)" }}>{C.legend}</span>
      {state && <ClinicalShareChip grantees={state.grantees} />}
      <Button type="button" variant="ghost" size="sm" aria-haspopup="dialog" onClick={() => setOpen(true)}>
        {C.change}
      </Button>
      {open && (
        <Modal open onClose={() => setOpen(false)} title={C.manageTitle} width={480}>
          <FichaSharePanelBody grants={grants} note={note} />
        </Modal>
      )}
    </div>
  );
}

/** Cuerpo del diálogo «Quién ve esta ficha» (timeline y editar): panel de U-VIS, o cargando / error con reintento. */
export function FichaSharePanelBody({
  grants,
  note,
}: {
  grants: PatientClinicalGrantsState;
  note: Pick<ClinicalNoteDTO, "id" | "patientId" | "author">;
}) {
  if (grants.status === "ready") {
    return (
      <LazyClinicalRecordSharePanel
        kind="NOTE"
        recordId={note.id}
        authorPractitionerId={note.author.practitionerId}
        view={grants.view}
        // Solo se monta para el autor o su custodio (`canManageFichaShare`); la barrera es `shareClinicalRecord`.
        canShare
        onChanged={() => reloadFichaGrants(note.patientId)}
      />
    );
  }
  if (grants.status === "error") {
    return (
      <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
        <span role="alert" style={{ fontSize: 13, color: "var(--danger-fg)" }}>
          {C.loadFailed}
        </span>
        <Button type="button" variant="ghost" size="sm" onClick={grants.reload}>
          {C.retry}
        </Button>
      </div>
    );
  }
  return (
    <p role="status" aria-busy="true" style={{ margin: 0, fontSize: 13, color: "var(--navy-500)" }}>
      {C.loading}
    </p>
  );
}
