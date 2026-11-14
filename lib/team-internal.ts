import "server-only";
/**
 * Núcleos del equipo de un consultorio (BO2-B, contrato C-BO8, plan §19.5).
 *
 * Por qué existe: hasta BO2 el equipo solo se gestionaba desde Configuración (`lib/invitations.ts`, OWNER/ADMIN,
 * IAM-2a/4c). Plataforma necesita hacer lo mismo sobre CUALQUIER consultorio (dar de alta al titular, sumar a la
 * Secretaria de alguien que no puede, transferir el OWNER cuando el dueño se va, cortar un acceso) y copiar las
 * reglas en `lib/platform-team.ts` era garantizar que diverjan: un CAS o un «siempre un OWNER» olvidado en una de
 * las dos puertas. Acá viven las reglas UNA vez; los dos archivos `"use server"` son wrappers delgados que ponen
 * la barrera (requireTeamManager / requirePlatformAdmin), validan con zod y revalidan.
 *
 * Canal (`runTeamTx`):
 *   - via "tenant": `runWithRls(tenantId)` (GUC + rol app en local; en prod BYPASSRLS, por eso `tenantId` a mano en
 *     TODO `where`, igual que antes);
 *   - via "platform": `prismaService.$transaction`, porque el superadmin no es miembro del consultorio (bajo el rol
 *     app la fila ajena es invisible) y `auditPlatformInTx` escribe `PlatformAuditEvent`, que es SERVICE_ONLY. El
 *     `tenantId` explícito en cada `where` es la única barrera entre consultorios.
 *
 * Auditoría (`teamAuditInTx`): via "tenant" escribe el `invitation.*` / `membership.*` de siempre; via "platform"
 * escribe `platform.<lo mismo>` con `auditPlatformInTx` (registro del consultorio afectado + fila global), sin
 * emails ni nombres en el payload (el registro de plataforma es solo inserción: lo que entra no se borra).
 *
 * Cupos POR TIPO (PL-1c, C-PL3, `lib/plan-catalog.ts`; antes BO-D7, solo profesionales): invitar, cambiar de
 * rol o de «¿Atiende?» a otro tipo, reactivar y reabrir (reenviar) una invitación vencida piden un lugar libre en
 * el total Y en el tipo. Se lockea la fila del Tenant (`FOR UPDATE`) antes de contar: dos invitaciones simultáneas
 * por el último lugar no pueden pasar las dos. Estos chequeos solo frenan altas; sacar gente al bajar de plan lo
 * hace, con la elección de quien cambia el plan, `applyPlanChangeInTx` (lib/saas-plan-change-internal.ts).
 */
import { randomBytes } from "node:crypto";
import type { Prisma, Role, SaasPlan, TenantVertical } from "@prisma/client";
import { prismaService } from "@/lib/db";
import { runWithRls, type DbClient } from "@/lib/rls";
import {
  MEMBER_ACCESS_SELECT,
  capabilitiesFor,
  capabilitiesForMembership,
  isCoOwner,
  isPrincipalOwner,
} from "@/lib/capabilities";
import { liveProgramWhere } from "@/lib/plan-predicates";
import { auditInTx, auditPlatformInTx, type PlatformActorRef } from "@/lib/audit";
import { env } from "@/lib/env";
import { hashInviteToken } from "@/lib/invitations-tokens";
import { INVITE_TTL_MS, appendPriorToken, reassignBeforeRoleChangeCopy } from "@/lib/invitations-constants";
import { emailEqualsFilter, normalizeEmail } from "@/lib/email-match";
import { PATH_HINTS, pathHintText } from "@/lib/path-hints";
import { isClinicalMember, roleLabel } from "@/lib/roles";
import {
  canAddSeat,
  planLimitsFor,
  seatKindOf,
  seatUsageByKind,
  type SeatKind,
  type SeatUsageByKind,
} from "@/lib/plan-catalog";
import type { PlanLimitOverrides, PlanLimits } from "@/lib/saas-plans-types";
import { provisionPractitionerAgenda } from "@/lib/agenda-defaults";
import { closeRevenueSharesForPractitionerInTx, closeRevenueSharesForUserInTx } from "@/lib/revenue-share-internal";
import { endCustodyOfReturningAuthorInTx } from "@/lib/clinical-grants-internal";
// BC4 (C-ARC1/C-ARC11): archivar y restaurar a un miembro solo con los sellos y el audit del núcleo de Archivados. El
// núcleo importa `lib/archived/membership.ts`, que importa este archivo: el ciclo es inofensivo porque ninguno de los
// tres usa al otro en el cuerpo del módulo (solo adentro de funciones).
import { archiveStamp, auditArchiveInTx, restoreStamp } from "@/lib/archive-internal";
import { ARCHIVE_COPY, ArchiveAuditPayload } from "@/lib/archive-types";
import { archiveAuditAction } from "@/lib/archive-logic";
import { issueAccessLink } from "@/lib/identity/access-link";
import { logger } from "@/lib/logger";
import { sendEmail } from "@/lib/email";
// Registra el sink de EmailLog (handoff de IAM-1): sin este import el envío no deja fila y la UI no puede mostrar
// si el mail salió.
import "@/lib/email/log";
import { adminPasswordResetEmail, staffInviteEmail } from "@/lib/email/templates";
import { hashKeyPart, rateLimitAll, rateLimitedMessage } from "@/lib/rate-limit";
import type { ActionResult } from "@/lib/validation";
import type {
  InvitationEmailStatus,
  InvitationSendResult,
  MemberPasswordResetResult,
  SuspendMemberResult,
  TeamActorCtx,
} from "@/lib/invitations-types";
import type { EmailTransportName } from "@/lib/email/types";

export type { TeamActorCtx } from "@/lib/invitations-types";

// ─────────────────────────────────────────────────────────────────────────────
// Canal, auditoría y helpers
// ─────────────────────────────────────────────────────────────────────────────

/** La tx del canal que corresponde a quien actúa (ver cabecera). */
export function runTeamTx<T>(ctx: TeamActorCtx, fn: (tx: DbClient) => Promise<T>): Promise<T> {
  if (ctx.via === "tenant") return runWithRls(ctx.tenantId, fn);
  return prismaService.$transaction((tx) => fn(tx));
}

function platformRef(ctx: TeamActorCtx): PlatformActorRef {
  // Un ctx de plataforma sin referencia es un error de programación: sin ella el registro global no sabe quién fue.
  if (!ctx.actorRef) throw new Error("[team-internal] ctx de plataforma sin actorRef");
  return ctx.actorRef;
}

/**
 * Audit en la tx del caller. `platformPayload` es lo que va al registro de plataforma cuando el payload del
 * consultorio lleva datos de personas (email, nombres): ahí solo van ids, roles y claves.
 */
export async function teamAuditInTx(
  tx: DbClient,
  ctx: TeamActorCtx,
  a: { action: string; entity: string; entityId: string; payload?: Record<string, unknown>; platformPayload?: Record<string, unknown> }
): Promise<void> {
  if (ctx.via === "tenant") {
    await auditInTx(tx, {
      tenantId: ctx.tenantId,
      actorId: ctx.actorUserId,
      action: a.action,
      entity: a.entity,
      entityId: a.entityId,
      payload: a.payload,
    });
    return;
  }
  await auditPlatformInTx(tx, {
    actor: platformRef(ctx),
    affectedTenantId: ctx.tenantId,
    action: `platform.${a.action}`,
    entity: a.entity,
    entityId: a.entityId,
    payload: a.platformPayload ?? a.payload ?? {},
  });
}

/**
 * Superadmin y OWNER (el Titular PRINCIPAL): tocan al dueño, transfieren y ven la URL de la invitación. El ADMIN no
 * (IAM-D3), y el co-titular tampoco (CF3b): via "tenant" el wrapper pone `actorRole: "OWNER"` SOLO si el ROL del
 * miembro es OWNER (`isPrincipalOwner`), nunca por capacidades, porque el co-titular puede tener las del Titular.
 */
function actsAsOwner(ctx: TeamActorCtx): boolean {
  return ctx.actorRole === "OWNER" || ctx.actorRole === "SUPERADMIN";
}

const fail = (error: string): { ok: false; error: string } => ({ ok: false, error });

/**
 * CF3b (M23 `Membership.grantCoOwner`, decisión de Martin del 05-nov): «Co-titular». El Titular principal se lo da a
 * otro PROFESIONAL activo; tiene lo del Titular SALVO: tocar el rol, los permisos o la cuenta del principal, transferir
 * la titularidad, dar o quitar «Co-titular» y todo lo de la suscripción al SaaS (nunca «Planes y pagos», ni para él ni
 * para otro). Las capacidades las arma `lib/capabilities.ts` (CT-K1); acá viven las reglas del EQUIPO:
 *  - Quien no es el principal (co-titular, Administrador/a, Profesional con «Configuración», soporte) actúa con los
 *    límites del ADMIN frente al principal (`actsAsOwner` false): nada sobre su membresía, no transfiere.
 *  - Lo que el co-titular suma sobre esos límites (`account.manage` de CT-K1): delegar «Configuración» a los demás
 *    (`setMemberGrantsInTx`, releído EN la tx con `teamStandingInTx`: si el principal se la sacó un segundo antes, ya
 *    no puede). «Planes y pagos» no lo da ni lo saca: `account.billing` nunca es suyo (`actorMayGrantBillingInTx` →
 *    false por las capacidades de su fila, también al pasar a alguien a ADMIN o al activar una invitación suya).
 *  - Default de CT-K2 (Martin lo confirma): a un co-titular lo gestiona (rol, permisos, suspender, reactivar, quitar)
 *    SOLO el principal o Plataforma (`coOwnerTargetError`). Cambiarle el rol le saca la marca (CHECK de M23), así que
 *    dejarlo en manos de otro co-titular o de un Administrador/a era «quitar co-titular» por la puerta de atrás; y
 *    suspenderlo o sacarlo deshacía la decisión del principal igual. El link de contraseña sí (va a su casilla).
 *  - El link de la invitación (credencial) sigue siendo del principal: el co-titular usa «Reenviar», como el ADMIN.
 * Copy de los rechazos: `PRINCIPAL_ONLY_MESSAGE`.
 */
export const PRINCIPAL_ONLY_MESSAGE = "Esto lo puede hacer solo el titular principal.";
export const CO_OWNER_TARGET_MESSAGE = "Solo un profesional activo del consultorio puede ser co-titular.";
export const CO_OWNER_BILLING_MESSAGE =
  "Un co-titular no maneja la suscripción del consultorio: no puede tener «Planes y pagos».";

/** CF3b: qué es quien actúa frente al Titular principal. */
export type TeamStanding = "principal" | "coOwner" | "member";

/**
 * CF3b: la posición de quien actúa, leída EN la tx (como `clinicalAssignError`): el ctx lo armó el wrapper antes de
 * abrirla y, en el medio, el principal pudo sacarle la marca (o transferir). Falla cerrado: soporte, sin membresía
 * usable o via "platform" sin ser superadmin → "member". Via "platform" el superadmin actúa como el principal (como en
 * el resto de los núcleos). La marca sola no alcanza: `isCoOwner` exige además el rol (la base ya lo exige con el CHECK).
 */
export async function teamStandingInTx(tx: DbClient, ctx: TeamActorCtx): Promise<TeamStanding> {
  if (ctx.support) return "member";
  if (ctx.via === "platform") return actsAsOwner(ctx) ? "principal" : "member";
  const me = await tx.membership.findFirst({
    where: { tenantId: ctx.tenantId, userId: ctx.actorUserId, acceptedAt: { not: null }, disabledAt: null },
    select: MEMBER_ACCESS_SELECT,
  });
  if (!me) return "member";
  if (isPrincipalOwner(me)) return "principal";
  return isCoOwner(me) ? "coOwner" : "member";
}

/**
 * CF3b (default de CT-K2, ver arriba): a un co-titular lo gestiona solo el principal (o Plataforma). Va DESPUÉS de los
 * chequeos de «sobre el principal» y de «sobre uno mismo», que tienen su propio copy.
 */
function coOwnerTargetError(ctx: TeamActorCtx, m: { grantCoOwner: boolean }): { ok: false; error: string } | null {
  return m.grantCoOwner && !actsAsOwner(ctx) ? fail(PRINCIPAL_ONLY_MESSAGE) : null;
}

/**
 * CF3b: predicado extra del CAS de las escrituras sobre un miembro cuando quien actúa NO es el principal: que siga sin
 * la marca. Sin esto, si el principal lo hacía co-titular entre la lectura y el update, un Administrador/a le cambiaba
 * el rol (y la marca se iba con él) o lo suspendía igual.
 */
function notCoOwnerUnlessPrincipal(ctx: TeamActorCtx): { grantCoOwner?: false } {
  return actsAsOwner(ctx) ? {} : { grantCoOwner: false };
}

