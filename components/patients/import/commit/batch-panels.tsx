/**
 * BC1 · IMP-UI2b: los paneles de la página de un lote según su estado. Server-safe (sin "use client"): lo único que
 * escribe es la isla de deshacer (`UndoControl`).
 *
 * - COMMITTED: resumen, reporte CSV (`DownloadButton`, GA · LOAD-PAC2: fetch + blob con «Preparando…» y el error en
 *   castellano; antes era `<a download>` y el clic no mostraba nada hasta que llegaba el archivo, y un 429 bajaba un
 *   archivo con «Too many requests». La ruta audita antes del primer byte y no lleva nombre, DNI ni contacto), atajos a
 *   Pacientes con los filtros de IMP-UNQ y «Deshacer importación» con la ventana de 7 días.
 * - UNDOING: «Retomar el deshacer» (IMP-UNDO-3).
 * - UNDONE: totales y quiénes se mantuvieron, con el motivo; lo que no se revierte.
 * - DISCARDED: nada se guardó; empezar de nuevo.
 */
import type { ReactNode } from "react";
import Link from "next/link";
import { ButtonLink } from "@/components/ui/button";
import { DownloadButton } from "@/components/ui/download-button";
import { Card } from "@/components/ui/card";
import { IconCheckCircle, IconAlert, IconFile } from "@/components/ui/icons";
import { formatDateAR } from "@/lib/format";
import {
  IMPORT_ASSIGN_COPY,
  IMPORT_COPY,
  IMPORT_UNDO_COPY,
  importKeptReasonLabel,
} from "@/lib/patient-import/copy";
import { DIRECTORY_IMPORT_FILTER_VALUES } from "@/lib/patients-list-logic";
import { COMMIT_COPY, fmtCount } from "./commit-copy";
import { undoWindow, type ImportSummaryView } from "./commit-logic";
import { UndoControl } from "./undo-control";
import s from "./commit.module.css";

const when = (iso: string | null | undefined) => (iso ? formatDateAR(iso, "longDateTime") : null);

function Panel({ tone, icon, title, meta, children }: { tone?: "ok" | "warn" | "muted"; icon?: ReactNode; title: string; meta?: ReactNode; children?: ReactNode }) {
  return (
    <Card className={s.panel} data-tone={tone}>
      <div className={s.panelHead}>
        {icon ? <span className={s.panelIcon} aria-hidden="true">{icon}</span> : null}
        <div className={s.panelTitles}>
          <h2 className={s.panelTitle}>{title}</h2>
          {meta ? <p className={s.panelMeta}>{meta}</p> : null}
        </div>
      </div>
      {children}
    </Card>
  );
}

/**
 * Los status de la ruta del reporte (`app/api/pacientes/importar/[batchId]/reporte/route.ts`) llegan con cuerpo en
 * inglés («Forbidden», «Gone»): el mapa por default de `DownloadButton` es el de las fichas (un 403 ahí habla de «esta
 * nota»), así que estos van propios. 401 y 503 quedan con el default (sesión vencida, no disponible).
 */
const REPORT_STATUS_MESSAGES: Partial<Record<number, string>> = {
  403: "No tenés permiso para descargar el reporte de esta importación.",
  404: "No encontramos esta importación. Actualizá la página.",
  410: COMMIT_COPY.reportPurged,
  429: "Descargaste el reporte muchas veces seguidas. Esperá un momento y probá de nuevo.",
};

function ReportLink({ batchId, purged }: { batchId: string; purged: boolean }) {
  if (purged) return <p className={s.note}>{COMMIT_COPY.reportPurged}</p>;
  return (
    <div className={s.reportRow}>
      <DownloadButton
        href={`/api/pacientes/importar/${encodeURIComponent(batchId)}/reporte`}
        filename="importacion-pacientes.csv"
        className={s.reportButton}
        statusMessages={REPORT_STATUS_MESSAGES}
      >
        <IconFile size={16} />
        {IMPORT_COPY.reportCta}
      </DownloadButton>
      <p className={s.note}>{IMPORT_COPY.reportHint}</p>
    </div>
  );
}

function Stat({ label, value }: { label: string; value: number }) {
  return (
    <div className={s.stat}>
      <dt className={s.statLabel}>{label}</dt>
      <dd className={s.statValue}>{fmtCount(value)}</dd>
    </div>
  );
}

