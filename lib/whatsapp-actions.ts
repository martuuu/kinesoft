"use server";

/**
 * WA-S1 (T6, C-WA9 «Actions», brief §26.5) · Conexión y ajustes de WhatsApp del consultorio.
 *
 * Quién puede qué (WA-D25):
 *   - Conectar, completar, retomar y desconectar: solo el Titular (`account.owner`, no se delega) y con step-up de 2FA.
 *     Es el número con el que el consultorio les escribe a TODOS sus pacientes: el mismo criterio que la cuenta de
 *     Mercado Pago del consultorio (T5). Soporte nunca (`SUPPORT_CAPS` no trae `account.*`).
 *   - Los 3 switches y la prueba: `tenant.sensitive` (Titular o administración; la Secretaría y Facturación no, corte
 *     de staff de T3).
 *
 * Las escrituras van por `lib/whatsapp/account-internal.ts` (canal service, `tenantId` a mano): las tablas de M15 son
 * solo SELECT para `kinesoft_app`. Como ese canal no pasa por `runWithRls`, el modo lectura (consultorio en solo
 * lectura, soporte) se chequea a mano con `assertWritable` y `withReadOnlyResult` lo traduce al copy. Con
 * `WHATSAPP_MODE=off` todas rechazan antes de tocar Meta o la base.
 *
 * El Embedded Signup v4 no redirige: el popup de Meta (o del simulador) le devuelve al MISMO navegador `waba_id`,
 * `phone_number_id` y el `code` (30 s, un solo uso). `startWhatsAppConnect` firma la cookie `kine_wa_signup` (usuario +
 * sesión + consultorio + nonce, 10 min, `path=/configuracion`) y devuelve el nonce; `completeWhatsAppConnect` lo
 * devuelve y el núcleo valida todo antes de escribir.
 *
 * GA WA2 (W2a, WA2-ACT; diseño `wip-20/ga-wa2-design.md` §B, ADR-062). Desde M42c hay dos clases de cuenta y cada
 * action dice sobre cuál opera (`target`: «clinic» | «practitioner», o el `accountId` de una fila):
 *   - Consultorio (Configuración › WhatsApp): como antes. Conectar/retomar/desconectar = `account.owner` + step-up;
 *     switches, prueba y respuesta automática = `tenant.sensitive`.
 *   - Propio (pestaña personal «Mi WhatsApp», `?tab=mi-whatsapp`): el actor con `practitionerId`, nunca en sesión de
 *     soporte; conectar/retomar/desconectar con step-up (D-WA2-5: el número propio también le escribe a pacientes, y
 *     quien conecta paga en Meta, D-WA2-3). Los switches, la prueba y el texto de la respuesta van sin step-up (paridad
 *     con los del consultorio). Nadie conecta POR otro: el target «practitioner» es siempre el profesional del actor.
 *   - El Titular (`account.owner`) ve las cuentas de los profesionales en su panel (estado y `…6789`, nunca el número
 *     completo) y desconecta una con step-up (D-WA2-4); no le cambia ajustes ni texto. Administración ve la pestaña
 *     pero no esa lista.
 *   - Consentimiento por defecto (D-WA2-10): Titular o co-titular (`account.manage`: la matriz de CT-K1 deja
 *     `account.owner` solo al principal, y el diseño dice «Titular/co-titular»), con la declaración aceptada para
 *     prender. Es un dato del `Tenant`: va por `runWithRls` con su audit en la misma tx.
 * `startWhatsAppConnect`, `resumeWhatsAppSetup` y `disconnectWhatsApp` sin argumentos siguen siendo el consultorio: el
 * panel de antes de W3 los llama así.
 */
