import { createHash, randomBytes, randomUUID } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { expect, type Locator, type Page, type Request } from "@playwright/test";
import type { PrismaClient } from "@prisma/client";
import { uniqueSuffix } from "../../helpers/tenant-factory";
import { cleanupErasureRequests } from "../../helpers/erasure-cleanup";
import { LEGAL_VERSION } from "../../../lib/legal";
import { arAt, arDay } from "./cf";
import { cleanupPp, createPpClinic, type PpClinic } from "./pp-e2e-a";
import { deleteArcSuperadmin, type User } from "./arc";
import { E2E_PASSWORD, E2E_USERS_FILE } from "./e2e-constants.mjs";

/**
 * CF6c · SUP-E2E (W4) · piezas de `tests/e2e/cf6-sup.spec.ts` (supresión a pedido, ADR-054, Ley 25.326 art. 16;
 * `wip-20/cf6-design-sup-leg.md` C-SUP1..12, §C.7) contra el server de la suite: GoTrue falso, mails en `log`, Docker
 * local. NUNCA prod, nunca seeds: consultorios propios de la factory (`createPpClinic`) y cuentas del portal propias,
 * borradas en el `finally` de cada test (si la corrida se corta, `sweepOrphanTestTenants` barre los consultorios).
 *
 * Datos SINTÉTICOS con prefijo `Supe2e` / `SUPE2E-DNI-`: el nombre, el apellido y el DNI de cada ficha son centinelas que
 * la spec busca en el HTML de la tarjeta «Supresión de datos» (C-SUP8 / C-SUP11: nunca nombre ni DNI del paciente).
 *
 * Las precondiciones (fichas, una evolución, turnos, el hilo LEAD con origen PRIVACY, un pedido ya OPEN / AWAITING /
 * CONFIRMED) van directo a la base local: son el «estado anterior» de cada escenario. Lo que se prueba (vincular, pedir la
 * confirmación, confirmar por el link, ver el alcance, suprimir, la casilla del portal, archivar en Usuarios) va SIEMPRE
 * por la UI o por HTTP real.
 *
 * Por qué el token del link se siembra: con `EMAIL_TRANSPORT=log` el mail no queda en ningún lado legible (el stdout
 * del server está en `ignore` en la config) y la base guarda solo el sha256. El pedido AWAITING se crea con el hash de un
 * token que genera la spec, con la MISMA derivación del núcleo (`erasureConfirmTokenHash`: sha256 de los 32 bytes,
 * base64url canónico). Si el núcleo cambia la derivación, `[CF6-SUP-E2E3]` cae en el primer POST («Este link no sirve»).
 *
 * Limpieza: `PatientErasureRequest` no se borra nunca desde la app (el guard de M39 rechaza DELETE también al owner) y
 * los registros de Plataforma y de seguridad son solo inserción: se limpian en réplica LOCAL a la tx por ids, como las
 * suites de integración de SUP (`tests/helpers/erasure-cleanup.ts`, que declara que la reusa la E2E).
 */

export type SupUser = User;

/** Prefijo de todo lo sintético que es PHI de la ficha (lo que la tarjeta NO puede mostrar). */
export const SUP_PHI_PREFIX = "Supe2e";

function readUsers(): User[] {
  try {
    return JSON.parse(readFileSync(E2E_USERS_FILE, "utf8")) as User[];
  } catch {
    return [];
  }
}

function addFileUser(u: User): void {
  if (existsSync(E2E_USERS_FILE)) writeFileSync(E2E_USERS_FILE, JSON.stringify([...readUsers(), u], null, 2));
}

/**
 * Cuenta del portal con contraseña (sin Membership), sumada al GoTrue falso. `termsVersion` = la que aceptó: por
 * defecto la vigente (LEG-FIX); una vieja la manda a la re-aceptación de `/portal/incorporacion` (C-LEG4).
 */
export async function createSupAccount(db: PrismaClient, tag: string, opts: { termsVersion?: string } = {}): Promise<SupUser> {
  // UUID y no `test-user-…` (SUP-E2E-H1): la supresión banea y borra en Auth con `auth.admin.updateUserById` /
  // `deleteUser`, y supabase-js valida que el id sea un UUID ANTES de llamar (`validateUUID`). Con un id de la factory el
  // ban «falla» y `executeErasure` corta con `ban_failed` («No pudimos cortar el acceso…»), que en prod no pasa (los ids
  // de GoTrue son UUID). El email lleva el prefijo para reconocerlo en la base local.
  const id = randomUUID();
  const u: SupUser = { id, email: `supe2e-${id}@test.local`, password: E2E_PASSWORD, fullName: `${SUP_PHI_PREFIX}Titular ${tag}` };
  await db.userProfile.create({ data: { id, email: u.email, fullName: u.fullName } });
  await db.patientUserProfile.create({
    data: {
      userId: id,
      firstName: `${SUP_PHI_PREFIX}Titular`,
      lastName: tag,
      termsVersion: opts.termsVersion ?? LEGAL_VERSION,
      termsAcceptedAt: new Date(Date.now() - 30 * 86_400_000),
    },
  });
  addFileUser(u);
  return u;
}

