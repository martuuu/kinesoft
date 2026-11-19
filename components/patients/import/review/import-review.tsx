/**
 * BC1 · IMP-UI2a: la vista previa de «Importar pacientes» (§B.6 del diseño, C-IMP2: TODAS las coincidencias y
 * conflictos en tablas ANTES de confirmar). La compone la página `/pacientes/importar/[batchId]` (IMP-UI2b), que ya
 * pasó el gate C-IMP2 y trae el resumen y la página de filas del server.
 *
 * Server-safe a propósito (sin "use client"): pestañas, tabla y paginación son `Link` + HTML armado en el server, y la
 * única isla cliente son los botones que deciden (`review-actions.tsx`). Con 50 unidades por página y varias filas por
 * unidad, hidratar la tabla entera sería pagar JS por algo que no cambia sin pasar por el server.
 *
 * Qué se muestra de cada paciente: nombre, DNI, nacimiento y teléfono (lo mínimo para decidir si dos filas son la
 * misma persona). Nada clínico. La tabla es densa en escritorio y pasa a tarjetas debajo de 768 px (CSS, sin JS).
 *
 * CF6d (QF-UR):
 * - «Ya importados» (C-QF-IMP2): la pestaña sale de `IMPORT_TABS`; en borrador, un banner con cuántos y la fecha de la
 *   importación anterior. Cada unidad llega con «No importar» precargado y su vuelta atrás es «Completar vacíos».
 * - «No importar» (C-QF-IMP9) va en la FILA del paciente (la líder), no en el detalle de abajo: Martin pidió verlo «en
 *   cada fila» (§37.1, 1b: «Descartar» existía pero no se encontraba). Los conflictos lo tienen entre sus opciones.
 * - Nota por paciente (C-QF-IMP3): «Con nota» y el botón «Nota» en la celda del paciente (`RowNote`, isla cliente); el
 *   texto no se pinta en la tabla. Si la ficha de la base ya tiene «Nota del consultorio», el detalle avisa que la del
 *   archivo no la reemplaza (C-QF-IMP5).
 */
import type { ReactNode } from "react";
import Link from "next/link";
import { PatientsPagination } from "@/components/patients/patients-pagination";
import { cn } from "@/lib/cn";
import {
  IMPORT_PAGE_SIZE,
  type ImportBatchSummary,
  type ImportPreviewPage,
  type ImportPreviewRow,
  type ImportPreviewUnit,
} from "@/lib/patient-import-types";
import {
  IMPORT_BADGES,
  IMPORT_CONFLICT_COPY,
  IMPORT_CONFLICT_PENDING,
  IMPORT_COPY,
  IMPORT_FIELD_LABELS,
  IMPORT_FILL_COPY,
  IMPORT_PREV_IMPORTED_COPY,
  IMPORT_ROW_NOTE_COPY,
  IMPORT_TAB_HINTS,
  IMPORT_TABS,
  importWarningLabel,
  type ImportTabKey,
} from "@/lib/patient-import/copy";
import type { ImportDecision, NormalizedRow } from "@/lib/patient-import/types";
import { AcceptSuggestionsButton, DecisionChoices, DecisionToggle, ReviewSaveProvider } from "./review-actions";
import { RowNote } from "./row-note-drawer";
import {
  REVIEW_COPY,
  canNoteRow,
  decisionLabel,
  discardUndoLabel,
  formatImportDob,
  importRowName,
  isFileConflict,
  isPrevImportedUnit,
  isUnitUndecided,
  reviewHref,
  reviewMode,
  rowResultLabel,
  rowNoteMatchWarning,
  rowResultTone,
  unitControls,
  unitDecision,
  unitDecisionItems,
  unitKeyRow,
  unitLeadRow,
  type ReviewMode,
} from "./review-logic";
import styles from "./import-review.module.css";

