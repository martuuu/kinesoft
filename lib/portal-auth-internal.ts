import "server-only";
/**
 * IAM-3c · a quién se le manda un link de ingreso al portal y adónde lleva.
 *
 * Lo usa `requestPortalLink` (`lib/portal-auth.ts`, pedido anónimo desde `/portal`). Vive fuera del
 * `"use server"` para que no quede expuesto como RPC (AUDIT §5.12) y para testear la decisión real.
 *
 * Regla central (supuesto [S4] del fake de GoTrue, `tests/helpers/gotrue-fake.ts`): un `generateLink`
 * magiclink a un email SIN cuenta **crea la cuenta**. Así que el link se pide SOLO si hay una ficha de
 * paciente con ese email exacto en algún consultorio; si no, no se toca GoTrue (un formulario anónimo no
 * puede fabricar cuentas para cualquier email).
 *
 * Decisión documentada: con ficha y sin cuenta, crear la cuenta vía magiclink ES aceptable. La ficha la
 * cargó el consultorio (es la misma confianza que la invitación al portal), la cuenta nace SIN confirmar y
 * solo se confirma cuando alguien con acceso al buzón abre el link (`/auth/confirm` → `verifyOtp`). Si
 * nunca lo abre, queda una cuenta sin confirmar e inofensiva (sin perfil ni membresías: la puede limpiar
 * `canSafelyDeleteAuthUser`).
 *
 * Staff ≠ paciente (AUDIT §5.22): una identidad con Membership en cualquier consultorio no recibe link
 * del portal (el portal igual no le mostraría fichas). Ningún caso cambia la respuesta al navegador.
 *
 * Canal service (BYPASSRLS): no hay Actor (el pedido es anónimo) y la búsqueda es entre consultorios por
 * email, como `getPortalAuth`. Todo match de email va escapado + `sameEmail` (C-IAM4, IAM-0a).
 */
import { createHmac, randomUUID } from "node:crypto";
import { cookies } from "next/headers";
import { Prisma } from "@prisma/client";
import { prismaService as prisma } from "@/lib/db";
import { emailEqualsFilter, normalizeEmail, sameEmail } from "@/lib/email-match";
import { env, portalAuthMode } from "@/lib/env";
import { logger } from "@/lib/logger";
import { isPortalOtpShape, otpPort, PORTAL_OTP_TTL_MINUTES } from "@/lib/identity/otp-port";
import { buildPortalCodeMail } from "@/lib/booking-patient-notify-internal";
import { sendEmail } from "@/lib/email";
// Registra el sink de EmailLog (cada emisor de mails lo importa: ver lib/email/log.ts).
import "@/lib/email/log";
import { PORTAL_CLAIM_COOKIE, verifyPortalClaimCookie } from "@/lib/portal-claim-token";
import { linkPortalPatientsOnSignIn } from "@/lib/portal-link-internal";
import { consumePortalClaimOnSignIn } from "@/lib/portal-claim";
import { portalAccountDenial, type PortalDenyReason } from "@/lib/portal-identity-internal";
import { safePortalNext } from "@/lib/portal-paths";
import { getSupabaseServerClient } from "@/lib/supabase/server";
import { ACTIVE_TENANT_COOKIE, ACTIVE_TENANT_COOKIE_OPTIONS } from "@/lib/active-tenant-cookie";

export type PortalLinkTarget =
  | {
      kind: "send";
      /** Destino después de `/auth/confirm`: `/portal/c/<slug>` si tiene ficha en ese consultorio, si no `/portal`. */
      next: string;
      /** FC-4i: slug del consultorio cuando `next` es `/portal/c/<slug>` (el `?n=` afina la sección); null si no. */
      slug: string | null;
      /** Consultorio del mail (remitente, EmailLog): el del slug, o el único donde tiene ficha. */
      tenant: { id: string; name: string; publicEmail: string | null } | null;
      /** Ficha que motivó el envío (EmailLog `entityId`), si es una sola. */
      patientId: string | null;
    }
  | { kind: "skip"; reason: "no_patient" | PortalStaffBlock };

