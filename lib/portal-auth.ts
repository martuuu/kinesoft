"use server";

/**
 * IAM-3c · ingreso al portal del paciente con un link por email (además de Google; IAM-D5, plan §19.4).
 *
 * Por qué: el portal solo tenía «Ingresar con Google» y mucha gente no tiene (o no quiere usar) una cuenta
 * de Google. El link sale como en el resto del bloque IAM (ADR: la app manda los mails; Supabase solo emite
 * tokens): `admin.generateLink(magiclink)` vía `issueAccessLink` + mail propio `portal_magic_link` con link a
 * NUESTRO `/auth/confirm` (resistente a escáneres: GET no canjea, ver `app/auth/confirm/route.ts`).
 *
 * Sin oráculo: la respuesta es SIEMPRE la misma (`PORTAL_LINK_SENT`), haya ficha o no, sea staff o no, falle
 * GoTrue o el mail. Los únicos errores visibles son el formato del email y el rate limit, que aplican igual
 * exista o no la ficha. Quién recibe el link y por qué (sin cuenta → GoTrue la crea [S4]) está en
 * `lib/portal-auth-internal.ts`.
 *
 * El vínculo `Patient.userId` NO se hace acá (el pedido es anónimo: nadie probó todavía ser dueño del
 * email): lo hace el inicio de sesión con el email ya verificado (`linkPortalPatientsOnSignIn`, AUDIT §5.8).
 *
 * ES4 S24v (brief §3.4): acepta `t`, el token de la invitación del consultorio, cuando el pedido sale de
 * `/portal/vincular` (el magic link de la invitación vence en 1 h; el token, en 7 días). Si el token es válido y es
 * para ESTE email, el link vuelve a `/portal/vincular?t=…` (donde se vincula con un clic); si no (vencido, alterado,
 * de otro email), se ignora y todo sigue como sin token. La respuesta no cambia en ningún caso (sin oráculo: no dice
 * si el token valía ni para quién era). El token no decide A QUIÉN se manda: eso sigue siendo
 * `resolvePortalLinkTarget` (solo emails con ficha; un magiclink a un email sin cuenta la crea [S4]).
 */
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { z } from "zod";
import { hashKeyPart, rateLimitAll, rateLimitedMessage } from "@/lib/rate-limit";
import { clientIp } from "@/lib/client-ip";
import { issueAccessLink } from "@/lib/identity/access-link";
import { sendEmail } from "@/lib/email";
// Registra el sink de EmailLog (cada emisor de mails lo importa: ver lib/email/log.ts).
import "@/lib/email/log";
import { portalMagicLinkEmail } from "@/lib/email/templates";
import {
  PORTAL_CODE_INVALID,
  PORTAL_CODE_LIMITS,
  PORTAL_CODE_SENT,
  readPortalClaimCookie,
  requestPortalCodeCore,
  resolvePortalLinkTarget,
  verifyPortalCodeCore,
  waitPortalCodeFloor,
  type PortalCodeRequested,
} from "@/lib/portal-auth-internal";
import { PORTAL_OTP_TTL_MINUTES } from "@/lib/identity/otp-port";
import { portalEmailHash, readPortalInviteToken } from "@/lib/portal-invite-token";
import { portalVincularPath } from "@/lib/portal-vincular-copy";
import { portalReturnPath, portalReturnSection } from "@/lib/portal-nav";
import { logger } from "@/lib/logger";
import type { ActionResult } from "@/lib/validation";

/** Mismo texto en todos los casos (sin oráculo). «1 hora» = `SUPABASE_LINK_TTL_COPY` de las plantillas. */
const PORTAL_LINK_SENT = "Si tu email está registrado en un consultorio, te mandamos un link para entrar. Vence en 1 hora.";

const PortalLinkInput = z.object({
  email: z.string().trim().toLowerCase().email("Ingresá un email válido.").max(120),
  // El slug solo elige el destino y el remitente; uno inválido se ignora (no es un error del paciente).
  slug: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z0-9-]{1,64}$/)
    .optional()
    .catch(undefined),
  // Token de invitación (S24v). Uno inválido se ignora igual que el slug: nunca es un error visible.
  t: z.string().max(1024).optional().catch(undefined),
});