export function ImportReview(props: {
  batchId: string;
  summary: ImportBatchSummary;
  tab: ImportTabKey;
  page: number;
  rows: ImportPreviewPage;
  editable: boolean;
}) {
  const { batchId, summary, rows } = props;
  const tab = rows.tab ?? props.tab;
  const mode = reviewMode(summary.status, props.editable);
  const undecided = summary.counts.undecided;
  // INT-W3 (IMP-UI2b-3): `summary.needsReview` se lee en cada render (unidades NEEDS_REVIEW al día); `counts.byStatus` solo
  // lo reescribe el TRAMO, así que después de decidir el aviso quedaba viejo hasta el próximo «Retomar». El fallback queda
  // para un DTO armado sin el campo.
  const needsReview =
    summary.needsReview !== undefined ? (summary.needsReview?.units ?? 0) : (summary.counts.byStatus?.NEEDS_REVIEW ?? 0);
  const empty = rows.tab === "errors" ? rows.rows.length === 0 : rows.units.length === 0;
  // C-QF-IMP2: el server lo manda solo en DRAFT; se vuelve a mirar el estado por si llega un DTO armado a mano.
  const prev = summary.status === "DRAFT" && summary.prevImported && summary.prevImported.units > 0 ? summary.prevImported : null;

  return (
    <ReviewSaveProvider batchId={batchId} version={summary.version}>
      <section className={styles.review} aria-labelledby="import-review-title">
        <h2 id="import-review-title" className="k-sr-only">
          {IMPORT_COPY.previewTitle}
        </h2>

        <ReviewTabs batchId={batchId} active={tab} counts={summary.tabCounts} undecided={mode === "draft" ? undecided : 0} />

        {prev && (
          <p className={styles.bannerInfo} role="status">
            {IMPORT_PREV_IMPORTED_COPY.banner(prev.units, prev.lastCommittedAtIso)}
          </p>
        )}

        {mode === "review" && needsReview > 0 && (
          <p className={styles.banner} role="status">
            {REVIEW_COPY.needsReviewBanner(needsReview)}
          </p>
        )}

        <div className={styles.tabHead}>
          <p className={styles.hint}>{IMPORT_TAB_HINTS[tab]}</p>
          {tab === "conflicts" && summary.status === "DRAFT" && (
            <div className={styles.tabActions}>
              {undecided > 0 ? (
                <span className={styles.pillWarn}>{IMPORT_CONFLICT_PENDING(undecided)}</span>
              ) : (
                summary.tabCounts.conflicts > 0 && <span className={styles.pillOk}>{REVIEW_COPY.noConflictsLeft}</span>
              )}
              {mode === "draft" && undecided > 0 && <AcceptSuggestionsButton />}
            </div>
          )}
        </div>

        {empty ? (
          <p className={styles.empty}>{IMPORT_COPY.empty}</p>
        ) : rows.tab === "errors" ? (
          <ErrorsTable rows={rows.rows} />
        ) : (
          <UnitsTable units={rows.units} mode={mode} started={summary.status !== "DRAFT"} />
        )}

        <PatientsPagination
          page={rows.page}
          pageCount={rows.pages}
          total={rows.total}
          pageSize={IMPORT_PAGE_SIZE}
          hrefFor={(p) => reviewHref(batchId, tab, p)}
        />
      </section>
    </ReviewSaveProvider>
  );
}

// ── Pestañas ────────────────────────────────────────────────────────────────

/**
 * Navegación por URL (`?tab=`): cada pestaña es un `Link` server-rendered, así «Atrás» del navegador y abrir en otra
 * pestaña funcionan, y el server arma solo la página que se ve. Patrón de `tabs-bar.tsx` del perfil: `<nav>` con
 * `aria-current` en la activa (no `role="tablist"`, que exige flechas y `tabpanel`).
 */
function ReviewTabs({
  batchId,
  active,
  counts,
  undecided,
}: {
  batchId: string;
  active: ImportTabKey;
  counts: Record<ImportTabKey, number>;
  undecided: number;
}) {
  return (
    <nav aria-label={REVIEW_COPY.tabsLabel} className={styles.tabs}>
      {IMPORT_TABS.map((t) => {
        const on = t.key === active;
        const warn = t.key === "conflicts" && undecided > 0;
        return (
          <Link
            key={t.key}
            href={reviewHref(batchId, t.key)}
            aria-current={on ? "page" : undefined}
            className={styles.tab}
            scroll={false}
            prefetch={false}
          >
            {t.label}
            <span className={cn(styles.tabCount, warn && styles.tabCountWarn)}>{counts[t.key] ?? 0}</span>
            {warn && <span className="k-sr-only">{IMPORT_CONFLICT_PENDING(undecided)}</span>}
          </Link>
        );
      })}
    </nav>
  );
}

