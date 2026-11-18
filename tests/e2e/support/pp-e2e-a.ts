import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { expect, type APIRequestContext, type Browser, type BrowserContext, type Page } from "@playwright/test";
import type { PrismaClient } from "@prisma/client";
import { createEphemeralTenant, deleteTenantDeep, uniqueSuffix, type EphemeralTenant } from "../../helpers/tenant-factory";
import { LEGAL_VERSION } from "../../../lib/legal";
import { arAt, arDay } from "./cf";
import { blockExternal } from "./plans";
import { E2E_AUTH_URL, E2E_BASE_URL, E2E_PASSWORD, E2E_USERS_FILE } from "./e2e-constants.mjs";

/**
 * PP-W5 · E2E-a · piezas de `tests/e2e/pp-e2e-a-*.spec.ts` (ingreso con código → incorporación → hub → consultorio,
 * cambio de consultorio e instalación). Sirven también para cualquier spec `pp-*` que entre al portal (fila 155 de
 * `pp-hallazgos.md`: un helper común con IP propia).
 *
 * Por qué IP propia por contexto: el /login tiene rate limit por IP en memoria (10/min, `lib/rate-limit.ts`) y el pedido
 * de código del portal cuenta por IP EN LA BASE (`PortalOtpChallenge.ipKey`, 10 por hora, `PORTAL_CODE_LIMITS`): dos
 * corridas seguidas de la suite desde 127.0.0.1 ya lo agotaban, y el pedido frenado responde lo MISMO que uno que salió
 * (C-PP2), así que la spec se quedaba esperando un código que nunca se emitió. `X-Forwarded-For` lo lee
 * `lib/client-ip.ts` (en Vercel lo pisa el proxy; acá no). Rango privado 10.29.x.y (pv.ts usa 10.27, pp-ui-pay 10.28):
 * nunca una IP real. El tercer octeto sale del pid y el cuarto de un contador + el reloj, así dos corridas en la misma
 * hora no caen en la misma IP.
 */
let ipSeq = Math.floor(Date.now() / 1000) % 250;
export function ppOwnIp(): string {
  ipSeq = (ipSeq + 1) % 250;
  return `10.29.${(process.pid % 250) + 1}.${ipSeq + 1}`;
}

export type PortalCtxOpts = { width: number; height: number; storageState?: string; touch?: boolean };

/** Contexto del portal: sin la sesión del Titular, hora AR, IP propia y sin red externa (fuentes, YouTube, MP). */
export async function portalContext(browser: Browser, o: PortalCtxOpts): Promise<{ ctx: BrowserContext; page: Page }> {
  const ctx = await browser.newContext({
    baseURL: E2E_BASE_URL,
    storageState: o.storageState ?? { cookies: [], origins: [] },
    locale: "es-AR",
    timezoneId: "America/Argentina/Buenos_Aires",
    viewport: { width: o.width, height: o.height },
    hasTouch: o.touch ?? o.width < 900,
    extraHTTPHeaders: { "x-forwarded-for": ppOwnIp() },
  });
  await blockExternal(ctx);
  return { ctx, page: await ctx.newPage() };
}

/**
 * El código que «llegó por mail»: el último que emitió el GoTrue falso para ese email (H-OTPP-2,
 * `GET /__e2e/otp?email=`). Se espera a que aparezca porque el pedido tiene un piso de tiempo (~1 s, PP-OTP) y la
 * pantalla «Revisá tu email» sale antes de que el server termine de emitir. `previous` = el código anterior del mismo
 * email (un reenvío tiene que traer otro). Nunca se imprime.
 */
export async function readPortalCode(request: APIRequestContext, email: string, previous: string | null = null): Promise<string> {
  let code: string | null = null;
  await expect
    .poll(
      async () => {
        const r = await request.get(`${E2E_AUTH_URL}/__e2e/otp?email=${encodeURIComponent(email)}`);
        code = r.ok() ? ((await r.json()) as { code: string }).code : null;
        return code !== null && code !== previous;
      },
      { timeout: 15_000, message: "el GoTrue falso no emitió el código (¿server sin E2E_PORTAL_AUTH_MODE=otp?)" }
    )
    .toBe(true);
  return code as unknown as string;
}

