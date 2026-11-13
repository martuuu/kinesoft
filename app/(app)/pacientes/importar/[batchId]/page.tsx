import Link from "next/link";
import { redirect } from "next/navigation";
import { getActor } from "@/lib/session";
import { memberCapabilitiesForActor } from "@/lib/authz";
import { canImportPatients } from "@/lib/patient-import/access";
import { getOpenPatientImport, getPatientImportBatch, listPatientImportRows } from "@/lib/patient-import";
import { formatDateAR } from "@/lib/format";
import { IMPORT_ASSIGN_COPY, IMPORT_INSURER_COPY } from "@/lib/patient-import/copy";
import { PageHeader } from "@/components/ui/page-header";
import { ButtonLink } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { ImportReview } from "@/components/patients/import/review/import-review";
import { ImportCommitProvider, CommitLock } from "@/components/patients/import/commit/commit-provider";
import { AssignmentStep } from "@/components/patients/import/commit/assignment-step";
import { InsurerStep } from "@/components/patients/import/commit/insurer-step";
import { ConfirmBar } from "@/components/patients/import/commit/confirm-bar";
import { DiscardImportButton } from "@/components/patients/import/commit/discard-button";
import {
  CommittedPanels,
  DiscardedPanel,
  ImportStep,
  UndoingPanel,
  UndonePanel,
} from "@/components/patients/import/commit/batch-panels";
import { COMMIT_COPY, COMMIT_TITLES } from "@/components/patients/import/commit/commit-copy";
import {
  batchHref,
  confirmBlocker,
  defaultPreviewTab,
  parsePreviewParams,
  readySummary,
  showsPreview,
  type ImportSummaryView,
} from "@/components/patients/import/commit/commit-logic";
import s from "@/components/patients/import/commit/commit.module.css";

export const metadata = { title: "Importar pacientes" };
export const dynamic = "force-dynamic";

/**
 * BC1 · IMP-UI2b · `/pacientes/importar/<batchId>`: la vista previa de un lote y todo lo que pasa después (C-IMP2:
 * «Página separada que muestra TODAS las coincidencias y conflictos en tablas ANTES de confirmar»).
 *
 * - Borrador / a mitad: asignación (C-IMP7), obras sociales (§B.4, solo en borrador), la vista previa de IMP-UI2a y la
 *   barra de «Importar» por tramos (C-IMP5).
 * - Confirmada: resumen, reporte, atajos a Pacientes y «Deshacer» (C-IMP6). La vista previa por fila, a pedido
 *   (`?tab=`): sin el parámetro no se lee el staging.
 * - Deshaciendo / deshecha / descartada: su estado.
 *
 * C-IMP2 («en TODA … página»): soporte o sin `tenant.sensitive` → afuera ANTES de leer nada (es PHI de miles de
 * personas en bloque). Las actions que se llaman abajo vuelven a chequear, y además cortan el consultorio en solo
 * lectura (su copy se muestra tal cual).
 *
 * URL: solo el id opaco del lote, la pestaña y la página. Nada del paciente.
 */
