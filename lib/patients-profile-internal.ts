/**
 * PF2-b (C-PF8) · Lectores del perfil del paciente que corren DENTRO de una tx que abre otro.
 *
 * Por qué existe: `/pacientes/[id]` abría ~12 transacciones (una por lector de `lib/patients.ts`, más el acceso de
 * cada uno y el copago Particular de cada `resolvePatientBilling`). Con un pool chico todo se serializaba y una lectura
 * lenta tiraba P2028 al resto (AUDIT `runwithrls-interactive-tx-per-read`). El loader de la página
 * (`lib/patient-profile-loader.ts`) resuelve el actor y el acceso UNA vez y llama a estas variantes con su `tx`.
 *
 * Contrato:
 *  - Mismo resultado que el lector público de `lib/patients.ts` con el mismo nombre: esos delegan acá (abren su
 *    `runWithRls` y pasan el `tx`), así que la regla vive en un solo lugar.
 *  - `access` lo resuelve el que llama con `patientAccessFor(actor, patientId, tx?)`; acá no se vuelve a pedir.
 *  - `where: { tenantId }` a mano en cada sentencia sobre una tabla con `tenantId` (en prod la conexión es BYPASSRLS).
 *    `Coverage` no tiene la columna: se filtra por `patientId`, que el acceso ya validó contra el tenant
 *    (`patientAccessFor` devuelve "none" para un paciente de otro consultorio y nadie llega acá con "none").
 *  - `server-only` y no en el archivo `"use server"`: una export de ahí es un endpoint RPC, y estas funciones reciben
 *    el actor y el nivel de acceso como argumentos (un cliente podría falsificarlos).
 */
import "server-only";
import { displayMemberName } from "@/lib/display-name";
import type { DbClient } from "@/lib/rls";
import type { Actor } from "@/lib/session";
import type { AccessLevel } from "@/lib/visibility";
import { memberCapabilitiesForActor } from "@/lib/authz";
import { bookingFieldAccess } from "@/lib/booking-field-access";
import { getParticularCopagoCents, resolveBookingCopagoCents } from "@/lib/billing-internal";
import type {
  PatientAdminCore,
  PatientBookingFull,
  PatientCoreWithAccess,
  PatientOfficeNoteField,
} from "@/lib/patients-types";
import { OFFICE_NOTE_SELECT, officeNoteViewInTx } from "@/lib/patient-office-note-internal";
import { notLapsedPublicHoldWhere } from "@/lib/booking-visibility";
import { Prisma } from "@prisma/client";
import { loadClinicalScope } from "@/lib/clinical-visibility-internal";
import { bookingTextVisible } from "@/lib/clinical-visibility-logic";
import type { ClinicalScope } from "@/lib/clinical-visibility-types";
import { visibleSummariesInTx } from "@/lib/patient-clinical-summary-internal";
import type { PatientFullCore } from "@/lib/patient-clinical-summary-types";
import { chargeSeenAtCollectSql, effectiveBookingSql, effectiveKindSql } from "@/lib/online-charge-effective-sql";
import {
  isBookingFeeKind,
  isBookingFeeOrigin,
  isBookingFeePaidVia,
  isBookingFeeStatus,
  isBookingFeeWaiveReason,
  type BookingFeeKind,
  type BookingFeeOrigin,
  type BookingFeePaidVia,
  type BookingFeeStatus,
  type BookingFeeWaiveReason,
} from "@/lib/booking-fees-types";
import { feeOwedCents } from "@/lib/absence-fee-logic";
import type { PaymentMethod } from "@/lib/payment-method";

/**
 * BC3 (C-AUS5 / C-AUS7, AUS-P): el cargo por ausencia de un turno, como lo muestra Facturación del perfil (la sección del
 * cargo y el cobro, AUS-U4). Es el VIVO (PENDING o PAID) y, si no hay, el último perdonado (nada se borra). Solo ids,
 * centavos, estados y fechas: ni el concepto ni la regla. `updatedAt` en ISO exacto = el `expectedUpdatedAt` de las
 * actions de AUS-FEE (cobrar, anular, perdonar).
 */
export type PatientBookingFeeView = {
  id: string;
  kind: BookingFeeKind;
  status: BookingFeeStatus;
  origin: BookingFeeOrigin;
  amountCents: number;
  depositAppliedCents: number;
  /** `feeOwedCents` (AUS-K): PENDING = monto − lo descontado de lo pagado; si no, 0. */
  owedCents: number;
  paidVia: BookingFeePaidVia | null;
  paymentMethod: PaymentMethod | null;
  paidAt: Date | null;
  waivedAt: Date | null;
  waiveReason: BookingFeeWaiveReason | null;
  /** Instantánea del profesional del cargo (`canDecideFee`: él o el Titular perdonan y generan, C-AUS7). */
  practitionerId: string;
  createdAt: Date;
  /** ISO 8601 (ms): el `expectedUpdatedAt` de cobrar / anular el cobro / perdonar. */
  updatedAt: string;
};

