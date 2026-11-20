import {
  PrismaClient,
  type Role,
  type RoomKind,
  type SaasPlan,
  type TenantPlan,
  type TenantStatus,
  type TenantVertical,
} from "@prisma/client";
import { LEGACY_PLAN_OF, SAAS_PLAN_OF_LEGACY } from "@/lib/saas-plans-logic";
import { LEGAL_VERSION } from "@/lib/legal";

/**
 * Ephemeral-tenant factory for integration tests (.docs/TESTING.md capa 3).
 *
 * Each suite creates its own isolated tenant with real rows against the local
 * Docker Postgres and removes it afterwards. All fixture writes go through the
 * OWNER client (`DIRECT_URL`, bypasses RLS) — the app role could never create
 * cross-tenant fixtures, and the code under test must not be the one seeding.
 *
 * A1.1 (2026-09-29) rewrote the cleanup: `Service`, `Patient`, `Booking`,
 * `TreatmentProgram`, `ClinicalCase` and `AuditEvent` do NOT cascade from
 * `Tenant`, so the old `tenant.delete().catch(() => {})` failed EVERY time a
 * service existed and silently leaked every ephemeral tenant. Deletion is now
 * explicit and ordered by FK dependencies, and a failure throws.
 *
 * NOT a `.test.ts`: the unit run never imports it.
 */

let seq = 0;
/** Monotonic, collision-resistant suffix for unique slugs/ids within a run. */
export function uniqueSuffix(): string {
  seq += 1;
  return `${Date.now().toString(36)}-${seq}`;
}

/** Owner connection (BYPASSRLS) for fixtures and teardown. */
export function ownerClient(): PrismaClient {
  return new PrismaClient({
    datasources: { db: { url: process.env.DIRECT_URL ?? process.env.DATABASE_URL } },
  });
}

export type TenantRole = Role;

/**
 * LG-G (§27, decisión de Martin del 27-oct): el layout de `(app)` manda a `/aceptar-terminos` a todo usuario sin la
 * versión vigente de los Términos aceptada. Los usuarios de staff de la factory nacen CON la aceptación (como quien se
 * dio de alta por la UI, que la pide en cada puerta): si no, todos los E2E del workspace y cualquier test que corra el
 * layout real terminarían en esa pantalla. `acceptLegal: false` = el usuario sin aceptar (los tests de LG-S/LG-G que
 * prueban que se pide la casilla).
 *
 * Inserción directa con el cliente owner y no `recordLegalAcceptanceInTx`: ese módulo es `server-only` (no se importa
 * fuera de Next, y la factory la usa también el global-setup de Playwright). La fila es la misma que escribe la app
 * (`kind` `legal.accepted`, payload `{version, via}`, `tenantId` null como la del alta por email); sin ip ni user-agent.
 * `deleteTenantDeep` ya la borra (modo réplica, por `userId`).
 */
export type LegalFixtureOpts = { acceptLegal?: boolean };

/**
 * CF (M20): sin valor → default de la base (`false` = el profesional NO atiende dos servicios distintos a la vez).
 * A propósito la factory NO lo relaja (anti-false-green: los tests nuevos de la regla de servicio corren contra lo
 * que nace en prod). Solo lo prenden los fixtures que pisan servicios distintos del mismo profesional para probar
 * OTRA cosa (tope por intervalo de M12, salas…), con el comentario `// CF:` al lado.
 */
export type PractitionerFixtureOpts = { allowParallelServices?: boolean };

export async function acceptLegalFor(prisma: PrismaClient, userId: string): Promise<void> {
  await prisma.userSecurityEvent.create({
    data: { userId, kind: "legal.accepted", payload: { version: LEGAL_VERSION, via: "signup" } },
  });
}

export interface EphemeralTenant {
  tenantId: string;
  slug: string;
  /** OWNER user (UserProfile id = the Supabase user id the actor mock returns). */
  userId: string;
  practitionerId: string;
  /** Default service: 45 min, $50, maxConcurrent null (ilimitado, kinesio). */
  serviceId: string;
  particularInsurerId: string;
  /** Removes the tenant and every row hanging from it; throws on failure. */
  cleanup: () => Promise<void>;
}