/**
 * T3 (C-AS1; decisiones 2 y 3 del 19-oct): delegaciones según el rol al que se ENTRA.
 *  - Administrador/a: «Configuración» y «Planes y pagos» (puede cambiar el plan y ver la facturación por defecto; el
 *    Titular se los puede sacar después con `setMemberGrantsInTx`). Vale al aceptar una invitación de ADMIN
 *    (`activateInvitation`), al pasar a ADMIN (`changeMemberRoleInTx`) y para el ex Titular que queda ADMIN en la
 *    transferencia. Antes el ADMIN entraba solo con «Configuración» y «Planes y pagos» lo delegaba el Titular a mano.
 *    T3c-1i: «Planes y pagos» por default solo si quien decide la entrada la puede dar (`mayGrantBilling`).
 *  - Secretaria y Facturación: nunca «Planes y pagos» (el corte de staff de `capabilitiesForMember` ya se la niega; acá
 *    se limpia la fila para que no quede un permiso colgado que la UI mostraría tildado y que `setMemberGrantsInTx`
 *    rechazaría al volver a guardar). «Configuración» se conserva: es del miembro, no del rol.
 *  - El resto (Profesional, y el Titular nuevo en una transferencia): sin cambios.
 * Un mapa y un set, no comparaciones de rol (guard `tests/unit/pl-ownership-guard.test.ts`).
 */
export const STAFF_BILLING_GRANT_MESSAGE = "La Secretaría y Facturación no pueden tener «Planes y pagos».";
const STAFF_NO_BILLING_ROLES: ReadonlySet<Role> = new Set<Role>(["ASSISTANT", "BILLING"]);
type MemberGrants = { grantSettings: boolean; grantBilling: boolean };
const ROLE_ENTRY_GRANTS: Partial<Record<Role, MemberGrants>> = {
  ADMIN: { grantSettings: true, grantBilling: true },
};

/**
 * Puro: las delegaciones con las que queda alguien que entra a `role` y tenía `current`.
 *
 * `mayGrantBilling` (T3c-1i, seguridad): si quien decide la entrada puede dar «Planes y pagos» (Titular, superadmin de
 * Plataforma o alguien con `account.billing` en este consultorio; ver `actorMayGrantBillingInTx` e
 * `inviterMayGrantBillingInTx`). El bug: gestionar el equipo pide `tenant.sensitive`, que también tienen un Admin al que
 * el Titular le sacó «Planes y pagos» y un Profesional con «Configuración». Con el default incondicional de T3, cualquiera
 * de los dos invitaba (o pasaba) a OTRA cuenta suya como ADMIN y recuperaba por la puerta de atrás el plan y la
 * facturación que el Titular le negó; delegar a mano (`setMemberGrantsInTx`) es solo del Titular, y el default del rol
 * no puede ser un atajo para eso. Sin poder darla, el ADMIN entra con «Configuración» y conserva el «Planes y pagos»
 * que ya tuviera (lo delegó el Titular antes: el cambio de rol no se lo saca).
 */
export function grantsOnEnterRole(role: Role, current: MemberGrants, mayGrantBilling: boolean): MemberGrants {
  const entry = ROLE_ENTRY_GRANTS[role];
  if (entry) {
    return {
      grantSettings: entry.grantSettings,
      grantBilling: entry.grantBilling ? mayGrantBilling || current.grantBilling : current.grantBilling,
    };
  }
  if (STAFF_NO_BILLING_ROLES.has(role)) return { grantSettings: current.grantSettings, grantBilling: false };
  return { grantSettings: current.grantSettings, grantBilling: current.grantBilling };
}

/** ¿Entrar a `role` trae «Planes y pagos» por default? Para no leer las caps de quien actúa cuando no hace falta. */
export function roleEntryGrantsBilling(role: Role): boolean {
  return ROLE_ENTRY_GRANTS[role]?.grantBilling === true;
}

/**
 * ¿El miembro ACTIVO `userId` de `tenantId` tiene `account.billing`? Falla cerrado: sin membresía usable, no.
 * CF3b: el co-titular nunca (corte de `capabilitiesForMember`; `MEMBER_ACCESS_SELECT` trae `grantCoOwner`), así que
 * tampoco da «Planes y pagos» por el default de ADMIN, ni cambiando un rol ni con una invitación suya.
 */
async function memberHasAccountBillingInTx(tx: DbClient, tenantId: string, userId: string): Promise<boolean> {
  const m = await tx.membership.findFirst({
    where: { tenantId, userId, acceptedAt: { not: null }, disabledAt: null },
    select: MEMBER_ACCESS_SELECT,
  });
  return capabilitiesForMembership(m).has("account.billing");
}

/**
 * T3c-1i: ¿quien actúa (cambio de rol, transferencia) puede dar «Planes y pagos»? El Titular y el superadmin de
 * Plataforma (`actsAsOwner`) sí; soporte nunca (`SUPPORT_CAPS` sin `account.*`; hoy ni llega a ADMIN por
 * `supportRoleError`, esto es la segunda barrera); el resto, si tiene `account.billing` en ESTE consultorio. La
 * membresía se lee en la MISMA tx (como `clinicalAssignError`): un cambio en paralelo de sus permisos no la saltea.
 */
export async function actorMayGrantBillingInTx(tx: DbClient, ctx: TeamActorCtx): Promise<boolean> {
  if (ctx.support) return false;
  if (actsAsOwner(ctx)) return true;
  if (ctx.via !== "tenant") return false;
  return memberHasAccountBillingInTx(tx, ctx.tenantId, ctx.actorUserId);
}

/**
 * T3c-1i: lo mismo para una invitación, resuelto AL ACTIVAR (`joinTenantInTx`) con quien la invitó (o la re-invitó
 * por última vez: `createInvitationInTx` reescribe `invitedById` cuando cambia los datos de una viva). Por qué al
 * activar y no al crear: `Invitation` no tiene dónde guardar la decisión (sumarle una columna sería una migración
 * fuera de M12), y resolverla al activar falla cerrado: si entre la invitación y la aceptación a quien invitó lo
 * suspendieron, lo sacaron o le quitaron «Planes y pagos», el invitado entra sin. Se lee en la tx de la unión, después
 * del CAS de la invitación (la fila ya está tomada: un re-invitar en paralelo espera).
 * Sin membresía en el consultorio: si es un superadmin vigente, la invitó desde Plataforma (actúa como Titular) → sí.
 * Soporte no llega acá con un ADMIN: `supportRoleError` lo frena al crear y al re-invitar.
 */
export async function inviterMayGrantBillingInTx(
  tx: DbClient,
  inv: { id: string; tenantId: string }
): Promise<boolean> {
  const row = await tx.invitation.findFirst({ where: { id: inv.id, tenantId: inv.tenantId }, select: { invitedById: true } });
  if (!row) return false;
  const member = await tx.membership.findFirst({
    where: { tenantId: inv.tenantId, userId: row.invitedById },
    select: { id: true },
  });
  if (member) return memberHasAccountBillingInTx(tx, inv.tenantId, row.invitedById);
  const profile = await tx.userProfile.findUnique({
    where: { id: row.invitedById },
    select: { isPlatformAdmin: true, disabledAt: true },
  });
  return !!profile?.isPlatformAdmin && !profile.disabledAt;
}

/**
 * BO-Z (A2, default seguro que Martin confirma): soporte gestionaba el equipo con los límites del ADMIN, y eso
 * incluía invitar/ascender/reactivar a PRACTITIONER o ADMIN. Un superadmin como soporte podía así invitarse a sí
 * mismo (u otra cuenta suya) con un rol clínico y darse acceso a la historia clínica, que soporte no tiene. Con
 * `ctx.support` solo se asignan roles SIN `clinical.read` (hoy ASSISTANT y BILLING).
 */
export const SUPPORT_CLINICAL_ROLE_MESSAGE =
  "Como soporte solo podés dar roles sin acceso a historias clínicas (Secretaría o Facturación). Para un rol clínico, que lo haga el titular.";

function supportRoleError(ctx: TeamActorCtx, role: Role): { ok: false; error: string } | null {
  if (ctx.support && capabilitiesFor(role).has("clinical.read")) return fail(SUPPORT_CLINICAL_ROLE_MESSAGE);
  return null;
}

/**
 * PL-Z (a3#5, decisión del orquestador): escalada a la HC. «Configuración» (`grantSettings`) se delega a CUALQUIER rol
 * y alcanza para gestionar el equipo (`requireTeamManager`), así que una Secretaria o un Administrador/a con esa
 * delegación podía invitar (o pasar, o reactivar) a una cuenta suya como Profesional y abrirse las historias
 * clínicas que su rol no ve (Ley 26.529). Sumar a alguien que ATIENDE (`isClinicalMember` del destino) exige actuar
 * como Titular (OWNER o superadmin de Plataforma) o ser, uno mismo, miembro clínico activo de este consultorio.
 * La membresía de quien actúa se lee en la MISMA tx (no del Actor): un cambio de rol en paralelo no la saltea.
 */
export const CLINICAL_ASSIGN_MESSAGE = "Solo el titular o un profesional del consultorio pueden sumar a alguien que atiende.";

async function clinicalAssignError(
  tx: DbClient,
  ctx: TeamActorCtx,
  target: { role: Role; clinical: boolean }
): Promise<{ ok: false; error: string } | null> {
  if (!isClinicalMember(target) || actsAsOwner(ctx)) return null;
  if (ctx.via === "tenant" && !ctx.support) {
    const me = await tx.membership.findFirst({
      where: { tenantId: ctx.tenantId, userId: ctx.actorUserId, acceptedAt: { not: null }, disabledAt: null },
      select: { role: true, clinical: true },
    });
    if (me && isClinicalMember(me)) return null;
  }
  return fail(CLINICAL_ASSIGN_MESSAGE);
}

/**
 * S13g (I7): planes ACTIVE vivos de los que el usuario es responsable (`TreatmentProgram.practitionerId`, D17)
 * en este consultorio. `practitionerId` es RESTRICT desde M1, pero ni quitar a alguien (borra la Membership; el
 * Practitioner queda por historial) ni cambiarle el rol tocan esa fila, así que la FK no frena nada. Solo ACTIVE:
 * un plan cerrado conserva su responsable como historia. `practitioner.userId` + `tenantId` a mano.
 */
function countActivePlansAsResponsible(tx: DbClient, tenantId: string, userId: string) {
  return tx.treatmentProgram.count({
    where: { tenantId, practitioner: { userId, tenantId }, ...liveProgramWhere, status: "ACTIVE" },
  });
}

function activePlansCopy(n: number) {
  return `es responsable de ${n} plan${n === 1 ? "" : "es"} activo${n === 1 ? "" : "s"}`;
}

/**
 * Turnos futuros activos y pacientes asignados (sin archivar) del profesional en este consultorio: lo que queda
 * colgado si deja de atender (quitar, pasar a un rol no clínico). Solo `count` (sin PHI). `tenantId` a mano.
 */
async function countPractitionerLoad(tx: DbClient, tenantId: string, practitionerId: string) {
  const [futureBookings, assignedPatients] = await Promise.all([
    tx.booking.count({
      where: { tenantId, practitionerId, scheduledFor: { gte: new Date() }, status: { in: ["PENDING", "CONFIRMED"] } },
    }),
    tx.patient.count({ where: { tenantId, assignedPractitionerId: practitionerId, archivedAt: null } }),
  ]);
  return { futureBookings, assignedPatients };
}

/**
 * IAM-4c: un rol clínico necesita su `Practitioner` en ESTE consultorio (sin él la membresía no es usable:
 * `missing_practitioner`). Upsert por la clave compuesta de M6 (no pisa la especialidad de una fila vieja) y agenda
 * por defecto SOLO si no tenía ninguna franja.
 */
export async function ensureClinicalPractitionerInTx(tx: DbClient, tenantId: string, userId: string) {
  const prac = await tx.practitioner.upsert({
    where: { tenantId_userId: { tenantId, userId } },
    create: { userId, tenantId, specialty: null },
    update: {},
    select: { id: true },
  });
  const hasSchedule = await tx.practitionerSchedule.findFirst({
    where: { tenantId, practitionerId: prac.id },
    select: { id: true },
  });
  if (!hasSchedule) await provisionPractitionerAgenda(tx, { tenantId, practitionerId: prac.id });
  return { practitionerId: prac.id, provisioned: !hasSchedule };
}

/**
 * El miembro sobre el que se actúa (rol, permisos, suspender, reactivar, link, archivar). BC4 (C-ARC11): un archivado
 * NO aparece acá: está en Archivados y lo único que admite es restaurarlo (`restoreMemberInTx`) o reinvitarlo
 * (`joinTenantInTx`). Sin este filtro, «Reactivar» sobre una fila archivada limpiaba `disabledAt` con `archivedAt`
 * puesto y la base lo rechazaba con un 23514 (`Membership_archived_check`) en vez de un copy.
 */
function findMemberInTx(tx: DbClient, tenantId: string, membershipId: string) {
  return tx.membership.findFirst({
    where: { id: membershipId, tenantId, archivedAt: null },
    select: {
      id: true,
      userId: true,
      role: true,
      clinical: true,
      grantSettings: true,
      grantBilling: true,
      // CF3b (M23): las reglas de «a un co-titular lo gestiona solo el principal» y el CHECK al cambiar el rol.
      grantCoOwner: true,
      acceptedAt: true,
      disabledAt: true,
      disabledReason: true,
      user: { select: { email: true } },
    },
  });
}