/** Una fila de Facturación con su cargo (BC3). El tipo base (`PatientBookingFull`) es de `lib/patients-types.ts`. */
export type PatientBookingWithFee = PatientBookingFull & { fee: PatientBookingFeeView | null };

type FeeCols = {
  feeId: string | null;
  feeKind: string | null;
  feeStatus: string | null;
  feeOrigin: string | null;
  feeAmountCents: number | null;
  feeDepositAppliedCents: number | null;
  feePaidVia: string | null;
  feePaymentMethod: string | null;
  feePaidAt: Date | null;
  feeWaivedAt: Date | null;
  feeWaiveReason: string | null;
  feePractitionerId: string | null;
  feeCreatedAt: Date | null;
  feeUpdatedAt: Date | null;
};

/** Proyección de las columnas del LATERAL del cargo; un valor fuera de los CHECK de M33 → sin cargo (falla cerrado). */
function feeViewOf(r: FeeCols): PatientBookingFeeView | null {
  if (!r.feeId || !r.feePractitionerId || !r.feeCreatedAt || !r.feeUpdatedAt) return null;
  if (!isBookingFeeKind(r.feeKind) || !isBookingFeeStatus(r.feeStatus) || !isBookingFeeOrigin(r.feeOrigin)) return null;
  const amountCents = Number(r.feeAmountCents ?? 0);
  const depositAppliedCents = Number(r.feeDepositAppliedCents ?? 0);
  return {
    id: r.feeId,
    kind: r.feeKind,
    status: r.feeStatus,
    origin: r.feeOrigin,
    amountCents,
    depositAppliedCents,
    owedCents: feeOwedCents({ status: r.feeStatus, amountCents, depositAppliedCents }),
    paidVia: isBookingFeePaidVia(r.feePaidVia) ? r.feePaidVia : null,
    paymentMethod: (r.feePaymentMethod as PaymentMethod | null) ?? null,
    paidAt: r.feePaidAt,
    waivedAt: r.feeWaivedAt,
    waiveReason: isBookingFeeWaiveReason(r.feeWaiveReason) ? r.feeWaiveReason : null,
    practitionerId: r.feePractitionerId,
    createdAt: r.feeCreatedAt,
    updatedAt: r.feeUpdatedAt.toISOString(),
  };
}

/**
 * P0-S07sp (E1, PD-13): ¿el actor ve la lista de turnos y el estado de cobro
 * del paciente? `full` y `admin` (Secretaria/Facturación: turnos y cobro son
 * datos administrativos). `basic` sigue sin verlos. Forma positiva: un nivel
 * nuevo no habilita nada por omisión.
 */
export function seesBookings(access: AccessLevel): boolean {
  return access === "full" || access === "admin";
}

/**
 * Resolve a patient's active obra social → { name, copagoCents }. Used to
 * stamp the billing line on each booking row. "Particular" + null copago
 * when there's no coverage (the caller falls back to the service price).
 */
export type PatientBilling = {
  obraSocial: string;
  coverageOverride: number | null; // per-patient copago override
  hasCoverage: boolean;
  insurerCopago: number | null;
  particularCopago: number | null;
  // What the obra social reimburses the kine per session (Insurer.fixedFeeCents).
  // 0 for Particular / uninsured / free-form coverage (no OS pays).
  insurerFixedFeeCents: number;
  /** The coverage row points at the tenant's Particular Insurer (per-patient override holder). */
  isParticular: boolean;
};

export async function resolvePatientBillingInTx(
  tx: DbClient,
  patientId: string,
  tenantId: string
): Promise<PatientBilling> {
  const coverage = await tx.coverage.findFirst({
    where: { patientId },
    include: { insurerRef: true },
    orderBy: { id: "desc" }, // deterministic: latest coverage = active
  });
  if (!coverage) {
    // No obra social → Particular. Use the tenant's configured Particular
    // copago exactly as set (incl. 0). `null` only when there's no
    // Particular row, in which case callers fall back to the service price.
    const particularCopago = await getParticularCopagoCents(tenantId, tx);
    return {
      obraSocial: "Particular",
      coverageOverride: null,
      hasCoverage: false,
      insurerCopago: null,
      particularCopago,
      insurerFixedFeeCents: 0,
      isParticular: true,
    };
  }
  return {
    obraSocial: coverage.insurerRef?.name ?? coverage.insurer ?? "Particular",
    coverageOverride: coverage.copagoCents,
    hasCoverage: true,
    insurerCopago: coverage.insurerRef ? coverage.insurerRef.copagoCents : null,
    particularCopago: null,
    insurerFixedFeeCents: coverage.insurerRef?.fixedFeeCents ?? 0,
    isParticular: coverage.insurerRef?.isParticular === true,
  };
}

/** De qué escalón de la escalera (lib/copago.ts) sale el monto del preview del modal. */
export type BillingPreviewSource = "OS" | "copago propio" | "Particular" | "precio del profesional" | "precio del servicio";

/**
 * Etiqueta del escalón que ganó, en el MISMO orden que `resolveBookingCopagoCents` (D-CF3-1) sin monto del turno (el
 * preview es de un turno que todavía no existe). Si la escalera cambia, este espejo cambia con ella: lo fija
 * `tests/integration/cf3-ladder-callers.test.ts` rama por rama ([CF3-PRC2-1]).
 */