export default async function ImportBatchPage({
  params,
  searchParams,
}: {
  params: { batchId: string };
  searchParams: { tab?: string | string[]; page?: string | string[] };
}) {
  const actor = await getActor();
  // IMP-UP-1 (INT-W3): Titular o co-titular (`tenant.sensitive` + `account.export`).
  if (actor.support || !canImportPatients(await memberCapabilitiesForActor(actor))) redirect("/pacientes");

  const res = await getPatientImportBatch(params.batchId);
  if (!res.ok) return <LoadError message={res.error} />;
  // Los campos del ciclo de vida (fechas, totales del deshacer, casos para revisar) llegan opcionales hasta que el
  // integrador los sume al DTO (handoff IMP-UI2b → integrador).
  const summary: ImportSummaryView = res.data;
  const { status } = summary;
  const open = status === "DRAFT" || status === "COMMITTING";

  const requested = parsePreviewParams(searchParams);
  const tab = requested.tab ?? defaultPreviewTab(summary);
  const page = requested.page;
  // Después de confirmar, el detalle por fila es a pedido: sin `?tab=` no se lee el staging.
  const loadPreview = showsPreview(status) && (open || requested.tab !== null);
  const preview = loadPreview ? await listPatientImportRows(summary.id, tab, page) : null;
  // ZA-1b: solo una confirmada puede ofrecer «Deshacer»; si el consultorio tiene OTRO lote abierto el server lo rechaza
  // (índice único del lote abierto), así que se avisa antes. Si la lectura falla, el botón queda y el server decide.
  const openRes = status === "COMMITTED" ? await getOpenPatientImport() : null;
  const otherOpenBatchId = openRes?.ok && openRes.data && openRes.data.batchId !== summary.id ? openRes.data.batchId : null;

  // ZB-20: el link al detalle por fila va adentro del panel de la confirmada / deshecha (sin `?tab=` todavía).
  const detailHref = !open && showsPreview(status) && !preview ? batchHref(summary.id, defaultPreviewTab(summary)) : undefined;

  const uploaded = formatDateAR(summary.createdAtIso, "longDateTime");
  const description = `${COMMIT_COPY.fileMeta(summary.rowCount, summary.fileName)} · ${COMMIT_COPY.uploadedAt(uploaded)}`;

  const review = preview ? (
    preview.ok ? (
      <ImportReview batchId={summary.id} summary={summary} tab={tab} page={page} rows={preview.data} editable={open} />
    ) : (
      <p role="alert" className={s.error}>
        {preview.error || COMMIT_COPY.previewError}
      </p>
    )
  ) : null;

  // Pasos numerados: asignación · obras sociales (solo en borrador y si el archivo trae alguna) · revisión.
  const showInsurers = status === "DRAFT" && summary.coverageGroups.length > 0;
  return (
    <ImportCommitProvider batchId={summary.id} version={summary.version}>
      <div className={open ? `${s.page} ${s.pageWithBar}` : s.page}>
        <PageHeader
          eyebrow={
            <>
              <Link href="/pacientes" className={s.crumb}>
                Pacientes
              </Link>
              {" · Importar"}
            </>
          }
          title={COMMIT_TITLES[status]}
          description={description}
          actions={status === "DRAFT" ? <DiscardImportButton /> : null}
        />

        {open ? (
          <>
            {status === "DRAFT" && summary.needsMapping ? (
              <Card className={s.panel} data-tone="warn">
                <div className={s.panelHead}>
                  <div className={s.panelTitles}>
                    <h2 className={s.panelTitle}>{COMMIT_COPY.needsMappingTitle}</h2>
                    <p className={s.panelMeta}>{confirmBlocker(summary)?.reason}</p>
                  </div>
                  <ButtonLink href="/pacientes/importar" size="sm">
                    {COMMIT_COPY.needsMappingCta}
                  </ButtonLink>
                </div>
              </Card>
            ) : null}

            <div className={s.setup}>
              <ImportStep n={1} title={IMPORT_ASSIGN_COPY.title}>
                <AssignmentStep
                  key={summary.assignPractitionerId ?? "common"}
                  version={summary.version}
                  assignPractitionerId={summary.assignPractitionerId}
                  practitioners={summary.practitioners}
                />
              </ImportStep>
              {showInsurers ? (
                <ImportStep n={2} title={IMPORT_INSURER_COPY.title}>
                  <InsurerStep version={summary.version} groups={summary.coverageGroups} insurers={summary.insurers} />
                </ImportStep>
              ) : null}
            </div>

            <ImportStep n={showInsurers ? 3 : 2} title={COMMIT_COPY.stepReview}>
              <CommitLock className={s.lock}>{review}</CommitLock>
            </ImportStep>

            {status === "DRAFT" ? (
              <p className={s.note}>{COMMIT_COPY.draftPurge(formatDateAR(summary.purgeAfterIso, "longDateTime"))}</p>
            ) : null}

            <ConfirmBar
              status={status}
              blocker={confirmBlocker(summary)}
              totalUnits={summary.counts.units}
              ready={readySummary(summary.counts.byKind)}
              needsReviewUnits={summary.needsReview === undefined ? null : (summary.needsReview?.units ?? 0)}
            />
          </>
        ) : null}

        {status === "COMMITTED" ? (
          <CommittedPanels summary={summary} now={new Date()} detailHref={detailHref} otherOpenBatchId={otherOpenBatchId} />
        ) : null}
        {status === "UNDOING" ? <UndoingPanel /> : null}
        {status === "UNDONE" ? <UndonePanel summary={summary} detailHref={detailHref} /> : null}
        {status === "DISCARDED" ? <DiscardedPanel /> : null}

        {!open && showsPreview(status) && review ? (
          <section className={s.detail} aria-label={COMMIT_COPY.detailTitle}>
            <h2 className={s.detailTitle}>{COMMIT_COPY.detailTitle}</h2>
            {review}
          </section>
        ) : null}
        {/* ZB-20: un estado que muestra detalle pero no tiene panel (UNDOING) sigue con el link suelto. */}
        {status === "UNDOING" && detailHref ? (
          <p className={s.note}>
            <Link href={detailHref} className={s.inlineLink} scroll={false}>
              {COMMIT_COPY.seeDetail}
            </Link>
          </p>
        ) : null}
      </div>
    </ImportCommitProvider>
  );
}

function LoadError({ message }: { message: string }) {
  return (
    <div className={s.page}>
      <PageHeader eyebrow={COMMIT_COPY.eyebrow} title={COMMIT_COPY.loadError} />
      <Card className={s.panel} data-tone="muted">
        <p role="alert" className={s.body}>
          {message}
        </p>
        <div className={s.shortcuts}>
          <ButtonLink href="/pacientes" variant="ghost" size="sm">
            {COMMIT_COPY.backToPatients}
          </ButtonLink>
        </div>
      </Card>
    </div>
  );
}
