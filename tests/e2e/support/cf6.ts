import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { randomUUID } from "node:crypto";
import type { Browser, BrowserContext, Page } from "@playwright/test";
import type { PrismaClient } from "@prisma/client";
import { addPractitioner, ownerClient, uniqueSuffix, type EphemeralTenant } from "../../helpers/tenant-factory";
import { createAusTenant, deleteAusTenant, staffLogin, type AusTenant } from "./aus";
import { createCfTenant, deleteCfTenant, type CfTenant } from "./cf";
import { blockExternal } from "./plans";
import { ppOwnIp } from "./pp-e2e-a";
import { E2E_BASE_URL, E2E_PASSWORD, E2E_STATE_DIR, E2E_USERS_FILE } from "./e2e-constants.mjs";

/**
 * CF6a · W4 (sesión EJP-E2E + MHRC-E2E) · piezas de `tests/e2e/ej-ejercicios.spec.ts` (`[CF6-EJP-E2E*]`) y de
 * `tests/e2e/cf6-mh-rc.spec.ts` (`[CF6-MHRC-E2E*]`), contra el server de la suite (GoTrue falso, Docker local). NUNCA
 * prod, nunca seeds: consultorios PROPIOS de la factory (`support/cf.ts` / `support/aus.ts`), borrados en el `afterAll`
 * de cada describe (si la corrida se corta, `sweepOrphanTestTenants` los barre a los 30', slug `test-`).
 *
 * Las precondiciones (un «Solo yo» de un autor que ya no está, una plantilla con un privado, versiones de la multa,
 * cargos por ausencia) van directo a la base local: son el «estado anterior» del escenario, no el camino que se prueba.
 * Lo que se prueba (crear con «¿Quién lo ve?», mirar la biblioteca y el detalle, editar la plantilla, abrir el privado
 * huérfano, «Ver cambios», Reportes) va SIEMPRE por la UI.
 */
export type Cf6User = { id: string; email: string; password: string; fullName: string };

export async function withDb<T>(fn: (db: PrismaClient) => Promise<T>): Promise<T> {
  const db = ownerClient();
  try {
    return await fn(db);
  } finally {
    await db.$disconnect();
  }
}

function readUsers(): Cf6User[] {
  try {
    return JSON.parse(readFileSync(E2E_USERS_FILE, "utf8")) as Cf6User[];
  } catch {
    return [];
  }
}

async function rename(db: PrismaClient, id: string, fullName: string): Promise<Cf6User> {
  const u = await db.userProfile.update({ where: { id }, data: { fullName }, select: { email: true } });
  return { id, email: u.email, password: E2E_PASSWORD, fullName };
}

/** Profesional nuevo del consultorio (la factory solo lee `tenantId` de `t`), con nombre propio. */
async function addNamedPro(
  db: PrismaClient,
  tenantId: string,
  fullName: string,
  grants: { grantSettings?: boolean } = {}
): Promise<Cf6User & { practitionerId: string }> {
  const p = await addPractitioner(db, { tenantId } as EphemeralTenant, "PRACTITIONER");
  if (grants.grantSettings) {
    await db.membership.update({ where: { userId_tenantId: { userId: p.userId, tenantId } }, data: { grantSettings: true } });
  }
  return { ...(await rename(db, p.userId, fullName)), practitionerId: p.practitionerId };
}

function addToUsersFile(users: Cf6User[]): void {
  writeFileSync(E2E_USERS_FILE, JSON.stringify([...readUsers(), ...users], null, 2));
}

/** Saca usuarios EXTRA (los que `deleteCfTenant` no conoce): `users.json`, sesiones guardadas y sus filas. */
async function dropExtraUsers(db: PrismaClient, users: Cf6User[]): Promise<void> {
  const ids = users.map((u) => u.id);
  if (ids.length === 0) return;
  if (process.env.E2E_KEEP_DATA !== "1") {
    await db.userSecurityEvent.deleteMany({ where: { userId: { in: ids } } }).catch(() => {});
    await db.userPreferences.deleteMany({ where: { userId: { in: ids } } }).catch(() => {});
    await db.userProfile.deleteMany({ where: { id: { in: ids } } }).catch(() => {});
  }
  if (existsSync(E2E_USERS_FILE)) writeFileSync(E2E_USERS_FILE, JSON.stringify(readUsers().filter((u) => !ids.includes(u.id)), null, 2));
  for (const id of ids) rmSync(resolve(E2E_STATE_DIR, `qa-session-${id}.json`), { force: true });
}

