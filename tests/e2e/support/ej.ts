import { createHash } from "node:crypto";
import { deflateSync } from "node:zlib";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, BrowserContext, Page } from "@playwright/test";
import type { PrismaClient } from "@prisma/client";
import { uniqueSuffix } from "../../helpers/tenant-factory";
import { LEGAL_VERSION } from "../../../lib/legal";
import { createCfTenant, deleteCfTenant, type CfTenant } from "./cf";
import { blockExternal } from "./plans";
import { ppOwnIp } from "./pp-e2e-a";
import { E2E_AUTH_URL, E2E_BASE_URL, E2E_PASSWORD, E2E_STATE_DIR, E2E_USERS_FILE } from "./e2e-constants.mjs";

/**
 * F1 EJ-E2E (W3) · piezas de `tests/e2e/ej-ejercicios.spec.ts`: consultorio propio (factory, nunca seeds), paciente con
 * cuenta del portal, imágenes SINTÉTICAS (generadas acá: ningún archivo real de pacientes ni fotos de nadie) y
 * contextos anónimos con IP propia para el link público `/e/<code>`.
 *
 * Storage en el E2E (`tests/e2e/support/start-server.mjs`): el fake guarda y devuelve los bytes (POST/GET/DELETE de
 * `/storage/v1/object/<bucket>/<clave>`), así que la subida, el borrado compensatorio y la imagen OG (que BAJA la foto
 * por el canal service) corren de verdad. Lo que NO hace es firmar: `POST /object/sign/…` responde `{}` y supabase-js
 * arma `"<url>/storage/v1" + undefined`, la MISMA URL para todas las fotos (EJ-E2E-H1). Para que el navegador pueda
 * cargar algo y medir «visible y cargada» (impresión, lightbox), `serveSignedImages` responde esa URL con un PNG
 * sintético. Las afirmaciones de orden y de epígrafe se hacen por la base y por el DOM (alt, `aria-label`), nunca por
 * los píxeles.
 */

// ── Imágenes sintéticas ─────────────────────────────────────────────────────────────────────────────────────────────

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}

/**
 * PNG RGB de `w×h` con franjas diagonales de dos colores (no es un color plano: el recorte y el zoom cambian lo que
 * se ve, y el JPEG de salida no queda trivialmente chico). Encoder mínimo con zlib de Node: sin dependencias.
 */