const patientsHref = (q: Record<string, string>) => `/pacientes?${new URLSearchParams(q).toString()}`;

/** ZB-20: «Ver el detalle por fila» adentro del primer panel, junto al reporte (suelto abajo no se encontraba). */
function DetailLink({ href }: { href?: string }) {
  if (!href) return null;
  return (
    <p className={s.note}>
      <Link href={href} className={s.inlineLink} scroll={false}>
        {COMMIT_COPY.seeDetail}
      </Link>
    </p>
  );
}

/**
 * ZA-1b: `otherOpenBatchId` = el lote abierto del consultorio cuando NO es este (la página lo lee con
 * `getOpenPatientImport`). Con otro abierto el deshacer no puede arrancar (el lote que se deshace pasa a ser el abierto),
 * así que en vez del botón va el motivo y el atajo.
 */
export function CommittedPanels({
  summary,
  now,
  detailHref,
  otherOpenBatchId = null,
}: {
  summary: ImportSummaryView;
  now: Date;
  detailHref?: string;
  otherOpenBatchId?: string | null;
}) {
  const k = summary.counts.byKind;
  const created = summary.patientsCreated ?? k.NEW + k.MERGED;
  const skipped = summary.counts.byStatus?.SKIPPED ?? 0;
  const purged = Boolean(summary.purgedAtIso);
  const win = undoWindow(summary.undoUntilIso, now);
  const practitioner = summary.assignPractitionerId
    ? summary.practitioners.find((p) => p.id === summary.assignPractitionerId)?.name
    : null;
  const committedAt = when(summary.committedAtIso);

  return (
    <>
      <Panel tone="ok" icon={<IconCheckCircle size={22} />} title={COMMIT_COPY.committedPanelTitle} meta={committedAt ? COMMIT_COPY.committedAt(committedAt) : undefined}>
        <dl className={s.stats}>
          <Stat label={COMMIT_COPY.statCreated} value={created} />
          <Stat label={COMMIT_COPY.statFilled} value={k.FILL} />
          <Stat label={COMMIT_COPY.statReactivated} value={k.REACTIVATE} />
          <Stat label={COMMIT_COPY.statNoDni} value={summary.counts.noDni} />
          {skipped > 0 ? <Stat label={COMMIT_COPY.statSkipped} value={skipped} /> : null}
        </dl>
        <p className={s.note}>
          {/* CZ-HCU (R-W0-3): `commonHint` termina en «elegí «Un profesional»» y acá ya no hay selector: va el mismo dato en
              pasado (`commonSaved`, ya nombra «Consultorio común»). */}
          {practitioner ? COMMIT_COPY.assignSavedTo(practitioner) : IMPORT_ASSIGN_COPY.commonSaved}
        </p>
        <ReportLink batchId={summary.id} purged={purged} />
        <DetailLink href={detailHref} />
      </Panel>

      <Panel title={COMMIT_COPY.shortcutsTitle}>
        <div className={s.shortcuts}>
          <ButtonLink variant="ghost" size="sm" href={patientsHref({ origen: DIRECTORY_IMPORT_FILTER_VALUES.origen })}>
            {COMMIT_COPY.shortcutImported}
          </ButtonLink>
          {summary.counts.noDni > 0 ? (
            <ButtonLink variant="ghost" size="sm" href={patientsHref({ dni: DIRECTORY_IMPORT_FILTER_VALUES.dni })}>
              {COMMIT_COPY.shortcutNoDni}
            </ButtonLink>
          ) : null}
          {summary.assignPractitionerId === null ? (
            <ButtonLink variant="ghost" size="sm" href={patientsHref({ asignado: DIRECTORY_IMPORT_FILTER_VALUES.asignado })}>
              {COMMIT_COPY.shortcutCommon}
            </ButtonLink>
          ) : null}
        </div>
      </Panel>

      <Panel tone="muted" title={COMMIT_COPY.undoTitle} meta={win.kind === "open" && summary.undoUntilIso ? COMMIT_COPY.undoUntil(when(summary.undoUntilIso) ?? "") : undefined}>
        {win.kind === "expired" ? (
          <p className={s.note}>{IMPORT_UNDO_COPY.windowExpired}</p>
        ) : otherOpenBatchId ? (
          <>
            <p className={s.body}>{COMMIT_COPY.undoOtherOpen}</p>
            <div className={s.shortcuts}>
              <ButtonLink variant="ghost" size="sm" href={`/pacientes/importar/${encodeURIComponent(otherOpenBatchId)}`}>
                {COMMIT_COPY.undoOtherOpenCta}
              </ButtonLink>
            </div>
          </>
        ) : (
          <>
            <p className={s.body}>
              {win.kind === "open" ? `${IMPORT_UNDO_COPY.windowLeft(win.daysLeft)} ` : ""}
              {IMPORT_UNDO_COPY.fillsNotReverted}
            </p>
            <UndoControl />
          </>
        )}
      </Panel>
    </>
  );
}

