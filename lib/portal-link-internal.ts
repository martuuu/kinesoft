import "server-only";
/**
 * Vinculación de la identidad de portal con la ficha (`Patient.userId`). Extraído de la ruta del callback en IAM-0a
 * para poder testear la función REAL contra Postgres: un route handler de Next solo puede exportar los verbos HTTP y
 * la config.
 *
 * Desde ES4 (S24a) el vínculo ES la autorización del portal (`lib/portal-identity-internal.ts` resuelve por
 * (tenantId, userId) y nunca por email), así que este archivo es el ÚNICO lookup por email con fines de vínculo (el
 * otro, `resolvePortalLinkTarget`, solo decide a quién mandarle un link; ES4-D3).
 *
 * Reglas de auto-vínculo (PD-15, §14.8 E3): se vincula solo si TODAS:
 *   - email verificado (lo chequea el caller y se vuelve a chequear acá): una identidad sin verificar nunca se
 *     vincula a PHI;
 *   - no es staff (A3b, AUDIT §5.22): con Membership en cualquier consultorio no se vincula; desde PP (H-ID-2) tampoco
 *     un superadmin ni una cuenta deshabilitada (`portalAccountDenial`, la misma regla que autoriza el portal);
 *   - hay EXACTAMENTE una ficha con ese email (normalizado, sin distinguir mayúsculas) en ESE consultorio;
 *   - esa ficha no tiene `userId`.
 * 0 fichas → `no_patient`; más de una → `ambiguous` («Pedile a tu consultorio que te invite»). Hasta ES4, con dos
 * fichas del mismo email (familia que comparte el mail; el único (tenantId, email) distingue mayúsculas) se vinculaba
 * «la más vieja»: la cuenta del hijo podía quedar atada a la ficha de la madre sin que nadie lo decidiera. Ahora eso
 * lo resuelve la invitación del consultorio (token, `/portal/vincular`), que apunta a UNA ficha.
 *
 * Escritura: `linkPatientCas`, un CAS que exige count 1. Antes era `update({ where: { id } })` después de leer: una
 * ficha tomada por otra cuenta entre la lectura y la escritura se pisaba (toma de ficha), y el P2002 de
 * (tenantId, userId) salía como 500 del callback.
 *
 * IAM-0a: match de email EXACTO. Con `equals` + `mode: "insensitive"` el email iba pelado a un `ILIKE` y
 * `jpere_@hotmail.com` (verificado) se vinculaba a la ficha de `jperez@hotmail.com`. Filtro escapado + `sameEmail`.
 * IAM-3c: el log de rechazo no lleva el email (alcanza con slug y motivo).
 */
// Callback de auth sin Actor; el consultorio sale del slug y se escribe Patient/PatientTenantLink → canal service
// (BYPASSRLS). Ver lib/db.ts#prismaService. Por eso cada where lleva el tenantId explícito.
import { Prisma } from "@prisma/client";
import { prismaService as prisma } from "@/lib/db";
import { logger } from "@/lib/logger";
import { emailEqualsFilter, sameEmail } from "@/lib/email-match";
import { notifyTenantOwners } from "@/lib/notifications-internal";
import { shortNameFromParts } from "@/lib/patient-short-name";
import { verifyPortalClaimCookie, verifyPortalClaimMailToken } from "@/lib/portal-claim-token";
import { patientHasClinicFootprintInTx } from "@/lib/patient-claim-footprint-internal";
// Ciclo de imports (portal-identity-internal → public-booking-internal → este archivo) solo de funciones usadas en
// tiempo de llamada: ninguna se evalúa al cargar el módulo.
import { portalAccountDenial } from "@/lib/portal-identity-internal";

export type PortalLinkOutcome =
  | "linked"
  | "already"
  | "no_tenant"
  | "unverified"
  | "staff"
  | "no_patient"
  | "ambiguous" // >1 ficha con ese email exacto en el consultorio → pedir invitación
  | "linked_elsewhere"
  | "conflict"; // CAS count 0 o P2002 (ya tiene otra ficha en ese consultorio)

export type LinkUser = { id: string; email: string | null | undefined; emailVerified: boolean };

