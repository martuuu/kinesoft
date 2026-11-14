"use client";

/**
 * BC2 W3 · U-VIS · panel de un registro YA guardado (ficha raíz o archivo): chip de estado, con quién está compartido
 * («Dejar de compartir» por destinatario) y «Compartir con…» (`shareClinicalRecord`, C-HCR5). Solo comparten el autor
 * o su custodio (`canShare`); el server lo vuelve a chequear y su error se muestra tal cual.
 *
 * Archivo: compartirlo lo deja sin borrar (FK RESTRICT, D-HCR-7): el aviso va arriba del botón.
 * Si quien mira no comparte y no maneja ningún permiso de este registro, no se pinta nada: el chip «Solo yo» de un
 * registro ajeno mentiría.
 */
import { useId, useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { useSaveAction } from "@/hooks/use-save-action";
import { shareClinicalRecord } from "@/lib/clinical-grants";
import { ClinicalShareChip } from "./share-chip";
import { ClinicalShareList } from "./share-list";
import { RecipientChecklist } from "./recipient-checklist";
import { CLINICAL_SHARE_COPY, recordShareState, selectableRecipients } from "./logic";
import type { ClinicalRecordSharePanelProps } from "./types";

export function ClinicalRecordSharePanel({
  kind,
  recordId,
  authorPractitionerId,
  view,
  canShare,
  onChanged,
  recordLabel,
}: ClinicalRecordSharePanelProps) {
  const id = `crs${useId().replace(/:/g, "")}`;
  const save = useSaveAction();
  const [open, setOpen] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(() => new Set());

  const state = useMemo(
    () => recordShareState(view.grants, kind, recordId, authorPractitionerId),
    [view.grants, kind, recordId, authorPractitionerId]
  );
  const people = useMemo(() => selectableRecipients(view.recipients, authorPractitionerId), [view.recipients, authorPractitionerId]);
  const seeing = useMemo(() => new Set(state.grantees.map((g) => g.practitionerId)), [state.grantees]);
  const offer = canShare && people.some((p) => !seeing.has(p.practitionerId));

  if (!canShare && state.recordGrants.length === 0) return null;

  const toggle = (pid: string) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(pid)) next.delete(pid);
      else next.add(pid);
      return next;
    });

  const share = async () => {
    const ids = [...selected].filter((pid) => !seeing.has(pid));
    if (ids.length === 0) return;
    const out = await save.run(() => shareClinicalRecord({ kind, recordId, granteePractitionerIds: ids }), {
      key: "share",
      errorTo: "inline",
      success: () => CLINICAL_SHARE_COPY.sharedToast(ids.length, kind),
    });
    if (out.kind === "ok") {
      setSelected(new Set());
      setOpen(false);
      onChanged?.();
    }
  };

  return (
    <section
      {...(recordLabel
        ? { "aria-label": `${CLINICAL_SHARE_COPY.legend(kind)}: ${recordLabel}` }
        : { "aria-labelledby": `${id}-title` })}
      style={{ display: "flex", flexDirection: "column", gap: 8 }}
    >
      <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
        <h3 id={`${id}-title`} style={{ margin: 0, fontSize: 12, fontWeight: 600, color: "var(--navy-500)" }}>
          {CLINICAL_SHARE_COPY.legend(kind)}
        </h3>
        <ClinicalShareChip grantees={state.grantees} subject={kind} />
      </div>

      <ClinicalShareList
        grants={state.recordGrants}
        viaAuthor={state.viaAuthor}
        subject={kind}
        readOnly={!canShare}
        onChanged={onChanged}
      />

      {offer && (
        <div>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            aria-expanded={open}
            aria-controls={`${id}-pick`}
            onClick={() => setOpen((v) => !v)}
          >
            {CLINICAL_SHARE_COPY.shareOpen}
          </Button>
          {open && (
            <div id={`${id}-pick`} role="group" aria-label={CLINICAL_SHARE_COPY.shareOpen} style={{ marginTop: 6, display: "flex", flexDirection: "column", gap: 8 }}>
              <RecipientChecklist
                idPrefix={id}
                people={people}
                selected={selected}
                alreadySeeing={seeing}
                subject={kind}
                disabled={save.busy}
                onToggle={toggle}
                describedBy={kind === "FILE" ? `${id}-warn` : undefined}
              />
              {kind === "FILE" && (
                <p id={`${id}-warn`} style={{ margin: 0, fontSize: 11.5, color: "var(--navy-500)", lineHeight: 1.4 }}>
                  {CLINICAL_SHARE_COPY.fileWarning}
                </p>
              )}
              {save.error && (
                <p role="alert" style={{ margin: 0, padding: 8, borderRadius: 8, background: "var(--danger-bg)", color: "var(--danger-fg)", fontSize: 11.5 }}>
                  {save.error}
                </p>
              )}
              <div style={{ display: "flex", gap: 8 }}>
                <Button
                  type="button"
                  variant="primary"
                  size="sm"
                  disabled={selected.size === 0}
                  busy={save.isBusy("share")}
                  busyText={CLINICAL_SHARE_COPY.shareBusy}
                  onClick={() => void share()}
                >
                  {CLINICAL_SHARE_COPY.shareSubmit}
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={save.busy}
                  onClick={() => {
                    setOpen(false);
                    setSelected(new Set());
                    save.clearError();
                  }}
                >
                  {CLINICAL_SHARE_COPY.shareCancel}
                </Button>
              </div>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