function inviteUrl(token: string) {
  return `${env.NEXT_PUBLIC_APP_URL}/invite/${token}`;
}

function newRawToken() {
  return randomBytes(24).toString("base64url");
}

// ─────────────────────────────────────────────────────────────────────────────
// Cupos por tipo (PL-1c, C-PL3, PL-D3; antes BO-D7)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * ¿La persona invitada atiende? Sale del ROL (decisión de Martin del 15-oct, plan §20.17): PRACTITIONER sí;
 * Administrador/a, Secretaría y Facturación no. El Administrador/a NUNCA atiende (organiza las agendas de los
 * profesionales y la Sala de espera; sin `Practitioner`, sin agenda propia, sin HC — decisión 8): por eso no hace
 * falta una columna `Invitation.clinical` (se descartó la migración que proponía PL-1c). El OWNER no se invita (se
 * transfiere) y es el único que elige si atiende (`setMemberClinicalInTx`).
 */
export function invitationClinical(role: Role): boolean {
  return role === "PRACTITIONER";
}

export function invitationSeatKind(role: Role): SeatKind {
  return seatKindOf({ role, clinical: invitationClinical(role) });
}

type TenantSeatRow = {
  saasPlan: SaasPlan;
  maxUsersOverride: number | null;
  maxProfessionalsOverride: number | null;
  maxStaffOverride: number | null;
  updatedAt: Date;
};

/**
 * Lee (y opcionalmente lockea) la fila del Tenant con lo que deciden los cupos. `FOR UPDATE` va por SQL (Prisma no
 * lo expresa) y SIEMPRE primero, en el mismo orden que el escritor de entitlements y el cambio de plan: así dos
 * altas simultáneas, o un alta y un cambio de plan, se serializan sin deadlock.
 */
async function readTenantSeatRowInTx(tx: DbClient, tenantId: string, lock: boolean): Promise<TenantSeatRow | null> {
  const rows = lock
    ? await tx.$queryRaw<TenantSeatRow[]>`
        SELECT "saasPlan", "maxUsersOverride", "maxProfessionalsOverride", "maxStaffOverride", "updatedAt"
        FROM "Tenant" WHERE "id" = ${tenantId} FOR UPDATE`
    : await tx.$queryRaw<TenantSeatRow[]>`
        SELECT "saasPlan", "maxUsersOverride", "maxProfessionalsOverride", "maxStaffOverride", "updatedAt"
        FROM "Tenant" WHERE "id" = ${tenantId}`;
  return rows[0] ?? null;
}

/**
 * Límites efectivos de un plan para este consultorio: fila de `SaasPlanConfig` (GLOBAL_READONLY: la lee también el
 * rol app) o `PLAN_DEFAULTS` si falta, con los overrides del Tenant. `plan` puede no ser el actual (cambio de plan).
 */
export async function planLimitsInTx(tx: DbClient, plan: SaasPlan, overrides: PlanLimitOverrides): Promise<PlanLimits> {
  const row = await tx.saasPlanConfig.findUnique({
    where: { plan },
    select: { maxUsers: true, maxProfessionals: true, maxStaff: true },
  });
  return planLimitsFor(plan, row, overrides);
}

/** Conteo por tipo de miembros activos y de invitaciones pendientes vigentes (sin límites). */
export async function countSeatsInTx(
  tx: DbClient,
  tenantId: string,
  o: { now: Date; excludeInvitationEmail?: string; excludeMembershipIds?: string[] }
): Promise<{ members: { professional: number; staff: number }; invites: { professional: number; staff: number } }> {
  const [members, invites] = await Promise.all([
    tx.membership.findMany({
      where: {
        tenantId,
        disabledAt: null,
        ...(o.excludeMembershipIds?.length ? { id: { notIn: o.excludeMembershipIds } } : {}),
      },
      select: { role: true, clinical: true },
    }),
    tx.invitation.findMany({
      where: {
        tenantId,
        acceptedAt: null,
        revokedAt: null,
        expiresAt: { gt: o.now },
        ...(o.excludeInvitationEmail ? { email: { not: o.excludeInvitationEmail } } : {}),
      },
      select: { role: true },
    }),
  ]);
  const m = { professional: 0, staff: 0 };
  for (const r of members) m[seatKindOf(r)]++;
  const i = { professional: 0, staff: 0 };
  for (const r of invites) i[invitationSeatKind(r.role)]++;
  return { members: m, invites: i };
}

/**
 * Uso de lugares POR TIPO (C-PL3): miembros ACTIVOS (sin `disabledAt`: un suspendido o deshabilitado por bajar de
 * plan no ocupa, y por eso reactivarlo pide lugar) + invitaciones pendientes y vigentes (reservan el lugar del tipo
 * de su rol: si no, en un Individual se mandaban 10 invitaciones y se aceptaban todas).
 *  - `excludeInvitationEmail`: la invitación viva de ese email se va a reemplazar (re-invitar): no cuenta doble.
 *  - `excludeMembershipIds`: miembros que se están moviendo de tipo (cambio de rol, «¿Atiende?»): se cuentan aparte.
 *  - `lock`: `FOR UPDATE` sobre el Tenant ANTES de contar, para chequear y escribir en la misma tx sin que otra alta
 *    se cuele (mismo orden que el escritor de entitlements: Tenant primero).
 * null = el consultorio no existe.
 */
export async function getSeatUsageInTx(
  tx: DbClient,
  tenantId: string,
  o: { now: Date; lock?: boolean; excludeInvitationEmail?: string; excludeMembershipIds?: string[] }
): Promise<SeatUsageByKind | null> {
  const t = await readTenantSeatRowInTx(tx, tenantId, o.lock === true);
  if (!t) return null;
  const [limits, c] = await Promise.all([planLimitsInTx(tx, t.saasPlan, t), countSeatsInTx(tx, tenantId, o)]);
  return seatUsageByKind(
    { professional: c.members.professional + c.invites.professional, staff: c.members.staff + c.invites.staff },
    limits
  );
}

const KIND_COPY: Record<SeatKind, { one: string; many: string; who: string }> = {
  professional: { one: "lugar para profesionales", many: "lugares para profesionales", who: "otro profesional" },
  staff: {
    one: "lugar para Secretaría o administración",
    many: "lugares para Secretaría o administración",
    who: "otra persona de Secretaría o administración",
  },
};

/**
 * Copy del cupo lleno, por tipo. Desde Configuración habla el consultorio («tu plan»); desde Plataforma, el
 * superadmin. Dice qué se llenó (el total o el tipo), porque en Consultorio puede haber lugar de profesional y no de
 * Secretaría (y al revés).
 *
 * CT-INT (CF3b, B): `seesPlan` = quien actúa ve «Plan y uso» (`account.billing`). El equipo lo gestionan también el
 * co-titular y quien tiene «Configuración» sin «Planes y pagos», que no ven esa pestaña: mandarlos ahí era un callejón
 * sin salida. A ellos se les dice que le pidan al titular que amplíe el plan.
 */
export function seatsFullCopy(
  ctx: Pick<TeamActorCtx, "via">,
  u: SeatUsageByKind,
  kind: SeatKind,
  o: { seesPlan: boolean }
): string {
  const totalFull = u.total.full && u.total.limit != null;
  const c = u[kind];
  const n = totalFull ? (u.total.limit ?? 0) : (c.limit ?? 0);
  const what = totalFull
    ? `${n} ${n === 1 ? "usuario" : "usuarios"}`
    : `${n} ${n === 1 ? KIND_COPY[kind].one : KIND_COPY[kind].many}`;
  const head = ctx.via === "tenant" ? `Tu plan tiene ${what}` : `El plan del consultorio tiene ${what}`;
  const used = totalFull ? u.total.used : c.used;
  const tail =
    ctx.via === "tenant"
      ? // BO-Z (C8): no hay un canal «ampliar el plan» por mail; desde PL el Titular cambia el plan en Configuración.
        o.seesPlan
        ? `Para sumar a ${KIND_COPY[kind].who}, liberá un lugar o cambiá de plan desde ${pathHintText(PATH_HINTS.plan)}.`
        : `Para sumar a ${KIND_COPY[kind].who}, liberá un lugar o pedile al titular que amplíe el plan.`
      : `Cambiá el plan o el cupo a medida para sumar a ${KIND_COPY[kind].who}.`;
  return `${head} y están ocupados (${used} contando invitaciones pendientes). ${tail}`;
}

/**
 * Lockea el Tenant y dice si entra una persona más de `kind`. `{ ok: false }` lleva el copy listo para mostrar.
 * `excludeMembershipIds`: quien se mueve de tipo (no se cuenta en el tipo que deja).
 */
async function requireFreeSeatInTx(
  tx: DbClient,
  ctx: TeamActorCtx,
  now: Date,
  kind: SeatKind,
  o: { excludeInvitationEmail?: string; excludeMembershipIds?: string[] } = {}
): Promise<{ ok: true } | { ok: false; error: string }> {
  const u = await getSeatUsageInTx(tx, ctx.tenantId, { now, lock: true, ...o });
  if (!u) return fail("No encontramos el consultorio.");
  if (!canAddSeat(u, kind)) return fail(seatsFullCopy(ctx, u, kind, { seesPlan: await actorSeesPlanInTx(tx, ctx) }));
  return { ok: true };
}

/**
 * CT-INT (CF3b, B): ¿quien actúa ve «Plan y uso»? = `account.billing` («Planes y pagos»: el principal o un delegado;
 * nunca el co-titular, la Secretaria ni soporte, que gestionan el equipo sin ver la suscripción). Leído EN la tx, como
 * `teamStandingInTx`, y solo en el camino del cupo lleno: el camino feliz no suma sentencias. Via "platform" no
 * aplica (el copy de Plataforma es otro).
 */
async function actorSeesPlanInTx(tx: DbClient, ctx: TeamActorCtx): Promise<boolean> {
  if (ctx.via !== "tenant" || ctx.support) return false;
  const me = await tx.membership.findFirst({
    where: { tenantId: ctx.tenantId, userId: ctx.actorUserId, acceptedAt: { not: null }, disabledAt: null },
    select: MEMBER_ACCESS_SELECT,
  });
  return capabilitiesForMembership(me).has("account.billing");
}

/** Aceptar/activar una invitación sin lugar libre (ver `checkSeatForJoinInTx`). */
export class SeatLimitError extends Error {
  constructor() {
    super("seat_limit");
    this.name = "SeatLimitError";
  }
}

/** Copy para el invitado (aceptar / activar) cuando el consultorio no tiene lugar. */
export const SEAT_LIMIT_JOIN_MESSAGE =
  "El consultorio no tiene lugares libres en su plan para tu rol. Avisale al consultorio para que libere uno o cambie de plan.";

/**
 * Chequeo al ACEPTAR / ACTIVAR (lo llama `joinTenantInTx`). La invitación reservó el lugar al crearse, pero entre la
 * invitación y la aceptación el plan pudo bajar: la persona que todavía no entró no entra por encima del cupo. Esto
 * solo frena a quien no está adentro.
 *
 * Cuenta solo miembros ACTIVOS de OTROS usuarios (la propia invitación y las demás pendientes no: la que se acepta
 * primero entra, la siguiente choca) y pide lugar en el total y en el tipo de `{role, clinical}`. Si el usuario ya
 * es miembro activo, su fila se reemplaza (no ocupa dos). `FOR UPDATE` sobre el Tenant ANTES del CAS de la
 * invitación (mismo orden que crear/reenviar: Tenant primero).
 */
export async function checkSeatForJoinInTx(
  tx: DbClient,
  p: { tenantId: string; userId: string; role: Role; clinical: boolean }
): Promise<void> {
  const t = await readTenantSeatRowInTx(tx, p.tenantId, true);
  if (!t) return; // sin Tenant la FK de la membresía falla igual; no es un caso de cupo
  const limits = await planLimitsInTx(tx, t.saasPlan, t);
  if (limits.maxUsers == null && limits.maxProfessionals == null && limits.maxStaff == null) return;
  const others = await tx.membership.findMany({
    where: { tenantId: p.tenantId, disabledAt: null, userId: { not: p.userId } },
    select: { role: true, clinical: true },
  });
  const c = { professional: 0, staff: 0 };
  for (const r of others) c[seatKindOf(r)]++;
  if (!canAddSeat(seatUsageByKind(c, limits), seatKindOf(p))) throw new SeatLimitError();
}

// ─────────────────────────────────────────────────────────────────────────────
// Invitaciones
// ─────────────────────────────────────────────────────────────────────────────

export type InviteCoreInput = {
  email: string;
  firstName: string;
  lastName: string;
  role: Role;
  specialty: string | null;
  /**
   * «¿Atiende?»: lo fija el rol (`invitationClinical`, §20.17). Ausente = el del rol; uno que lo contradiga se frena
   * con copy (`inviteClinicalError`) en vez de ignorarse en silencio.
   */
  clinical?: boolean;
};

/** §20.17: el Administrador/a no atiende. Si tiene que atender, va como Profesional con «Configuración» delegada. */
export const INVITE_ADMIN_CLINICAL_MESSAGE =
  "El Administrador/a no atiende pacientes. Si esta persona va a atender, invitala como Profesional y después dale «Configuración».";