/** Ordered teardown of everything that references the tenant (see header). */
export async function deleteTenantDeep(db: PrismaClient, tenantId: string): Promise<void> {
  const users = await db.membership.findMany({ where: { tenantId }, select: { userId: true } });
  // Planes M1: las FKs simples TreatmentProgram → Location/Service/Practitioner
  // dejan que un test arme A PROPÓSITO un plan de OTRO tenant que apunta a algo
  // de este (para probar que el motor lo rechaza). Ese plan ajeno es RESTRICT y
  // bloquea el cascade de este tenant: el sweep de huérfanos fallaba para todos
  // los archivos que lo usan. Se borran primero (con sus turnos y autorizaciones).
  const foreignPrograms = await db.treatmentProgram.findMany({
    where: {
      tenantId: { not: tenantId },
      OR: [{ location: { tenantId } }, { service: { tenantId } }, { practitioner: { tenantId } }],
    },
    select: { id: true },
  });
  if (foreignPrograms.length) {
    const programIds = foreignPrograms.map((p) => p.id);
    // CF4 (C.d, [CF4-MPW9]): un turno de ese plan ajeno puede tener un cobro online (OnlineCharge es RESTRICT hacia
    // Booking y su trigger `online_charge_guard` rechaza DELETE): sin esto, el `booking.deleteMany` de abajo tiraba
    // 23503. Misma salida que la rama propia de abajo: modo réplica LOCAL a la tx (solo Docker local / tests).
    // CF5 (M26): un cobro IMPUTADO a uno de esos turnos también es RESTRICT hacia Booking (OnlineCharge_imputed*_fkey)
    // aunque su "bookingId" sea otro turno o NULL: se va en el mismo DELETE.
    await db.$transaction([
      db.$executeRawUnsafe(`SET LOCAL session_replication_role = replica`),
      // PP M28 (H-MIG2-1): la asignación de un pago del plan es RESTRICT hacia el cobro, el turno y el plan, y su guard
      // rechaza DELETE: va primero, en la misma tx de réplica (el guard no dispara en réplica).
      db.$executeRaw`DELETE FROM "OnlineChargeAllocation" WHERE "programId" = ANY(${programIds}::text[])
        OR "bookingId" IN (SELECT "id" FROM "Booking" WHERE "programId" = ANY(${programIds}::text[]))`,
      db.$executeRaw`DELETE FROM "OnlineCharge" WHERE "bookingId" IN (SELECT "id" FROM "Booking" WHERE "programId" = ANY(${programIds}::text[]))
        OR "imputedBookingId" IN (SELECT "id" FROM "Booking" WHERE "programId" = ANY(${programIds}::text[]))`,
      // CF6 M38 (PSM-MIG): la seña del plan (PlanDeposit, RESTRICT hacia el plan; plan_deposit_guard rechaza DELETE) y el
      // cargo de un turno de ese plan (BookingFee, RESTRICT hacia el turno) van en la misma réplica, antes que turnos y plan.
      // La regla del plan ajeno es de su consultorio: se va con la limpieza de ese tenant.
      db.$executeRaw`DELETE FROM "PlanDeposit" WHERE "programId" = ANY(${programIds}::text[])`,
      db.$executeRaw`DELETE FROM "BookingFee" WHERE "bookingId" IN (SELECT "id" FROM "Booking" WHERE "programId" = ANY(${programIds}::text[]))`,
    ]);
    await db.payment.deleteMany({ where: { booking: { programId: { in: programIds } } } });
    await db.booking.deleteMany({ where: { programId: { in: programIds } } });
    await db.programAuthorization.deleteMany({ where: { programId: { in: programIds } } });
    await db.treatmentProgram.deleteMany({ where: { id: { in: programIds } } });
  }
  // EV2-0 (M9 clinical_notes): la HC no se borra nunca — el trigger ClinicalNote_guard rechaza DELETE y TRUNCATE
  // incluso al owner, y ClinicalNoteRevision es solo inserción. ClinicalNote es RESTRICT hacia Booking, Patient,
  // Practitioner y Tenant, así que va ANTES de los turnos (y la revisión antes que su nota). Misma salida que
  // PlatformAuditEvent: modo réplica LOCAL a esta tx (los triggers comunes no disparan; requiere superusuario, el
  // owner del Docker local lo es; en prod no, y esto nunca corre ahí). Las FKs compuestas tampoco garantizan nada
  // en réplica, por eso el orden hijo → padre es explícito.
  // FC-0 (M14 fichas_clinicas): PatientDocument tampoco se borra nunca (trigger patient_document_guard) y es RESTRICT
  // hacia ClinicalNote, Patient, Practitioner y Tenant: va PRIMERO, en la misma tx de réplica. TenantDiagnosis y
  // DiagnosisFavorite cascadean de Tenant (no son HC).
  // TP-M (M18 turnero_cobros_mp): OnlineCharge tampoco se borra nunca (trigger online_charge_guard: la plata se anula
  // o vence) y es RESTRICT hacia Booking, Patient, Practitioner, MpAccount y Tenant: va PRIMERO de todo, en la misma
  // tx de réplica (en réplica tampoco dispara online_charge_sync_booking, que igual no aplica a un DELETE).
  // CF5 (M26): la FK compuesta de la imputación (imputedBookingId, tenantId, patientId) obliga a que un cobro imputado
  // sea del MISMO consultorio que su turno destino, así que el DELETE por tenantId ya se lleva también los imputados
  // antes de `booking.deleteMany` (y en réplica las FKs no se chequean: el orden hijo → padre es el que cuenta).
  // BC2 M32 (bc_hc_por_registro): ClinicalAccessGrant tampoco se borra nunca (trigger clinical_access_grant_guard rechaza
  // DELETE y TRUNCATE, también al owner: se revoca) y es RESTRICT hacia Tenant, Patient, Practitioner, ClinicalNote,
  // PatientFile y TreatmentProgram: va en la misma tx de réplica, antes que las notas.
  // BC3 M33 (bc_cargos_ausencia): BookingFee y AbsenceFeeRule tampoco se borran nunca (booking_fee_guard /
  // absence_fee_rule_guard rechazan DELETE y TRUNCATE, también al owner: se perdona / se cierra). El cargo es RESTRICT hacia
  // Booking (simple y compuesta), Practitioner, AbsenceFeeRule y Tenant, y el link de pago de un cargo (OnlineCharge."feeId")
  // es RESTRICT hacia el cargo: van en la misma tx de réplica, hijo → padre (cobro → cargo → regla), antes que los turnos.
  // CF6 M38 (cf6_plan_sena_multa): PlanDeposit tampoco se borra nunca (plan_deposit_guard) y la asignación de la seña a mano
  // es RESTRICT hacia ella: va después de la asignación y antes que el plan. La regla del plan (PlanPolicyRule, solo se
  // cierra) es RESTRICT desde el plan, el cargo y la seña: va en su propia réplica DESPUÉS de los planes (abajo).
  await db.$transaction([
    db.$executeRawUnsafe(`SET LOCAL session_replication_role = replica`),
    db.$executeRaw`DELETE FROM "ClinicalAccessGrant" WHERE "tenantId" = ${tenantId}`,
    // PP M28 (H-MIG2-1): OnlineChargeAllocation es RESTRICT hacia OnlineCharge, Booking, TreatmentProgram y Tenant, y su
    // guard rechaza DELETE (también al owner): primera línea de la réplica, antes que el cobro.
    db.$executeRaw`DELETE FROM "OnlineChargeAllocation" WHERE "tenantId" = ${tenantId}`,
    db.$executeRaw`DELETE FROM "PlanDeposit" WHERE "tenantId" = ${tenantId}`,
    db.$executeRaw`DELETE FROM "OnlineCharge" WHERE "tenantId" = ${tenantId}`,
    db.$executeRaw`DELETE FROM "BookingFee" WHERE "tenantId" = ${tenantId}`,
    db.$executeRaw`DELETE FROM "AbsenceFeeRule" WHERE "tenantId" = ${tenantId}`,
    db.$executeRaw`DELETE FROM "PatientDocument" WHERE "tenantId" = ${tenantId}`,
    db.$executeRaw`DELETE FROM "ClinicalNoteRevision" WHERE "tenantId" = ${tenantId}`,
    db.$executeRaw`DELETE FROM "ClinicalNote" WHERE "tenantId" = ${tenantId}`,
  ]);
  await db.payment.deleteMany({ where: { booking: { tenantId } } });
  // Planes M1: Booking → TreatmentProgram/Session es RESTRICT; los turnos se
  // borran antes que los planes (ya era así).
  await db.booking.deleteMany({ where: { tenantId } });
  // TP-M (M18): MpAccount es RESTRICT hacia Tenant y Practitioner (que cascadea de Tenant) y MpCredential es RESTRICT
  // hacia Tenant: se borran a mano, credenciales antes que cuentas (CASCADE igual, explícito para que un fallo tire).
  // Los cobros que las referencian ya se fueron arriba. BookingPaymentPolicy cascadea de Tenant.
  await db.mpCredential.deleteMany({ where: { tenantId } });
  await db.mpAccount.deleteMany({ where: { tenantId } });
  // WA M15 (whatsapp_messaging): las 5 tablas son RESTRICT hacia Tenant (el historial no se borra en cascada), el
  // mensaje es RESTRICT hacia el paciente (FK compuesta) y el entrante y el mensaje hacia la cuenta: van antes que
  // los pacientes, hijo → padre (entrante → mensaje → plantilla → credencial → cuenta). Sin modo réplica a propósito:
  // no hay triggers que lo pidan, y con las FKs vivas un orden mal hecho tira en vez de dejar huérfanos.
  await db.whatsAppInbound.deleteMany({ where: { tenantId } });
  await db.whatsAppMessage.deleteMany({ where: { tenantId } });
  await db.whatsAppTemplate.deleteMany({ where: { tenantId } });
  await db.whatsAppCredential.deleteMany({ where: { tenantId } });
  await db.whatsAppAccount.deleteMany({ where: { tenantId } });
  // Planes M1: ProgramAuthorization → TreatmentProgram es RESTRICT (FK
  // compuesta): va antes que los planes o el deleteMany de abajo falla con 23503.
  await db.programAuthorization.deleteMany({ where: { tenantId } });
  // Planes M1: PatientChangeRequest cascadea de Patient y de Tenant, pero se
  // borra explícito para no depender del orden de cascadas (y que un fallo tire).
  await db.patientChangeRequest.deleteMany({ where: { tenantId } });
  // Session → TreatmentProgram cascades; SessionExercise → Session cascades.
  // TreatmentProgram → Practitioner/Service/Location es RESTRICT (M1): por eso
  // los planes van antes que Service y que el cascade de Tenant.
  await db.treatmentProgram.deleteMany({ where: { tenantId } });
  // CF6 M38: la regla del plan (plan_policy_rule_guard rechaza DELETE y TRUNCATE) es RESTRICT hacia Tenant y Practitioner;
  // con los planes, cargos y señas ya borrados no la referencia nadie (hijo → padre explícito, como arriba).
  await db.$transaction([
    db.$executeRawUnsafe(`SET LOCAL session_replication_role = replica`),
    db.$executeRaw`DELETE FROM "PlanPolicyRule" WHERE "tenantId" = ${tenantId}`,
  ]);
  // Diagnosis → ClinicalCase cascades.
  await db.clinicalCase.deleteMany({ where: { tenantId } });
  // BC2 M32: el resumen clínico por autor es RESTRICT hacia Patient, Practitioner y Tenant (sin trigger: DELETE común).
  // Los archivos con autor (FK compuesta RESTRICT al profesional) se van con el cascade de Patient, antes que el de Tenant
  // → Practitioner; las sesiones con autor, con el de TreatmentProgram (arriba).
  await db.patientClinicalSummary.deleteMany({ where: { tenantId } });
  // Coverage, EmergencyContact, EvaScore, PatientFile/Share/TenantLink cascade.
  await db.patient.deleteMany({ where: { tenantId } });
  // BC1 M30: el lote es RESTRICT hacia Practitioner (FK compuesta); las filas cascadean. Explícito para que un fallo tire.
  await db.patientImportBatch.deleteMany({ where: { tenantId } });
  await db.service.deleteMany({ where: { tenantId } });
  await db.auditEvent.deleteMany({ where: { tenantId } });
  await db.notification.deleteMany({ where: { tenantId } });
  await db.dismissedReminder.deleteMany({ where: { tenantId } });
  await db.userPreferences.deleteMany({ where: { tenantId } });
  // IAM-1 (M6): EmailLog cascadea de Tenant; explícito para que un fallo tire.
  await db.emailLog.deleteMany({ where: { tenantId } });
  // BO0 (M7): las tres tablas nuevas son RESTRICT hacia Tenant (la baja de un
  // consultorio real es lógica, status CLOSED). PlatformAuditEvent además es solo
  // inserción: un trigger rechaza el DELETE incluso al owner, así que la limpieza de
  // TEST lo saltea con `session_replication_role = replica` LOCAL a esta tx (los
  // triggers comunes no disparan en modo réplica). Requiere superusuario: el owner
  // del Docker local lo es; en prod no, y esto nunca corre ahí.
  await db.$transaction([
    db.$executeRawUnsafe(`SET LOCAL session_replication_role = replica`),
    db.$executeRaw`DELETE FROM "PlatformAuditEvent" WHERE "tenantId" = ${tenantId}`,
  ]);
  await db.supportSession.deleteMany({ where: { tenantId } });
  await db.tenantSlugAlias.deleteMany({ where: { tenantId } });
  // PL-0 (M8 pl_accounts_billing): cobros y mensajes son RESTRICT hacia Tenant (la
  // plata y los hilos no se borran en cascada). Orden por FK: pagos → cargos
  // (FK compuesta RESTRICT) → suscripción; mensajes (RESTRICT al hilo) → marcas de
  // leído (cascadean igual; explícito para que un fallo tire) → hilos.
  // UserSecurityEvent no tiene FK pero es solo inserción (trigger): se limpia en
  // modo réplica como PlatformAuditEvent.
  // MPS M16 (saas_mp_subscriptions): SaasAdjustment es solo inserción (trigger saas_adjustment_guard rechaza
  // DELETE y TRUNCATE incluso al owner) y RESTRICT hacia el cargo al que se imputó (FK compuesta) y hacia Tenant:
  // va antes que los cargos, en modo réplica como PlatformAuditEvent. La auto-referencia splitFromId (ajuste y pago
  // partidos) es NO ACTION: se chequea al fin de la sentencia, y un solo DELETE por tenant se lleva todo el árbol.
  await db.$transaction([
    db.$executeRawUnsafe(`SET LOCAL session_replication_role = replica`),
    db.$executeRaw`DELETE FROM "SaasAdjustment" WHERE "tenantId" = ${tenantId}`,
  ]);
  await db.saasPayment.deleteMany({ where: { tenantId } });
  await db.saasCharge.deleteMany({ where: { tenantId } });
  await db.saasSubscription.deleteMany({ where: { tenantId } });
  await db.supportMessage.deleteMany({ where: { OR: [{ tenantId }, { thread: { tenantId } }] } });
  await db.supportThreadRead.deleteMany({ where: { tenantId } });
  // TK-M (M19): las notas internas de Plataforma son RESTRICT hacia el hilo y no tienen tenantId (se filtran por
  // el hilo): van antes que los hilos.
  await db.supportTicketNote.deleteMany({ where: { thread: { tenantId } } });
  await db.supportThread.deleteMany({ where: { tenantId } });
  await db.$transaction([
    db.$executeRawUnsafe(`SET LOCAL session_replication_role = replica`),
    db.$executeRaw`DELETE FROM "UserSecurityEvent" WHERE "tenantId" = ${tenantId}`,
  ]);
  // Membership, Practitioner, Insurer, Invitation, custom Condition/Exercise,
  // Favorite and PlanTemplate cascade from Tenant.
  // SR M4: Location → Room → TimeBlock cascadean; PractitionerSchedule → Room es
  // NO ACTION pero la franja cascadea DIRECTO desde Tenant y desde Location, y esas
  // cascadas quedan encoladas antes que el chequeo de la sala borrada: no hace
  // falta borrar nada a mano (lo prueba rooms-m4.test.ts por la cascada real).
  // Booking → Room es RESTRICT y los turnos ya se borraron arriba.
  // TV M17 (reception_displays): las pantallas cascadean de Tenant y de Location; explícito para que un fallo tire.
  await db.receptionDisplay.deleteMany({ where: { tenantId } });
  // CF2 M21 (cf2_profesional_caja): PractitionerRevenueShare es RESTRICT hacia Tenant y hacia Practitioner (FKs
  // compuestas; la historia del reparto explica la caja cobrada): sin esto, el cascade Tenant → Practitioner tira 23503.
  // El trigger de solo cierre es BEFORE UPDATE: el DELETE pasa sin modo réplica. PushSubscription no tiene tenantId y
  // cascadea del UserProfile (abajo).
  await db.practitionerRevenueShare.deleteMany({ where: { tenantId } });
  // BC3 M33: los plazos y la seña por profesional son RESTRICT hacia Tenant y Practitioner (FK compuesta); sin trigger.
  await db.practitionerBookingPolicy.deleteMany({ where: { tenantId } });
  // GA M42 (ga_sitio_niveles): los otorgamientos del Sitio explican plata y son RESTRICT hacia Tenant (molde
  // SaasAdjustment); sin trigger: DELETE común. TenantSite y TenantSiteImage cascadean de Tenant (configuración). Las
  // fotos en Storage del sitio no las sube ningún test de integración contra el bucket real.
  await db.tenantSiteGrant.deleteMany({ where: { tenantId } });
  await db.tenant.delete({ where: { id: tenantId } });
  // IAM-1 (M6): un usuario puede ser profesional en VARIOS consultorios.
  // Practitioner → UserProfile es RESTRICT, así que el perfil de quien sigue
  // siendo profesional de otro tenant de test se deja: lo borra la limpieza de
  // ese tenant (o el sweep de huérfanos).
  const ids = users.map((u) => u.userId).filter((id) => id.startsWith("test-user-"));
  if (ids.length) {
    const removable = (
      await db.userProfile.findMany({
        where: { id: { in: ids }, practitioners: { none: {} } },
        select: { id: true },
      })
    ).map((u) => u.id);
    if (removable.length) {
      // BO0 (M7): SupportSession → UserProfile es RESTRICT; un usuario de test que
      // además fue superadmin de soporte en OTRO tenant de test se lleva sus sesiones.
      await db.supportSession.deleteMany({ where: { superadminId: { in: removable } } });
      await db.userPreferences.deleteMany({ where: { userId: { in: removable } } });
      // PL-0 (M8): TwoFactorChallenge/RecoveryCode y SupportThreadRead cascadean del
      // perfil; UserSecurityEvent no tiene FK y es solo inserción (modo réplica).
      await db.$transaction([
        db.$executeRawUnsafe(`SET LOCAL session_replication_role = replica`),
        db.$executeRaw`DELETE FROM "UserSecurityEvent" WHERE "userId" = ANY(${removable})`,
      ]);
      await db.userProfile.deleteMany({ where: { id: { in: removable } } });
    }
  }
}

