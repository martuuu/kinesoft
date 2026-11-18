import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, type Browser, type BrowserContext, type Locator, type Page } from "@playwright/test";
import type { PrismaClient } from "@prisma/client";
import { ownerClient, uniqueSuffix } from "../../helpers/tenant-factory";
import { LEGAL_VERSION } from "../../../lib/legal";
import { arAt, arDay, createCfTenant, deleteCfTenant, type CfTenant } from "./cf";
import { blockExternal } from "./plans";
import { ppOwnIp } from "./pp-e2e-a";
import { INSTALL_GUIDE_KEY_E2E, TIER_SUGGEST_KEY_E2E } from "./mb2";
import { E2E_BASE_URL, E2E_PASSWORD, E2E_STATE_DIR, E2E_USERS_FILE } from "./e2e-constants.mjs";

/**
 * BC3 · AUS-E2E (W4) · piezas de `tests/e2e/aus-*.spec.ts` (cargos por ausencia, plazos y seña por profesional, regla
 * del portal y 4B) contra el server de la suite: GoTrue falso, Mercado Pago FALSO del mismo proceso
 * (`MP_CONNECT_MODE=fake`, `start-server.mjs`), Docker local. NUNCA prod, nunca seeds: consultorios propios de la factory
 * (`support/cf.ts`), borrados en el `afterAll` de cada spec (si la corrida se corta, `sweepOrphanTestTenants` los barre).
 *
 * Por qué consultorio propio y plan CLÍNICA: Recepción y /sala son del módulo `salaEspera` (Clínica/Libre), la
 * Secretaria necesita cupo, y la multa (`AbsenceFeeRule`) y la seña son del consultorio: en el de siempre le cambiarían
 * la agenda y el turnero a las demás specs.
 *
 * La multa nace APAGADA (D-AUS-22). `setAbsenceFeeRule` escribe una versión del consultorio directo en la base local
 * (dato de la corrida, como `setPaymentPolicy` de `support/mp.ts`) con `effectiveFrom` una hora atrás: rige la versión
 * que cubre `Booking.createdAt` (C-AUS1), así que los turnos se crean DESPUÉS de prenderla. `[AUS-E2E1]` la prende por
 * la UI de Configuración (el camino de la persona); el resto, por acá.
 */
export type User = { id: string; email: string; password: string; fullName: string };

export type AusTenant = CfTenant & { clinicName: string };

export const SELLER_LABEL = "Vendedor de prueba 2";

export async function withDb<T>(fn: (db: PrismaClient) => Promise<T>): Promise<T> {
  const db = ownerClient();
  try {
    return await fn(db);
  } finally {
    await db.$disconnect();
  }
}

function readUsers(): User[] {
  try {
    return JSON.parse(readFileSync(E2E_USERS_FILE, "utf8")) as User[];
  } catch {
    return [];
  }
}

/** «$ 1.234» con el espacio que ponga `formatARS` (normal o duro). */
export const arsRe = (cents: number): RegExp => {
  const ent = Math.floor(cents / 100)
    .toString()
    .replace(/\B(?=(\d{3})+(?!\d))/g, ".");
  return new RegExp(`\\$\\s*${ent.replace(/\./g, "\\.")}(?![\\d.])`);
};

/** Consultorio CLÍNICA (Recepción + /sala) con Secretaria, WhatsApp y teléfono (el portal los muestra). */
export async function createAusTenant(db: PrismaClient, tag: string, opts: { cancelMinMinutes?: number | null } = {}): Promise<AusTenant> {
  const fx = await createCfTenant(db, { saasPlan: "CLINICA", vertical: "KINESIOLOGY", withAssistant: true });
  const clinicName = `Kine Cargos ${tag} E2E`;
  await db.tenant.update({
    where: { id: fx.tenantId },
    data: {
      name: clinicName,
      whatsapp: "+5491122223333",
      phone: "011 4444-5555",
      portalCancelMinMinutes: opts.cancelMinMinutes === undefined ? 24 * 60 : opts.cancelMinMinutes,
      portalRescheduleMinMinutes: 24 * 60,
    },
  });
  return { ...fx, clinicName };
}

