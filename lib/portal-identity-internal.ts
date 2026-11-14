import "server-only";
/**
 * Identidad del portal del paciente (ES4 S24a, brief §3.1). ÚNICA puerta de autorización del portal.
 *
 * Por qué existe: hasta ES4 el portal autorizaba por coincidencia de email entre consultorios (`getPortalAuth` y
 * `authedPatientByTenant` de `lib/portal.ts`). Una ficha con el email de la cuenta pero SIN vincular ya mostraba plan,
 * turnos y check-in: bastaba con que el consultorio cargara un email (con un typo, o el de un familiar) para que otra
 * cuenta verificada viera PHI ajena (AUDIT `portal-auth-por-email-no-userid`). Ahora autoriza el vínculo
 * `Patient.userId` por (tenantId, userId), que solo se escribe con las reglas de `lib/portal-link-internal.ts`
 * (exactamente una ficha libre, o invitación con token) y CAS.
 *
 * Reglas:
 *   - nunca mira el email para autorizar (guard `tests/unit/portal-identity-guard.test.ts`);
 *   - `findFirst`/`findMany` por `{ tenantId, userId }` o `{ userId }`, nunca `findUnique` por userId: el único es
 *     por consultorio (`Patient_tenantId_userId_key`), la misma cuenta tiene una ficha en cada consultorio;
 *   - staff ≠ paciente (AUDIT §5.22): con Membership en cualquier consultorio, el portal no la trata como paciente;
 *   - ES4-D4: una ficha archivada no ve el portal de ese consultorio;
 *   - canal `prismaService` (sin Actor ni GUC): por eso cada query lleva `userId` y `tenantId` explícitos, y los
 *     callers (S24, S24p, S24d, S24e) acotan todo lo que lean por el par `patientId` + `tenantId` del ref.
 *
 * El alias de slug viejo se resuelve en la página (`resolveSlugAlias`), no acá.
 *
 * PP-ID (PP-W2, plan §33 §5.2 C-PP1): además del staff, el portal rechaza al superadmin de Plataforma y a la cuenta
 * deshabilitada por Plataforma (`UserProfile.disabledAt`). Antes solo se miraba la Membership: un superadmin con una ficha
 * vinculada (se atiende en un consultorio cliente) veía el portal con su sesión de Plataforma, y una cuenta que
 * Plataforma deshabilitó seguía viendo turnos y documentos hasta que vencía su sesión. Y suma los dos DTOs de marca y
 * reglas que leen W3/W4: `loadPortalClinicContext` (un consultorio) y `loadPortalHubContext` (todos los de la cuenta).
 */
import { Prisma, type SaasPlan, type TenantVertical } from "@prisma/client";
import { modulesFor, parseModuleOverrides, type TenantModule } from "@/lib/tenant-modules";
import { TENANT_ACCESS_SELECT, type TenantAccessInput } from "@/lib/tenant-access";
// Superficie del paciente, sin Actor: canal service (BYPASSRLS). Ver lib/db.ts#prismaService.
import { prismaService as prisma } from "@/lib/db";
import { getVerifiedSessionUser } from "@/lib/session-user";
import { isPublicTurneroOpen, publicSurfacesOpenFor } from "@/lib/public-booking-internal";
import { mpConnectMode } from "@/lib/env";
import { DEFAULT_PALETTE, isAppPalette, type AppPalette } from "@/lib/brand-palettes";
import { siteLogoUrl } from "@/lib/clinic-site-logic";
import { RESERVED_SLUGS } from "@/lib/onboarding-logic";
import { asPlanPaymentMode, type PlanPaymentMode } from "@/lib/plan-payment-logic";
import { PORTAL_WINDOW_MAX_MINUTES } from "@/lib/portal-self-service-logic";
import type { ClinicContactAccess } from "@/lib/portal-self-service-types";
import { clinicManifest, clinicPwaScope, hubManifest, hubPwaScope } from "@/lib/portal-paths";
import { notLapsedPublicHoldSql } from "@/lib/booking-visibility";
import { publicPractitionerName } from "@/lib/display-name";