export async function createEphemeralTenant(
  prisma: PrismaClient,
  opts: {
    role?: TenantRole;
    sharedPatientView?: boolean;
    /** EV0 (M2): sin valor → default de la base (KINESIOLOGY). */
    vertical?: TenantVertical;
    /** Legado. Sin valor (y sin `saasPlan`) → default de la base (FREE). */
    plan?: TenantPlan;
    /**
     * PL-0 (M8): plan nuevo. Sin valor → default de la base (INDIVIDUAL). PL-1 (integrador): la factory
     * ESPEJA `plan`↔`saasPlan` como el escritor único (`LEGACY_PLAN_OF` / `SAAS_PLAN_OF_LEGACY`): desde PL-1
     * la app lee `saasPlan` (`TenantEntitlements.plan`), y ~45 tests todavía pasan el plan legado
     * (`plan: "PRO"` esperando salas): sin el espejo esos tenants nacían INDIVIDUAL.
     */
    saasPlan?: SaasPlan;
    /**
     * PL-0 (M8, decisión 20): en la base el profesional nace FUERA del turnero (opt-in),
     * pero los tests previos asumen que aparece (M8 backfilleó true a los existentes):
     * la factory lo prende salvo que se pida `false`, como `publicBookingEnabled`.
     */
    practitionerPublicBooking?: boolean;
    /**
     * EV0 (M2): en la base el turnero nace APAGADO (opt-in, EV-D2), pero los
     * tests de antes de EV0 (turnero, webhook MP) asumen que la reserva pública
     * está abierta: por eso la factory lo prende salvo que se pida `false`.
     */
    publicBookingEnabled?: boolean;
    /** BO0 (M7): sin valor → default de la base (ACTIVE). Distinto de ACTIVE estampa `statusChangedAt`. */
    status?: TenantStatus;
    /** BO0 (M7): cupo a medida (NULL = el del plan). La base exige ≥ 1. */
    seatLimitOverride?: number | null;
    /** BO0 (M7): el UserProfile del OWNER nace deshabilitado a nivel plataforma. */
    disabled?: boolean;
  } & LegalFixtureOpts &
    PractitionerFixtureOpts = {}
): Promise<EphemeralTenant> {
  const s = uniqueSuffix();
  const slug = `test-${s}`;
  const userId = `test-user-${s}`;

  const tenant = await prisma.tenant.create({
    data: {
      slug,
      name: `Test ${s}`,
      sharedPatientView: opts.sharedPatientView ?? false,
      vertical: opts.vertical,
      plan: opts.plan ?? (opts.saasPlan ? LEGACY_PLAN_OF[opts.saasPlan] : undefined),
      saasPlan: opts.saasPlan ?? (opts.plan ? SAAS_PLAN_OF_LEGACY[opts.plan] : undefined),
      publicBookingEnabled: opts.publicBookingEnabled ?? true,
      // Como el backfill de tenant_onboarding: los tenants de test ya "terminaron" el alta.
      onboardingCompletedAt: new Date(),
      status: opts.status,
      statusChangedAt: opts.status && opts.status !== "ACTIVE" ? new Date() : undefined,
      seatLimitOverride: opts.seatLimitOverride,
    },
  });
  await prisma.userProfile.create({
    data: {
      id: userId,
      email: `${userId}@test.local`,
      fullName: `Test ${s}`,
      ...(opts.disabled ? { disabledAt: new Date(), disabledReason: "Deshabilitado por el test" } : {}),
    },
  });
  if (opts.acceptLegal !== false) await acceptLegalFor(prisma, userId);
  const practitioner = await prisma.practitioner.create({
    data: {
      tenantId: tenant.id,
      userId,
      specialty: "Test",
      publicBookingEnabled: opts.practitionerPublicBooking ?? true,
      allowParallelServices: opts.allowParallelServices,
    },
  });
  // PL-1 (integrador): un ADMIN nace con «Configuración» delegada, como el backfill de M8 y la invitación de ADMIN
  // (PL-D5); sin esto `capabilitiesForMember` le saca `tenant.admin` y los tests de antes de PL dejan de representar
  // a un ADMIN real.
  await prisma.membership.create({
    data: { userId, tenantId: tenant.id, role: opts.role ?? "OWNER", grantSettings: opts.role === "ADMIN", acceptedAt: new Date() },
  });
  const service = await prisma.service.create({
    data: {
      tenantId: tenant.id,
      practitionerId: practitioner.id,
      name: "Consulta",
      durationMin: 45,
      priceCents: 5000,
    },
  });
  // Same shape the signup creates: one Particular insurer per tenant.
  const particular = await prisma.insurer.create({
    data: { tenantId: tenant.id, name: "Particular", isParticular: true },
  });

  return {
    tenantId: tenant.id,
    slug,
    userId,
    practitionerId: practitioner.id,
    serviceId: service.id,
    particularInsurerId: particular.id,
    cleanup: () => deleteTenantDeep(prisma, tenant.id),
  };
}

