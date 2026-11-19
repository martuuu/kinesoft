import Link from "next/link";
import { getSessionDetail } from "@/lib/sessions";
import { listSchedulablePlanSessions } from "@/lib/plans-read";
import { getBookingClinicalNote } from "@/lib/clinical-notes-read";
import { formatDateAR } from "@/lib/format";
import { SessionDetail } from "@/components/seguimiento/session-detail";
import {
  AGENDAR_PARAM,
  sessionCounterLabel,
  type SessionClinicalNote,
} from "@/components/seguimiento/seguimiento-model";
import { moduleWall } from "@/lib/module-wall";
import { clinicalSurfaceAllowed } from "@/lib/clinical-wall";
import { WorkspaceNotFound } from "@/components/layout/workspace-not-found";

export const dynamic = "force-dynamic";

// El guard del módulo `sesiones` vive en `../layout.tsx` (EV0): no se duplica acá.

export async function generateMetadata({ params }: { params: { sessionId: string } }) {
  const s = await getSessionDetail(params.sessionId);
  if (!s) return { title: "Sesión" };
  return {
    // M13: "Sesión n de N" por ordinal; antes salía el `index` crudo.
    title: `${sessionCounterLabel(s.ordinal, s.totalLive)} · ${s.program.patient.firstName} ${s.program.patient.lastName}`,
  };
}

export default async function Page({
  params,
  searchParams,
}: {
  params: { sessionId: string };
  searchParams?: Record<string, string | string[] | undefined>;
}) {
  // VX-Z (B1): el layout y la página se renderizan EN PARALELO; sin el módulo, el layout muestra el muro o redirige,
  // pero la página igual corría sus queries (y `assertModule` tiraba). Mismo veredicto que el layout (actor cacheado).
  if ((await moduleWall("sesiones")) !== "ok") return null;
  // CF (decisión 7 de Martin): sin `clinical.read` el layout redirige; la página corta igual (layout y página corren en paralelo).
  if (!(await clinicalSurfaceAllowed())) return null;
  const session = await getSessionDetail(params.sessionId);
  // [GA LOAD-SKL] El 404 se RENDERIZA (no `notFound()`), como el detalle de la biblioteca (CF6a ZF2, EJP-E2E-H1): con
  // `loading.tsx` la página corre dentro de un Suspense y un `notFound()` en el stream cae en «Algo salió mal» (React #310)
  // en vez de «No encontramos lo que buscás». El status ya era 200 (heredaba el loading de la lista): no se pierde nada.
  if (!session) return <WorkspaceNotFound />;

  // "Agendar" (S20): solo si el server la devuelve como agendable "sin turno"
  // para este actor. `listSchedulablePlanSessions` ya aplica el módulo
  // `planes`, `plans.schedule`, R-LEGACY y plan ACTIVE; acá no se repite
  // ninguna de esas reglas. Un rechazo (`ok:false`) = sin botón.
  // EV2-D19: la evolución de HC del turno activo de la sesión, en paralelo con lo agendable.
  // `getBookingClinicalNote` ya aplica módulo `evoluciones`, `clinical.read` y el acceso al paciente
  // (null = nada que ofrecer).
  const b = session.bookings[0] ?? null;
  const [schedulable, v] = await Promise.all([
    session.completedAt ? null : listSchedulablePlanSessions({ patientId: session.program.patientId }),
    b ? getBookingClinicalNote(b.id) : null,
  ]);
  const canSchedule =
    !!schedulable?.ok && schedulable.data.some((x) => x.sessionId === session.id && x.sinTurno);
  const autoOpenSchedule = canSchedule && searchParams?.[AGENDAR_PARAM] === "1";
  const clinicalNote: SessionClinicalNote | null =
    b && v
      ? {
          patientId: session.program.patientId,
          booking: { id: b.id, scheduledFor: b.scheduledFor.toISOString(), serviceName: b.service?.name ?? null },
          canCreate: v.canCreate,
          hasLiveNote: v.note !== null,
        }
      : null;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12, minWidth: 0 }}>
      <Breadcrumbs
        patientId={session.program.patientId}
        patientName={`${session.program.patient.firstName} ${session.program.patient.lastName}`}
        sessionLabel={sessionCounterLabel(session.ordinal, session.totalLive)}
      />
      {/* Format the date HERE (server) and pass a plain string: doing it in the
          client component made Node's ICU and the browser's disagree on the
          time separator → hydration mismatch. */}
      <SessionDetail
        session={session}
        scheduledLabel={formatDateAR(session.scheduledFor, "longDateTime")}
        canSchedule={canSchedule}
        autoOpenSchedule={autoOpenSchedule}
        clinicalNote={clinicalNote}
      />
    </div>
  );
}

function Breadcrumbs({
  patientId,
  patientName,
  sessionLabel,
}: {
  patientId: string;
  patientName: string;
  sessionLabel: string;
}) {
  return (
    <nav
      aria-label="Ruta"
      style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12, color: "var(--navy-300)", flexWrap: "wrap" }}
    >
      <Link href="/seguimiento" style={{ color: "inherit", textDecoration: "none" }}>
        Seguimiento
      </Link>
      <span aria-hidden="true">›</span>
      <Link
        href={`/pacientes/${patientId}`}
        style={{ color: "var(--navy-700)", textDecoration: "none", fontWeight: 600 }}
      >
        {patientName}
      </Link>
      <span aria-hidden="true">›</span>
      <span style={{ color: "var(--navy-900)", fontWeight: 600 }}>{sessionLabel}</span>
    </nav>
  );
}
