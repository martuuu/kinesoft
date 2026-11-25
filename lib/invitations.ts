"use server";

/**
 * Invitaciones de equipo — las gestionan el OWNER y el ADMIN (IAM-D3).
 *
 * Flujo (IAM-2a, desde el hallazgo del 14-oct, §19.1 puntos 3 y 4):
 *   1. En Configuración → Usuarios se carga email + nombre + apellido + rol.
 *   2. `createInvitation` guarda la `Invitation` con el HASH de un token al azar
 *      (7 días) y manda el mail `staff_invite` con NUESTRO link
 *      `${APP_URL}/invite/<token>` por `sendEmail` (Resend en prod).
 *   3. El invitado abre `/invite/<token>`: crea su cuenta ahí (IAM-2b) o, si ya
 *      tiene, entra y acepta.
 *
 * Por qué ya no se usa Supabase acá: el mail salía con la invitación de Auth
 * de Supabase (flujo implícito con los tokens en `#`, que el server nunca ve;
 * GoTrue reemplazaba el `redirectTo` por la Site URL = localhost; plantilla
 * genérica sin marca; SMTP default que no entrega a externos) y además CREABA
 * el usuario de Auth en el momento de invitar: si después se revocaba o vencía,
 * quedaba una cuenta muerta con el email «tomado», y el `signUp` posterior del
 * invitado no mandaba nada (§19.1 punto 4). ADR del bloque IAM: la app manda
 * todos los mails; Supabase solo emite tokens, y una invitación de equipo ni
 * siquiera necesita token de Supabase: el token es nuestro.
 *
 * Reglas de tokens (C-IAM5):
 *   - «Reenviar» (`resendInvitation`, y re-invitar el mismo email): token nuevo,
 *     el hash anterior pasa a `priorTokens` y el link del mail anterior SIGUE
 *     valiendo. Antes rotaba y el primer link daba 404.
 *   - «Generar link nuevo» (`regenerateInvitationUrl`): token nuevo y
 *     `priorTokens = []`: anula todos los links anteriores (para cuando un link
 *     se compartió donde no debía).
 *   - «Anular» (`revokeInvitation`): `revokedAt` + `revokedById`; la fila queda
 *     como historia y el link deja de valer (`findInvitationByRawToken` la
 *     devuelve con status "revoked").
 * Cada envío deja `lastSentAt`/`sendCount` en la fila y una fila en `EmailLog`
 * (sink de `@/lib/email/log`), que es lo que la UI muestra como «estado».
 */
import { revalidatePath, revalidateTag } from "next/cache";
import type { Role } from "@prisma/client";
import { z } from "zod";
import { runWithRls } from "@/lib/rls";
import { getActor, writableError, type Actor } from "@/lib/session";
import { capabilitiesForActor, requireAccountManage, requireAccountOwner, requireTenantSensitive } from "@/lib/authz";
import { requireStepUp } from "@/lib/two-factor-step-up";
import { withSupportWritable } from "@/lib/support-writable";
import { withReadOnlyResult } from "@/lib/read-only-result";
import { tags } from "@/lib/cache-tags";
import {
  PRINCIPAL_ONLY_MESSAGE,
  ROLE_CHANGE_RACE_MESSAGE,
  RoleChangeRaceError,
  changeMemberRoleInTx,
  reactivateMemberInTx,
  archiveMemberInTx,
  revokeInvitationInTx,
  runTeamTx,
  setMemberClinicalInTx,
  setMemberCoOwnerInTx,
  setMemberGrantsInTx,
  suspendMemberInTx,
  teamCreateInvitation,
  teamReissueInvitation,
  teamSendMemberPasswordReset,
} from "@/lib/team-internal";
import type { ActionResult } from "@/lib/validation";
import type { ArchiveDone } from "@/lib/archive-types";
import type {
  InvitationRow,
  InvitationSendResult,
  MemberPasswordResetResult,
  SetMemberClinicalInput,
  SetMemberGrantsInput,
  SuspendMemberResult,
  TeamActorCtx,
  TeamMemberRow,
} from "@/lib/invitations-types";
import { listPendingInvitationsInTx, listTeamMembersInTx } from "@/lib/invitations-read";

