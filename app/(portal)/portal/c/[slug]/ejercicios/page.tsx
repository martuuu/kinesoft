/**
 * [PP-UI-TRT] «Ejercicios» por sesión (vigente desde ES4 S24e; pertenece a la pestaña Tratamiento). Tratamiento muestra
 * cada ejercicio una vez; acá van todas las sesiones del plan con lo que toca en cada una («Sesión n de N», mismo
 * ordinal por fecha que el resto del portal, M13) y, abajo, los compartidos fuera del plan (D-PP-19).
 *
 * Gate: `getPortalExercisesView` (ES4 + H-XS-1): sin ficha vinculada, staff o sin el módulo → 404 sin distinguir; con
 * `planes` apagado y compartidos vivos → `ok` con `data: null`. Sin sesión, una tarjeta con «Entrar» (las matrices
 * llaman a la page sin el layout; en Next el layout ya redirigió al ingreso). Server, +0 kB de cliente.
 */
import Link from "next/link";
import { notFound, permanentRedirect } from "next/navigation";
import { getPortalExercisesView } from "@/lib/portal-exercises";
import { portalSessionOfTotal } from "@/lib/portal-copy";
import { clinicExercises, portalSignIn } from "@/lib/portal-paths";
import { ExerciseList, TreatmentEmpty } from "@/components/portal/treatment/treatment-blocks";
import { sessionExerciseRows, sharedExerciseRow, dayMonth } from "@/components/portal/treatment/treatment-format";
import { TREATMENT_COPY as COPY } from "@/components/portal/treatment/treatment-copy";
import clinic from "@/components/portal/clinic/clinic.module.css";
import s from "@/components/portal/treatment/treatment.module.css";

export const dynamic = "force-dynamic";
export const metadata = { title: "Ejercicios" };

export default async function PortalExercisesPage({ params }: { params: { slug: string } }) {
  const view = await getPortalExercisesView(params.slug);

  if (view.kind === "signedOut") {
    return (
      <div className={`${clinic.page} ${clinic.narrow}`}>
        <div className={clinic.card}>
          <div className={s.empty}>
            <p>{COPY.signInText}</p>
            <Link href={portalSignIn({ slug: params.slug })} className={clinic.btn} data-variant="primary">
              {COPY.signInCta}
            </Link>
          </div>
        </div>
      </div>
    );
  }
  if (view.kind === "notFound") {
    if (view.movedSlug) permanentRedirect(clinicExercises(view.movedSlug));
    notFound();
  }

  const slug = params.slug;
  const now = new Date();
  const shared = (view.shared ?? []).map(sharedExerciseRow);
  const data = view.data;

  return (
    <div className={`${clinic.page} ${clinic.wide}`} data-exercises="">
      <div>
        <h1 className={clinic.title}>{COPY.exercisesTitle}</h1>
        {data || shared.length > 0 ? (
          <p className={s.muted} style={{ padding: "6px 2px 0" }}>
            {data ? `${COPY.fromPlanFoot(data.programTitle)}. ` : ""}
            {COPY.exercisesLead}
          </p>
        ) : null}
      </div>

      {data
        ? data.sessions.map((ses) => (
            <ExerciseList
              key={ses.index}
              slug={slug}
              rows={sessionExerciseRows(ses)}
              title={`${portalSessionOfTotal(view.vertical, ses.ordinal, data.totalSessions)} · ${dayMonth(ses.date, now)}`}
            />
          ))
        : null}

      <ExerciseList slug={slug} rows={shared} title={COPY.shared} />

      {!data && shared.length === 0 ? (
        <TreatmentEmpty icon="exercise" title={COPY.noExercisesTitle} text={COPY.noExercisesText} />
      ) : null}
    </div>
  );
}