export async function resolvePortalLinkTarget(email: string, slug: string | null): Promise<PortalLinkTarget> {
  const rows = await prisma.patient.findMany({
    where: { email: emailEqualsFilter(email) },
    select: {
      id: true,
      email: true,
      tenant: { select: { id: true, slug: true, name: true, publicEmail: true } },
    },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  });
  const patients = rows.filter((r) => sameEmail(r.email, email));
  if (patients.length === 0) return { kind: "skip", reason: "no_patient" };

  // Staff, superadmin o deshabilitado (C-PP1, PP-OTP): el link abre una sesión sin contraseña ni 2FA, igual que el
  // código. Hasta PP solo se miraba la Membership: un superadmin con ficha de paciente recibía un link que le abría
  // la sesión de Plataforma salteando la contraseña. Misma regla que el código (`portalStaffBlock`).
  const block = await portalStaffBlock({ email });
  if (block) return { kind: "skip", reason: block };

  const inSlug = slug ? patients.filter((p) => p.tenant.slug === slug) : [];
  if (inSlug.length > 0) {
    const t = inSlug[0].tenant;
    return {
      kind: "send",
      next: `/portal/c/${t.slug}`,
      slug: t.slug,
      tenant: { id: t.id, name: t.name, publicEmail: t.publicEmail },
      patientId: inSlug.length === 1 ? inSlug[0].id : null,
    };
  }
  // Sin slug (o con el slug de un consultorio donde no tiene ficha): al portal general. Si todas sus fichas
  // son de un mismo consultorio, el mail lleva su nombre; si no, va sin consultorio.
  const tenantIds = new Set(patients.map((p) => p.tenant.id));
  const only = tenantIds.size === 1 ? patients[0].tenant : null;
  return {
    kind: "send",
    next: "/portal",
    slug: null,
    tenant: only ? { id: only.id, name: only.name, publicEmail: only.publicEmail } : null,
    patientId: patients.length === 1 ? patients[0].id : null,
  };
}

// ══ PP-OTP (W2) · código de 6 a 8 dígitos del portal (C-PP1, C-PP2; plan §5.1 «OTP sin plantilla nueva») ═══════════
//
// Por qué un código y no solo el link: la PWA instalada en iPhone tiene almacenamiento propio y no hereda la sesión de
// un link abierto en Safari; el código se tipea DENTRO de la PWA (decisión 1 de Martin, D-PP-23: en la PWA, código
// primero). El código lo emite GoTrue (`otpPort().issueEmailOtp`, `properties.email_otp` del magiclink) y el mail lo
// manda la app (`buildPortalCodeMail`, marca de la plataforma, el código nunca en el asunto).
//
// Por qué los contadores van en la base (`PortalOtpChallenge`, M27) y no en `lib/rate-limit`: sin Upstash el limitador
// es un Map en memoria POR INSTANCIA de Vercel; 3 por hora por email no significa nada repartido entre instancias. El
// código NO se guarda (lo tiene GoTrue): el challenge solo cuenta pedidos e intentos y marca cuál es el vivo.
//
// Lo que este bloque garantiza (los tests `[PP-OTP*]` de `tests/integration/pp-otp-portal.test.ts`, 3 roles):
//  - C-PP1: nunca se le pide un código a GoTrue para un email con Membership, superadmin o deshabilitado (abriría una
//    sesión del staff salteando contraseña y 2FA). Igual se escribe un challenge, con `issued = false`, y la respuesta
//    es la MISMA; y como ese challenge pasa a ser el «último vivo», el verify no tiene contra qué canjear (M1).
//  - C-PP2: 3 challenges por hora por `emailKey`, 10 por `ipKey`, reenvío a los 60 s, lock por email (B-5), el nuevo
//    reemplaza al anterior, 5 intentos contra el último vivo, 10 minutos, único error visible.
//  - Nunca se loguea el código, el email ni el `next`: los logs llevan el id del challenge, el userId y motivos.

/**
 * Respuesta ÚNICA de `requestPortalCode` (C-PP2): la misma para todo email y todo motivo. PP-ZF1 (ZA-1): no dice
 * cuántos números. El largo es el «Email OTP Length» de Supabase (6 a 8) y solo se conoce al emitir; decirlo en el
 * camino que emite y no en el que saltea haría la respuesta distinta (oráculo).
 */
export const PORTAL_CODE_SENT = `Si tu email puede usar el portal, te llega un código. Vence en ${PORTAL_OTP_TTL_MINUTES} minutos.`;
/** Único error visible de `verifyPortalCode` (C-PP2): incorrecto, vencido, reemplazado, agotado o rechazado. */
export const PORTAL_CODE_INVALID = "Código incorrecto o vencido";
/** C-PP2 / D-PP-11. `maxAttempts` es de la app; la base admite hasta 10 (CHECK de M27) por si se mueve sin migración. */
export const PORTAL_CODE_LIMITS = { perEmailPerHour: 3, perIpPerHour: 10, resendAfterSec: 60, maxAttempts: 5 } as const;

/** Lo que devuelve la action del pedido. `resendAfterSec` es fijo (no depende del email: no es un oráculo). */
export type PortalCodeRequested = { message: string; resendAfterSec: number; ttlMinutes: number };

/** Modo de ingreso vigente (`PORTAL_AUTH_MODE`, default `link`). Para UI-AUTH: con `link` el código no se ofrece. */
export function portalAuthModeNow(): "link" | "otp" {
  return portalAuthMode();
}