/**
 * Quién gestiona el equipo: quien tiene `tenant.sensitive` (IAM-D3 → PL-3b → T3). T3 (C-AS1, decisión 3 del 19-oct):
 * la Secretaria (y Facturación) con «Configuración» ya no gestiona el equipo: con `tenant.admin` invitaba gente y le
 * cambiaba el rol a cualquiera que no atendiera. El Titular, el Administrador/a o el Profesional con «Configuración»
 * sí (decisión 4). Lo que sigue es la historia de PL-3b (donde dice `tenant.admin`, hoy rige `tenant.sensitive`).
 *
 * Antes era «OWNER o ADMIN» por ROL; desde PL-1b (C-PL5) «Configuración» es una delegación (`grantSettings`) que el Titular da a CUALQUIER rol y le saca a un
 * ADMIN, así que el rol solo ya no decía quién configura: `/configuracion` deja entrar a todo `tenant.admin` y su
 * página llama `listTeamMembers()`, que a un Profesional con «Configuración» le tiraba Forbidden (500 de la página),
 * mientras un ADMIN al que le sacaron la delegación seguía gestionando el equipo por las actions.
 * Quien no es Titular actúa con los límites del ADMIN (`actorRole: "ADMIN"`): no toca la membresía del Titular, no lo
 * transfiere y no recibe la URL de la invitación (es una credencial: le alcanza con «Reenviar»). El Titular sale de
 * `account.owner` (solo el OWNER, nunca por delegación).
 * CF3b (M23): el co-titular tiene `tenant.sensitive` (lo del Titular) pero NO `account.owner` (CT-K1), así que entra
 * acá como ADMIN: gestiona a los demás como el Titular y nada sobre el principal (las reglas del co-titular viven en
 * `lib/team-internal.ts`, cabecera de `PRINCIPAL_ONLY_MESSAGE`).
 */
async function requireTeamManager(): Promise<{ actor: Actor; role: "OWNER" | "ADMIN" }> {
  const actor = await getActor();
  // BO2-E (decisión 3): soporte gestiona usuarios/equipo desde Configuración con los límites del ADMIN (no toca al
  // OWNER, no lo transfiere, no recibe la URL de la invitación). `SUPPORT_CAPS` tiene `tenant.sensitive` y nunca
  // `account.*`. La escritura igual exige `withSupportWritable` en cada action.
  if (actor.support) return { actor, role: "ADMIN" as const };
  // T3 (C-AS1): `requireTenantSensitive` con su copy default (la misma barrera que el turnero y «quién ve la HC»).
  // Devuelve el Actor ya resuelto (cacheado por request) y las capacidades salen de la misma caché.
  await requireTenantSensitive();
  const caps = await capabilitiesForActor(actor);
  return { actor, role: caps.has("account.owner") ? "OWNER" : "ADMIN" };
}

/** C-BO8: el contexto de los núcleos de `lib/team-internal.ts` para quien gestiona desde Configuración. */
function tenantCtx(actor: Actor, role: "OWNER" | "ADMIN"): TeamActorCtx {
  return {
    via: "tenant",
    tenantId: actor.tenantId,
    actorUserId: actor.userId,
    actorRole: role,
    actorRef: null,
    ...(actor.support ? { support: true } : {}),
  };
}

function fallbackTenant(actor: Actor) {
  return { name: actor.tenantName, vertical: actor.entitlements.vertical };
}

/**
 * Después de cambiar el equipo: la pantalla de Configuración y la lista de profesionales de la agenda (cacheada por
 * tag; A2b-S-cfg: sin esto un cambio de equipo tardaba hasta el TTL en verse).
 */