/**
 * Por qué una cuenta con sesión verificada NO puede actuar como paciente (C-PP1). Orden de precedencia (el motivo más
 * fuerte primero): `disabled` (Plataforma la deshabilitó: ni el staff ni el portal) > `platform-admin` (superadmin: su
 * sesión abre Plataforma; abrir el portal con ella mezclaría las dos superficies) > `staff` (Membership en cualquier
 * consultorio, AUDIT §5.22: staff ≠ paciente).
 */
export type PortalDenyReason = "disabled" | "platform-admin" | "staff";

export type PortalUser = {
  id: string;
  email: string;
  fullName: string | null;
  /**
   * Nombre histórico (ES4): `true` = esta cuenta NO actúa como paciente (= `denied !== null`). PP-ID lo extendió al
   * superadmin y a la deshabilitada A PROPÓSITO en vez de sumar otra bandera: los ~10 consumidores ya cortan con
   * `me.isStaff` (vincular, buscar fichas, perfil, ejercicios…) y así el rechazo nuevo les llega sin tocar ninguno.
   * Para el copy, el motivo está en `denied`.
   */
  isStaff: boolean;
  denied: PortalDenyReason | null;
};

/**
 * C-PP1 · el rechazo de la cuenta, en UNA sentencia (presupuesto ES4-S26s: `requirePortalPatient` ≤ 3). Sin fila de
 * `UserProfile` (primer ingreso: la crea el callback) no es nada de lo tres → null. La Membership cuenta aunque esté
 * suspendida (la persona sigue siendo del equipo; el criterio de S24a no cambia). Exportada para quien tenga que
 * re-chequear C-PP1 con un userId recién verificado fuera de una sesión de Next (OTP después del verify, hallazgo 51).
 */
export async function portalAccountDenial(userId: string): Promise<PortalDenyReason | null> {
  if (!userId) return "disabled"; // fail-closed: sin id no hay a quién autorizar
  const rows = await prisma.$queryRaw<Array<{ disabled: boolean; platformAdmin: boolean; staff: boolean }>>`
    SELECT
      COALESCE((SELECT u."disabledAt" IS NOT NULL FROM "UserProfile" u WHERE u."id" = ${userId}), false) AS "disabled",
      COALESCE((SELECT u."isPlatformAdmin" FROM "UserProfile" u WHERE u."id" = ${userId}), false) AS "platformAdmin",
      EXISTS (SELECT 1 FROM "Membership" m WHERE m."userId" = ${userId}) AS "staff"`;
  const r = rows[0];
  if (!r) return "disabled";
  if (r.disabled) return "disabled";
  if (r.platformAdmin) return "platform-admin";
  if (r.staff) return "staff";
  return null;
}

/**
 * null = sin sesión o email sin confirmar. Mismo criterio que el `verifiedUser()` que vivía en lib/portal.ts: el
 * portal NUNCA actúa sobre un email sin verificar (toma de cuenta por alta con el email de otro). El magic link del
 * portal llega por `/auth/confirm` → `verifyOtp`, que confirma el email al canjearse (IAM-3c).
 *
 * Una cuenta rechazada (C-PP1) NO devuelve null: devuelve el usuario con `denied` (y `isStaff: true`). Si fuera null,
 * las páginas la mandarían a «Ingresá» estando logueada, y el ingreso no le emite código (C-PP1): un loop sin salida.
 * Con el motivo, W4 muestra «Esta cuenta no puede usar el portal» y el botón de salir.
 */
export async function getPortalUser(): Promise<PortalUser | null> {
  // `getVerifiedSessionUser` (IAM-3a): un round-trip a GoTrue por request (memo), trae `email_confirmed_at` (el JWT
  // no) y nunca tira.
  const user = await getVerifiedSessionUser();
  if (!user?.email) return null;
  if (!user.emailConfirmedAt) return null;
  const denied = await portalAccountDenial(user.id);
  return { id: user.id, email: user.email.toLowerCase(), fullName: user.fullName, isStaff: denied !== null, denied };
}