// ── Claves HMAC (`kinesoft:portal-otp:v1`) ─────────────────────────────────────────────────────────────────────────

const OTP_KEY_LABEL = "kinesoft:portal-otp:v1";

/**
 * Clave derivada de `SUPABASE_SERVICE_ROLE_KEY` con etiqueta propia (sin variable nueva, mismo criterio que
 * `booking-manage-token` y `portal-claim-token`). A diferencia de esos, sin service key en Vercel NO hay clave aleatoria
 * por proceso: `emailKey` tiene que dar lo mismo en el pedido y en el verify, que pueden caer en instancias distintas; sin
 * clave se falla cerrado (`null` → no se emite nada). En local, determinista.
 */
function otpHmacKey(): Buffer | null {
  const onVercel = Boolean(process.env.VERCEL_ENV || process.env.VERCEL);
  const base = env.SUPABASE_SERVICE_ROLE_KEY || (onVercel ? null : "kinesoft-local-dev");
  return base ? createHmac("sha256", base).update(OTP_KEY_LABEL).digest() : null;
}

function otpKey(domain: "email" | "ip", value: string): string | null {
  const key = otpHmacKey();
  // Hex minúscula de 64: la forma que exige el CHECK `PortalOtpChallenge_keys_check`.
  return key ? createHmac("sha256", key).update(`${domain}\0${value}`).digest("hex") : null;
}

/** `emailKey` del email normalizado (el mismo string con el que se emite y se canjea en GoTrue). */
export function portalOtpEmailKey(email: string): string | null {
  return otpKey("email", normalizeEmail(email));
}

export function portalOtpIpKey(ip: string): string | null {
  return otpKey("ip", ip.trim().toLowerCase());
}

// ── C-PP1: a quién nunca ────────────────────────────────────────────────────────────────────────────────────────────

export type PortalStaffBlock = "staff" | "platform_admin" | "disabled";

const DENY_TO_BLOCK: Record<PortalDenyReason, PortalStaffBlock> = {
  staff: "staff",
  "platform-admin": "platform_admin",
  disabled: "disabled",
};

/**
 * C-PP1: ¿esta identidad tiene prohibido entrar al portal por email (link o código)? Por el email (perfiles con ese
 * email exacto: escapado + `sameEmail`, C-IAM4) y, en el verify, también por el userId que devolvió GoTrue (la cuenta
 * pudo cambiar de email en Supabase sin que el perfil se entere). Cualquier Membership cuenta, aceptada o no, igual que
 * `getPortalUser` (AUDIT §5.22: staff ≠ paciente; R8: el staff que también es paciente usa otro email).
 *
 * H-ID-3: la parte del userId es `portalAccountDenial` (la MISMA función que usa `getPortalUser` en cada página del
 * portal), no una copia: si mañana la regla suma un caso, el canje del código lo hereda sin tocar este archivo. La parte
 * del email (otros perfiles con ese email) es propia de este archivo: es el único lugar donde el portal mira por email.
 */
export async function portalStaffBlock(by: { email: string; userId?: string | null }): Promise<PortalStaffBlock | null> {
  if (by.userId) {
    const denied = await portalAccountDenial(by.userId);
    if (denied) return DENY_TO_BLOCK[denied];
  }
  const profiles = (
    await prisma.userProfile.findMany({
      where: { email: emailEqualsFilter(by.email) },
      select: { id: true, email: true, isPlatformAdmin: true, disabledAt: true },
      take: 10,
    })
  ).filter((p) => sameEmail(p.email, by.email));
  if (profiles.some((p) => p.isPlatformAdmin)) return "platform_admin";
  if (profiles.some((p) => p.disabledAt)) return "disabled";
  if (profiles.length === 0) return null;
  const staff = await prisma.membership.findFirst({
    where: { userId: { in: profiles.map((p) => p.id) } },
    select: { id: true },
  });
  return staff ? "staff" : null;
}

export type PortalCodeTarget = { kind: "issue" } | { kind: "skip"; reason: "no_patient" | PortalStaffBlock };