function revalidateTeam(tenantId: string, practitioners: boolean) {
  revalidatePath("/configuracion");
  if (practitioners) {
    revalidateTag(tags.practitioners(tenantId));
    // DIR-2b (C-DIR4): suspender/reactivar/sacar un miembro cambia quién es reservable → quién aparece en el directorio.
    revalidateTag(tags.directory());
    // GA WA2 ZF1 (ZA-2): y quién es remitente de WhatsApp: la cuenta propia de un profesional suspendido o archivado sale
    // de `getLiveAccountsCached(...).byPractitioner` en el acto, no al vencer el TTL ([GA-WA2-ZF1-4]).
    revalidateTag(tags.whatsappAccount(tenantId));
  }
}

// PF2-d: las consultas y el mapeo viven en lib/invitations-read.ts (el loader de `/configuracion` las corre dentro de
// su tx única, con el mismo criterio de acceso). Acá queda la barrera (`requireTeamManager`) y la tx propia.
export async function listTeamMembers(): Promise<TeamMemberRow[]> {
  const { actor } = await requireTeamManager();
  return runWithRls(actor.tenantId, (tx) => listTeamMembersInTx(tx, actor.tenantId, actor.userId));
}

/**
 * Invitaciones sin aceptar ni anular (vigentes y vencidas: una vencida se
 * puede reenviar), con el estado de envío real: `lastSentAt`, `sendCount` y el
 * último intento de `EmailLog` (IAM-2a). Antes la lista solo decía «pendiente»
 * y el OWNER no tenía forma de saber si el mail había salido.
 */
export async function listPendingInvitations(): Promise<InvitationRow[]> {
  const { actor } = await requireTeamManager();
  return runWithRls(actor.tenantId, (tx) => listPendingInvitationsInTx(tx, actor.tenantId, new Date()));
}

const InviteInput = z.object({
  email: z.string().email("Email inválido").max(120),
  firstName: z.string().trim().min(1, "Nombre requerido").max(80),
  lastName: z.string().trim().min(1, "Apellido requerido").max(80),
  role: z.enum(["PRACTITIONER", "ADMIN", "ASSISTANT", "BILLING"]).default("PRACTITIONER"),
  specialty: z.string().trim().max(80).optional().or(z.literal("")),
  // «¿Atiende?»: lo fija el rol (§20.17; el Administrador/a nunca atiende). Ver `InviteCoreInput.clinical` en lib/team-internal.ts.
  clinical: z.boolean().optional(),
});

const IdInput = z.string().min(1).max(64);

const RoleInput = z.enum(["OWNER", "ADMIN", "PRACTITIONER", "ASSISTANT", "BILLING"]);

const TRANSFER_VIA_ACTION_MESSAGE = "Para transferir la titularidad usá «Transferir titularidad»: pide confirmar con tu código.";
// CF3b: desde M23 hay co-titulares, así que lo que es SOLO del OWNER dice «principal» (el co-titular también es titular).
const OWNER_ONLY_MESSAGE = PRINCIPAL_ONLY_MESSAGE;
const MANAGE_ONLY_MESSAGE = "Solo el titular o un co-titular pueden delegar permisos.";

const ClinicalInput = z.object({ membershipId: IdInput, clinical: z.boolean() }).strict();
const GrantsInput = z.object({ membershipId: IdInput, grantSettings: z.boolean(), grantBilling: z.boolean() }).strict();
const CoOwnerInput = z.object({ membershipId: IdInput, enabled: z.boolean() }).strict();

/*
 * BO2-B (C-BO8): de acá para abajo, wrappers delgados. Las reglas (quién puede qué, CAS, cupos, audit, mail)
 * viven en `lib/team-internal.ts` y las comparte /plataforma (`lib/platform-team.ts`). Acá queda la barrera
 * (`requireTeamManager`), el zod y la revalidación. API pública sin cambios.
 */

/**
 * Invitar (o re-invitar el mismo email: actualiza rol y datos y el link anterior sigue valiendo). PL-1c: toda
 * invitación pide un lugar libre del plan de su tipo (profesional o no clínico) y del total.
 */
