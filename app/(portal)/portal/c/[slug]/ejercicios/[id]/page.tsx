/**
 * [PP-UI-TRT] Detalle de un ejercicio (prototipo `consultorio.html#ejercicio`): la media (video, imagen o YouTube),
 * la indicación (series, repeticiones o tiempo, frecuencia) y «Cómo se hace».
 *
 * La clave de la URL (`treatment-format.ts#parseExerciseKey`): un compartido usa el id de `PatientExerciseShare`; uno
 * del plan, `plan-<index de la sesión>-<posición>` (el DTO del plan no trae ids: allow-list de ES4). Nada de PHI en la
 * URL. La clave NO autoriza: se busca solo dentro de lo que ya devuelven las lecturas del paciente (mismo par
 * `tenantId` + `patientId` de `requirePortalPatient`, mismos gates de módulo); una clave de otro paciente, revocada o
 * inventada da el mismo 404.
 *
 * El «‹ Volver» lo pone el header del layout (`clinicBackTarget`: `ejercicios/<id>` → la pestaña Tratamiento).
 * `force-dynamic`: URLs firmadas de 10 min. Server, +0 kB de cliente.
 */
import { notFound, permanentRedirect, redirect } from "next/navigation";
import { clinicExercise, portalSignIn } from "@/lib/portal-paths";
import { portalSessionOfTotal } from "@/lib/portal-copy";
import { loadTreatmentExercises, resolveTreatmentPatient } from "@/components/portal/treatment/treatment-data";
import { ExerciseMediaView } from "@/components/portal/treatment/treatment-blocks";
import {
  dayMonth,
  exerciseChips,
  instructionSteps,
  parseExerciseKey,
  sessionExerciseRows,
  sharedExerciseRow,
  type TreatmentExerciseRow,
} from "@/components/portal/treatment/treatment-format";
import { TREATMENT_COPY as COPY } from "@/components/portal/treatment/treatment-copy";
import clinic from "@/components/portal/clinic/clinic.module.css";
import s from "@/components/portal/treatment/treatment.module.css";

export const dynamic = "force-dynamic";
// Sin el nombre del ejercicio en la pestaña del navegador: queda en el historial (mismo criterio que los documentos).
export const metadata = { title: "Ejercicio" };

export default async function PortalExercisePage({ params }: { params: { slug: string; id: string } }) {
  const key = parseExerciseKey(params.id);
  const gate = await resolveTreatmentPatient(params.slug);
  if (gate.kind === "signedOut") redirect(portalSignIn({ slug: params.slug }));
  if (gate.kind === "notFound") {
    if (gate.movedSlug && key) permanentRedirect(clinicExercise(gate.movedSlug, params.id));
    notFound();
  }
  if (!key) notFound();

  const now = new Date();
  const { planExercises, shared } = await loadTreatmentExercises(gate.ref, {
    plan: key.kind === "plan",
    shared: key.kind === "shared",
  });

  let row: TreatmentExerciseRow | undefined;
  let foot: string;
  if (key.kind === "plan") {
    const ses = planExercises?.sessions.find((x) => x.index === key.sessionIndex);
    row = ses ? sessionExerciseRows(ses)[key.position] : undefined;
    if (!row || !ses || !planExercises) notFound();
    foot = `${COPY.fromPlanFoot(planExercises.programTitle)} · ${portalSessionOfTotal(
      gate.ref.tenant.vertical,
      ses.ordinal,
      planExercises.totalSessions,
    )}`;
  } else {
    const dto = shared.find((x) => x.id === key.id);
    if (!dto) notFound();
    row = sharedExerciseRow(dto);
    foot = COPY.sharedFoot(dayMonth(dto.sharedAt, now));
  }

  const chips = exerciseChips(row);
  const steps = instructionSteps(row.instructions);

  return (
    <article className={s.detail} data-exercise="">
      {row.media ? <ExerciseMediaView media={row.media} name={row.name} /> : null}
      <h1 className={s.detailTitle}>{row.name}</h1>
      {chips.length > 0 ? (
        <ul className={s.chips} role="list" aria-label="Indicación">
          {chips.map((c) => (
            <li key={c} className={s.chip}>
              {c}
            </li>
          ))}
        </ul>
      ) : null}
      {steps.length > 0 ? (
        <section className={`${clinic.card} ${clinic.cardPad}`} aria-label={COPY.howTo}>
          <h2 className={s.howH}>{COPY.howTo}</h2>
          {steps.length > 1 ? (
            <ol className={s.steps}>
              {steps.map((t, i) => (
                <li key={i}>{t}</li>
              ))}
            </ol>
          ) : (
            <p className={s.para}>{steps[0]}</p>
          )}
        </section>
      ) : null}
      <p className={s.quote}>{COPY.safety}</p>
      <p className={clinic.tiny}>{foot}</p>
    </article>
  );
}
