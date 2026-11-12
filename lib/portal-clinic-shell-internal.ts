import "server-only";
/**
 * [PP-UI-CLI] Lo que el layout del consultorio del portal (`app/(portal)/portal/c/[slug]/layout.tsx`) necesita para pintar
 * la marca, la barra y el cambio de consultorio, en UNA llamada memoizada por request.
 *
 * Por qué un módulo y no queries en el layout:
 *  - El layout, `generateMetadata` (manifest de H-PWA-1), `generateViewport` (`themeColor`) y las pages (Inicio pide el
 *    nombre y si se puede «Sacar turno») leen lo mismo. Con `cache()` de React la identidad y el contexto salen una sola
 *    vez por request (sin él eran 4 × ~8 sentencias por pantalla). Next valida los exports de un layout (solo
 *    `metadata`, `viewport`, `default`…): el loader memoizado no puede vivir en el layout.
 *  - Las banderas de la barra (`hasPlan`, `hasSharedExercises`, `portal-nav`) no tenían lectura propia: `getPortalPlan`
 *    trae el plan entero con sus sesiones y `loadPortalSharedExercises` firma media. Acá son dos `findFirst` con
 *    `select: { id }`, y solo con el módulo prendido.
 *
 * Identidad (C-PP1): SOLO `requirePortalPatient(slug)` (vínculo `Patient.userId`, nunca el email) y, para el cambio de
 * consultorio y D-PP-16, `loadPortalHubContext()` (sin parámetro: el userId sale de la sesión). El `tenantId` sale del
 * ref; nunca de la URL ni del cliente.
 *
 * C-PP6: lo que cruza al cliente (`PortalClinicShell`) es allow-list: el contexto del consultorio (ya sin PHI), el
 * nombre de pila y las iniciales del paciente (su propia pantalla, como «Hola, Ana» de ES4) y, de cada consultorio de
 * la cuenta, marca + la fecha del próximo turno. Ni servicio ni profesional de otros consultorios.
 *
 * Sentencias por carga completa: identidad 3 (`requirePortalPatient`) → en paralelo contexto 2-3, banderas 0-2 y hub 4
 * (su rechazo + fichas + próximos turnos). Una navegación entre pestañas no vuelve a correr el layout (App Router).
 */
import { cache } from "react";
// Superficie del paciente, sin Actor: canal service (BYPASSRLS) con el par (tenantId, patientId) del ref a mano.
import { prismaService as prisma } from "@/lib/db";
import { PORTAL_PROGRAM_WHERE } from "@/lib/plan-predicates";
import {
  loadPortalClinicContext,
  loadPortalHubContext,
  getPortalUser,
  portalInstallTarget,
  requirePortalPatient,
  type PortalClinicContext,
  type PortalInstallTarget,
  type PortalPatientRef,
} from "@/lib/portal-identity-internal";
import { resolveSlugAlias } from "@/lib/public-booking-internal";
import { portalClinicNav, type PortalClinicNav } from "@/lib/portal-nav";
import type { AppPalette } from "@/lib/brand-palettes";

/** Un consultorio de la cuenta para la hoja «Tus consultorios» (PP0-b). */
export type PortalClinicSwitchItem = {
  slug: string;
  name: string;
  palette: AppPalette;
  logoUrl: string | null;
  /** ISO del próximo turno (PENDING/CONFIRMED) o null. Solo la fecha: nada del servicio ni del profesional. */
  nextBookingIso: string | null;
};

export type PortalClinicShell = {
  /** Cuenta de la sesión (solo server: la incorporación del layout la mira; no se manda al cliente). */
  userId: string;
  ctx: PortalClinicContext;
  nav: PortalClinicNav;
  patient: { firstName: string; initials: string };
  /** Todos los consultorios VINCULADOS de la cuenta (incluido este), en el orden del hub. */
  clinics: PortalClinicSwitchItem[];
  /** D-PP-16: con 1 consultorio se instala el del consultorio; con 2 o más, el hub. */
  install: PortalInstallTarget;
};

export type PortalClinicShellResult =
  | { kind: "ok"; shell: PortalClinicShell }
  /** Sin sesión o con el email sin confirmar: al ingreso con `?c=<slug>`. */
  | { kind: "signed-out" }
  /** Staff, superadmin o deshabilitada (C-PP1): el hub muestra «Esta cuenta no puede usar el portal» (H-ID-4). */
  | { kind: "denied" }
  /** BO2-D (BO-D9): el consultorio cambió de slug y la cuenta tiene ficha en el vigente. */
  | { kind: "moved"; slug: string }
  /** Slug inexistente o sin ficha vinculada en ese consultorio: el mismo 404 (no se revela si el consultorio existe). */
  | { kind: "not-found" };

