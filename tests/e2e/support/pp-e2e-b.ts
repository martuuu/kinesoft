import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, type Browser, type BrowserContext, type Page } from "@playwright/test";
import type { PrismaClient } from "@prisma/client";
import { ownerClient } from "../../helpers/tenant-factory";
import { blockExternal } from "./plans";
import { E2E_AUTH_URL, E2E_BASE_URL, E2E_STATE_DIR, E2E_USERS_FILE } from "./e2e-constants.mjs";

/**
 * [PP-E2E-b] (W5, plan §33 §11.4) · helpers de las specs `pp-e2e-b-*.spec.ts`: la plata del portal de punta a punta
 * contra el server de la suite (GoTrue falso, Mercado Pago FALSO del mismo proceso, Docker local). Nada contra prod,
 * nada de seeds: cada spec arma su consultorio con la factory de la integración (`support/cf.ts`) y lo borra.
 *
 * Por qué helpers propios y no los de `pp-ui-pay` / `pp-ui-cli`: esas specs los tienen adentro (no exportados) y son de
 * otras sesiones. Lo que se repite acá (vendedor del simulador por la UI, contexto con IP propia, login del portal) es
 * el mismo molde.
 */

type User = { id: string; email: string; password: string; fullName: string };

/** «Vendedor de prueba 2» del simulador: el 1 lo fuerzan `mp-connect`/`turnero-cobro`; el 2 lo comparten las de PP. */
export const PP_E2E_B_SELLER = "Vendedor de prueba 2";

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

/** Suma un usuario al GoTrue falso (lo lee en CADA request, `start-server.mjs`). */
export function addFakeUser(u: User): void {
  writeFileSync(E2E_USERS_FILE, JSON.stringify([...readUsers().filter((x) => x.id !== u.id), u], null, 2));
}

/** Lo saca del GoTrue falso y borra su sesión guardada (`loginAs`). */
export function removeFakeUser(id: string): void {
  if (existsSync(E2E_USERS_FILE)) writeFileSync(E2E_USERS_FILE, JSON.stringify(readUsers().filter((u) => u.id !== id), null, 2));
  rmSync(resolve(E2E_STATE_DIR, `qa-session-${id}.json`), { force: true });
}

/**
 * IP propia por contexto (rango privado, nunca una IP real). Los límites del turnero (`pub:submit` 5 cada 5' por IP), del
 * login (10/min) y del código del portal (10/h por IP) viven en la memoria del ÚNICO server de la suite: sin esto, las
 * reservas y los ingresos de otras specs de la corrida completa nos dejaban en `rate_limited` (fila 155 de PP).
 */
let ipSeq = 0;
export function e2eIp(block: number): string {
  ipSeq += 1;
  return `10.${block}.${(process.pid % 250) + 1}.${(ipSeq % 250) + 1}`;
}

/** Contexto anónimo a 390 (superficies públicas: turnero, gestión del invitado, portal). */
export async function phoneContext(browser: Browser, ip: string): Promise<{ ctx: BrowserContext; page: Page }> {
  const ctx = await browser.newContext({
    baseURL: E2E_BASE_URL,
    storageState: { cookies: [], origins: [] },
    locale: "es-AR",
    timezoneId: "America/Argentina/Buenos_Aires",
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    extraHTTPHeaders: { "x-forwarded-for": ip },
  });
  await blockExternal(ctx);
  return { ctx, page: await ctx.newPage() };
}

/** Ingreso al portal con contraseña por el form real de /login (la misma cookie `sb-…` que deja el código). */
export async function portalPasswordLogin(browser: Browser, u: User, ip: string): Promise<{ ctx: BrowserContext; page: Page }> {
  const { ctx, page } = await phoneContext(browser, ip);
  await page.goto("/login?next=/portal");
  await page.getByLabel("Email").fill(u.email);
  await page.getByLabel("Contraseña", { exact: true }).fill(u.password);
  await page.getByRole("button", { name: "Ingresar" }).click();
  await page.waitForURL((url) => url.pathname.startsWith("/portal"));
  return { ctx, page };
}

/** El código que «llegó por mail» (`GET /__e2e/otp` del GoTrue falso). Nunca se imprime ni va a un mensaje de error. */
export async function readPortalCode(page: Page, email: string): Promise<string> {
  const r = await page.request.get(`${E2E_AUTH_URL}/__e2e/otp?email=${encodeURIComponent(email)}`);
  expect(r.ok(), "el GoTrue falso no emitió un código para ese email").toBe(true);
  return ((await r.json()) as { code: string }).code;
}

/**
 * Conecta la cuenta de Mercado Pago del profesional con el vendedor del simulador por la UI del staff (el store del
 * simulador vive en el proceso del server: una credencial sellada desde acá no la conocería). Si ya está, nada.
 */
export async function connectSellerViaUi(page: Page, o: { tenantId: string; practitionerId: string }): Promise<void> {
  const active = await withDb((db) =>
    db.mpAccount.findFirst({ where: { tenantId: o.tenantId, practitionerId: o.practitionerId, status: "ACTIVE" }, select: { id: true } })
  );
  if (active) return;
  await page.goto("/configuracion?tab=mercado-pago");
  const panel = page.locator("[data-my-mp-panel]");
  await panel.getByRole("button", { name: "Conectar Mercado Pago" }).click();
  await page.waitForURL(/\/api\/mp\/fake\/authorization/);
  await page.getByRole("button", { name: `Autorizar como ${PP_E2E_B_SELLER}` }).click();
  await page.waitForURL(/\/configuracion/);
  await expect(page.getByText("Listo: tu Mercado Pago quedó conectado.")).toBeVisible();
}

/** «$ 1.234,56» → 123456 (montos leídos de la UI). */
export function centsOf(text: string): number {
  const [ent, dec = ""] = text.replace(/[^\d,]/g, "").split(",");
  return Number(ent || "0") * 100 + Number((dec + "00").slice(0, 2));
}
