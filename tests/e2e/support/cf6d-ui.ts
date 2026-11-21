import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { deflateSync } from "node:zlib";
import { test, type Browser, type BrowserContext, type Page } from "@playwright/test";
import type { PrismaClient } from "@prisma/client";
import { addPractitioner, addStaff, createEphemeralTenant, deleteTenantDeep, type EphemeralTenant } from "../../helpers/tenant-factory";
import { staffLogin } from "./aus";
import { INSTALL_GUIDE_KEY_E2E, ksUi, TIER_SUGGEST_KEY_E2E } from "./mb2";
import { UI_COOKIE, type UiPrefs } from "../../../lib/ui-tier";
import { blockExternal } from "./plans";
import { ppOwnIp } from "./pp-e2e-a";
import { E2E_BASE_URL, E2E_PASSWORD, E2E_STATE_DIR, E2E_USERS_FILE } from "./e2e-constants.mjs";

/**
 * CF6d · W4 (sesión QF-E2E-B) · piezas de `tests/e2e/cf6d-ui.spec.ts` (`[CF6D-E2E5..7]`): «Mi perfil» por rol a 390 y a
 * 1366 (C-QF-PRF + C-QF-GRD «Alcance real a 390 px») y las superficies públicas a 390 / 1366 (C-QF-PUB: sede `/<slug>` y
 * turnero `/c/<slug>/booking`, el `error.jpeg` del 18-nov).
 *
 * Consultorios PROPIOS de la factory (nunca seeds, nunca el del global-setup), borrados en el `afterAll` de cada describe;
 * si una corrida se corta, `sweepOrphanTestTenants` los barre a los 30' (slug `test-`). Datos 100 % sintéticos: los
 * nombres llevan «CF6D» (apellido, para que el «Sacar turno con <nombre>» siga leyendo un nombre de pila).
 *
 * Lo que se prueba va SIEMPRE por la UI (menú de cuenta, «Más», subir la foto, publicar el sitio); a la base solo va el
 * «estado anterior» (quién atiende, servicios, franjas).
 */
export type Cf6dUser = { id: string; email: string; password: string; fullName: string };

function readUsers(): Cf6dUser[] {
  try {
    return JSON.parse(readFileSync(E2E_USERS_FILE, "utf8")) as Cf6dUser[];
  } catch {
    return [];
  }
}

async function rename(db: PrismaClient, id: string, fullName: string): Promise<Cf6dUser> {
  const u = await db.userProfile.update({ where: { id }, data: { fullName }, select: { email: true } });
  return { id, email: u.email, password: E2E_PASSWORD, fullName };
}

/** Los usuarios del GoTrue falso se suman a `users.json` (lo lee en cada request) y se sacan al borrar. */
function addToUsersFile(users: Cf6dUser[]): void {
  writeFileSync(E2E_USERS_FILE, JSON.stringify([...readUsers(), ...users], null, 2));
}

function dropFromUsersFile(ids: string[]): void {
  if (existsSync(E2E_USERS_FILE)) writeFileSync(E2E_USERS_FILE, JSON.stringify(readUsers().filter((u) => !ids.includes(u.id)), null, 2));
  for (const id of ids) rmSync(resolve(E2E_STATE_DIR, `qa-session-${id}.json`), { force: true });
}

/** Lun a vie como el horario de TMP en `error.jpeg` («Lun 8 a 16 · Mar 9 a 14 y 17 a 20 · Mié y jue 9 a 20 · Vie 9 a 15»). */
const TMP_LIKE_HOURS: ReadonlyArray<{ dow: number; startMin: number; endMin: number }> = [
  { dow: 1, startMin: 8 * 60, endMin: 16 * 60 },
  { dow: 2, startMin: 9 * 60, endMin: 14 * 60 },
  { dow: 2, startMin: 17 * 60, endMin: 20 * 60 },
  { dow: 3, startMin: 9 * 60, endMin: 20 * 60 },
  { dow: 4, startMin: 9 * 60, endMin: 20 * 60 },
  { dow: 5, startMin: 9 * 60, endMin: 15 * 60 },
];

// ── «Mi perfil» ──────────────────────────────────────────────────────────────────────────────────────────────────

export type PerfilTenant = {
  tenantId: string;
  slug: string;
  /** Titular principal que NO atiende (`Membership.clinical = false`): sin «Mi agenda», el caso de TMP (§37.1 ítem 4). */
  owner: Cf6dUser;
  /** Profesional (PRACTITIONER, atiende): «Mi agenda» + «Mi perfil» con el switch y la matrícula. */
  pro: Cf6dUser & { practitionerId: string };
  /** Secretaria sin delegaciones: `/configuracion` abre en «Mi perfil» (QF-PRF-D3). */
  secretaria: Cf6dUser;
};