/**
 * ¿Se le pide un código a GoTrue para este email? (C-PP1 + alcance.) GoTrue CREA la cuenta de un email sin cuenta [S4],
 * así que un formulario anónimo no puede pedir códigos para cualquier email. Se emite solo si no es staff/superadmin/
 * deshabilitado y además ALGUNA de:
 *  - hay una ficha con ese email exacto en algún consultorio (la regla del link de siempre, `resolvePortalLinkTarget`);
 *  - la cuenta con ese email ya tiene una ficha vinculada (`Patient.userId`): un paciente que se vinculó por invitación o
 *    Google y cuya ficha cambió de email no puede quedar afuera del portal;
 *  - el navegador trae una cookie `ks_claim` válida (C-PP3) Y la ficha de esa cookie no tiene email o tiene ESTE email:
 *    el turnero creó una ficha en las últimas 2 h. Sin esto, quien sacó turno dejando solo el celular no podría crear su
 *    cuenta (su ficha no tiene email) y el reclamo nunca llegaría a correr. El vínculo lo decide después el reclamo
 *    (CLAIM-TRN) con sus propias reglas (M3: con la ficha sin email, siempre pedido al consultorio, nunca vínculo
 *    directo).
 *    PP-ZF1 (ZA-2): antes bastaba la cookie, para cualquier email. Una cookie válida (sale de sacar UN turno) habilitaba
 *    pedir códigos para casillas ajenas: cada pedido crea una cuenta en GoTrue (S4) y manda nuestro mail, con topes de
 *    10/h por IP y 3/h por email (con varias IPs, spam y `auth.users` lleno de cuentas sin confirmar). Ahora la cookie
 *    solo abre la puerta para el contacto de SU ficha (1 lectura por `tenantId` + id, los dos de la cookie firmada);
 *    con otro email se sigue el camino de siempre, con la misma respuesta.
 */
export async function resolvePortalCodeTarget(
  email: string,
  opts: { claim: { tenantId: string; patientId: string } | null },
): Promise<PortalCodeTarget> {
  const block = await portalStaffBlock({ email });
  if (block) return { kind: "skip", reason: block };
  if (opts.claim) {
    const own = await prisma.patient.findFirst({
      where: { id: opts.claim.patientId, tenantId: opts.claim.tenantId },
      select: { email: true },
    });
    if (own && (!own.email?.trim() || sameEmail(own.email, email))) return { kind: "issue" };
  }
  const profiles = (
    await prisma.userProfile.findMany({ where: { email: emailEqualsFilter(email) }, select: { id: true, email: true }, take: 5 })
  ).filter((p) => sameEmail(p.email, email));
  const or: Prisma.PatientWhereInput[] = [{ email: emailEqualsFilter(email) }];
  if (profiles.length) or.push({ userId: { in: profiles.map((p) => p.id) } });
  const rows = await prisma.patient.findMany({ where: { OR: or }, select: { email: true, userId: true }, take: 50 });
  const ids = new Set(profiles.map((p) => p.id));
  const reach = rows.some((r) => (r.userId !== null && ids.has(r.userId)) || sameEmail(r.email, email));
  return reach ? { kind: "issue" } : { kind: "skip", reason: "no_patient" };
}

// ── Piso de tiempo (sin oráculo por timing) ────────────────────────────────────────────────────────────────────────

/**
 * La respuesta es idéntica en el cuerpo, pero sin piso el TIEMPO la delataba: el camino que emite llama a GoTrue y a
 * Resend (cientos de ms) y el que saltea solo hace un par de consultas. Con un piso de ~0,9 s + jitter, los dos tardan
 * lo mismo para quien mide desde afuera. Igual en el verify fallido: sin piso, «tardó» = había un challenge emitido para
 * ese email = es paciente. No cubre un GoTrue más lento que el piso (no hay `waitUntil` en Next 14 para mandar el mail
 * después de responder): el piso cubre el caso típico, no el peor.
 */
const RESPONSE_FLOOR_MS = 900;
const RESPONSE_JITTER_MS = 150;
let floorOverride: number | null = null;

/** Solo tests: piso fijo (0 = sin espera); `null` vuelve al real. */
export function __setPortalCodeFloorForTests(ms: number | null): void {
  floorOverride = ms;
}

export async function waitPortalCodeFloor(startedAtMs: number): Promise<void> {
  const target = floorOverride ?? RESPONSE_FLOOR_MS + Math.floor(Math.random() * RESPONSE_JITTER_MS);
  const left = target - (Date.now() - startedAtMs);
  if (left > 0) await new Promise((r) => setTimeout(r, left));
}

// ── requestPortalCode (núcleo) ─────────────────────────────────────────────────────────────────────────────────────

export type PortalCodeRequestCtx = {
  /** `clientIp(headers())` del server: nunca un valor que mande el navegador. */
  ip: string;
  /** Valor crudo de la cookie `ks_claim` (C-PP3), o null. */
  claimCookie: string | null;
};

export type PortalCodeRequestOutcome =
  | "issued"
  | "skipped" // C-PP1 o sin alcance: challenge con issued=false
  | "throttled" // otro pedido del mismo email hace menos de 60 s: sin challenge nuevo
  | "limited_email" // 3 por hora por email
  | "limited_ip" // 10 por hora por IP
  | "issue_failed" // GoTrue no emitió: el challenge queda con issued=false
  | "mode_link" // PORTAL_AUTH_MODE=link: el código no existe
  | "error";

export type PortalCodeRequestResult = { outcome: PortalCodeRequestOutcome; challengeId: string | null; reason?: string };