export async function createInvitation(...args: Parameters<typeof createInvitationImpl>): ReturnType<typeof createInvitationImpl> {
  return withReadOnlyResult(() => withSupportWritable("lib/invitations.ts#createInvitation", () => createInvitationImpl(...args)));
}

async function createInvitationImpl(
  raw: z.input<typeof InviteInput>
): Promise<ActionResult<InvitationSendResult>> {
  const parsed = InviteInput.safeParse(raw);
  if (!parsed.success) {
    return {
      ok: false,
      error: "Datos inválidos",
      fieldErrors: parsed.error.flatten().fieldErrors,
    };
  }
  const { actor, role } = await requireTeamManager();
  const r = await teamCreateInvitation(
    tenantCtx(actor, role),
    {
      email: parsed.data.email,
      firstName: parsed.data.firstName,
      lastName: parsed.data.lastName,
      role: parsed.data.role as Role,
      specialty: parsed.data.specialty || null,
      clinical: parsed.data.clinical,
    },
    fallbackTenant(actor)
  );
  // Se revalida aunque el mail no salga: la fila ya está escrita. Si la tx no escribió (error), no hay nada que ver.
  if (r.ok) revalidateTeam(actor.tenantId, false);
  return r;
}

async function reissue(id: unknown, mode: "resend" | "regenerate"): Promise<ActionResult<InvitationSendResult>> {
  const { actor, role } = await requireTeamManager();
  const parsedId = IdInput.safeParse(id);
  if (!parsedId.success) return { ok: false, error: "Invitación no encontrada." };
  const r = await teamReissueInvitation(tenantCtx(actor, role), parsedId.data, mode, fallbackTenant(actor));
  if (r.ok) revalidateTeam(actor.tenantId, false);
  return r;
}

/** «Reenviar»: otro mail con un link nuevo; el link del mail anterior sigue valiendo. */
export async function resendInvitation(...args: Parameters<typeof resendInvitationImpl>): ReturnType<typeof resendInvitationImpl> {
  return withReadOnlyResult(() => withSupportWritable("lib/invitations.ts#resendInvitation", () => resendInvitationImpl(...args)));
}

async function resendInvitationImpl(id: string): Promise<ActionResult<InvitationSendResult>> {
  return reissue(id, "resend");
}

/** «Generar link nuevo»: anula todos los links anteriores y manda el nuevo. */
export async function regenerateInvitationUrl(...args: Parameters<typeof regenerateInvitationUrlImpl>): ReturnType<typeof regenerateInvitationUrlImpl> {
  return withReadOnlyResult(() => withSupportWritable("lib/invitations.ts#regenerateInvitationUrl", () => regenerateInvitationUrlImpl(...args)));
}

async function regenerateInvitationUrlImpl(id: string): Promise<ActionResult<InvitationSendResult>> {
  return reissue(id, "regenerate");
}

/** «Anular»: `revokedAt` + `revokedById`; la fila queda como historia y el link deja de valer. Idempotente. */
export async function revokeInvitation(...args: Parameters<typeof revokeInvitationImpl>): ReturnType<typeof revokeInvitationImpl> {
  return withReadOnlyResult(() => withSupportWritable("lib/invitations.ts#revokeInvitation", () => revokeInvitationImpl(...args)));
}

async function revokeInvitationImpl(id: string): Promise<ActionResult> {
  const { actor, role } = await requireTeamManager();
  const parsedId = IdInput.safeParse(id);
  if (!parsedId.success) return { ok: false, error: "Invitación no encontrada." };
  const ctx = tenantCtx(actor, role);
  const result = await runTeamTx(ctx, (tx) => revokeInvitationInTx(tx, ctx, parsedId.data));
  if (result === "not_found") return { ok: false, error: "Invitación no encontrada." };
  if (result === "accepted") return { ok: false, error: "Esa invitación ya fue aceptada." };
  revalidateTeam(actor.tenantId, false);
  return { ok: true, data: undefined };
}