import { cookies } from "next/headers";
import { revalidateTag } from "next/cache";
import { z } from "zod";
import { assertWritable, getActor, type Actor } from "@/lib/session";
import { capabilitiesForActor } from "@/lib/authz";
import { isActorPractitioner } from "@/lib/practitioner-scope";
import { TENANT_ACCESS_SELECT } from "@/lib/tenant-access";
import { bookingHref } from "@/lib/public-booking-links";
import { isPublicTurneroOpen } from "@/lib/public-booking-internal";
import { getSessionUser } from "@/lib/session-user";
import { requireStepUp } from "@/lib/two-factor-step-up";
import { env, whatsappGraphVersion, whatsappMode } from "@/lib/env";
import { withReadOnlyResult } from "@/lib/read-only-result";
import { runWithRls } from "@/lib/rls";
import { auditInTx } from "@/lib/audit";
import { tags } from "@/lib/cache-tags";
import { logger } from "@/lib/logger";
import { prismaService } from "@/lib/db";
import { phoneField } from "@/lib/phone-schema";
import { WA_SIGNUP_COOKIE, makeSignupState, newSignupNonce, waSignupCookieOptions, waSignupExp } from "@/lib/whatsapp/crypto";
import { signupDialogTarget } from "@/lib/whatsapp/graph";
import {
  completeSignup,
  disconnect,
  getLiveAccountsCached,
  loadAccountView,
  resumeSetup,
  sendTestMessage,
  testsLeftToday,
  updateAutoReplyMessage,
  updateSettings,
  type WaAccountTarget,
} from "@/lib/whatsapp/account-internal";
import { validateAutoReply, type AutoReplyValidation } from "@/lib/whatsapp/auto-reply";
import { WA_AUTO_REPLY_COPY, WA_CONSENT_DEFAULT_COPY } from "@/lib/whatsapp/copy";
import {
  WA_CONNECT_TARGETS,
  WA_SIGNUP_ERROR_COPY,
  WA_TEST_DAILY_LIMIT,
  type WaAutoReplyPreview,
  type WaConnectInput,
  type WaConnectStart,
  type WaConnectTarget,
  type WaConsentDefaultView,
  type WaMyPanel,
  type WaPanel,
  type WaPractitionerAccountRow,
  type WaSetupOutcome,
  type WaTestResult,
} from "@/lib/whatsapp/account-types";
import { WA_CONSENT_DEFAULT_VERSION, WA_TEMPLATE_KEYS, type WaAccountMode, type WaAccountView } from "@/lib/whatsapp/types";
import type { Capability } from "@/lib/capabilities";
import type { ActionResult } from "@/lib/validation";

const COPY = {
  off: "Los avisos por WhatsApp todavía no están habilitados.",
  ownerOnly: "Solo el titular de la cuenta conecta, retoma o desconecta el WhatsApp del consultorio.",
  ownerOnlyOther: "Solo el titular de la cuenta desconecta el número de otro profesional.",
  support: "Desde una sesión de soporte no se conecta ni se desconecta un número de WhatsApp.",
  ownOnly: "Solo un profesional del consultorio conecta su propio número de WhatsApp.",
  ownAccountOnly: "Solo el profesional dueño del número cambia su configuración.",
  sensitiveOnly: "Solo el titular o la administración del consultorio cambian la configuración de WhatsApp.",
  consentDefaultOnly: "Solo el titular o un co-titular cambian los avisos por WhatsApp activados por defecto.",
  invalid: "Pedido inválido.",
  noSession: "No pudimos verificar tu sesión. Volvé a iniciar sesión y probá de nuevo.",
  unavailable: "WhatsApp no está disponible en este momento. Probá de nuevo en unos minutos.",
  noAccount: "Ni el consultorio ni el profesional tienen WhatsApp conectado.",
  noOwnAccount: "No tenés un número de WhatsApp conectado.",
  noCoexistence: "Por ahora no se puede conectar un número que sigue en la app WhatsApp Business: conectalo como número nuevo.",
  testNoAccount: "Conectá WhatsApp (y esperá a que quede «Conectado») antes de mandar una prueba.",
  testLimit: `Ya hiciste las ${WA_TEST_DAILY_LIMIT} pruebas de hoy. Probá de nuevo mañana.`,
} as const;

/** `featureType` del Embedded Signup para la coexistencia (el único valor que acepta `WHATSAPP_SIGNUP_FEATURE`). */
const COEXISTENCE_FEATURE = "whatsapp_business_app_onboarding";

const MetaId = z.string().regex(/^[0-9]{5,25}$/);
const Target = z.enum(WA_CONNECT_TARGETS);
const AccountId = z.string().min(1).max(64);

const ConnectSchema = z.object({ target: Target.default("clinic"), coexistence: z.boolean().default(false) }).strict();

const CompleteSchema = z
  .object({
    code: z.string().min(1).max(2048),
    wabaId: MetaId,
    // GA WA2: opcional. El FINISH de coexistencia solo trae `waba_id`; el núcleo toma el único número del WABA.
    phoneNumberId: MetaId.nullish(),
    nonce: z.string().min(22).max(128),
    target: Target.default("clinic"),
    coexistence: z.boolean().default(false),
  })
  .strict();

const TargetSchema = z.object({ target: Target.default("clinic") }).strict();