/**
 * Ingreso por código desde la pantalla en la que esté la página (`/portal` o `/portal?c=<slug>&n=…`): email → «Ingresar
 * con código» → código del «mail». Devuelve cuando la pantalla del código se fue (redirect con la sesión).
 */
export async function signInWithCode(page: Page, email: string): Promise<void> {
  await page.getByLabel("Tu email").fill(email);
  await page.getByRole("button", { name: "Ingresar con código" }).click();
  await expect(page.getByRole("heading", { name: "Revisá tu email" })).toBeVisible();
  // C-PP6: ni el email ni el código viajan en la URL.
  expect(page.url()).not.toContain(email);
  expect(page.url()).not.toContain(encodeURIComponent(email));
  const code = await readPortalCode(page.request, email);
  await page.getByLabel("Código").fill(code);
  await expect(page.getByRole("heading", { name: "Revisá tu email" })).toHaveCount(0, { timeout: 20_000 });
  expect(page.url()).not.toContain(code);
}

/** Incorporación (UI-AUTH): datos mínimos + Términos. Sale en la bienvenida. */
export async function completeOnboarding(page: Page, p: { firstName: string; lastName: string; dni: string; phone: string }): Promise<void> {
  await expect(page.getByRole("heading", { name: "Completá tus datos" })).toBeVisible();
  await page.getByLabel("Nombre").fill(p.firstName);
  await page.getByLabel("Apellido").fill(p.lastName);
  await page.getByLabel("DNI").fill(p.dni);
  await page.getByLabel("Celular").fill(p.phone);
  await page.getByRole("checkbox").check();
  await page.getByRole("button", { name: "Crear mi cuenta" }).click();
  await page.waitForURL(/\/portal\/bienvenida/);
}

/** Login con contraseña por el form real de /login (la misma cookie `sb-…` que deja el ingreso del portal). */
export async function signInWithPassword(page: Page, u: { email: string; password: string }, next = "/portal"): Promise<void> {
  await page.goto(`/login?next=${encodeURIComponent(next)}`);
  await page.getByLabel("Email").fill(u.email);
  await page.getByLabel("Contraseña", { exact: true }).fill(u.password);
  await page.getByRole("button", { name: "Ingresar" }).click();
  await page.waitForURL((url) => url.pathname.startsWith("/portal"));
}

/** Sin scroll horizontal (mobile primero, C-MB2): ancho del documento ≤ ancho de la ventana. */
export async function expectNoHorizontalScroll(page: Page): Promise<void> {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
}

// ── Datos ─────────────────────────────────────────────────────────────────────────────────────────────────────────

/** Días AR de 3 en adelante que no son domingo (agenda abierta, lejos de cualquier plazo de autogestión). */
export function weekdaysFrom(start: number, n: number): string[] {
  const out: string[] = [];
  for (let d = start; out.length < n && d < start + 40; d++) {
    const day = arDay(d);
    if (new Date(`${day}T12:00:00-03:00`).getUTCDay() !== 0) out.push(day);
  }
  return out;
}

export type PpClinic = EphemeralTenant & { name: string };

/** Consultorio propio de la factory (nunca seeds; si la corrida se corta lo barre `sweepOrphanTestTenants`). */
export async function createPpClinic(db: PrismaClient, name: string): Promise<PpClinic> {
  const t = await createEphemeralTenant(db);
  await db.tenant.update({ where: { id: t.tenantId }, data: { name } });
  return { ...t, name };
}