/**
 * Archivada como la deja `archiveMemberInTx` («Quitar del equipo», C-ARC11): `disabledAt` + `archivedAt` en la misma fila
 * (CHECK `Membership_archived_check`). Mismo molde que `archived()` de `tests/integration/platform-team.test.ts`.
 */
export async function archiveMember(db: PrismaClient, tenantId: string, userId: string, byUserId: string): Promise<void> {
  const at = new Date(Date.now() - 60_000);
  await db.membership.update({
    where: { userId_tenantId: { userId, tenantId } },
    data: { disabledAt: at, disabledById: byUserId, disabledReason: "MANUAL", archivedAt: at, archivedByUserId: byUserId },
  });
}

// ── EJP: ejercicios «Solo yo» / «Todo el consultorio» ──────────────────────────────────────────────────────────────

export type EjpTenant = CfTenant & {
  /** Titular principal (ve todo: D-CF6-A11). */
  titular: Cf6User;
  /** Profesional A: el autor. */
  authorA: Cf6User & { practitionerId: string };
  /**
   * Profesional B: el colega. Con «Configuración» delegada (`tenant.admin`) para poder EDITAR la plantilla de A
   * (`updatePlanTemplate`: autor o `tenant.admin`); sigue sin ver lo ajeno (no es Titular ni Co-titular, C-EJP2).
   */
  colleagueB: Cf6User & { practitionerId: string };
  /** Profesional que ya no está (membresía archivada): autor de un «Solo yo» huérfano (W3-REV-1). Nunca loguea. */
  gone: Cf6User & { practitionerId: string };
  /** Servicio con disciplina Kinesiología: sin él `/planes` no tiene pestaña y no hay plantillas que listar. */
  serviceId: string;
};

export const EJP_NAMES = { titular: "Olga Titular", authorA: "Ana Autora", colleagueB: "Bruno Colega", gone: "Diego Ausente" } as const;

/** Consultorio Kinesiología plan Clínica (módulos `ejercicios` y `plantillas`, cupo para el equipo). */
export async function createEjpTenant(db: PrismaClient, tag: string): Promise<EjpTenant> {
  const fx = await createCfTenant(db, { saasPlan: "CLINICA", vertical: "KINESIOLOGY" });
  await db.tenant.update({ where: { id: fx.tenantId }, data: { name: `Kine Solo yo ${tag} E2E` } });
  await db.service.update({ where: { id: fx.serviceA.id }, data: { discipline: "KINESIOLOGY" } });
  const titular = await rename(db, fx.owner.id, EJP_NAMES.titular);
  const authorA = await addNamedPro(db, fx.tenantId, EJP_NAMES.authorA);
  const colleagueB = await addNamedPro(db, fx.tenantId, EJP_NAMES.colleagueB, { grantSettings: true });
  const gone = await addNamedPro(db, fx.tenantId, EJP_NAMES.gone);
  addToUsersFile([authorA, colleagueB]);
  return { ...fx, owner: titular, titular, authorA, colleagueB, gone, serviceId: fx.serviceA.id };
}

export async function deleteEjpTenant(db: PrismaClient, fx: EjpTenant | null): Promise<void> {
  if (!fx) return;
  if (process.env.E2E_KEEP_DATA !== "1") await db.planTemplate.deleteMany({ where: { tenantId: fx.tenantId } }).catch(() => {});
  await deleteCfTenant(db, fx);
  if (process.env.E2E_KEEP_DATA !== "1") await db.exercise.deleteMany({ where: { tenantId: fx.tenantId } }).catch(() => {});
  await dropExtraUsers(db, [fx.authorA, fx.colleagueB, fx.gone]);
}

/** Ejercicio propio escrito en la base (precondición): `audience` explícita, autor = `createdById`. */
export async function seedOwnExercise(
  db: PrismaClient,
  fx: EjpTenant,
  e: { name: string; createdById: string; audience: "TENANT" | "AUTHOR" }
): Promise<{ id: string; slug: string; name: string }> {
  const slug = `cf6-e2e-${uniqueSuffix()}`.toLowerCase();
  const row = await db.exercise.create({
    data: { slug, name: e.name, tenantId: fx.tenantId, createdById: e.createdById, audience: e.audience },
    select: { id: true, slug: true, name: true },
  });
  return row;
}