// `cache` solo existe en el build react-server de Next; en el runner de unit (react 18 pelado) no está. Mismo shim que
// `lib/session-user.ts`.
const memo: <T extends (...a: never[]) => unknown>(fn: T) => T =
  typeof cache === "function" ? (cache as never) : (fn) => fn;

function initialsOf(first: string, last: string): string {
  const a = first.trim().charAt(0);
  const b = last.trim().charAt(0);
  return `${a}${b}`.toLocaleUpperCase("es-AR") || "·";
}

/**
 * `hasPlan` / `hasSharedExercises` de `portalClinicNav`. Mismo «plan visible» que «Tu plan» y Ejercicios
 * (`PORTAL_PROGRAM_WHERE`: ACTIVE, vivo y vinculado) y mismo «compartido vivo» que `loadPortalSharedExercises` (sin
 * revocar, ejercicio sin archivar y de tipo EXERCISE). Sin el módulo ni se pregunta.
 */
async function navFlags(ref: PortalPatientRef, modules: ReadonlySet<string>): Promise<{ hasPlan: boolean; hasSharedExercises: boolean }> {
  const own = { tenantId: ref.tenantId, patientId: ref.patientId };
  const [plan, share] = await Promise.all([
    modules.has("planes")
      ? prisma.treatmentProgram.findFirst({ where: { AND: [own, PORTAL_PROGRAM_WHERE] }, select: { id: true } })
      : Promise.resolve(null),
    modules.has("ejercicios")
      ? prisma.patientExerciseShare.findFirst({
          where: { ...own, revokedAt: null, exercise: { archivedAt: null, kind: "EXERCISE" } },
          select: { id: true },
        })
      : Promise.resolve(null),
  ]);
  return { hasPlan: plan != null, hasSharedExercises: share != null };
}

async function resolve(slug: string): Promise<PortalClinicShellResult> {
  const ref = await requirePortalPatient(slug);
  if (!ref) {
    // Solo en el camino que falla se mira por qué (0 sentencias de más en el normal).
    const me = await getPortalUser();
    if (!me) return { kind: "signed-out" };
    if (me.denied) return { kind: "denied" };
    // Slug viejo: 308 al vigente SOLO si la cuenta tiene ficha ahí (a cualquier otra, el mismo 404 de siempre).
    const moved = await resolveSlugAlias(slug);
    if (moved && (await requirePortalPatient(moved.slug))) return { kind: "moved", slug: moved.slug };
    return { kind: "not-found" };
  }
  // `ref.modules` = los mismos módulos que `ctx.modules` (ambos de `modulesFor` sobre la fila del tenant): las banderas
  // no esperan al contexto.
  const [ctx, hub, flags] = await Promise.all([
    loadPortalClinicContext(ref.tenantId),
    loadPortalHubContext(),
    navFlags(ref, ref.modules),
  ]);
  if (!ctx) return { kind: "not-found" };
  const clinics: PortalClinicSwitchItem[] =
    hub.status === "ok"
      ? hub.clinics.map((c) => ({
          slug: c.slug,
          name: c.name,
          palette: c.palette,
          logoUrl: c.logoUrl,
          nextBookingIso: c.nextBooking?.scheduledForIso ?? null,
        }))
      : [];
  // El consultorio actual siempre está (el hub lo trae: misma ficha vinculada); por si la lectura del hub falló a medias.
  if (!clinics.some((c) => c.slug === ctx.slug)) {
    clinics.unshift({ slug: ctx.slug, name: ctx.name, palette: ctx.palette, logoUrl: ctx.logoUrl, nextBookingIso: null });
  }
  return {
    kind: "ok",
    shell: {
      userId: ref.userId,
      ctx,
      nav: portalClinicNav(ctx.slug, new Set(ctx.modules), { ...flags, bookingOpen: ctx.bookingOpen }),
      patient: { firstName: ref.patient.firstName.trim(), initials: initialsOf(ref.patient.firstName, ref.patient.lastName) },
      clinics,
      install: hub.status === "ok" ? hub.install : portalInstallTarget(clinics.map((c) => c.slug)),
    },
  };
}

/** Memoizada por request (layout + metadata + viewport + page comparten la misma lectura). */
export const resolvePortalClinicShell: (slug: string) => Promise<PortalClinicShellResult> = memo(resolve);

/** Para las pages: el shell o null (el layout ya redirigió o dio 404 en cualquier otro caso). */
export async function loadPortalClinicShell(slug: string): Promise<PortalClinicShell | null> {
  const r = await resolvePortalClinicShell(slug);
  return r.kind === "ok" ? r.shell : null;
}