export async function requestPortalLink(formData: FormData): Promise<ActionResult<{ message: string }>> {
  const rawSlug = formData.get("slug");
  const parsed = PortalLinkInput.safeParse({
    email: String(formData.get("email") ?? ""),
    slug: typeof rawSlug === "string" && rawSlug.trim() ? rawSlug : undefined,
    t: typeof formData.get("t") === "string" && formData.get("t") ? formData.get("t") : undefined,
  });
  if (!parsed.success) {
    return { ok: false, error: "Ingresá un email válido.", fieldErrors: parsed.error.flatten().fieldErrors };
  }
  const { email } = parsed.data;
  const slug = parsed.data.slug ?? null;

  // Por IP (5 cada 10 min) y por hash del email (3 por hora): rotando IPs no se bombardea un buzón, y el
  // límite aplica exista o no la ficha (no filtra nada). Mismo criterio que forgot/signup (IAM-2c).
  const limited = await rateLimitAll([
    { key: `portal-link:ip:${clientIp(headers())}`, limit: 5, windowMs: 600_000 },
    { key: `portal-link:email:${hashKeyPart(email)}`, limit: 3, windowMs: 3_600_000 },
  ]);
  if (!limited.ok) return { ok: false, error: rateLimitedMessage(limited.retryAfterMs) };

  const done = { ok: true as const, data: { message: PORTAL_LINK_SENT } };

  let target: Awaited<ReturnType<typeof resolvePortalLinkTarget>>;
  try {
    target = await resolvePortalLinkTarget(email, slug);
  } catch (err) {
    // Una falla de la base no puede cambiar la respuesta (sería un oráculo por timing de errores).
    logger.error("portal.link_request.lookup_failed", { error: err instanceof Error ? err.name : "unknown" });
    return done;
  }
  if (target.kind === "skip") {
    logger.info("portal.link_request.skipped", { reason: target.reason });
    return done;
  }

  // El token solo cambia el destino, y solo si es para este email (hash del email normalizado).
  const claims = readPortalInviteToken(parsed.data.t);
  // FC-4i: `n` (allow-list) solo afina el destino DENTRO del consultorio que resolvió el server (el del slug, donde
  // tiene ficha); al portal general nunca se le agrega nada.
  const section = portalReturnSection(formData.get("n"));
  const next =
    claims && parsed.data.t && claims.emailHash === portalEmailHash(email)
      ? portalVincularPath(parsed.data.t)
      : target.slug && section
        ? portalReturnPath(target.slug, section)
        : target.next;

  const link = await issueAccessLink({ email, kind: "magiclink", next });
  if (!link.ok) {
    logger.warn("portal.link_request.link_failed", { code: link.code });
    return done;
  }
  const r = await sendEmail({
    ...portalMagicLinkEmail({ tenantName: target.tenant?.name ?? null, url: link.url }),
    kind: "portal_magic_link",
    to: email,
    tenantId: target.tenant?.id ?? null,
    entity: target.patientId ? "Patient" : null,
    entityId: target.patientId,
    fromName: target.tenant?.name ?? null,
    replyTo: target.tenant?.publicEmail || null,
  });
  if (!r.ok) logger.warn("portal.link_request.email_not_sent", { transport: r.transport, reason: r.reason });
  return done;
}

// ══ PP-OTP (W2) · ingreso con código de 6 a 8 dígitos (C-PP1, C-PP2) ════════════════════════════════════════════════
// Toda la lógica vive en `lib/portal-auth-internal.ts` (fuera del `"use server"`: no queda expuesta como RPC y se testea
// la función real). Acá solo se lee lo que NO puede venir del navegador (IP, cookie de reclamo), se valida la forma y
// se aplica el piso de tiempo. Con `PORTAL_AUTH_MODE=link` (default) las dos responden como siempre y no hacen nada.

const CodeRequestInput = z.object({
  email: z.string().trim().toLowerCase().email("Ingresá un email válido.").max(120),
});

/**
 * Pide el código. FormData: `email`. Respuesta ÚNICA (C-PP2) para todo email y todo motivo (staff, superadmin,
 * deshabilitado, sin ficha, límite, reenvío antes de los 60 s, GoTrue o mail caídos): el único error visible es el formato
 * del email, que no depende de quién es. `resendAfterSec` es fijo: la UI habilita «Reenviar» a los 60 s.
 */
export async function requestPortalCode(formData: FormData): Promise<ActionResult<PortalCodeRequested>> {
  const startedAt = Date.now();
  const parsed = CodeRequestInput.safeParse({ email: String(formData.get("email") ?? "") });
  if (!parsed.success) {
    return { ok: false, error: "Ingresá un email válido.", fieldErrors: parsed.error.flatten().fieldErrors };
  }
  await requestPortalCodeCore(parsed.data.email, { ip: clientIp(headers()), claimCookie: readPortalClaimCookie() });
  await waitPortalCodeFloor(startedAt);
  return {
    ok: true,
    data: { message: PORTAL_CODE_SENT, resendAfterSec: PORTAL_CODE_LIMITS.resendAfterSec, ttlMinutes: PORTAL_OTP_TTL_MINUTES },
  };
}

const CodeVerifyInput = z.object({
  email: z.string().trim().toLowerCase().email().max(120),
  // Con margen para «123 456» o «123-456» pegado: el puerto limpia espacios y guiones y rechaza lo demás.
  code: z.string().max(20),
  next: z.string().max(2048).optional(),
});

/**
 * Canjea el código. FormData: `email` (el mismo del pedido), `code`, `next` (opcional; se sanea con `safePortalNext`:
 * solo `/portal…`). Si sale bien NO vuelve: `redirect(next)` (303 en una action) con la sesión ya en las cookies. Si no,
 * `{ ok:false, error: "Código incorrecto o vencido" }`, siempre el mismo.
 *
 * CF6d QF-PORT (C-QF-PORT): `| undefined` declarado porque el `redirect` resuelve `undefined` en el cliente (Next 14);
 * el form lo trata como «navegando» y no lee `.ok` (antes: TypeError → «Algo falló al guardar» hasta navegar).
 */
export async function verifyPortalCode(formData: FormData): Promise<ActionResult<never> | undefined> {
  const startedAt = Date.now();
  const parsed = CodeVerifyInput.safeParse({
    email: String(formData.get("email") ?? ""),
    code: String(formData.get("code") ?? ""),
    next: typeof formData.get("next") === "string" ? String(formData.get("next")) : undefined,
  });
  const r = parsed.success
    ? await verifyPortalCodeCore(parsed.data.email, parsed.data.code, parsed.data.next ?? null)
    : ({ ok: false, reason: "invalid" } as const);
  if (r.ok) redirect(r.next);
  await waitPortalCodeFloor(startedAt);
  return { ok: false, error: PORTAL_CODE_INVALID };
}
