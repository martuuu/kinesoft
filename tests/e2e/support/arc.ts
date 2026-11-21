import { createHmac } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { expect, type Browser, type BrowserContext, type Locator, type Page } from "@playwright/test";
import type { PrismaClient } from "@prisma/client";
import { addPractitioner, uniqueSuffix, type EphemeralTenant } from "../../helpers/tenant-factory";
import { createCfTenant, type CfTenant } from "./cf";
import { E2E_PASSWORD, E2E_USERS_FILE } from "./e2e-constants.mjs";
import { freshContext, submitLogin } from "./pv";
import { passTwoFactorWithRecovery } from "./subscription";

/**
 * BC4 · ARC-E2E (W4) · piezas de `tests/e2e/arc-archivados.spec.ts` (Archivados: «en la app nada se borra en duro»,
 * `wip-20/bc-design-arc.md` C-ARC1..12, ADR-050) contra el server de la suite: GoTrue falso, Storage en memoria, Docker
 * local. NUNCA prod, nunca seeds: un consultorio PROPIO por test (factory de `support/cf.ts`, plan Clínica para que el
 * Equipo tenga cupo), borrado en el `finally` del test (si la corrida se corta, `sweepOrphanTestTenants` lo barre).
 *
 * Por qué consultorio propio: archivar cambia la agenda (turnos que pasan a CANCELLED), el catálogo (servicios y obras
 * sociales) y el equipo; en el consultorio del fixture de siempre le movería la pantalla a las demás specs.
 *
 * Las precondiciones (turnos, archivos, obras sociales, el co-titular, una homónima viva) van directo a la base local:
 * son el «estado anterior» de cada escenario, no el camino que se prueba. Archivar y restaurar van SIEMPRE por la UI.
 */
export type User = { id: string; email: string; password: string; fullName: string };
export type ArcTenant = CfTenant & { clinicName: string };

function readUsers(): User[] {
  try {
    return JSON.parse(readFileSync(E2E_USERS_FILE, "utf8")) as User[];
  } catch {
    return [];
  }
}

/** Consultorio CLÍNICA (cupo para el Equipo) con nombre propio; el Titular atiende (agenda y HC). */
export async function createArcTenant(db: PrismaClient, tag: string): Promise<ArcTenant> {
  const fx = await createCfTenant(db, { saasPlan: "CLINICA", vertical: "KINESIOLOGY" });
  const clinicName = `Kine Archivados ${tag} E2E`;
  await db.tenant.update({ where: { id: fx.tenantId }, data: { name: clinicName } });
  return { ...fx, clinicName };
}

/** Paciente del Titular (asignado a su profesional), con DNI propio. */
export async function addArcPatient(
  db: PrismaClient,
  fx: ArcTenant,
  p: { firstName: string; lastName: string }
): Promise<{ id: string; firstName: string; lastName: string }> {
  const s = uniqueSuffix();
  const row = await db.patient.create({
    data: {
      tenantId: fx.tenantId,
      firstName: p.firstName,
      lastName: p.lastName,
      email: `arc.${s}@example.com`,
      documentId: `DNI-ARC-${s}`,
      assignedPractitionerId: fx.practitionerId,
    },
    select: { id: true },
  });
  return { id: row.id, ...p };
}

/**
 * Turno suelto CONFIRMED del Titular (60'), sin plata ni ficha: archivable (mismas guardas que el borrado de antes).
 * `cancelled`: nace CANCELLED por el equipo (rastro de cierre completo, `Booking_close_trail_check`), para el camino del
 * [Deshacer] del perfil (ZB-1: solo se ofrece si archivar no cambia el estado).
 */
export async function addArcBooking(
  db: PrismaClient,
  fx: ArcTenant,
  b: { patientId: string; at: Date; serviceId?: string; cancelled?: boolean }
): Promise<string> {
  const row = await db.booking.create({
    data: {
      tenantId: fx.tenantId,
      patientId: b.patientId,
      practitionerId: fx.practitionerId,
      serviceId: b.serviceId ?? fx.serviceA.id,
      locationId: fx.locationId,
      scheduledFor: b.at,
      durationMin: 60,
      ...(b.cancelled
        ? { status: "CANCELLED" as const, cancelledAt: new Date(), cancelledByUserId: fx.owner.id, cancelSource: "STAFF" }
        : { status: "CONFIRMED" as const }),
      idempotencyKey: `e2e-arc-${uniqueSuffix()}`,
    },
    select: { id: true },
  });
  return row.id;
}