/** Consultorio propio con nombre reconocible en la tabla del alcance (el nombre del consultorio SÍ se muestra). */
export async function createSupClinic(db: PrismaClient, label: string): Promise<PpClinic> {
  return createPpClinic(db, `SUPE2E Consultorio ${label} ${uniqueSuffix().slice(-4)}`);
}

export type SupPatient = { id: string; firstName: string; lastName: string; documentId: string };

/**
 * Ficha VINCULADA a la cuenta (`Patient.userId`), con nombre, apellido y DNI centinela.
 *  - `note`: una evolución firmada (HC: `CLINICAL_NOTE`, «Se conserva» siempre);
 *  - `futureBooking`: un turno CONFIRMED dentro de 5 días (no es HC ni cobro: con el flag prendido sería «Se borra»).
 */
export async function addSupPatient(
  db: PrismaClient,
  c: PpClinic,
  u: SupUser,
  o: { note?: boolean; futureBooking?: boolean } = {}
): Promise<SupPatient> {
  const s = uniqueSuffix().replace(/[^a-z0-9]/gi, "");
  const p = { firstName: `${SUP_PHI_PREFIX}Nombre${s}`, lastName: `${SUP_PHI_PREFIX}Apellido${s}`, documentId: `SUPE2E-DNI-${s}` };
  const row = await db.patient.create({
    data: { tenantId: c.tenantId, ...p, email: u.email, assignedPractitionerId: c.practitionerId, userId: u.id },
    select: { id: true },
  });
  if (o.futureBooking) {
    await db.booking.create({
      data: {
        tenantId: c.tenantId,
        patientId: row.id,
        practitionerId: c.practitionerId,
        serviceId: c.serviceId,
        scheduledFor: arAt(arDay(5), 10),
        durationMin: 45,
        status: "CONFIRMED",
        idempotencyKey: `e2e-supe2e-${row.id}-f`,
      },
    });
  }
  if (o.note) {
    await db.clinicalNote.create({
      data: {
        tenantId: c.tenantId,
        patientId: row.id,
        kind: "EVOLUTION",
        title: "Evolución",
        body: "Texto sintético de la evolución (E2E).",
        occurredAt: new Date(Date.now() - 7 * 86_400_000),
        authorUserId: c.userId,
        authorPractitionerId: c.practitionerId,
        authorName: "Profesional E2E",
        idempotencyKey: `e2e-supe2e-${row.id}-n`,
      },
    });
  }
  return { id: row.id, ...p };
}

/** Un turno pasado ATENDIDO (COMPLETED) en la ficha: cambia el alcance (`ATTENDED`, QA SUP (5)). */
export async function addAttendedBooking(db: PrismaClient, c: PpClinic, patientId: string): Promise<void> {
  await db.booking.create({
    data: {
      tenantId: c.tenantId,
      patientId,
      practitionerId: c.practitionerId,
      serviceId: c.serviceId,
      scheduledFor: arAt(arDay(-3), 11),
      durationMin: 45,
      status: "COMPLETED",
      idempotencyKey: `e2e-supe2e-${patientId}-a-${uniqueSuffix()}`,
    },
  });
}

/** Hilo LEAD con origen PRIVACY (lo que deja `/contacto?motivo=privacidad`); `leadName` NO es PHI de la ficha. */
export async function createPrivacyThread(db: PrismaClient, leadEmail: string): Promise<string> {
  const t = await db.supportThread.create({
    data: {
      kind: "LEAD",
      source: "PRIVACY",
      subject: "Privacidad · consulta E2E",
      leadName: "Consulta privacidad E2E",
      leadEmail,
    },
    select: { id: true },
  });
  await db.supportMessage.create({
    data: { threadId: t.id, authorKind: "LEAD", body: "Quiero que borren mis datos (mensaje sintético de la E2E)." },
  });
  return t.id;
}

/** Token del link (32 bytes, base64url canónico) y su hash, con la derivación del núcleo (`erasureConfirmTokenHash`). */
export function newConfirmToken(): { token: string; hash: string } {
  const buf = randomBytes(32);
  return { token: buf.toString("base64url"), hash: createHash("sha256").update(buf).digest("hex") };
}