/** Second professional in the same tenant (for basic/full access cases). */
export async function addPractitioner(
  prisma: PrismaClient,
  t: EphemeralTenant,
  role: TenantRole = "PRACTITIONER",
  opts: LegalFixtureOpts & PractitionerFixtureOpts = {}
): Promise<{ userId: string; practitionerId: string }> {
  const s = uniqueSuffix();
  const userId = `test-user-${s}`;
  await prisma.userProfile.create({ data: { id: userId, email: `${userId}@test.local`, fullName: `Kine ${s}` } });
  if (opts.acceptLegal !== false) await acceptLegalFor(prisma, userId);
  // PL-0 (M8): prendido en el turnero como el titular de la factory (ver createEphemeralTenant).
  const p = await prisma.practitioner.create({
    data: {
      tenantId: t.tenantId,
      userId,
      specialty: "Test",
      publicBookingEnabled: true,
      allowParallelServices: opts.allowParallelServices,
    },
  });
  // PL-1: ADMIN con «Configuración» (como el backfill de M8). Sigue con `Practitioner` y `clinical = true`: es la
  // forma de un ADMIN de antes de §20.17 (lo normaliza M8b), que es lo que asumen los tests que lo usan con agenda.
  await prisma.membership.create({
    data: { userId, tenantId: t.tenantId, role, grantSettings: role === "ADMIN", acceptedAt: new Date() },
  });
  return { userId, practitionerId: p.id };
}