/**
 * Archivo del paciente cargado por el Titular (autor = su profesional, C-HCR2). Solo la fila: el escenario es archivar
 * y restaurar (C-ARC9: archivar no toca el bucket), no la subida, que ya cubren las specs de fichas.
 */
export async function addArcPatientFile(db: PrismaClient, fx: ArcTenant, patientId: string, name: string): Promise<string> {
  const row = await db.patientFile.create({
    data: {
      tenantId: fx.tenantId,
      patientId,
      uploaderId: fx.owner.id,
      authorPractitionerId: fx.practitionerId,
      name,
      mime: "application/pdf",
      sizeBytes: 2048,
      storageKey: `${fx.tenantId}/${patientId}/e2e-arc-${uniqueSuffix()}.pdf`,
      category: "REPORT",
    },
    select: { id: true },
  });
  return row.id;
}

/**
 * Profesional CO-TITULAR (CF3b, M23: PROFESIONAL con `grantCoOwner`) sin turnos ni pacientes asignados (las guardas de
 * archivar al equipo no lo frenan), sumado al GoTrue falso para poder entrar después de restaurarlo.
 */
export async function addCoOwner(db: PrismaClient, fx: ArcTenant, fullName: string): Promise<User & { membershipId: string }> {
  const c = await addPractitioner(db, { tenantId: fx.tenantId } as EphemeralTenant, "PRACTITIONER");
  await db.userProfile.update({ where: { id: c.userId }, data: { fullName } });
  const m = await db.membership.update({
    where: { userId_tenantId: { userId: c.userId, tenantId: fx.tenantId } },
    data: { grantCoOwner: true, clinical: true },
    select: { id: true },
  });
  const email = (await db.userProfile.findUniqueOrThrow({ where: { id: c.userId }, select: { email: true } })).email;
  const u: User = { id: c.userId, email, password: E2E_PASSWORD, fullName };
  if (existsSync(E2E_USERS_FILE)) writeFileSync(E2E_USERS_FILE, JSON.stringify([...readUsers(), u], null, 2));
  return { ...u, membershipId: m.id };
}

/**
 * Configuración › «Archivados» (C-ARC3): panel `next/dynamic` que pide el resumen al abrir. Espera el encabezado del
 * panel (no el de la página) y devuelve el contenedor para buscar chips y filas.
 */
export async function openArchivados(page: Page): Promise<void> {
  await page.goto("/configuracion?tab=archivados");
  // GA SET-1 (C-SET5.5): el encabezado de la pestaña (`data-config-tab-header`) también es un h2 «Archivados»: se
  // espera el del panel.
  await expect(page.getByRole("heading", { level: 2, name: "Archivados" }).and(page.locator(":not([data-config-tab-header] *)"))).toBeVisible();
}

/** El chip de un tipo (`ARCHIVE_KIND_LABEL` + contador), dentro del grupo «Tipo de archivado». */
export function archivadosChip(page: Page, label: string): Locator {
  return page.getByRole("group", { name: "Tipo de archivado" }).getByRole("button", { name: new RegExp(`^${label}\\s*\\d+$`) });
}

/** La fila de la lista del panel que contiene `text` (título o subtítulo). */
export function archivadosRow(page: Page, text: string | RegExp): Locator {
  return page.locator("li").filter({ hasText: text }).filter({ hasText: /Archivado el/ });
}

/** Sin scroll horizontal de la página (mismo criterio que `expectNoHorizontalScroll` de PP). */
export async function expectNoPageScrollX(page: Page): Promise<void> {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow, "la página no scrollea en horizontal").toBeLessThanOrEqual(1);
}

// ── Plataforma con step-up ─────────────────────────────────────────────────────────────────────────────────────────

/**
 * «Restaurar cuenta» es `requirePlatformAdmin("user.disable")`: riesgo ALTO (`lib/platform-actor.ts`), pide step-up. El
 * superadmin de PV (`support/pv.ts`) no tiene 2FA y lo usan otras specs, así que este test arma el SUYO con lo mínimo
 * (mismo molde que `support/subscription.ts`): `twoFactorEmail = true` y 5 códigos de recuperación con valor conocido,
 * hasheados como `lib/two-factor-internal.ts` (`recoveryHash`: HMAC-SHA256 con la clave derivada del
 * `SUPABASE_SERVICE_ROLE_KEY` literal `e2e-service-key` de `start-server.mjs`, duplicado A PROPÓSITO: si cambia uno solo,
 * el código «no es válido» y la spec cae en el primer paso). La 2FA se pasa por la UI REAL («Usar un código de
 * recuperación»), que deja la cookie de step-up de 10 min.
 */