/** `EmailLog.toHash`: sha256 del email normalizado (trim + minúsculas), como `emailToHash` de `lib/email/log.ts`. */
export function emailHash(email: string): string {
  return createHash("sha256").update(email.trim().toLowerCase()).digest("hex");
}

/** Pedido precondición sobre el hilo (lo que dejaron antes Plataforma, el link o la sesión). */
export async function seedErasureRequest(
  db: PrismaClient,
  p: {
    threadId: string;
    userId: string;
    status: "OPEN" | "AWAITING" | "CONFIRMED";
    openedByUserId: string | null;
    tokenHash?: string;
  }
): Promise<string> {
  const now = new Date();
  const base = { threadId: p.threadId, userId: p.userId, status: p.status, openedByUserId: p.openedByUserId };
  const data =
    p.status === "AWAITING"
      ? {
          ...base,
          confirmTokenHash: p.tokenHash!,
          confirmSentAt: now,
          confirmExpiresAt: new Date(now.getTime() + 72 * 3_600_000),
          confirmSends: 1,
        }
      : p.status === "CONFIRMED"
        ? { ...base, identityVia: "EMAIL_LINK", confirmedAt: now }
        : base;
  const r = await db.patientErasureRequest.create({ data, select: { id: true } });
  return r.id;
}

export function requestRow(db: PrismaClient, id: string) {
  return db.patientErasureRequest.findUniqueOrThrow({
    where: { id },
    select: {
      status: true,
      identityVia: true,
      openedByUserId: true,
      confirmTokenHash: true,
      confirmAttempts: true,
      confirmSends: true,
      confirmedAt: true,
      executedAt: true,
      executedByUserId: true,
      closeReason: true,
    },
  });
}

/** La tarjeta «Supresión de datos» del ticket (C-SUP11): `Card[aria-labelledby="privacy-erasure-title"]`. */
export function privacyCard(page: Page): Locator {
  return page.locator('[aria-labelledby="privacy-erasure-title"]');
}

/** Los centinelas de PHI de una ficha (nombre, apellido, DNI) no aparecen en el HTML. */
export function expectNoPhi(html: string, patients: SupPatient[], where: string): void {
  for (const p of patients) {
    for (const v of [p.firstName, p.lastName, p.documentId]) expect(html.includes(v), `${where} sin «${v}»`).toBe(false);
  }
}

/**
 * Las llamadas a server actions de la página (POST con `Next-Action`): el body es el input serializado. Sirve para
 * afirmar QUÉ mandó la tarjeta (W3-REV-10: `expectedScopeHash` de la vista previa y el email tipeado), no solo el efecto.
 */
export function recordActionPosts(page: Page): Request[] {
  const out: Request[] = [];
  page.on("request", (r) => {
    if (r.method() === "POST" && r.headers()["next-action"]) out.push(r);
  });
  return out;
}

/** Limpieza de todo lo de un test (por ids; ver la cabecera). Best-effort por paso: un rojo no tapa al de la spec. */
export async function cleanupSup(
  db: PrismaClient,
  o: { clinics: Array<PpClinic | undefined>; users: Array<SupUser | null | undefined>; threadIds: string[]; superadmins: Array<User | null> }
): Promise<void> {
  const userIds = o.users.filter((u): u is SupUser => !!u).map((u) => u.id);
  const saIds = o.superadmins.filter((u): u is User => !!u).map((u) => u.id);
  const all = [...userIds, ...saIds];
  const reqIds = (
    await db.patientErasureRequest.findMany({
      where: { OR: [{ userId: { in: userIds } }, { threadId: { in: o.threadIds } }] },
      select: { id: true },
    })
  ).map((r) => r.id);
  await db.emailLog.deleteMany({ where: { tenantId: null, entityId: { in: [...reqIds, ...userIds] } } }).catch(() => {});
  await cleanupErasureRequests(db, { userIds, threadIds: o.threadIds }).catch((e) => console.warn("cleanup erasure", e));
  if (all.length) {
    await db
      .$transaction([
        db.$executeRawUnsafe(`SET LOCAL session_replication_role = replica`),
        db.$executeRaw`DELETE FROM "PlatformAuditEvent" WHERE "tenantId" IS NULL AND ("targetUserId" = ANY(${all}::text[]) OR "actorId" = ANY(${all}::text[]))`,
        db.$executeRaw`DELETE FROM "UserSecurityEvent" WHERE "userId" = ANY(${all}::text[])`,
      ])
      .catch((e) => console.warn("cleanup audit", e));
  }
  await cleanupPp(db, o.clinics, o.users.filter((u): u is SupUser => !!u).map((u) => u.email));
  for (const sa of o.superadmins) await deleteArcSuperadmin(db, sa);
}