export function billingPreviewSource(b: PatientBilling, practitionerPriceCents: number | null): BillingPreviewSource {
  if (b.hasCoverage) {
    if (b.coverageOverride != null) return "copago propio";
    if (b.isParticular) {
      if (practitionerPriceCents != null) return "precio del profesional";
      return b.insurerCopago != null ? "Particular" : "precio del servicio";
    }
    if (b.insurerCopago != null) return "OS";
    return practitionerPriceCents != null ? "precio del profesional" : "precio del servicio";
  }
  if (practitionerPriceCents != null) return "precio del profesional";
  return b.particularCopago != null ? "Particular" : "precio del servicio";
}

/**
 * Redacta title/description/notes de un turno del paciente según
 * `bookingFieldAccess` (la misma regla que la agenda y el ICS: con paciente,
 * los tres campos solo con `clinical.read` + full). Para `admin` quedan en
 * null: el campo viaja (forma estable para la UI) pero sin contenido.
 *
 * BC2 · R-PAT (C-HCR9 + C-HCR2): el texto de un turno con paciente es del PROFESIONAL DEL TURNO. Se redacta POR TURNO
 * (antes, por paciente: `full` abría el texto de los turnos de cualquier colega): lo ve el profesional del turno o
 * quien tiene su HC compartida (AUTHOR) o en custodia (`bookingTextVisible` del resolver). Sin scope (rama `admin` o
 * `basic`) `bookingPractitionerVisible` es `false`: cerrado. El scope lo carga el que llama (UNA sentencia por
 * request, C-HCR3); `null` = no lee HC.
 */
export async function bookingTextRedactor(actor: Actor, access: AccessLevel, scope: ClinicalScope | null, patientId: string) {
  const caps = await memberCapabilitiesForActor(actor);
  const clinical = caps.has("clinical.read");
  return <T extends { title: string | null; description: string | null; notes: string | null; practitionerId: string | null }>(
    b: T
  ): T => {
    const fa = bookingFieldAccess({
      clinical,
      access,
      hasPatient: true,
      bookingPractitionerVisible:
        isOwnBooking(actor, b) || (scope !== null && bookingTextVisible(scope, { patientId, practitionerId: b.practitionerId })),
    });
    return {
      ...b,
      title: fa.title === "rw" ? b.title : null,
      description: fa.description === "rw" ? b.description : null,
      notes: fa.notes === "rw" ? b.notes : null,
    };
  };
}

/** ¿El turno es del profesional de quien mira? (IAM-4a: un actor sin profesional nunca, ni `null === null`.) */
function isOwnBooking(actor: Actor, b: { practitionerId: string | null }): boolean {
  const me = actor.practitionerId ?? null;
  return me !== null && b.practitionerId !== null && b.practitionerId === me;
}

/**
 * Scope para redactar el texto de los turnos de UNA página: el del que llama si ya lo cargó (el loader del perfil);
 * si no, se carga SOLO si hay algún turno ajeno con `full` (los propios se ven sin él): +0 sentencias cuando todos los
 * turnos son del que mira (el caso común de Facturación y del drawer), +1 en el resto (C-HCR3).
 */
async function bookingsScopeInTx(
  tx: DbClient,
  actor: Actor,
  patientId: string,
  access: AccessLevel,
  scope: ClinicalScope | null | undefined,
  rows: ReadonlyArray<{ practitionerId: string | null }>
): Promise<ClinicalScope | null> {
  if (scope !== undefined || access !== "full") return scope ?? null;
  return rows.some((b) => !isOwnBooking(actor, b)) ? profileScopeInTx(tx, actor, patientId, access, undefined) : null;
}

/**
 * BC2 (C-HCR3): el scope del resolver para el perfil de UN paciente. Solo con `full` (DATOS, C-HCR1): `admin` y
 * `basic` nunca ven HC y no gastan la sentencia. Si el que llama ya lo cargó (el loader del perfil, una vez por
 * request), se reusa.
 */
async function profileScopeInTx(
  tx: DbClient,
  actor: Actor,
  patientId: string,
  access: AccessLevel,
  scope: ClinicalScope | null | undefined
): Promise<ClinicalScope | null> {
  if (access !== "full") return null;
  return scope ?? loadClinicalScope(tx, actor, [patientId]);
}

/**
 * Cuerpo de `getPatientCore` (ver su doc en lib/patients.ts): tres proyecciones por `access`. "none" → null sin tocar
 * la base. Las dos lecturas de cada rama corren en serie en el `tx` (una conexión); antes eran dos tx en paralelo.
 *
 * CF6d · QF-PAT (C-QF-NOTE2): las TRES ramas suman `officeNoteView` («Nota del consultorio», interna y no clínica;
 * decisión de Martin: la ve todo el que abre el perfil). Las columnas salen en la MISMA sentencia que lee el paciente y
 * el nombre del que editó es +1 sentencia solo si la ficha tiene sello (`officeNoteViewInTx`). Esta es la ÚNICA lectura
 * de la nota fuera de su action, el commit del import y el export completo (C-QF-NOTE8).
 */
