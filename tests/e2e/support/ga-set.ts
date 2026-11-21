import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createHash, createHmac } from "node:crypto";
import { resolve } from "node:path";
import type { Browser, BrowserContext, Page } from "@playwright/test";
import type { PrismaClient } from "@prisma/client";
import { addPractitioner, addStaff, createEphemeralTenant, deleteTenantDeep, ownerClient, uniqueSuffix } from "../../helpers/tenant-factory";
import { E2E_PASSWORD, E2E_STATE_DIR, E2E_USERS_FILE } from "./e2e-constants.mjs";
import { INSTALL_GUIDE_KEY_E2E, TIER_SUGGEST_KEY_E2E } from "./mb2";
import { freshContext, submitLogin } from "./pv";

/**
 * GA SET (corrida 7) · fixture propio de `ga-set-nav`, `ga-set-seg` y `ga-set-portal`: un consultorio Kinesiología
 * CLINICA efímero (`tenant-factory`, nunca seeds) con un usuario por perfil del Anexo A que se puede armar con la
 * fábrica, más cuentas DESCARTABLES para seguridad (cambiar la contraseña o el email de una cuenta compartida rompería
 * a los demás specs). Todo lo que se crea acá se borra en `deleteGaSetTenant`.
 */

export type GaSetUser = { id: string; email: string; password: string; fullName: string };

export type GaSetTenant = {
  tenantId: string;
  slug: string;
  /** Titular que atiende (OWNER con ficha). */
  owner: GaSetUser;
  /** Profesional sin delegaciones. */
  pro: GaSetUser;
  /** Secretaría sin «Configuración». */
  secretaria: GaSetUser;
  /** Secretaría con «Configuración» (`grantSettings`). */
  secretariaCfg: GaSetUser;
  /** Cuentas descartables de `ga-set-seg` (cada test usa la suya). */
  pw: GaSetUser;
  email: GaSetUser;
  sessions: GaSetUser;
  tfa: GaSetUser;
};

function readUsers(): GaSetUser[] {
  try {
    return JSON.parse(readFileSync(E2E_USERS_FILE, "utf8")) as GaSetUser[];
  } catch {
    return [];
  }
}

async function named(db: PrismaClient, id: string, fullName: string): Promise<GaSetUser> {
  const u = await db.userProfile.update({ where: { id }, data: { fullName }, select: { email: true } });
  return { id, email: u.email, password: E2E_PASSWORD, fullName };
}

export async function createGaSetTenant(db: PrismaClient): Promise<GaSetTenant> {
  const t = await createEphemeralTenant(db, { role: "OWNER", saasPlan: "CLINICA", vertical: "KINESIOLOGY" });
  await db.location.create({ data: { tenantId: t.tenantId, name: "Principal", isPrimary: true } });
  const pro = await addPractitioner(db, t, "PRACTITIONER");
  const sec = await addStaff(db, t, "ASSISTANT");
  const secCfg = await addStaff(db, t, "ASSISTANT", { grantSettings: true });
  const pw = await addPractitioner(db, t, "PRACTITIONER");
  const em = await addPractitioner(db, t, "PRACTITIONER");
  const ss = await addPractitioner(db, t, "PRACTITIONER");
  const tf = await addPractitioner(db, t, "PRACTITIONER");
  const fx: GaSetTenant = {
    tenantId: t.tenantId,
    slug: t.slug,
    owner: await named(db, t.userId, "Laura Titular SET"),
    pro: await named(db, pro.userId, "Martín Profesional SET"),
    secretaria: await named(db, sec.userId, "Sofía Secretaria SET"),
    secretariaCfg: await named(db, secCfg.userId, "Inés Secretaria Config SET"),
    pw: await named(db, pw.userId, "Pablo Contraseña SET"),
    email: await named(db, em.userId, "Elena Email SET"),
    sessions: await named(db, ss.userId, "Sergio Sesiones SET"),
    tfa: await named(db, tf.userId, "Tomás DosPasos SET"),
  };
  writeFileSync(E2E_USERS_FILE, JSON.stringify([...readUsers(), ...allUsers(fx)], null, 2));
  return fx;
}

function allUsers(fx: GaSetTenant): GaSetUser[] {
  return [fx.owner, fx.pro, fx.secretaria, fx.secretariaCfg, fx.pw, fx.email, fx.sessions, fx.tfa];
}

