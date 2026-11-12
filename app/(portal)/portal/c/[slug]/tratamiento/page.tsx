/**
 * [PP-UI-TRT] «Tratamiento» del consultorio (plan §33 §5.1, prototipo `consultorio.html#tratamiento`): el plan (sesiones
 * hechas y por hacer, profesional y próximos turnos del plan), los ejercicios del plan, los compartidos (D-PP-19) y los
 * documentos compartidos. Sin plan ni ejercicios, la pestaña y el título son «Documentos» (`portalClinicNav`).
 *
 * Server, +0 kB de cliente: todo son links. El layout (UI-CLI) ya pinta marca, barra y «‹ Volver»; acá solo el
 * contenido. `force-dynamic`: PHI y URLs firmadas de 10 min (media de ejercicios), nada de cache.
 *
 * Nunca evoluciones ni historia clínica: «Documentos» es SOLO lo que el profesional compartió (C-FC8).
 */
import { notFound, permanentRedirect, redirect } from "next/navigation";
import Link from "next/link";
import { clinicExercises, clinicTreatment, portalSignIn } from "@/lib/portal-paths";
import { portalSessionOfTotal } from "@/lib/portal-copy";
import { loadPortalClinicShell } from "@/lib/portal-clinic-shell-internal";
import { loadTreatment, resolveTreatmentPatient } from "@/components/portal/treatment/treatment-data";
import { DocumentList, ExerciseList, PlanCard, TreatmentEmpty } from "@/components/portal/treatment/treatment-blocks";
import { sharedExerciseRow, uniquePlanExercises } from "@/components/portal/treatment/treatment-format";
import { TREATMENT_COPY as COPY } from "@/components/portal/treatment/treatment-copy";
import clinic from "@/components/portal/clinic/clinic.module.css";
import s from "@/components/portal/treatment/treatment.module.css";

export const dynamic = "force-dynamic";

// Título de la pestaña del navegador = el rótulo de la barra («Tratamiento» o «Documentos»). Sale del shell del layout,
// memoizado por request: 0 sentencias de más. La plantilla del layout agrega «· <Consultorio>».
export async function generateMetadata({ params }: { params: { slug: string } }) {
  const shell = await loadPortalClinicShell(params.slug);
  return { title: shell?.nav.treatmentLabel ?? "Tratamiento" };
}

export default async function ClinicTreatmentPage({ params }: { params: { slug: string } }) {
  const gate = await resolveTreatmentPatient(params.slug);
  if (gate.kind === "signedOut") redirect(portalSignIn({ slug: params.slug }));
  if (gate.kind === "notFound") {
    if (gate.movedSlug) permanentRedirect(clinicTreatment(gate.movedSlug));
    notFound();
  }
  const v = await loadTreatment(gate.ref);
  const now = new Date();
  const { slug, nav } = v;
  const planRows = nav.treatment.exercises ? uniquePlanExercises(v.planExercises, now) : [];
  const sharedRows = nav.treatment.exercises ? v.shared.map(sharedExerciseRow) : [];
  const sessionLabel = (ordinal: number, total: number) => portalSessionOfTotal(v.vertical, ordinal, total);

  // «Documentos»: sin plan ni ejercicios para este paciente (prototipo, variante Belgrano).
  if (nav.treatmentLabel === "Documentos") {
    return (
      <div className={`${clinic.page} ${clinic.narrow}`} data-treatment="documentos">
        <h1 className={clinic.title}>{nav.treatmentLabel}</h1>
        {v.documents.length > 0 ? (
          <DocumentList slug={slug} docs={v.documents} now={now} />
        ) : (
          <TreatmentEmpty title={COPY.noDocsTitle} text={COPY.noDocsText(v.tenantName)} />
        )}
        <p className={clinic.tiny} style={{ padding: "0 6px" }}>
          {COPY.footDocuments}
        </p>
      </div>
    );
  }

  const hasExercises = planRows.length > 0 || sharedRows.length > 0;
  return (
    <div className={clinic.page} data-treatment="tratamiento">
      <h1 className={clinic.title}>{nav.treatmentLabel}</h1>
      <div className={s.grid}>
        <div className={s.col}>
          {nav.treatment.plan && v.plan ? <PlanCard slug={slug} plan={v.plan} now={now} sessionLabel={sessionLabel} /> : null}
          {nav.treatment.exercises ? (
            <section aria-label={COPY.exercisesTitle}>
              <div className={s.secRow}>
                <h2 className={s.secH}>{COPY.exercisesTitle}</h2>
                {planRows.length > 0 ? (
                  <Link href={clinicExercises(slug)} className={s.seeAll}>
                    {COPY.seeAllExercises}
                  </Link>
                ) : null}
              </div>
              {hasExercises ? (
                <>
                  <ExerciseList slug={slug} rows={planRows} title={COPY.fromPlan} />
                  <ExerciseList
                    slug={slug}
                    rows={sharedRows}
                    title={COPY.shared}
                    className={planRows.length > 0 ? s.listGap : undefined}
                  />
                </>
              ) : (
                <TreatmentEmpty icon="exercise" title={COPY.noExercisesTitle} text={COPY.noExercisesText} />
              )}
            </section>
          ) : null}
        </div>
        <div className={s.col}>
          <section aria-label={COPY.documentsTitle}>
            <h2 className={s.secH}>{COPY.documentsTitle}</h2>
            {v.documents.length > 0 ? (
              <DocumentList slug={slug} docs={v.documents} now={now} />
            ) : (
              <p className={clinic.tiny} style={{ padding: "0 6px" }}>
                {COPY.noDocsInline}
              </p>
            )}
          </section>
          <p className={clinic.tiny} style={{ padding: "0 6px" }}>
            {COPY.footTreatment}
          </p>
        </div>
      </div>
    </div>
  );
}