export type PortalPatientRef = {
  userId: string;
  tenantId: string;
  patientId: string;
  tenant: { id: string; slug: string; name: string; vertical: TenantVertical; publicEmail: string | null };
  modules: ReadonlySet<TenantModule>; // modulesFor(entitlements de la fila del tenant)
  surfacesOpen: boolean; // publicSurfacesOpenFor(tenant): escrituras sin Actor («Mis datos»; el check-in se borró en CF)
  patient: { firstName: string; lastName: string; assignedPractitionerId: string | null };
};

const TENANT_SELECT = {
  id: true,
  slug: true,
  name: true,
  vertical: true,
  publicEmail: true,
  // ES4 P4.Z (perf S26s #2): los entitlements van en la MISMA lectura del tenant. Antes `toRef` llamaba a
  // `getTenantModulesById`, que releía la fila: `requirePortalPatient` costaba 4 sentencias y la home 1 más por ficha.
  saasPlan: true,
  publicBookingEnabled: true,
  // T3b-1k2 (M12): overrides de Plataforma, en la misma lectura (0 sentencias nuevas).
  moduleGrants: true,
  moduleRevokes: true,
  // TenantAccessInput (BO2-D): lo que necesita `publicSurfacesOpenFor`.
  status: true,
  subscriptionStatus: true,
  trialEndsAt: true,
  subscriptionStatusChangedAt: true,
} as const;

const PATIENT_SELECT = {
  id: true,
  tenantId: true,
  userId: true,
  firstName: true,
  lastName: true,
  assignedPractitionerId: true,
} as const;

type TenantRow = TenantAccessInput & {
  id: string;
  slug: string;
  name: string;
  vertical: TenantVertical;
  saasPlan: SaasPlan;
  publicBookingEnabled: boolean;
  moduleGrants: string[];
  moduleRevokes: string[];
  publicEmail: string | null;
};

function toRef(
  userId: string,
  tenant: TenantRow,
  patient: { id: string; firstName: string; lastName: string; assignedPractitionerId: string | null }
): PortalPatientRef {
  return {
    userId,
    tenantId: tenant.id,
    patientId: patient.id,
    // Allowlist explícita: los campos de acceso (status/suscripción) se usan acá y no viajan en el ref.
    tenant: {
      id: tenant.id,
      slug: tenant.slug,
      name: tenant.name,
      vertical: tenant.vertical,
      publicEmail: tenant.publicEmail,
    },
    // Mismo cálculo que `getTenantModulesById` (lib/tenant-entitlements-internal.ts), sin releer la fila.
    modules: modulesFor({
      vertical: tenant.vertical,
      plan: tenant.saasPlan,
      publicBookingEnabled: tenant.publicBookingEnabled,
      ...parseModuleOverrides(tenant),
    }),
    surfacesOpen: publicSurfacesOpenFor(tenant),
    patient: {
      firstName: patient.firstName,
      lastName: patient.lastName,
      assignedPractitionerId: patient.assignedPractitionerId,
    },
  };
}

/**
 * Resuelve por (tenantId, userId): `prisma.patient.findFirst({ where: { tenantId, userId, archivedAt: null } })`
 * (ES4-D4). null si: sin usuario verificado, cuenta rechazada (staff §5.22, superadmin o deshabilitada: C-PP1), slug
 * inexistente o sin ficha VINCULADA.
 * Nunca mira el email. S24, S24p, S24d y S24e la usan; nadie más autoriza en el portal.
 */
export async function requirePortalPatient(slug: string): Promise<PortalPatientRef | null> {
  const me = await getPortalUser();
  // C-PP1: staff, superadmin o deshabilitada → ningún consultorio, aunque haya una ficha vinculada a la cuenta.
  if (!me || me.denied !== null) return null;
  const tenant = await prisma.tenant.findUnique({ where: { slug }, select: TENANT_SELECT });
  if (!tenant) return null;
  const patient = await prisma.patient.findFirst({
    where: { tenantId: tenant.id, userId: me.id, archivedAt: null },
    select: PATIENT_SELECT,
  });
  // Defensa en profundidad sobre el canal BYPASSRLS: la fila tiene que ser de ESTE consultorio y de ESTA cuenta.
  if (!patient || patient.tenantId !== tenant.id || patient.userId !== me.id) return null;
  return toRef(me.id, tenant, patient);
}