/**
 * CAS único del portal. Exige count === 1. Lo usan el auto-vínculo y /portal/vincular. Captura P2002 → "conflict".
 *
 * SQL equivalente (literal PLANES §12):
 *   UPDATE "Patient" SET "userId"=$me WHERE id=$p AND "tenantId"=$t AND ("userId" IS NULL OR "userId"=$me) → count 1
 *   + upsert PatientTenantLink (como hoy).
 *
 * «already» = la ficha ya era de esta cuenta: no se reescribe la fila (cada login la tocaría y `Patient.updatedAt`
 * es el optimistic lock del lado consultorio: le daría «alguien la modificó» a la Secretaria que la está editando).
 * El único caso en que se escribe es el que efectivamente vincula, y ese va por el CAS con count 1.
 */
export async function linkPatientCas(o: {
  userId: string;
  tenantId: string;
  patientId: string;
}): Promise<"linked" | "already" | "conflict"> {
  try {
    return await prisma.$transaction((tx) => linkPatientCasInTx(tx, o));
  } catch (err) {
    // P2002 de `Patient_tenantId_userId_key`: la cuenta ya tiene OTRA ficha en este consultorio. Antes subía como 500
    // del callback (AUDIT `portal-userid-unique-500`). El upsert del link no puede chocar (es upsert).
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") return "conflict";
    throw err;
  }
}

/**
 * El CAS de `linkPatientCas` dentro de una tx AJENA (PP CLAIM-TRN): el reclamo C-PP3 lo corre después del
 * `FOR UPDATE` de la ficha y del chequeo de lo cargado por el consultorio, y el turnero con sesión («Para mí») en la
 * MISMA tx que crea la ficha. Mismo SQL, misma regla (count 1). Un P2002 acá ABORTA la tx del caller: quien lo llama
 * descarta antes el caso conocido (la cuenta ya tiene una ficha viva en el consultorio) y trata el P2002 de una
 * carrera como «no se vinculó».
 */
export async function linkPatientCasInTx(
  tx: Prisma.TransactionClient,
  o: { userId: string; tenantId: string; patientId: string },
): Promise<"linked" | "already" | "conflict"> {
  const current = await tx.patient.findFirst({
    where: { id: o.patientId, tenantId: o.tenantId },
    select: { userId: true },
  });
  // Inexistente o de otro consultorio (las FK saltean RLS: el par se valida acá) → nada que vincular.
  if (!current) return "conflict";
  let outcome: "linked" | "already";
  if (current.userId === o.userId) {
    outcome = "already";
  } else {
    // ES4-Z (M1): una ficha ARCHIVADA de esta cuenta en el consultorio (archivada antes de que archivar
    // desvinculara) ocupa el único (tenantId, userId) y haría P2002. Se libera acá, en la misma tx del vínculo.
    await tx.patient.updateMany({
      where: { tenantId: o.tenantId, userId: o.userId, archivedAt: { not: null }, NOT: { id: o.patientId } },
      data: { userId: null },
    });
    const { count } = await tx.patient.updateMany({
      where: {
        id: o.patientId,
        tenantId: o.tenantId,
        OR: [{ userId: null }, { userId: o.userId }],
      },
      data: { userId: o.userId },
    });
    // count 0 = otra cuenta la tomó entre la lectura (del caller o la de arriba) y este write.
    if (count !== 1) return "conflict";
    outcome = "linked";
  }
  await tx.patientTenantLink.upsert({
    where: { patientId_tenantId: { patientId: o.patientId, tenantId: o.tenantId } },
    create: { patientId: o.patientId, tenantId: o.tenantId },
    update: {},
  });
  return outcome;
}