export async function deleteAusTenant(db: PrismaClient, fx: AusTenant | null, extraUsers: Array<User | null | undefined> = []): Promise<void> {
  await deleteCfTenant(db, fx);
  const ids = extraUsers.filter((u): u is User => !!u).map((u) => u.id);
  if (ids.length === 0) return;
  await db.patient.updateMany({ where: { userId: { in: ids } }, data: { userId: null } }).catch(() => {});
  await db.userSecurityEvent.deleteMany({ where: { userId: { in: ids } } }).catch(() => {});
  await db.patientUserProfile.deleteMany({ where: { userId: { in: ids } } }).catch(() => {});
  await db.userPreferences.deleteMany({ where: { userId: { in: ids } } }).catch(() => {});
  await db.userProfile.deleteMany({ where: { id: { in: ids } } }).catch(() => {});
  if (existsSync(E2E_USERS_FILE)) writeFileSync(E2E_USERS_FILE, JSON.stringify(readUsers().filter((u) => !ids.includes(u.id)), null, 2));
  for (const id of ids) rmSync(resolve(E2E_STATE_DIR, `qa-session-${id}.json`), { force: true });
}

/** Paciente con celular válido (WhatsApp con destinatario) y email ASCII. */
export async function addAusPatient(
  db: PrismaClient,
  fx: AusTenant,
  p: { firstName: string; lastName: string; userId?: string | null; email?: string }
): Promise<{ id: string; firstName: string; lastName: string }> {
  const s = uniqueSuffix();
  const row = await db.patient.create({
    data: {
      tenantId: fx.tenantId,
      firstName: p.firstName,
      lastName: p.lastName,
      email: p.email ?? `aus.${s}@example.com`,
      phone: "+5491155550142",
      documentId: `DNI-AUS-${s}`,
      assignedPractitionerId: fx.practitionerId,
      userId: p.userId ?? null,
    },
    select: { id: true },
  });
  return { id: row.id, firstName: p.firstName, lastName: p.lastName };
}

/** Turno suelto del profesional del consultorio (servicio A, 60'). `createdAt` lo pone la base (= ahora). */
export async function addAusBooking(
  db: PrismaClient,
  fx: AusTenant,
  b: {
    patientId: string;
    at: Date;
    status?: "CONFIRMED" | "COMPLETED";
    copagoCents?: number | null;
    key?: string;
    copagoInsurer?: { cents: number; byUserId: string };
  }
): Promise<string> {
  const row = await db.booking.create({
    data: {
      tenantId: fx.tenantId,
      patientId: b.patientId,
      practitionerId: fx.practitionerId,
      serviceId: fx.serviceA.id,
      locationId: fx.locationId,
      scheduledFor: b.at,
      durationMin: 60,
      status: b.status ?? "CONFIRMED",
      copagoCents: b.copagoInsurer ? 0 : (b.copagoCents ?? null),
      ...(b.copagoInsurer
        ? { copagoInsurerAt: new Date(), copagoInsurerCents: b.copagoInsurer.cents, copagoInsurerById: b.copagoInsurer.byUserId }
        : {}),
      idempotencyKey: b.key ?? `e2e-aus-${uniqueSuffix()}`,
    },
    select: { id: true },
  });
  return row.id;
}

export type FeeRuleInput = {
  fixedCents: number;
  onNoShow?: boolean;
  onLateCancel?: boolean;
  chargeViaMp?: boolean;
};

/**
 * Multa FIJA del consultorio, vigente desde hace una hora (cierra la abierta, como hace la action: el trigger
 * `absence_fee_rule_guard` solo deja cerrar una vigente; nunca se borra).
 */
export async function setAbsenceFeeRule(db: PrismaClient, fx: AusTenant, r: FeeRuleInput): Promise<string> {
  const from = new Date(Date.now() - 3_600_000);
  await db.absenceFeeRule.updateMany({
    where: { tenantId: fx.tenantId, practitionerId: null, effectiveTo: null },
    data: { effectiveTo: from, closedByUserId: fx.owner.id },
  });
  const row = await db.absenceFeeRule.create({
    data: {
      tenantId: fx.tenantId,
      practitionerId: null,
      active: true,
      amountKind: "FIXED",
      fixedCents: r.fixedCents,
      percentBps: null,
      onNoShow: r.onNoShow ?? true,
      onLateCancel: r.onLateCancel ?? true,
      chargeViaMp: r.chargeViaMp ?? false,
      effectiveFrom: from,
      createdByUserId: fx.owner.id,
    },
    select: { id: true },
  });
  return row.id;
}