function inviteClinicalError(role: Role, clinical: boolean | undefined): { ok: false; error: string } | null {
  if (clinical === undefined || clinical === invitationClinical(role)) return null;
  if (role === "ADMIN") return fail(INVITE_ADMIN_CLINICAL_MESSAGE);
  // PRACTITIONER siempre atiende y Secretaría/Facturación nunca: un `clinical` que contradice el rol es un error del
  // caller, no algo que se pueda «respetar».
  return fail("Ese rol no admite cambiar «¿Atiende?».");
}

type WrittenInvitation = { id: string; email: string; role: Role; expiresAt: Date };

/**
 * A3a-S-rl: crear, reenviar y generar link nuevo mandan un mail por llamada. 10/h por actor + 1 cada 10 min por
 * destinatario (hash del email: nunca en claro en la clave). Comparten el bucket del destinatario, así "crear +
 * reenviar" seguidos también cuenta. Mismo límite para el superadmin (la política de Plataforma suma el suyo).
 */
async function inviteRateLimit(actorId: string, email: string) {
  return rateLimitAll([
    { key: `invite:actor:${actorId}`, limit: 10, windowMs: 3_600_000 },
    { key: `invite:to:${hashKeyPart(email)}`, limit: 1, windowMs: 600_000 },
  ]);
}

/**
 * Crear (o re-invitar) dentro de la tx: chequeos, cupo, escritura y audit. El mail NO sale acá: sale después del
 * commit (`teamCreateInvitation`); si saliera antes y la tx se revirtiera, el invitado tendría un link que nunca
 * existió.
 *
 * Invitación viva para el mismo email (sin aceptar, sin anular, sin vencer): se reusa la fila como un «Reenviar»
 * con los datos nuevos. A3b-S-auth: re-invitar ACTUALIZA rol y datos; IAM-2a: el link del primer mail sigue
 * valiendo (el hash anterior pasa a `priorTokens`).
 */
export async function createInvitationInTx(
  tx: DbClient,
  ctx: TeamActorCtx,
  input: InviteCoreInput & { rawToken: string; now: Date }
): Promise<ActionResult<WrittenInvitation>> {
  const emailLc = normalizeEmail(input.email);
  const { tenantId } = ctx;

  const supportDenied = supportRoleError(ctx, input.role);
  if (supportDenied) return supportDenied;
  const clinicalDenied = inviteClinicalError(input.role, input.clinical);
  if (clinicalDenied) return clinicalDenied;
  const escalation = await clinicalAssignError(tx, ctx, { role: input.role, clinical: invitationClinical(input.role) });
  if (escalation) return escalation;
  if (ctx.support) {
    // BO-Z (A2): soporte no invita a NINGUNA cuenta de Plataforma (ni la suya ni la de otro superadmin): sería entrar
    // al consultorio como miembro, por fuera de la sesión de soporte auditada y con vencimiento.
    const platformAdmin = await tx.userProfile.findFirst({
      where: { email: emailEqualsFilter(emailLc), isPlatformAdmin: true },
      select: { id: true },
    });
    if (platformAdmin) return fail("Ese email es de una cuenta de Plataforma: no se puede sumar al equipo desde soporte.");
  }

  // BC4 (D-ARC-9, C-ARC11): un miembro ARCHIVADO se puede volver a invitar, como antes a uno quitado (la fila se
  // borraba). El único `Membership_userId_tenantId_key` sigue total: aceptar reusa la fila y la desarchiva en el MISMO
  // update (`joinTenantInTx`). Ocupa lugar desde la invitación (abajo), igual que alguien nuevo.
  const existing = await tx.membership.findFirst({
    where: { tenantId, user: { email: emailLc }, archivedAt: null },
    select: { id: true, disabledAt: true },
  });
  if (existing) {
    // IAM-4c: a un suspendido no se lo re-invita (cambiaría el rol por la puerta de atrás): se lo reactiva.
    return fail(
      existing.disabledAt
        ? "Ese email es de un miembro suspendido. Usá «Reactivar» en la lista del equipo."
        : "Ese email ya es miembro del consultorio."
    );
  }

  // Staff ≠ paciente (A3b-S-auth): no se invita al equipo un email que en ESTE consultorio es un paciente con
  // acceso al portal. Solo se mira el propio tenant: mirar "cualquier tenant" acá le daría a cualquier OWNER un
  // oráculo de "¿este email es paciente en algún lado?". El chequeo entre tenants lo hace la aceptación. Solo
  // `findFirst` de un id, sin traer datos de la ficha.
  const portalPatient = await tx.patient.findFirst({
    where: { tenantId, email: emailEqualsFilter(emailLc), userId: { not: null } },
    select: { id: true },
  });
  if (portalPatient) return fail("Ese email es de un paciente con acceso al portal. Para el equipo usá otro email.");

  // PL-1c (PL-D3): toda invitación reserva un lugar de su tipo (antes solo las clínicas: la Secretaria entraba gratis,
  // y en Consultorio hay 1 solo lugar no clínico). La invitación viva del mismo email no cuenta (se reemplaza).
  {
    const seat = await requireFreeSeatInTx(tx, ctx, input.now, invitationSeatKind(input.role), {
      excludeInvitationEmail: emailLc,
    });
    if (!seat.ok) return seat;
  }

  const next = { firstName: input.firstName, lastName: input.lastName, role: input.role, specialty: input.specialty };
  const expiresAt = new Date(input.now.getTime() + INVITE_TTL_MS);
  const live = await tx.invitation.findFirst({
    where: { tenantId, email: emailLc, acceptedAt: null, revokedAt: null, expiresAt: { gt: input.now } },
  });
  if (live) {
    // CAS sobre el token vigente: dos reenvíos simultáneos no pueden perder un hash de `priorTokens`.
    const upd = await tx.invitation.updateMany({
      where: { id: live.id, tenantId, token: live.token, acceptedAt: null, revokedAt: null },
      data: {
        ...next,
        token: hashInviteToken(input.rawToken),
        priorTokens: appendPriorToken(live.priorTokens, live.token),
        // T3c-1i: quien re-invita (y puede cambiar el rol) pasa a ser quien decide. Sin esto, un Admin sin «Planes y
        // pagos» re-invitaba como ADMIN una invitación viva del Titular y el invitado entraba con las caps del Titular
        // (`inviterMayGrantBillingInTx` lee este campo al activar).
        invitedById: ctx.actorUserId,
        expiresAt,
        lastSentAt: input.now,
        sendCount: { increment: 1 },
      },
    });
    if (upd.count !== 1) return fail("La invitación cambió mientras la reenviabas. Probá de nuevo.");
    const changed: Record<string, { from: unknown; to: unknown }> = {};
    for (const k of ["firstName", "lastName", "role", "specialty"] as const) {
      if (live[k] !== next[k]) changed[k] = { from: live[k], to: next[k] };
    }
    await teamAuditInTx(tx, ctx, {
      action: "invitation.reinvite",
      entity: "Invitation",
      entityId: live.id,
      payload: { email: emailLc, changed },
      platformPayload: { changed: Object.keys(changed), role: next.role },
    });
    return { ok: true, data: { id: live.id, email: live.email, role: next.role, expiresAt } };
  }
  const row = await tx.invitation.create({
    data: {
      tenantId,
      email: emailLc,
      ...next,
      token: hashInviteToken(input.rawToken),
      invitedById: ctx.actorUserId,
      expiresAt,
      lastSentAt: input.now,
      sendCount: 1,
    },
    select: { id: true, email: true, role: true, expiresAt: true },
  });
  await teamAuditInTx(tx, ctx, {
    action: "invitation.create",
    entity: "Invitation",
    entityId: row.id,
    payload: { email: emailLc, role: input.role },
    platformPayload: { role: input.role },
  });
  return { ok: true, data: row };
}

type MailOutcome = { emailSent: boolean; transport: EmailTransportName; emailStatus: InvitationEmailStatus; emailReason: string | null };

function mailOutcome(r: Awaited<ReturnType<typeof sendEmail>>): MailOutcome {
  if (r.ok) return { emailSent: true, transport: r.transport, emailStatus: "sent", emailReason: null };
  return {
    emailSent: false,
    transport: r.transport,
    emailStatus: r.transport === "blocked" ? "blocked" : r.skipped ? "skipped" : "failed",
    emailReason: r.reason,
  };
}

async function tenantMailCtx(ctx: TeamActorCtx) {
  return runTeamTx(ctx, async (tx) => {
    const [tenant, inviter] = await Promise.all([
      tx.tenant.findUnique({
        where: { id: ctx.tenantId },
        select: { name: true, publicEmail: true, vertical: true },
      }),
      // Desde Plataforma no se firma con el nombre del superadmin: el invitado no lo conoce, la invitación es
      // del consultorio («Te invitaron a sumarte a …»).
      ctx.via === "tenant"
        ? tx.userProfile.findUnique({ where: { id: ctx.actorUserId }, select: { fullName: true } })
        : Promise.resolve(null),
    ]);
    return { tenant, inviter };
  });
}

/**
 * Manda el mail `staff_invite` por `sendEmail` (que nunca tira y registra en EmailLog). Remitente «<Consultorio>
 * vía <marca>» (`FROM_NAME_SUFFIX`), Reply-To = el email público del consultorio si lo cargó. Ni el token ni la URL se loguean acá:
 * `sendEmail` solo guarda el host del link.
 */
async function sendInvitationEmail(
  ctx: TeamActorCtx,
  inv: WrittenInvitation & { rawToken: string },
  fallbackTenant: { name: string; vertical: TenantVertical | null }
): Promise<MailOutcome> {
  const m = await tenantMailCtx(ctx);
  const tenantName = m.tenant?.name ?? fallbackTenant.name;
  const rendered = staffInviteEmail({
    tenantName,
    inviterName: m.inviter?.fullName?.trim() || null,
    roleLabel: roleLabel(inv.role, m.tenant?.vertical ?? fallbackTenant.vertical),
    url: inviteUrl(inv.rawToken),
    expiresAt: inv.expiresAt,
  });
  const r = await sendEmail({
    ...rendered,
    kind: "staff_invite",
    to: inv.email,
    tenantId: ctx.tenantId,
    entity: "Invitation",
    entityId: inv.id,
    fromName: tenantName,
    replyTo: m.tenant?.publicEmail || null,
    actorId: ctx.actorUserId,
  });
  return mailOutcome(r);
}

function sendResult(ctx: TeamActorCtx, id: string, rawToken: string, mail: MailOutcome): InvitationSendResult {
  // El link es una credencial: solo lo ve quien puede actuar como dueño (OWNER o superadmin, para «copiar link»
  // cuando el mail no sale); el ADMIN se arregla con «Reenviar». BO-Z (C4): y SOLO si el mail no salió. Si salió, el
  // link ya está en la casilla del invitado: devolverlo igual dejaba una credencial viva en la pantalla (y en el
  // historial del navegador) de quien invita, también la del superadmin, sin ninguna necesidad.
  return { id, url: actsAsOwner(ctx) && !mail.emailSent ? inviteUrl(rawToken) : null, ...mail };
}

/**
 * Flujo completo de invitar (las dos puertas): rate limit → tx (`createInvitationInTx`) → mail después del commit.
 * `fallbackTenant` = lo que el caller ya sabe del consultorio (si la lectura del mail no lo encuentra).
 */
export async function teamCreateInvitation(
  ctx: TeamActorCtx,
  input: InviteCoreInput,
  fallbackTenant: { name: string; vertical: TenantVertical | null }
): Promise<ActionResult<InvitationSendResult>> {
  const emailLc = normalizeEmail(input.email);
  const rl = await inviteRateLimit(ctx.actorUserId, emailLc);
  if (!rl.ok) return fail(rateLimitedMessage(rl.retryAfterMs));
  const rawToken = newRawToken();
  const now = new Date();
  const written = await runTeamTx(ctx, (tx) =>
    createInvitationInTx(tx, ctx, { ...input, email: emailLc, rawToken, now })
  );
  if (!written.ok) return written;
  const mail = await sendInvitationEmail(ctx, { ...written.data, rawToken }, fallbackTenant);
  return { ok: true, data: sendResult(ctx, written.data.id, rawToken, mail) };
}

type ReissuableInvitation = { id: string; email: string; role: Role; token: string; priorTokens: string[]; expiresAt: Date };

/** Invitación sin aceptar ni anular (vigente o vencida: una vencida se puede reenviar). */
export function findReissuableInvitationInTx(tx: DbClient, ctx: TeamActorCtx, id: string): Promise<ReissuableInvitation | null> {
  return tx.invitation.findFirst({
    where: { id, tenantId: ctx.tenantId, acceptedAt: null, revokedAt: null },
    select: { id: true, email: true, role: true, token: true, priorTokens: true, expiresAt: true },
  });
}

/**
 * «Reenviar» y «Generar link nuevo» dentro de la tx: token nuevo + TTL extendido.
 *  - resend:     el vigente pasa a `priorTokens` (siguen valiendo).
 *  - regenerate: `priorTokens = []` (se anulan todos).
 * Reabrir una invitación VENCIDA vuelve a reservar un lugar de su tipo: pide cupo (una vigente ya lo tenía).
 */