const E2E_SERVICE_ROLE_KEY = "e2e-service-key";
const RECOVERY_ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789";
/**
 * Códigos de recuperación del superadmin de la spec. Son de UN solo uso (la app los marca usados): C6-QA-1 (cierre de
 * la corrida 6) encontró que `platformLogin` gastaba siempre el primero, así que el segundo login del mismo superadmin
 * en una spec (ga-ofe hace varios) rebotaba en la 2FA. Ahora hay 16 y `platformLogin` rota con un contador por usuario.
 */
const ARC_RECOVERY_CODES: readonly string[] = "abcdefghjkmnpqrs".split("").map((ch) => `e2earc${ch.repeat(4)}`);
/** Cuántos códigos gastó cada superadmin en este proceso (worker) de Playwright. */
const recoveryUsed = new Map<string, number>();

function nextRecoveryCode(userId: string): string {
  const n = recoveryUsed.get(userId) ?? 0;
  const code = ARC_RECOVERY_CODES[n];
  if (!code) throw new Error(`e2e: el superadmin ${userId} ya gastó sus ${ARC_RECOVERY_CODES.length} códigos de recuperación`);
  recoveryUsed.set(userId, n + 1);
  return code;
}

function recoveryHash(userId: string, code: string): string {
  for (const ch of code) if (!RECOVERY_ALPHABET.includes(ch)) throw new Error(`código de recuperación inválido: ${code}`);
  const key = createHmac("sha256", E2E_SERVICE_ROLE_KEY).update("kinesoft:two-factor-codes:v1").digest();
  return createHmac("sha256", key).update(`recovery.${userId}.${code}`).digest("hex");
}

/** Superadmin propio (sin consultorio) con 2FA por códigos de recuperación, sumado al GoTrue falso. */
export async function createArcSuperadmin(db: PrismaClient): Promise<User> {
  const id = `test-user-arc-sa-${uniqueSuffix()}`;
  const u: User = { id, email: `${id}@test.local`, password: E2E_PASSWORD, fullName: "Sol Plataforma Arc" };
  await db.userProfile.create({
    data: { id, email: u.email, fullName: u.fullName, isPlatformAdmin: true, twoFactorEmail: true, twoFactorUpdatedAt: new Date() },
  });
  await db.twoFactorRecoveryCode.createMany({ data: ARC_RECOVERY_CODES.map((c) => ({ userId: id, codeHash: recoveryHash(id, c) })) });
  if (existsSync(E2E_USERS_FILE)) writeFileSync(E2E_USERS_FILE, JSON.stringify([...readUsers(), u], null, 2));
  return u;
}

export async function deleteArcSuperadmin(db: PrismaClient, u: User | null): Promise<void> {
  if (!u) return;
  await db.twoFactorRecoveryCode.deleteMany({ where: { userId: u.id } }).catch(() => {});
  await db.twoFactorChallenge.deleteMany({ where: { userId: u.id } }).catch(() => {});
  await db.supportSession.deleteMany({ where: { superadminId: u.id } }).catch(() => {});
  await db.userPreferences.deleteMany({ where: { userId: u.id } }).catch(() => {});
  await db.userProfile.deleteMany({ where: { id: u.id } }).catch(() => {});
  if (existsSync(E2E_USERS_FILE)) writeFileSync(E2E_USERS_FILE, JSON.stringify(readUsers().filter((x) => x.id !== u.id), null, 2));
}

/** Login del superadmin por el form real + 2FA con un código de recuperación; termina en `probe`. */
export async function platformLogin(browser: Browser, u: User, probe: string): Promise<{ ctx: BrowserContext; page: Page }> {
  const ctx = await freshContext(browser);
  const page = await ctx.newPage();
  await page.goto(`/login?next=${encodeURIComponent(probe)}`);
  await submitLogin(page, u, { next: probe });
  await passTwoFactorWithRecovery(page, nextRecoveryCode(u.id));
  await page.goto(probe);
  return { ctx, page };
}