// ── Celdas comunes ──────────────────────────────────────────────────────────

function PersonCells({ row, data, extra }: { row: number; data: NormalizedRow | null; extra?: ReactNode }) {
  const dob = formatImportDob(data?.dateOfBirth);
  const phones = data?.phones ?? [];
  return (
    <>
      <td className={styles.cRow} data-label={REVIEW_COPY.colRow}>
        <span className="k-mono">{row}</span>
      </td>
      <td className={styles.cName} data-label={REVIEW_COPY.colPatient}>
        <span className={styles.name}>{importRowName(data, row)}</span>
        {extra}
      </td>
      <td className={styles.cDni} data-label={REVIEW_COPY.colDni}>
        {data?.documentId ? (
          <span className="k-mono">{data.documentId}</span>
        ) : (
          // ZB-16: «Falta DNI» con el mismo tono que en la lista de pacientes y la ficha (sky); ámbar queda para lo
          // que hay que decidir («Sin decidir», avisos).
          <span className={styles.pillSky}>{IMPORT_BADGES.missingDni}</span>
        )}
      </td>
      <td className={styles.cDob} data-label={REVIEW_COPY.colDob}>
        {dob ? <span className="k-mono">{dob}</span> : <span className={styles.dash}>—</span>}
      </td>
      <td className={styles.cPhone} data-label={REVIEW_COPY.colPhone}>
        {phones.length > 0 ? (
          <span className={styles.phone}>
            <span className={cn("k-mono", styles.ellipsis)}>{phones[0].value}</span>
            {phones.length > 1 && <span className={styles.more}>{REVIEW_COPY.phonesMore(phones.length - 1)}</span>}
          </span>
        ) : (
          <span className={styles.dash}>—</span>
        )}
      </td>
    </>
  );
}

function ResultPill({ row }: { row: ImportPreviewRow }) {
  const tone = rowResultTone(row);
  const cls =
    tone === "ok" ? styles.pillOk : tone === "warn" ? styles.pillWarn : tone === "pending" ? styles.pillSky : styles.pillMuted;
  return <span className={cls}>{rowResultLabel(row)}</span>;
}

// ── Pestañas de unidades ────────────────────────────────────────────────────

/**
 * `started`: el lote ya no es borrador (se está confirmando, se confirmó o se deshizo). Desde ahí cada fila muestra
 * qué PASÓ con ella (mismo copy que el reporte) en vez de qué se va a hacer.
 */
function UnitsTable({ units, mode, started }: { units: ImportPreviewUnit[]; mode: ReviewMode; started: boolean }) {
  return (
    <div className={styles.tableWrap}>
      <table className={styles.table}>
        <thead>
          <tr>
            <th scope="col">{REVIEW_COPY.colRow}</th>
            <th scope="col">{REVIEW_COPY.colPatient}</th>
            <th scope="col">{REVIEW_COPY.colDni}</th>
            <th scope="col">{REVIEW_COPY.colDob}</th>
            <th scope="col">{REVIEW_COPY.colPhone}</th>
            <th scope="col" className={styles.thDecision}>
              {REVIEW_COPY.colDecision}
            </th>
          </tr>
        </thead>
        {units.map((u) => (
          <UnitBody key={u.unitKey} unit={u} mode={mode} started={started} />
        ))}
      </table>
    </div>
  );
}

/**
 * Una unidad = un `<tbody>`: sus filas del archivo y, si hace falta, una fila de detalle con lo que hay en el
 * consultorio, los campos a completar y la decisión de la unidad. Las decisiones por FILA (conflicto del archivo,
 * «Separar») van en la celda de su fila; las de la UNIDAD, en el detalle (o en la única fila si no hay detalle).
 */