const DisconnectSchema = z
  .union([z.object({ accountId: AccountId }).strict(), z.object({ target: Target.default("clinic") }).strict()]);

const SettingsSchema = z
  .object({
    autoBookingNotice: z.boolean().optional(),
    autoReminder: z.boolean().optional(),
    autoReplyText: z.boolean().optional(),
    target: Target.optional(),
  })
  .strict()
  .refine((v) => v.autoBookingNotice !== undefined || v.autoReminder !== undefined || v.autoReplyText !== undefined);

/** Celular (AR o del exterior, D-TEL-3): `phoneField` de C-TEL-2, adopción #21 del diseño. */
const TestSchema = z.object({ phone: phoneField({ mobileOnly: true }), target: Target.optional() }).strict();

const ConsentDefaultSchema = z.object({ on: z.boolean(), accept: z.boolean().optional() }).strict();

const AutoReplySchema = z
  .object({
    accountId: AccountId.optional(),
    // Tope de transporte; el de contenido (600 code points, controles, variables) es `validateAutoReply`.
    autoReplyMessage: z.string().max(4000).nullable(),
  })
  .strict();

// ── Permisos ─────────────────────────────────────────────────────────────────────────────────────────────────

/** Titular, no soporte. Devuelve el copy del rechazo o null. */
async function ownerError(actor: Actor, caps?: ReadonlySet<Capability>): Promise<string | null> {
  if (actor.support) return COPY.support;
  return (caps ?? (await capabilitiesForActor(actor))).has("account.owner") ? null : COPY.ownerOnly;
}

async function sensitiveError(actor: Actor): Promise<string | null> {
  const caps = await capabilitiesForActor(actor);
  return caps.has("tenant.sensitive") ? null : COPY.sensitiveOnly;
}

/** El número propio: el profesional del actor, nunca en soporte (una sesión de soporte no tiene profesional igual). */
function ownTarget(actor: Actor): { target: WaAccountTarget } | { error: string } {
  if (actor.support) return { error: COPY.support };
  // IAM-4a: el id se toma ya chequeado (string), nunca `actor.practitionerId` crudo como valor de una clave.
  const pid = actor.practitionerId;
  if (!pid) return { error: COPY.ownOnly };
  return { target: { kind: "practitioner", practitionerId: pid } };
}

/** Conectar / retomar / desconectar por target: consultorio = Titular; propio = el profesional del actor. */
async function manageTarget(actor: Actor, kind: WaConnectTarget): Promise<{ target: WaAccountTarget } | { error: string }> {
  if (kind === "practitioner") return ownTarget(actor);
  const denied = await ownerError(actor);
  return denied ? { error: denied } : { target: { kind: "clinic" } };
}

/** Switches y prueba por target: consultorio = `tenant.sensitive`; propio = el profesional del actor. */
async function configureTarget(actor: Actor, kind: WaConnectTarget): Promise<{ target: WaAccountTarget } | { error: string }> {
  if (kind === "practitioner") {
    const own = ownTarget(actor);
    return "error" in own ? { error: own.error === COPY.support ? COPY.support : COPY.ownAccountOnly } : own;
  }
  const denied = await sensitiveError(actor);
  return denied ? { error: denied } : { target: { kind: "clinic" } };
}

/** La cuenta viva `accountId` del consultorio del actor, con su dueño. Lectura por el canal de M15 (`tenantId` a mano). */
async function liveAccountOwner(tenantId: string, accountId: string): Promise<{ id: string; practitionerId: string | null } | null> {
  return prismaService.whatsAppAccount.findFirst({
    where: { id: accountId, tenantId, status: { not: "DISCONNECTED" } },
    select: { id: true, practitionerId: true },
  });
}

/** `WHATSAPP_SIGNUP_FEATURE` habilita OFRECER la coexistencia (GA WA2): el `featureType` va por pedido. */
function coexistenceAvailable(): boolean {
  return (process.env.WHATSAPP_SIGNUP_FEATURE?.trim() || env.WHATSAPP_SIGNUP_FEATURE || null) === COEXISTENCE_FEATURE;
}

const isLive = (a: WaAccountView | null): a is WaAccountView => a !== null && a.status !== "DISCONNECTED";

/** Pruebas que le quedan hoy a la cuenta viva de la vista (sin cuenta viva no hay prueba posible: el tope entero). */
async function testsLeftFor(tenantId: string, account: WaAccountView | null): Promise<number> {
  return isLive(account) ? testsLeftToday({ tenantId, accountId: account.id }) : WA_TEST_DAILY_LIMIT;
}