/**
 * Fichas vinculadas a la cuenta, en todos los consultorios: `findMany({ where: { userId } })`. Nunca findUnique.
 * No mira el rechazo de la cuenta: lo decide el caller con `getPortalUser()` (`isStaff`/`denied`; getPortalAuth devuelve
 * «sin fichas» para staff). Para el hub, `loadPortalHubContext()` ya lo hace.
 * Orden estable (alta de la ficha, id) para que la lista del portal no salte entre renders.
 */
export async function listPortalPatients(userId: string): Promise<PortalPatientRef[]> {
  if (!userId) return [];
  const rows = await prisma.patient.findMany({
    where: { userId, archivedAt: null },
    select: { ...PATIENT_SELECT, tenant: { select: TENANT_SELECT } },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  });
  return rows.filter((r) => r.userId === userId).map((r) => toRef(userId, r.tenant, r));
}

// ── Contexto del consultorio (PP-ID, para W3 y W4) ───────────────────────────────────────────────────────────────

/**
 * Los únicos módulos que el portal necesita saber (allow-list): `portalClinicNav`/`portalSectionsFor` solo miran estos
 * tres. El resto de la configuración comercial del consultorio (plan SaaS, módulos clínicos, overrides de Plataforma)
 * no viaja al navegador del paciente.
 */
export const PORTAL_CONTEXT_MODULES = ["planes", "ejercicios", "turneroPublico"] as const satisfies readonly TenantModule[];
export type PortalContextModule = (typeof PORTAL_CONTEXT_MODULES)[number];

/**
 * ¿El consultorio cobra seña online? Desde BC3 (C-AUS1, decisión 33) la seña es del profesional y hereda en bloque del
 * consultorio (`effectiveBookingPolicy`): «hay cobro» = algún modo EFECTIVO ≠ OFF (`anyDepositCharges`). El valor es el
 * modo del consultorio si alguno cobra con él; si el consultorio está en OFF y algún profesional cobra con el suyo, el
 * más fuerte de esos (REQUIRED > OPTIONAL); si nadie cobra, OFF. Los consumidores solo preguntan `!== "OFF"`.
 */
export type PortalPolicyMode = "OFF" | "OPTIONAL" | "REQUIRED";

/**
 * Marca y reglas de UN consultorio para el portal (contexto `/portal/c/<slug>`), la gestión del invitado y los mails
 * (C-PP6: allow-list, sin PHI; nada del paciente: es igual para todos los pacientes del consultorio). Serializable tal
 * cual (cruza a componentes de cliente): fechas no hay, módulos como arreglo.
 */
export type PortalClinicContext = {
  slug: string;
  name: string;
  /** Copy por vertical (CF-FORM: «Diagnóstico» / «Motivo de consulta»). */
  vertical: TenantVertical;
  /** `Tenant.palette` validada (`data-palette` del shell); un valor desconocido → la de siempre. */
  palette: AppPalette;
  /** D-PP-15: `/<slug>/logo?v=<ms>` solo de un consultorio ACTIVO con logo; si no, null (iniciales). */
  logoUrl: string | null;
  /** E4: WhatsApp y teléfono públicos del consultorio (los cargó para mostrar). La UI arma `wa.me` / `tel:`. */
  contact: ClinicContactAccess;
  /** Plazos de autogestión en minutos (R10: NULL = apagado). Fuera del CHECK de M27 → null (fail-closed). */
  windows: { cancelMinMinutes: number | null; rescheduleMinMinutes: number | null };
  /** G2: hora AR del aviso del mismo día (6..11) o null = apagado. */
  dayReminderHour: number | null;
  payments: {
    policyMode: PortalPolicyMode;
    /** Modo del consultorio (M28). El de un plan puntual lo resuelve `effectivePlanPaymentMode` con el del plan. */
    planPaymentMode: PlanPaymentMode;
    /** `MP_CONNECT_MODE` prendido Y al menos una cuenta de Mercado Pago ACTIVE en el consultorio. */
    mpConnected: boolean;
  };
  /** Subconjunto de `PORTAL_CONTEXT_MODULES` prendido; para `portalClinicNav`: `new Set(ctx.modules)`. */
  modules: PortalContextModule[];
  /** Turnero abierto (switch + consultorio no suspendido ni de baja): `bookingOpen` de `portalClinicNav`. */
  bookingOpen: boolean;
  /** Superficies sin Actor abiertas (BO2-D): con false el portal es solo lectura (sin pagar, cancelar ni reprogramar). */
  surfacesOpen: boolean;
};