export async function patientCoreInTx(
  tx: DbClient,
  actor: Actor,
  id: string,
  access: AccessLevel,
  scope?: ClinicalScope | null
): Promise<(PatientFullCore & PatientOfficeNoteField) | Exclude<PatientCoreWithAccess, { access: "full" }> | null> {
  if (access === "none") return null;

  if (access === "admin") {
    // P0-S07sp (E1, PD-13): proyección `admin` con `select` explícito, así la
    // HC (notes, diagnosisTitle/Note, userId del portal) ni siquiera sale de
    // la DB. Antes `admin` caía en la rama básica (falla cerrado) y la
    // Secretaria no veía contacto ni cobertura para operar. El copago propio
    // de la cobertura sí sale desde T3e-2p: es administrativo (lo cobra).
    const patient = await tx.patient.findFirst({
      where: { id, tenantId: actor.tenantId },
      select: {
        id: true,
        firstName: true,
        lastName: true,
        documentId: true,
        // HF-PASS (M42e): administrativo como el DNI (lo edita la recepción). Misma sentencia.
        passport: true,
        email: true,
        phone: true,
        dateOfBirth: true,
        updatedAt: true,
        // PP (H-STAFF2-1): chip «Creado online» y «Domicilio» (administrativos, C-PP3 / D-PP-13). Misma sentencia.
        selfCreatedAt: true,
        addressLine: true,
        addressUnit: true,
        addressCity: true,
        addressProvinceCode: true,
        addressPostalCode: true,
        // BC1 M30 (REV-W2 → IMP-UI4): sexo y «Otros teléfonos/emails» son administrativos (los carga la recepción y
        // `PatientAdminUpdate` ya los acepta). Sin esto «Editar datos» de la Secretaria arrancaba sin ellos y la ficha no
        // los mostraba. Misma sentencia.
        sex: true,
        otherPhones: true,
        otherEmails: true,
        // BC1 (IMP-UI4 → INT-W3): fecha y motivo de archivo para el chip «Import deshecho» del hero `admin` (la rama
        // `full` ya los trae con todo `Patient`). No es HC: es el origen/estado de la ficha. Misma sentencia.
        archivedAt: true,
        archivedReason: true,
        // CF6d (C-QF-NOTE2): «Nota del consultorio» y su sello, misma sentencia (administrativa: la Secretaria la edita).
        ...OFFICE_NOTE_SELECT,
        // Misma regla que la rama full: la cobertura vigente es la más
        // reciente (cuid ordenable por tiempo). T3e-2p (H-1u-1): con
        // `insurerId`/`payerPlanId`/`copagoCents` (copago propio: lo cobra la
        // recepción) para «Editar datos»; sin vigencia.
        coverages: {
          orderBy: { id: "desc" },
          take: 1,
          select: {
            insurer: true,
            insurerId: true,
            planName: true,
            payerPlanId: true,
            memberId: true,
            copagoCents: true,
            insurerRef: { select: { name: true } },
          },
        },
        emergency: { orderBy: { id: "asc" }, select: { name: true, relation: true, phone: true } },
        assignedPractitioner: { select: { user: { select: { fullName: true, email: true } } } },
      },
    });
    if (!patient) return null;
    const nextBooking = await tx.booking.findFirst({
      where: {
        tenantId: actor.tenantId,
        patientId: id,
        scheduledFor: { gte: new Date() },
        // CF3 ZF2: tampoco NO_SHOW (un ausente marcado por adelantado no es «el próximo turno»), igual que el perfil
        // `full` y el bundle de compartir (`patientUpcomingBookingsInTx`, lib/patient-profile-loader.ts).
        status: { notIn: ["CANCELLED", "NO_SHOW"] },
        // CF4 (E2, TPX): la reserva temporal vencida sin pago no es «el próximo turno» (`isLapsedPublicHold`).
        AND: [notLapsedPublicHoldWhere(new Date())],
      },
      orderBy: { scheduledFor: "asc" },
      select: { scheduledFor: true },
    });
    const officeNoteView = await officeNoteViewInTx(tx, actor.tenantId, patient);
    const cov = patient.coverages[0];
    const assignedUser = patient.assignedPractitioner?.user;
    // Literal campo por campo (no spread): el tipo congelado es el contrato
    // con el perfil (S07v) y un campo nuevo en el `select` no tiene que
    // filtrarse solo.
    const core: PatientAdminCore = {
      id: patient.id,
      firstName: patient.firstName,
      lastName: patient.lastName,
      documentId: patient.documentId,
      passport: patient.passport,
      email: patient.email,
      phone: patient.phone,
      dateOfBirth: patient.dateOfBirth,
      coverage: cov
        ? {
            insurer: cov.insurerRef?.name ?? cov.insurer,
            insurerId: cov.insurerId,
            planName: cov.planName,
            payerPlanId: cov.payerPlanId,
            memberId: cov.memberId,
            copagoCents: cov.copagoCents,
          }
        : null,
      emergency: patient.emergency.map((e) => ({ name: e.name, relation: e.relation, phone: e.phone })),
      assignedPractitionerName: assignedUser ? displayMemberName(assignedUser.fullName) : null,
      nextBookingAt: nextBooking?.scheduledFor ?? null,
      updatedAt: patient.updatedAt,
      selfCreatedAt: patient.selfCreatedAt,
      addressLine: patient.addressLine,
      addressUnit: patient.addressUnit,
      addressCity: patient.addressCity,
      addressProvinceCode: patient.addressProvinceCode,
      addressPostalCode: patient.addressPostalCode,
      sex: patient.sex,
      otherPhones: patient.otherPhones,
      otherEmails: patient.otherEmails,
      archivedAt: patient.archivedAt,
      archivedReason: patient.archivedReason,
      officeNoteView,
      access: "admin",
    };
    return core;
  }

  // `basic` (y cualquier nivel futuro no contemplado: falla cerrado).
  if (access !== "full") {
    // Minimal projection — name + DNI + next upcoming booking only. CF6d (C-QF-NOTE2): + la «Nota del consultorio»,
    // misma sentencia (decisión de Martin: `basic` también la ve y la edita; no es HC ni dato de contacto).
    const patient = await tx.patient.findFirst({
      where: { id, tenantId: actor.tenantId },
      select: { id: true, firstName: true, lastName: true, documentId: true, ...OFFICE_NOTE_SELECT },
    });
    if (!patient) return null;
    // PF2-b: `tenantId` a mano (antes faltaba en esta sentencia; el paciente ya era del tenant, así que el resultado
    // no cambia, pero en prod la conexión es BYPASSRLS y el filtro explícito es la regla).
    const nextBooking = await tx.booking.findFirst({
      where: {
        tenantId: actor.tenantId,
        patientId: id,
        scheduledFor: { gte: new Date() },
        // CF3 ZF2: tampoco NO_SHOW (un ausente marcado por adelantado no es «el próximo turno»), igual que el perfil
        // `full` y el bundle de compartir (`patientUpcomingBookingsInTx`, lib/patient-profile-loader.ts).
        status: { notIn: ["CANCELLED", "NO_SHOW"] },
        // CF4 (E2, TPX): la reserva temporal vencida sin pago no es «el próximo turno» (`isLapsedPublicHold`).
        AND: [notLapsedPublicHoldWhere(new Date())],
      },
      orderBy: { scheduledFor: "asc" },
      select: { scheduledFor: true },
    });
    return {
      id: patient.id,
      firstName: patient.firstName,
      lastName: patient.lastName,
      documentId: patient.documentId,
      nextBookingAt: nextBooking?.scheduledFor ?? null,
      officeNoteView: await officeNoteViewInTx(tx, actor.tenantId, patient),
      access: "basic" as const,
    };
  }

  const patient = await tx.patient.findFirst({
    where: { id, tenantId: actor.tenantId },
    include: {
      // Deterministic order so `coverages[0]` is always the latest/active
      // one (the app keeps a single active coverage; ordering is defence
      // in depth in case 2+ rows ever exist). cuid `id` is time-sortable.
      // `insurerRef.isParticular` (ES3, P3.Z): la PlanCard muestra "Obra
      // social: Sin autorización vigente" solo a quien tiene OS de verdad;
      // un Particular (o un nombre libre sin catálogo) no tiene orden.
      coverages: { orderBy: { id: "desc" }, include: { insurerRef: { select: { isParticular: true } } } },
      emergency: true,
    },
  });
  if (!patient) return null;
  // BC2 · R-PAT (R22, C-HCR1/C-HCR2, decisión 1): `full` = DATOS. `Patient.notes/diagnosisTitle/diagnosisNote` están
  // CONGELADAS desde M32 (las lee solo el export completo, C-HCR8) y NUNCA salen de acá: esas tres claves pasan a ser el
  // resumen PROPIO de quien mira («Mi diagnóstico», `null` si no escribió nada), así la UI que ya las lee muestra lo
  // suyo y no la nota de otro. Los resúmenes de otros autores que el resolver deja ver (AUTHOR / custodia) van aparte,
  // con su autor, en `clinicalSummaries`. +1 sentencia (los resúmenes con el nombre del autor en un SELECT).
  const sc = await profileScopeInTx(tx, actor, id, access, scope);
  const clinicalSummaries = sc ? await visibleSummariesInTx(tx, sc, id) : [];
  const mine = clinicalSummaries.find((s) => s.mine);
  // CF6d (C-QF-NOTE2): las columnas de M40 llegan con todo `Patient` (el `include` de arriba); +1 solo con sello.
  const officeNoteView = await officeNoteViewInTx(tx, actor.tenantId, patient);
  // ZA-2 de CF6d (= W3-REV-7): las 3 columnas crudas NO viajan en el RSC del perfil (iban con `...patient`: el texto dos
  // veces y el userId del editor). La UI lee solo `officeNoteView`; `PatientFullCore` no las declara.
  const { officeNote: _note, officeNoteUpdatedAt: _stampAt, officeNoteUpdatedByUserId: _stampBy, ...rest } = patient;
  return {
    ...rest,
    notes: mine?.notes ?? null,
    diagnosisTitle: mine?.diagnosisTitle ?? null,
    diagnosisNote: mine?.diagnosisNote ?? null,
    clinicalSummaries,
    officeNoteView,
    access: "full" as const,
  };
}

