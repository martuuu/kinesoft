"use client";

/**
 * BC2 W3 · U-PAT · panel de «Compartir mi historia clínica con…» (atajo AUTHOR, decisión 8; C-HCR5, D-HCR-2).
 *
 * DIFERIDO: lo baja `share-patient-button.tsx` con `next/dynamic` al primer click (precarga en hover/foco). Así
 * `useSaveAction`, `useConfirm`, las actions de K-GRANT y su zod no entran al first load de `/pacientes/[id]` (≈179 de
 * 180 kB, `[CF5-P4]`).
 *
 * Qué hace:
 *  - lista con quién comparte quien mira lo SUYO de este paciente (`listPatientClinicalGrants`, solo ids y nombres);
 *  - «Compartir» suma el atajo con `shareAuthorClinicalRecord` (SOLO agrega: nunca revoca de rebote, a diferencia de
 *    `setPatientShares`, que reemplaza la lista entera y con una lista vieja cortaría sin preguntar);
 *  - «Dejar de compartir» = `revokeAllClinicalGrants` con `useConfirm` ANTES de `save.run` (ratchet `[CF5-ZF6-1]`): el
 *    primer diálogo corta el atajo y, si quedan fichas o archivos compartidos uno por uno, el segundo OFRECE cortarlos
 *    también (D-HCR-2). Los dos diálogos van antes del primer `await` de red.
 * Re-render: después de cada escritura el panel vuelve a leer la lista (patrón (c) de `useSaveAction`).
 */
import { useCallback, useEffect, useId, useRef, useState, type RefObject } from "react";
import { Button } from "@/components/ui/button";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { useSaveAction } from "@/hooks/use-save-action";
import { listPatientClinicalGrants, revokeAllClinicalGrants, shareAuthorClinicalRecord } from "@/lib/clinical-grants";
import type { PatientClinicalGrantsView } from "@/lib/clinical-grants-types";
import {
  SHARE_MY_HC_COPY as COPY,
  addableRecipients,
  myShareRows,
  recordsLabel,
  revokeConfirmCopy,
  revokeIncludesRecords,
  revokeRecordsConfirmCopy,
  type MyShareRow,
} from "./share-patient-logic";

type LoadState = { kind: "loading" } | { kind: "ready"; view: PatientClinicalGrantsView } | { kind: "error" };