/**
 * Cambio de rol (y transferir el OWNER, solo el OWNER). Reglas en `changeMemberRoleInTx`: crea el `Practitioner`
 * al pasar a un rol clínico, frena el paso a no clínico con turnos/pacientes/planes a cargo, pide lugar del plan
 * al pasar de no clínico a clínico.
 */
export async function changeMemberRole(...args: Parameters<typeof changeMemberRoleImpl>): ReturnType<typeof changeMemberRoleImpl> {
  return withReadOnlyResult(() => withSupportWritable("lib/invitations.ts#changeMemberRole", () => changeMemberRoleImpl(...args)));
}

async function changeMemberRoleImpl(
  membershipId: string,
  role: "OWNER" | "ADMIN" | "PRACTITIONER" | "ASSISTANT" | "BILLING"
): Promise<ActionResult> {
  const { actor, role: actorRole } = await requireTeamManager();
  const parsedId = IdInput.safeParse(membershipId);
  const parsedRole = RoleInput.safeParse(role);
  if (!parsedId.success) return { ok: false, error: "Miembro no encontrado." };
  if (!parsedRole.success) return { ok: false, error: "Rol inválido." };
  // PL-3b (PL-D11): transferir la titularidad pide step-up. Por acá no hay step-up, así que el OWNER no se asigna con
  // el selector de rol: va por `transferOwnership` (confirmación tipeada + código). Antes, el mismo cambio salía con
  // dos clics y una sesión robada alcanzaba para quedarse con el consultorio.
  if (parsedRole.data === "OWNER") return { ok: false, error: TRANSFER_VIA_ACTION_MESSAGE };
  // PL-Z (a2#7): pasar a alguien a Administrador/a le da la gestión de agendas y la Sala de espera de todos (y la
  // puerta a «Configuración»): con una sesión robada alcanzaba para dejarse a otra cuenta en ese rol. Pide el código
  // como las acciones del Titular (`useStepUpAction` en Usuarios lo pide y reintenta). Soporte no llega: el ADMIN
  // tiene `clinical.read` en la matriz por rol y `supportRoleError` lo frena en el núcleo.
  if (parsedRole.data === "ADMIN" && !actor.support) await requireStepUp(actor);
  const ctx = tenantCtx(actor, actorRole);
  let r: ActionResult;
  try {
    r = await runTeamTx(ctx, (tx) => changeMemberRoleInTx(tx, ctx, { membershipId: parsedId.data, role: parsedRole.data }));
  } catch (err) {
    if (err instanceof RoleChangeRaceError) return { ok: false, error: ROLE_CHANGE_RACE_MESSAGE };
    throw err;
  }
  if (r.ok) revalidateTeam(actor.tenantId, true);
  return r;
}

/**
 * «Suspender acceso» (IAM-4c, IAM-D7: suspender ≠ quitar). No borra nada; anula las invitaciones pendientes a ese
 * email. Devuelve cuántos turnos futuros activos le quedan, para que la UI avise que NO se cancelan.
 */
export async function suspendMember(...args: Parameters<typeof suspendMemberImpl>): ReturnType<typeof suspendMemberImpl> {
  return withReadOnlyResult(() => withSupportWritable("lib/invitations.ts#suspendMember", () => suspendMemberImpl(...args)));
}

async function suspendMemberImpl(membershipId: string): Promise<ActionResult<SuspendMemberResult>> {
  const { actor, role } = await requireTeamManager();
  const parsedId = IdInput.safeParse(membershipId);
  if (!parsedId.success) return { ok: false, error: "Miembro no encontrado." };
  const ctx = tenantCtx(actor, role);
  const r = await runTeamTx(ctx, (tx) => suspendMemberInTx(tx, ctx, { membershipId: parsedId.data, now: new Date() }));
  if (!r.ok) return r;
  if (r.data.changed) revalidateTeam(actor.tenantId, true);
  return { ok: true, data: { futureBookings: r.data.futureBookings } };
}