/** Seña del consultorio (BookingPaymentPolicy) escrita en la base local. */
export async function setDeposit(
  db: PrismaClient,
  fx: AusTenant,
  p: { mode: "OFF" | "OPTIONAL" | "REQUIRED"; percentBps?: number; fixedCents?: number }
): Promise<void> {
  const data = {
    mode: p.mode,
    chargeKind: p.percentBps != null ? ("PERCENT" as const) : p.fixedCents != null ? ("FIXED" as const) : ("COPAGO" as const),
    percentBps: p.percentBps ?? null,
    fixedCents: p.fixedCents ?? null,
    useClinicAccount: false,
    updatedByUserId: fx.owner.id,
  };
  await db.bookingPaymentPolicy.upsert({ where: { tenantId: fx.tenantId }, create: { tenantId: fx.tenantId, ...data }, update: data });
}

/** Conecta el «Vendedor de prueba 2» del simulador al Titular por la UI real (el store del fake vive en el server). */
export async function connectSellerViaUi(page: Page, fx: AusTenant): Promise<void> {
  const active = await withDb((db) =>
    db.mpAccount.findFirst({ where: { tenantId: fx.tenantId, practitionerId: fx.practitionerId, status: "ACTIVE" }, select: { id: true } })
  );
  if (active) return;
  await page.goto("/configuracion?tab=mercado-pago");
  const panel = page.locator("[data-my-mp-panel]");
  await panel.getByRole("button", { name: "Conectar Mercado Pago" }).click();
  await page.waitForURL(/\/api\/mp\/fake\/authorization/);
  await page.getByRole("button", { name: `Autorizar como ${SELLER_LABEL}` }).click();
  await page.waitForURL(/\/configuracion/);
  await expect(page.getByText("Listo: tu Mercado Pago quedó conectado.")).toBeVisible();
}

/**
 * Sin la guía «Instalá Consultorio Online» ni la sugerencia de vista: se abren a los pocos segundos y tapan los clics
 * (mismo patrón que `mb2Page` y `support/hcr.ts`).
 */
async function quiet(ctx: BrowserContext): Promise<void> {
  await ctx.addInitScript(
    ([a, b]) => {
      try {
        if (localStorage.getItem(a) === null) localStorage.setItem(a, "shown");
        localStorage.setItem(b, "1");
      } catch {
        /* sin storage: la guía podría abrirse */
      }
    },
    [INSTALL_GUIDE_KEY_E2E, TIER_SUGGEST_KEY_E2E] as const
  );
}

/** Cuenta del portal con contraseña (sin Membership), incorporación hecha, sumada al GoTrue falso. */
export async function createPortalUser(db: PrismaClient, firstName: string, lastName: string): Promise<User> {
  const id = `test-user-aus-${uniqueSuffix()}`;
  const u: User = { id, email: `${id}@test.local`, password: E2E_PASSWORD, fullName: `${firstName} ${lastName}` };
  await db.userProfile.create({ data: { id, email: u.email, fullName: u.fullName } });
  await db.patientUserProfile.create({ data: { userId: id, firstName, lastName, termsVersion: LEGAL_VERSION, termsAcceptedAt: new Date() } });
  writeFileSync(E2E_USERS_FILE, JSON.stringify([...readUsers(), u], null, 2));
  return u;
}

/** Contexto del portal a 390 (mobile primero), IP propia (rate limit del login por IP), sin red externa. */
export async function portalLogin(browser: Browser, u: User, width = 390): Promise<{ ctx: BrowserContext; page: Page }> {
  const ctx = await browser.newContext({
    baseURL: E2E_BASE_URL,
    storageState: { cookies: [], origins: [] },
    locale: "es-AR",
    timezoneId: "America/Argentina/Buenos_Aires",
    viewport: { width, height: 844 },
    hasTouch: width < 900,
    extraHTTPHeaders: { "x-forwarded-for": ppOwnIp() },
  });
  await blockExternal(ctx);
  await quiet(ctx);
  const page = await ctx.newPage();
  await page.goto("/login?next=/portal");
  await page.getByLabel("Email").fill(u.email);
  await page.getByLabel("Contraseña", { exact: true }).fill(u.password);
  await page.getByRole("button", { name: "Ingresar" }).click();
  await page.waitForURL((url) => url.pathname.startsWith("/portal"));
  return { ctx, page };
}

