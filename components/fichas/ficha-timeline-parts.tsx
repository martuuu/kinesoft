"use client";

/**
 * BC2 W3 · U-FICHA · piezas de la línea de tiempo de la historia clínica que dependen de «quién ve qué» (C-HCR2):
 *
 * - `FichaVisibilityLine`: debajo de cada ficha raíz. Propia → chip «Solo yo» o «Compartida con Ana y Beto» (U-VIS, ZB-6)
 *   y «Quién la ve» (panel de U-VIS para compartir o dejar de compartir). Ajena → «Compartida con vos» o, si quien mira es el
 *   custodio, «De <autor> · a tu cargo» (también con «Quién la ve»: C-HCR5 deja compartir al custodio).
 * - `TimelineSessionBlock`: la sesión completada del plan (era `SessionBlock` de `evoluciones-view.tsx`) con
 *   «Pendiente de confirmar» cuando la cargó un suplente y nadie del equipo la confirmó (C-HCR6). Confirmar es de
 *   Seguimiento (U-PLAN): acá solo se avisa.
 * - `HiddenHistoryNotice`: hay fichas de otros profesionales que no se comparten con quien mira (C-HCR4: un booleano
 *   del server, sin cuántas ni de quién).
 *
 * Viaja en el chunk diferido `hc-ssr-parts` (SSR, junto con la tarjeta y el composer): nada de esto suma al first load
 * de `/pacientes/[id]`, y al salir de `evoluciones-view.tsx` el bloque de la sesión incluso le resta.
 */
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/modal";
import { Tag } from "@/components/ui/tag";
import styles from "./ficha-timeline-parts.module.css";
import { ClinicalShareChip } from "@/components/clinical-share/share-chip";
import { recordShareState } from "@/components/clinical-share/logic";
import { FichaSharePanelBody } from "@/components/fichas/ficha-visibility-field";
import {
  FICHA_VISIBILITY_COPY as C,
  canManageFichaShare,
  fichaOwnership,
  foreignFichaLabel,
  hasHiddenHistory,
  sessionPendingConfirmation,
} from "@/components/fichas/ficha-visibility-logic";
import { useFichaGrants } from "@/components/fichas/use-ficha-grants";
import { formatDateAR } from "@/lib/format";
import type { ClinicalNoteDTO, PatientClinicalHome, TimelineSessionDTO } from "@/lib/clinical-notes-types";

// ZB-6: alineada con el contenido de la tarjeta (16) y más cerca de SU tarjeta que de la siguiente (el `gap` del
// contenedor es 8; el `li` siguiente queda a ~20): antes se leía suelta entre dos tarjetas.
const lineStyle: React.CSSProperties = {
  display: "flex",
  alignItems: "center",
  gap: 8,
  flexWrap: "wrap",
  fontSize: 12,
  color: "var(--navy-500)",
  paddingLeft: 16,
  marginTop: -4,
};

export type FichaVisibilityLineProps = {
  note: ClinicalNoteDTO;
  viewerPractitionerId: string | null;
};

/** Línea «quién la ve» de una ficha raíz de la timeline. Las enmiendas heredan de la raíz (C-HCR2): no llevan línea. */
export function FichaVisibilityLine({ note, viewerPractitionerId }: FichaVisibilityLineProps) {
  const ownership = fichaOwnership(note, viewerPractitionerId);
  const manage = canManageFichaShare(note, viewerPractitionerId);
  // Solo se leen los permisos si hay algo propio (o en custodia) que mostrar: con lo compartido conmigo alcanza el DTO.
  const grants = useFichaGrants(note.patientId, manage);
  const [open, setOpen] = useState(false);
  if (note.amendsNoteId) return null;

  const foreign = foreignFichaLabel(note, viewerPractitionerId);
  // Propia anulada: no se comparte ni hay nada que decir (una anulada no se comparte, C-HCR5).
  if (!foreign && !manage) return null;
  const author = note.author.practitionerId;
  const state = grants.status === "ready" ? recordShareState(grants.view.grants, "NOTE", note.id, author) : null;

  return (
    <div style={lineStyle} data-ficha-visibility={ownership} data-testid="ficha-visibility">
      {foreign && <span data-testid="ficha-shared-by">{foreign}</span>}
      {/* El chip solo con los permisos ya leídos: antes de eso no se afirma «Solo yo» (podría estar compartida). */}
      {manage && state && <ClinicalShareChip grantees={state.grantees} />}
      {manage && (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className={styles.manage}
          data-testid="ficha-visibility-manage"
          aria-haspopup="dialog"
          // ZB-16: con N fichas, N botones «Quién la ve» iguales para un lector de pantalla. El texto visible no cambia.
          aria-label={`Quién ve la ficha «${note.title || formatDateAR(note.occurredAt)}»`}
          onClick={() => setOpen(true)}
        >
          {C.manage}
        </Button>
      )}
      {open && (
        <Modal open onClose={() => setOpen(false)} title={C.manageTitle} width={480}>
          <FichaSharePanelBody grants={grants} note={note} />
        </Modal>
      )}
    </div>
  );
}