export async function reissueInvitationInTx(
  tx: DbClient,
  ctx: TeamActorCtx,
  p: { row: ReissuableInvitation; mode: "resend" | "regenerate"; rawToken: string; now: Date }
): Promise<ActionResult<{ expiresAt: Date }>> {
  const { row, now } = p;
  if (row.expiresAt.getTime() <= now.getTime()) {
    const seat = await requireFreeSeatInTx(tx, ctx, now, invitationSeatKind(row.role));
    if (!seat.ok) return seat;
  }
  const expiresAt = new Date(now.getTime() + INVITE_TTL_MS);
  // CAS sobre el token leído y el estado: si en el medio se aceptó, se anuló u otro reenvío ganó, no se pisa nada.
  const upd = await tx.invitation.updateMany({
    where: { id: row.id, tenantId: ctx.tenantId, token: row.token, acceptedAt: null, revokedAt: null },
    data: {
      token: hashInviteToken(p.rawToken),
      priorTokens: p.mode === "resend" ? appendPriorToken(row.priorTokens, row.token) : [],
      expiresAt,
      lastSentAt: now,
      sendCount: { increment: 1 },
    },
  });
  if (upd.count !== 1) return fail("La invitación cambió mientras tanto. Recargá y probá de nuevo.");
  // `regenerate` audita: «quién anuló los links y cuándo» es justo lo que se busca después de un link filtrado.
  await teamAuditInTx(tx, ctx, {
    action: p.mode === "resend" ? "invitation.resend" : "invitation.regenerate",
    entity: "Invitation",
    entityId: row.id,
    payload: p.mode === "regenerate" ? { revokedPriorLinks: row.priorTokens.length + 1 } : {},
  });
  return { ok: true, data: { expiresAt } };
}

/** Flujo completo de reenviar / generar link nuevo: lectura → rate limit por destinatario → tx → mail. */
export async function teamReissueInvitation(
  ctx: TeamActorCtx,
  id: string,
  mode: "resend" | "regenerate",
  fallbackTenant: { name: string; vertical: TenantVertical | null }
): Promise<ActionResult<InvitationSendResult>> {
  const row = await runTeamTx(ctx, (tx) => findReissuableInvitationInTx(tx, ctx, id));
  if (!row) return fail("Invitación no encontrada, ya aceptada o anulada.");
  const rl = await inviteRateLimit(ctx.actorUserId, row.email);
  if (!rl.ok) return fail(rateLimitedMessage(rl.retryAfterMs));
  const rawToken = newRawToken();
  const now = new Date();
  const res = await runTeamTx(ctx, (tx) => reissueInvitationInTx(tx, ctx, { row, mode, rawToken, now }));
  if (!res.ok) return res;
  const mail = await sendInvitationEmail(
    ctx,
    { id: row.id, email: row.email, role: row.role, expiresAt: res.data.expiresAt, rawToken },
    fallbackTenant
  );
  return { ok: true, data: sendResult(ctx, row.id, rawToken, mail) };
}

/**
 * «Anular»: marca `revokedAt`/`revokedById` y NO borra la fila (historia; el EmailLog sigue apuntando a algo). El
 * link deja de valer porque `findInvitationByRawToken` la devuelve "revoked". Idempotente.
 */
export async function revokeInvitationInTx(
  tx: DbClient,
  ctx: TeamActorCtx,
  id: string
): Promise<"not_found" | "accepted" | "ok"> {
  const row = await tx.invitation.findFirst({
    where: { id, tenantId: ctx.tenantId },
    select: { id: true, acceptedAt: true, revokedAt: true },
  });
  if (!row) return "not_found";
  if (row.acceptedAt) return "accepted";
  if (row.revokedAt) return "ok";
  const upd = await tx.invitation.updateMany({
    where: { id: row.id, tenantId: ctx.tenantId, acceptedAt: null, revokedAt: null },
    data: { revokedAt: new Date(), revokedById: ctx.actorUserId },
  });
  if (upd.count !== 1) return "accepted";
  await teamAuditInTx(tx, ctx, { action: "invitation.revoke", entity: "Invitation", entityId: row.id });
  return "ok";
}

// ─────────────────────────────────────────────────────────────────────────────
// Miembros
// ─────────────────────────────────────────────────────────────────────────────

/** Otro cambio de rol ganó entre la lectura y el update (CAS sobre el rol leído). Tirarlo revierte la tx. */
export class RoleChangeRaceError extends Error {
  constructor() {
    super("role_change_race");
    this.name = "RoleChangeRaceError";
  }
}

export const ROLE_CHANGE_RACE_MESSAGE = "El rol cambió mientras tanto. Recargá y probá de nuevo.";

/**
 * Cambio de rol (y transferencia del OWNER cuando `role` es OWNER). IAM-4c: el rol decide si la persona ATIENDE:
 *  - a un rol clínico: se crea el `Practitioner` si falta y su agenda por defecto si no tenía;
 *  - a un rol no clínico: se FRENA si tiene turnos futuros o pacientes asignados (como `removeMember`);
 *  - PL-1c: si cambia el TIPO de lugar (profesional ↔ no clínico) y está activa, pide lugar en el tipo destino.
 *    OWNER/ADMIN conservan su «¿Atiende?» (`clinical`); PRACTITIONER lo fuerza a true, Secretaría/Facturación a false.
 * S13g: tampoco a un rol sin `plans.manage` si es responsable de planes ACTIVE.
 *
 * Reglas de quién (siempre exactamente un OWNER):
 *  - ADMIN (via tenant): no toca la membresía del OWNER ni asigna el OWNER (IAM-D3). CF3b: el co-titular llega con
 *    `actorRole: "ADMIN"` (mismos límites frente al principal) y a un co-titular le cambia el rol solo el principal.
 *  - Nadie cambia su propio rol.
 *  - Transferir: solo a alguien que aceptó y no está suspendido. Via tenant, quien transfiere queda ADMIN (como
 *    siempre). Via platform, TODOS los OWNER anteriores quedan ADMIN y se verifica que quede uno solo.
 *  - Via platform no se le saca el rol al OWNER sin transferir (quedaría el consultorio sin dueño).
 * Conteos, cupo, update y audit van en UNA tx.
 */
export async function changeMemberRoleInTx(
  tx: DbClient,
  ctx: TeamActorCtx,
  input: { membershipId: string; role: Role }
): Promise<ActionResult> {
  const { tenantId } = ctx;
  const nextRole = input.role;
  const m = await findMemberInTx(tx, tenantId, input.membershipId);
  if (!m) return fail("Miembro no encontrado.");
  // CF3b: el copy dice «principal» porque desde M23 hay más de un «titular» (el co-titular llega acá como ADMIN).
  if (!actsAsOwner(ctx) && (m.role === "OWNER" || nextRole === "OWNER")) return fail(PRINCIPAL_ONLY_MESSAGE);
  if (m.userId === ctx.actorUserId && nextRole !== m.role) {
    // CT-INT (B): sin «dueño» (jerga; en la pantalla es «titular»).
    return fail(ctx.actorRole === "OWNER" ? "No podés cambiar tu propio rol de titular." : "No podés cambiar tu propio rol.");
  }
  if (m.role === nextRole) return { ok: true, data: undefined };
  const coOwnerDenied = coOwnerTargetError(ctx, m);
  if (coOwnerDenied) return coOwnerDenied;
  const supportDenied = supportRoleError(ctx, nextRole);
  if (supportDenied) return supportDenied;
  if (ctx.via === "platform" && m.role === "OWNER") {
    return fail("Para cambiarle el rol al titular, transferí primero la titularidad a otra persona del equipo.");
  }
  const transfer = nextRole === "OWNER" && m.userId !== ctx.actorUserId;
  if (transfer) {
    // El OWNER no se transfiere a una membresía que nunca se aceptó ni a una suspendida: el consultorio quedaría
    // sin nadie que pueda entrar como dueño.
    // CF3b (auditoría de paso): el copy decía «el OWNER» (jerga del código en la pantalla).
    if (!m.acceptedAt) return fail("Solo podés transferir la titularidad a alguien que ya aceptó la invitación.");
    if (m.disabledAt) return fail("No podés transferir la titularidad a alguien suspendido. Reactivalo primero.");
  }

  // PL-1c → §20.17: el rol fija «atiende», salvo el OWNER (el único que elige): PRACTITIONER sí; ADMIN, Secretaría y
  // Facturación no. Pasar a ADMIN es pasar a un rol no clínico: mismos bloqueos (turnos futuros, pacientes, planes).
  // Quien pasa a Titular conserva el `clinical` que tenía (un Profesional sigue atendiendo; un Admin, no).
  const nextClinical = nextRole === "OWNER" ? m.clinical : nextRole === "PRACTITIONER";
  const next = { role: nextRole, clinical: nextClinical };
  const nextIsClinical = isClinicalMember(next);
  // PL-Z a3#5: pasar a alguien a un rol que atiende = darle la HC.
  if (nextIsClinical && !isClinicalMember(m)) {
    const escalation = await clinicalAssignError(tx, ctx, next);
    if (escalation) return escalation;
  }

  // PL-1c (PL-D3): cambiar a otro TIPO de lugar (estando activo) pide lugar en el tipo destino; se excluye a esta
  // persona del conteo (deja su lugar actual). Mismo tipo: nada. Un suspendido no ocupa (pedirá lugar al reactivarse).
  if (!m.disabledAt && seatKindOf(next) !== seatKindOf(m)) {
    const seat = await requireFreeSeatInTx(tx, ctx, new Date(), seatKindOf(next), { excludeMembershipIds: [m.id] });
    if (!seat.ok) return seat;
  }

  let practitionerCreated = false;
  if (nextIsClinical) {
    practitionerCreated = (await ensureClinicalPractitionerInTx(tx, tenantId, m.userId)).provisioned;
  } else {
    const prac = await tx.practitioner.findFirst({ where: { tenantId, userId: m.userId }, select: { id: true } });
    if (prac) {
      const load = await countPractitionerLoad(tx, tenantId, prac.id);
      const copy = reassignBeforeRoleChangeCopy(load.futureBookings, load.assignedPatients);
      // Tirar revierte lo de arriba; acá no se escribió nada todavía (rama no clínica), devolver alcanza.
      if (copy) return fail(copy);
    }
  }
  // Un no clínico pierde `plans.manage` aunque su rol lo tenga (C-PL5: − clínico si no atiende). Todo miembro que
  // atiende (`isClinicalMember`) tiene `plans.manage` por su rol, así que alcanza con mirar si atiende.
  if (!nextIsClinical) {
    const activePlans = await countActivePlansAsResponsible(tx, tenantId, m.userId);
    if (activePlans > 0) {
      return fail(`No se puede cambiar el rol: ${activePlansCopy(activePlans)}. Cambiá el responsable de esos planes primero.`);
    }
  }
  // T3 (C-AS1): las delegaciones del rol destino (ADMIN trae las dos; Secretaria/Facturación pierden «Planes y pagos»).
  // T3c-1i: «Planes y pagos» solo si quien actúa la puede dar (ver `grantsOnEnterRole`); se lee solo si el rol la trae.
  const mayGrantBilling = roleEntryGrantsBilling(nextRole) && (await actorMayGrantBillingInTx(tx, ctx));
  const nextGrants = grantsOnEnterRole(nextRole, m, mayGrantBilling);
  const grantsChanged = nextGrants.grantSettings !== m.grantSettings || nextGrants.grantBilling !== m.grantBilling;
  // CAS sobre el rol leído: si otro cambio ganó en el medio, no se pisa. Tirar (no devolver) revierte el
  // Practitioner/agenda que se haya creado arriba en esta misma tx.
  // T3-Z (B1): si el rol trae o saca delegaciones, el CAS mira también las leídas. `nextGrants` sale de ESA lectura:
  // sin esto, un «Configuración» o «Planes y pagos» que el Titular delegó o quitó en paralelo (`setMemberGrantsInTx`)
  // se pisaba en silencio con lo de antes. Sin cambio de delegaciones no se escriben, así que no hace falta mirarlas.
  // CF3b (M23, CHECK Membership_coOwner_role_check): «Co-titular» es solo de un PRACTITIONER, así que a cualquier otro
  // rol (ADMIN, Secretaría, Facturación, o OWNER al transferirle la titularidad) la marca se limpia en ESTA escritura;
  // en otra, la base rebota con 23514 y la tx se revierte. El CAS mira la marca leída: si el principal lo hizo
  // co-titular en el medio, quien no es el principal no le cambia el rol (`coOwnerTargetError` lo decidió sin la marca).
  const clearsCoOwner = m.grantCoOwner && nextRole !== "PRACTITIONER";
  const upd = await tx.membership.updateMany({
    where: {
      id: m.id,
      tenantId,
      role: m.role,
      clinical: m.clinical,
      grantCoOwner: m.grantCoOwner,
      ...(grantsChanged ? { grantSettings: m.grantSettings, grantBilling: m.grantBilling } : {}),
    },
    data: {
      role: nextRole,
      clinical: nextClinical,
      ...(grantsChanged ? nextGrants : {}),
      ...(nextRole !== "PRACTITIONER" ? { grantCoOwner: false } : {}),
    },
  });
  if (upd.count !== 1) throw new RoleChangeRaceError();
  // CF2-ZF3 (ZA-1): a un rol que no atiende deja de ser reservable, así que tampoco recibe ni destina un % desde ahora.
  if (isClinicalMember(m) && !nextIsClinical) {
    await closeRevenueSharesForUserInTx(tx, tenantId, m.userId, ctx.actorUserId, "member.nonClinical");
  }
  // BC2 (ZA-2, C-HCR7): vuelve a atender (aceptada y sin suspender) → su HC deja de estar en custodia.
  if (nextIsClinical && !isClinicalMember(m) && m.acceptedAt && !m.disabledAt) {
    await endCustodyOfReturningAuthorInTx(tx, { tenantId, userId: m.userId, actorUserId: ctx.actorUserId });
  }
  let demoted: number | undefined;
  if (transfer) {
    // §20.17 (el Administrador/a nunca atiende): el Titular anterior queda con «Configuración» delegada y, según
    // atendía, como PROFESIONAL (conserva agenda, turnos y pacientes; el mismo criterio que la migración M8b para los
    // ADMIN con agenda) o como ADMIN sin agenda. Antes quedaba ADMIN a secas y seguía atendiendo. Mismo tipo de
    // lugar que tenía, así que el cupo no cambia. T3 (C-AS1, decisión 2): el que queda ADMIN trae también «Planes y
    // pagos», como cualquier ADMIN nuevo (`ROLE_ENTRY_GRANTS`); el que queda Profesional, solo «Configuración».
    // CF3b (default de CT-K2): el ex-Titular NO queda co-titular. Una fila OWNER ya tiene la marca en false (CHECK de
    // M23); se escribe igual para que la regla se lea acá y no dependa de que nadie la haya prendido a mano. Si el
    // Titular nuevo quiere, se la da después con «Co-titular».
    const demote = async (where: Prisma.MembershipWhereInput) =>
      (
        await tx.membership.updateMany({
          where: { ...where, role: "OWNER", clinical: true },
          data: { role: "PRACTITIONER", grantSettings: true, grantCoOwner: false },
        })
      ).count +
      (
        await tx.membership.updateMany({
          where: { ...where, role: "OWNER", clinical: false },
          // Transferir es solo del Titular o del superadmin (arriba), así que `actsAsOwner` es la regla de T3c-1i acá.
          data: {
            role: "ADMIN",
            grantCoOwner: false,
            ...grantsOnEnterRole("ADMIN", { grantSettings: true, grantBilling: false }, actsAsOwner(ctx)),
          },
        })
      ).count;
    if (ctx.via === "tenant") {
      // BO-Z (B1): con el predicado `role: "OWNER"` y el conteo. Antes el update no miraba el rol: dos
      // transferencias simultáneas del mismo OWNER (a X y a Y) pasaban cada una su CAS sobre el destino, las dos
      // «bajaban» al que transfería y quedaban DOS OWNER. Ahora la segunda espera el lock de la fila, ve que ya no es
      // OWNER (count 0) y revierte.
      if ((await demote({ tenantId, userId: ctx.actorUserId })) !== 1) throw new RoleChangeRaceError();
    } else {
      // El superadmin no es (necesariamente) miembro: bajan todos los dueños anteriores.
      demoted = await demote({ tenantId, id: { not: m.id } });
    }
    // Invariante en los dos caminos, antes de commitear: exactamente un OWNER.
    const owners = await tx.membership.count({ where: { tenantId, role: "OWNER" } });
    if (owners !== 1) throw new RoleChangeRaceError();
  }
  await teamAuditInTx(tx, ctx, {
    action: transfer && ctx.via === "platform" ? "membership.owner.transfer" : "membership.role.change",
    entity: "Membership",
    entityId: m.id,
    payload: {
      from: m.role,
      role: nextRole,
      ...(nextClinical !== m.clinical ? { clinical: nextClinical } : {}),
      // T3 (C-AS1): el cambio de delegaciones que trae el rol queda en el MISMO evento (el backfill de M12 y el
      // historial del miembro lo leen de acá; no es un `membership.grants.change`: no lo decidió el Titular).
      ...(grantsChanged ? { grants: nextGrants } : {}),
      // CF3b: perder «Co-titular» por el cambio de rol queda en el MISMO evento (no lo decidió `setMemberCoOwnerInTx`).
      ...(clearsCoOwner ? { coOwnerCleared: true } : {}),
      ...(practitionerCreated ? { agendaProvisioned: true } : {}),
      ...(demoted !== undefined ? { userId: m.userId, previousOwnersDemoted: demoted } : {}),
    },
  });
  return { ok: true, data: undefined };
}