export const PERFIL_NAMES = { owner: "Olga Titular CF6D", pro: "Pablo Profesional CF6D", secretaria: "Sara Secretaria CF6D" } as const;

export async function createPerfilTenant(db: PrismaClient): Promise<PerfilTenant> {
  const t: EphemeralTenant = await createEphemeralTenant(db, { role: "OWNER", saasPlan: "CLINICA", vertical: "KINESIOLOGY" });
  await db.tenant.update({ where: { id: t.tenantId }, data: { name: "CF6D Perfil E2E" } });
  // Titular que no atiende: la fila `Practitioner` de la factory queda (como un Titular que dejó de atender desde
  // Usuarios, `setMemberClinical`), pero la membresía es no clínica.
  await db.membership.update({ where: { userId_tenantId: { userId: t.userId, tenantId: t.tenantId } }, data: { clinical: false } });
  const owner = await rename(db, t.userId, PERFIL_NAMES.owner);
  const p = await addPractitioner(db, t, "PRACTITIONER");
  const pro = { ...(await rename(db, p.userId, PERFIL_NAMES.pro)), practitionerId: p.practitionerId };
  const s = await addStaff(db, t, "ASSISTANT");
  const secretaria = await rename(db, s.userId, PERFIL_NAMES.secretaria);
  const location = await db.location.create({ data: { tenantId: t.tenantId, name: "Principal", isPrimary: true } });
  await db.practitionerSchedule.createMany({
    data: TMP_LIKE_HOURS.map((h) => ({ tenantId: t.tenantId, practitionerId: pro.practitionerId, locationId: location.id, ...h })),
  });
  await db.service.create({
    data: { tenantId: t.tenantId, practitionerId: pro.practitionerId, name: "Kinesiología CF6D", durationMin: 45, priceCents: 5000 },
  });
  addToUsersFile([owner, pro, secretaria]);
  return { tenantId: t.tenantId, slug: t.slug, owner, pro, secretaria };
}

export async function deletePerfilTenant(db: PrismaClient, fx: PerfilTenant | null): Promise<void> {
  if (!fx) return;
  if (process.env.E2E_KEEP_DATA !== "1") await deleteTenantDeep(db, fx.tenantId);
  dropFromUsersFile([fx.owner.id, fx.pro.id, fx.secretaria.id]);
}

// ── Sede y turnero ───────────────────────────────────────────────────────────────────────────────────────────────

export type SedePro = { practitionerId: string; fullName: string; specialty: string | null; services: string[] };

export type SedeTenant = {
  tenantId: string;
  slug: string;
  name: string;
  /** Titular que atiende (es uno de los 5 profesionales): publica el sitio y es el «Titular que atiende» de «Mi perfil». */
  owner: Cf6dUser & { practitionerId: string };
  /** Los 5 en el orden de la sede (`createdAt asc`): el primero con 5 servicios, el tercero sin especialidad ni matrícula. */
  pros: SedePro[];
};

/**
 * Nombre largo a propósito: en celular el nombre del header se corta con «…» y «Iniciar sesión» no baja de fila
 * (handoff QF-PUB → QF-E2E-B).
 */
export const SEDE_NAME = "CF6D Centro de Kinesiología y Rehabilitación Integral";

const SEDE_PROS: ReadonlyArray<{ fullName: string; specialty: string | null; license: string | null; services: string[] }> = [
  {
    fullName: "Ana Ríos CF6D",
    specialty: "Kinesiología",
    license: "12345",
    services: ["Kinesiología", "Rehabilitación postquirúrgica", "Kinesiología respiratoria", "Masoterapia", "Punción seca"],
  },
  { fullName: "Bruno Sosa CF6D", specialty: "Osteopatía", license: "23456", services: ["Osteopatía"] },
  { fullName: "Carla Díaz CF6D", specialty: null, license: null, services: ["Drenaje linfático"] },
  { fullName: "Diego Paz CF6D", specialty: "Kinesiología deportiva", license: "34567", services: ["Deportiva"] },
  { fullName: "Elena Vera CF6D", specialty: "Pilates terapéutico", license: "45678", services: ["Pilates"] },
];

/**
 * 5 profesionales (el Titular + 4), un servicio propio cada uno (el primero 5: «y 2 más» en la sede), las franjas de
 * TMP para todos, paleta de marca `tmp` y sin logo (monograma). El sitio NO se prende acá: lo publica el Titular por
 * Configuración › «Sitio web» (`publishSite`), porque esa action revalida el snapshot cacheado de la sede
 * (`CLINIC_SITES_TAG`, 10 min); con un UPDATE directo, en la suite completa la sede daba 404 si otra spec (cualquier
 * turnero: `/c/<slug>/booking` lee el mismo snapshot) lo había llenado antes.
 */