/**
 * Línea de detalle de una sesión completada: «8/10 ejercicios · RPE 6». CF (§28, decisión 4): ya no lleva «EVA a → b»
 * (la EVA salió de toda la app; los puntajes viejos quedan en `Session.paInPre/paInPost` y no se muestran).
 */
export function sessionDetailLine(s: TimelineSessionDTO): string {
  const parts: string[] = [];
  if (s.exercisesTotal > 0) parts.push(`${s.exercisesDone}/${s.exercisesTotal} ejercicios`);
  if (s.rpe != null) parts.push(`RPE ${s.rpe}`);
  return parts.join(" · ");
}

export const TIMELINE_SESSION_COPY = {
  sessionTitle: "Sesión del plan",
  sessionInNote: "Sesión registrada",
  pendingHint: "La cargó un profesional que no es del equipo del plan. La confirma alguien del equipo desde Seguimiento.",
} as const;

/**
 * Sesión completada de un plan. Suelta (sin evolución de su turno en la página) va como tarjeta propia; dentro de una
 * evolución, indentada debajo (es el registro del plan: ejercicios, RPE), sin acciones: se edita en Seguimiento.
 */
export function TimelineSessionBlock({ session, nested = false }: { session: TimelineSessionDTO; nested?: boolean }) {
  const detail = sessionDetailLine(session);
  const pending = sessionPendingConfirmation(session);
  return (
    <section
      data-session-id={session.id}
      data-pending-confirmation={pending ? "" : undefined}
      style={{
        display: "grid",
        gap: 4,
        padding: nested ? "8px 12px" : 14,
        marginLeft: nested ? 16 : 0,
        borderRadius: "var(--r-md)",
        background: "rgba(246,249,253,0.8)",
        border: "1px dashed rgba(15,30,51,0.12)",
      }}
    >
      <div style={{ display: "flex", gap: 8, alignItems: "baseline", flexWrap: "wrap" }}>
        <strong style={{ fontSize: 12, color: "var(--navy-700)" }}>
          {nested ? TIMELINE_SESSION_COPY.sessionInNote : TIMELINE_SESSION_COPY.sessionTitle}
          {session.programTitle ? ` · ${session.programTitle}` : ""}
        </strong>
        <span style={{ fontSize: 12, color: "var(--navy-400)" }}>{formatDateAR(session.completedAt, "longDateTime")}</span>
        {pending && (
          <span title={TIMELINE_SESSION_COPY.pendingHint} data-testid="session-pending">
            <Tag tone="soft" variant="outline">
              {C.pending}
            </Tag>
            <span className="k-sr-only">{` (${TIMELINE_SESSION_COPY.pendingHint})`}</span>
          </span>
        )}
      </div>
      {detail && <span style={{ fontSize: 12, color: "var(--navy-500)" }}>{detail}</span>}
      {session.notes && (
        <p style={{ margin: 0, fontSize: 13, whiteSpace: "pre-wrap", overflowWrap: "anywhere", color: "var(--navy-700)" }}>
          {session.notes}
        </p>
      )}
    </section>
  );
}

/**
 * C-HCR4: aviso de que hay historia clínica de otros profesionales que quien mira no ve. `asEmpty` = la timeline está
 * vacía para quien mira (reemplaza «Todavía no hay fichas», que sería falso); si no, va al pie de la lista.
 */
export function HiddenHistoryNotice({
  summary,
  asEmpty = false,
  canWrite = false,
  writeHint,
  fallback = null,
}: {
  summary: PatientClinicalHome["summary"] | null | undefined;
  asEmpty?: boolean;
  canWrite?: boolean;
  /** «Escribí la primera arriba…» (el de la vista vacía de siempre), solo a quien escribe. */
  writeHint?: string;
  /** Lo que se pinta si NO hay historia oculta (la vista vacía de siempre). */
  fallback?: React.ReactNode;
}) {
  if (!hasHiddenHistory(summary)) return <>{fallback}</>;
  return (
    <div
      data-testid="hc-hidden-history"
      style={{ display: "grid", gap: 4, fontSize: 13, color: "var(--navy-500)", padding: asEmpty ? 0 : "4px 4px 0" }}
    >
      {asEmpty && <p style={{ margin: 0 }}>{C.hiddenEmpty}</p>}
      <p style={{ margin: 0 }}>{C.hiddenNotice}</p>
      <p style={{ margin: 0 }}>{C.hiddenHint}</p>
      {asEmpty && canWrite && writeHint && <p style={{ margin: "2px 0 0" }}>{writeHint}</p>}
    </div>
  );
}