/**
 * «Suspender acceso» (IAM-4c, IAM-D7: suspender ≠ quitar). Marca `disabledAt`/`disabledById` y no borra nada.
 * Nadie se suspende a sí mismo y nadie suspende al dueño. Anula las invitaciones pendientes a ese email en este
 * consultorio (aceptar reactiva la membresía: una vieja viva sería una puerta de vuelta). Devuelve cuántos turnos
 * futuros activos le quedan (NO se cancelan). `changed: false` = ya estaba suspendido (idempotente).
 */
export async function suspendMemberInTx(
  tx: DbClient,
  ctx: TeamActorCtx,
  input: { membershipId: string; now: Date }
): Promise<ActionResult<SuspendMemberResult & { changed: boolean }>> {
  const { tenantId } = ctx;
  const m = await findMemberInTx(tx, tenantId, input.membershipId);
  if (!m) return fail("Miembro no encontrado.");
  if (m.userId === ctx.actorUserId) return fail("No podés suspenderte a vos mismo.");
  // CF3b: a quien no es el principal (co-titular incluido) el copy le dice quién puede; al superadmin, que nadie.
  if (m.role === "OWNER") return fail(actsAsOwner(ctx) ? "No se puede suspender al titular del consultorio." : PRINCIPAL_ONLY_MESSAGE);
  const coOwnerDenied = coOwnerTargetError(ctx, m);
  if (coOwnerDenied) return coOwnerDenied;

  const upd = await tx.membership.updateMany({
    where: { id: m.id, tenantId, disabledAt: null, role: { not: "OWNER" }, ...notCoOwnerUnlessPrincipal(ctx) },
    // PL-1c: el motivo separa la suspensión a mano de la de bajar de plan (subir de plan solo reactiva PLAN_DOWNGRADE).
    data: { disabledAt: input.now, disabledById: ctx.actorUserId, disabledReason: "MANUAL" },
  });
  const prac = await tx.practitioner.findFirst({ where: { tenantId, userId: m.userId }, select: { id: true } });
  const futureBookings = prac ? (await countPractitionerLoad(tx, tenantId, prac.id)).futureBookings : 0;
  if (upd.count !== 1) return { ok: true, data: { changed: false, futureBookings } };
  const revoked = await tx.invitation.updateMany({
    where: { tenantId, email: normalizeEmail(m.user.email), acceptedAt: null, revokedAt: null },
    data: { revokedAt: input.now, revokedById: ctx.actorUserId },
  });
  // CF2-ZF3 (ZA-1): un suspendido deja de recibir (y de destinar) un % desde ahora; reactivar no lo reabre.
  if (prac) await closeRevenueSharesForPractitionerInTx(tx, tenantId, prac.id, ctx.actorUserId, "member.suspend");
  await teamAuditInTx(tx, ctx, {
    action: "membership.suspend",
    entity: "Membership",
    entityId: m.id,
    payload: { userId: m.userId, role: m.role, futureBookings, revokedInvitations: revoked.count },
  });
  return { ok: true, data: { changed: true, futureBookings } };
}

/**
 * «Reactivar» (IAM-4c): limpia `disabledAt` y la persona vuelve con el rol que tenía. Un rol clínico sin
 * `Practitioner` se le crea en la misma tx. PL-1c: vuelve a ocupar un lugar de su tipo, así que pide uno libre.
 * `changed: false` = ya estaba activo (idempotente).
 */
export async function reactivateMemberInTx(
  tx: DbClient,
  ctx: TeamActorCtx,
  input: { membershipId: string }
): Promise<ActionResult<{ changed: boolean }>> {
  const { tenantId } = ctx;
  const m = await findMemberInTx(tx, tenantId, input.membershipId);
  if (!m) return fail("Miembro no encontrado.");
  if (m.role === "OWNER" && !actsAsOwner(ctx)) return fail(PRINCIPAL_ONLY_MESSAGE);
  if (!m.disabledAt) return { ok: true, data: { changed: false } };
  // CF3b: reactivar a un co-titular le devuelve lo del Titular: lo decide el principal.
  const coOwnerDenied = coOwnerTargetError(ctx, m);
  if (coOwnerDenied) return coOwnerDenied;
  // BO-Z (A2): reactivar devuelve el rol que tenía; si es clínico, soporte no lo reabre.
  const supportDenied = supportRoleError(ctx, m.role);
  if (supportDenied) return supportDenied;
  // PL-Z a3#5: reactivar a alguien que atiende le devuelve la HC.
  const escalation = await clinicalAssignError(tx, ctx, m);
  if (escalation) return escalation;
  // PL-1c (PL-D3): vuelve a ocupar un lugar de su tipo (antes solo los clínicos pedían lugar).
  const seat = await requireFreeSeatInTx(tx, ctx, new Date(), seatKindOf(m));
  if (!seat.ok) return seat;
  const upd = await tx.membership.updateMany({
    where: { id: m.id, tenantId, disabledAt: { not: null }, ...notCoOwnerUnlessPrincipal(ctx) },
    data: { disabledAt: null, disabledById: null, disabledReason: null },
  });
  if (upd.count !== 1) return { ok: true, data: { changed: false } };
  if (isClinicalMember(m)) {
    await ensureClinicalPractitionerInTx(tx, tenantId, m.userId);
    // BC2 (ZA-2, C-HCR7): vuelve a atender → su HC deja de estar en custodia (CUSTODY_ENDED, audit hc.revoke).
    if (m.acceptedAt) await endCustodyOfReturningAuthorInTx(tx, { tenantId, userId: m.userId, actorUserId: ctx.actorUserId });
  }
  await teamAuditInTx(tx, ctx, {
    action: "membership.reactivate",
    entity: "Membership",
    entityId: m.id,
    payload: { userId: m.userId, role: m.role, suspendedAt: m.disabledAt.toISOString(), reason: m.disabledReason },
  });
  return { ok: true, data: { changed: true } };
}

/**
 * «¿Atiende?» del Titular (PL-1c, C-PL5, decisión 8; §20.17: solo el Titular elige). PRACTITIONER siempre atiende;
 * Administrador/a, Secretaría y Facturación nunca (para eso está el cambio de rol). Única excepción: un ADMIN que
 * quedó con `clinical = true` de antes de §20.17 (hasta que lo normalice M8b) se puede pasar a «no atiende», nunca
 * al revés.
 *  - a «atiende»: pide un lugar de profesional (si está activo; deja el no clínico) y le crea `Practitioner` + agenda
 *    por defecto si no tenía, como al pasar a un rol clínico;
 *  - a «no atiende»: se FRENA con los mismos bloqueos que pasar a un rol no clínico (turnos futuros, pacientes
 *    asignados, planes ACTIVE a cargo): deja de ver HC y de ser reservable. Pide un lugar no clínico.
 * Quién: el del Titular solo lo toca quien actúa como dueño (el propio Titular, o el superadmin); nadie más cambia el
 * suyo (un Admin no se abre la HC a sí mismo). Soporte no pasa a nadie a «atiende» (le daría `clinical.read`, BO-Z A2).
 * CAS sobre `role` + `clinical` leídos; tirar `RoleChangeRaceError` revierte el `Practitioner` creado.
 */
