import { readFileSync, writeFileSync } from "node:fs";
import { expect, type Browser, type BrowserContext, type Page } from "@playwright/test";
import type { PrismaClient, SaasPlan } from "@prisma/client";
import { createEphemeralTenant, deleteTenantDeep, ownerClient, uniqueSuffix, type EphemeralTenant } from "../../helpers/tenant-factory";
import { freshContext, submitLogin } from "./pv";
import { E2E_PASSWORD, E2E_USERS_FILE } from "./e2e-constants.mjs";

/**
 * GA · corrida 6 · W3 (sesión C6-E2E) · piezas de `tests/e2e/ga-ofe.spec.ts` (`[GA-OFE-E2E*]`) y `tests/e2e/ga-sit.spec.ts`
 * (`[GA-SIT-E2E*]`), contra el server de la suite (GoTrue falso, Docker local). NUNCA prod, nunca seeds.
 *
 * - Consultorios: los de la factory (`createEphemeralTenant`), con nombre «SitE2E …» (sintético) y el sitio armado en la
 *   base (Tenant.siteEnabled, `TenantSite`, `TenantSiteGrant`): la base solo arma el «estado anterior»; lo que se prueba
 *   (otorgar, guardar, ocultar) va por la UI. Los borra `deleteTenantDeep` en el `afterAll` (los otorgamientos son
 *   RESTRICT: se borran antes, con el canal owner, que es el único que puede).
 * - Oferta: `SaasOfferConfig` y `SaasPlanConfig.trialDays` son GLOBALES. Se fotografían antes y se restauran después;
 *   las filas de historial que dejó la corrida (`SaasOfferChange`, solo inserción por trigger) se borran con
 *   `session_replication_role = replica` (owner local, superusuario del Docker). Si el rol no puede, quedan en el
 *   historial LOCAL con el id del superadmin efímero (se avisa por consola, no rompe).
 */

export type FileUser = { id: string; email: string; password: string; fullName: string };

export function withDb<T>(fn: (db: PrismaClient) => Promise<T>): Promise<T> {
  const db = ownerClient();
  return fn(db).finally(() => db.$disconnect());
}

function readUsers(): FileUser[] {
  try {
    return JSON.parse(readFileSync(E2E_USERS_FILE, "utf8")) as FileUser[];
  } catch {
    return [];
  }
}

/** Día AR `YYYY-MM-DD` corrido `add` días (el host puede estar en cualquier TZ). */
export function arDayKey(add = 0): string {
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Argentina/Buenos_Aires" }).format(new Date());
  const d = new Date(`${today}T12:00:00.000Z`);
  d.setUTCDate(d.getUTCDate() + add);
  return d.toISOString().slice(0, 10);
}

// ── Consultorios con sitio ─────────────────────────────────────────────────────────────────────────────────────────

export type SiteClinic = EphemeralTenant & { name: string; owner: FileUser };

export type SiteClinicOpts = {
  tag: string;
  saasPlan?: SaasPlan;
  baseLayout?: "CENTERED" | "SPLIT";
  /** undefined = sin fila `TenantSite` (nunca configuró nada). null = diseño clásico. */
  template?: "PRECISA" | null;
  grant?: "LEGACY" | "PLATFORM" | "PURCHASE" | "ANNUAL_BONUS";
  subscriptionStatus?: "ACTIVE" | "CANCELLED";
  tagline?: string;
};