/**
 * T3c-1i: miembro SIN `Practitioner` (Secretaria, Facturación, Administrador/a de §20.17) con las delegaciones
 * explícitas. `addPractitioner` crea el `Practitioner` y prende «Configuración» al ADMIN como el backfill de M8 (la forma de un ADMIN de antes de §20.17):
 * para la matriz de T3 hace falta el Administrador/a de hoy (no atiende, «Configuración» y «Planes y pagos» como lo
 * deja `grantsOnEnterRole`) y la Secretaria con «Configuración» sin que el rol la decida.
 * No atiende (`clinical: false`): un PRACTITIONER sin `Practitioner` es una membresía inusable (`missing_practitioner`),
 * así que para un Profesional con «Configuración» va `addPractitioner` + el update de la delegación.
 */
export async function addStaff(
  prisma: PrismaClient,
  t: EphemeralTenant,
  role: TenantRole,
  grants: { grantSettings?: boolean; grantBilling?: boolean } = {},
  opts: LegalFixtureOpts = {}
): Promise<{ userId: string; membershipId: string }> {
  const s = uniqueSuffix();
  const userId = `test-user-${s}`;
  await prisma.userProfile.create({ data: { id: userId, email: `${userId}@test.local`, fullName: `Staff ${role} ${s}` } });
  if (opts.acceptLegal !== false) await acceptLegalFor(prisma, userId);
  const m = await prisma.membership.create({
    data: {
      userId,
      tenantId: t.tenantId,
      role,
      clinical: false,
      grantSettings: grants.grantSettings ?? false,
      grantBilling: grants.grantBilling ?? false,
      acceptedAt: new Date(),
    },
    select: { id: true },
  });
  return { userId, membershipId: m.id };
}

