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
 * F1 (EJ-UP, C-EJ11): arriba la galería 4:5 completa (`gallery` del DTO: propios de `ExerciseImage`, globales con su
 * media, firmadas a 600 s) y el video como bloque aparte debajo; peso y descanso de los compartidos en los chips. La
 * galería es la única isla de cliente de la página (≤ 2 kB gz, solo CSS para el movimiento: el portal no carga framer)
 * y se importa ACÁ y no en `treatment-blocks.tsx`, para que no entre al bundle de Tratamiento ni de Ejercicios.
 *
 * El «‹ Volver» lo pone el header del layout (`clinicBackTarget`: `ejercicios/<id>` → la pestaña Tratamiento).
 * `force-dynamic`: URLs firmadas de 10 min.
 */
import { notFound, permanentRedirect, redirect } from "next/navigation";
import { clinicExercise, portalSignIn } from "@/lib/portal-paths";
import { portalSessionOfTotal } from "@/lib/portal-copy";
import { loadTreatmentExercises, resolveTreatmentPatient } from "@/components/portal/treatment/treatment-data";
import { ExerciseGallery } from "@/components/exercise-gallery/gallery";
import { ExerciseDetail } from "@/components/portal/treatment/treatment-blocks";
import {
  dayMonth,
  parseExerciseKey,
  sessionExerciseRows,
  sharedExerciseRow,
  type TreatmentExerciseRow,
} from "@/components/portal/treatment/treatment-format";
import { TREATMENT_COPY as COPY } from "@/components/portal/treatment/treatment-copy";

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

  return (
    <ExerciseDetail
      row={row}
      foot={foot}
      gallery={row.gallery.length > 0 ? <ExerciseGallery images={row.gallery} exerciseName={row.name} /> : null}
    />
  );
}