/**
 * C-PP2. Nunca tira y nunca dice nada distinto al navegador: el `outcome` es para el log y los tests.
 *
 * Orden (contrato de OTP-PORT, «Cómo lo usa requestPortalCode»):
 *  1. C-PP1 + alcance (fuera de la tx: lecturas).
 *  2. En UNA tx: `pg_advisory_xact_lock(hashtext('kinesoft:portal-otp:'||emailKey))` (B-5) → reenvío (60 s) y contadores
 *     → `supersededAt` en los vivos anteriores → INSERT del challenge con `issued` = puede, `expiresAt` = reloj de la
 *     BASE + 10 min (el CHECK compara contra `createdAt` de la base). Con el lock, dos pedidos simultáneos del mismo
 *     email no pasan los dos el límite ni dejan dos vivos. El de IP es best-effort (sin lock por IP; M27 nota B-5).
 *  3. Recién con el permiso, fuera de la tx (es red), `otpPort().issueEmailOtp(email)` y el mail. Si GoTrue no emite, el
 *     challenge pasa a `issued = false` (el verify no tiene contra qué canjear).
 * Un pedido frenado (reenvío o límite) NO escribe nada ni reemplaza al vivo: si no, cualquiera podría matarle el código
 * a otro pidiendo de nuevo.
 */