// ── Alta ─────────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * Abre el alta. Orden: permiso → modo → modo lectura → step-up (tira `StepUpRequiredError`: la UI abre el desafío por
 * el digest) → sesión con `session_id` (sin él no hay a qué atar la cookie: falla cerrado, mismo criterio que MP).
 * GA WA2: la cookie lleva el target y la modalidad; el complete tiene que pedir lo mismo. `featureType` de coexistencia
 * solo si se pidió Y el env lo habilita (antes el env lo imponía a toda alta).
 */
export async function startWhatsAppConnect(input?: WaConnectInput): Promise<ActionResult<WaConnectStart>> {
  const actor = await getActor();
  const parsed = ConnectSchema.safeParse(input ?? {});
  if (!parsed.success) return { ok: false, error: COPY.invalid };
  const who = await manageTarget(actor, parsed.data.target);
  if ("error" in who) return { ok: false, error: who.error };
  const mode = whatsappMode();
  if (mode === "off") return { ok: false, error: COPY.off };
  const coexistence = parsed.data.coexistence;
  if (coexistence && !coexistenceAvailable()) return { ok: false, error: COPY.noCoexistence };
  return withReadOnlyResult(async (): Promise<ActionResult<WaConnectStart>> => {
    assertWritable(actor);
    await requireStepUp(actor);
    const user = await getSessionUser();
    if (!user || user.id !== actor.userId || !user.sessionId) return { ok: false, error: COPY.noSession };

    const appId = process.env.WHATSAPP_APP_ID?.trim() || env.WHATSAPP_APP_ID;
    const configId = process.env.WHATSAPP_CONFIG_ID?.trim() || env.WHATSAPP_CONFIG_ID;
    const dialog = signupDialogTarget();
    // Sin App ID / Config ID no hay alta posible: «no disponible», nunca un popup a medias.
    if (!appId || !configId || !dialog) return { ok: false, error: COPY.unavailable };

    const nonce = newSignupNonce();
    const cookie = makeSignupState({
      userId: actor.userId,
      sessionId: user.sessionId,
      tenantId: actor.tenantId,
      nonce,
      exp: waSignupExp(),
      target: who.target,
      coexistence,
    });
    cookies().set(WA_SIGNUP_COOKIE, cookie, waSignupCookieOptions());
    return {
      ok: true,
      data: {
        mode: mode as WaAccountMode,
        appId,
        configId,
        graphVersion: whatsappGraphVersion(),
        feature: coexistence ? COEXISTENCE_FEATURE : null,
        ...(dialog.mode === "fake" ? { fakeDialogUrl: dialog.dialogUrl } : {}),
        nonce,
      },
    };
  });
}

export async function completeWhatsAppConnect(input: {
  code: string;
  wabaId: string;
  /** GA WA2: opcional (FINISH de coexistencia sin número). */
  phoneNumberId?: string | null;
  nonce: string;
  /** GA WA2: el mismo `target` y `coexistence` con que se abrió el alta. Sin valor = consultorio, sin coexistencia. */
  target?: WaConnectTarget;
  coexistence?: boolean;
}): Promise<ActionResult<WaSetupOutcome>> {
  const actor = await getActor();
  const parsed = CompleteSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: COPY.invalid };
  const who = await manageTarget(actor, parsed.data.target);
  if ("error" in who) return { ok: false, error: who.error };
  if (whatsappMode() === "off") return { ok: false, error: COPY.off };
  return withReadOnlyResult(async (): Promise<ActionResult<WaSetupOutcome>> => {
    assertWritable(actor);
    await requireStepUp(actor);
    const { code, wabaId, phoneNumberId, nonce, coexistence } = parsed.data;
    const r = await completeSignup({
      actor: { userId: actor.userId, tenantId: actor.tenantId },
      code,
      wabaId,
      phoneNumberId: phoneNumberId ?? null,
      nonce,
      target: who.target,
      coexistence,
    });
    if (!r.ok) return { ok: false, error: WA_SIGNUP_ERROR_COPY[r.error] };
    return { ok: true, data: r.outcome };
  });
}