export async function linkPortalPatientOnCallback(user: LinkUser, tenantSlug: string): Promise<PortalLinkOutcome> {
  if (!user.email || !user.emailVerified) return "unverified";
  // PP (H-ID-2, hallazgo 91 de PP; era el «59» de ID antes de renumerar): antes se miraba solo la Membership, así
  // que un superadmin o una cuenta deshabilitada que entraba por el link mágico quedaba VINCULADA (`Patient.userId`
  // escrito) aunque después
  // `requirePortalPatient` la rechazara: la ficha quedaba tomada por una cuenta que nunca la iba a poder usar, y el
  // paciente real ya no la podía reclamar. Ahora es la MISMA regla que autoriza el portal (`portalAccountDenial`, C-PP1)
  // y que el reclamo (`portalAccountEligibility`). El outcome sigue siendo `staff` para los tres motivos: los callers
  // solo distinguen «vinculó o no»; el motivo va al log.
  const [tenant, denied] = await Promise.all([
    prisma.tenant.findUnique({ where: { slug: tenantSlug }, select: { id: true } }),
    portalAccountDenial(user.id),
  ]);
  if (tenant && denied !== null) {
    logger.warn("portal.link.refused", { tenantSlug, reason: denied === "staff" ? "identity_is_staff" : denied });
    return "staff";
  }
  if (!tenant) return "no_tenant";
  // Ya vinculada a ESTA cuenta en este consultorio (el único (tenantId, userId) no admite una segunda ficha):
  // nada que hacer, y sin escribir.
  const already = await prisma.patient.findFirst({
    where: { tenantId: tenant.id, userId: user.id, archivedAt: null },
    select: { id: true },
  });
  if (already) return "already";
  const candidates = await prisma.patient.findMany({
    // ES4-Z (M1): las archivadas no son candidatas (el portal no las muestra) ni cuentan para `ambiguous`.
    where: { tenantId: tenant.id, email: emailEqualsFilter(user.email), archivedAt: null },
    select: { id: true, userId: true, email: true },
  });
  const exact = candidates.filter((c) => sameEmail(c.email, user.email));
  if (exact.length === 0) return "no_patient";
  // PD-15: exactamente UNA ficha con ese email en el consultorio. Con dos (aunque una esté libre) no se adivina cuál
  // es la de esta persona: lo decide el consultorio con la invitación.
  if (exact.length > 1) {
    logger.warn("portal.link.refused", { tenantSlug, reason: "ambiguous" });
    return "ambiguous";
  }
  const patient = exact[0];
  if (patient.userId != null) {
    // Nunca se re-vincula una ficha de otra identidad (anti-takeover, AUDIT §5.8).
    logger.warn("portal.link.refused", { tenantSlug, reason: "patient already linked to a different identity" });
    return "linked_elsewhere";
  }
  const r = await linkPatientCas({ userId: user.id, tenantId: tenant.id, patientId: patient.id });
  if (r === "conflict") logger.warn("portal.link.refused", { tenantSlug, reason: "conflict" });
  return r;
}