/** Ficha con ese email en el consultorio + un turno CONFIRMED (`hour` AR del `day`). Sin `userId`: la vincula el ingreso. */
export async function addPortalPatientWithBooking(
  db: PrismaClient,
  c: PpClinic,
  p: { firstName: string; lastName: string; email: string; day: string; hour: number; userId?: string }
): Promise<{ patientId: string; bookingId: string }> {
  const patient = await db.patient.create({
    data: {
      tenantId: c.tenantId,
      firstName: p.firstName,
      lastName: p.lastName,
      email: p.email,
      documentId: `DNI-${uniqueSuffix()}`,
      assignedPractitionerId: c.practitionerId,
      userId: p.userId ?? null,
    },
    select: { id: true },
  });
  const booking = await db.booking.create({
    data: {
      tenantId: c.tenantId,
      patientId: patient.id,
      practitionerId: c.practitionerId,
      serviceId: c.serviceId,
      scheduledFor: arAt(p.day, p.hour),
      durationMin: 45,
      status: "CONFIRMED",
      idempotencyKey: `e2e-pp-e2e-a-${patient.id}`,
    },
    select: { id: true },
  });
  return { patientId: patient.id, bookingId: booking.id };
}

type FileUser = { id: string; email: string; password: string; fullName: string };

function readUsers(): FileUser[] {
  try {
    return JSON.parse(readFileSync(E2E_USERS_FILE, "utf8")) as FileUser[];
  } catch {
    return [];
  }
}

/**
 * Cuenta del portal con contraseña (sin Membership), incorporación hecha, sumada al GoTrue falso (`users.json`, que el
 * server lee en cada request). Para lo que no depende del modo de ingreso (instalación).
 */
export async function createPortalPasswordUser(db: PrismaClient, firstName: string): Promise<FileUser> {
  const id = `test-user-ppe2ea-${uniqueSuffix()}`;
  const u: FileUser = { id, email: `${id}@test.local`, password: E2E_PASSWORD, fullName: `${firstName} Portal` };
  await db.userProfile.create({ data: { id, email: u.email, fullName: u.fullName } });
  await db.patientUserProfile.create({
    data: { userId: id, firstName, lastName: "Portal", termsVersion: LEGAL_VERSION, termsAcceptedAt: new Date() },
  });
  writeFileSync(E2E_USERS_FILE, JSON.stringify([...readUsers(), u], null, 2));
  return u;
}

/**
 * Limpieza: consultorios (fichas, turnos, pedidos) y después las cuentas por email (las que creó un código no están en
 * `users.json`; viven en la memoria del GoTrue falso y mueren con el server). Best-effort por cuenta: si una FK nueva
 * frena el borrado, la cuenta queda huérfana (sin consultorio) y no rompe la corrida.
 */
export async function cleanupPp(db: PrismaClient, clinics: Array<PpClinic | undefined>, emails: string[]): Promise<void> {
  for (const c of clinics) if (c && process.env.E2E_KEEP_DATA !== "1") await deleteTenantDeep(db, c.tenantId);
  const users = await db.userProfile.findMany({ where: { email: { in: emails } }, select: { id: true } });
  const ids = users.map((u) => u.id);
  if (ids.length) {
    await db.patient.updateMany({ where: { userId: { in: ids } }, data: { userId: null } }).catch(() => {});
    await db.userSecurityEvent.deleteMany({ where: { userId: { in: ids } } }).catch(() => {});
    await db.patientUserAddress.deleteMany({ where: { userId: { in: ids } } }).catch(() => {});
    await db.patientUserProfile.deleteMany({ where: { userId: { in: ids } } }).catch(() => {});
    await db.userPreferences.deleteMany({ where: { userId: { in: ids } } }).catch(() => {});
    await db.userProfile.deleteMany({ where: { id: { in: ids } } }).catch(() => {});
  }
  if (existsSync(E2E_USERS_FILE)) {
    const keep = readUsers().filter((u) => !emails.includes(u.email));
    writeFileSync(E2E_USERS_FILE, JSON.stringify(keep, null, 2));
  }
}