/** Cuerpo de `getPatientBillableCount`: turnos que no están UNPAID. `admin` también (estado de cobro, PD-13). */
export async function patientBillableCountInTx(
  tx: DbClient,
  actor: Actor,
  patientId: string,
  access: AccessLevel
): Promise<number> {
  if (!seesBookings(access)) return 0;
  return tx.booking.count({
    where: {
      tenantId: actor.tenantId,
      patientId,
      paymentStatus: { not: "UNPAID" },
    },
  });
}

/** Cuerpo de `getPatientBookingsSummary` (últimos `take` turnos con la línea de cobro). */
export async function patientBookingsSummaryInTx(
  tx: DbClient,
  actor: Actor,
  patientId: string,
  access: AccessLevel,
  take = 5,
  scope?: ClinicalScope | null
) {
  if (!seesBookings(access)) return [];
  // HD-3 (PV §27): `getPatientBookingsSummary` es un export de `"use server"` (RPC) y le pasa el `take` del cliente tal
  // cual: sin tope se pedían miles de turnos con su línea de cobro; NaN rompía en Prisma y un negativo lee desde el
  // final. Los llamadores reales piden 4 (drawer) y 5 (perfil).
  const cappedTake = Math.min(Math.max(Math.trunc(take) || 5, 1), 50);
  const rows = await tx.booking.findMany({
    // CF4 (E2, TPX): la reserva temporal vencida sin pago no aparece en los turnos de la ficha (`isLapsedPublicHold`).
    where: { patientId, tenantId: actor.tenantId, AND: [notLapsedPublicHoldWhere(new Date())] },
    orderBy: { scheduledFor: "desc" },
    take: cappedTake,
    select: {
      id: true,
      scheduledFor: true,
      durationMin: true,
      status: true,
      paymentStatus: true,
      notes: true,
      title: true,
      description: true,
      copagoCents: true,
      // BC2 (C-HCR9): de quién es el texto del turno (se usa para redactar y no sale en la fila).
      practitionerId: true,
    },
  });
  // CF3 PR-C2 (D-CF3-1): el servicio y el precio del profesional del turno salen de UN SELECT con JOIN, en lugar del
  // `select: { service }` de antes (Prisma 5 lo corría como una sentencia aparte). Mismo número de sentencias (2): el
  // perfil `full` está en su techo (pf2-profile-budget, 37) y un `findMany` de PractitionerService lo pasaba.
  // `tenantId` a mano en el WHERE (BYPASSRLS en prod); `PractitionerService` es único por (profesional, servicio), así
  // que el LEFT JOIN no duplica filas.
  const priced = await bookingPricesInTx(tx, actor.tenantId, rows.map((r) => r.id));
  const billing = await resolvePatientBillingInTx(tx, patientId, actor.tenantId);
  const redact = await bookingTextRedactor(actor, access, await bookingsScopeInTx(tx, actor, patientId, access, scope, rows), patientId);
  return rows.map(({ copagoCents: bookingCopago, ...b }) => {
    const p = priced.get(b.id);
    if (!p) throw new Error(`patientBookingsSummary: turno ${b.id} sin servicio`);
    const { practitionerId: _pid, ...redacted } = redact(b);
    void _pid;
    return {
      ...redacted,
      serviceName: p.serviceName,
      obraSocial: billing.obraSocial,
      copagoCents: resolveBookingCopagoCents({
        bookingOverride: bookingCopago,
        coverageOverride: billing.coverageOverride,
        hasCoverage: billing.hasCoverage,
        insurerCopago: billing.insurerCopago,
        particularCopago: billing.particularCopago,
        servicePriceCents: p.servicePriceCents,
        practitionerPriceCents: p.practitionerPriceCents,
        insurerIsParticular: billing.isParticular,
      }),
    };
  });
}