export async function addPatient(
  prisma: PrismaClient,
  t: EphemeralTenant,
  data: {
    firstName?: string;
    lastName?: string;
    email?: string;
    phone?: string;
    documentId?: string;
    assignedPractitionerId?: string | null;
    notes?: string;
  } = {}
): Promise<string> {
  const s = uniqueSuffix();
  const p = await prisma.patient.create({
    data: {
      tenantId: t.tenantId,
      firstName: data.firstName ?? "Paciente",
      lastName: data.lastName ?? `Test ${s}`,
      email: data.email,
      phone: data.phone,
      documentId: data.documentId ?? `DNI-${s}`,
      notes: data.notes,
      assignedPractitionerId:
        data.assignedPractitionerId === undefined ? t.practitionerId : data.assignedPractitionerId,
    },
  });
  return p.id;
}

export async function addService(
  prisma: PrismaClient,
  t: EphemeralTenant,
  data: { name?: string; durationMin?: number; priceCents?: number; maxConcurrent?: number | null } = {}
): Promise<string> {
  const svc = await prisma.service.create({
    data: {
      tenantId: t.tenantId,
      practitionerId: t.practitionerId,
      name: data.name ?? "Osteopatía",
      durationMin: data.durationMin ?? 60,
      priceCents: data.priceCents ?? 8000,
      maxConcurrent: data.maxConcurrent ?? null,
    },
  });
  return svc.id;
}