/** Allow-list del DTO, con las claves anidadas (la usa el test del barrido `[PP-ID11]`). */
export const PORTAL_CLINIC_CONTEXT_KEYS = [
  "slug",
  "name",
  "vertical",
  "palette",
  "logoUrl",
  "contact",
  "contact.whatsapp",
  "contact.phone",
  "windows",
  "windows.cancelMinMinutes",
  "windows.rescheduleMinMinutes",
  "dayReminderHour",
  "payments",
  "payments.policyMode",
  "payments.planPaymentMode",
  "payments.mpConnected",
  "modules",
  "bookingOpen",
  "surfacesOpen",
] as const;

/** Lo que la marca y los flags necesitan del Tenant (clave del logo incluida: se usa acá y NO viaja). */
const BRAND_TENANT_SELECT = {
  id: true,
  slug: true,
  name: true,
  vertical: true,
  palette: true,
  logoStorageKey: true,
  logoUpdatedAt: true,
  saasPlan: true,
  publicBookingEnabled: true,
  moduleGrants: true,
  moduleRevokes: true,
  ...TENANT_ACCESS_SELECT,
} satisfies Prisma.TenantSelect;

const CONTEXT_TENANT_SELECT = {
  ...BRAND_TENANT_SELECT,
  phone: true,
  whatsapp: true,
  portalCancelMinMinutes: true,
  portalRescheduleMinMinutes: true,
  patientDayReminderHour: true,
} satisfies Prisma.TenantSelect;

type BrandTenantRow = Prisma.TenantGetPayload<{ select: typeof BRAND_TENANT_SELECT }>;

/** Plazo de M27 (0..20160, NULL = apagado). Fuera de rango → apagado: mismo criterio que `validWindow` de K-SELF. */
export function normalizePortalWindow(minutes: number | null | undefined): number | null {
  return typeof minutes === "number" && Number.isInteger(minutes) && minutes >= 0 && minutes <= PORTAL_WINDOW_MAX_MINUTES
    ? minutes
    : null;
}

/** Hora del aviso del mismo día (CHECK de M27: 6..11). Fuera de rango → apagado. */
export function normalizeDayReminderHour(hour: number | null | undefined): number | null {
  return typeof hour === "number" && Number.isInteger(hour) && hour >= 6 && hour <= 11 ? hour : null;
}

function asPolicyMode(v: unknown): PortalPolicyMode {
  return v === "OPTIONAL" || v === "REQUIRED" ? v : "OFF";
}

/**
 * D-PP-15 (enmienda ADR-038): el logo es público para todo consultorio ACTIVO (superficies sin Actor abiertas: ni
 * suspendido ni de baja, con el modo efectivo de BO2-D), aunque no haya publicado su sede ni abierto el turnero: el
 * portal y los mails del paciente pintan la marca del consultorio. Suspendido o de baja → null (el logo no queda
 * colgado, mismo criterio que la ruta). Slug reservado → null (la ruta tampoco lo sirve).
 * La ruta `/<slug>/logo` (UI-TRN-BR, W3) tiene que servirlo con ESTA misma regla (handoff H-ID-1).
 */
export function portalClinicLogoUrl(t: Pick<BrandTenantRow, "slug" | "logoStorageKey" | "logoUpdatedAt"> & TenantAccessInput, now: Date = new Date()): string | null {
  if (RESERVED_SLUGS.has(t.slug)) return null;
  if (!publicSurfacesOpenFor(t, now)) return null;
  return siteLogoUrl(t.slug, t.logoStorageKey, t.logoUpdatedAt);
}