/** «Reactivar» (IAM-4c): vuelve con el rol que tenía. PL-1c: pide un lugar libre del plan de su tipo. */
export async function reactivateMember(...args: Parameters<typeof reactivateMemberImpl>): ReturnType<typeof reactivateMemberImpl> {
  return withReadOnlyResult(() => withSupportWritable("lib/invitations.ts#reactivateMember", () => reactivateMemberImpl(...args)));
}

async function reactivateMemberImpl(membershipId: string): Promise<ActionResult> {
  const { actor, role } = await requireTeamManager();
  const parsedId = IdInput.safeParse(membershipId);
  if (!parsedId.success) return { ok: false, error: "Miembro no encontrado." };
  const ctx = tenantCtx(actor, role);
  const r = await runTeamTx(ctx, (tx) => reactivateMemberInTx(tx, ctx, { membershipId: parsedId.data }));
  if (!r.ok) return r;
  if (r.data.changed) revalidateTeam(actor.tenantId, true);
  return { ok: true, data: undefined };
}

/**
 * «Mandar link para nueva contraseña» (IAM-4c). Quien lo pide NUNCA ve el link: solo si el mail salió.
 */
export async function sendMemberPasswordReset(...args: Parameters<typeof sendMemberPasswordResetImpl>): ReturnType<typeof sendMemberPasswordResetImpl> {
  return withReadOnlyResult(() => withSupportWritable("lib/invitations.ts#sendMemberPasswordReset", () => sendMemberPasswordResetImpl(...args)));
}

async function sendMemberPasswordResetImpl(membershipId: string): Promise<ActionResult<MemberPasswordResetResult>> {
  const { actor, role } = await requireTeamManager();
  // BO-Z (C1): el link de recuperación y el mail salen ANTES de la única escritura (el audit). En solo lectura
  // (enforce) la persona recibía el mail y la tx del audit fallaba: una llave entregada sin rastro. Corte al inicio.
  const readOnly = writableError(actor);
  if (readOnly) return { ok: false, error: readOnly };
  const parsedId = IdInput.safeParse(membershipId);
  if (!parsedId.success) return { ok: false, error: "Miembro no encontrado." };
  const r = await teamSendMemberPasswordReset(tenantCtx(actor, role), parsedId.data, actor.tenantName);
  if (r.ok) revalidateTeam(actor.tenantId, false);
  return r;
}

/**
 * BC4 «Archivar» a alguien del equipo (C-ARC11, §A-9; antes «Quitar», que borraba la membresía). Mismo gate
 * (`requireTeamManager`) y mismas guardas: se rechaza, con conteo, mientras tenga turnos futuros, pacientes asignados o
 * planes ACTIVE a cargo (S13g). La fila queda archivada y deshabilitada (MANUAL): sale del equipo y del cupo, se
 * restaura desde Configuración → Archivados o vuelve si se la reinvita. Devuelve `ArchiveDone` para el [Deshacer].
 *
 * Soporte: NO archiva (CZ-SEC, decisión 11 del 15-nov: soporte en solo lectura en todo lo archivable). Sin
 * `withSupportWritable`: la tx de soporte sigue `transaction_read_only` y `withReadOnlyResult` devuelve el copy de solo
 * lectura sin escribir (`[CZ-SEC1]`). Antes estaba en la allowlist por herencia de «Quitar», pero soporte no puede
 * restaurar desde Archivados y su [Deshacer] rebotaba. `removeMember` ya no existe (BC4 ZF1, [ARC-G5]).
 */
export async function archiveMember(...args: Parameters<typeof archiveMemberImpl>): ReturnType<typeof archiveMemberImpl> {
  return withReadOnlyResult(() => archiveMemberImpl(...args));
}

async function archiveMemberImpl(membershipId: string): Promise<ActionResult<ArchiveDone>> {
  const { actor, role } = await requireTeamManager();
  const parsedId = IdInput.safeParse(membershipId);
  if (!parsedId.success) return { ok: false, error: "Miembro no encontrado." };
  const ctx = tenantCtx(actor, role);
  const r = await runTeamTx(ctx, (tx) => archiveMemberInTx(tx, ctx, { membershipId: parsedId.data }));
  if (!r.ok) return r;
  revalidateTeam(actor.tenantId, true);
  return { ok: true, data: { kind: "membership", id: parsedId.data, archivedAt: r.data.archivedAt.toISOString() } };
}