export async function createSedeTenant(db: PrismaClient): Promise<SedeTenant> {
  const t: EphemeralTenant = await createEphemeralTenant(db, { role: "OWNER", saasPlan: "CLINICA", vertical: "KINESIOLOGY" });
  await db.tenant.update({ where: { id: t.tenantId }, data: { name: SEDE_NAME, palette: "tmp", publicSlotStepMin: 30 } });
  const location = await db.location.create({ data: { tenantId: t.tenantId, name: "Principal", isPrimary: true } });
  const owner = { ...(await rename(db, t.userId, SEDE_PROS[0].fullName)), practitionerId: t.practitionerId };
  const ids = [t.practitionerId];
  const users: Cf6dUser[] = [owner];
  for (const spec of SEDE_PROS.slice(1)) {
    // `createdAt asc` decide el orden de la sede y del turnero: uno por vez, con 5 ms entre medio.
    await new Promise((ok) => setTimeout(ok, 5));
    const p = await addPractitioner(db, t, "PRACTITIONER");
    users.push(await rename(db, p.userId, spec.fullName));
    ids.push(p.practitionerId);
  }
  const pros: SedePro[] = [];
  for (const [i, spec] of SEDE_PROS.entries()) {
    const practitionerId = ids[i];
    await db.practitioner.update({ where: { id: practitionerId }, data: { specialty: spec.specialty, licenseNumber: spec.license } });
    if (i === 0) {
      // El «Consulta» de la factory pasa a ser el primero de los 5 del Titular.
      await db.service.update({ where: { id: t.serviceId }, data: { name: spec.services[0], durationMin: 45 } });
    }
    for (const name of i === 0 ? spec.services.slice(1) : spec.services) {
      await db.service.create({ data: { tenantId: t.tenantId, practitionerId, name, durationMin: 45, priceCents: 5000 } });
    }
    pros.push({ practitionerId, fullName: spec.fullName, specialty: spec.specialty, services: spec.services });
  }
  await db.practitionerSchedule.createMany({
    data: ids.flatMap((practitionerId) => TMP_LIKE_HOURS.map((h) => ({ tenantId: t.tenantId, practitionerId, locationId: location.id, ...h }))),
  });
  // GA C7-ZF ([CF6D-E2E6b]): desde la corrida 6 (M42, ADR-056) la sede tiene niveles y una SIN otorgamiento queda en Base,
  // que no muestra la grilla de profesionales: la spec daba 0 `article`. Lo que mide CF6d es la sede CLÁSICA de antes de
  // los niveles, que hoy es la de un consultorio con su otorgamiento LEGACY (el backfill de M42, D-GA-5; `template`
  // NULL). La app no crea LEGACY por código (`site-grants-internal.ts`): lo arma el fixture, como `ga-c6.ts`.
  await db.tenantSiteGrant.create({ data: { tenantId: t.tenantId, source: "LEGACY", note: "E2E CF6d: sede clásica" } });
  addToUsersFile(users.slice(0, 1));
  return { tenantId: t.tenantId, slug: t.slug, name: SEDE_NAME, owner, pros };
}

export async function deleteSedeTenant(db: PrismaClient, fx: SedeTenant | null): Promise<void> {
  if (!fx) return;
  if (process.env.E2E_KEEP_DATA !== "1") await deleteTenantDeep(db, fx.tenantId);
  dropFromUsersFile([fx.owner.id]);
}

// ── Contextos ────────────────────────────────────────────────────────────────────────────────────────────────────

export type Vp = { width: number; height: number };
export const VP_390: Vp = { width: 390, height: 844 };
export const VP_360: Vp = { width: 360, height: 740 };
export const VP_1366: Vp = { width: 1366, height: 768 };

/**
 * Marca como vistas la guía de instalación y la sugerencia de tablet (se abren solas a los 3 s / 5 s quietos y taparían
 * el «Más» o el botón «Subir foto»). Mismas claves que la app (`mb2.ts`).
 */
async function quiet(ctx: BrowserContext): Promise<void> {
  await ctx.addInitScript(
    ([a, b]) => {
      try {
        if (localStorage.getItem(a) === null) localStorage.setItem(a, "shown");
        localStorage.setItem(b, "1");
      } catch {
        /* sin storage: la guía podría abrirse; el assert que la choque lo dice */
      }
    },
    [INSTALL_GUIDE_KEY_E2E, TIER_SUGGEST_KEY_E2E] as const
  );
}

/**
 * Página del staff al ancho pedido con la sesión REAL: el login va UNA vez por el form de /login (`staffLogin`, IP propia
 * por el rate limit) y cada ancho abre un contexto nuevo con esa sesión; abajo de 1024 con touch e `isMobile` (la PWA:
 * barra inferior y «Más»).
 */