function brandOf(t: BrandTenantRow, now: Date) {
  const modules = modulesFor({
    vertical: t.vertical,
    plan: t.saasPlan,
    publicBookingEnabled: t.publicBookingEnabled,
    ...parseModuleOverrides(t),
  });
  const bookingOpen = isPublicTurneroOpen(t, now);
  return {
    palette: isAppPalette(t.palette) ? t.palette : DEFAULT_PALETTE,
    logoUrl: portalClinicLogoUrl(t, now),
    modules: PORTAL_CONTEXT_MODULES.filter((m) => modules.has(m)),
    bookingOpen,
    canBook: modules.has("turneroPublico") && bookingOpen,
    surfacesOpen: publicSurfacesOpenFor(t, now),
  };
}

/**
 * Marca y reglas de un consultorio (ver `PortalClinicContext`). null = no existe. Canal service: lo llaman superficies
 * SIN Actor (portal después de `requirePortalPatient`, gestión del invitado con su cookie, mails y push); el `tenantId`
 * sale SIEMPRE del ref o de la cookie firmada, nunca de la entrada del cliente. No autoriza nada: no hay PHI que
 * proteger y es igual para todos los pacientes del consultorio.
 *
 * Hasta 3 sentencias en paralelo (tenant, política y, con Mercado Pago prendido, una cuenta ACTIVE); con
 * `MP_CONNECT_MODE` apagado no se busca la cuenta. `windows` son los plazos DEL CONSULTORIO (la nota general de la home);
 * el detalle de cada turno usa los del profesional (`lib/portal-bookings-internal.ts`, C-AUS1).
 */
export async function loadPortalClinicContext(tenantId: string): Promise<PortalClinicContext | null> {
  if (!tenantId) return null;
  const mpOn = mpConnectMode() !== "off";
  const [t, policy, account] = await Promise.all([
    prisma.tenant.findUnique({ where: { id: tenantId }, select: CONTEXT_TENANT_SELECT }),
    loadPortalPaymentMode(tenantId),
    mpOn
      ? prisma.mpAccount.findFirst({ where: { tenantId, status: "ACTIVE" }, select: { id: true } })
      : Promise.resolve(null),
  ]);
  if (!t) return null;
  const brand = brandOf(t, new Date());
  return {
    slug: t.slug,
    name: t.name,
    vertical: t.vertical,
    palette: brand.palette,
    logoUrl: brand.logoUrl,
    contact: { whatsapp: t.whatsapp?.trim() || null, phone: t.phone?.trim() || null },
    windows: {
      cancelMinMinutes: normalizePortalWindow(t.portalCancelMinMinutes),
      rescheduleMinMinutes: normalizePortalWindow(t.portalRescheduleMinMinutes),
    },
    dayReminderHour: normalizeDayReminderHour(t.patientDayReminderHour),
    payments: {
      policyMode: policy.mode,
      planPaymentMode: asPlanPaymentMode(policy.planPaymentMode) ?? "PER_BOOKING",
      mpConnected: mpOn && !!account,
    },
    modules: brand.modules,
    bookingOpen: brand.bookingOpen,
    surfacesOpen: brand.surfacesOpen,
  };
}

/**
 * BC3 C-AUS1 · «¿hay cobro online?» del consultorio con la seña por profesional, en UNA sentencia (reemplaza a la lectura
 * de `BookingPaymentPolicy`: +0 para `[PP-ID16]`). Misma herencia que `effectiveBookingPolicy` (la seña del profesional EN
 * BLOQUE si `PractitionerBookingPolicy.depositMode` no es NULL; si no, la del consultorio; sin fila = OFF) y misma regla que
 * `anyDepositCharges` (consultorio sin profesionales = el modo del consultorio). `tenantId` a mano en cada WHERE (canal
 * service). Ver `PortalPolicyMode`.
 */