/*
 * PL-3b (C-PL5, PL-D11; decisiones de Martin del 15-oct): lo que SOLO hace el Titular. Orden de cada una:
 * `requireAccountOwner` (account.owner: solo el OWNER, nunca por delegación ni soporte) → zod → `requireStepUp`
 * (10 min; sin 2FA → «Activá la verificación en dos pasos») → núcleo de `lib/team-internal.ts` en la tx del
 * consultorio, con su CAS y su audit. Sin `withSupportWritable`: soporte no llega (no tiene `account.owner`).
 * `withReadOnlyResult`: en solo lectura vuelve el copy, no un error redactado.
 */

/**
 * Atrapa la carrera del CAS de los núcleos (otro cambio ganó en el medio) y la devuelve con su copy. `role`: "OWNER"
 * para lo que pasó `requireAccountOwner`; CF3b: "ADMIN" para el co-titular que delega (`setMemberGrants`).
 */
async function runOwnerTx(
  actor: Actor,
  fn: Parameters<typeof runTeamTx<ActionResult>>[1],
  role: "OWNER" | "ADMIN" = "OWNER"
): Promise<ActionResult> {
  const ctx = tenantCtx(actor, role);
  try {
    return await runTeamTx(ctx, fn);
  } catch (err) {
    if (err instanceof RoleChangeRaceError) return { ok: false, error: ROLE_CHANGE_RACE_MESSAGE };
    throw err;
  }
}

/**
 * «Atiendo pacientes» del Titular (§20.17: el Administrador/a nunca atiende; solo el Titular elige). Solo sobre SU
 * membresía: el de los demás lo fija el rol. A «atiende» le crea `Practitioner` + agenda y pide lugar de profesional;
 * a «no atiende» se frena con turnos futuros, pacientes asignados o planes activos (`setMemberClinicalInTx`).
 */
export async function setMemberClinical(...args: Parameters<typeof setMemberClinicalImpl>): ReturnType<typeof setMemberClinicalImpl> {
  return withReadOnlyResult(() => setMemberClinicalImpl(...args));
}

async function setMemberClinicalImpl(raw: SetMemberClinicalInput): Promise<ActionResult> {
  const { actor } = await requireAccountOwner(OWNER_ONLY_MESSAGE);
  const parsed = ClinicalInput.safeParse(raw);
  if (!parsed.success) return { ok: false, error: "Datos inválidos" };
  await requireStepUp(actor);
  const { membershipId, clinical } = parsed.data;
  const ctx = tenantCtx(actor, "OWNER");
  const r = await runOwnerTx(actor, async (tx) => {
    // `tenantId` a mano (BYPASSRLS en prod). Una membresía de otro consultorio = inexistente.
    const m = await tx.membership.findFirst({ where: { id: membershipId, tenantId: actor.tenantId }, select: { userId: true } });
    if (!m) return { ok: false, error: "Miembro no encontrado." };
    if (m.userId !== actor.userId) {
      return { ok: false, error: "Solo podés elegir si atendés vos. El de los demás lo define su rol." };
    }
    return setMemberClinicalInTx(tx, ctx, { membershipId, clinical });
  });
  if (r.ok) revalidateTeam(actor.tenantId, true);
  return r;
}

/**
 * Permisos delegados por miembro (PL-D5): «Puede cambiar la Configuración» (`grantSettings`) y «Puede ver y cambiar
 * el plan y los pagos» (`grantBilling`). Nunca sobre el Titular (`setMemberGrantsInTx` lo rechaza).
 * CF3b (CT-K1, `account.manage`): también el co-titular, solo «Configuración» y solo sobre quien no es el principal ni
 * otro co-titular (el núcleo lo corta y relee la marca en la tx). Lo decide la membresía, no esta barrera: el ctx del
 * co-titular va como ADMIN (sin `account.owner`), igual que en `requireTeamManager`.
 */