export async function resumeWhatsAppSetup(input?: { target?: WaConnectTarget }): Promise<ActionResult<WaSetupOutcome>> {
  const actor = await getActor();
  const parsed = TargetSchema.safeParse(input ?? {});
  if (!parsed.success) return { ok: false, error: COPY.invalid };
  const who = await manageTarget(actor, parsed.data.target);
  if ("error" in who) return { ok: false, error: who.error };
  if (whatsappMode() === "off") return { ok: false, error: COPY.off };
  return withReadOnlyResult(async (): Promise<ActionResult<WaSetupOutcome>> => {
    assertWritable(actor);
    await requireStepUp(actor);
    const r = await resumeSetup({ tenantId: actor.tenantId, target: who.target });
    if (!r.ok) return { ok: false, error: who.target.kind === "practitioner" ? COPY.noOwnAccount : COPY.noAccount };
    return { ok: true, data: r.outcome };
  });
}

/**
 * Desconecta UNA cuenta: por target (el consultorio o el número propio del actor) o por `accountId` (la fila de
 * «Números de los profesionales» del Titular, D-WA2-4). Con `accountId`: la del consultorio = Titular; la propia = su
 * profesional (o el Titular); la de OTRO profesional = solo el Titular. Siempre con step-up.
 */
export async function disconnectWhatsApp(
  input?: { target?: WaConnectTarget } | { accountId: string }
): Promise<ActionResult<{ cancelledMessages: number }>> {
  const actor = await getActor();
  const parsed = DisconnectSchema.safeParse(input ?? {});
  if (!parsed.success) return { ok: false, error: COPY.invalid };
  const data = parsed.data;

  let accountId: string | null = null;
  let target: WaAccountTarget;
  if ("accountId" in data) {
    // El dueño de la fila decide el permiso: hay que leerla, así que el modo va primero (con `off`, 0 sentencias).
    if (whatsappMode() === "off") return { ok: false, error: COPY.off };
    const caps = await capabilitiesForActor(actor);
    const acc = await liveAccountOwner(actor.tenantId, data.accountId);
    // Inexistente, ajena o ya desconectada: mismo rechazo que sin permiso para quien no es Titular (no confirma ids).
    if (!acc) return { ok: false, error: (await ownerError(actor, caps)) ?? COPY.noAccount };
    const mine = !actor.support && isActorPractitioner(actor, acc.practitionerId);
    if (!mine) {
      const denied = await ownerError(actor, caps);
      if (denied) return { ok: false, error: acc.practitionerId === null ? denied : actor.support ? COPY.support : COPY.ownerOnlyOther };
    }
    accountId = acc.id;
    target = acc.practitionerId === null ? { kind: "clinic" } : { kind: "practitioner", practitionerId: acc.practitionerId };
  } else {
    const who = await manageTarget(actor, data.target);
    if ("error" in who) return { ok: false, error: who.error };
    // Desconectar con el modo `off` también se rechaza (C-WA9): sin modo no hay Graph para el unsubscribe, y la cola
    // tampoco manda nada con `off` (re-chequea el modo en cada envío), así que no hay apuro.
    if (whatsappMode() === "off") return { ok: false, error: COPY.off };
    target = who.target;
  }

  return withReadOnlyResult(async (): Promise<ActionResult<{ cancelledMessages: number }>> => {
    assertWritable(actor);
    await requireStepUp(actor);
    let id = accountId;
    if (!id) {
      const acc = await prismaService.whatsAppAccount.findFirst({
        where: {
          tenantId: actor.tenantId,
          practitionerId: target.kind === "practitioner" ? target.practitionerId : null,
          status: { not: "DISCONNECTED" },
        },
        select: { id: true },
      });
      id = acc?.id ?? null;
    }
    const r = id ? await disconnect({ accountId: id, tenantId: actor.tenantId, byUserId: actor.userId }) : null;
    if (!r || !r.ok) return { ok: false, error: target.kind === "practitioner" && !accountId ? COPY.noOwnAccount : COPY.noAccount };
    return { ok: true, data: { cancelledMessages: r.cancelledMessages } };
  });
}

// ── Ajustes, respuesta automática y prueba ───────────────────────────────────────────────────────────────────

export async function updateWhatsAppSettings(input: {
  autoBookingNotice?: boolean;
  autoReminder?: boolean;
  autoReplyText?: boolean;
  /** GA WA2: sin valor = el consultorio. */
  target?: WaConnectTarget;
}): Promise<ActionResult> {
  const actor = await getActor();
  const parsed = SettingsSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: COPY.invalid };
  const { target: kind = "clinic", ...patch } = parsed.data;
  const who = await configureTarget(actor, kind);
  if ("error" in who) return { ok: false, error: who.error };
  if (whatsappMode() === "off") return { ok: false, error: COPY.off };
  return withReadOnlyResult(async (): Promise<ActionResult> => {
    assertWritable(actor);
    const r = await updateSettings({ tenantId: actor.tenantId, target: who.target, patch });
    if (!r.ok) return { ok: false, error: kind === "practitioner" ? COPY.noOwnAccount : COPY.noAccount };
    return { ok: true, data: undefined };
  });
}