/** Plantilla de Kinesiología del profesional `authorPractitionerId`, con esos ejercicios en ese orden. */
export async function seedTemplate(
  db: PrismaClient,
  fx: EjpTenant,
  t: { name: string; authorPractitionerId: string; exerciseIds: string[] }
): Promise<string> {
  const row = await db.planTemplate.create({
    data: {
      tenantId: fx.tenantId,
      authorId: t.authorPractitionerId,
      name: t.name,
      totalSessions: 10,
      frequency: 2,
      exerciseIds: t.exerciseIds,
      discipline: "KINESIOLOGY",
    },
    select: { id: true },
  });
  return row.id;
}

/**
 * Página del staff con la sesión REAL (`staffLogin` de `support/aus.ts`: form de /login, IP propia por el rate limit, la
 * sesión queda en `.state`). Con `vp` angosto, un contexto nuevo con esa sesión, touch e `isMobile` (patrón `@390`).
 */
export async function cf6Page(
  browser: Browser,
  u: Cf6User,
  vp?: { width: number; height: number }
): Promise<{ ctx: BrowserContext; page: Page }> {
  const s = await staffLogin(browser, u);
  if (!vp) return s;
  await s.ctx.close();
  const mobile = vp.width < 1024;
  const ctx = await browser.newContext({
    baseURL: E2E_BASE_URL,
    storageState: resolve(E2E_STATE_DIR, `qa-session-${u.id}.json`),
    locale: "es-AR",
    timezoneId: "America/Argentina/Buenos_Aires",
    viewport: vp,
    isMobile: mobile,
    hasTouch: mobile,
    extraHTTPHeaders: { "x-forwarded-for": ppOwnIp() },
  });
  await blockExternal(ctx);
  return { ctx, page: await ctx.newPage() };
}

// ── MH + RC: historial de la multa y cargos por profesional en Reportes ─────────────────────────────────────────────

export type MhrcTenant = AusTenant & {
  titular: Cf6User;
  secretaria: Cf6User;
  /** Profesional (no Titular) con cargos propios. */
  pro: Cf6User & { practitionerId: string };
  patientId: string;
  /** Las dos versiones de la multa del consultorio: la vieja (cerrada) y la vigente. */
  rules: { oldId: string; currentId: string };
};

export const MHRC_NAMES = { titular: "Olga Titular", secretaria: "Sara Secretaria", pro: "Pablo Profesional" } as const;
/** Montos de la corrida (centavos): versiones de la multa y cargos de cada profesional. */
export const MHRC_CENTS = { oldRule: 300_000, currentRule: 500_000, titularFee: 400_000, proFee: 650_000 } as const;

const HOUR = 3_600_000;
const NOW_SQL = `(now() AT TIME ZONE 'UTC')`;

/** Versión FIJA de la multa del consultorio: nace abierta (el guard solo deja cerrar una vigente) y se cierra si `until`. */
async function feeRuleVersion(db: PrismaClient, fx: AusTenant, cents: number, from: Date, by: string, until?: Date): Promise<string> {
  const row = await db.absenceFeeRule.create({
    data: {
      tenantId: fx.tenantId,
      practitionerId: null,
      active: true,
      amountKind: "FIXED",
      fixedCents: cents,
      percentBps: null,
      onNoShow: true,
      onLateCancel: true,
      chargeViaMp: false,
      effectiveFrom: from,
      createdByUserId: by,
    },
    select: { id: true },
  });
  if (until) await db.absenceFeeRule.update({ where: { id: row.id }, data: { effectiveTo: until, closedByUserId: by } });
  return row.id;
}

/**
 * Cargo NO_SHOW sobre un turno nuevo (hace 2 h + `slot` min) del profesional, molde de `tests/integration/cf6-rc.test.ts`:
 * el turno nace CONFIRMED y pasa a NO_SHOW (la base exige el estado), el cargo nace PENDING y, si `paid`, se cobra a mano
 * en efectivo.
 */