export async function setMemberClinicalInTx(
  tx: DbClient,
  ctx: TeamActorCtx,
  i: { membershipId: string; clinical: boolean }
): Promise<ActionResult> {
  const { tenantId } = ctx;
  const m = await findMemberInTx(tx, tenantId, i.membershipId);
  if (!m) return fail("Miembro no encontrado.");
  const legacyAdminOff = m.role === "ADMIN" && !i.clinical;
  if (m.role !== "OWNER" && !legacyAdminOff) {
    return fail(
      m.role === "ADMIN"
        ? "El Administrador/a no atiende pacientes. Si esta persona va a atender, cambiale el rol a Profesional."
        : "«¿Atiende?» solo se elige para el Titular. Para los demás, cambiá el rol."
    );
  }
  if (m.role === "OWNER" && !actsAsOwner(ctx)) return fail(PRINCIPAL_ONLY_MESSAGE);
  if (m.userId === ctx.actorUserId && m.role !== "OWNER") return fail("No podés cambiar si atendés vos mismo. Pedíselo al titular.");
  if (m.clinical === i.clinical) return { ok: true, data: undefined };
  if (ctx.support && i.clinical) return fail(SUPPORT_CLINICAL_ROLE_MESSAGE);

  const next = { role: m.role, clinical: i.clinical };
  if (!m.disabledAt) {
    const seat = await requireFreeSeatInTx(tx, ctx, new Date(), seatKindOf(next), { excludeMembershipIds: [m.id] });
    if (!seat.ok) return seat;
  }
  let practitionerCreated = false;
  if (i.clinical) {
    practitionerCreated = (await ensureClinicalPractitionerInTx(tx, tenantId, m.userId)).provisioned;
  } else {
    const prac = await tx.practitioner.findFirst({ where: { tenantId, userId: m.userId }, select: { id: true } });
    if (prac) {
      const load = await countPractitionerLoad(tx, tenantId, prac.id);
      const copy = reassignBeforeRoleChangeCopy(load.futureBookings, load.assignedPatients);
      if (copy) return fail(copy);
    }
    const activePlans = await countActivePlansAsResponsible(tx, tenantId, m.userId);
    if (activePlans > 0) {
      return fail(`No puede dejar de atender: ${activePlansCopy(activePlans)}. Cambiá el responsable de esos planes primero.`);
    }
  }
  const upd = await tx.membership.updateMany({
    where: { id: m.id, tenantId, role: m.role, clinical: m.clinical },
    data: { clinical: i.clinical },
  });
  if (upd.count !== 1) throw new RoleChangeRaceError();
  // CF2-ZF3 (ZA-1): «no atiende» = deja de ser reservable: sus reglas de reparto se cierran desde ahora.
  if (!i.clinical) await closeRevenueSharesForUserInTx(tx, tenantId, m.userId, ctx.actorUserId, "member.nonClinical");
  // BC2 (ZA-2, C-HCR7): vuelve a atender (aceptada y sin suspender) → su HC deja de estar en custodia.
  if (i.clinical && m.acceptedAt && !m.disabledAt) {
    await endCustodyOfReturningAuthorInTx(tx, { tenantId, userId: m.userId, actorUserId: ctx.actorUserId });
  }
  await teamAuditInTx(tx, ctx, {
    action: "membership.clinical.change",
    entity: "Membership",
    entityId: m.id,
    payload: { userId: m.userId, role: m.role, clinical: i.clinical, ...(practitionerCreated ? { agendaProvisioned: true } : {}) },
  });
  return { ok: true, data: undefined };
}

/**
 * Permisos delegados (PL-1c, C-PL5, PL-D5): «Configuración» (`grantSettings`) y «Planes y pagos» (`grantBilling`).
 * Solo quien actúa como dueño (el Titular o el superadmin): delegar es del Titular, y un ADMIN con «Configuración» no
 * se da «Planes y pagos» a sí mismo ni a otro. Nunca sobre la membresía del Titular (ya tiene todo; marcarlo no
 * significaría nada y desmarcarlo parecería que se lo saca). Sin step-up acá: lo pide la action (PL-D11).
 * T3 (C-AS1, decisión 3): «Planes y pagos» a la Secretaria o a Facturación se rechaza (el corte de staff se la
 * negaría igual; guardarla dejaría un permiso que no rige). El CAS mira el rol leído: si en el medio lo pasaron a
 * Secretaria, no se le escribe «Planes y pagos».
 * CF3b (M23): el co-titular también delega, solo «Configuración» y solo sobre quien no es el principal ni co-titular
 * (lo suyo y lo de otro co-titular lo decide el principal). Se confirma que SIGUE siendo co-titular en esta tx
 * (`teamStandingInTx`): el ctx viene de antes de abrirla. «Planes y pagos» no lo da ni lo saca: sin `account.billing`,
 * cambiarlo es del principal (o Plataforma). Y a un co-titular nadie le da «Planes y pagos»: nunca maneja la
 * suscripción (contrato (d); `capabilitiesForMember` se lo cortaría igual, guardarlo dejaría un permiso que no rige).
 */
export async function setMemberGrantsInTx(
  tx: DbClient,
  ctx: TeamActorCtx,
  i: { membershipId: string; grantSettings: boolean; grantBilling: boolean }
): Promise<ActionResult> {
  const byCoOwner = !actsAsOwner(ctx);
  if (byCoOwner && (await teamStandingInTx(tx, ctx)) !== "coOwner") return fail("Solo el titular puede delegar permisos.");
  const { tenantId } = ctx;
  const m = await findMemberInTx(tx, tenantId, i.membershipId);
  if (!m) return fail("Miembro no encontrado.");
  if (m.role === "OWNER") return fail(byCoOwner ? PRINCIPAL_ONLY_MESSAGE : "El titular ya tiene todos los permisos.");
  const coOwnerDenied = coOwnerTargetError(ctx, m);
  if (coOwnerDenied) return coOwnerDenied;
  if (byCoOwner && i.grantBilling !== m.grantBilling) return fail(PRINCIPAL_ONLY_MESSAGE);
  if (i.grantBilling && m.grantCoOwner) return fail(CO_OWNER_BILLING_MESSAGE);
  if (i.grantBilling && STAFF_NO_BILLING_ROLES.has(m.role)) return fail(STAFF_BILLING_GRANT_MESSAGE);
  if (m.grantSettings === i.grantSettings && m.grantBilling === i.grantBilling) return { ok: true, data: undefined };
  // CAS sobre lo leído y el rol (el leído, que no es OWNER): si en el medio lo hicieron Titular (transferencia) o lo
  // pasaron a Secretaria/Facturación, no se escribe. CF3b: y la marca leída (si en el medio lo hicieron co-titular, ni
  // el co-titular le cambia nada ni el principal le escribe «Planes y pagos»).
  const upd = await tx.membership.updateMany({
    where: {
      id: m.id,
      tenantId,
      role: m.role,
      grantSettings: m.grantSettings,
      grantBilling: m.grantBilling,
      grantCoOwner: m.grantCoOwner,
    },
    data: { grantSettings: i.grantSettings, grantBilling: i.grantBilling },
  });
  if (upd.count !== 1) throw new RoleChangeRaceError();
  await teamAuditInTx(tx, ctx, {
    action: "membership.grants.change",
    entity: "Membership",
    entityId: m.id,
    payload: {
      userId: m.userId,
      from: { grantSettings: m.grantSettings, grantBilling: m.grantBilling },
      to: { grantSettings: i.grantSettings, grantBilling: i.grantBilling },
      // CF3b: quién delegó (el actorId ya lo dice; esto evita cruzarlo con la membresía de ese momento).
      ...(byCoOwner ? { byCoOwner: true } : {}),
    },
  });
  return { ok: true, data: undefined };
}

/**
 * «Co-titular» (CF3b, M23; decisión de Martin del 05-nov): lo da y lo saca SOLO el Titular principal (`account.owner`
 * en la action; acá `actsAsOwner` + relectura en la tx de que quien actúa sigue siendo el OWNER, porque un ctx con
 * `actorRole: "OWNER"` lo arma el wrapper antes de abrirla). Ni el co-titular (tampoco sobre sí mismo), ni el
 * Administrador/a, ni soporte. Via "platform" el núcleo lo admite (el superadmin actúa como el principal, igual que en
 * `setMemberGrantsInTx`), pero en CF3b no hay wrapper de Plataforma: decisión de CT-K2, se suma si Martin lo pide.
 *  - Prender: solo a un PROFESIONAL (el CHECK de M23 lo exige; OWNER ya es el principal y ADMIN, Secretaría y
 *    Facturación no atienden) que aceptó y no está suspendido. En la MISMA escritura `grantBilling = false`: el
 *    co-titular nunca maneja la suscripción (las capacidades se lo cortan igual; la fila no queda con un permiso que
 *    no rige y que reaparecería si después le sacan la marca).
 *  - Apagar: solo la marca, también a un suspendido. «Configuración» queda como estaba; «Planes y pagos» no vuelve.
 *  - Sin `expectedUpdatedAt`: `Membership` no tiene `updatedAt`. Idempotente (el pedido es el estado final) y con CAS
 *    sobre lo leído (rol, marca, «Planes y pagos» y, al prender, activo): una carrera tira `RoleChangeRaceError`.
 * Sin cupos (sigue siendo un lugar de profesional) ni efectos sobre agenda o reparto. Audit `membership.coOwner.change`.
 */
export async function setMemberCoOwnerInTx(
  tx: DbClient,
  ctx: TeamActorCtx,
  i: { membershipId: string; enabled: boolean }
): Promise<ActionResult> {
  if (ctx.support || !actsAsOwner(ctx) || (await teamStandingInTx(tx, ctx)) !== "principal") {
    return fail(PRINCIPAL_ONLY_MESSAGE);
  }
  const { tenantId } = ctx;
  const m = await findMemberInTx(tx, tenantId, i.membershipId);
  if (!m) return fail("Miembro no encontrado.");
  if (m.grantCoOwner === i.enabled) return { ok: true, data: undefined };
  // El mismo dominio que el CHECK de M23 (y que `isCoOwner`): solo PRACTITIONER, que siempre atiende.
  if (i.enabled && (m.role !== "PRACTITIONER" || !isClinicalMember(m) || !m.acceptedAt || m.disabledAt)) {
    return fail(CO_OWNER_TARGET_MESSAGE);
  }
  const upd = await tx.membership.updateMany({
    where: {
      id: m.id,
      tenantId,
      role: m.role,
      grantCoOwner: m.grantCoOwner,
      grantBilling: m.grantBilling,
      ...(i.enabled ? { acceptedAt: { not: null }, disabledAt: null } : {}),
    },
    data: i.enabled ? { grantCoOwner: true, grantBilling: false } : { grantCoOwner: false },
  });
  if (upd.count !== 1) throw new RoleChangeRaceError();
  await teamAuditInTx(tx, ctx, {
    action: "membership.coOwner.change",
    entity: "Membership",
    entityId: m.id,
    payload: { userId: m.userId, coOwner: i.enabled, ...(i.enabled && m.grantBilling ? { grantBillingCleared: true } : {}) },
  });
  return { ok: true, data: undefined };
}

/**
 * Lo que queda colgado si la persona deja de estar en el equipo (archivar; antes «quitar»). Se rechaza, con conteo,
 * mientras tenga turnos futuros activos, pacientes asignados sin archivar o planes ACTIVE a cargo (S13g): hay que
 * reasignarlos primero. null = no tiene nada (o no atiende en este consultorio).
 */
async function memberLoadErrorInTx(
  tx: DbClient,
  tenantId: string,
  userId: string,
  practitionerId: string | null
): Promise<{ ok: false; error: string } | null> {
  if (!practitionerId) return null;
  const [{ futureBookings, assignedPatients }, activePlans] = await Promise.all([
    countPractitionerLoad(tx, tenantId, practitionerId),
    countActivePlansAsResponsible(tx, tenantId, userId),
  ]);
  if (futureBookings === 0 && assignedPatients === 0 && activePlans === 0) return null;
  const parts: string[] = [];
  if (futureBookings > 0) parts.push(`${futureBookings} turno${futureBookings === 1 ? "" : "s"} futuro${futureBookings === 1 ? "" : "s"}`);
  if (assignedPatients > 0) {
    parts.push(`${assignedPatients} paciente${assignedPatients === 1 ? "" : "s"} asignado${assignedPatients === 1 ? "" : "s"}`);
  }
  // "No se puede archivar: tiene 1 paciente asignado y es responsable de 2 planes activos."
  const clauses: string[] = [];
  if (parts.length) clauses.push(`tiene ${parts.join(" y ")}`);
  if (activePlans > 0) clauses.push(activePlansCopy(activePlans));
  return fail(`No se puede archivar: ${clauses.join(" y ")}. Reasignalos primero.`);
}

/**
 * BC4 (C-ARC7): `membership.archive` / `membership.restore` en la tx de la escritura, solo ids y enums
 * (`ArchiveAuditPayload` `.strict()`: una clave con texto TIRA y revierte el write). Via "tenant" va por
 * `auditArchiveInTx` (el `AuditEvent` del consultorio, como cualquier área de Archivados); via "platform" por
 * `teamAuditInTx` (`platform.membership.archive` en el consultorio + la fila global de Plataforma, como el resto de
 * lo que hace el superadmin sobre el equipo).
 */
async function memberArchiveAuditInTx(
  tx: DbClient,
  ctx: TeamActorCtx,
  membershipId: string,
  action: "archive" | "restore",
  payload: ArchiveAuditPayload
): Promise<void> {
  if (ctx.via === "tenant") {
    await auditArchiveInTx(tx, { tenantId: ctx.tenantId, actorId: ctx.actorUserId, kind: "membership", id: membershipId, action, payload });
    return;
  }
  await teamAuditInTx(tx, ctx, {
    action: archiveAuditAction("membership", action),
    entity: "Membership",
    entityId: membershipId,
    payload: ArchiveAuditPayload.parse(payload),
  });
}

/** BC4: el Titular principal nunca se archiva (ni desde Plataforma): primero se transfiere la titularidad. */
export const ARCHIVE_OWNER_MESSAGE =
  "No se puede archivar al titular. Transferí primero la titularidad a otra persona del equipo.";

