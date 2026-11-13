import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, type Browser, type BrowserContext, type Page, type Route } from "@playwright/test";
import type { PrismaClient, SaasPlan, TenantVertical } from "@prisma/client";
import { addPractitioner, addStaff, createEphemeralTenant, deleteTenantDeep, type EphemeralTenant } from "../../helpers/tenant-factory";
import { DRAPP_HEADER, generateSynthImport, type DrappRaw } from "../../fixtures/patient-import/synth";
import { arAt, arDay } from "./cf";
import { E2E_PASSWORD, E2E_STATE_DIR, E2E_USERS_FILE } from "./e2e-constants.mjs";
import { isServerActionRequest } from "./hold-action";
import { loginAs } from "./plans";

/**
 * BC1 · IMP-E2E (W4) · consultorios propios de `imp-importar.spec.ts` y `rep-reportes.spec.ts`, con la MISMA factory
 * que la integración (nunca seeds), igual que `support/cf2.ts`. Cada describe lo arma en su `beforeAll` y lo borra en su
 * `afterAll`: no toca el global-setup ni el consultorio de siempre (Individual, sin Secretaria ni co-titular). Si una
 * corrida se corta, `sweepOrphanTestTenants` lo barre a los 30' (slug `test-`).
 *
 * Datos 100% sintéticos: el archivo grande sale de `tests/fixtures/patient-import/synth.ts` y los chicos se arman acá
 * con nombres inventados y DNI fuera del rango del sintético (nunca `.docs/*.csv`).
 */
export type ImpUser = { id: string; email: string; password: string; fullName: string };
export type ImpRole = "coOwner" | "admin" | "pro" | "assistant";

export type ImpTenant = {
  tenantId: string;
  slug: string;
  locationId: string;
  serviceId: string;
  owner: ImpUser & { practitionerId: string };
  /** Profesional con `grantCoOwner` (CF3b): importa como el Titular. */
  coOwner: (ImpUser & { practitionerId: string }) | null;
  /** Administrador/a (sin agenda) CON «Configuración»: `tenant.sensitive` pero no `account.export` (IMP-UP-1). */
  admin: ImpUser | null;
  pro: (ImpUser & { practitionerId: string }) | null;
  assistant: ImpUser | null;
};

export const IMP_OWNER_NAME = "Inés Titular";
const NAMES: Record<ImpRole, string> = {
  coOwner: "Carlos Cotitular",
  admin: "Ada Administradora",
  pro: "Pablo Profesional",
  assistant: "Sara Secretaria",
};

function readUsers(): ImpUser[] {
  try {
    return JSON.parse(readFileSync(E2E_USERS_FILE, "utf8")) as ImpUser[];
  } catch {
    return [];
  }
}

async function named(db: PrismaClient, id: string, fullName: string): Promise<ImpUser> {
  const u = await db.userProfile.update({ where: { id }, data: { fullName }, select: { email: true } });
  return { id, email: u.email, password: E2E_PASSWORD, fullName };
}