async function loadPortalPaymentMode(tenantId: string): Promise<{ mode: PortalPolicyMode; planPaymentMode: string | null }> {
  const rows = await prisma.$queryRaw<{ clinicMode: string | null; planPaymentMode: string | null; pros: number; clinicCharges: boolean; ownMax: number | null }[]>`
    SELECT bpp."mode"::text AS "clinicMode", bpp."planPaymentMode"::text AS "planPaymentMode",
           (SELECT COUNT(*)::int FROM "Practitioner" p WHERE p."tenantId" = ${tenantId}) AS "pros",
           EXISTS (
             SELECT 1 FROM "Practitioner" p
              LEFT JOIN "PractitionerBookingPolicy" o ON o."practitionerId" = p."id" AND o."tenantId" = p."tenantId"
              WHERE p."tenantId" = ${tenantId} AND o."depositMode" IS NULL
           ) AS "clinicCharges",
           (SELECT MAX(CASE o."depositMode" WHEN 'REQUIRED' THEN 2 WHEN 'OPTIONAL' THEN 1 ELSE 0 END)::int
              FROM "PractitionerBookingPolicy" o
              JOIN "Practitioner" p ON p."id" = o."practitionerId" AND p."tenantId" = o."tenantId"
             WHERE o."tenantId" = ${tenantId} AND o."depositMode" IS NOT NULL) AS "ownMax"
      FROM (SELECT 1) one
      LEFT JOIN "BookingPaymentPolicy" bpp ON bpp."tenantId" = ${tenantId}`;
  const r = rows[0];
  const clinic = asPolicyMode(r?.clinicMode);
  // Con el modo del consultorio cobra quien no tiene seña propia (o todos, si no hay profesionales).
  const clinicApplies = clinic !== "OFF" && (!r || r.pros === 0 || r.clinicCharges);
  const own: PortalPolicyMode = r?.ownMax === 2 ? "REQUIRED" : r?.ownMax === 1 ? "OPTIONAL" : "OFF";
  return { mode: clinicApplies ? clinic : own, planPaymentMode: r?.planPaymentMode ?? null };
}

// ── Hub (Inicio y Consultorios, D-PP-16) ─────────────────────────────────────────────────────────────────────────

/** D-PP-16: UNA sola instalación. La del consultorio si la cuenta tiene uno; la del hub con 0, 2 o más. */
export type PortalInstallTarget =
  | { scope: "clinic"; slug: string; manifest: string; pwaScope: string }
  | { scope: "hub"; manifest: string; pwaScope: string };

/** Puro: qué PWA ofrecer instalar según los consultorios VINCULADOS de la cuenta (slugs vigentes). */
export function portalInstallTarget(slugs: readonly string[]): PortalInstallTarget {
  if (slugs.length === 1) {
    const slug = slugs[0]!;
    return { scope: "clinic", slug, manifest: clinicManifest(slug), pwaScope: clinicPwaScope(slug) };
  }
  return { scope: "hub", manifest: hubManifest(), pwaScope: hubPwaScope() };
}

/** Próximo turno del paciente en un consultorio (allow-list de lo que ya mostraba la home: sin notas ni montos). */
export type PortalHubBooking = {
  id: string;
  scheduledForIso: string;
  durationMin: number;
  status: "PENDING" | "CONFIRMED";
  serviceName: string;
  /** Nombre público del profesional (`publicPractitionerName`: nunca el email). */
  practitionerName: string;
};

export type PortalHubClinic = {
  slug: string;
  name: string;
  palette: AppPalette;
  logoUrl: string | null;
  /** «Sacar turno» en la lista de Consultorios (módulo `turneroPublico` ∧ turnero abierto). */
  canBook: boolean;
  nextBooking: PortalHubBooking | null;
};

export const PORTAL_HUB_CLINIC_KEYS = ["slug", "name", "palette", "logoUrl", "canBook", "nextBooking"] as const;
export const PORTAL_HUB_BOOKING_KEYS = [
  "id",
  "scheduledForIso",
  "durationMin",
  "status",
  "serviceName",
  "practitionerName",
] as const;