/** Servicio (nombre y precio) y precio del profesional de cada turno, en una sentencia (ver `patientBookingsSummaryInTx`). */
async function bookingPricesInTx(
  tx: DbClient,
  tenantId: string,
  ids: string[]
): Promise<Map<string, { serviceName: string; servicePriceCents: number; practitionerPriceCents: number | null }>> {
  if (ids.length === 0) return new Map();
  const rows = await tx.$queryRaw<
    { id: string; serviceName: string; servicePriceCents: number; practitionerPriceCents: number | null }[]
  >`
    SELECT b."id", s."name" AS "serviceName", s."priceCents" AS "servicePriceCents",
      ps."priceCents" AS "practitionerPriceCents"
    FROM "Booking" b
    JOIN "Service" s ON s."id" = b."serviceId"
    LEFT JOIN "PractitionerService" ps ON ps."tenantId" = b."tenantId"
      AND ps."practitionerId" = b."practitionerId" AND ps."serviceId" = b."serviceId"
    WHERE b."tenantId" = ${tenantId} AND b."id" = ANY(${ids})`;
  return new Map(rows.map((r) => [r.id, r]));
}

/** Cuerpo de `getPatientBookingsAll` (página con cursor; ver su doc en lib/patients.ts). */
export async function patientBookingsAllInTx(
  tx: DbClient,
  actor: Actor,
  patientId: string,
  access: AccessLevel,
  take = 100,
  cursor?: string,
  scope?: ClinicalScope | null
): Promise<{ rows: PatientBookingWithFee[]; hasMore: boolean; nextCursor: string | null }> {
  const size = Math.min(Math.max(Math.trunc(take) || 100, 1), 200);
  if (!seesBookings(access)) return { rows: [], hasMore: false, nextCursor: null };
  const found = await tx.booking.findMany({
    // CF4 (E2, TPX): ídem resumen (`isLapsedPublicHold`). El cursor sigue funcionando: la fila oculta nunca es cursor.
    where: { patientId, tenantId: actor.tenantId, AND: [notLapsedPublicHoldWhere(new Date())] },
    orderBy: [{ scheduledFor: "desc" }, { id: "desc" }],
    take: size + 1, // +1 = sonda de "hay más"
    ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
  });
  const billing = await resolvePatientBillingInTx(tx, patientId, actor.tenantId);
  const redact = await bookingTextRedactor(actor, access, await bookingsScopeInTx(tx, actor, patientId, access, scope, found), patientId);
  const hasMore = found.length > size;
  const page = hasMore ? found.slice(0, size) : found;
  // T3-Y: el modal de cobro de Facturación dice a quién se imputa el pago (decisión de Martin 19-oct), así que la fila
  // trae el nombre del profesional. Con `include` Prisma 5 corre UNA sentencia por relación (Service; Practitioner y
  // UserProfile = +2, medido en pf2-profile-budget: perfil admin 22 → 24): el servicio y el nombre van en un solo
  // SELECT con JOIN, en lugar del `include: { service }` de antes. Mismo número de sentencias (2) y sin la sonda +1.
  // `tenantId` a mano en el WHERE (en prod la conexión tiene BYPASSRLS); las FK de servicio y profesional las valida
  // la escritura del turno, como antes con el include.
  const ids = page.map((b) => b.id);
  //
  // PEND-b (AUDIT «Ronda T5», `t5z facturacion-percibido-de-mas`): la misma sentencia trae las señas reintegradas
  // DESPUÉS del cobro a mano. `Booking.onlineDepositCents` solo suma las PAID, así que al reintegrarse la seña el
  // percibido volvía al copago entero cuando la recepción había cobrado solo el resto. Regla literal del LATERAL de
  // `manualNet` (lib/dashboard.ts, TP-ZF1 M1): DEPOSIT, REFUNDED con `refundedAt > copagoPaidAt` y acreditada antes del
  // cobro (`settledAt <= copagoPaidAt`), solo con cobro a mano (no un PAID que escribió el webhook: MERCADO_PAGO sin
  // quién cobró). En el LATERAL y no en otra query: el perfil tiene presupuesto de sentencias (pf2-profile-budget).
  // CF5 (M26, sesión EFF): por el turno y el efecto EFECTIVOS del cobro (`lib/online-charge-effective-sql.ts`) y «visto al
  // cobrar» = `COALESCE(imputedAt, settledAt) <= copagoPaidAt`: una seña imputada a este turno y reintegrada después del
  // cobro a mano también deja el percibido en el resto (`[CF5-EFF2]`); con `c."bookingId"` quedaba en el turno de origen.
  // PP (INT-W3, H-PPB-4, hallazgo 124): lo mismo con las asignaciones de un pago del PLAN (`ra`): `onlineDepositCents`
  // (trigger de M28) suma solo las vivas, así que una asignación vista al cobrar (`createdAt <= copagoPaidAt`) y
  // revertida DESPUÉS (`reversedAt > copagoPaidAt`, p. ej. el reintegro del pago del plan) devolvía el percibido al
  // copago entero, cuando la recepción cobró solo el resto. Misma condición de «visto al cobrar» que
  // `collectedInAdvanceCentsSql` (`lib/caja-collected-sql.ts`), así Facturación, Caja e Ingresos dicen lo mismo. Otro
  // LATERAL de la MISMA sentencia (usa `OnlineChargeAllocation_bookingId_idx`): +0 sentencias en el perfil.
  //
  // BC3 (C-AUS5, AUS-P): el cargo por ausencia de cada turno, otro LATERAL de la MISMA sentencia (`BookingFee_bookingId_idx`,
  // +0: el perfil `full` está en su techo, pf2-profile-budget). El vivo (a lo sumo uno: `BookingFee_bookingId_live_key`)
  // antes que los perdonados; entre perdonados, el último. `tenantId` a mano (BYPASSRLS en prod).
  const extras = ids.length
    ? await tx.$queryRaw<
        ({
          id: string;
          serviceName: string;
          servicePriceCents: number;
          practitionerPriceCents: number | null;
          fullName: string | null;
          refundedAfterCents: number;
        } & FeeCols)[]
      >`
        SELECT b."id", s."name" AS "serviceName", s."priceCents" AS "servicePriceCents",
          ps."priceCents" AS "practitionerPriceCents", u."fullName",
          (COALESCE(r."cents", 0) + COALESCE(ra."cents", 0))::int AS "refundedAfterCents",
          fe."id" AS "feeId", fe."kind" AS "feeKind", fe."status" AS "feeStatus", fe."origin" AS "feeOrigin",
          fe."amountCents" AS "feeAmountCents", fe."depositAppliedCents" AS "feeDepositAppliedCents",
          fe."paidVia" AS "feePaidVia", fe."paymentMethod"::text AS "feePaymentMethod", fe."paidAt" AS "feePaidAt",
          fe."waivedAt" AS "feeWaivedAt", fe."waiveReason" AS "feeWaiveReason", fe."practitionerId" AS "feePractitionerId",
          fe."createdAt" AS "feeCreatedAt", fe."updatedAt" AS "feeUpdatedAt"
        FROM "Booking" b
        JOIN "Service" s ON s."id" = b."serviceId"
        LEFT JOIN "PractitionerService" ps ON ps."tenantId" = b."tenantId"
          AND ps."practitionerId" = b."practitionerId" AND ps."serviceId" = b."serviceId"
        JOIN "Practitioner" p ON p."id" = b."practitionerId"
        JOIN "UserProfile" u ON u."id" = p."userId"
        LEFT JOIN LATERAL (SELECT sum(c."amountCents") AS "cents" FROM "OnlineCharge" c
            WHERE c."tenantId" = b."tenantId" AND ${effectiveBookingSql("c", Prisma.sql`b."id"`)} AND ${effectiveKindSql("c", "DEPOSIT")}
              AND c."status" = 'REFUNDED' AND c."refundedAt" > b."copagoPaidAt"
              AND ${chargeSeenAtCollectSql("c", Prisma.sql`b."copagoPaidAt"`)}
              AND b."paymentStatus" = 'PAID'
              AND NOT COALESCE(b."copagoPaymentMethod" = 'MERCADO_PAGO' AND b."copagoCollectedById" IS NULL, false)) r ON true
        LEFT JOIN LATERAL (SELECT sum(a."cents") AS "cents" FROM "OnlineChargeAllocation" a
            WHERE a."tenantId" = b."tenantId" AND a."bookingId" = b."id"
              AND a."createdAt" <= b."copagoPaidAt" AND a."reversedAt" > b."copagoPaidAt"
              AND b."paymentStatus" = 'PAID'
              AND NOT COALESCE(b."copagoPaymentMethod" = 'MERCADO_PAGO' AND b."copagoCollectedById" IS NULL, false)) ra ON true
        LEFT JOIN LATERAL (SELECT f.* FROM "BookingFee" f
            WHERE f."tenantId" = b."tenantId" AND f."bookingId" = b."id"
            ORDER BY (f."status" <> 'WAIVED') DESC, f."createdAt" DESC, f."id" DESC
            LIMIT 1) fe ON true
        WHERE b."tenantId" = ${actor.tenantId} AND b."id" = ANY(${ids})`
    : [];
  const extraById = new Map(extras.map((e) => [e.id, e]));
  const rows: PatientBookingWithFee[] = page.map(({ copagoCents: bookingCopago, ...b }) => {
    const extra = extraById.get(b.id);
    if (!extra) throw new Error(`patientBookingsAll: turno ${b.id} sin servicio o profesional`);
    return {
      ...redact(b),
      serviceName: extra.serviceName,
      // Nombre público (nunca el email: guard `no-email-as-name`).
      practitionerName: displayMemberName(extra.fullName),
      obraSocial: billing.obraSocial,
      // What the patient pays (copago) and what the OS reimburses (osAmount),
      // kept separate for the Facturación tab. `insurerPaidAt` rides along in
      // `...b` (booking scalar) so the UI knows if the OS already paid.
      copagoCents: resolveBookingCopagoCents({
        bookingOverride: bookingCopago,
        coverageOverride: billing.coverageOverride,
        hasCoverage: billing.hasCoverage,
        insurerCopago: billing.insurerCopago,
        particularCopago: billing.particularCopago,
        servicePriceCents: extra.servicePriceCents,
        // CF3 PR-C2: precio del profesional ACTUAL del turno (D-CF3-2), del LEFT JOIN de arriba (0 sentencias más).
        practitionerPriceCents: extra.practitionerPriceCents,
        insurerIsParticular: billing.isParticular,
      }),
      osAmountCents: billing.insurerFixedFeeCents,
      refundedDepositAfterCollectCents: extra.refundedAfterCents,
      // BC3: el cargo del turno (AUS-P). `insurerPaidCents` / `copagoInsurerAt` / `copagoInsurerCents` (4B) viajan en `...b`.
      fee: feeViewOf(extra),
    };
  });
  return { rows, hasMore, nextCursor: hasMore ? page[page.length - 1].id : null };
}