function autoReplyError(v: Exclude<AutoReplyValidation, { ok: true }>): string {
  return v.error === "unknown_var" ? WA_AUTO_REPLY_COPY.errors.unknown_var(v.unknown ?? []) : WA_AUTO_REPLY_COPY.errors[v.error];
}

/**
 * GA WA2 (D-WA2-13) · Texto propio de la respuesta automática de UNA cuenta. Sin `accountId` = la del consultorio.
 * Consultorio: `tenant.sensitive` (como los switches). Propia: solo su profesional (el Titular la ve, no la escribe:
 * D-WA2-4). `validateAutoReply` corre acá y otra vez en el núcleo; vacío = el texto de siempre (`autoReplyMessage: null`).
 */
export async function updateWhatsAppAutoReply(input: {
  accountId?: string;
  autoReplyMessage: string | null;
}): Promise<ActionResult<{ autoReplyMessage: string | null }>> {
  const actor = await getActor();
  const parsed = AutoReplySchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: COPY.invalid };
  if (whatsappMode() === "off") return { ok: false, error: COPY.off };
  const v = validateAutoReply(parsed.data.autoReplyMessage);
  if (!v.ok) return { ok: false, error: autoReplyError(v) };

  const acc = parsed.data.accountId
    ? await liveAccountOwner(actor.tenantId, parsed.data.accountId)
    : await prismaService.whatsAppAccount.findFirst({
        where: { tenantId: actor.tenantId, practitionerId: null, status: { not: "DISCONNECTED" } },
        select: { id: true, practitionerId: true },
      });
  if (acc === null || acc.practitionerId === null) {
    const denied = await sensitiveError(actor);
    if (denied) return { ok: false, error: denied };
    if (!acc) return { ok: false, error: COPY.noAccount };
  } else if (actor.support || !isActorPractitioner(actor, acc.practitionerId)) {
    return { ok: false, error: actor.support ? COPY.support : COPY.ownAccountOnly };
  }
  return withReadOnlyResult(async (): Promise<ActionResult<{ autoReplyMessage: string | null }>> => {
    assertWritable(actor);
    const r = await updateAutoReplyMessage({ tenantId: actor.tenantId, accountId: acc.id, autoReplyMessage: v.value });
    if (!r.ok) return { ok: false, error: r.error === "invalid" ? autoReplyError(r.validation) : COPY.noAccount };
    return { ok: true, data: { autoReplyMessage: r.value } };
  });
}

export async function sendWhatsAppTest(input: { phone: string; target?: WaConnectTarget }): Promise<ActionResult<WaTestResult>> {
  const actor = await getActor();
  const parsed = TestSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? COPY.invalid };
  const who = await configureTarget(actor, parsed.data.target ?? "clinic");
  if ("error" in who) return { ok: false, error: who.error };
  if (whatsappMode() === "off") return { ok: false, error: COPY.off };
  const phoneE164 = parsed.data.phone;
  if (!phoneE164) return { ok: false, error: COPY.invalid };
  return withReadOnlyResult(async (): Promise<ActionResult<WaTestResult>> => {
    assertWritable(actor);
    const r = await sendTestMessage({ tenantId: actor.tenantId, userId: actor.userId, phoneE164, target: who.target });
    if (!r.ok) {
      return { ok: false, error: r.error === "limit" ? COPY.testLimit : r.error === "no_account" ? COPY.testNoAccount : COPY.unavailable };
    }
    return { ok: true, data: { status: r.status, errorCode: r.errorCode, testsLeftToday: r.testsLeftToday } };
  });
}

// ── Consentimiento por defecto (B2, D-WA2-10) ────────────────────────────────────────────────────────────────

async function readConsentDefault(tenantId: string, canManage: boolean): Promise<WaConsentDefaultView | null> {
  return (await readPanelTenant(tenantId, canManage)).consentDefault;
}

/**
 * La fila del Tenant que leen los paneles, en UNA sentencia: el consentimiento por defecto y los datos de la vista previa
 * de la respuesta automática (handoff de WA2-U-CLINIC; misma regla que `loadReplyContext` de `reply-internal.ts`: el
 * turnero solo si está abierto, `isPublicTurneroOpen`).
 */