const PORTAL_TENANT_RE = /^\/portal\/c\/([a-z0-9-]{1,64})(?:[/?#]|$)/;

/**
 * ¿El destino del ingreso es el portal (y no la página de invitación)? Lo comparten el vínculo por email
 * (`linkPortalPatientsOnSignIn`) y el reclamo con `ks_claim` (`consumePortalClaimOnSignIn`, PP-W1-FIX M3: la cookie se
 * consume SOLO si el `next` es `/portal…`). `/portal/vincular…` queda afuera en los dos: ahí vincula la página con el
 * token de la invitación (que apunta a UNA ficha), y un reclamo en el mismo ingreso podría ocupar el único
 * (tenantId, userId) con otra ficha. El staff que entra al dashboard (`next=/agenda`) no toca nada del portal.
 */
export function isPortalSignInNext(next: string): boolean {
  const path = typeof next === "string" && next.startsWith("/") ? next : "";
  if (path !== "/portal" && !path.startsWith("/portal/") && !path.startsWith("/portal?")) return false;
  return !(path === "/portal/vincular" || /^\/portal\/vincular(?:[/?#]|$)/.test(path));
}

/**
 * Vínculo al iniciar sesión (Google por `/auth/callback`, magic link por `/auth/confirm`). Solo actúa si el destino
 * es el portal:
 *   - `/portal/c/<slug>` → ese consultorio;
 *   - `/portal` (o cualquier otra ruta del portal) → cada consultorio con una ficha de ese email EXACTO;
 *   - `/portal/vincular…` → nada: vincula la página, con el token de la invitación (que apunta a UNA ficha).
 * Cualquier otro destino (staff que entra al dashboard) no vincula nada.
 * Las reglas (PD-15, AUDIT §5.8) las aplica `linkPortalPatientOnCallback` por consultorio. Nunca tira: un vínculo que
 * falla no puede dejar sin entrar.
 */
export async function linkPortalPatientsOnSignIn(user: LinkUser, next: string): Promise<PortalLinkOutcome[]> {
  if (!user.email || !user.emailVerified) return [];
  if (!isPortalSignInNext(next)) return [];
  const path = next;
  try {
    const m = PORTAL_TENANT_RE.exec(path);
    let slugs: string[];
    if (m) {
      slugs = [m[1]];
    } else {
      const rows = await prisma.patient.findMany({
        where: { email: emailEqualsFilter(user.email) },
        select: { email: true, tenant: { select: { slug: true } } },
      });
      slugs = Array.from(new Set(rows.filter((r) => sameEmail(r.email, user.email)).map((r) => r.tenant.slug)));
    }
    const out: PortalLinkOutcome[] = [];
    for (const slug of slugs) out.push(await linkPortalPatientOnCallback(user, slug));
    return out;
  } catch (err) {
    logger.warn("portal.link.failed", { error: err instanceof Error ? err.name : "unknown" });
    return [];
  }
}

// ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────
// PP · CLAIM-TRN: reclamo de la ficha creada online (C-PP3) y pedido de vínculo al consultorio (R1)
// ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────

/** C-PP3: el único texto de un reclamo rechazado. Nunca el motivo (no se le dice a nadie por qué no se vinculó). */
export const PORTAL_CLAIM_REFUSED_MESSAGE = "Pedile al consultorio que te invite.";
/** R1: lo que ve el paciente cuando el reclamo no vinculó pero quedó el pedido al consultorio. */
export function portalLinkRequestedMessage(clinicName: string): string {
  return `Le pedimos a ${clinicName} que te vincule.`;
}

/**
 * C-PP1 aplicado a la cuenta que quiere una ficha (reclamo, pedido de vínculo, turnero «Para mí»):
 *   - `unverified`: sin email o sin confirmar (una identidad sin verificar nunca se acerca a PHI);
 *   - `staff`: con Membership en CUALQUIER consultorio (AUDIT §5.22; el staff que también es paciente usa otro email,
 *     R8), también suspendida o sin aceptar;
 *   - `superadmin` / `disabled`: `UserProfile.isPlatformAdmin` / `disabledAt`;
 *   - `no_profile`: sin `UserProfile` (el pedido tiene FK a la cuenta; la ficha también).
 * Dos lecturas en paralelo (la de `portalAccountDenial` y el perfil); ninguna con el email.
 */
export type PortalAccountEligibility = "ok" | "unverified" | "staff" | "superadmin" | "disabled" | "no_profile";

export async function portalAccountEligibility(user: LinkUser): Promise<PortalAccountEligibility> {
  if (!user.email || !user.emailVerified) return "unverified";
  // H-ID-2: UNA regla para autorizar el portal, vincular por email y reclamar (`portalAccountDenial`, la de
  // `getPortalUser`). Acá se suma solo la existencia del `UserProfile` (el pedido y la ficha tienen FK a la cuenta).
  const [denied, profile] = await Promise.all([
    portalAccountDenial(user.id),
    prisma.userProfile.findUnique({ where: { id: user.id }, select: { id: true } }),
  ]);
  if (denied === "staff") return "staff";
  if (denied === "platform-admin") return "superadmin";
  if (denied === "disabled") return "disabled";
  if (!profile) return "no_profile";
  return "ok";
}

/** Prueba del reclamo: la cookie `ks_claim` (≤ 2 h, la deja el turnero o el canje de `/portal/reclamar`) o el token del mail. */
export type PortalClaimProofInput =
  | { kind: "cookie"; value: string | null | undefined }
  | { kind: "mail"; token: string | null | undefined };

type ClaimClinic = { tenantId: string; tenantSlug: string; tenantName: string };
/**
 * - `linked`: esta llamada vinculó la ficha (CAS count 1).
 * - `already`: la ficha ya era de esta cuenta (no se escribió nada).
 * - `requested`: no se pudo vincular y quedó (o ya estaba) el pedido PENDING al consultorio (R1). UI:
 *   `portalLinkRequestedMessage(tenantName)`.
 * - `refused`: nada que hacer (prueba inválida o vencida, cuenta no habilitada, turno que no es de esa ficha). UI:
 *   `PORTAL_CLAIM_REFUSED_MESSAGE`, sin motivo.
 */
export type PortalClaimResult =
  | ({ status: "linked" | "already"; patientId: string } & ClaimClinic)
  | ({ status: "requested" } & ClaimClinic)
  | { status: "refused" };

const REFUSED: PortalClaimResult = { status: "refused" };

function claimLog(event: "portal.claim.refused" | "portal.claim.linked" | "portal.claim.requested", data: Record<string, unknown>) {
  // C-PP6: ids y motivo; nunca el email, el valor de la cookie ni el token.
  try {
    logger[event === "portal.claim.refused" ? "warn" : "info"](event, data);
  } catch {
    // Loguear nunca rompe un ingreso.
  }
}

/**
 * C-PP3 (literal, con el default más estricto de la fila 53 / PP-W1-FIX M3). Vincula la ficha solo si se cumplen TODAS:
 *   1. la prueba es válida (firma, vencimiento; el token del mail además vence al llegar el turno);
 *   2. la cuenta está verificada y no es staff, superadmin ni deshabilitada (`portalAccountEligibility`);
 *   3. el turno de la prueba existe EN ESE consultorio (`where { id, tenantId }`: `bookingId` no tiene FK, B-6), es de
 *      esa ficha y su key empieza con `pub:` (lo sacó el turnero, no la agenda);
 *   4. la ficha tiene `selfCreatedAt`, `userId IS NULL` y no está archivada;
 *   5. la ficha TIENE email y es el de la cuenta (`sameEmail`). M3: con la cookie el mismo email es obligatorio (un
 *      dispositivo compartido no le regala la ficha a otra persona), y con `Patient.email` NULL nunca hay vínculo
 *      directo. El token del mail ya implica el email de la ficha (el mail fue a esa casilla), así que la regla queda
 *      igual para las dos pruebas: sin email igual, no hay vínculo directo;
 *   6. la ficha no tiene evoluciones, fichas compartidas ni plan (`patientHasClinicFootprintInTx`, bajo el
 *      `FOR UPDATE` de la ficha);
 *   7. CAS con `linkPatientCasInTx` (count 1), en la misma tx que 6.
 *
 * Si 1-3 fallan: `refused`, sin escribir nada (no hay de qué pedir vínculo, o la cuenta no puede pedirlo: M3, nunca un
 * pedido para staff, superadmin o sin verificar). Si 4-7 fallan: R1, un `PortalLinkRequest` PENDING (único parcial: un
 * reintento no crea otro ni vuelve a mandar la campana) y la campana al consultorio. Nunca se vincula sin la acción
 * del consultorio. Una ficha que matcheó por DNI no llega acá: el turnero no le deja prueba (ni cookie ni token).
 *
 * Nunca tira por la prueba ni por la cuenta; un error de la base sube (el caller del ingreso lo envuelve).
 * Lo llaman `consumePortalClaimOnSignIn` (`lib/portal-claim.ts`: Google, link mágico y OTP) con la cookie.
 */
export async function claimSelfCreatedPatientCas(
  user: LinkUser,
  proof: PortalClaimProofInput,
  opts: { now?: Date } = {},
): Promise<PortalClaimResult> {
  const now = opts.now ?? new Date();
  // 1. Prueba, sin base.
  const pre =
    proof.kind === "cookie"
      ? verifyPortalClaimCookie(proof.value, { now })
      : verifyPortalClaimMailToken(proof.token, { now });
  if (!pre.ok) {
    claimLog("portal.claim.refused", { proof: proof.kind, reason: `proof_${pre.reason}` });
    return REFUSED;
  }
  const { tenantId, patientId, bookingId } = pre.claims;

  // 2. Cuenta (M3: sin pedido para staff / superadmin / sin verificar / deshabilitada).
  const eligibility = await portalAccountEligibility(user);
  if (eligibility !== "ok") {
    claimLog("portal.claim.refused", { proof: proof.kind, tenantId, reason: `account_${eligibility}` });
    return REFUSED;
  }

  // 3. El turno de la prueba: de ESE consultorio (B-6), de esa ficha y del turnero.
  const booking = await prisma.booking.findFirst({
    where: { id: bookingId, tenantId },
    select: { patientId: true, idempotencyKey: true, scheduledFor: true },
  });
  if (!booking || booking.patientId !== patientId || !booking.idempotencyKey.startsWith("pub:")) {
    claimLog("portal.claim.refused", { proof: proof.kind, tenantId, bookingId, reason: "booking_mismatch" });
    return REFUSED;
  }
  if (proof.kind === "mail") {
    // «≤ scheduledFor» con el horario ACTUAL (si se reprogramó a antes, el `exp` firmado quedó más lejos).
    const again = verifyPortalClaimMailToken(proof.token, { now, bookingScheduledFor: booking.scheduledFor });
    if (!again.ok) {
      claimLog("portal.claim.refused", { proof: proof.kind, tenantId, bookingId, reason: `proof_${again.reason}` });
      return REFUSED;
    }
  }

  const patient = await prisma.patient.findFirst({
    where: { id: patientId, tenantId },
    select: {
      userId: true,
      selfCreatedAt: true,
      archivedAt: true,
      email: true,
      tenant: { select: { slug: true, name: true } },
    },
  });
  if (!patient) {
    claimLog("portal.claim.refused", { proof: proof.kind, tenantId, bookingId, reason: "no_patient" });
    return REFUSED;
  }
  const clinic: ClaimClinic = { tenantId, tenantSlug: patient.tenant.slug, tenantName: patient.tenant.name };
  if (patient.userId === user.id) return { status: "already", patientId, ...clinic };

  // 4-7. Vínculo directo, todo re-chequeado dentro de la tx bajo el lock de la ficha.
  let blocked = "precheck";
  if (directClaimShape(patient, user)) {
    try {
      const r = await prisma.$transaction(async (tx) => {
        // FOR UPDATE: un alta de evolución/documento/plan sobre la ficha (FOR KEY SHARE por su FK) espera a este
        // reclamo, y otro reclamo o la vinculación del staff también. No mueve `Patient.updatedAt`.
        const locked = await tx.$queryRaw<
          Array<{ userId: string | null; selfCreatedAt: Date | null; archivedAt: Date | null; email: string | null }>
        >`SELECT "userId", "selfCreatedAt", "archivedAt", "email" FROM "Patient"
          WHERE "id" = ${patientId} AND "tenantId" = ${tenantId} FOR UPDATE`;
        const row = locked[0];
        if (!row) return "gone" as const;
        if (row.userId === user.id) return "already" as const;
        if (!directClaimShape(row, user)) return "changed" as const;
        if (await patientHasClinicFootprintInTx(tx, tenantId, patientId)) return "footprint" as const;
        // La cuenta ya tiene OTRA ficha viva en este consultorio: el CAS daría P2002 y abortaría la tx. Lo decide el
        // consultorio (pedido). Las archivadas las libera el CAS.
        const other = await tx.patient.findFirst({
          where: { tenantId, userId: user.id, archivedAt: null, NOT: { id: patientId } },
          select: { id: true },
        });
        if (other) return "has_other" as const;
        return linkPatientCasInTx(tx, { userId: user.id, tenantId, patientId });
      });
      if (r === "linked" || r === "already") {
        if (r === "linked") claimLog("portal.claim.linked", { proof: proof.kind, tenantId, bookingId });
        return { status: r, patientId, ...clinic };
      }
      blocked = r;
    } catch (err) {
      // P2002 de una carrera (la cuenta tomó otra ficha en el medio): no se vinculó; va al pedido.
      if (!(err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002")) throw err;
      blocked = "conflict";
    }
  } else {
    blocked = directBlockReason(patient, user);
  }

  // Fixer de PP-W2 (default del orquestador, hallazgo 117): con la prueba por COOKIE y una ficha que tiene OTRO email,
  // no hay pedido. La cookie prueba «este navegador sacó el turno», no quién es: en un dispositivo compartido otra
  // persona entraba con SU cuenta y el pedido le llegaba al consultorio como si fuera el paciente. Con la ficha SIN
  // email no hay otra forma de reclamarla: ahí sí va el pedido (el staff ve `emailMatches: false` y tiene que
  // confirmar). Con el MISMO email (bloqueada por historia, otra ficha, archivada…) la cuenta es dueña de esa casilla:
  // el pedido sigue. El token del mail no entra acá: el mail fue a la casilla de la ficha.
  if (proof.kind === "cookie" && patient.email && !sameEmail(patient.email, user.email)) {
    claimLog("portal.claim.refused", { proof: proof.kind, tenantId, bookingId, reason: `cookie_patient_has_email_${blocked}` });
    return REFUSED;
  }

  // R1: no vinculó → pedido al consultorio.
  const req = await requestPortalLinkInternal({ tenantId, patientId, userId: user.id, bookingId });
  claimLog("portal.claim.requested", { proof: proof.kind, tenantId, bookingId, reason: blocked, request: req });
  return { status: "requested", ...clinic };
}

type ClaimShape = { userId: string | null; selfCreatedAt: Date | null; archivedAt: Date | null; email: string | null };

/** 4 y 5 de C-PP3 (sin la base). */
function directClaimShape(p: ClaimShape, user: LinkUser): boolean {
  return (
    p.selfCreatedAt !== null &&
    p.userId === null &&
    p.archivedAt === null &&
    !!p.email &&
    !!user.email &&
    sameEmail(p.email, user.email)
  );
}

/** Solo para el log (C-PP6: el motivo nunca va al usuario). */
function directBlockReason(p: ClaimShape, user: LinkUser): string {
  if (p.selfCreatedAt === null) return "not_self_created";
  if (p.userId !== null) return "linked_elsewhere";
  if (p.archivedAt !== null) return "archived";
  if (!p.email) return "patient_without_email";
  if (!user.email || !sameEmail(p.email, user.email)) return "email_mismatch";
  return "unknown";
}

/**
 * R1: el pedido de vínculo de una cuenta a una ficha, con la campana al consultorio. Uno solo PENDING por (consultorio,
 * ficha, cuenta) (`PortalLinkRequest_pending_key`, parcial): el segundo intento captura el P2002 y no vuelve a avisar.
 * Sin elegibilidad acá: los callers ya la miraron (`claimSelfCreatedPatientCas`, `requestPortalLinkForAccount`).
 * `bookingId` es un rastro (sin FK); quien lo lea usa `where { id, tenantId }` (B-6).
 */
async function requestPortalLinkInternal(o: {
  tenantId: string;
  patientId: string;
  userId: string;
  bookingId: string | null;
}): Promise<"created" | "exists"> {
  try {
    await prisma.portalLinkRequest.create({
      data: { tenantId: o.tenantId, patientId: o.patientId, userId: o.userId, bookingId: o.bookingId },
      select: { id: true },
    });
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") return "exists";
    throw err;
  }
  const p = await prisma.patient.findFirst({
    where: { id: o.patientId, tenantId: o.tenantId },
    select: { firstName: true, lastName: true, assignedPractitionerId: true },
  });
  const name = (p ? shortNameFromParts(p.firstName, p.lastName) : "") || "un paciente";
  // Fixer de PP-W2 (M2): la campana es NEUTRA. Quien pide es una CUENTA del portal, no necesariamente el paciente (un
  // dispositivo compartido, un DNI ajeno en «Para mí», hallazgos 98 y 101): «<Nombre> pidió entrar al portal» le hacía
  // creer al staff que lo pedía el paciente y tocaba «Vincular» sin mirar. Nombre corto (como la Sala y los avisos), sin
  // el email ni el turno; el perfil muestra el email de la cuenta y si coincide con el de la ficha (`emailMatches`), y
  // «Vincular» con emails distintos pide confirmación. `notifyTenantOwners` nunca tira.
  await notifyTenantOwners({
    tenantId: o.tenantId,
    kind: "SYSTEM",
    title: `Una cuenta del portal pidió acceso a la ficha de ${name}`,
    body: "Antes de vincularla, revisá en el perfil que el email de la cuenta sea del paciente.",
    link: `/pacientes/${o.patientId}`,
    alsoPractitionerId: p?.assignedPractitionerId ?? undefined,
    alsoAgendaOperators: true,
  });
  return "created";
}

/**
 * R1 sin prueba de reclamo: el turnero con sesión («Para mí») cuyo DNI matcheó una ficha que no es de la cuenta
 * (C-PP3: «si matchea por DNI, solo PD-15»; nunca se vincula acá). Deja el pedido para que lo decida el consultorio.
 * `null` = la cuenta no puede pedir (M3: staff, superadmin, sin verificar, deshabilitada) o la ficha ya es suya.
 */
export async function requestPortalLinkForAccount(
  user: LinkUser,
  o: { tenantId: string; patientId: string; bookingId: string | null },
): Promise<"created" | "exists" | null> {
  if ((await portalAccountEligibility(user)) !== "ok") return null;
  const p = await prisma.patient.findFirst({ where: { id: o.patientId, tenantId: o.tenantId }, select: { userId: true } });
  if (!p || p.userId === user.id) return null;
  return requestPortalLinkInternal({ ...o, userId: user.id });
}
