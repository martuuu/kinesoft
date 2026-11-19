/**
 * [GA WEB-1 · Escenas I] Datos de la escena del portal del paciente: el Inicio de un consultorio (`/portal/c/<slug>`,
 * `app/(portal)/portal/c/[slug]/page.tsx`).
 *
 * La historia es la de `turnero.data.ts` (`SCENE_STORY`: la misma Lucía y el mismo turno que reservó en el turnero),
 * sobre el elenco de `lib/demo-data.ts`.
 * Los rótulos salen todos de los módulos puros del portal, los mismos que usa la página real: `HOME_COPY`,
 * `SELF_SERVICE_COPY`, `bookingWhenLabel` y `portalClinicNav`. No hay literales copiados.
 */
import type { TenantModule } from "@/lib/tenant-modules";
import { portalClinicNav } from "@/lib/portal-nav";
import { SELF_SERVICE_COPY } from "@/lib/portal-self-service-copy";
import { HOME_COPY } from "@/components/portal/clinic/clinic-copy";
import { bookingWhenLabel } from "@/components/portal/clinic/clinic-format";
import { SCENE_STORY } from "./turnero.data";

/**
 * Lo que el consultorio de la escena tiene prendido: el turnero público, sin plan de tratamiento ni ejercicios
 * compartidos. Con eso `portalClinicNav` da «Sacar turno» y la tercera entrada como «Documentos», igual que en la app.
 */
const MODULES: ReadonlySet<TenantModule> = new Set<TenantModule>(["turneroPublico"]);

export type PortalSceneView = ReturnType<typeof portalSceneView>;

export function portalSceneView() {
  const c = SCENE_STORY;
  const nav = portalClinicNav(c.clinic.slug, MODULES, { hasPlan: false, hasSharedExercises: false, bookingOpen: true });
  return {
    clinic: { name: c.clinic.name, initials: c.clinic.initials },
    greeting: HOME_COPY.greeting(c.patient.firstName),
    next: {
      label: HOME_COPY.next,
      /** «Jueves 19 de noviembre, 10:30»: el mismo formato del hero de Inicio, con el «ahora» fijo de la historia. */
      when: bookingWhenLabel(c.booking.toISOString(), c.portalNow),
      /** `<servicio> · <profesional>`, como las filas de «Después» del Inicio real. */
      meta: `${c.service.name} · ${c.julia.name}`,
      /** Las dos acciones del hero cuando el server permite cambiar el turno. */
      primary: SELF_SERVICE_COPY.actions.reschedule,
      secondary: HOME_COPY.see,
    },
    /** Accesos del Inicio, en el orden de la página. */
    quick: [...(nav.canBook ? [HOME_COPY.book] : []), HOME_COPY.myBookings, nav.treatmentLabel, HOME_COPY.payments],
  };
}