async function readPanelTenant(
  tenantId: string,
  canManage: boolean
): Promise<{ consentDefault: WaConsentDefaultView | null; autoReplyPreview: WaAutoReplyPreview | null }> {
  const t = await runWithRls(tenantId, (tx) =>
    tx.tenant.findFirst({
      where: { id: tenantId },
      select: {
        waConsentDefault: true,
        waConsentDefaultAt: true,
        waConsentDefaultVersion: true,
        name: true,
        slug: true,
        phone: true,
        whatsapp: true,
        publicEmail: true,
        publicBookingEnabled: true,
        ...TENANT_ACCESS_SELECT,
      },
    })
  );
  if (!t) return { consentDefault: null, autoReplyPreview: null };
  return {
    consentDefault: {
      on: t.waConsentDefault,
      at: t.waConsentDefaultAt?.toISOString() ?? null,
      version: t.waConsentDefaultVersion,
      canManage,
    },
    autoReplyPreview: {
      clinicName: t.name,
      phone: t.phone,
      whatsapp: t.whatsapp,
      email: t.publicEmail,
      turneroUrl: isPublicTurneroOpen(t) ? `${env.NEXT_PUBLIC_APP_URL.replace(/\/+$/, "")}${bookingHref(t.slug)}` : null,
    },
  };
}

/**
 * Prende o apaga «Avisos por WhatsApp activados por defecto». Prender exige `accept: true` de la declaración
 * `WA_CONSENT_DEFAULT_VERSION` (texto `WA_CONSENT_DEFAULT_DECLARATION`) y estampa los tres sellos (CHECK
 * `Tenant_waConsentDefault_check`); apagar no los borra (rastro de quién aceptó qué). Pedir el estado que ya tiene no
 * escribe ni audita. Audit `tenant.whatsapp_consent_default` en la MISMA tx del update (molde `lib/clinic-contact.ts`).
 * Después del commit revalida `tags.whatsappAccount(tenantId)`: las pantallas que pretildan la casilla leen el flag
 * junto con las cuentas (`whatsAppPatientUiFlags`), así que un cache con ese tag no puede quedar con el valor viejo.
 */
export async function setWhatsAppConsentDefault(input: { on: boolean; accept?: boolean }): Promise<ActionResult<WaConsentDefaultView>> {
  const actor = await getActor();
  const parsed = ConsentDefaultSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: COPY.invalid };
  if (actor.support) return { ok: false, error: COPY.consentDefaultOnly };
  const caps = await capabilitiesForActor(actor);
  if (!caps.has("account.manage")) return { ok: false, error: COPY.consentDefaultOnly };
  if (whatsappMode() === "off") return { ok: false, error: COPY.off };
  const { on, accept } = parsed.data;
  if (on && accept !== true) return { ok: false, error: WA_CONSENT_DEFAULT_COPY.acceptRequired };

  return withReadOnlyResult(async (): Promise<ActionResult<WaConsentDefaultView>> => {
    assertWritable(actor);
    const r = await runWithRls(actor.tenantId, async (tx) => {
      // FOR UPDATE: dos clics (o el Titular y un co-titular a la vez) no auditan dos cambios del mismo estado.
      const rows = await tx.$queryRaw<{ waConsentDefault: boolean }[]>`
        SELECT "waConsentDefault" FROM "Tenant" WHERE "id" = ${actor.tenantId} FOR UPDATE`;
      if (rows.length === 0) return null;
      if (rows[0].waConsentDefault === on) return { changed: false };
      const now = new Date();
      await tx.tenant.update({
        where: { id: actor.tenantId },
        data: on
          ? { waConsentDefault: true, waConsentDefaultAt: now, waConsentDefaultByUserId: actor.userId, waConsentDefaultVersion: WA_CONSENT_DEFAULT_VERSION }
          : { waConsentDefault: false },
      });
      await auditInTx(tx, {
        tenantId: actor.tenantId,
        actorId: actor.userId,
        action: "tenant.whatsapp_consent_default",
        entity: "Tenant",
        entityId: actor.tenantId,
        payload: on ? { on: true, version: WA_CONSENT_DEFAULT_VERSION, accepted: true } : { on: false },
      });
      return { changed: true };
    });
    if (!r) return { ok: false, error: COPY.invalid };
    if (r.changed) {
      try {
        revalidateTag(tags.whatsappAccount(actor.tenantId));
      } catch (err) {
        logger.warn("whatsapp.consent_default.revalidate_failed", { tenantId: actor.tenantId, error: (err as Error)?.name });
      }
    }
    const view = await readConsentDefault(actor.tenantId, true);
    if (!view) return { ok: false, error: COPY.invalid };
    return { ok: true, data: view };
  });
}