export async function createImpTenant(
  db: PrismaClient,
  opts: { saasPlan: SaasPlan; vertical: TenantVertical; roles: readonly ImpRole[] }
): Promise<ImpTenant> {
  const t: EphemeralTenant = await createEphemeralTenant(db, { role: "OWNER", saasPlan: opts.saasPlan, vertical: opts.vertical });
  const location = await db.location.create({ data: { tenantId: t.tenantId, name: "Principal", isPrimary: true } });
  const owner = { ...(await named(db, t.userId, IMP_OWNER_NAME)), practitionerId: t.practitionerId };
  const practitionerIds = [t.practitionerId];

  let coOwner: ImpTenant["coOwner"] = null;
  if (opts.roles.includes("coOwner")) {
    const c = await addPractitioner(db, t, "PRACTITIONER");
    // CF3b (M23): co-titular = PROFESIONAL con `grantCoOwner` (CHECK Membership_coOwner_role_check).
    await db.membership.updateMany({ where: { tenantId: t.tenantId, userId: c.userId }, data: { grantCoOwner: true } });
    coOwner = { ...(await named(db, c.userId, NAMES.coOwner)), practitionerId: c.practitionerId };
    practitionerIds.push(c.practitionerId);
  }
  let admin: ImpTenant["admin"] = null;
  if (opts.roles.includes("admin")) {
    const a = await addStaff(db, t, "ADMIN", { grantSettings: true, grantBilling: true });
    admin = await named(db, a.userId, NAMES.admin);
  }
  let pro: ImpTenant["pro"] = null;
  if (opts.roles.includes("pro")) {
    const p = await addPractitioner(db, t, "PRACTITIONER");
    pro = { ...(await named(db, p.userId, NAMES.pro)), practitionerId: p.practitionerId };
    practitionerIds.push(p.practitionerId);
  }
  let assistant: ImpTenant["assistant"] = null;
  if (opts.roles.includes("assistant")) {
    const s = await addStaff(db, t, "ASSISTANT");
    assistant = await named(db, s.userId, NAMES.assistant);
  }

  // Franjas de 08:00 a 19:00 los 7 días (como el global-setup): la agenda tiene horario para el turno del escenario 8
  // y para el turno que deja un paciente «con turnos» al deshacer.
  await db.practitionerSchedule.createMany({
    data: practitionerIds.flatMap((practitionerId) =>
      [0, 1, 2, 3, 4, 5, 6].map((dow) => ({ tenantId: t.tenantId, practitionerId, locationId: location.id, dow, startMin: 8 * 60, endMin: 19 * 60 }))
    ),
  });

  const fx: ImpTenant = { tenantId: t.tenantId, slug: t.slug, locationId: location.id, serviceId: t.serviceId, owner, coOwner, admin, pro, assistant };
  writeFileSync(E2E_USERS_FILE, JSON.stringify([...readUsers(), ...impUsers(fx)], null, 2));
  return fx;
}

export function impUsers(fx: ImpTenant): ImpUser[] {
  return [fx.owner, fx.coOwner, fx.admin, fx.pro, fx.assistant].filter((u): u is ImpUser => u !== null);
}

export async function deleteImpTenant(db: PrismaClient, fx: ImpTenant | null): Promise<void> {
  if (!fx) return;
  if (process.env.E2E_KEEP_DATA !== "1") await deleteTenantDeep(db, fx.tenantId);
  const ids = new Set(impUsers(fx).map((u) => u.id));
  if (existsSync(E2E_USERS_FILE)) writeFileSync(E2E_USERS_FILE, JSON.stringify(readUsers().filter((u) => !ids.has(u.id)), null, 2));
  for (const id of ids) rmSync(resolve(E2E_STATE_DIR, `qa-session-${id}.json`), { force: true });
}

/**
 * `loginAs` (form real de /login, sesión guardada por usuario y corrida) con UN reintento si el rate limit del login
 * (10/min por IP, `lib/rate-limit.ts`) lo frena: estos specs loguean hasta 7 usuarios propios seguidos y, en la suite
 * entera, se suman a los de `plans-matrix`/`cf2-*`/`mb2-*`.
 */
export async function impLogin(browser: Browser, u: ImpUser): Promise<{ ctx: BrowserContext; page: Page }> {
  try {
    return await loginAs(browser, u);
  } catch (e) {
    if (!/rate_limited|login de/.test(String(e))) throw e;
    await new Promise((r) => setTimeout(r, 61_000));
    return loginAs(browser, u);
  }
}

// ── Archivos sintéticos ─────────────────────────────────────────────────────────────────────────────────────────────