export async function requestPortalCodeCore(rawEmail: string, ctx: PortalCodeRequestCtx): Promise<PortalCodeRequestResult> {
  if (portalAuthMode() !== "otp") return { outcome: "mode_link", challengeId: null };
  const email = normalizeEmail(rawEmail);
  const emailKey = portalOtpEmailKey(email);
  const ipKey = portalOtpIpKey(ctx.ip);
  if (!emailKey || !ipKey) {
    logger.error("portal.code_request.no_key", {});
    return { outcome: "error", challengeId: null, reason: "no_key" };
  }

  let claim: { tenantId: string; patientId: string } | null = null;
  if (ctx.claimCookie) {
    const v = verifyPortalClaimCookie(ctx.claimCookie);
    if (v.ok) claim = { tenantId: v.claims.tenantId, patientId: v.claims.patientId };
  }

  try {
    const target = await resolvePortalCodeTarget(email, { claim });
    const canIssue = target.kind === "issue";
    const L = PORTAL_CODE_LIMITS;

    const tx = await prisma.$transaction(async (db) => {
      // B-5 (literal de M27): el lock por email ANTES de contar e insertar.
      await db.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('kinesoft:portal-otp:' || ${emailKey}::text))`;
      const [c] = await db.$queryRaw<Array<{ byEmail: number; byIp: number; lastAgeMs: number | null }>>`
        SELECT
          (SELECT count(*)::int FROM "PortalOtpChallenge"
            WHERE "emailKey" = ${emailKey} AND "createdAt" > now() - interval '1 hour') AS "byEmail",
          (SELECT count(*)::int FROM "PortalOtpChallenge"
            WHERE "ipKey" = ${ipKey} AND "createdAt" > now() - interval '1 hour') AS "byIp",
          (SELECT (EXTRACT(EPOCH FROM (now() - max("createdAt"))) * 1000)::float8 FROM "PortalOtpChallenge"
            WHERE "emailKey" = ${emailKey}) AS "lastAgeMs"`;
      // Edad negativa = lo insertó un pedido que empezó después que esta tx y commiteó antes de que tomara el lock: es
      // «recién», cuenta como reenvío.
      if (c.lastAgeMs !== null && c.lastAgeMs < L.resendAfterSec * 1000) return { outcome: "throttled" as const, id: null };
      if (c.byEmail >= L.perEmailPerHour) return { outcome: "limited_email" as const, id: null };
      if (c.byIp >= L.perIpPerHour) return { outcome: "limited_ip" as const, id: null };
      // El nuevo reemplaza a los vivos. GREATEST: `now()` es el inicio de ESTA tx, que puede ser anterior al `createdAt`
      // de un vivo que otra tx insertó mientras esta esperaba el lock (CHECK `supersededAt >= createdAt`, 23514).
      await db.$executeRaw`
        UPDATE "PortalOtpChallenge" SET "supersededAt" = GREATEST(now(), "createdAt")
        WHERE "emailKey" = ${emailKey} AND "consumedAt" IS NULL AND "supersededAt" IS NULL`;
      const id = randomUUID();
      await db.$executeRaw`
        INSERT INTO "PortalOtpChallenge" ("id", "emailKey", "ipKey", "issued", "expiresAt")
        VALUES (${id}, ${emailKey}, ${ipKey}, ${canIssue}, now() + (${PORTAL_OTP_TTL_MINUTES}::int * interval '1 minute'))`;
      return { outcome: canIssue ? ("issue" as const) : ("skipped" as const), id };
    });

    if (tx.outcome !== "issue") {
      logger.info("portal.code_request.done", {
        outcome: tx.outcome,
        challengeId: tx.id ?? undefined,
        reason: target.kind === "skip" && tx.outcome === "skipped" ? target.reason : undefined,
      });
      return { outcome: tx.outcome, challengeId: tx.id, reason: target.kind === "skip" ? target.reason : undefined };
    }

    const issued = await otpPort().issueEmailOtp(email);
    if (!issued.issued) {
      await markNotIssued(tx.id);
      // El `reason` del puerto va al log, nunca al navegador (C-PP2).
      logger.warn("portal.code_request.done", { outcome: "issue_failed", challengeId: tx.id, reason: issued.reason });
      return { outcome: "issue_failed", challengeId: tx.id, reason: issued.reason };
    }
    const mail = buildPortalCodeMail({ to: email, code: issued.code, challengeId: tx.id });
    if (!mail) {
      // Un código que no es de 6 a 8 dígitos (GoTrue con «Email OTP Length» 9 o 10): nunca un mail con un código roto.
      await markNotIssued(tx.id);
      logger.error("portal.code_request.done", { outcome: "issue_failed", challengeId: tx.id, reason: "bad_code_shape" });
      return { outcome: "issue_failed", challengeId: tx.id, reason: "bad_code_shape" };
    }
    const sent = await sendEmail({ ...mail });
    if (!sent.ok) logger.warn("portal.code_request.email_not_sent", { challengeId: tx.id, transport: sent.transport, reason: sent.reason });
    logger.info("portal.code_request.done", { outcome: "issued", challengeId: tx.id, userId: issued.userId, newUser: issued.newUser || undefined });
    return { outcome: "issued", challengeId: tx.id };
  } catch (err) {
    // Una falla de la base no puede cambiar la respuesta. Sin el mensaje (Prisma puede citar valores).
    logger.error("portal.code_request.failed", { error: err instanceof Error ? err.name : "unknown" });
    return { outcome: "error", challengeId: null, reason: "exception" };
  }
}

async function markNotIssued(id: string): Promise<void> {
  try {
    await prisma.$executeRaw`UPDATE "PortalOtpChallenge" SET "issued" = false WHERE "id" = ${id} AND "consumedAt" IS NULL`;
  } catch (err) {
    // Si no se pudo marcar, el challenge queda `issued` sin código en GoTrue: el verify llamaría a GoTrue con un código
    // que no existe (→ `invalid`). Molesto, no inseguro.
    logger.warn("portal.code_request.mark_failed", { challengeId: id, error: err instanceof Error ? err.name : "unknown" });
  }
}

// ── verifyPortalCode (núcleo) ──────────────────────────────────────────────────────────────────────────────────────

export type PortalCodeVerifyFail =
  | "mode_link"
  | "no_challenge" // sin vivo, vivo con issued=false (M1), 5 intentos, vencido
  | "invalid"
  | "expired"
  | "rate_limited"
  | "port_error"
  | "email_mismatch"
  | PortalStaffBlock
  | "profile_conflict"
  | "error";

export type PortalCodeVerifyResult =
  | { ok: true; next: string; userId: string; claim: PortalClaimStatus }
  | { ok: false; reason: PortalCodeVerifyFail };

/**
 * C-PP3 (H-CLAIM-2 / H-OTP-3): el reclamo de la ficha que creó el turnero, con la cookie `ks_claim`. Es la MISMA función
 * que usan `/auth/confirm` y `/auth/callback` (`consumePortalClaimOnSignIn`, `lib/portal-claim.ts`): una sola regla para
 * los tres ingresos. Se llama con la cuenta YA verificada, fuera de C-PP1 y con su `UserProfile` (el pedido de vínculo
 * R1 lo referencia), y con el `next` ya saneado. La cookie se consume solo si `next` es `/portal…` (M3; acá siempre lo
 * es). Nunca cambia el destino ni deja sin entrar: el resultado («Le pedimos a <Consultorio>…») lo muestra el hub con
 * `listPendingPortalLinkRequests`, no la URL. El `try` es por las dudas (la función ya no tira): un reclamo roto no puede
 * cerrar la sesión que el código acaba de abrir.
 */
async function claimOnPortalSignIn(
  user: { id: string; email: string; emailVerified: boolean },
  next: string,
): Promise<PortalClaimStatus> {
  try {
    const r = await consumePortalClaimOnSignIn(user, next);
    return r?.status ?? null;
  } catch (err) {
    logger.warn("portal.code_verify.claim_failed", { userId: user.id, error: err instanceof Error ? err.name : "unknown" });
    return null;
  }
}

/** Resultado del reclamo en el canje (para el log y los tests); `null` = sin cookie de reclamo. */
export type PortalClaimStatus = "linked" | "already" | "requested" | "refused" | null;

async function signOutLocal(stage: string): Promise<void> {
  let failed = false;
  try {
    const { error } = await getSupabaseServerClient().auth.signOut({ scope: "local" });
    if (error) {
      failed = true;
      logger.warn("portal.code_verify.signout_failed", { stage, status: (error as { status?: number }).status });
    }
  } catch {
    failed = true;
    logger.warn("portal.code_verify.signout_failed", { stage, status: "throw" });
  }
  // Fixer de PP-W2: supabase-js no tira (devuelve `{ error }`) y, con error, NO borra las cookies: la sesión que GoTrue
  // acaba de abrir (de una cuenta staff, superadmin o deshabilitada, C-PP1) se iba en la respuesta. Se borran a mano
  // todas las `sb-*` (incluidos los trozos `.0`, `.1` del token); el resto de las cookies no se toca.
  if (failed) clearSupabaseAuthCookies(stage);
}

function clearSupabaseAuthCookies(stage: string): void {
  try {
    const jar = cookies();
    for (const c of jar.getAll()) if (c.name.startsWith("sb-")) jar.delete(c.name);
  } catch {
    logger.warn("portal.code_verify.cookie_clear_failed", { stage });
  }
}

/**
 * C-PP2 + M1 (PP-W1-FIX). Nunca tira. Orden:
 *  1. `UPDATE … attempts = attempts + 1 WHERE id = <último vivo> AND "issued" = true AND attempts < 5 AND
 *     "expiresAt" > now() RETURNING`. Sin fila → error, SIN llamar a GoTrue. Con `issued = true` en el WHERE, un
 *     challenge del staff (issued=false, C-PP1) nunca llega a `verifyOtp`: GoTrue acepta con `type:"email"` también el
 *     código de un recovery o una invitación (S14/S18), y sin esto el portal canjeaba el recovery pendiente de un
 *     profesional y le abría la sesión sin contraseña ni 2FA (hallazgo 51).
 *  2. `otpPort().verifyEmailOtp(email, code, { issuedAt })`; `issuedAt` sale de la EDAD del challenge medida por la base
 *     (no de su `createdAt` crudo: la columna es TIMESTAMP sin zona y el reloj del server puede no coincidir).
 *  3. ok → re-chequeo de C-PP1 con el userId (`portalAccountDenial`, H-ID-3) y el email que devolvió GoTrue (el email
 *     pudo pasar a ser staff entre el pedido y el canje); si falla, `signOut({ scope: "local" })` y el error único.
 *     Después `consumedAt`, upsert de `UserProfile` (P2002 → signOut, como `/auth/confirm`), reclamo (C-PP3,
 *     `consumePortalClaimOnSignIn`), `linkPortalPatientsOnSignIn`, se limpia el consultorio activo y el destino es
 *     `safePortalNext(next)`.
 */
export async function verifyPortalCodeCore(rawEmail: string, code: string, rawNext: string | null): Promise<PortalCodeVerifyResult> {
  if (portalAuthMode() !== "otp") return { ok: false, reason: "mode_link" };
  const email = normalizeEmail(rawEmail);
  const emailKey = portalOtpEmailKey(email);
  if (!emailKey) return { ok: false, reason: "error" };
  // PP-ZF1 (ZA-1): algo que no puede ser un código (menos de 6 o más de 8 dígitos) no gasta uno de los 5 intentos ni
  // llega a GoTrue. No es un oráculo: la forma es pública y la respuesta es la misma «Código incorrecto o vencido».
  if (!isPortalOtpShape(code)) {
    logger.info("portal.code_verify.rejected", { reason: "shape" });
    return { ok: false, reason: "invalid" };
  }

  let challenge: { id: string; ageMs: number } | undefined;
  try {
    const L = PORTAL_CODE_LIMITS;
    [challenge] = await prisma.$queryRaw<Array<{ id: string; ageMs: number }>>`
      UPDATE "PortalOtpChallenge" SET "attempts" = "attempts" + 1
      WHERE "id" = (
        SELECT "id" FROM "PortalOtpChallenge"
        WHERE "emailKey" = ${emailKey} AND "consumedAt" IS NULL AND "supersededAt" IS NULL
        ORDER BY "createdAt" DESC, "id" DESC
        LIMIT 1
      )
        AND "issued" = true
        AND "attempts" < ${L.maxAttempts}
        AND "expiresAt" > now()
      RETURNING "id", (EXTRACT(EPOCH FROM (now() - "createdAt")) * 1000)::float8 AS "ageMs"`;
  } catch (err) {
    logger.error("portal.code_verify.failed", { stage: "attempt", error: err instanceof Error ? err.name : "unknown" });
    return { ok: false, reason: "error" };
  }
  if (!challenge) {
    logger.info("portal.code_verify.rejected", { reason: "no_challenge" });
    return { ok: false, reason: "no_challenge" };
  }

  const issuedAt = new Date(Date.now() - Math.max(0, challenge.ageMs));
  const v = await otpPort().verifyEmailOtp(email, code, { issuedAt });
  if (!v.ok) {
    logger.info("portal.code_verify.rejected", { reason: v.reason, challengeId: challenge.id });
    return { ok: false, reason: v.reason === "error" ? "port_error" : v.reason };
  }
  const user = v.user;

  // Desde acá hay una sesión de GoTrue abierta en las cookies de la respuesta: TODO camino que no termina en ok la cierra.
  try {
    // El código se gastó en GoTrue (un solo uso, S15): se marca consumido aunque después se rechace la cuenta.
    await prisma.$executeRaw`
      UPDATE "PortalOtpChallenge" SET "consumedAt" = GREATEST(now(), "createdAt")
      WHERE "id" = ${challenge.id} AND "consumedAt" IS NULL`;

    if (!user.email || !sameEmail(user.email, email)) {
      await signOutLocal("email_mismatch");
      logger.warn("portal.code_verify.rejected", { reason: "email_mismatch", userId: user.id, challengeId: challenge.id });
      return { ok: false, reason: "email_mismatch" };
    }
    const block = await portalStaffBlock({ email: user.email, userId: user.id });
    if (block) {
      await signOutLocal(block);
      logger.warn("portal.code_verify.rejected", { reason: block, userId: user.id, challengeId: challenge.id });
      return { ok: false, reason: block };
    }

    try {
      await prisma.userProfile.upsert({
        where: { id: user.id },
        create: { id: user.id, email: user.email.toLowerCase(), fullName: user.fullName, avatarUrl: user.avatarUrl },
        update: { email: user.email.toLowerCase() },
      });
    } catch (err) {
      if (!(err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002")) throw err;
      // Otro UserProfile ya tiene ese email (cuenta recreada en Supabase con id nuevo): mismo trato que /auth/confirm.
      await signOutLocal("profile_conflict");
      logger.warn("portal.code_verify.rejected", { reason: "profile_conflict", userId: user.id });
      return { ok: false, reason: "profile_conflict" };
    }

    const next = safePortalNext(rawNext);
    const linkUser = { id: user.id, email: user.email, emailVerified: !!user.emailConfirmedAt };
    // Reclamo ANTES del vínculo por email (H-CLAIM-2): así el pedido de vínculo (R1) queda atado al turno de la prueba;
    // si PD-15 vinculara primero, el reclamo vería la ficha ya suya y respondería `already` sin escribir.
    const claim = await claimOnPortalSignIn(linkUser, next);
    await linkPortalPatientsOnSignIn(linkUser, next);
    // Decisión 6 (14-oct): todo inicio de sesión limpia el consultorio activo.
    cookies().set(ACTIVE_TENANT_COOKIE, "", { ...ACTIVE_TENANT_COOKIE_OPTIONS, maxAge: 0 });
    logger.info("portal.code_verify.ok", { userId: user.id, challengeId: challenge.id, claim: claim ?? undefined });
    return { ok: true, next, userId: user.id, claim };
  } catch (err) {
    await signOutLocal("exception");
    logger.error("portal.code_verify.failed", { stage: "post_verify", userId: user.id, error: err instanceof Error ? err.name : "unknown" });
    return { ok: false, reason: "error" };
  }
}

// ── Purga diaria (B-4) ─────────────────────────────────────────────────────────────────────────────────────────────

/**
 * B-4 (M27): `PortalOtpChallenge` es operativa (sin el bloqueo de DELETE de D-PP-20). Los contadores miran 1 hora; 2
 * días alcanzan para auditar un abuso. Reloj de la base (como el resto de la tabla). La llama el cron diario
 * (`runDaily` de `lib/cron-jobs-internal.ts`, handoff `PP-OTP (W2) → INT-W2`). Tira si la base falla: la etapa del cron
 * lo registra y sigue con las demás (se reintenta mañana). Idempotente.
 */
export async function runPortalOtpPurge(): Promise<{ deleted: number }> {
  const deleted = await prisma.$executeRaw`
    DELETE FROM "PortalOtpChallenge" WHERE "createdAt" < now() - interval '2 days'`;
  logger.info("cron.daily.portal_otp_purge", { deleted });
  return { deleted };
}

/** Lee la cookie de reclamo (C-PP3) para el pedido del código. Valor crudo; lo valida `requestPortalCodeCore`. */
export function readPortalClaimCookie(): string | null {
  return cookies().get(PORTAL_CLAIM_COOKIE)?.value ?? null;
}