async function seedFee(
  db: PrismaClient,
  fx: MhrcTenant | (AusTenant & { patientId: string }),
  practitionerId: string,
  ruleId: string,
  cents: number,
  slot: number,
  paid: boolean,
  byUserId: string
): Promise<void> {
  const b = await db.booking.create({
    data: {
      tenantId: fx.tenantId,
      patientId: fx.patientId,
      practitionerId,
      serviceId: fx.serviceA.id,
      locationId: fx.locationId,
      scheduledFor: new Date(Date.now() - 2 * HOUR + slot * 60_000),
      durationMin: 60,
      status: "CONFIRMED",
      idempotencyKey: randomUUID(),
    },
    select: { id: true },
  });
  await db.$executeRawUnsafe(`UPDATE "Booking" SET status = 'NO_SHOW' WHERE id = $1`, b.id);
  const id = `cf6e2e-fee-${uniqueSuffix()}`;
  await db.$executeRawUnsafe(
    `INSERT INTO "BookingFee" (id, "tenantId", "bookingId", "patientId", "practitionerId", kind, "ruleId", "amountCents",
       "depositAppliedCents", status, origin, "idempotencyKey", "createdByUserId", "updatedAt")
     VALUES ($1, $2, $3, $4, $5, 'NO_SHOW', $6, $7, 0, 'PENDING', 'STAFF', $8, $9, ${NOW_SQL})`,
    id,
    fx.tenantId,
    b.id,
    fx.patientId,
    practitionerId,
    ruleId,
    cents,
    `fee:${randomUUID()}`,
    byUserId
  );
  if (paid) {
    await db.$executeRawUnsafe(
      `UPDATE "BookingFee" SET status = 'PAID', "paidAt" = ${NOW_SQL}, "paidVia" = 'MANUAL', "paymentMethod" = 'CASH',
         "collectedById" = $2, "updatedAt" = ${NOW_SQL} WHERE id = $1`,
      id,
      byUserId
    );
  }
}

/**
 * Consultorio CLÍNICA de `createAusTenant` (Secretaria, portal y plazo de 24 h) + un Profesional, con:
 *   - la multa en dos versiones: $ 3.000 de hace 3 días a ayer (cerrada) y $ 5.000 desde ayer (vigente);
 *   - cargos del mes: la Titular 1 (cobrado, $ 4.000) y el Profesional 2 ($ 6.500 cada uno, 1 cobrado y 1 pendiente).
 */
export async function createMhrcTenant(db: PrismaClient, tag: string): Promise<MhrcTenant> {
  const fx = await createAusTenant(db, `MHRC ${tag}`);
  const titular = await rename(db, fx.owner.id, MHRC_NAMES.titular);
  const secretaria = await rename(db, fx.assistant!.id, MHRC_NAMES.secretaria);
  const pro = await addNamedPro(db, fx.tenantId, MHRC_NAMES.pro);
  addToUsersFile([pro]);
  const patient = await db.patient.create({
    data: { tenantId: fx.tenantId, firstName: "Marta", lastName: "Faltante", assignedPractitionerId: fx.practitionerId },
    select: { id: true },
  });
  const now = Date.now();
  const oldId = await feeRuleVersion(db, fx, MHRC_CENTS.oldRule, new Date(now - 72 * HOUR), titular.id, new Date(now - 24 * HOUR));
  const currentId = await feeRuleVersion(db, fx, MHRC_CENTS.currentRule, new Date(now - 24 * HOUR), titular.id);
  const out: MhrcTenant = { ...fx, owner: titular, titular, secretaria, pro, patientId: patient.id, rules: { oldId, currentId } };
  await seedFee(db, out, fx.practitionerId, currentId, MHRC_CENTS.titularFee, 1, true, titular.id);
  await seedFee(db, out, pro.practitionerId, currentId, MHRC_CENTS.proFee, 2, true, titular.id);
  await seedFee(db, out, pro.practitionerId, currentId, MHRC_CENTS.proFee, 3, false, titular.id);
  return out;
}

export async function deleteMhrcTenant(db: PrismaClient, fx: MhrcTenant | null): Promise<void> {
  if (!fx) return;
  await deleteAusTenant(db, fx);
  await dropExtraUsers(db, [fx.pro]);
}