const cell = (v: string) => (/[",\n\r]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);

/** CSV con el encabezado de drapp (la fuente se detecta por el encabezado): lo que no se pasa va vacío. */
export function drappCsv(rows: Partial<DrappRaw>[]): string {
  const lines = [DRAPP_HEADER.join(",")];
  for (const r of rows) lines.push(DRAPP_HEADER.map((h) => cell(h === "country" ? "AR" : (r[h] ?? ""))).join(","));
  return lines.join("\n") + "\n";
}

let synthDnis: Set<string> | null = null;
/** DNI (8 dígitos) que no están en el archivo sintético grande: un archivo chico nunca «completa vacíos» de aquel. */
export function freshDnis(n: number): string[] {
  synthDnis ??= new Set(generateSynthImport().normalized.map((r) => r.documentId).filter((d): d is string => !!d));
  const out: string[] = [];
  let x = 60_000_000 + Math.floor(Math.random() * 30_000_000);
  while (out.length < n) {
    const d = String(x++);
    if (!synthDnis.has(d)) out.push(d);
  }
  return out;
}

/** «Aab», «Aac»…: apellidos inventados sin dígitos (el nombre con números sale como aviso de formato). */
export function alphaTag(i: number): string {
  const a = "abcdefghijklmnopqrstuvwxyz";
  let s = "";
  let n = i;
  do {
    s = a[n % 26] + s;
    n = Math.floor(n / 26);
  } while (n > 0);
  return "Ab" + s.padStart(3, "a");
}

const FIRST = ["Ana", "Bruno", "Celia", "Dario", "Elsa", "Fabio", "Gala", "Hugo", "Irma", "Joel"];

/** `n` pacientes NUEVOS sintéticos (DNI propio, nombre único por fila), con el apellido marcado por `tag`. */
export function syntheticPatients(n: number, tag: string): Partial<DrappRaw>[] {
  const dnis = freshDnis(n);
  return dnis.map((dni, i) => ({
    firstName: FIRST[i % FIRST.length],
    lastName: `${tag} ${alphaTag(i)}`,
    identification: dni,
    dob: "1980-05-17",
    phones: `+54911${String(40000000 + i)}`,
    id: `${tag.toLowerCase()}-${i}`,
  }));
}

export function csvFile(name: string, text: string): { name: string; mimeType: string; buffer: Buffer } {
  return { name, mimeType: "text/csv", buffer: Buffer.from(text, "utf8") };
}

export const UPLOAD_LABEL = "Archivo de pacientes (CSV o Excel)";

/** Sube un archivo desde `/pacientes/importar` y devuelve el id del lote (la URL lleva solo el id opaco). */
export async function uploadImport(page: Page, file: ReturnType<typeof csvFile>, opts: { expectPreview?: boolean } = {}): Promise<string | null> {
  await page.goto("/pacientes/importar");
  await page.getByLabel(UPLOAD_LABEL).setInputFiles(file);
  if (opts.expectPreview === false) return null;
  await page.waitForURL(/\/pacientes\/importar\/[^/?]+/, { timeout: 90_000 });
  return new URL(page.url()).pathname.split("/").pop() ?? null;
}

/**
 * Corta el loop del cliente a mitad: deja pasar `pass` server actions y ABORTA la siguiente antes de que llegue al
 * server (como si se cerrara la pestaña o se cayera la red en ese instante). Determinístico: sin esto, «recargar a
 * mitad» dependía de ganarle a un tramo de ~300 ms.
 */
export async function cutAfterActions(page: Page, pass: number): Promise<{ cut: Promise<void>; dispose: () => Promise<void> }> {
  let seen = 0;
  let done = false;
  let resolveCut!: () => void;
  const cut = new Promise<void>((r) => (resolveCut = r));
  const handler = async (route: Route) => {
    const req = route.request();
    if (done || !isServerActionRequest(req)) return route.fallback();
    seen++;
    if (seen <= pass) return route.fallback();
    done = true;
    await route.abort("internetdisconnected");
    resolveCut();
  };
  await page.route("**/*", handler);
  return { cut, dispose: () => page.unroute("**/*", handler) };
}

/** Un turno de mañana a las `hh` (AR) del Titular, escrito directo en la base (no es lo que se prueba). */
export async function addBookingFor(db: PrismaClient, fx: ImpTenant, patientId: string, hh: number): Promise<string> {
  const b = await db.booking.create({
    data: {
      tenantId: fx.tenantId,
      patientId,
      practitionerId: fx.owner.practitionerId,
      serviceId: fx.serviceId,
      locationId: fx.locationId,
      scheduledFor: arAt(arDay(1), hh),
      durationMin: 45,
      status: "CONFIRMED",
      idempotencyKey: `e2e-imp-${patientId}-${hh}`,
    },
    select: { id: true },
  });
  return b.id;
}

/** El diálogo de `useConfirm` (nombre = título) y su botón de confirmar. */
export async function confirmDialog(page: Page, title: string, cta: string): Promise<void> {
  const dlg = page.getByRole("dialog", { name: title });
  await expect(dlg).toBeVisible();
  await dlg.getByRole("button", { name: cta, exact: true }).click();
  await expect(dlg).toBeHidden();
}