export async function addInsurer(
  prisma: PrismaClient,
  t: EphemeralTenant,
  data: { name?: string; copagoCents?: number; fixedFeeCents?: number } = {}
): Promise<string> {
  const ins = await prisma.insurer.create({
    data: {
      tenantId: t.tenantId,
      name: data.name ?? `OS ${uniqueSuffix()}`,
      copagoCents: data.copagoCents ?? 0,
      fixedFeeCents: data.fixedFeeCents ?? 0,
    },
  });
  return ins.id;
}

/**
 * SR M4: sala de una sede del tenant (owner, BYPASSRLS). Sin `locationId` usa la
 * sede principal y la crea si el tenant no tiene ("Principal", isPrimary): la
 * factory no crea sedes y un turno con sala exige sede EXPLÍCITA
 * (Booking_room_location_check), así que el caller necesita el id de vuelta.
 */
export async function addRoom(
  prisma: PrismaClient,
  t: EphemeralTenant,
  data: {
    locationId?: string;
    name?: string;
    kind?: RoomKind;
    capacity?: number;
    active?: boolean;
  } = {}
): Promise<{ roomId: string; locationId: string }> {
  let locationId = data.locationId;
  if (!locationId) {
    const primary = await prisma.location.findFirst({
      where: { tenantId: t.tenantId, isPrimary: true },
      select: { id: true },
    });
    locationId =
      primary?.id ??
      (await prisma.location.create({ data: { tenantId: t.tenantId, name: "Principal", isPrimary: true } })).id;
  }
  const room = await prisma.room.create({
    data: {
      tenantId: t.tenantId,
      locationId,
      name: data.name ?? `Consultorio ${uniqueSuffix()}`,
      kind: data.kind,
      capacity: data.capacity,
      active: data.active,
    },
  });
  return { roomId: room.id, locationId };
}