export async function staffPage(
  browser: Browser,
  u: Cf6dUser,
  vp: Vp,
  opts: { ui?: Partial<UiPrefs> } = {}
): Promise<{ ctx: BrowserContext; page: Page }> {
  const statePath = resolve(E2E_STATE_DIR, `qa-session-${u.id}.json`);
  if (!existsSync(statePath)) {
    const s = await staffLogin(browser, u);
    await s.ctx.close();
  }
  const mobile = vp.width < 1024;
  const ctx = await browser.newContext({
    baseURL: E2E_BASE_URL,
    storageState: statePath,
    locale: "es-AR",
    timezoneId: "America/Argentina/Buenos_Aires",
    viewport: vp,
    isMobile: mobile,
    hasTouch: mobile,
    deviceScaleFactor: mobile ? 2 : 1,
    extraHTTPHeaders: { "x-forwarded-for": ppOwnIp() },
  });
  await blockExternal(ctx);
  await quiet(ctx);
  // `ks_ui` ANTES del primer request (el SSR la lee): p. ej. `{ chrome: "topbar" }` para el menú de cuenta del topbar.
  if (opts.ui) await ctx.addCookies([{ name: UI_COOKIE, value: ksUi(opts.ui), url: E2E_BASE_URL }]);
  return { ctx, page: await ctx.newPage() };
}

/** Visitante anónimo de la sede o del turnero (sin cookies, IP propia, sin red externa). */
export async function publicPage(browser: Browser, vp: Vp): Promise<{ ctx: BrowserContext; page: Page }> {
  const mobile = vp.width < 1024;
  const ctx = await browser.newContext({
    baseURL: E2E_BASE_URL,
    storageState: { cookies: [], origins: [] },
    locale: "es-AR",
    timezoneId: "America/Argentina/Buenos_Aires",
    viewport: vp,
    isMobile: mobile,
    hasTouch: mobile,
    deviceScaleFactor: mobile ? 2 : 1,
    extraHTTPHeaders: { "x-forwarded-for": ppOwnIp() },
  });
  await blockExternal(ctx);
  return { ctx, page: await ctx.newPage() };
}

/** Navega y espera a que la pantalla quede quieta (hidratación, fuentes). */
export async function settle(page: Page, path: string): Promise<void> {
  await page.goto(path, { waitUntil: "load" });
  if (/\/login/.test(new URL(page.url()).pathname)) throw new Error(`${path}: la sesión venció (cayó en /login)`);
  await page.waitForLoadState("networkidle", { timeout: 8_000 }).catch(() => {});
  await page.evaluate(() => document.fonts?.ready).catch(() => {});
  await page.waitForTimeout(400);
}

/** Sin scroll horizontal del documento (C-QF-PUB): `scrollWidth === clientWidth`. */
export async function horizontalOverflow(page: Page): Promise<number> {
  return page.evaluate(() => {
    const se = document.scrollingElement ?? document.documentElement;
    return se.scrollWidth - se.clientWidth;
  });
}

/**
 * Captura para el orquestador y ZB: al directorio del test (`PW_OUTPUT_DIR`) y, si está, a `CF6D_SHOTS_DIR` con el
 * nombre claro (`sede-390.png`…). También como adjunto del reporte.
 */
export async function shot(page: Page, name: string, opts: { fullPage?: boolean } = {}): Promise<void> {
  const file = test.info().outputPath(`${name}.png`);
  const buf = await page.screenshot({ path: file, fullPage: opts.fullPage ?? false, animations: "disabled" });
  await test.info().attach(name, { body: buf, contentType: "image/png" });
  const extra = process.env.CF6D_SHOTS_DIR;
  if (extra) {
    mkdirSync(extra, { recursive: true });
    writeFileSync(resolve(extra, `${name}.png`), buf);
  }
}

/** Un número medido: anotación del test y stdout con prefijo fijo (lo levanta el orquestador del `list`). */
export function measured(description: string): void {
  test.info().annotations.push({ type: "cf6d-medida", description });
  console.log(`[cf6d-medida] ${description}`);
}

/**
 * PNG RGB sólido de `size`×`size` (sin dependencias). Mismo molde que `pngOf` de `cf5-guardado.spec.ts`: una imagen
 * chica de fixture para «Subir foto» (`preparePhotoUpload` la recorta al cuadrado y la re-codifica en el navegador).
 */
export function solidPng(size: number, rgb: [number, number, number]): Buffer {
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (buf: Buffer) => {
    let c = 0xffffffff;
    for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type, "ascii"), data]);
    const c = Buffer.alloc(4);
    c.writeUInt32BE(crc(td));
    return Buffer.concat([len, td, c]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const row = Buffer.concat([Buffer.from([0]), Buffer.concat(Array.from({ length: size }, () => Buffer.from(rgb)))]);
  const raw = Buffer.concat(Array.from({ length: size }, () => row));
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}