export function SharePatientPanel({
  patientId,
  viewerPractitionerId,
  anchorRef,
  onClose,
  initialView,
}: {
  patientId: string;
  viewerPractitionerId: string;
  /** El contenedor del botón: un click ahí no cuenta como «afuera» (el botón ya alterna). */
  anchorRef?: RefObject<HTMLElement>;
  /** `restoreFocus: false` = se cerró con un click afuera (el foco queda donde se clickeó). */
  onClose: (opts?: { restoreFocus?: boolean }) => void;
  /** Solo para el render test (sin effects): arranca con la lista ya leída. */
  initialView?: PatientClinicalGrantsView;
}) {
  const titleId = useId();
  const introId = useId();
  const confirm = useConfirm();
  // Editor en línea que queda abierto: sin toast de éxito; el error, adentro del panel (diseño §1d).
  const save = useSaveAction({ errorTo: "inline", errorTitle: "No se guardó" });
  const [state, setState] = useState<LoadState>(initialView ? { kind: "ready", view: initialView } : { kind: "loading" });
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const panelRef = useRef<HTMLDivElement>(null);
  // Mientras hay un `useConfirm` abierto, el click y el Escape son del diálogo, no del panel (si no, el panel se
  // desmontaba en medio de «¿Dejar de compartir…?»).
  const confirming = useRef(false);

  const reload = useCallback(async () => {
    try {
      const r = await listPatientClinicalGrants({ patientId });
      setState(r.ok ? { kind: "ready", view: r.data } : { kind: "error" });
    } catch (e) {
      console.error("listPatientClinicalGrants failed", e);
      setState({ kind: "error" });
    }
  }, [patientId]);

  useEffect(() => {
    if (!initialView) void reload();
  }, [initialView, reload]);

  // Foco al abrir (el título, para que el lector de pantalla lea el diálogo) y cierre con Escape / click afuera.
  useEffect(() => {
    panelRef.current?.focus();
    const onDown = (e: MouseEvent) => {
      if (confirming.current) return;
      const t = e.target as Node;
      if (panelRef.current?.contains(t) || anchorRef?.current?.contains(t)) return;
      onClose({ restoreFocus: false });
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [anchorRef, onClose]);

  const ask = async (opts: Parameters<typeof confirm>[0]) => {
    confirming.current = true;
    try {
      return await confirm(opts);
    } finally {
      confirming.current = false;
      // ZB-15: al cerrar el confirm el foco caía en `BODY` (el botón que lo abrió puede haberse desmontado o
      // deshabilitado): vuelve al panel, que sigue abierto.
      panelRef.current?.focus();
    }
  };

  const view = state.kind === "ready" ? state.view : null;
  const rows = view ? myShareRows(view, viewerPractitionerId) : [];
  const addable = view ? addableRecipients(view, viewerPractitionerId) : [];

  const toggle = (id: string) => {
    save.markEdited("share");
    setPicked((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const share = () => {
    if (save.busy || picked.size === 0) return;
    const ids = Array.from(picked);
    void save
      .run(
        async () => {
          const r = await shareAuthorClinicalRecord({ patientId, granteePractitionerIds: ids });
          if (r.ok) await reload();
          return r;
        },
        { key: "share" }
      )
      .then((o) => {
        if (o.kind === "ok") setPicked(new Set());
      });
  };

  const revoke = async (row: MyShareRow) => {
    if (save.busy) return;
    // D-HCR-2: los dos diálogos ANTES de `save.run` (el segundo solo si corta el atajo y hay registros sueltos).
    if (!(await ask(revokeConfirmCopy(row)))) return;
    const second = revokeRecordsConfirmCopy(row);
    const alsoRecords = second ? await ask(second) : false;
    void save.run(
      async () => {
        const r = await revokeAllClinicalGrants({
          patientId,
          granteePractitionerId: row.practitionerId,
          includeRecords: revokeIncludesRecords(row, alsoRecords),
        });
        if (r.ok) await reload();
        return r;
      },
      { key: `revoke:${row.practitionerId}` }
    );
  };

  return (
    <div
      ref={panelRef}
      role="dialog"
      aria-labelledby={titleId}
      aria-describedby={introId}
      tabIndex={-1}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.stopPropagation();
          onClose();
        }
      }}
      onBlur={(e) => {
        // ZB-15: es un `role="dialog"` no modal; si el Tab saca el foco del panel (a «Editar», las pestañas…) se cierra,
        // como con un click afuera. Mientras hay un confirm abierto el foco es del diálogo y el panel sigue.
        if (confirming.current) return;
        const next = e.relatedTarget as Node | null;
        if (!next || panelRef.current?.contains(next) || anchorRef?.current?.contains(next)) return;
        onClose({ restoreFocus: false });
      }}
      data-testid="share-my-hc-panel"
      style={{
        position: "absolute",
        top: "calc(100% + 6px)",
        right: 0,
        width: "min(340px, calc(100vw - 32px))",
        background: "rgba(255,255,255,0.98)",
        backdropFilter: "blur(8px)",
        border: "1px solid rgba(15,30,51,0.1)",
        borderRadius: 14,
        boxShadow: "0 20px 40px -12px rgba(15,30,51,0.18)",
        padding: 14,
        zIndex: 50,
      }}
    >
      <h2 id={titleId} style={{ fontSize: 13.5, fontWeight: 700, color: "var(--navy-900)", margin: "0 0 6px" }}>
        {COPY.title}
      </h2>
      <p id={introId} style={{ fontSize: 11.5, color: "var(--navy-500)", margin: "0 0 12px", lineHeight: 1.4 }}>
        {COPY.intro}
      </p>

      {state.kind === "loading" && (
        <p role="status" style={{ fontSize: 12, color: "var(--navy-300)", margin: "8px 4px" }}>
          {COPY.loading}
        </p>
      )}
      {state.kind === "error" && (
        <p role="alert" style={{ fontSize: 12, color: "var(--danger-fg)", margin: "8px 4px" }}>
          {COPY.loadFailed}
        </p>
      )}

      {view && (
        <>
          <section aria-label={COPY.sharedWith}>
            <div style={sectionLabel}>{COPY.sharedWith}</div>
            {rows.length === 0 ? (
              <p style={{ fontSize: 12, color: "var(--navy-500)", margin: "4px 0 10px" }}>{COPY.onlyMe}</p>
            ) : (
              <ul style={{ listStyle: "none", margin: "0 0 10px", padding: 0, display: "grid", gap: 4 }}>
                {rows.map((row) => (
                  <li
                    key={row.practitionerId}
                    style={{ display: "flex", alignItems: "center", gap: 8, justifyContent: "space-between", padding: "6px 4px" }}
                  >
                    <span style={{ minWidth: 0 }}>
                      <span style={{ display: "block", fontSize: 13, color: "var(--navy-900)" }}>{row.name}</span>
                      <span style={{ display: "block", fontSize: 11.5, color: "var(--navy-500)" }}>
                        {[row.author ? COPY.wholeHc : null, row.records > 0 ? recordsLabel(row.records) : null]
                          .filter(Boolean)
                          .join(" · ")}
                      </span>
                    </span>
                    <Button
                      type="button"
                      variant="ghost"
                      onClick={() => void revoke(row)}
                      disabled={save.busy}
                      busy={save.isBusy(`revoke:${row.practitionerId}`)}
                      busyText="Guardando…"
                      aria-label={`${COPY.revoke} con ${row.name}`}
                      style={{ fontSize: 12, padding: "6px 10px", color: "var(--warn-fg)", flexShrink: 0 }}
                    >
                      {COPY.revoke}
                    </Button>
                  </li>
                ))}
              </ul>
            )}
          </section>

          {addable.length === 0 ? (
            <p style={{ fontSize: 12, color: "var(--navy-500)", margin: "4px 0 0" }}>{COPY.noneLeft}</p>
          ) : (
            <fieldset style={{ border: "none", margin: 0, padding: 0 }}>
              <legend style={sectionLabel}>{COPY.addLegend}</legend>
              <div style={{ display: "flex", flexDirection: "column", gap: 2, maxHeight: 200, overflow: "auto" }}>
                {addable.map((p) => (
                  <label
                    key={p.practitionerId}
                    style={{
                      display: "flex",
                      alignItems: "center",
                      gap: 10,
                      padding: "8px 6px",
                      borderRadius: 8,
                      cursor: "pointer",
                      minHeight: 44,
                      background: picked.has(p.practitionerId) ? "rgba(200,245,100,0.15)" : "transparent",
                    }}
                  >
                    <input
                      type="checkbox"
                      checked={picked.has(p.practitionerId)}
                      onChange={() => toggle(p.practitionerId)}
                      disabled={save.busy}
                      style={{ width: 18, height: 18, accentColor: "var(--sky-700)", flexShrink: 0 }}
                    />
                    <span style={{ fontSize: 13, color: "var(--navy-900)" }}>{p.name}</span>
                  </label>
                ))}
              </div>
            </fieldset>
          )}
        </>
      )}

      {save.error && (
        <div role="alert" style={{ marginTop: 10, padding: 8, borderRadius: 8, background: "var(--danger-bg)", color: "var(--danger-fg)", fontSize: 11.5 }}>
          {save.error}
        </div>
      )}
      {save.justSaved("share") && (
        <div role="status" style={{ marginTop: 10, padding: 8, borderRadius: 8, background: "rgba(200,245,100,0.2)", color: "var(--navy-900)", fontSize: 11.5 }}>
          {COPY.done}
        </div>
      )}

      <div style={{ display: "flex", justifyContent: "space-between", gap: 8, marginTop: 12 }}>
        <Button type="button" variant="ghost" onClick={() => onClose()} style={{ fontSize: 12, padding: "8px 12px" }}>
          {COPY.close}
        </Button>
        {addable.length > 0 && (
          <Button
            type="button"
            variant="primary"
            onClick={share}
            disabled={save.busy || picked.size === 0}
            busy={save.isBusy("share")}
            busyText="Guardando…"
            style={{ fontSize: 12, padding: "8px 14px" }}
          >
            {COPY.share}
          </Button>
        )}
      </div>
    </div>
  );
}

const sectionLabel = {
  fontSize: 11,
  fontWeight: 700,
  color: "var(--navy-300)",
  textTransform: "uppercase",
  letterSpacing: "0.06em",
  marginBottom: 6,
  padding: 0,
} as const;