function UnitBody({ unit, mode, started }: { unit: ImportPreviewUnit; mode: ReviewMode; started: boolean }) {
  const controls = unitControls(unit, mode);
  const undecided = isUnitUndecided(unit, mode);
  const current = unitDecision(unit);
  const multi = unit.rows.length > 1;
  const relatedRow = unit.relatedUnitKey ? unitKeyRow(unit.relatedUnitKey) : null;
  const reviewWarnings = [
    ...new Set(unit.rows.flatMap((r) => r.warnings.filter((w) => w.startsWith("NEEDS_REVIEW")))),
  ];
  const showResult = started;
  const hasDetail =
    unit.conflict !== null ||
    unit.match !== null ||
    unit.fill.length > 0 ||
    unit.kind === "SAME" ||
    relatedRow !== null ||
    reviewWarnings.length > 0 ||
    (multi && (unit.kind === "MERGED" || controls.unit.length > 0));
  const unitCtl = <UnitDecision unit={unit} mode={mode} started={started} options={controls.unit} current={current} />;
  // CF6d (C-QF-IMP9): en borrador, el «No importar» de una unidad sin conflicto (su única decisión de unidad) va en la
  // fila líder, a la vista, y no abajo en el detalle. Los conflictos y el modo «para revisar» siguen eligiendo entre
  // varias opciones en el detalle (ahí «No importar» ya es una de las opciones a la vista).
  const discardInRow = mode === "draft" && unit.kind !== "CONFLICT" && controls.unit.length > 0;
  const leadRow = unitLeadRow(unit);
  // El conflicto del archivo se decide fila por fila: su detalle no lleva control de unidad.
  const showUnitCtl =
    !discardInRow &&
    !isFileConflict(unit) &&
    (controls.unit.length > 0 || (!started && (current !== null || unit.kind === "CONFLICT")));
  // C-QF-IMP5 / C-QF-NOTE8: la ficha de la base ya tiene «Nota del consultorio» y alguna fila que la completaría trae
  // nota → el commit deja la de la ficha. Solo el booleano `hasOfficeNote`; el texto de la ficha nunca llega acá.
  // Implica `unit.match` (`rowNoteMatchWarning` lo exige): la unidad ya tiene detalle.
  const noteKept = unit.rows.some((r) => (r.note ?? null) !== null && rowNoteMatchWarning(unit, r));

  return (
    <tbody className={styles.unit} data-undecided={undecided ? "" : undefined} data-kind={unit.kind}>
      {unit.rows.map((r) => {
        const rowOpts = controls.row(r);
        const inLead = discardInRow && r.rowNumber === leadRow;
        const note = r.note ?? null;
        const noteSlot = canNoteRow(unit, r, mode) ? (
          <RowNote
            rowNumber={r.rowNumber}
            note={note}
            matchHasNote={rowNoteMatchWarning(unit, r)}
            discarded={current === "DISCARD" || r.decision === "DISCARD"}
            prevImported={isPrevImportedUnit(unit)}
          />
        ) : note !== null ? (
          <span className={styles.noteCell}>
            <span className={styles.pillSky}>{REVIEW_COPY.hasNote}</span>
          </span>
        ) : null;
        return (
          <tr key={r.rowNumber} className={styles.row} data-row={r.rowNumber}>
            <PersonCells row={r.rowNumber} data={r.data} extra={noteSlot} />
            <td className={styles.cDecision} data-label={REVIEW_COPY.colDecision}>
              {rowOpts.length > 0 ? (
                isFileConflict(unit) ? (
                  <div className={styles.unitChoices}>
                    {r.decision === null && <span className={styles.pillWarn}>{REVIEW_COPY.undecided}</span>}
                    <DecisionChoices
                      label={REVIEW_COPY.decisionFor(r.rowNumber)}
                      options={rowOpts}
                      current={r.decision}
                      suggested={r.suggested}
                      conflict={unit.conflict}
                      rowNumbers={[r.rowNumber]}
                      keyPrefix={`r${r.rowNumber}`}
                    />
                  </div>
                ) : (
                  <div className={styles.unitChoices}>
                    <DecisionToggle
                      decision={rowOpts[0]}
                      active={r.decision === rowOpts[0]}
                      activeLabel={REVIEW_COPY.splitDone}
                      undoLabel={REVIEW_COPY.unsplit}
                      rowNumbers={[r.rowNumber]}
                      keyPrefix={`r${r.rowNumber}`}
                      ariaLabel={REVIEW_COPY.decisionFor(r.rowNumber)}
                    />
                    {inLead && unitCtl}
                  </div>
                )
              ) : showResult ? (
                <ResultPill row={r} />
              ) : isFileConflict(unit) ? (
                <ReadOnlyDecision row={r} unit={unit} />
              ) : inLead ? (
                unitCtl
              ) : !hasDetail ? (
                unitCtl
              ) : (
                multi && r.decision === "SPLIT" && <span className={styles.pillMuted}>{REVIEW_COPY.splitDone}</span>
              )}
            </td>
          </tr>
        );
      })}
      {hasDetail && (
        <tr className={styles.detail}>
          <td colSpan={6}>
            <div className={styles.detailInner}>
              <div className={styles.detailInfo}>
                {unit.conflict && (
                  <p className={styles.conflict}>
                    <strong>{IMPORT_CONFLICT_COPY[unit.conflict].title}.</strong>{" "}
                    <span>{IMPORT_CONFLICT_COPY[unit.conflict].hint}</span>
                  </p>
                )}
                {reviewWarnings.map((w) => (
                  <p key={w} className={styles.reviewNote}>
                    {importWarningLabel(w)}
                  </p>
                ))}
                {unit.kind === "MERGED" && multi && <p className={styles.note}>{REVIEW_COPY.mergedSummary(unit.rows.length)}</p>}
                {unit.match && <MatchLine match={unit.match} />}
                {noteKept && <p className={styles.noteWarn}>{IMPORT_ROW_NOTE_COPY.matchHasNote}</p>}
                {relatedRow !== null && <p className={styles.note}>{REVIEW_COPY.relatedRow(relatedRow)}</p>}
                {unit.kind === "SAME" && <p className={styles.note}>{REVIEW_COPY.sameNoChanges}</p>}
                {unit.fill.length > 0 && <FillList fill={unit.fill} />}
              </div>
              {showUnitCtl && (
                <div className={styles.detailDecision}>{unitCtl}</div>
              )}
            </div>
          </td>
        </tr>
      )}
    </tbody>
  );
}