/**
 * CF2 M21: regla de reparto de % (owner, BYPASSRLS: el fixture no pasa por la action ni por su advisory lock). Por
 * defecto aplica a las 3 fuentes, vigente desde hace 1 h y abierta (`effectiveTo` null). Los CHECKs, el único parcial
 * «una vigente por profesional» y el trigger de solo cierre corren igual: un fixture inválido tira, no se esconde.
 */
export async function addRevenueShare(
  prisma: PrismaClient,
  t: EphemeralTenant,
  data: {
    giverPractitionerId: string;
    receiverPractitionerId: string;
    shareBps: number;
    appliesManual?: boolean;
    appliesOnline?: boolean;
    appliesInsurer?: boolean;
    effectiveFrom?: Date;
    effectiveTo?: Date | null;
  }
): Promise<string> {
  const row = await prisma.practitionerRevenueShare.create({
    data: {
      tenantId: t.tenantId,
      giverPractitionerId: data.giverPractitionerId,
      receiverPractitionerId: data.receiverPractitionerId,
      shareBps: data.shareBps,
      appliesManual: data.appliesManual ?? true,
      appliesOnline: data.appliesOnline ?? true,
      appliesInsurer: data.appliesInsurer ?? true,
      effectiveFrom: data.effectiveFrom ?? new Date(Date.now() - 3_600_000),
      effectiveTo: data.effectiveTo ?? null,
      createdById: t.userId,
    },
    select: { id: true },
  });
  return row.id;
}

/**
 * Sweep orphan test tenants left by runs that crashed before cleanup. Call at
 * the start of an integration suite. Matches the `test-` slug prefix only.
 */
export async function sweepOrphanTestTenants(prisma: PrismaClient): Promise<number> {
  // Solo huérfanos VIEJOS (>30 min): con varias corridas de integración en
  // paralelo contra el mismo Docker (agentes de una ola), barrer todos los
  // `test-*` borraba los tenants de la corrida vecina a mitad de sus tests
  // (FK de Booking que desaparecen, datos que se esfuman — B-pre B1.0).
  const cutoff = new Date(Date.now() - 30 * 60_000);
  const orphans = await prisma.tenant.findMany({
    where: { slug: { startsWith: "test-" }, createdAt: { lt: cutoff } },
    select: { id: true },
  });
  for (const t of orphans) await deleteTenantDeep(prisma, t.id);
  await prisma.userProfile.deleteMany({
    // practitioners none: Practitioner → UserProfile es RESTRICT (IAM-1: un perfil puede quedar como
    // profesional de otro tenant de test todavía vivo).
    // supportSessions none: SupportSession → UserProfile es RESTRICT (BO0, M7).
    where: {
      id: { startsWith: "test-user-" },
      memberships: { none: {} },
      practitioners: { none: {} },
      supportSessions: { none: {} },
      createdAt: { lt: cutoff },
    },
  });
  return orphans.length;
}