// ── Paneles ──────────────────────────────────────────────────────────────────────────────────────────────────

const lastDigits = (phone: string | null): string | null => {
  const d = (phone ?? "").replace(/\D/g, "");
  return d.length >= 4 ? d.slice(-4) : null;
};

/** «Números de los profesionales» (D-WA2-4): las cuentas vivas propias, sin el número completo ni ids de Meta. */
async function loadPractitionerAccountRows(tenantId: string): Promise<WaPractitionerAccountRow[]> {
  const rows = await runWithRls(tenantId, (tx) =>
    tx.whatsAppAccount.findMany({
      where: { tenantId, practitionerId: { not: null }, status: { not: "DISCONNECTED" } },
      orderBy: [{ connectedAt: "asc" }, { id: "asc" }],
      select: {
        id: true,
        practitionerId: true,
        status: true,
        displayPhone: true,
        coexistence: true,
        qualityRating: true,
        connectedAt: true,
        practitioner: { select: { user: { select: { fullName: true } } } },
        templates: { select: { status: true } },
      },
    })
  );
  return rows.map((a) => ({
    accountId: a.id,
    practitionerId: a.practitionerId as string,
    practitionerName: a.practitioner?.user.fullName?.trim() || "Profesional",
    status: a.status,
    phoneLast4: lastDigits(a.displayPhone),
    coexistence: a.coexistence,
    qualityRating: a.qualityRating,
    templatesApproved: a.templates.filter((t) => t.status === "APPROVED").length,
    templatesTotal: WA_TEMPLATE_KEYS.length,
    connectedAt: a.connectedAt.toISOString(),
  }));
}

/** Configuración → WhatsApp. `null` = el actor no ve la pestaña (sin `tenant.sensitive`). Nunca token ni PIN. */
export async function getWhatsAppPanel(): Promise<WaPanel | null> {
  const actor = await getActor();
  const caps = await capabilitiesForActor(actor);
  if (!caps.has("tenant.sensitive")) return null;
  const canManage = !actor.support && caps.has("account.owner");
  const account = await loadAccountView(actor.tenantId);
  const [left, tenantRow, practitionerAccounts] = await Promise.all([
    testsLeftFor(actor.tenantId, account),
    readPanelTenant(actor.tenantId, !actor.support && caps.has("account.manage")),
    canManage ? loadPractitionerAccountRows(actor.tenantId) : Promise.resolve([]),
  ]);
  return {
    mode: whatsappMode(),
    account,
    canManage,
    canConfigure: true,
    testsLeftToday: left,
    coexistenceAvailable: coexistenceAvailable(),
    consentDefault: tenantRow.consentDefault,
    autoReplyPreview: tenantRow.autoReplyPreview,
    practitionerAccounts,
  };
}

/**
 * Pestaña personal «Mi WhatsApp» (`?tab=mi-whatsapp`). `null` = el actor no tiene profesional en este consultorio (no
 * hay número propio posible). En soporte, solo lectura (`canManage: false`). `clinicHasActive`: el consultorio tiene
 * una cuenta ACTIVE en el modo vigente, así que la propia queda de respaldo (copy `clinicHasActive`).
 */
export async function getMyWhatsAppPanel(): Promise<WaMyPanel | null> {
  const actor = await getActor();
  const pid = actor.practitionerId;
  if (!pid) return null;
  const mode = whatsappMode();
  const account = await loadAccountView(actor.tenantId, { kind: "practitioner", practitionerId: pid });
  const [left, clinic, tenantRow] = await Promise.all([
    testsLeftFor(actor.tenantId, account),
    mode === "off" ? Promise.resolve(null) : getLiveAccountsCached(actor.tenantId).then((a) => a.clinic),
    mode === "off" ? Promise.resolve(null) : readPanelTenant(actor.tenantId, false),
  ]);
  return {
    mode,
    account,
    clinicHasActive: clinic !== null && clinic.status === "ACTIVE" && clinic.mode === mode,
    coexistenceAvailable: coexistenceAvailable(),
    canManage: !actor.support,
    testsLeftToday: left,
    autoReplyPreview: tenantRow?.autoReplyPreview ?? null,
  };
}