export type PortalHubContext =
  | { status: "signed-out" }
  | { status: "denied"; reason: PortalDenyReason }
  | { status: "ok"; clinics: PortalHubClinic[]; install: PortalInstallTarget };

type NextBookingRow = {
  id: string;
  tenantId: string;
  scheduledFor: Date;
  durationMin: number;
  status: string;
  serviceName: string;
  practitionerFullName: string | null;
};

/**
 * Los consultorios de la cuenta de la SESIÓN para el hub, con su marca y su próximo turno (PENDING o CONFIRMED, desde
 * ahora, sin la reserva temporal vencida del turnero). Sin parámetro A PROPÓSITO: el userId sale de `getPortalUser()`,
 * así ningún caller puede listar los consultorios de otra cuenta, y los rechazos de C-PP1 aplican igual
 * (`denied` → sin consultorios). Fichas: solo VINCULADAS por userId y no archivadas (ES4-D4), nunca por email.
 *
 * 4 sentencias: rechazo (1) + fichas con su consultorio (2, Prisma lee la relación aparte) + el próximo turno de cada
 * consultorio en UNA consulta (`DISTINCT ON`: trae una fila por consultorio, no todos los turnos futuros).
 */
export async function loadPortalHubContext(): Promise<PortalHubContext> {
  const me = await getPortalUser();
  if (!me) return { status: "signed-out" };
  if (me.denied) return { status: "denied", reason: me.denied };

  const rows = await prisma.patient.findMany({
    where: { userId: me.id, archivedAt: null },
    select: { id: true, tenantId: true, userId: true, tenant: { select: BRAND_TENANT_SELECT } },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  });
  // Defensa en profundidad sobre el canal BYPASSRLS (como `listPortalPatients`).
  const mine = rows.filter((r) => r.userId === me.id && r.tenant.id === r.tenantId);
  const now = new Date();

  const next = new Map<string, NextBookingRow>();
  if (mine.length > 0) {
    const tenantIds = mine.map((r) => r.tenantId);
    const patientIds = mine.map((r) => r.id);
    // Cada turno se cruza por el PAR (tenantId, patientId) de una ficha vinculada: nunca solo por patientId.
    const found = await prisma.$queryRaw<NextBookingRow[]>`
      SELECT DISTINCT ON (b."tenantId")
        b."id", b."tenantId", b."scheduledFor", b."durationMin", b."status"::text AS "status",
        s."name" AS "serviceName", u."fullName" AS "practitionerFullName"
      FROM "Booking" b
      JOIN unnest(${tenantIds}::text[], ${patientIds}::text[]) AS f("tenantId", "patientId")
        ON b."tenantId" = f."tenantId" AND b."patientId" = f."patientId"
      JOIN "Service" s ON s."id" = b."serviceId"
      JOIN "Practitioner" p ON p."id" = b."practitionerId"
      LEFT JOIN "UserProfile" u ON u."id" = p."userId"
      WHERE b."scheduledFor" >= ${now}
        AND b."status" IN ('PENDING', 'CONFIRMED')
        AND ${notLapsedPublicHoldSql(now, "b")}
      ORDER BY b."tenantId", b."scheduledFor" ASC, b."id" ASC`;
    for (const b of found) next.set(b.tenantId, b);
  }

  const clinics = mine.map((r): PortalHubClinic => {
    const brand = brandOf(r.tenant, now);
    const b = next.get(r.tenantId);
    return {
      slug: r.tenant.slug,
      name: r.tenant.name,
      palette: brand.palette,
      logoUrl: brand.logoUrl,
      canBook: brand.canBook,
      nextBooking: b
        ? {
            id: b.id,
            scheduledForIso: b.scheduledFor.toISOString(),
            durationMin: b.durationMin,
            status: b.status === "PENDING" ? "PENDING" : "CONFIRMED",
            serviceName: b.serviceName,
            practitionerName: publicPractitionerName(b.practitionerFullName),
          }
        : null,
    };
  });
  return { status: "ok", clinics, install: portalInstallTarget(clinics.map((c) => c.slug)) };
}