export async function deleteGaSetTenant(db: PrismaClient, fx: GaSetTenant | null): Promise<void> {
  if (!fx) return;
  if (process.env.E2E_KEEP_DATA !== "1") await deleteTenantDeep(db, fx.tenantId);
  const ids = new Set(allUsers(fx).map((u) => u.id));
  if (existsSync(E2E_USERS_FILE)) writeFileSync(E2E_USERS_FILE, JSON.stringify(readUsers().filter((u) => !ids.has(u.id)), null, 2));
  for (const id of ids) rmSync(resolve(E2E_STATE_DIR, `qa-session-${id}.json`), { force: true });
}

/** Contexto limpio + login por el form real de /login. `viewport` opcional (390 para el celular). */
export async function gaSetLogin(
  browser: Browser,
  u: GaSetUser,
  opts: { viewport?: { width: number; height: number }; next?: string } = {}
): Promise<{ ctx: BrowserContext; page: Page }> {
  const ctx = await freshContext(browser);
  // Sin la guía «Instalá Consultorio Online» ni la sugerencia de vista (tapan clics; mismo molde que `support/aus.ts`).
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
  const page = await ctx.newPage();
  if (opts.viewport) await page.setViewportSize(opts.viewport);
  await submitLogin(page, u, { next: opts.next ?? "/dashboard" });
  return { ctx, page };
}

export function uniqueEmail(tag: string): string {
  return `ga-set-${tag}-${uniqueSuffix()}@test.local`;
}

// ── Link del cambio de email (C-SET16) ─────────────────────────────────────────────────────────────────────────────
//
// Con `EMAIL_TRANSPORT=log` el mail no sale ni queda su cuerpo (`EmailLog` guarda solo el host del link), así que el
// spec arma el MISMO token que firmó el server: la clave es `HMAC(SUPABASE_SERVICE_ROLE_KEY, "kinesoft:email-change:v1")`
// con la service key literal del E2E (`start-server.mjs`) y el `n`/`x` salen del libro (`UserSecurityEvent`). No es un
// atajo: el server vuelve a verificar firma, vencimiento, el libro y el CAS del email, igual que con el link del mail.
const E2E_SERVICE_ROLE_KEY = "e2e-service-key";

export async function emailChangeLinkFromBook(userId: string, currentEmail: string, newEmail: string): Promise<string> {
  const db = ownerClient();
  try {
    const ev = await db.userSecurityEvent.findFirst({
      where: { userId, kind: "account.email_change_requested" },
      orderBy: { createdAt: "desc" },
      select: { payload: true },
    });
    const p = (ev?.payload ?? {}) as { n?: string; x?: number | string };
    if (!p.n || p.x === undefined) throw new Error("sin pedido de cambio de email en el libro");
    const x = typeof p.x === "number" ? p.x : Math.floor(Date.parse(p.x) / 1000);
    const norm = (e: string) => e.trim().toLowerCase();
    const payload = { u: userId, f: createHash("sha256").update(norm(currentEmail)).digest("hex").slice(0, 32), t: norm(newEmail), n: p.n, x };
    const head = `v1.${Buffer.from(JSON.stringify(payload), "utf8").toString("base64url")}`;
    const key = createHmac("sha256", E2E_SERVICE_ROLE_KEY).update("kinesoft:email-change:v1").digest();
    const sig = createHmac("sha256", key).update(head).digest("base64url");
    return `/cuenta/email/confirmar?t=${encodeURIComponent(`${head}.${sig}`)}`;
  } finally {
    await db.$disconnect();
  }
}

export async function securityEventsOf(userId: string): Promise<string[]> {
  const db = ownerClient();
  try {
    const rows = await db.userSecurityEvent.findMany({ where: { userId }, orderBy: { createdAt: "asc" }, select: { kind: true } });
    return rows.map((r) => r.kind);
  } finally {
    await db.$disconnect();
  }
}

export async function sessionsValidAfterOf(userId: string): Promise<Date | null> {
  const db = ownerClient();
  try {
    return (await db.userProfile.findUniqueOrThrow({ where: { id: userId }, select: { sessionsValidAfter: true } })).sessionsValidAfter;
  } finally {
    await db.$disconnect();
  }
}