export function syntheticPng(w: number, h: number, a: [number, number, number], b: [number, number, number]): Buffer {
  const row = 1 + w * 3;
  const raw = Buffer.alloc(row * h);
  for (let y = 0; y < h; y++) {
    raw[y * row] = 0; // filtro None
    for (let x = 0; x < w; x++) {
      const c = Math.floor((x + y) / 40) % 2 === 0 ? a : b;
      const o = y * row + 1 + x * 3;
      raw[o] = c[0];
      raw[o + 1] = c[1];
      raw[o + 2] = c[2];
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; // bits
  ihdr[9] = 2; // RGB
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

/** JPEG sintético hecho por el canvas del navegador (Node no trae encoder JPEG y no se suma una dependencia). */
export async function syntheticJpeg(page: Page, w: number, h: number, color: string): Promise<Buffer> {
  const b64 = await page.evaluate(
    async ([w, h, color]) => {
      const c = document.createElement("canvas");
      c.width = w;
      c.height = h;
      const g = c.getContext("2d")!;
      g.fillStyle = color;
      g.fillRect(0, 0, w, h);
      g.fillStyle = "rgba(255,255,255,0.55)";
      for (let i = -h; i < w; i += 60) {
        g.beginPath();
        g.moveTo(i, 0);
        g.lineTo(i + 30, 0);
        g.lineTo(i + 30 + h, h);
        g.lineTo(i + h, h);
        g.fill();
      }
      const blob: Blob = await new Promise((ok) => c.toBlob((x) => ok(x!), "image/jpeg", 0.9));
      const bytes = new Uint8Array(await blob.arrayBuffer());
      let s = "";
      for (const x of bytes) s += String.fromCharCode(x);
      return btoa(s);
    },
    [w, h, color] as const
  );
  return Buffer.from(b64, "base64");
}

/** Lo que el navegador recibe cuando pide una foto «firmada» (ver la cabecera: el fake no firma). */
const SIGNED_STANDIN = syntheticPng(400, 500, [214, 228, 247], [31, 79, 190]);

/**
 * Responde con un PNG sintético toda URL de Storage que el NAVEGADOR pida (las firmadas). Va DESPUÉS de
 * `blockExternal`: Playwright corre las rutas en orden inverso al registro, así que esta gana sobre el aborto.
 * El server (subidas, OG) no pasa por acá: habla directo con el fake.
 */
export async function serveSignedImages(ctx: BrowserContext): Promise<void> {
  await ctx.route(
    (url) => url.href.startsWith(`${E2E_AUTH_URL}/storage/`),
    (route) => route.fulfill({ status: 200, contentType: "image/png", body: SIGNED_STANDIN })
  );
}

/**
 * `wa.me` responde una página vacía (en vez del aborto de `blockExternal`): así la pestaña que abre «Enviar por
 * WhatsApp» termina en la URL armada y se puede leer el texto. Nunca sale a la red.
 */
export async function stubWhatsApp(ctx: BrowserContext): Promise<void> {
  await ctx.route(/^https:\/\/(api\.)?wa\.me\//, (route) =>
    route.fulfill({ status: 200, contentType: "text/html", body: "<!doctype html><title>wa</title>" })
  );
}

// ── Datos ───────────────────────────────────────────────────────────────────────────────────────────────────────────

type FileUser = { id: string; email: string; password: string; fullName: string };

export type EjFixture = CfTenant & {
  clinicName: string;
  /** Paciente con celular válido y cuenta del portal vinculada por `Patient.userId`. */
  patient: { id: string; firstName: string; lastName: string };
  portalUser: FileUser;
};

function readUsers(): FileUser[] {
  try {
    return JSON.parse(readFileSync(E2E_USERS_FILE, "utf8")) as FileUser[];
  } catch {
    return [];
  }
}

/**
 * Consultorio Kinesiología (módulo `ejercicios`, `KINE_ALL`) con plan Clínica, el Titular del GoTrue falso y una
 * paciente con cuenta del portal (contraseña, Términos aceptados), celular válido (WhatsApp con destinatario).
 */
export async function createEjFixture(db: PrismaClient, tag: string): Promise<EjFixture> {
  const fx = await createCfTenant(db, { saasPlan: "CLINICA", vertical: "KINESIOLOGY" });
  const clinicName = `Kine Ejercicios ${tag} E2E`;
  await db.tenant.update({ where: { id: fx.tenantId }, data: { name: clinicName } });
  const id = `test-user-ej-${uniqueSuffix()}`;
  const portalUser: FileUser = { id, email: `${id}@test.local`, password: E2E_PASSWORD, fullName: "Valeria Quintanar" };
  await db.userProfile.create({ data: { id, email: portalUser.email, fullName: portalUser.fullName } });
  await db.patientUserProfile.create({
    data: { userId: id, firstName: "Valeria", lastName: "Quintanar", termsVersion: LEGAL_VERSION, termsAcceptedAt: new Date() },
  });
  const p = await db.patient.create({
    data: {
      tenantId: fx.tenantId,
      firstName: "Valeria",
      lastName: "Quintanar",
      email: portalUser.email,
      phone: "+5491155550199",
      assignedPractitionerId: fx.practitionerId,
      userId: id,
    },
    select: { id: true },
  });
  writeFileSync(E2E_USERS_FILE, JSON.stringify([...readUsers(), portalUser], null, 2));
  return { ...fx, clinicName, patient: { id: p.id, firstName: "Valeria", lastName: "Quintanar" }, portalUser };
}

/** Compartidos → consultorio (fichas, ejercicios propios y sus imágenes en cascada) → la cuenta del portal. */
export async function cleanupEjFixture(db: PrismaClient, fx: EjFixture | null): Promise<void> {
  if (!fx) return;
  if (process.env.E2E_KEEP_DATA !== "1") {
    // `PatientExerciseShare → Exercise` es RESTRICT: el compartido se va antes que el consultorio (como pp-ui-trt).
    await db.patientExerciseShare.deleteMany({ where: { tenantId: fx.tenantId } }).catch(() => {});
    await db.exerciseImage.deleteMany({ where: { tenantId: fx.tenantId } }).catch(() => {});
  }
  await deleteCfTenant(db, fx);
  if (process.env.E2E_KEEP_DATA !== "1") await db.exercise.deleteMany({ where: { tenantId: fx.tenantId } }).catch(() => {});
  const uid = fx.portalUser.id;
  await db.patientUserProfile.deleteMany({ where: { userId: uid } }).catch(() => {});
  await db.userSecurityEvent.deleteMany({ where: { userId: uid } }).catch(() => {});
  await db.userPreferences.deleteMany({ where: { userId: uid } }).catch(() => {});
  await db.userProfile.deleteMany({ where: { id: uid } }).catch(() => {});
  if (existsSync(E2E_USERS_FILE)) writeFileSync(E2E_USERS_FILE, JSON.stringify(readUsers().filter((u) => u.id !== uid), null, 2));
  rmSync(resolve(E2E_STATE_DIR, `qa-session-${uid}.json`), { force: true });
}

// ── Link público ────────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * Contexto ANÓNIMO (sin cookies) para `/e/<code>`: IP propia (el link tiene rate limit de 60/min/IP y la suite pega
 * varias veces), hora AR, sin red externa (YouTube abortado) y las fotos «firmadas» servidas por `serveSignedImages`.
 */
export async function anonContext(
  browser: Browser,
  vp: { width: number; height: number },
  touch: boolean
): Promise<{ ctx: BrowserContext; page: Page }> {
  const ctx = await browser.newContext({
    baseURL: E2E_BASE_URL,
    storageState: { cookies: [], origins: [] },
    locale: "es-AR",
    timezoneId: "America/Argentina/Buenos_Aires",
    viewport: vp,
    hasTouch: touch,
    isMobile: touch,
    extraHTTPHeaders: { "x-forwarded-for": ppOwnIp() },
  });
  await blockExternal(ctx);
  await serveSignedImages(ctx);
  return { ctx, page: await ctx.newPage() };
}

/** Alfabeto base58 del código (C-EJ6): un código inventado con formato VÁLIDO, para el 404 sin oráculo. */
const B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
export function fakeLinkCode(): string {
  let s = "";
  for (let i = 0; i < 12; i++) s += B58[Math.floor(Math.random() * B58.length)];
  return s;
}

/**
 * El `<main>` del HTML del 404 sin lo que cambia entre requests (ids de React, nonces, rutas de chunks): lo que queda
 * es el texto y la estructura que ve la persona, que tiene que ser IDÉNTICA para desconocido, mal formado y revocado.
 */
export function normalizedMain(html: string): string {
  const m = html.match(/<main[\s\S]*?<\/main>/);
  return (m?.[0] ?? "")
    .replace(/\s(id|for|aria-labelledby|aria-describedby|nonce)="[^"]*"/g, "")
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

export function titleOf(html: string): string | null {
  return html.match(/<title>([^<]*)<\/title>/)?.[1] ?? null;
}

export function metaContent(html: string, attr: "name" | "property", key: string): string | null {
  const re = new RegExp(`<meta[^>]*${attr}="${key.replace(/[:.]/g, "\\$&")}"[^>]*>`);
  const tag = html.match(re)?.[0];
  return tag?.match(/content="([^"]*)"/)?.[1] ?? null;
}

export const sha256 = (b: Buffer | Uint8Array): string => createHash("sha256").update(b).digest("hex");

/** Las entidades que Next escapa en atributos (`&amp;` en el `?` de la OG, `&#x27;`…). */
export function unescapeAttr(s: string): string {
  return s.replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">");
}