/**
 * Staff logueado por el form REAL de /login (molde `loginAs` de `support/plans.ts`) pero con IP PROPIA: el login tiene
 * rate limit por IP (10/min, en memoria del único server de la suite) y las specs de AUS loguean a varios usuarios.
 * La sesión se guarda en `.state` (`qa-session-<id>.json`) y se reusa; la borra `deleteCfTenant`.
 */
export async function staffLogin(
  browser: Browser,
  u: User,
  viewport: { width: number; height: number } = { width: 1366, height: 768 }
): Promise<{ ctx: BrowserContext; page: Page }> {
  const statePath = sessionFile(u);
  const cached = existsSync(statePath);
  const ctx = await browser.newContext({
    baseURL: E2E_BASE_URL,
    storageState: cached ? statePath : { cookies: [], origins: [] },
    locale: "es-AR",
    timezoneId: "America/Argentina/Buenos_Aires",
    viewport,
    extraHTTPHeaders: { "x-forwarded-for": ppOwnIp() },
  });
  await blockExternal(ctx);
  await quiet(ctx);
  const page = await ctx.newPage();
  if (cached) {
    await page.goto("/dashboard");
    if (!/\/login/.test(new URL(page.url()).pathname)) return { ctx, page };
  }
  await page.goto("/login");
  await page.getByLabel("Email").fill(u.email);
  await page.getByLabel("Contraseña", { exact: true }).fill(u.password);
  await page.getByRole("button", { name: "Ingresar" }).click();
  await page.waitForURL((url) => url.pathname.startsWith("/dashboard") || url.searchParams.has("error"));
  expect(new URL(page.url()).searchParams.get("error"), `login de ${u.email}`).toBeNull();
  await ctx.storageState({ path: statePath });
  return { ctx, page };
}

/** Contexto anónimo (link de pago, link de gestión del invitado) a 390, IP propia, sin red externa. */
export async function anonPage(browser: Browser, width = 390): Promise<{ ctx: BrowserContext; page: Page }> {
  const ctx = await browser.newContext({
    baseURL: E2E_BASE_URL,
    storageState: { cookies: [], origins: [] },
    locale: "es-AR",
    timezoneId: "America/Argentina/Buenos_Aires",
    viewport: { width, height: 844 },
    hasTouch: width < 900,
    extraHTTPHeaders: { "x-forwarded-for": ppOwnIp() },
  });
  await blockExternal(ctx);
  await quiet(ctx);
  return { ctx, page: await ctx.newPage() };
}

/** Día AR (YYYY-MM-DD) de un instante: la agenda se abre por día de Argentina. */
export const arDayOf = (d: Date): string => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Argentina/Buenos_Aires" }).format(d);

/** Abre el drawer del turno desde la agenda por profesional del día AR del turno. */
export async function openDrawer(page: Page, at: Date, lastName: string): Promise<Locator> {
  await page.goto(`/agenda?view=timeline&date=${arDayOf(at)}`);
  await page.getByRole("button", { name: new RegExp(lastName) }).first().click();
  const drawer = page.getByRole("dialog", { name: "Turno" });
  await expect(drawer).toBeVisible();
  return drawer;
}

/** El diálogo de `useConfirm` (role dialog con el título como nombre). */
export function confirmDialog(page: Page, title: string | RegExp): Locator {
  return page.getByRole("dialog", { name: title });
}

/** Instante «dentro de `hours` horas», redondeado a los 5' (para turnos tardíos del portal). */
export function hoursFromNow(hours: number): Date {
  const t = Date.now() + hours * 3_600_000;
  return new Date(Math.ceil(t / 300_000) * 300_000);
}

/** Hoy en Argentina, a una hora que ya pasó (≥ 00:05): para turnos de hoy en Recepción. */
export function earlierToday(minutesBack: number): Date {
  const today = arDay(0);
  const start = arAt(today, 0, 5).getTime();
  const t = Math.max(start, Date.now() - minutesBack * 60_000);
  return new Date(Math.floor(t / 300_000) * 300_000);
}

export { arAt, arDay };

/** Sesión guardada por `loginAs` (la borra `deleteAusTenant` / `deleteCfTenant`). */
export const sessionFile = (u: User): string => resolve(E2E_STATE_DIR, `qa-session-${u.id}.json`);