export function UndoingPanel() {
  return (
    <Panel tone="warn" icon={<IconAlert size={20} />} title={COMMIT_COPY.undoResumeTitle}>
      <p className={s.body}>{COMMIT_COPY.undoResumeBody}</p>
      <UndoControl resume />
    </Panel>
  );
}

export function UndonePanel({ summary, detailHref }: { summary: ImportSummaryView; detailHref?: string }) {
  const t = summary.undoTotals;
  const undoneAt = when(summary.undoneAtIso);
  const kept = summary.keptByReason ?? [];
  return (
    <>
      <Panel tone="muted" title={COMMIT_COPY.undoneTitle} meta={undoneAt ? COMMIT_COPY.undoneAt(undoneAt) : undefined}>
        {t ? (
          <dl className={s.stats}>
            <Stat label={COMMIT_COPY.statArchived} value={t.archived} />
            <Stat label={COMMIT_COPY.statKept} value={t.kept} />
          </dl>
        ) : (
          <p className={s.body}>{COMMIT_COPY.undoneGeneric}</p>
        )}
        {kept.length > 0 ? (
          <div className={s.kept}>
            <h3 className={s.subTitle}>{COMMIT_COPY.keptTitle}</h3>
            <ul className={s.keptList}>
              {kept.map((r) => (
                <li key={r.reason}>{COMMIT_COPY.keptReason(importKeptReasonLabel(r.reason), r.patients)}</li>
              ))}
            </ul>
          </div>
        ) : null}
        <ul className={s.notes}>
          <li>{IMPORT_UNDO_COPY.fillsNotReverted}</li>
          <li>{IMPORT_UNDO_COPY.reimportReactivates}</li>
          <li>{IMPORT_UNDO_COPY.dniBlocksManual}</li>
        </ul>
        <div className={s.shortcuts}>
          <ButtonLink variant="ghost" size="sm" href={patientsHref({ filter: "archived", origen: DIRECTORY_IMPORT_FILTER_VALUES.origen })}>
            {COMMIT_COPY.seeArchived}
          </ButtonLink>
          <ButtonLink variant="ghost" size="sm" href="/pacientes/importar">
            {COMMIT_COPY.importAnother}
          </ButtonLink>
        </div>
        <ReportLink batchId={summary.id} purged={Boolean(summary.purgedAtIso)} />
        <DetailLink href={detailHref} />
      </Panel>
    </>
  );
}

export function DiscardedPanel() {
  return (
    <Panel tone="muted" title={IMPORT_COPY.discarded} meta={COMMIT_COPY.discardedBody}>
      <div className={s.shortcuts}>
        <ButtonLink href="/pacientes/importar">{COMMIT_COPY.importAnother}</ButtonLink>
      </div>
    </Panel>
  );
}

/** Un paso numerado del borrador («1 · ¿De quién son?»). El número es decorativo: el título ya dice qué es. */
export function ImportStep({ n, title, aside, children }: { n: number; title: string; aside?: ReactNode; children: ReactNode }) {
  return (
    <Card className={s.step}>
      <div className={s.stepHead}>
        <span className={s.stepNumber} aria-hidden="true">
          {n}
        </span>
        <h2 className={s.stepTitle}>{title}</h2>
        {aside ? <div className={s.stepAside}>{aside}</div> : null}
      </div>
      {children}
    </Card>
  );
}