export async function createSiteClinic(db: PrismaClient, o: SiteClinicOpts): Promise<SiteClinic> {
  const t = await createEphemeralTenant(db, { role: "OWNER", saasPlan: o.saasPlan ?? "CONSULTORIO" });
  const name = `SitE2E ${o.tag} ${uniqueSuffix().slice(-5)}`;
  await db.tenant.update({
    where: { id: t.tenantId },
    data: {
      name,
      siteEnabled: true,
      siteEnabledAt: new Date(),
      siteTagline: o.tagline ?? "Kinesiología de prueba E2E",
      publicDescription: "Consultorio ficticio de la suite E2E. Atendemos con turno.",
      ...(o.subscriptionStatus ? { subscriptionStatus: o.subscriptionStatus, subscriptionStatusChangedAt: new Date() } : {}),
    },
  });
  await db.location.create({ data: { tenantId: t.tenantId, name: "Principal", isPrimary: true, address: "Calle Falsa 123" } });
  if (o.template !== undefined || o.baseLayout) {
    await db.tenantSite.create({
      data: { tenantId: t.tenantId, baseLayout: o.baseLayout ?? "SPLIT", template: o.template === undefined ? null : o.template },
    });
  }
  if (o.grant) {
    await db.tenantSiteGrant.create({
      data: { tenantId: t.tenantId, source: o.grant, amountCents: o.grant === "PURCHASE" ? 14_900_000 : null, note: "E2E" },
    });
  }
  const p = await db.userProfile.findUniqueOrThrow({ where: { id: t.userId }, select: { email: true, fullName: true } });
  const owner: FileUser = { id: t.userId, email: p.email, password: E2E_PASSWORD, fullName: p.fullName ?? "SitE2E" };
  writeFileSync(E2E_USERS_FILE, JSON.stringify([...readUsers().filter((u) => u.id !== owner.id), owner], null, 2));
  return { ...t, name, owner };
}

export async function deleteSiteClinics(db: PrismaClient, clinics: Array<SiteClinic | undefined>): Promise<void> {
  for (const c of clinics) {
    if (!c) continue;
    await db.tenantSiteGrant.deleteMany({ where: { tenantId: c.tenantId } }).catch(() => {});
    await deleteTenantDeep(db, c.tenantId).catch((e) => console.warn(`ga-c6: no se pudo borrar ${c.tenantId}: ${String(e)}`));
  }
  const ids = new Set(clinics.filter(Boolean).map((c) => c!.owner.id));
  writeFileSync(E2E_USERS_FILE, JSON.stringify(readUsers().filter((u) => !ids.has(u.id)), null, 2));
}

/** Contexto logueado como el Titular de `c` (form real de /login), en `probe`. */
export async function ownerLogin(browser: Browser, c: SiteClinic, probe: string, width = 1366): Promise<{ ctx: BrowserContext; page: Page }> {
  const ctx = await freshContext(browser);
  const page = await ctx.newPage();
  if (width !== 1366) await page.setViewportSize({ width, height: width < 900 ? 844 : 900 });
  await page.goto(`/login?next=${encodeURIComponent(probe)}`);
  await submitLogin(page, c.owner, { next: probe });
  await page.goto(probe);
  return { ctx, page };
}

/** El diseño que pintó la sede (`data-site-design` de `SiteShell`; el clásico no lo lleva y tiene `data-surface="sede"`). */
export async function siteDesignOf(page: Page): Promise<string> {
  const shell = page.locator("[data-site-design]");
  if ((await shell.count()) > 0) return (await shell.first().getAttribute("data-site-design")) ?? "";
  if ((await page.locator('[data-surface="sede"]').count()) > 0) return "clasica";
  return "";
}

/**
 * Configuración › «Sitio web»: cambia la Frase y guarda. Toda escritura de ese panel revalida `CLINIC_SITES_TAG`
 * (`lib/clinic-site-settings.ts:456`): sirve también para que la sede vuelva a leer la base después de que el spec
 * cambió algo directo en ella (plan, suscripción), igual que lo haría el cron con su etapa `site_tier`.
 */
export async function saveTagline(page: Page, tagline: string): Promise<void> {
  await page.goto("/configuracion?tab=sitio-web");
  const field = page.getByLabel("Frase", { exact: true });
  await expect(field).toBeVisible();
  await field.fill(tagline);
  await page.getByRole("button", { name: "Guardar", exact: true }).first().click();
  await expect(page.getByText("Sin cambios").or(page.getByText(/Guardado/)).first()).toBeVisible();
}

// ── Oferta (global) ────────────────────────────────────────────────────────────────────────────────────────────────

