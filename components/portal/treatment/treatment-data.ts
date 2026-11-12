import "server-only";
/**
 * [PP-UI-TRT] Lecturas de «Tratamiento» del portal (plan §33 §5.1, D-PP-19). Orquesta funciones de server ya
 * existentes; no consulta la base por su cuenta.
 *
 * Por qué las pages no usan `loadPortalClinicShell` para autorizar: las matrices de integración
 * (`portal-authz-matrix`, `portal-exercises`) llaman a las pages SIN el layout. Cada page vuelve a pasar por
 * `requirePortalPatient(slug)` (C-PP1: vínculo por userId, nunca el email; staff/superadmin/deshabilitada → null) y
 * arma `tenantId` + `patientId` desde el ref, nunca desde la URL. Con el layout delante, la identidad ya está en memo
 * (`getVerifiedSessionUser`): la page suma la lectura del tenant y de la ficha (2 sentencias).
 *
 * Qué se lee y con qué gate:
 *   - plan       ⇐ módulo `planes`: `getPortalPlan` (el MISMO plan que el resto del portal, `PORTAL_PROGRAM_WHERE`,
 *                  sesiones vivas con su turno por allow-list: fecha, servicio, nombre PÚBLICO del profesional);
 *   - ejercicios del plan ⇐ `planes` ∧ `ejercicios` (`portalSectionsFor`): `loadPortalExercises`;
 *   - compartidos ⇐ `ejercicios` (D-PP-19, sin pedir `planes`): `loadPortalSharedExercises` (chequea el módulo adentro);
 *   - documentos siempre (C-FC8, CORE): `listPortalDocuments` (solo vivos, título y fechas).
 * El rótulo «Tratamiento»/«Documentos» sale de `portalClinicNav` con las mismas banderas que usa el layout (plan visible
 * y compartidos vivos), así la barra y el título no se contradicen.
 *
 * Nunca evoluciones ni historia clínica: ninguna de estas lecturas las alcanza (guards de HC del portal y
 * `portal-documents-guard`).
 */
import { getPortalUser, requirePortalPatient, type PortalPatientRef } from "@/lib/portal-identity-internal";
import { resolveSlugAlias } from "@/lib/public-booking-internal";
import { getPortalPlan } from "@/lib/portal";
import { loadPortalExercises, loadPortalSharedExercises } from "@/lib/portal-exercises-internal";
import { listPortalDocuments, type PortalDocumentListItem } from "@/lib/portal-documents-internal";
import { portalClinicNav, portalSectionsFor, type PortalClinicNav } from "@/lib/portal-nav";
import type { PortalPlanDTO } from "@/lib/portal-types";
import type { PortalExercisesDTO } from "@/lib/portal-exercises-types";
import type { PortalSharedExerciseDTO } from "@/lib/exercise-share-types";

export type TreatmentGate =
  | { kind: "ok"; ref: PortalPatientRef }
  /** Sin sesión verificada: la page manda al ingreso con `?c=<slug>` (el layout ya lo hace en Next; las matrices no). */
  | { kind: "signedOut" }
  /** Sin ficha vinculada, staff, slug inexistente; `movedSlug` = slug vigente si es un alias viejo y la cuenta tiene ficha allá. */
  | { kind: "notFound"; movedSlug: string | null };

export async function resolveTreatmentPatient(slug: string): Promise<TreatmentGate> {
  const ref = await requirePortalPatient(slug);
  if (ref) return { kind: "ok", ref };
  if (!(await getPortalUser())) return { kind: "signedOut" };
  // BO2-D (BO-D9): slug viejo → al vigente, solo si el paciente está vinculado allá (a cualquier otro, el mismo 404).
  const moved = await resolveSlugAlias(slug);
  const movedRef = moved && moved.slug !== slug ? await requirePortalPatient(moved.slug) : null;
  return { kind: "notFound", movedSlug: movedRef ? movedRef.tenant.slug : null };
}

export type TreatmentView = {
  slug: string;
  tenantName: string;
  vertical: PortalPatientRef["tenant"]["vertical"];
  nav: PortalClinicNav;
  plan: PortalPlanDTO | null;
  planExercises: PortalExercisesDTO;
  shared: PortalSharedExerciseDTO[];
  documents: PortalDocumentListItem[];
};

/** Todo lo de la pestaña en paralelo (cada lectura con su gate de módulo). */
export async function loadTreatment(ref: PortalPatientRef): Promise<TreatmentView> {
  const slug = ref.tenant.slug;
  const sections = portalSectionsFor(ref.modules);
  const scope = { tenantId: ref.tenantId, patientId: ref.patientId };
  const [plan, planExercises, shared, documents] = await Promise.all([
    sections.has("plan") ? getPortalPlan(slug) : Promise.resolve(null),
    sections.has("ejercicios") ? loadPortalExercises(scope) : Promise.resolve(null),
    loadPortalSharedExercises(ref),
    listPortalDocuments(ref),
  ]);
  return {
    slug,
    tenantName: ref.tenant.name,
    vertical: ref.tenant.vertical,
    nav: portalClinicNav(slug, ref.modules, { hasPlan: plan !== null, hasSharedExercises: shared.length > 0 }),
    plan,
    planExercises,
    shared,
    documents,
  };
}

/** Solo lo de «Ejercicios» (lista por sesión y detalle). */
export async function loadTreatmentExercises(
  ref: PortalPatientRef,
  which: { plan: boolean; shared: boolean } = { plan: true, shared: true },
): Promise<{ planExercises: PortalExercisesDTO; shared: PortalSharedExerciseDTO[]; planSection: boolean }> {
  const planSection = portalSectionsFor(ref.modules).has("ejercicios");
  const [planExercises, shared] = await Promise.all([
    which.plan && planSection ? loadPortalExercises({ tenantId: ref.tenantId, patientId: ref.patientId }) : Promise.resolve(null),
    which.shared ? loadPortalSharedExercises(ref) : Promise.resolve([] as PortalSharedExerciseDTO[]),
  ]);
  return { planExercises, shared, planSection };
}