/**
 * BC4 «Archivar» a alguien del equipo (C-ARC11, §A-9, D-ARC-9; antes «Quitar», A2b-S-cfg, que BORRABA la membresía y
 * perdía quién estuvo, con qué rol y desde cuándo). Mismas guardas que el quitar de siempre: nadie se archiva a sí
 * mismo, el Titular nunca, a un co-titular solo el principal y nunca con turnos futuros, pacientes asignados o planes
 * activos a cargo. En UN update con CAS (`archivedAt IS NULL`):
 *  - `archivedAt`/`archivedByUserId` (`archiveStamp`);
 *  - `disabledAt`/`disabledById` + `disabledReason = 'MANUAL'`: la CHECK `Membership_archived_check` exige archivado ⇒
 *    deshabilitado, y MANUAL hace que subir de plan NO la reactive (`applyPlanChangeInTx` solo reactiva
 *    `PLAN_DOWNGRADE`); el cupo (`countSeatsInTx`) y la custodia de su HC («se fue», `disabledAt`) lo ven sin cambios;
 *  - `grantCoOwner = false` (el principal lo decide de nuevo si vuelve; restaurar no lo devuelve).
 * Después, en la misma tx: anula las invitaciones pendientes a su email en este consultorio (como suspender: aceptar
 * una vieja reusaría la fila y lo desarchivaría por la puerta de atrás), cierra su reparto de % (CF2-ZF3) y audita
 * `membership.archive`. UserProfile y Practitioner quedan (historia; puede estar en otros consultorios).
 */
export async function archiveMemberInTx(
  tx: DbClient,
  ctx: TeamActorCtx,
  input: { membershipId: string }
): Promise<ActionResult<{ archivedAt: Date }>> {
  const { tenantId } = ctx;
  const m = await findMemberInTx(tx, tenantId, input.membershipId);
  if (!m) return fail("Miembro no encontrado.");
  if (m.userId === ctx.actorUserId) return fail("No podés archivarte a vos mismo.");
  if (m.role === "OWNER") return fail(actsAsOwner(ctx) ? ARCHIVE_OWNER_MESSAGE : PRINCIPAL_ONLY_MESSAGE);
  const coOwnerDenied = coOwnerTargetError(ctx, m);
  if (coOwnerDenied) return coOwnerDenied;
  const prac = await tx.practitioner.findFirst({ where: { userId: m.userId, tenantId }, select: { id: true } });
  const loadDenied = await memberLoadErrorInTx(tx, tenantId, m.userId, prac?.id ?? null);
  if (loadDenied) return loadDenied;

  const stamp = archiveStamp({ userId: ctx.actorUserId });
  const upd = await tx.membership.updateMany({
    where: { id: m.id, tenantId, archivedAt: null, role: { not: "OWNER" }, ...notCoOwnerUnlessPrincipal(ctx) },
    data: {
      ...stamp,
      disabledAt: stamp.archivedAt,
      disabledById: ctx.actorUserId,
      disabledReason: "MANUAL",
      grantCoOwner: false,
    },
  });
  if (upd.count !== 1) return fail("Miembro no encontrado.");
  await tx.invitation.updateMany({
    where: { tenantId, email: normalizeEmail(m.user.email), acceptedAt: null, revokedAt: null },
    data: { revokedAt: stamp.archivedAt, revokedById: ctx.actorUserId },
  });
  // CF2-ZF3 (ZA-1): fuera del equipo, sus reglas de reparto se cierran en `now` (el Practitioner queda: historia).
  if (prac) await closeRevenueSharesForPractitionerInTx(tx, tenantId, prac.id, ctx.actorUserId, "member.remove");
  await memberArchiveAuditInTx(tx, ctx, m.id, "archive", {
    via: ctx.via,
    reason: "MANUAL",
    userId: m.userId,
    ...(prac ? { practitionerId: prac.id } : {}),
  });
  return { ok: true, data: { archivedAt: stamp.archivedAt } };
}

/**
 * @deprecated BC4 (C-ARC6 punto 5): «Quitar» ahora ARCHIVA (`archiveMemberInTx`); queda delegando hasta que ZF1 saque
 * el export (y dé vuelta `[ARC-G5]`). No borra nada.
 */
export async function removeMemberInTx(
  tx: DbClient,
  ctx: TeamActorCtx,
  input: { membershipId: string }
): Promise<ActionResult> {
  const r = await archiveMemberInTx(tx, ctx, input);
  return r.ok ? { ok: true, data: undefined } : r;
}

/** BC4 (C-ARC11): la cuenta de la persona está deshabilitada en Plataforma: restaurarla no le devolvería el acceso. */
export const RESTORE_MEMBER_USER_DISABLED_MESSAGE =
  "La cuenta de esta persona está deshabilitada en la plataforma. Pedile a soporte que la habilite antes de restaurarla.";

/**
 * BC4 «Restaurar» un miembro archivado (C-ARC11, §A-9, D-ARC-9), desde Configuración → Archivados
 * (`lib/archived/membership.ts`). Lo mismo que reactivar a un suspendido, más lo del archivo:
 *  - CAS sobre `archivedAt` (`expectedArchivedAt` de la fila que vio la persona: si alguien la restauró y la volvieron
 *    a archivar en el medio, «cambió mientras mirabas»);
 *  - la cuenta no puede estar deshabilitada en Plataforma (sería restaurar a alguien que igual no puede entrar);
 *  - soporte no reabre un rol clínico y sumar a alguien que atiende pide Titular o profesional (`supportRoleError`,
 *    `clinicalAssignError`, las mismas barreras que reactivar e invitar);
 *  - pide un lugar libre de su tipo (`requireFreeSeatInTx`, copy del cupo lleno; la invitación pendiente a su email no
 *    cuenta doble y se anula: con la fila restaurada, aceptarla le cambiaría el rol por la puerta de atrás);
 *  - vuelve con el ROL de antes y SIN delegaciones ni «Co-titular» (las decide de nuevo quien corresponde), habilitada,
 *    y limpia `archivedAt`/`archivedByUserId` + `disabledAt`/`disabledById`/`disabledReason` en el MISMO update (la
 *    CHECK `Membership_archived_check` rechaza cualquier otro orden);
 *  - si atiende: su `Practitioner` + agenda (como reactivar) y `endCustodyOfReturningAuthorInTx` (su HC deja de estar
 *    en custodia: vuelve a atender, C-HCR7).
 */
export async function restoreMemberInTx(
  tx: DbClient,
  ctx: TeamActorCtx,
  input: { membershipId: string; expectedArchivedAt?: Date | null; now?: Date }
): Promise<ActionResult<{ changed: boolean }>> {
  const { tenantId } = ctx;
  const now = input.now ?? new Date();
  const m = await tx.membership.findFirst({
    where: { id: input.membershipId, tenantId, archivedAt: { not: null } },
    select: {
      id: true,
      userId: true,
      role: true,
      clinical: true,
      acceptedAt: true,
      archivedAt: true,
      user: { select: { email: true, disabledAt: true } },
    },
  });
  if (!m || !m.archivedAt) return fail(ARCHIVE_COPY.notFound);
  if (input.expectedArchivedAt && m.archivedAt.getTime() !== input.expectedArchivedAt.getTime()) {
    return fail(ARCHIVE_COPY.stale);
  }
  // Un OWNER archivado no puede existir (archivar lo frena); si apareciera, lo decide el principal.
  if (m.role === "OWNER" && !actsAsOwner(ctx)) return fail(PRINCIPAL_ONLY_MESSAGE);
  if (m.user.disabledAt) return fail(RESTORE_MEMBER_USER_DISABLED_MESSAGE);
  const supportDenied = supportRoleError(ctx, m.role);
  if (supportDenied) return supportDenied;
  const escalation = await clinicalAssignError(tx, ctx, m);
  if (escalation) return escalation;
  const emailLc = normalizeEmail(m.user.email);
  const seat = await requireFreeSeatInTx(tx, ctx, now, seatKindOf(m), { excludeInvitationEmail: emailLc });
  if (!seat.ok) return seat;

  const upd = await tx.membership.updateMany({
    where: { id: m.id, tenantId, archivedAt: m.archivedAt },
    data: {
      ...restoreStamp(),
      disabledAt: null,
      disabledById: null,
      disabledReason: null,
      grantCoOwner: false,
      grantSettings: false,
      grantBilling: false,
    },
  });
  if (upd.count !== 1) return fail(ARCHIVE_COPY.stale);
  await tx.invitation.updateMany({
    where: { tenantId, email: emailLc, acceptedAt: null, revokedAt: null },
    data: { revokedAt: now, revokedById: ctx.actorUserId },
  });
  let practitionerId: string | null = null;
  if (isClinicalMember(m)) {
    practitionerId = (await ensureClinicalPractitionerInTx(tx, tenantId, m.userId)).practitionerId;
    // BC2 (ZA-2, C-HCR7) / BC4 (§A-9): vuelve a atender → su HC deja de estar en custodia (CUSTODY_ENDED).
    if (m.acceptedAt) await endCustodyOfReturningAuthorInTx(tx, { tenantId, userId: m.userId, actorUserId: ctx.actorUserId });
  }
  await memberArchiveAuditInTx(tx, ctx, m.id, "restore", {
    via: ctx.via,
    userId: m.userId,
    ...(practitionerId ? { practitionerId } : {}),
  });
  return { ok: true, data: { changed: true } };
}

/**
 * Límite de «Mandar link para nueva contraseña»: cada pedido es un mail con una llave de la cuenta. 10/h por actor
 * + 1 cada 10 min por destinatario (hash del email, nunca en claro).
 */
async function memberResetRateLimit(actorId: string, email: string) {
  return rateLimitAll([
    { key: `member-reset:actor:${actorId}`, limit: 10, windowMs: 3_600_000 },
    { key: `member-reset:to:${hashKeyPart(email)}`, limit: 1, windowMs: 600_000 },
  ]);
}

/**
 * «Mandar link para nueva contraseña» (IAM-4c), las dos puertas. `issueAccessLink({ kind: "recovery" })` + mail
 * `adminPasswordResetEmail` por `sendEmail` (EmailLog con entity Membership). Quien lo pide NUNCA ve el link (ni
 * en el resultado, ni en el audit, ni en los logs): es un clic que entra a la cuenta de otra persona. Tampoco el
 * superadmin: con el link se tomaría una cuenta que puede ser miembro de otros consultorios.
 *
 * No se manda: al dueño si lo pide un ADMIN, a un suspendido, ni si el usuario de Auth que resuelve GoTrue no es
 * el de la membresía (email desincronizado: se corta antes de mandar una llave a otra cuenta).
 */
export async function teamSendMemberPasswordReset(
  ctx: TeamActorCtx,
  membershipId: string,
  fallbackTenantName: string
): Promise<ActionResult<MemberPasswordResetResult>> {
  const m = await runTeamTx(ctx, (tx) => findMemberInTx(tx, ctx.tenantId, membershipId));
  if (!m) return fail("Miembro no encontrado.");
  if (m.role === "OWNER" && !actsAsOwner(ctx)) return fail(PRINCIPAL_ONLY_MESSAGE);
  if (m.disabledAt) return fail("Está suspendido: reactivalo antes de mandarle un link para entrar.");
  const email = normalizeEmail(m.user.email);
  const rl = await memberResetRateLimit(ctx.actorUserId, email);
  if (!rl.ok) return fail(rateLimitedMessage(rl.retryAfterMs));

  const link = await issueAccessLink({ email, kind: "recovery", next: "/reset" });
  if (!link.ok) {
    if (link.code === "not_found") {
      return fail("Esa persona todavía no tiene cuenta para ingresar. Si tiene una invitación pendiente, reenviásela.");
    }
    if (link.code === "rate_limited") return fail("El servicio de acceso está limitando los pedidos. Probá de nuevo en unos minutos.");
    return fail("No pudimos generar el link. Probá de nuevo en unos minutos.");
  }
  if (link.userId && link.userId !== m.userId) {
    logger.warn("membership.password_reset.user_mismatch", { tenantId: ctx.tenantId, membershipId: m.id });
    return fail("No pudimos generar el link para esta cuenta. Avisale a soporte.");
  }

  const tenant = await runTeamTx(ctx, (tx) =>
    tx.tenant.findUnique({ where: { id: ctx.tenantId }, select: { name: true, publicEmail: true } })
  );
  const tenantName = tenant?.name ?? fallbackTenantName;
  const r = await sendEmail({
    ...adminPasswordResetEmail({ tenantName, url: link.url }),
    kind: "admin_password_reset",
    to: email,
    tenantId: ctx.tenantId,
    entity: "Membership",
    entityId: m.id,
    fromName: tenantName,
    replyTo: tenant?.publicEmail || null,
    actorId: ctx.actorUserId,
  });
  const outcome: MemberPasswordResetResult = mailOutcome(r);
  // Sin el link ni el email: quién lo pidió, para quién (userId) y si salió.
  const payload = { userId: m.userId, emailStatus: outcome.emailStatus, transport: outcome.transport };
  await runTeamTx(ctx, (tx) =>
    teamAuditInTx(tx, ctx, { action: "membership.password_reset.send", entity: "Membership", entityId: m.id, payload })
  );
  return { ok: true, data: outcome };
}