/** Decisión de la unidad entera: elegir entre opciones (conflictos, revisión) o el interruptor «No importar». */
function UnitDecision({
  unit,
  mode,
  started,
  options,
  current,
}: {
  unit: ImportPreviewUnit;
  mode: ReviewMode;
  started: boolean;
  options: ImportDecision[];
  current: ImportDecision | null;
}) {
  const label = REVIEW_COPY.decisionForUnit(unit.leadRowNumber);
  if (options.length === 0) {
    // Solo lectura de un borrador: qué se va a hacer. Ya empezado, la fila dice qué pasó (ResultPill).
    if (started || isFileConflict(unit)) return null;
    if (current !== null) return <span className={styles.pillMuted}>{decisionLabel(current, unit.conflict)}</span>;
    if (unit.kind === "CONFLICT") return <span className={styles.pillWarn}>{REVIEW_COPY.undecided}</span>;
    return <span className={styles.pillSky}>{REVIEW_COPY.importAsIs}</span>;
  }
  if (mode === "review" || unit.kind === "CONFLICT") {
    const lead = unit.rows.find((r) => r.isLead) ?? unit.rows[0];
    const items = unitDecisionItems(unit, null, mode).map((i) => i.rowNumber);
    return (
      <div className={styles.unitChoices}>
        {mode === "review" ? (
          <span className={styles.pillWarn}>{REVIEW_COPY.needsReviewTitle}</span>
        ) : (
          current === null && <span className={styles.pillWarn}>{REVIEW_COPY.undecided}</span>
        )}
        <DecisionChoices
          label={label}
          options={options}
          current={mode === "review" ? null : current}
          suggested={mode === "review" ? null : (lead?.suggested ?? null)}
          conflict={unit.conflict}
          rowNumbers={items}
          keyPrefix={unit.unitKey}
        />
      </div>
    );
  }
  // Clases sin conflicto: la única decisión de unidad es «No importar» (con «Volver a incluir»; en «Ya importados»,
  // «Completar vacíos»: la unidad llega con DISCARD precargado y la vuelta atrás la deja como FILL/SAME).
  const d = options[0];
  return (
    <DecisionToggle
      decision={d}
      active={current === d}
      activeLabel={REVIEW_COPY.discarded}
      undoLabel={discardUndoLabel(unit)}
      rowNumbers={unitDecisionItems(unit, null, mode).map((i) => i.rowNumber)}
      keyPrefix={unit.unitKey}
      ariaLabel={label}
    />
  );
}