export type OfferSnapshot = {
  config: Record<string, unknown> | null;
  trial: Array<{ plan: SaasPlan; trialDays: number }>;
  startedAt: Date;
};

export async function snapshotOffer(db: PrismaClient): Promise<OfferSnapshot> {
  const config = (await db.saasOfferConfig.findUnique({ where: { id: "default" } })) as Record<string, unknown> | null;
  const trial = await db.saasPlanConfig.findMany({ select: { plan: true, trialDays: true } });
  return { config, trial, startedAt: new Date() };
}

/** Restaura la fila vigente, los días de prueba y borra el historial que dejó `createdById` (ver cabecera). */
export async function restoreOffer(db: PrismaClient, snap: OfferSnapshot, createdById: string | null): Promise<void> {
  if (snap.config) {
    const { id: _id, updatedAt: _u, ...rest } = snap.config as Record<string, unknown> & { id: string; updatedAt: Date };
    await db.saasOfferConfig.update({ where: { id: "default" }, data: rest as never });
  }
  for (const t of snap.trial) await db.saasPlanConfig.update({ where: { plan: t.plan }, data: { trialDays: t.trialDays } });
  if (!createdById) return;
  try {
    await db.$transaction([
      db.$executeRawUnsafe("SET LOCAL session_replication_role = replica"),
      db.$executeRaw`DELETE FROM "SaasOfferChange" WHERE "createdById" = ${createdById}`,
    ]);
  } catch (e) {
    console.warn(`ga-c6: el historial de la oferta de la corrida quedó en la base local (${String(e).slice(0, 120)})`);
  }
}

/**
 * «Pasa un día»: corre `effectiveFrom` de los pendientes de `createdById` al pasado (el trigger de solo inserción no deja
 * tocar la fila: va con `session_replication_role = replica`). Equivale a correr el cron con el reloj de mañana.
 */
export async function moveOfferChangesToPast(db: PrismaClient, createdById: string): Promise<number> {
  const r = await db.$transaction([
    db.$executeRawUnsafe("SET LOCAL session_replication_role = replica"),
    db.$executeRaw`UPDATE "SaasOfferChange" SET "effectiveFrom" = now() - interval '1 minute' WHERE "createdById" = ${createdById} AND "appliedAt" IS NULL`,
  ]);
  return r[1] as number;
}

// ── Superadmin: un solo login por spec ─────────────────────────────────────────────────────────────────────────────

/**
 * `platformLogin` (support/arc.ts) gasta SIEMPRE el primer código de recuperación, que es de un solo uso: el segundo
 * login del mismo superadmin se queda en `/verificar-acceso` (medido en la primera corrida). Acá se loguea una vez y se
 * reusa la sesión (con la cookie de step-up de 10 minutos) en los tests siguientes.
 */
const platformStates = new Map<string, Awaited<ReturnType<BrowserContext["storageState"]>>>();
export async function platformSession(
  browser: Browser,
  sa: FileUser,
  probe: string,
  login: (b: Browser, u: FileUser, p: string) => Promise<{ ctx: BrowserContext; page: Page }>
): Promise<{ ctx: BrowserContext; page: Page }> {
  const state = platformStates.get(sa.id);
  if (!state) {
    const r = await login(browser, sa, probe);
    platformStates.set(sa.id, await r.ctx.storageState());
    return r;
  }
  const ctx = await browser.newContext({
    baseURL: test_baseURL(),
    storageState: state,
    locale: "es-AR",
    timezoneId: "America/Argentina/Buenos_Aires",
    viewport: { width: 1366, height: 768 },
    extraHTTPHeaders: { "x-forwarded-for": `10.33.${(process.pid % 250) + 1}.${(platformStates.size % 250) + 1}` },
  });
  const page = await ctx.newPage();
  await page.goto(probe);
  return { ctx, page };
}
function test_baseURL(): string {
  return `http://localhost:${process.env.E2E_PORT ?? 3300}`;
}