export async function setMemberGrants(...args: Parameters<typeof setMemberGrantsImpl>): ReturnType<typeof setMemberGrantsImpl> {
  return withReadOnlyResult(() => setMemberGrantsImpl(...args));
}

async function setMemberGrantsImpl(raw: SetMemberGrantsInput): Promise<ActionResult> {
  const { actor, caps } = await requireAccountManage(MANAGE_ONLY_MESSAGE);
  const parsed = GrantsInput.safeParse(raw);
  if (!parsed.success) return { ok: false, error: "Datos inválidos" };
  await requireStepUp(actor);
  const role = caps.has("account.owner") ? "OWNER" : "ADMIN";
  const ctx = tenantCtx(actor, role);
  const r = await runOwnerTx(actor, (tx) => setMemberGrantsInTx(tx, ctx, parsed.data), role);
  if (r.ok) revalidateTeam(actor.tenantId, false);
  return r;
}

/**
 * «Co-titular» (CF3b, M23; decisión de Martin del 05-nov): el Titular PRINCIPAL se lo da o se lo saca a un Profesional
 * activo del consultorio. Solo `account.owner` (ni el co-titular, ni el Administrador/a, ni soporte: el copy es
 * «Esto lo puede hacer solo el titular principal.») y con step-up, como el resto de los permisos delegados. Prender
 * apaga «Planes y pagos» en la misma escritura. Reglas, CAS y audit en `setMemberCoOwnerInTx`.
 * Sin `expectedUpdatedAt`: `Membership` no tiene `updatedAt`; `enabled` es el estado final (idempotente) y una carrera
 * vuelve con `ROLE_CHANGE_RACE_MESSAGE`.
 */
export async function setMemberCoOwner(...args: Parameters<typeof setMemberCoOwnerImpl>): ReturnType<typeof setMemberCoOwnerImpl> {
  return withReadOnlyResult(() => setMemberCoOwnerImpl(...args));
}

async function setMemberCoOwnerImpl(membershipId: string, enabled: boolean): Promise<ActionResult> {
  const { actor } = await requireAccountOwner(PRINCIPAL_ONLY_MESSAGE);
  const parsed = CoOwnerInput.safeParse({ membershipId, enabled });
  if (!parsed.success) return { ok: false, error: "Datos inválidos" };
  await requireStepUp(actor);
  const ctx = tenantCtx(actor, "OWNER");
  const r = await runOwnerTx(actor, (tx) => setMemberCoOwnerInTx(tx, ctx, parsed.data));
  if (r.ok) revalidateTeam(actor.tenantId, false);
  return r;
}

/**
 * Transferir la titularidad (decisión de Martin: nadie se la revoca al Titular; solo él la transfiere, y el
 * superadmin como último recurso desde /plataforma). Quien transfiere queda con «Configuración», como Profesional si
 * atendía o como Administrador/a si no (`changeMemberRoleInTx`). La confirmación tipeada es de la UI; acá, step-up.
 */
export async function transferOwnership(...args: Parameters<typeof transferOwnershipImpl>): ReturnType<typeof transferOwnershipImpl> {
  return withReadOnlyResult(() => transferOwnershipImpl(...args));
}

async function transferOwnershipImpl(membershipId: string): Promise<ActionResult> {
  const { actor } = await requireAccountOwner(OWNER_ONLY_MESSAGE);
  const parsedId = IdInput.safeParse(membershipId);
  if (!parsedId.success) return { ok: false, error: "Miembro no encontrado." };
  await requireStepUp(actor);
  const ctx = tenantCtx(actor, "OWNER");
  const r = await runOwnerTx(actor, (tx) => changeMemberRoleInTx(tx, ctx, { membershipId: parsedId.data, role: "OWNER" }));
  if (r.ok) revalidateTeam(actor.tenantId, true);
  return r;
}