function ReadOnlyDecision({ row, unit }: { row: ImportPreviewRow; unit: ImportPreviewUnit }) {
  if (row.decision) return <span className={styles.pillMuted}>{decisionLabel(row.decision, unit.conflict)}</span>;
  return <span className={styles.pillWarn}>{REVIEW_COPY.undecided}</span>;
}

function MatchLine({ match }: { match: NonNullable<ImportPreviewUnit["match"]> }) {
  const dob = formatImportDob(match.dateOfBirth);
  return (
    <p className={styles.match}>
      <span className={styles.matchLabel}>{match.archived || match.importUndone ? REVIEW_COPY.inArchived : REVIEW_COPY.inClinic}</span>{" "}
      <strong>{`${match.firstName} ${match.lastName}`.trim()}</strong>
      {match.documentId && (
        <>
          {" · "}
          <span>
            {REVIEW_COPY.colDni} <span className="k-mono">{match.documentId}</span>
          </span>
        </>
      )}
      {dob && (
        <>
          {" · "}
          <span className="k-mono">{dob}</span>
        </>
      )}
      {match.importUndone ? (
        <span className={styles.pillMuted}>{IMPORT_BADGES.importUndone}</span>
      ) : (
        match.archived && <span className={styles.pillMuted}>{REVIEW_COPY.archivedTag}</span>
      )}
    </p>
  );
}

/** «Completar vacíos» campo por campo: el dato del consultorio está vacío y se completa con el del archivo. */
function FillList({ fill }: { fill: ImportPreviewUnit["fill"] }) {
  // ZB-23 (c): el «Id del sistema anterior» se completa en casi todas las filas y es ruido técnico para quien revisa.
  const shown = fill.filter((f) => f.field !== "externalId");
  if (shown.length === 0) return null;
  return (
    <div className={styles.fill}>
      <p className={styles.fillTitle}>
        {REVIEW_COPY.fillTitle} <span className={styles.fillHint}>· {IMPORT_FILL_COPY.neverOverwrite}</span>
      </p>
      <dl className={styles.fillList}>
        {shown.map((f) => (
          <div key={f.field} className={styles.fillItem}>
            <dt>{IMPORT_FIELD_LABELS[f.field]}</dt>
            <dd>
              <span className={styles.fillEmpty}>vacío</span>
              <span aria-hidden="true" className={styles.arrow}>
                →
              </span>
              <span className="k-sr-only">se completa con</span>
              <span className={styles.fillValue}>{f.value}</span>
            </dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

// ── «Errores y advertencias» (filas sueltas, sin decisiones) ────────────────

function ErrorsTable({ rows }: { rows: ImportPreviewRow[] }) {
  return (
    <div className={styles.tableWrap}>
      <table className={styles.table}>
        <thead>
          <tr>
            <th scope="col">{REVIEW_COPY.colRow}</th>
            <th scope="col">{REVIEW_COPY.colPatient}</th>
            <th scope="col">{REVIEW_COPY.colDni}</th>
            <th scope="col">{REVIEW_COPY.colDob}</th>
            <th scope="col">{REVIEW_COPY.colPhone}</th>
            <th scope="col" className={styles.thDecision}>
              {REVIEW_COPY.colWarnings}
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.rowNumber} className={styles.row} data-error={r.kind === "ERROR" ? "" : undefined}>
              <PersonCells row={r.rowNumber} data={r.data} />
              <td className={styles.cDecision} data-label={REVIEW_COPY.colWarnings}>
                <div className={styles.warnCell}>
                  <span className={r.kind === "ERROR" ? styles.pillDanger : styles.pillWarn}>
                    {r.kind === "ERROR" ? REVIEW_COPY.willNotImport : REVIEW_COPY.withWarning}
                  </span>
                  <ul className={styles.warnList}>
                    {[...new Set(r.warnings)].map((w) => (
                      <li key={w}>{importWarningLabel(w)}</li>
                    ))}
                  </ul>
                </div>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
