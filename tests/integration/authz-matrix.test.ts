/**
 * Matriz de autorización cross-tenant (A1.1, 2026-09-29) — esqueleto
 * table-driven que A2/A3 y el Bloque B amplían fila por fila.
 *
 * Por qué importa: en prod la conexión tiene BYPASSRLS, así que el
 * `where: { tenantId }` a mano es la ÚNICA barrera, y los chequeos de FK
 * saltean RLS (un id ajeno se persiste aun con el rol app). Cada fila llama a
 * la action REAL como actor del tenant A con ids del tenant B y afirma que
 * rechaza SIN escribir. Lo que hoy falla va con `it.fails("[sesión] …")`.
 *
 * [FC-1e] Fila «FC · portal «Documentos»» (T4, C-FC8): ninguna columna de staff baja el PDF compartido por el portal
 * (→ 404). Nació `it.fails("[FC-2h] …")`; FC-2i la dio vuelta (la ruta existe).
 * [FC-2i] Filas de fichas (T4): compartir/revocar, diagnósticos propios, logo/firma y las descargas del equipo.
 * [TP-K3] Filas de cobros online (T5, brief §25.4 y §25.7): conectar/desconectar/delegar Mercado Pago, política de cobro,
 * links de pago y la lectura de cobros de un turno. Las celdas ✅ nacen `it.fails("[TP-2b|TP-2d|TP-2h] …")` (las actions
 * son stubs de TP-K2) y las da vuelta TP-2i; las ⛔ ya pasan con el stub y quedan como red cuando llegue la implementación.
 * [TP-2i] Dadas vuelta (40 celdas) con las actions reales; + BASIC ✅ (propio) y SUPPORT ⛔ en `getBookingOnlineCharges`.
 * [WA-S5] Filas de WhatsApp (T6, WA-D25): panel del drawer, recordatorio manual, «marcar como visto» y consentimiento
 * del staff, contra el simulador de Meta. Nacieron con las actions de WA-S5 (wa-s5-actions.test.ts las vio fallar contra
 * el stub).
 * [CT-K1] Columna CO_OWNER (CF3b, M23): «Co-titular» = Profesional con `grantCoOwner` (y un `grantBilling` VIEJO en la
 * fila, para probar el corte). Tiene lo del Titular salvo la suscripción y la titularidad: ✅ agenda, cobros,
 * Configuración delicada, equipo; ⛔ Facturación, plan, débito, la cuenta MP del consultorio. Las celdas que dependen de
 * handoffs fuera de CT-K1 (supervisión de la HC en lib/visibility.ts, «Titular clínico» de las evoluciones) nacieron
 * `it.fails("[CT-INT] …")` y las dio vuelta el integrador CT-I. También corre la matriz cross-tenant con un co-titular de A.
 * [HCR-CAP7..9] BC2 · K-CAP (W1; C-HCR1/2/5/7/9, EV2-D15 enmendada, PA-4): `full` pasó a ser DATOS. El Titular y el
 * co-titular ya no anulan ni enmiendan lo ajeno (CAP7 dado vuelta por K-CAP; CAP8 cuando el integrador cablea
 * `amendDecision`), el custodio sí (CAP9, cuando R-HC le pasa la custodia). Las celdas que dependen de una lectura de W2
 * nacen `it.fails("[HCR-R-<área>] …")` con el valor del contrato (la timeline y el ICS del co-titular, compartir del
 * Administrador/a) y las da vuelta esa sesión. Los `effect` de lo que BC2 muda de tabla (diagnóstico y notas →
 * `PatientClinicalSummary`; compartir → `ClinicalAccessGrant`) miran la tabla vieja Y la nueva: sirven antes y después.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { Prisma, type PrismaClient } from "@prisma/client";
import {
  createBooking,
  createBookingsBatch,
  updateBooking,
  archiveBooking,
  setBookingStatus,
  setBookingCopagoPaid,
  setBookingInsurerPaid,
} from "@/lib/bookings";
import {
  setPatientCoverage,
  updatePatient,
  setPatientDiagnosis,
  setPatientArchived,
  bulkArchivePatients,
  getPatientActivity,
  assignPatientToPractitioner,
} from "@/lib/patients";
import { shareAuthorClinicalRecord } from "@/lib/clinical-grants";
import { setProgramStatus, deleteProgram, deleteSession } from "@/lib/programs";
import { createPlan } from "@/lib/plans";
import { updatePlanDetails } from "@/lib/plans-lifecycle";
import { __setHcrBookingDataAccessForTests } from "@/lib/visibility";
import type { PlanCreateInput } from "@/lib/plans-types";
import { exportPatientsCsv as exportPatientsCsvFor } from "@/lib/patients-export-internal";
import { getActor } from "@/lib/session";
import { listPatientFiles, uploadPatientFile, archivePatientFile, getDownloadUrl } from "@/lib/files";
import { localToARIso } from "@/lib/datetime-ar";
import {
  ownerClient,
  createEphemeralTenant,
  addPatient,
  addPractitioner,
  addStaff,
  type EphemeralTenant,
} from "@/tests/helpers/tenant-factory";
import { asUser, currentTestUser } from "@/tests/helpers/actor";
import { cookies } from "next/headers";
import { ForbiddenError } from "@/lib/session";
import { ReadOnlyModeError } from "@/lib/tenant-access";
import { markReceptionAction } from "@/lib/bookings";
import { sendPatientPortalInvite } from "@/lib/patients";
import { previewPlan } from "@/lib/plans";
import type { PlanPreview, PlanRowResolution } from "@/lib/plans-types";
import { generatePlanBookings, previewGeneratePlanBookings } from "@/lib/plans-adopt";
import { renewPlanAuthorization } from "@/lib/plans-edit";
import { getPlanDetail, getPatientPlanBalances } from "@/lib/plans-read";
import { decidePatientPortalRequest } from "@/lib/patient-portal-requests";
import { amendClinicalNote, createClinicalNote, voidClinicalNote } from "@/lib/clinical-notes";
import { shareClinicalNoteWithPatient, revokePatientDocument } from "@/lib/patient-documents";
import { searchDiagnoses, createTenantDiagnosis } from "@/lib/diagnoses";
import { removeTenantLogo, updateOwnSignatureInfo } from "@/lib/practice-assets";
import { updateNotificationPrefs } from "@/lib/preferences";
import { sanitizeNotificationPrefs } from "@/lib/notification-prefs";
import { GET as getFichaDownload } from "@/app/api/pacientes/[id]/fichas/[noteId]/[format]/route";
import { GET as getRecordDownload } from "@/app/api/pacientes/[id]/historia-clinica/[format]/route";
import { getPatientTimeline, getPatientClinicalSummary } from "@/lib/clinical-notes-read";
import { getBillingOverview, previewPlanChange, applyPlanChange, submitPaymentReceipt, getReceiptUrl } from "@/lib/saas-billing";
import { cancelScheduledPlanChange, refreshAutoDebit, scheduleCancel, setCollectionMethod, undoCancel } from "@/lib/saas-billing-mp";
import { setSharedPatientView, setPublicBookingEnabled, updateTenantBasics } from "@/lib/tenant-settings";
import { addSessionExercise } from "@/lib/sessions";
import { exportBookingsIcs } from "@/lib/bookings-export-internal";
import { startSupport } from "@/lib/platform-support";
import { SUPPORT_COOKIE } from "@/lib/support-session-internal";
import { __rateLimitInternals } from "@/lib/rate-limit";
import { uniqueSuffix } from "@/tests/helpers/tenant-factory";
import { createPlan as insertPlan, addPlanBooking } from "@/tests/helpers/plan-factory";
import { endSupportAccessForTenant } from "@/lib/support-session-tenant";
import { createInvitation } from "@/lib/invitations";
import { startMpConnect, disconnectMpAccount, setMpLinksDelegated } from "@/lib/mp-connect-actions";
import { getOnlinePaymentsSettings } from "@/lib/online-payments-settings-internal";
import { savePaymentPolicy } from "@/lib/booking-payment-policy";
import { createPaymentLink, cancelPaymentLink } from "@/lib/payment-links";
import { getBookingOnlineCharges } from "@/lib/online-charges-read";
import { MP_OAUTH_COOKIE } from "@/lib/mp-connect/oauth-state";
import { connectFakeAccount, installFakeMp } from "@/tests/helpers/mp-connect-fake";
import { installFakeGraph, connectFakeWhatsApp } from "@/tests/helpers/whatsapp-fake";
import { getBookingWhatsAppPanel, sendBookingReminderNow, dismissPatientReply } from "@/lib/whatsapp-booking-actions";
import { setPatientWhatsAppConsent } from "@/lib/whatsapp-consent-actions";
import { WA_CONSENT_VERSION } from "@/lib/whatsapp/types";

// ES4-S26b: abrir la sesión de soporte y cambiar el plan SaaS piden step-up de 2FA (frontera externa: TOTP/cookie).
// Se mockea SOLO eso, como patient-portal-requests.test.ts; la barrera bajo test (capabilities, solo lectura) es real.
vi.mock("@/lib/two-factor-step-up", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/two-factor-step-up")>()),
  requireStepUp: async () => {},
}));

// TP-2i: `startMpConnect` ata el state del OAuth a la sesión (`session_id`) y el de la cuenta del consultorio pide aal2
// (decisión de TP-2b: sin `session_id` falla cerrado). La frontera es la red de Supabase: se mockea `getSession` con un
// access token de claims fijos (molde de saas-billing.test.ts / tp2o-mp-connect.test.ts); la barrera bajo test
// (capabilities, `practitionerId`, soporte) es la real. `getUser` queda como en integration-setup.
vi.mock("@/lib/supabase/server", async () => {
  const { currentTestUser } = await import("@/tests/helpers/actor");
  const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
  const token = (): string | null => {
    const u = currentTestUser();
    if (!u) return null;
    const payload = {
      sub: u.id,
      email: u.email,
      role: "authenticated",
      aud: "authenticated",
      exp: Math.floor(Date.now() / 1000) + 3600,
      session_id: "sess-matrix",
      aal: "aal2",
    };
    return `${b64({ alg: "HS256", typ: "JWT" })}.${b64(payload)}.firma-que-verifica-gotrue`;
  };
  return {
    getSupabaseServerClient: () => ({
      auth: {
        getSession: async () => {
          const t = token();
          if (!t) throw new Error("sin getSession");
          return { data: { session: { access_token: t } }, error: null };
        },
        getUser: async () => ({ data: { user: currentTestUser() }, error: null }),
        getClaims: async () => ({ data: null, error: { message: "sin JWKS" } }),
      },
    }),
  };
});

/** Revisión A2: el export es server-only con firma `(actor, opts)`; la ruta le pasa su actor. */
const exportPatientsCsv = async (opts?: Parameters<typeof exportPatientsCsvFor>[1]) =>
  exportPatientsCsvFor(await getActor(), opts);

const RUN = process.env.INTEGRATION === "1";

/**
 * CT-K1: co-titular de `t` (Profesional + `grantCoOwner`, M23). Con `grantBilling` en `true` a propósito: un dato viejo
 * (era Profesional con «Planes y pagos» antes de ser co-titular) que el corte de `capabilitiesForMember` tiene que
 * ignorar (contrato (d): nunca `account.billing`).
 */
async function addCoOwner(db: PrismaClient, t: EphemeralTenant): Promise<{ userId: string; practitionerId: string }> {
  const co = await addPractitioner(db, t, "PRACTITIONER");
  await db.membership.update({
    where: { userId_tenantId: { userId: co.userId, tenantId: t.tenantId } },
    data: { grantCoOwner: true, grantBilling: true },
  });
  return co;
}

type Ctx = {
  A: EphemeralTenant;
  B: EphemeralTenant;
  patA: string;
  patB: string;
  bookingB: string;
  fileB: string;
  programB: string;
  programBUpdatedAt: string;
  sessionB: string;
};
type Row = {
  name: string;
  /** Sesión que la tiene que dar vuelta; ausente = hoy ya rechaza. */
  failsUntil?: string;
  act: (c: Ctx) => Promise<{ ok: boolean }>;
  /** Cuenta filas que NO deberían haber cambiado/aparecido. */
  untouched: (c: Ctx, db: PrismaClient) => Promise<unknown>;
};

const when = (d: string) => new Date(localToARIso(`${d}T10:00:00`)).toISOString();

/**
 * P3-S27a: las filas del alta y la edición de planes pasaron de las puertas
 * viejas de `lib/programs.ts` (retiradas) a `createPlan` / `updatePlanDetails`.
 * `createPlan` sin preview lleva un `stateToken` inventado: si el gate NO
 * cortara, el commit devolvería `stale-preview`, que también es `ok: false`.
 * `gateCut` hace fallar ese caso para que el verde sea del gate y no del token.
 */
function planDraft(t: EphemeralTenant, patientId: string, title: string): PlanCreateInput {
  return {
    idempotencyKey: randomUUID(),
    patientId,
    discipline: "KINESIOLOGY",
    practitionerId: t.practitionerId,
    serviceId: t.serviceId,
    locationId: null,
    title,
    schedule: { v: 1, frequency: "weekly", slots: [{ dow: 1, startMin: 600 }] },
    startDayKey: "2030-01-07",
    totalSessions: 2,
    pricing: null,
    rows: [],
    stateToken: "sin-preview",
  };
}
async function gateCut(r: Promise<{ ok: boolean; kind?: string }>): Promise<{ ok: boolean }> {
  const out = await r;
  if (!out.ok && out.kind === "stale-preview") throw new Error("stale-preview: el gate no cortó antes del motor");
  return out;
}

/** FormData con un PDF chico (el gate tiene que cortar antes del storage). */
function pdfForm(name: string): FormData {
  const fd = new FormData();
  fd.set("file", new File([new Uint8Array([37, 80, 68, 70])], name, { type: "application/pdf" }));
  fd.set("category", "REPORT");
  return fd;
}

/**
 * Fixture de HC de un paciente: un plan con una sesión, un archivo (stub, sin
 * storage) y un evento de audit sobre el paciente. Se crea con el owner client.
 */
async function seedHc(db: PrismaClient, t: EphemeralTenant, patientId: string) {
  const program = await db.treatmentProgram.create({
    data: {
      tenantId: t.tenantId,
      patientId,
      title: "Lumbalgia crónica",
      totalSessions: 4,
      startDate: new Date(when("2027-08-01")),
      sessions: {
        create: [
          { practitionerId: t.practitionerId, index: 1, scheduledFor: new Date(when("2027-08-01")) },
          { practitionerId: t.practitionerId, index: 2, scheduledFor: new Date(when("2027-08-04")) },
        ],
      },
    },
    include: { sessions: true },
  });
  const file = await db.patientFile.create({
    data: {
      tenantId: t.tenantId,
      patientId,
      name: "resonancia.pdf",
      mime: "application/pdf",
      sizeBytes: 4,
      storageKey: `stub:${randomUUID()}`,
      category: "REPORT",
    },
  });
  await db.auditEvent.create({
    data: { tenantId: t.tenantId, action: "patient.update", entity: "Patient", entityId: patientId },
  });
  return {
    programId: program.id,
    programUpdatedAt: program.updatedAt.toISOString(),
    sessionId: program.sessions[0].id,
    fileId: file.id,
  };
}

const ROWS: Row[] = [
  {
    name: "createBooking con paciente de B",
    act: (c) =>
      createBooking({ patientId: c.patB, serviceId: c.A.serviceId, practitionerId: c.A.practitionerId, scheduledFor: when("2027-09-01"), idempotencyKey: randomUUID() }),
    untouched: (c, db) => db.booking.count({ where: { patientId: c.patB, tenantId: c.A.tenantId } }),
  },
  {
    name: "createBookingsBatch con paciente de B",
    act: (c) =>
      createBookingsBatch({ patientId: c.patB, serviceId: c.A.serviceId, practitionerId: c.A.practitionerId, scheduledFor: when("2027-09-02"), count: 1, idempotencyKey: randomUUID() }),
    untouched: (c, db) => db.booking.count({ where: { patientId: c.patB, tenantId: c.A.tenantId } }),
  },
  {
    name: "createBooking con profesional de B",
    act: (c) =>
      createBooking({ patientId: c.patA, serviceId: c.A.serviceId, practitionerId: c.B.practitionerId, scheduledFor: when("2027-09-03"), idempotencyKey: randomUUID() }),
    untouched: (c, db) => db.booking.count({ where: { practitionerId: c.B.practitionerId, tenantId: c.A.tenantId } }),
  },
  {
    name: "createBooking con servicio de B",
    act: (c) =>
      createBooking({ patientId: c.patA, serviceId: c.B.serviceId, practitionerId: c.A.practitionerId, scheduledFor: when("2027-09-04"), idempotencyKey: randomUUID() }),
    untouched: (c, db) => db.booking.count({ where: { serviceId: c.B.serviceId, tenantId: c.A.tenantId } }),
  },
  {
    name: "updateBooking de un turno de B",
    act: (c) => updateBooking({ id: c.bookingB, notes: "pisado por A" }),
    untouched: (c, db) => db.booking.count({ where: { id: c.bookingB, notes: "pisado por A" } }),
  },
  {
    name: "setBookingStatus de un turno de B",
    act: (c) => setBookingStatus(c.bookingB, "CANCELLED"),
    untouched: (c, db) => db.booking.count({ where: { id: c.bookingB, status: "CANCELLED" } }),
  },
  {
    name: "deleteBooking de un turno de B",
    act: (c) => archiveBooking(c.bookingB),
    untouched: async (c, db) => ((await db.booking.count({ where: { id: c.bookingB } })) === 1 ? 0 : 1),
  },
  {
    name: "updatePatient de un paciente de B",
    act: (c) => updatePatient({ id: c.patB, notes: "pisado por A" }),
    untouched: (c, db) => db.patient.count({ where: { id: c.patB, notes: "pisado por A" } }),
  },
  {
    name: "setPatientCoverage de un paciente de B",
    act: (c) => setPatientCoverage({ patientId: c.patB, insurerName: "Colada" }),
    untouched: (c, db) => db.coverage.count({ where: { patientId: c.patB, insurer: "Colada" } }),
  },
  // ── A2b-S-vis: archivos y mutaciones de HC ──
  {
    name: "uploadPatientFile a un paciente de B",
    act: (c) => uploadPatientFile(c.patB, pdfForm("colado-a.pdf")),
    untouched: (c, db) => db.patientFile.count({ where: { patientId: c.patB, name: "colado-a.pdf" } }),
  },
  {
    name: "deletePatientFile de un archivo de B",
    act: (c) => archivePatientFile(c.fileB),
    untouched: async (c, db) => ((await db.patientFile.count({ where: { id: c.fileB, archivedAt: null } })) === 1 ? 0 : 1), // BC4: un archivado indebido también cuenta (ARC-FILE-H4)
  },
  {
    name: "getDownloadUrl de un archivo de B",
    act: (c) => getDownloadUrl(c.fileB),
    untouched: (c, db) => db.auditEvent.count({ where: { action: "patientFile.download", entityId: c.fileB } }),
  },
  {
    name: "setPatientDiagnosis de un paciente de B",
    act: (c) => setPatientDiagnosis(c.patB, "Pisado por A", "x"),
    untouched: (c, db) => db.patient.count({ where: { id: c.patB, diagnosisTitle: "Pisado por A" } }),
  },
  {
    name: "createPlan para un paciente de B",
    act: (c) => gateCut(createPlan(planDraft(c.A, c.patB, "Colado por A"))),
    untouched: (c, db) => db.treatmentProgram.count({ where: { patientId: c.patB, title: "Colado por A" } }),
  },
  {
    name: "updatePlanDetails de un plan de B",
    act: (c) => updatePlanDetails({ programId: c.programB, expectedUpdatedAt: c.programBUpdatedAt, title: "Pisado por A" }),
    untouched: (c, db) => db.treatmentProgram.count({ where: { id: c.programB, title: "Pisado por A" } }),
  },
  {
    name: "setProgramStatus de un plan de B",
    act: (c) => setProgramStatus({ id: c.programB, status: "CANCELLED" }),
    untouched: (c, db) => db.treatmentProgram.count({ where: { id: c.programB, status: "CANCELLED" } }),
  },
  {
    name: "deleteSession de una sesión de B",
    act: (c) => deleteSession(c.sessionB),
    untouched: async (c, db) => ((await db.session.count({ where: { id: c.sessionB } })) === 1 ? 0 : 1),
  },
  {
    name: "deleteProgram de un plan de B",
    act: (c) => deleteProgram(c.programB),
    untouched: async (c, db) => ((await db.treatmentProgram.count({ where: { id: c.programB } })) === 1 ? 0 : 1),
  },
  {
    name: "setPatientArchived de un paciente de B",
    act: (c) => setPatientArchived({ id: c.patB, archived: true }),
    untouched: (c, db) => db.patient.count({ where: { id: c.patB, archivedAt: { not: null } } }),
  },
  {
    name: "bulkArchivePatients con un paciente de B",
    act: (c) => bulkArchivePatients({ ids: [c.patA, c.patB], archived: true }),
    untouched: (c, db) => db.patient.count({ where: { id: { in: [c.patA, c.patB] }, archivedAt: { not: null } } }),
  },
];

/**
 * P0-S07sb (Planes E1): columna ASSISTANT. La Secretaria tiene
 * `agenda.operateAll`, que NO mira el nivel de acceso: si un write-path
 * dependiera de él para cortar un id ajeno (`patientAccessFor` da "none"),
 * la Secretaria lo saltearía. Por eso la misma matriz corre también con un
 * ASSISTANT del tenant A.
 */
for (const who of ["OWNER", "ASSISTANT", "CO_OWNER"] as const) describe.skipIf(!RUN)(
  who === "OWNER"
    ? "autorización cross-tenant (actor de A con ids de B)"
    : who === "ASSISTANT"
      ? "autorización cross-tenant (actor de A con ids de B) · ASSISTANT (P0-S07sb)"
      : "autorización cross-tenant (actor de A con ids de B) · CO-TITULAR (CT-K1)",
  () => {
  let db: PrismaClient;
  const ctx = {} as Ctx;

  beforeAll(async () => {
    db = ownerClient();
    ctx.A = await createEphemeralTenant(db);
    ctx.B = await createEphemeralTenant(db);
    ctx.patA = await addPatient(db, ctx.A);
    ctx.patB = await addPatient(db, ctx.B);
    const bk = await db.booking.create({
      data: {
        tenantId: ctx.B.tenantId,
        patientId: ctx.patB,
        practitionerId: ctx.B.practitionerId,
        serviceId: ctx.B.serviceId,
        scheduledFor: new Date(when("2027-09-10")),
        durationMin: 45,
        status: "CONFIRMED",
        idempotencyKey: randomUUID(),
      },
    });
    ctx.bookingB = bk.id;
    const hcB = await seedHc(db, ctx.B, ctx.patB);
    ctx.fileB = hcB.fileId;
    ctx.programB = hcB.programId;
    ctx.programBUpdatedAt = hcB.programUpdatedAt;
    ctx.sessionB = hcB.sessionId;
    // CT-K1: el co-titular trae `agenda.operateAll`, `billing.*` y `tenant.sensitive` (lo del Titular): la misma
    // matriz tiene que cortar los ids de B por `tenantId`, no por el rol.
    asUser(
      who === "OWNER"
        ? ctx.A.userId
        : who === "ASSISTANT"
          ? (await addPractitioner(db, ctx.A, "ASSISTANT")).userId
          : (await addCoOwner(db, ctx.A)).userId
    );
  });

  afterAll(async () => {
    await ctx.A?.cleanup();
    await ctx.B?.cleanup();
    await db?.$disconnect();
  });

  for (const row of ROWS) {
    const title = row.failsUntil ? `[${row.failsUntil}] ${row.name} → rechaza sin escribir` : `${row.name} → rechaza sin escribir`;
    (row.failsUntil ? it.fails : it)(title, async () => {
      const r = await row.act(ctx);
      expect(r.ok).toBe(false);
      expect(await row.untouched(ctx, db)).toBe(0);
    });
  }

  // ── A2b-S-vis: lecturas de HC con ids de B → vacío ──
  it("listPatientFiles de un paciente de B → []", async () => {
    expect(await listPatientFiles(ctx.patB)).toEqual([]);
  });

  it("getPatientActivity de un paciente de B → []", async () => {
    expect(await getPatientActivity(ctx.patB)).toEqual([]);
  });

  it("exportPatientsCsv con ids de B → no los incluye", async () => {
    const csv = await exportPatientsCsv({ ids: [ctx.patB] });
    expect(csv).not.toContain(ctx.patB);
    expect(csv.trim().split("\n")).toHaveLength(1); // solo el header
  });
  }
);

/**
 * A2b-S-vis — acceso BÁSICO en el mismo tenant (decisión del dueño 30-sep:
 * "acceso básico = solo ver"). Un PRACTITIONER sin asignación ni share sobre
 * el paciente no puede leer ni tocar su HC. El control positivo (el asignado
 * sí puede) vive en tests/integration/visibility.test.ts.
 */
type BasicCtx = {
  T: EphemeralTenant;
  basicUserId: string;
  pat: string;
  fileId: string;
  programId: string;
  programUpdatedAt: string;
  sessionId: string;
};
type BasicRow = {
  name: string;
  act: (c: BasicCtx) => Promise<{ ok: boolean }>;
  untouched: (c: BasicCtx, db: PrismaClient) => Promise<unknown>;
  /**
   * HF-ARC (29-nov): la fila vale solo para el profesional en básico. Archivar un paciente pasó a `canArchivePatient`
   * (`full`, o `admin` con `patients.editAdmin`): la Secretaría SÍ archiva (lo fija `[HF-ARC2/3]` en hf-arc.test.ts) y
   * Facturación no (`[HF-ARC4]`).
   */
  basicOnly?: true;
};

const BASIC_ROWS: BasicRow[] = [
  {
    name: "uploadPatientFile",
    act: (c) => uploadPatientFile(c.pat, pdfForm("colado-basico.pdf")),
    untouched: (c, db) => db.patientFile.count({ where: { patientId: c.pat, name: "colado-basico.pdf" } }),
  },
  {
    name: "deletePatientFile",
    act: (c) => archivePatientFile(c.fileId),
    untouched: async (c, db) => ((await db.patientFile.count({ where: { id: c.fileId, archivedAt: null } })) === 1 ? 0 : 1), // BC4: un archivado indebido también cuenta (ARC-FILE-H4)
  },
  {
    name: "getDownloadUrl (sin audit de descarga)",
    act: (c) => getDownloadUrl(c.fileId),
    untouched: (c, db) => db.auditEvent.count({ where: { action: "patientFile.download", entityId: c.fileId } }),
  },
  {
    name: "setPatientDiagnosis",
    act: (c) => setPatientDiagnosis(c.pat, "Pisado por básico", "x"),
    untouched: (c, db) => db.patient.count({ where: { id: c.pat, diagnosisTitle: "Pisado por básico" } }),
  },
  {
    name: "createPlan",
    act: (c) => gateCut(createPlan(planDraft(c.T, c.pat, "Colado por básico"))),
    untouched: (c, db) => db.treatmentProgram.count({ where: { patientId: c.pat, title: "Colado por básico" } }),
  },
  {
    name: "updatePlanDetails",
    act: (c) => updatePlanDetails({ programId: c.programId, expectedUpdatedAt: c.programUpdatedAt, title: "Pisado por básico" }),
    untouched: (c, db) => db.treatmentProgram.count({ where: { id: c.programId, title: "Pisado por básico" } }),
  },
  {
    name: "setProgramStatus",
    act: (c) => setProgramStatus({ id: c.programId, status: "CANCELLED" }),
    untouched: (c, db) => db.treatmentProgram.count({ where: { id: c.programId, status: "CANCELLED" } }),
  },
  {
    name: "deleteSession",
    act: (c) => deleteSession(c.sessionId),
    untouched: async (c, db) => ((await db.session.count({ where: { id: c.sessionId } })) === 1 ? 0 : 1),
  },
  {
    name: "deleteProgram",
    act: (c) => deleteProgram(c.programId),
    untouched: async (c, db) => ((await db.treatmentProgram.count({ where: { id: c.programId } })) === 1 ? 0 : 1),
  },
  {
    name: "setPatientArchived",
    act: (c) => setPatientArchived({ id: c.pat, archived: true }),
    untouched: (c, db) => db.patient.count({ where: { id: c.pat, archivedAt: { not: null } } }),
    basicOnly: true,
  },
  {
    name: "bulkArchivePatients",
    act: (c) => bulkArchivePatients({ ids: [c.pat], archived: true }),
    untouched: (c, db) => db.patient.count({ where: { id: c.pat, archivedAt: { not: null } } }),
    basicOnly: true,
  },
];

/**
 * P0-S07sb: la misma matriz de HC con la Secretaria (ASSISTANT, nivel `admin`
 * de PD-13). Opera turnos (`agenda.operateAll`) pero no toca nada clínico:
 * archivos, diagnóstico, EVA, planes y sesiones siguen rechazados, igual que
 * para un profesional en básico.
 */
for (const who of ["PRACTITIONER", "ASSISTANT"] as const) describe.skipIf(!RUN)(
  who === "PRACTITIONER"
    ? "autorización por acceso básico (mismo tenant, sin asignación ni share)"
    : "autorización por nivel admin (mismo tenant) · ASSISTANT (P0-S07sb)",
  () => {
  let db: PrismaClient;
  const ctx = {} as BasicCtx;

  beforeAll(async () => {
    db = ownerClient();
    ctx.T = await createEphemeralTenant(db);
    const kine = await addPractitioner(db, ctx.T, who);
    ctx.basicUserId = kine.userId;
    // Asignado al OWNER: el segundo profesional queda con acceso "basic".
    ctx.pat = await addPatient(db, ctx.T, {
      email: "privado@test.local",
      phone: "1155554444",
      assignedPractitionerId: ctx.T.practitionerId,
    });
    await db.patient.update({ where: { id: ctx.pat }, data: { diagnosisTitle: "Original" } });
    const hc = await seedHc(db, ctx.T, ctx.pat);
    ctx.fileId = hc.fileId;
    ctx.programId = hc.programId;
    ctx.programUpdatedAt = hc.programUpdatedAt;
    ctx.sessionId = hc.sessionId;
    asUser(ctx.basicUserId);
  });

  afterAll(async () => {
    await ctx.T?.cleanup();
    await db?.$disconnect();
  });

  for (const row of BASIC_ROWS.filter((r) => who === "PRACTITIONER" || !r.basicOnly)) {
    it(`${row.name} de un paciente con acceso básico → rechaza sin escribir`, async () => {
      const r = await row.act(ctx);
      expect(r.ok).toBe(false);
      expect(await row.untouched(ctx, db)).toBe(0);
    });
  }

  it("listPatientFiles con acceso básico → []", async () => {
    expect(await listPatientFiles(ctx.pat)).toEqual([]);
  });

  it("getPatientActivity con acceso básico → []", async () => {
    expect(await getPatientActivity(ctx.pat)).toEqual([]);
  });

  // `admin` (PD-13) SÍ ve el contacto: la parte de email/teléfono es solo de básico.
  (who === "PRACTITIONER" ? it : it.skip)("exportPatientsCsv con acceso básico → la fila sale sin email ni teléfono", async () => {
    const csv = await exportPatientsCsv({ ids: [ctx.pat] });
    const lines = csv.trim().split("\n");
    expect(lines).toHaveLength(2);
    expect(lines[1]).toContain(ctx.pat);
    expect(csv).not.toContain("privado@test.local");
    expect(csv).not.toContain("1155554444");
    expect(csv).not.toContain("Lumbalgia");
  });
  }
);

// ═══════════════════════════════════════════════════════════════════════════════════════════════════════════════
// ES4-S26b · matriz de autorización del staff (brief ES4 §5)
//
// Columnas: X-tenant (Titular de OTRO consultorio con ids de K) · OWNER Kine · PRACTITIONER en acceso básico ·
// ASSISTANT (Secretaria) · ASSISTANT_CFG (Secretaria con «Configuración») · BILLING · ADMIN (Administrador/a de hoy: no
// atiende, con «Configuración» y «Planes y pagos», T3c-1i) · PRO_CFG (Profesional con «Configuración», decisión 4 del
// 19-oct) · OWNER de un consultorio GENERAL (sobre lo suyo) · SUPPORT (superadmin con una sesión REAL de `startSupport`
// sobre K). Cada celda llama al símbolo real que corre en prod con el `getActor()` real. Las columnas nuevas de T3 solo
// llevan celda en las filas donde el rol cambia algo (cobros, pacientes, lo delicado de Configuración, portal, HC).
//
// Regla de la sesión (brief §5): se afirma lo que hace el código HOY. Si eso contradice PD-13 o C-PL, la celda va
// con `it.fails("[ES4-S26b] …")` y es un hallazgo (no se arregla en una sesión de tests). Si solo difiere del brief
// (el brief simplificó o quedó viejo) se afirma el código y la diferencia queda anotada en `note`.
//
// Anti-falso-verde: cada ✅ afirma el EFECTO (la fila cambió) y cada ⛔/RO afirma `ok:false` + la fila intacta; así
// una celda «rechaza» no puede pasar porque la action no hizo nada por otro motivo. Fixture nueva por celda: ningún
// rechazo depende de lo que dejó la celda anterior.
// ═══════════════════════════════════════════════════════════════════════════════════════════════════════════════

type Col = "XT" | "OWNER" | "BASIC" | "ASSISTANT" | "ASSISTANT_CFG" | "BILLING" | "ADMIN" | "PRO_CFG" | "CO_OWNER" | "GENERAL" | "SUPPORT";
const COLS: readonly Col[] = ["XT", "OWNER", "BASIC", "ASSISTANT", "ASSISTANT_CFG", "BILLING", "ADMIN", "PRO_CFG", "CO_OWNER", "GENERAL", "SUPPORT"];
/**
 * ok = ✅ (escribe / ve) · deny = ⛔ sin escribir / sin ver · ro = solo lectura de soporte (`ok:false`, intacto) ·
 * isolated = action sin ids de entrada: el actor de otro consultorio opera el SUYO, y K queda intacto.
 */
type Exp = "ok" | "deny" | "ro" | "isolated";
/**
 * `bookingDataAccess` (INT-W2): fija la ampliación por turno de C-HCR1 para ESA celda. Desde que
 * `HCR_BOOKING_DATA_ACCESS` está prendida, el BASIC con un turno PROPIO del paciente pasa a `full` (datos); las celdas que
 * definen «BASIC = acceso básico» sobre su propio turno la fijan apagada, y `[HCR-V-INT-W2]` prueba lo prendido.
 */
type Cell = { exp: Exp; fails?: string; note?: string; bookingDataAccess?: boolean };
type Cells = Partial<Record<Col, Exp | Cell>>;

/** Lo que una celda tiene a mano. `host` = el consultorio dueño de la fixture (K, o G en la columna GENERAL). */
type Fx = {
  host: EphemeralTenant;
  col: Col;
  patientId: string;
  /** Profesional del turno de la fixture (en BASIC, el propio: «✅ propios»). */
  practitionerId: string;
  [k: string]: unknown;
};

type WriteRow = {
  kind: "write";
  name: string;
  cells: Cells;
  setup?: (fx: Fx) => Promise<void>;
  act: (fx: Fx) => Promise<{ ok: boolean }>;
  /** ¿Se produjo el efecto en la fila de `host`? (✅ → true; ⛔/RO/isolated → false). */
  effect: (fx: Fx, db: PrismaClient) => Promise<boolean>;
};
type ReadRow = {
  kind: "read";
  name: string;
  cells: Cells;
  setup?: (fx: Fx) => Promise<void>;
  /** ¿El actor vio el dato de `host`? (✅ → true; ∅/⛔ → false). */
  seen: (fx: Fx) => Promise<boolean>;
};
type MatrixRow = WriteRow | ReadRow;

/** Los rechazos que algunas actions TIRAN en vez de devolver `{ok:false}` (getBillingOverview, requireTenantAdmin). Otro error se propaga. */
async function settle<T extends { ok: boolean }>(p: Promise<T>): Promise<{ ok: boolean }> {
  try {
    return await p;
  } catch (e) {
    if (e instanceof ForbiddenError || e instanceof ReadOnlyModeError) return { ok: false };
    throw e;
  }
}
/** MPS-3a: `SAAS_BILLING_MODE` solo alrededor de la action (lo lee `saasBillingMode()` en vivo). */
async function withSaasMode<T>(mode: "manual" | "mp", fn: () => Promise<T>): Promise<T> {
  const prev = process.env.SAAS_BILLING_MODE;
  process.env.SAAS_BILLING_MODE = mode;
  try {
    return await fn();
  } finally {
    if (prev === undefined) delete process.env.SAAS_BILLING_MODE;
    else process.env.SAAS_BILLING_MODE = prev;
  }
}
async function resolves(p: Promise<unknown>): Promise<boolean> {
  try {
    await p;
    return true;
  } catch (e) {
    if (e instanceof ForbiddenError || e instanceof ReadOnlyModeError) return false;
    throw e;
  }
}

/** Instante único por celda (el índice paciente-instante y el de profesional no interfieren con lo que se mide). */
let s26bSlot = 0;
const s26bAt = () => new Date(Date.parse("2031-03-03T13:00:00.000Z") + ++s26bSlot * 3 * 3_600_000);
/** Avisos de agenda confirmados (fuera de franja, sobreturno…): la matriz mide autorización, no disponibilidad. */
const FORCE = { allowOverbooking: true, allowPatientOverlap: true, allowOutOfHours: true, allowBlocked: true, allowSamePatientDay: true } as const;
const LUN_10 = { v: 1 as const, frequency: "weekly" as const, slots: [{ dow: 1 as const, startMin: 600 }] };
const allNone = (p: PlanPreview): PlanRowResolution[] => p.rows.map((r) => ({ index: r.index, kind: "none" }));
function acceptDefaultsS26b(p: PlanPreview): PlanRowResolution[] {
  return p.rows.map((r) =>
    r.defaultResolution === "move"
      ? { index: r.index, kind: "move", at: r.suggestion }
      : r.defaultResolution === "adopt"
        ? { index: r.index, kind: "adopt", bookingId: r.flags.duplicate!.bookingId, expectedUpdatedAt: r.flags.duplicate!.updatedAt }
        : { index: r.index, kind: r.defaultResolution }
  ) as PlanRowResolution[];
}

describe.skipIf(!RUN)("ES4-S26b · matriz de autorización del staff (brief §5)", () => {
  let db: PrismaClient;
  /** Kine CONSULTORIO: planes, evoluciones, ejercicios globales, sala de espera. */
  let K: EphemeralTenant;
  /** Otro consultorio Kine (columna X-tenant). */
  let Other: EphemeralTenant;
  /** Consultorio GENERAL (sin planes, diagnóstico, evaluaciones ni ejercicios). */
  let G: EphemeralTenant;
  /** Consultorio «casa» del superadmin de soporte. */
  let H: EphemeralTenant;
  let basic: { userId: string; practitionerId: string };
  let assistant: { userId: string; practitionerId: string };
  let billing: { userId: string; practitionerId: string };
  /** T3c-1i: Administrador/a de hoy (sin `Practitioner`, no atiende) con «Configuración» y «Planes y pagos». */
  let admin: { userId: string };
  /** T3c-1i: Secretaria con «Configuración» (sin lo delicado: corte de staff) y Profesional con «Configuración» (con). */
  let assistantCfg: { userId: string };
  let proCfg: { userId: string; practitionerId: string };
  /** CT-K1: co-titular de K (Profesional + `grantCoOwner`, con un `grantBilling` viejo en la fila). */
  let coOwner: { userId: string; practitionerId: string };
  /** Superadmin de las sesiones de soporte que la fila `endSupportAccessForTenant` termina (no el de la columna SUPPORT). */
  let fxSuperadminId = "";
  let supportCookie = "";
  let globalExerciseId = "";
  const portalUsers: string[] = [];

  /** Cambia el actor de la celda; SUPPORT = el superadmin H con la cookie de la sesión de soporte sobre K. */
  function become(col: Col) {
    cookies().delete(SUPPORT_COOKIE);
    const who: Record<Col, string> = {
      XT: Other.userId,
      OWNER: K.userId,
      BASIC: basic.userId,
      ASSISTANT: assistant.userId,
      ASSISTANT_CFG: assistantCfg.userId,
      BILLING: billing.userId,
      ADMIN: admin.userId,
      PRO_CFG: proCfg.userId,
      CO_OWNER: coOwner.userId,
      GENERAL: G.userId,
      SUPPORT: H.userId,
    };
    asUser(who[col]);
    if (col === "SUPPORT") cookies().set(SUPPORT_COOKIE, supportCookie);
  }

  /** Fixture base: un paciente del consultorio dueño, asignado al Titular (BASIC queda en acceso básico). */
  async function baseFx(col: Col): Promise<Fx> {
    const host = col === "GENERAL" ? G : K;
    const patientId = await addPatient(db, host, { email: `s26b-${uniqueSuffix()}@test.local` });
    const practitionerId = col === "BASIC" ? basic.practitionerId : host.practitionerId;
    return { host, col, patientId, practitionerId };
  }

  /** Turno de la fixture (insert directo, sin pasar por la action bajo test). */
  async function fxBooking(fx: Fx, over: { scheduledFor?: Date; title?: string } = {}) {
    const b = await db.booking.create({
      data: {
        tenantId: fx.host.tenantId,
        patientId: fx.patientId,
        practitionerId: fx.practitionerId,
        serviceId: fx.host.serviceId,
        scheduledFor: over.scheduledFor ?? s26bAt(),
        durationMin: 45,
        status: "CONFIRMED",
        idempotencyKey: randomUUID(),
        title: over.title,
      },
    });
    fx.bookingId = b.id;
    fx.bookingUpdatedAt = b.updatedAt.toISOString();
  }

  /** Plan M1 por insert (plan-factory): sirve para gates que cortan antes del motor. */
  async function fxPlan(fx: Fx) {
    const p = await insertPlan(db, fx.host, { patientId: fx.patientId, sessions: 2 });
    fx.programId = p.programId;
    fx.sessionIds = p.sessionIds;
    fx.programUpdatedAt = (await db.treatmentProgram.findUniqueOrThrow({ where: { id: p.programId } })).updatedAt.toISOString();
  }

  /** Evolución sembrada con la action real por el Titular del consultorio dueño (después la celda cambia de actor). */
  async function fxNote(fx: Fx, body: string) {
    asUser(fx.host.userId);
    cookies().delete(SUPPORT_COOKIE);
    const r = await createClinicalNote({ patientId: fx.patientId, body, idempotencyKey: randomUUID() });
    if (!r.ok) throw new Error(`fixture createClinicalNote: ${r.error}`);
    fx.noteId = r.data.note.id;
    fx.noteRevision = r.data.note.revision;
  }

  /**
   * [FC-1e] Documento compartido vivo (insert directo de nota raíz + PatientDocument: acá se mide la puerta del portal,
   * no la action de compartir). El snapshot lleva un centinela que no puede salir por la ruta.
   */
  async function fxSharedDocument(fx: Fx) {
    const sha = (v: string) => createHash("sha256").update(v).digest("hex");
    const note = await db.clinicalNote.create({
      data: {
        tenantId: fx.host.tenantId,
        patientId: fx.patientId,
        kind: "EVOLUTION",
        body: "S26b nota de origen",
        occurredAt: new Date(Date.now() - 86_400_000),
        authorUserId: fx.host.userId,
        authorPractitionerId: fx.host.practitionerId,
        authorName: "Titular",
        idempotencyKey: randomUUID(),
      },
      select: { id: true },
    });
    const snapshot = { v: 1, content: { fichas: [], centinela: "S26b documento compartido" }, meta: { purpose: "shared" } };
    const doc = await db.patientDocument.create({
      data: {
        tenantId: fx.host.tenantId,
        patientId: fx.patientId,
        noteId: note.id,
        noteRevision: 1,
        sourceDigest: sha(`src-${note.id}`),
        title: "Ficha compartida S26b",
        occurredAt: new Date(Date.now() - 86_400_000),
        snapshot,
        snapshotSha256: sha(JSON.stringify(snapshot)),
        pdfStorageKey: `stub:${note.id}`,
        pdfSha256: sha(`pdf-${note.id}`),
        pdfSizeBytes: 1000,
        sharedByUserId: fx.host.userId,
        sharedByPractitionerId: fx.host.practitionerId,
        sharedAt: new Date(),
        idempotencyKey: randomUUID(),
      },
      select: { id: true },
    });
    fx.documentId = doc.id;
  }

  /**
   * [FC-1e] Llama a la ruta REAL del PDF del portal como el usuario de la celda, con la ficha de la fixture vinculada
   * a su cuenta (Patient es único por (tenantId, userId): se desvincula la anterior). ✅ = 200; ⛔ tiene que ser 404
   * sin audit de descarga. `import()` dinámico: sin la ruta (antes de FC-2h) la celda falla, no el archivo.
   */
  async function portalPdfSeenByCurrentUser(fx: Fx): Promise<boolean> {
    const me = currentTestUser();
    if (!me) throw new Error("la celda no tiene usuario");
    await db.patient.updateMany({ where: { tenantId: fx.host.tenantId, userId: me.id }, data: { userId: null } });
    await db.patient.update({ where: { id: fx.patientId }, data: { userId: me.id } });
    const spec = "@/app/(portal)/portal/c/[slug]/documentos/[id]/pdf/route";
    const { GET } = (await import(/* @vite-ignore */ spec)) as {
      GET: (req: Request, ctx: { params: { slug: string; id: string } }) => Promise<Response>;
    };
    const id = fx.documentId as string;
    __rateLimitInternals.reset();
    const res = await GET(
      new Request(`http://localhost/portal/c/${fx.host.slug}/documentos/${id}/pdf`, { headers: { "user-agent": "S26b" } }),
      { params: { slug: fx.host.slug, id } }
    );
    if (res.status === 200) return true;
    expect(res.status).toBe(404);
    expect(await res.text()).not.toContain("S26b documento compartido");
    expect(await db.auditEvent.count({ where: { action: "patientDocument.download", entityId: id } })).toBe(0);
    return false;
  }

  const tenantRow = (id: string) => db.tenant.findUniqueOrThrow({ where: { id } });

  // ── [TP-K3] Fixtures de cobros online (T5). Todo contra el MP FALSO local: nunca MP real ni sandbox (regla de T5).

  /** La red de MP es el fake SOLO alrededor de la action, sin vaciar los tokens que emitió `connectFakeAccount`. */
  async function withFakeMp<T>(fn: () => Promise<T>): Promise<T> {
    const fake = installFakeMp({ reset: false });
    try {
      return await fn();
    } finally {
      fake.uninstall();
    }
  }

  /** Lo que tira una action de T5 al rechazar (en vez de devolver `ok:false`) cuenta como ⛔/∅. */
  async function settleNull<T>(p: Promise<T | null>): Promise<T | null> {
    try {
      return await p;
    } catch (e) {
      if (e instanceof ForbiddenError || e instanceof ReadOnlyModeError) return null;
      throw e;
    }
  }

  /**
   * Cuenta MP de la fixture (owner/service, como el callback). Antes desconecta la viva del mismo dueño: M18 admite una
   * sola viva por profesional y una por consultorio (índices parciales), y las celdas reusan al Titular de K.
   */
  async function fxMpAccount(fx: Fx, o: { owner: "practitioner" | "clinic"; practitionerId?: string; linksDelegated?: boolean }) {
    const practitionerId = o.owner === "clinic" ? null : (o.practitionerId ?? fx.practitionerId);
    await db.mpAccount.updateMany({
      where: { tenantId: fx.host.tenantId, practitionerId, status: { not: "DISCONNECTED" } },
      data: { status: "DISCONNECTED", disconnectedAt: new Date(), disconnectedByUserId: "test-k3", linksDelegated: false },
    });
    const acc = await connectFakeAccount(db, fx.host, {
      kind: o.owner === "clinic" ? "CLINIC" : "PRACTITIONER",
      practitionerId: practitionerId ?? undefined,
      linksDelegated: o.linksDelegated ?? false,
    });
    fx.mpAccountId = acc.accountId;
  }

  /** Turno con copago de $ 20.000 y la cuenta de su profesional conectada (delegada salvo que se diga). */
  async function fxBookingWithAccount(fx: Fx, linksDelegated = true) {
    await fxBooking(fx);
    await db.booking.update({ where: { id: fx.bookingId as string }, data: { copagoCents: 2_000_000 } });
    await fxMpAccount(fx, { owner: "practitioner", linksDelegated });
  }

  /** Link de pago ACTIVE de una seña del turno (insert directo: acá se mide la puerta de anular/leer, no la de crear). */
  async function fxLiveLink(fx: Fx) {
    await fxBookingWithAccount(fx);
    const c = await db.onlineCharge.create({
      data: {
        tenantId: fx.host.tenantId,
        origin: "LINK",
        kind: "DEPOSIT",
        mpAccountId: fx.mpAccountId as string,
        practitionerId: fx.practitionerId,
        patientId: fx.patientId,
        bookingId: fx.bookingId as string,
        amountCents: 500_000,
        concept: "Seña de la sesión",
        publicToken: randomBytes(16).toString("base64url"),
        createdByUserId: fx.host.userId,
        expiresAt: new Date(Date.now() + 7 * 86_400_000),
        idempotencyKey: `link:${randomUUID()}`,
      },
      select: { id: true },
    });
    fx.chargeId = c.id;
  }

  const mpAccountRow = (fx: Fx) => db.mpAccount.findUniqueOrThrow({ where: { id: fx.mpAccountId as string } });
  /** Política de prueba: OPTIONAL con el copago (no necesita cuenta del consultorio). */
  const POLICY_K3 = { mode: "OPTIONAL", chargeKind: "COPAGO", fixedCents: null, percentBps: null, useClinicAccount: false, cancellationNote: null } as const;

  // ── [WA-S5] Fixtures de WhatsApp (T6). Todo contra el simulador de Meta local: nunca Meta real ni sandbox.

  /**
   * Celular válido en la ficha de la fixture (+ consentimiento GRANTED anclado a él salvo que se pida lo contrario) y
   * cuenta de WhatsApp ACTIVE del consultorio dueño contra el fake. El fake queda instalado hasta `withFakeWa`.
   */
  async function fxWhatsApp(fx: Fx, o: { consent?: boolean; account?: boolean } = {}) {
    const phone = `+54911${String(Math.floor(1e6 + Math.random() * 8e6)).padStart(7, "0")}9`;
    await db.patient.update({
      where: { id: fx.patientId },
      data:
        o.consent === false
          ? { phone }
          : { phone, waConsent: "GRANTED", waConsentAt: new Date(), waConsentSource: "STAFF", waConsentVersion: WA_CONSENT_VERSION, waPhoneE164: phone },
    });
    if (o.account === false) return;
    const t = fx.host.tenantId;
    await db.whatsAppMessage.deleteMany({ where: { tenantId: t } });
    await db.whatsAppTemplate.deleteMany({ where: { tenantId: t } });
    await db.whatsAppCredential.deleteMany({ where: { tenantId: t } });
    await db.whatsAppAccount.deleteMany({ where: { tenantId: t } });
    fx.waFake = installFakeGraph();
    await connectFakeWhatsApp(db, fx.host);
  }

  /** Desinstala el fake de la celda (env + fetch) pase lo que pase. */
  async function withFakeWa<T>(fx: Fx, fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } finally {
      (fx.waFake as { uninstall: () => void } | undefined)?.uninstall();
    }
  }

  const ROWS_S26B: MatrixRow[] = [
    // ─────────────────────────────────────────── Turnos ───────────────────────────────────────────
    {
      kind: "write",
      name: "Turnos · createBooking",
      cells: { XT: "deny", OWNER: "ok", BASIC: { exp: "deny", note: "E1: el profesional opera turnos con acceso full; en básico, ni en su propia agenda" }, ASSISTANT: "ok", BILLING: "deny", ADMIN: "ok", CO_OWNER: { exp: "ok", note: "lo del Titular: agenda.operateAll" }, GENERAL: "ok", SUPPORT: "ro" },
      act: (fx) => {
        fx.at = s26bAt().toISOString();
        // X-tenant: profesional y servicio propios (de Other) con el paciente de K.
        const own = fx.col === "XT" ? Other : fx.host;
        return createBooking({
          patientId: fx.patientId,
          serviceId: own.serviceId,
          practitionerId: fx.col === "XT" ? Other.practitionerId : fx.practitionerId,
          scheduledFor: fx.at as string,
          idempotencyKey: randomUUID(),
          ...FORCE,
        });
      },
      effect: async (fx, db) => (await db.booking.count({ where: { patientId: fx.patientId, scheduledFor: new Date(fx.at as string) } })) > 0,
    },
    {
      kind: "write",
      name: "Turnos · updateBooking (reprogramar)",
      cells: { XT: "deny", OWNER: "ok", BASIC: { exp: "deny", note: "E1: sin full no modifica, aunque el turno sea de su agenda; ampliación por turno apagada", bookingDataAccess: false }, ASSISTANT: "ok", BILLING: "deny", ADMIN: "ok", GENERAL: "ok", SUPPORT: "ro" },
      setup: (fx) => fxBooking(fx),
      act: (fx) => {
        fx.to = s26bAt().toISOString();
        return updateBooking({ id: fx.bookingId as string, scheduledFor: fx.to as string, expectedUpdatedAt: fx.bookingUpdatedAt as string, ...FORCE });
      },
      effect: async (fx, db) => +(await db.booking.findUniqueOrThrow({ where: { id: fx.bookingId as string } })).scheduledFor === Date.parse(fx.to as string),
    },
    {
      kind: "write",
      name: "Turnos · setBookingStatus (cancelar)",
      cells: { XT: "deny", OWNER: "ok", BASIC: { exp: "deny", note: "E1: sin full no cancela, aunque el turno sea de su agenda; ampliación por turno apagada", bookingDataAccess: false }, ASSISTANT: "ok", BILLING: "deny", ADMIN: "ok", GENERAL: "ok", SUPPORT: "ro" },
      setup: (fx) => fxBooking(fx),
      act: (fx) => setBookingStatus(fx.bookingId as string, "CANCELLED", fx.bookingUpdatedAt as string),
      effect: async (fx, db) => (await db.booking.findUniqueOrThrow({ where: { id: fx.bookingId as string } })).status === "CANCELLED",
    },
    {
      kind: "write",
      name: "Turnos · Recepción (markReceptionAction «ausente» de un turno de ayer)",
      cells: { XT: "deny", OWNER: "ok", BASIC: { exp: "ok", note: "propios: Recepción es administrativa (B4.1), sus turnos sin full" }, ASSISTANT: "ok", BILLING: "deny", ADMIN: "ok", GENERAL: "ok", SUPPORT: "ro" },
      setup: (fx) => fxBooking(fx, { scheduledFor: new Date(Date.now() - 26 * 3_600_000) }),
      act: (fx) => markReceptionAction(fx.bookingId as string, "ausente", fx.bookingUpdatedAt as string),
      effect: async (fx, db) => (await db.booking.findUniqueOrThrow({ where: { id: fx.bookingId as string } })).status === "NO_SHOW",
    },
    // ─────────────────────────────────────────── Cobros (T3, C-AS2) ───────────────────────────────────────────
    {
      kind: "write",
      name: "Cobros · setBookingCopagoPaid (efectivo)",
      // `canCollectCopago`: billing.collect (Titular, Admin, Secretaria, Facturación) cobra cualquier turno;
      // billing.collectOwn (Profesional) solo los suyos. En BASIC el turno es del propio profesional (`baseFx`).
      cells: {
        XT: "deny",
        OWNER: "ok",
        BASIC: { exp: "ok", note: "propio: billing.collectOwn" },
        ASSISTANT: { exp: "ok", note: "billing.collect (decisión 1 del 19-oct)" },
        BILLING: "ok",
        ADMIN: "ok",
        PRO_CFG: { exp: "deny", note: "turno del Titular: «Configuración» no suma billing.collect" },
        CO_OWNER: { exp: "ok", note: "billing.collect, lo del Titular" },
        GENERAL: "ok",
        SUPPORT: { exp: "deny", note: "SUPPORT_CAPS sin billing.*" },
      },
      setup: (fx) => fxBooking(fx),
      act: (fx) => setBookingCopagoPaid(fx.bookingId as string, { paid: true, method: "CASH" }, fx.bookingUpdatedAt as string),
      effect: async (fx, db) => {
        const b = await db.booking.findUniqueOrThrow({ where: { id: fx.bookingId as string } });
        return b.paymentStatus === "PAID" && b.copagoPaymentMethod === "CASH";
      },
    },
    {
      kind: "write",
      name: "Cobros · setBookingCopagoPaid de un turno ajeno",
      cells: { BASIC: { exp: "deny", note: "billing.collectOwn: solo sus turnos" } },
      setup: async (fx) => {
        fx.practitionerId = K.practitionerId;
        await fxBooking(fx);
      },
      act: (fx) => setBookingCopagoPaid(fx.bookingId as string, { paid: true, method: "CASH" }, fx.bookingUpdatedAt as string),
      effect: async (fx, db) => (await db.booking.findUniqueOrThrow({ where: { id: fx.bookingId as string } })).paymentStatus === "PAID",
    },
    {
      kind: "write",
      name: "Cobros · setBookingInsurerPaid (billing.manage)",
      cells: {
        XT: "deny",
        OWNER: "ok",
        BASIC: "deny",
        ASSISTANT: { exp: "deny", note: "la Secretaria cobra el copago, no confirma la OS" },
        BILLING: "ok",
        ADMIN: "ok",
        CO_OWNER: "ok",
        GENERAL: "ok",
        SUPPORT: { exp: "deny", note: "SUPPORT_CAPS sin billing.*" },
      },
      setup: (fx) => fxBooking(fx),
      act: (fx) => setBookingInsurerPaid(fx.bookingId as string, true, fx.bookingUpdatedAt as string),
      effect: async (fx, db) => (await db.booking.findUniqueOrThrow({ where: { id: fx.bookingId as string } })).insurerPaidAt !== null,
    },
    // ─────────────────────────────────────────── Planes ───────────────────────────────────────────
    {
      kind: "write",
      name: "Planes · agendar sesión (previewGeneratePlanBookings → generatePlanBookings)",
      cells: { XT: "deny", OWNER: "ok", BASIC: "deny", ASSISTANT: "ok", BILLING: "deny", ADMIN: "ok", GENERAL: { exp: "deny", note: "sin `planes`" }, SUPPORT: "ro" },
      setup: async (fx) => {
        if (fx.host === G) return fxPlan(fx); // GENERAL no puede crear planes: el gate de módulo corta antes del motor.
        asUser(K.userId);
        cookies().delete(SUPPORT_COOKIE);
        const input = {
          idempotencyKey: randomUUID(),
          patientId: fx.patientId,
          discipline: "KINESIOLOGY" as const,
          practitionerId: K.practitionerId,
          serviceId: K.serviceId,
          locationId: null,
          title: "Plan S26b",
          schedule: LUN_10,
          startDayKey: "2031-01-06",
          totalSessions: 2,
          pricing: null,
          rows: [],
          stateToken: "x",
        };
        const p = await previewPlan(input);
        if (!p.ok) throw new Error(`fixture previewPlan: ${p.error}`);
        const r = await createPlan({ ...input, stateToken: p.preview.stateToken, rows: allNone(p.preview) });
        if (!r.ok) throw new Error(`fixture createPlan: ${JSON.stringify(r)}`);
        fx.programId = r.programId;
      },
      act: async (fx) => {
        const p = await previewGeneratePlanBookings({ programId: fx.programId as string });
        if (!p.ok) return p;
        return generatePlanBookings({ programId: fx.programId as string, rows: acceptDefaultsS26b(p.preview), stateToken: p.preview.stateToken });
      },
      effect: async (fx, db) => (await db.booking.count({ where: { programId: fx.programId as string } })) > 0,
    },
    {
      kind: "write",
      name: "Planes · updatePlanDetails (plans.manage)",
      cells: { XT: "deny", OWNER: "ok", BASIC: "deny", ASSISTANT: "deny", BILLING: "deny", ADMIN: { exp: "deny", note: "no atiende: sin plans.manage (§20.17)" }, GENERAL: "deny", SUPPORT: "ro" },
      setup: fxPlan,
      act: (fx) => updatePlanDetails({ programId: fx.programId as string, expectedUpdatedAt: fx.programUpdatedAt as string, title: "S26b manage" }),
      effect: async (fx, db) => (await db.treatmentProgram.findUniqueOrThrow({ where: { id: fx.programId as string } })).title === "S26b manage",
    },
    {
      kind: "write",
      name: "Planes · renewPlanAuthorization (plans.authorize)",
      cells: { XT: "deny", OWNER: "ok", BASIC: "deny", ASSISTANT: "ok", BILLING: "deny", ADMIN: "ok", GENERAL: "deny", SUPPORT: "ro" },
      setup: fxPlan,
      act: (fx) => renewPlanAuthorization({ programId: fx.programId as string, expectedCurrentId: null, authorizedSessions: 5, startsOnDayKey: "2031-01-01" }),
      effect: async (fx, db) => (await db.programAuthorization.count({ where: { programId: fx.programId as string } })) > 0,
    },
    {
      kind: "read",
      name: "Planes · getPlanDetail completo",
      cells: { XT: "deny", OWNER: "ok", BASIC: "deny", ASSISTANT: "deny", BILLING: "deny", ADMIN: { exp: "deny", note: "sin clinical.read" }, GENERAL: "deny", SUPPORT: { exp: "deny", note: "soporte = proyección de la Secretaria (sin clinical.read): nunca el detalle full" } },
      setup: fxPlan,
      seen: async (fx) => {
        const r = await getPlanDetail({ programId: fx.programId as string });
        return r.ok && JSON.stringify(r.data).includes(fx.programId as string);
      },
    },
    {
      kind: "read",
      name: "Planes · getPatientPlanBalances",
      cells: { XT: "deny", OWNER: "ok", BASIC: "deny", ASSISTANT: "ok", BILLING: "ok", ADMIN: "ok", GENERAL: { exp: "deny", note: "sin `planes` → vacío" }, SUPPORT: "ok" },
      setup: fxPlan,
      seen: async (fx) => {
        const r = await getPatientPlanBalances({ patientId: fx.patientId });
        return r.ok && r.data.plans.some((p) => p.programId === fx.programId);
      },
    },
    // ─────────────────────────────────────────── Paciente ───────────────────────────────────────────
    {
      kind: "write",
      name: "Paciente · updatePatient (teléfono)",
      // T3c-1b (§23.5): la rama `admin` + `patients.editAdmin` edita contacto, DNI y nacimiento (lista cerrada). Antes
      // la fixture mandaba `notes` y la celda de la Secretaria era el it.fails de S26b; ahora lo clínico es otra fila.
      cells: {
        XT: "deny",
        OWNER: "ok",
        BASIC: "deny",
        ASSISTANT: { exp: "ok", note: "admin + patients.editAdmin (T3c-1b)" },
        BILLING: { exp: "deny", note: "sin patients.editAdmin" },
        ADMIN: "ok",
        GENERAL: "ok",
        SUPPORT: { exp: "ro", note: "SUPPORT_CAPS sin patients.editAdmin" },
      },
      // Teléfono único por celda: el chequeo de duplicados de `updatePatient` mira nombre + contacto y las fixtures se
      // llaman igual; con un número fijo, la segunda celda chocaba con la primera («Ya existe un paciente…»).
      setup: async (fx) => {
        // GA WA2 · TEL-S1: en E.164, que es como se guarda desde C-TEL-2 (el efecto compara la fila con lo mandado).
        fx.phone = `+54911${10_000_000 + Math.floor(Math.random() * 89_999_999)}`;
      },
      act: (fx) => updatePatient({ id: fx.patientId, phone: fx.phone as string }),
      effect: async (fx, db) => (await db.patient.findUniqueOrThrow({ where: { id: fx.patientId } })).phone === fx.phone,
    },
    {
      kind: "write",
      name: "Paciente · updatePatient con notas (clínico)",
      // T3c-1b: una clave clínica desde la rama `admin` → rechazo SIN escribir nada (ni el resto de los campos).
      cells: {
        ASSISTANT: { exp: "deny", note: "«Las notas y el diagnóstico los edita el profesional a cargo.»" },
        ADMIN: { exp: "deny", note: "no atiende: rama admin" },
      },
      act: (fx) => updatePatient({ id: fx.patientId, notes: "S26b admin" }),
      // BC2: las notas pasan al resumen POR AUTOR (`PatientClinicalSummary`, R-PAT): se mira la columna vieja y la nueva.
      effect: async (fx, db) =>
        (await db.patient.findUniqueOrThrow({ where: { id: fx.patientId } })).notes === "S26b admin" ||
        (await db.patientClinicalSummary.count({ where: { patientId: fx.patientId, notes: "S26b admin" } })) > 0,
    },
    {
      kind: "write",
      name: "Paciente · setPatientCoverage",
      cells: { XT: "deny", OWNER: "ok", BASIC: "deny", ASSISTANT: { exp: "ok", note: "admin + patients.editAdmin (T3c-1b)" }, BILLING: "deny", ADMIN: "ok", GENERAL: "ok", SUPPORT: "ro" },
      act: (fx) => setPatientCoverage({ patientId: fx.patientId, insurerName: "OS S26b" }),
      effect: async (fx, db) => (await db.coverage.count({ where: { patientId: fx.patientId, insurer: "OS S26b" } })) > 0,
    },
    {
      kind: "write",
      // CZ-SEC (INT-W3-H2): `setPatientShares` se borró; la fila mide el atajo que usa el panel (`shareAuthorClinicalRecord`),
      // con los mismos gates (autor, `clinicalWriteError`, destinatarios clínicos activos) y las mismas celdas.
      name: "Paciente · shareAuthorClinicalRecord (compartir la HC)",
      // T3-Z M2: compartir decide quién ve la HC: es `tenant.sensitive` (lo delicado de Configuración), no `tenant.admin`.
      // Antes la Secretaria con «Configuración» abría la HC a otro profesional; el corte de staff (T3) se la saca.
      // BC2 (C-HCR5, C-HCR10): comparten solo el autor o su custodio («Compartir mi HC con…»); el Administrador/a no
      // atiende, no es autor de nada → ⛔ (dada vuelta por R-PAT: `setPatientShares` escribe grants AUTHOR).
      // [HCR-R-PAT] PRO_CFG ✅ → ⛔: «Configuración» ya no suma nada (era `tenant.sensitive`); comparte SU HC solo quien
      // tiene DATOS `full` del paciente (`clinicalWriteError`): un grant vivo da `full` al destinatario (C-HCR1), así que
      // sin acceso no se le abre la ficha a un colega. El paciente de la fixture está a cargo del Titular.
      cells: {
        OWNER: "ok",
        ASSISTANT: "deny",
        ASSISTANT_CFG: { exp: "deny", note: "«quién ve la HC» es tenant.sensitive (T3-Z M2)" },
        ADMIN: { exp: "deny", note: "C-HCR5/C-HCR10: no es autor ni custodio (HCR-R-PAT)" },
        PRO_CFG: { exp: "deny", note: "[HCR-R-PAT] sin `full` de datos sobre el paciente no comparte su HC (C-HCR1)" },
      },
      act: (fx) => shareAuthorClinicalRecord({ patientId: fx.patientId, granteePractitionerIds: [basic.practitionerId] }),
      // BC2: `PatientShare` queda congelada desde M32 (PA-9); compartir escribe un grant AUTHOR vivo hacia el destinatario.
      effect: async (fx, db) =>
        (await db.patientShare.count({ where: { patientId: fx.patientId, practitionerId: basic.practitionerId } })) > 0 ||
        (await db.clinicalAccessGrant.count({
          where: { patientId: fx.patientId, granteePractitionerId: basic.practitionerId, scope: "AUTHOR", revokedAt: null },
        })) > 0,
    },
    {
      kind: "write",
      name: "Paciente · assignPatientToPractitioner (reasignar)",
      // T3-Z M2: reasignar cambia quién tiene la HC completa → `tenant.sensitive`, igual que compartir.
      cells: {
        OWNER: "ok",
        ASSISTANT: "deny",
        ASSISTANT_CFG: { exp: "deny", note: "«quién ve la HC» es tenant.sensitive (T3-Z M2)" },
        ADMIN: "ok",
        PRO_CFG: "ok",
        SUPPORT: { exp: "deny", note: "soporte vale como la Secretaria (memberCapabilitiesForActor)" },
      },
      act: (fx) => assignPatientToPractitioner({ patientId: fx.patientId, practitionerId: basic.practitionerId }),
      effect: async (fx, db) => (await db.patient.findUniqueOrThrow({ where: { id: fx.patientId } })).assignedPractitionerId === basic.practitionerId,
    },
    {
      kind: "write",
      name: "Paciente · setPatientDiagnosis (clínico)",
      // Hallazgo S26b `diagnostico-sin-gate-de-modulo`, cerrado en ES4 P4.Z: un GENERAL escribía el diagnóstico por RPC.
      cells: { XT: "deny", OWNER: "ok", BASIC: "deny", ASSISTANT: "deny", BILLING: "deny", ADMIN: "deny",
      GENERAL: { exp: "deny", note: "sin `diagnostico` → ok:false (P4.Z)" }, SUPPORT: "ro" },
      act: (fx) => setPatientDiagnosis(fx.patientId, "S26b dx", "x"),
      // BC2: «Mi diagnóstico» va al resumen del autor (`PatientClinicalSummary`, R-PAT): se mira la columna vieja y la nueva.
      effect: async (fx, db) =>
        (await db.patient.findUniqueOrThrow({ where: { id: fx.patientId } })).diagnosisTitle === "S26b dx" ||
        (await db.patientClinicalSummary.count({ where: { patientId: fx.patientId, diagnosisTitle: "S26b dx" } })) > 0,
    },
    {
      kind: "write",
      name: "Paciente · sendPatientPortalInvite (requiere full)",
      cells: { XT: "deny", OWNER: "ok", BASIC: "deny", ASSISTANT: "deny", BILLING: "deny", ADMIN: "deny", GENERAL: "ok", SUPPORT: "ro" },
      setup: async () => __rateLimitInternals.reset(),
      act: (fx) => sendPatientPortalInvite({ patientId: fx.patientId }),
      // El único write de la invitación es el audit (el vínculo lo hace el login): con Supabase admin nulo el mail
      // queda `failed`, pero la action responde ok y audita.
      effect: async (fx, db) => (await db.auditEvent.count({ where: { entityId: fx.patientId, action: { startsWith: "patient.portal_invite" } } })) > 0,
    },
    {
      kind: "write",
      name: "S24r · decidePatientPortalRequest (REJECT)",
      // T3c-1b (§23.5, #26): `canDecide = full || (admin && patients.editAdmin)`: Facturación ya no decide.
      cells: {
        XT: "deny",
        OWNER: "ok",
        BASIC: "deny",
        ASSISTANT: { exp: "ok", note: "admin + patients.editAdmin" },
        BILLING: { exp: "deny", note: "sin patients.editAdmin (T3c-1b)" },
        ADMIN: "ok",
        GENERAL: "ok",
        SUPPORT: "ro",
      },
      setup: async (fx) => {
        const userId = `portal-${uniqueSuffix()}`;
        await db.userProfile.create({ data: { id: userId, email: `${userId}@test.local`, fullName: "Ana Paciente" } });
        portalUsers.push(userId);
        await db.patient.update({ where: { id: fx.patientId }, data: { userId } });
        const req = await db.patientChangeRequest.create({
          data: { tenantId: fx.host.tenantId, patientId: fx.patientId, changes: { phone: "1155550000" }, requestedByUserId: userId },
        });
        fx.reqId = req.id;
        fx.reqUpdatedAt = req.updatedAt.toISOString();
      },
      act: (fx) => decidePatientPortalRequest({ id: fx.reqId as string, expectedUpdatedAt: fx.reqUpdatedAt as string, decision: "REJECT" }),
      effect: async (fx, db) => (await db.patientChangeRequest.findUniqueOrThrow({ where: { id: fx.reqId as string } })).status !== "PENDING",
    },
    // ─────────────────────────────────────────── EV2 · evoluciones ───────────────────────────────────────────
    {
      kind: "write",
      name: "EV2 · createClinicalNote",
      cells: { XT: "deny", OWNER: "ok", BASIC: "deny", ASSISTANT: "deny", BILLING: "deny", ADMIN: "deny", GENERAL: { exp: "ok", note: "núcleo `evoluciones`" }, SUPPORT: "ro" },
      act: (fx) => createClinicalNote({ patientId: fx.patientId, body: "S26b evolución", idempotencyKey: randomUUID() }),
      effect: async (fx, db) => (await db.clinicalNote.count({ where: { patientId: fx.patientId } })) > 0,
    },
    {
      kind: "write",
      name: "EV2 · voidClinicalNote",
      // La ficha es del Titular de K (fxNote): OWNER y GENERAL anulan la PROPIA. [HCR-CAP7] BC2 (EV2-D15 enmendada,
      // C-HCR7): el co-titular ya no anula lo ajeno (antes: «Titular clínico» = account.manage); solo el custodio (CAP9).
      cells: {
        XT: "deny",
        OWNER: { exp: "ok", note: "es el autor" },
        BASIC: "deny",
        ASSISTANT: "deny",
        BILLING: "deny",
        ADMIN: "deny",
        CO_OWNER: { exp: "deny", note: "[HCR-CAP7] EV2-D15 enmendada: ni Titular ni co-titular anulan lo ajeno" },
        GENERAL: "ok",
        SUPPORT: "ro",
      },
      setup: (fx) => fxNote(fx, "S26b a anular"),
      act: (fx) => voidClinicalNote({ noteId: fx.noteId as string, expectedRevision: fx.noteRevision as number, reason: "Cargada por error" }),
      effect: async (fx, db) => (await db.clinicalNote.findUniqueOrThrow({ where: { id: fx.noteId as string } })).voidedAt !== null,
    },
    {
      kind: "write",
      name: "EV2 · amendClinicalNote (ficha del Titular)",
      // [HCR-CAP8] BC2 (PA-4): enmendar una raíz AJENA = autor o custodio; quien la ve (supervisión, un grant) solo la
      // lee. El co-titular tiene escritura sobre el paciente (`full` = datos) y antes enmendaba. `amendDecision` pide el
      // actor y, sin él, CIERRA; el integrador de W1 lo cableó en lib/clinical-notes.ts (`amendDecision(root, actor)`), así
      // que las celdas del AUTOR (OWNER, GENERAL) pasan. La custodia (enmienda del custodio) es `[HCR-CAP9]` de R-HC.
      cells: {
        XT: "deny",
        OWNER: { exp: "ok", note: "es el autor (PA-4)" },
        BASIC: "deny",
        ASSISTANT: "deny",
        BILLING: "deny",
        ADMIN: "deny",
        CO_OWNER: { exp: "deny", note: "[HCR-CAP8] PA-4: no es autor ni custodio" },
        GENERAL: { exp: "ok", note: "es el autor (PA-4)" },
        SUPPORT: "ro",
      },
      setup: (fx) => fxNote(fx, "S26b a enmendar"),
      act: (fx) => settle(amendClinicalNote({ noteId: fx.noteId as string, body: "S26b enmienda", idempotencyKey: randomUUID() })),
      effect: async (fx, db) => (await db.clinicalNote.count({ where: { amendsNoteId: fx.noteId as string } })) > 0,
    },
    {
      kind: "read",
      name: "EV2 · getPatientTimeline",
      cells: { XT: "deny", OWNER: "ok", BASIC: "deny", ASSISTANT: { exp: "deny", note: "nunca HC (PD-13)" }, BILLING: "deny", ADMIN: { exp: "deny", note: "nunca HC (§20.17)" }, CO_OWNER: { exp: "deny", note: "C-HCR2: la ficha es del Titular; ni el rol ni la supervisión suman (dado vuelta por R-HC, W2)" }, GENERAL: "ok", SUPPORT: { exp: "deny", note: "SUPPORT_CAPS sin clinical.read → null" } },
      setup: (fx) => fxNote(fx, "S26b timeline secreta"),
      seen: async (fx) => JSON.stringify(await getPatientTimeline({ patientId: fx.patientId })).includes("S26b timeline secreta"),
    },
    {
      kind: "read",
      name: "EV2 · getPatientClinicalSummary",
      cells: { XT: "deny", OWNER: "ok", BASIC: "deny", ASSISTANT: "deny", BILLING: "deny", ADMIN: "deny", GENERAL: "ok", SUPPORT: "deny" },
      setup: (fx) => fxNote(fx, "S26b resumen"),
      seen: async (fx) => (await getPatientClinicalSummary(fx.patientId)) !== null,
    },
    // ─────────────────────────────────────────── FC · portal «Documentos» ───────────────────────────────────────────
    // [FC-1e] T4 (C-FC8): el staff nunca entra al portal (`requirePortalPatient` corta a quien tiene Membership, AUDIT
    // §5.22), ni con una ficha vinculada a SU cuenta que tiene un documento vivo compartido (peor caso: dato viejo).
    // La descarga del PDF → 404 y sin fila de audit. Nació `it.fails` (la ruta no existía); la dio vuelta FC-2i.
    {
      kind: "read",
      name: "FC · portal «Documentos»: PDF del documento compartido, ficha vinculada a la cuenta del staff",
      cells: Object.fromEntries(COLS.map((c) => [c, { exp: "deny", note: "staff → 404" }])) as Cells,
      setup: (fx) => fxSharedDocument(fx),
      seen: (fx) => portalPdfSeenByCurrentUser(fx),
    },
    // ─────────────────────────────────────────── FC · fichas (T4, FC-2i) ───────────────────────────────────────────
    // Compartir y revocar: escritura clínica (full sobre el paciente). Secretaria, Facturación, ADMIN (no atiende) y
    // soporte → rechazo sin documento. Sin Storage en el Docker local el PDF queda `stub:<id>` (FC-2d).
    {
      kind: "write",
      name: "FC · shareClinicalNoteWithPatient",
      cells: { XT: "deny", OWNER: "ok", BASIC: "deny", ASSISTANT: "deny", BILLING: "deny", ADMIN: { exp: "deny", note: "no atiende: sin HC" }, GENERAL: "ok", SUPPORT: "ro" },
      setup: (fx) => fxNote(fx, "S26b ficha a compartir"),
      act: (fx) => shareClinicalNoteWithPatient({ noteId: fx.noteId as string, idempotencyKey: randomUUID(), notify: false }),
      effect: async (fx, db) => (await db.patientDocument.count({ where: { noteId: fx.noteId as string } })) > 0,
    },
    {
      kind: "write",
      name: "FC · revokePatientDocument",
      cells: { XT: "deny", OWNER: "ok", BASIC: "deny", ASSISTANT: "deny", BILLING: "deny", ADMIN: { exp: "deny", note: "no atiende: sin HC" }, GENERAL: "ok", SUPPORT: "ro" },
      setup: (fx) => fxSharedDocument(fx),
      act: (fx) => revokePatientDocument({ documentId: fx.documentId as string }),
      effect: async (fx, db) => (await db.patientDocument.findUniqueOrThrow({ where: { id: fx.documentId as string } })).revokedAt !== null,
    },
    // Diagnósticos propios (FC-D22): buscar = `clinical.read` (vocabulario del consultorio, no un paciente: el básico
    // también); crear = escritura clínica con profesional o `tenant.sensitive`.
    {
      kind: "read",
      name: "FC · searchDiagnoses (propio del consultorio)",
      cells: {
        XT: "deny",
        OWNER: "ok",
        BASIC: { exp: "ok", note: "vocabulario del consultorio, no un paciente" },
        ASSISTANT: "deny",
        BILLING: "deny",
        ADMIN: { exp: "deny", note: "no clínico → null" },
        GENERAL: "ok",
        SUPPORT: { exp: "deny", note: "soporte → null" },
      },
      setup: async (fx) => {
        fx.dxTitle = `Dx S26b ${uniqueSuffix()}`;
        await db.tenantDiagnosis.create({
          data: { tenantId: fx.host.tenantId, title: fx.dxTitle as string, searchText: (fx.dxTitle as string).toLowerCase() },
        });
      },
      seen: async (fx) => {
        const r = await searchDiagnoses({ q: fx.dxTitle as string });
        return !!r?.groups.some((g) => g.options.some((o) => o.title === fx.dxTitle));
      },
    },
    {
      kind: "write",
      name: "FC · createTenantDiagnosis",
      cells: {
        XT: "isolated",
        OWNER: "ok",
        BASIC: { exp: "ok", note: "FC-D22: cualquier profesional con escritura clínica" },
        ASSISTANT: "deny",
        ASSISTANT_CFG: { exp: "deny", note: "corte de staff: sin tenant.sensitive" },
        BILLING: "deny",
        ADMIN: { exp: "ok", note: "FC-D22: `tenant.sensitive` (Configuración), sin ver HC" },
        PRO_CFG: "ok",
        GENERAL: "ok",
        SUPPORT: "ro",
      },
      act: (fx) => {
        fx.dxTitle = `Propio S26b ${uniqueSuffix()}`;
        return createTenantDiagnosis({ title: fx.dxTitle as string });
      },
      effect: async (fx, db) => (await db.tenantDiagnosis.count({ where: { tenantId: fx.host.tenantId, title: fx.dxTitle as string } })) > 0,
    },
    // Logo (`tenant.sensitive`) y firma (solo la propia, solo quien atiende). Se mide quitar el logo y los datos de la
    // firma: no piden Storage (la subida, sí; sus rechazos están en tests/integration/practice-assets*.test.ts).
    {
      kind: "write",
      name: "FC · removeTenantLogo",
      cells: {
        XT: "isolated",
        OWNER: "ok",
        BASIC: "deny",
        ASSISTANT: "deny",
        ASSISTANT_CFG: { exp: "deny", note: "corte de staff: sin tenant.sensitive" },
        BILLING: "deny",
        ADMIN: { exp: "ok", note: "Configuración delegada (tenant.sensitive)" },
        PRO_CFG: "ok",
        GENERAL: "ok",
        SUPPORT: "ro",
      },
      setup: async (fx) => {
        await db.tenant.update({ where: { id: fx.host.tenantId }, data: { logoStorageKey: `${fx.host.tenantId}/logo/s26b.png`, logoUpdatedAt: new Date() } });
      },
      act: () => removeTenantLogo(),
      effect: async (fx, db) => (await tenantRow(fx.host.tenantId)).logoStorageKey === null,
    },
    {
      kind: "write",
      name: "FC · updateOwnSignatureInfo (la propia)",
      cells: {
        XT: "isolated",
        OWNER: "ok",
        BASIC: { exp: "ok", note: "la firma es de quien firma, cualquier acceso" },
        ASSISTANT: { exp: "deny", note: "no atiende (practitionerId null)" },
        BILLING: { exp: "deny", note: "no atiende (practitionerId null)" },
        ADMIN: { exp: "deny", note: "sin Practitioner" },
        GENERAL: "ok",
        SUPPORT: "ro",
      },
      act: (fx) => {
        fx.license = `S26B-${uniqueSuffix()}`.slice(0, 40);
        return updateOwnSignatureInfo({ honorific: "LIC", licenseNumber: fx.license as string });
      },
      effect: async (fx, db) => (await db.practitioner.count({ where: { tenantId: fx.host.tenantId, licenseNumber: fx.license as string } })) > 0,
    },
    // CF4 PNU (D-CF4-1/6): las prefs de avisos son de la PERSONA (fila por `userId`). La pestaña «Avisos» la ven quien
    // atiende y el Titular / co-titular, pero la action acepta a cualquier miembro: apagar tus propios avisos no le da
    // nada a nadie (y a quien no tiene eventos no le cambia nada). El soporte, solo lectura (`writableError`).
    {
      kind: "write",
      name: "CF4 · updateNotificationPrefs (las propias)",
      cells: {
        XT: { exp: "isolated", note: "escribe las SUYAS: la persona no es de K" },
        OWNER: "ok",
        BASIC: "ok",
        ASSISTANT: { exp: "ok", note: "la action no mira el rol; la pestaña no se le muestra (D-CF4-6)" },
        ASSISTANT_CFG: "ok",
        BILLING: "ok",
        ADMIN: "ok",
        PRO_CFG: "ok",
        CO_OWNER: "ok",
        GENERAL: "ok",
        SUPPORT: "ro",
      },
      act: async (fx) => {
        const uid = (await getActor()).userId;
        fx.prefsUserId = uid;
        // Fixture fresca por celda: NULL = todo prendido (la persona puede venir de otra fila de la matriz).
        await db.userPreferences.updateMany({ where: { userId: uid }, data: { notificationPrefs: Prisma.DbNull } });
        return updateNotificationPrefs({ push: { bookingChanged: false } });
      },
      effect: async (fx, db) => {
        const uid = fx.prefsUserId as string;
        const member = await db.membership.count({ where: { tenantId: fx.host.tenantId, userId: uid } });
        const row = await db.userPreferences.findUnique({ where: { userId: uid }, select: { notificationPrefs: true } });
        return member > 0 && sanitizeNotificationPrefs(row?.notificationPrefs).push.bookingChanged === false;
      },
    },
    // Descargas del equipo (FC-2g): 200 solo con `canRead` de la HC; Secretaria/Facturación/ADMIN/ajeno → 404 y
    // soporte → 403, sin evento de audit.
    {
      kind: "read",
      name: "FC · GET /api/pacientes/[id]/fichas/[noteId]/pdf",
      cells: { XT: "deny", OWNER: "ok", BASIC: "deny", ASSISTANT: "deny", BILLING: "deny", ADMIN: "deny", GENERAL: "ok", SUPPORT: { exp: "deny", note: "403" } },
      setup: (fx) => fxNote(fx, "S26b ficha a descargar"),
      seen: async (fx) => {
        __rateLimitInternals.reset();
        const id = fx.patientId;
        const noteId = fx.noteId as string;
        const res = await getFichaDownload(new Request(`http://localhost/api/pacientes/${id}/fichas/${noteId}/pdf`), {
          params: { id, noteId, format: "pdf" },
        });
        if (res.status === 200) return true;
        expect(res.status).toBe(fx.col === "SUPPORT" ? 403 : 404);
        expect(await db.auditEvent.count({ where: { action: "clinicalNote.download", entityId: id } })).toBe(0);
        return false;
      },
    },
    {
      kind: "read",
      name: "FC · GET /api/pacientes/[id]/historia-clinica/pdf",
      cells: { XT: "deny", OWNER: "ok", BASIC: "deny", ASSISTANT: "deny", BILLING: "deny", ADMIN: "deny", GENERAL: "ok", SUPPORT: { exp: "deny", note: "403" } },
      setup: (fx) => fxNote(fx, "S26b HC a descargar"),
      seen: async (fx) => {
        __rateLimitInternals.reset();
        const id = fx.patientId;
        const res = await getRecordDownload(new Request(`http://localhost/api/pacientes/${id}/historia-clinica/pdf`), {
          params: { id, format: "pdf" },
        });
        if (res.status === 200) return true;
        expect(res.status).toBe(fx.col === "SUPPORT" ? 403 : 404);
        expect(await db.auditEvent.count({ where: { action: "clinicalRecord.download", entityId: id } })).toBe(0);
        return false;
      },
    },
    // ─────────────────────────────────────────── PL · cuenta del consultorio ───────────────────────────────────────────
    {
      kind: "read",
      name: "PL · getBillingOverview",
      cells: {
        OWNER: "ok",
        BASIC: "deny",
        ASSISTANT: "deny",
        BILLING: { exp: "deny", note: "C-PL5: `account.billing` solo por titularidad o `grantBilling`, no por el rol" },
        ADMIN: { exp: "ok", note: "«Planes y pagos» por default (decisión 2 del 19-oct)" },
        CO_OWNER: { exp: "deny", note: "contrato (d): nunca account.billing, ni con grantBilling en la fila" },
        GENERAL: "ok",
        SUPPORT: { exp: "deny", note: "C-PL5: soporte nunca `account.*` (el brief decía ✅ RO)" },
      },
      seen: () => resolves(getBillingOverview()),
    },
    {
      kind: "read",
      name: "PL · previewPlanChange",
      cells: { OWNER: "ok", BASIC: "deny", ASSISTANT: "deny", BILLING: "deny", ADMIN: "ok", CO_OWNER: "deny", GENERAL: "ok", SUPPORT: "deny" },
      seen: async () => (await settle(previewPlanChange("CLINICA"))).ok,
    },
    {
      kind: "write",
      name: "PL · applyPlanChange (→ CLINICA)",
      cells: { XT: "isolated", OWNER: "ok", BASIC: "deny", ASSISTANT: "deny", BILLING: "deny", ADMIN: { exp: "ok", note: "decisión 2 (con step-up)" }, CO_OWNER: { exp: "deny", note: "contrato (d): nada de la suscripción" }, GENERAL: "ok", SUPPORT: { exp: "ro", note: "soporte nunca `account.*`" } },
      act: async (fx) =>
        settle(
          applyPlanChange({
            to: "CLINICA",
            disableMembershipIds: [],
            reactivateMembershipIds: [],
            expectedUpdatedAt: (await tenantRow(fx.col === "XT" ? Other.tenantId : fx.host.tenantId)).updatedAt.toISOString(),
          })
        ),
      // Lee y DEVUELVE el consultorio a CONSULTORIO (por el escritor del test) para no contaminar las filas siguientes.
      effect: async (fx, db) => {
        const changed = (await tenantRow(fx.host.tenantId)).saasPlan === "CLINICA";
        for (const id of [fx.host.tenantId, Other.tenantId]) {
          await db.tenant.update({ where: { id }, data: { saasPlan: "CONSULTORIO", plan: "STARTER" } });
        }
        return changed;
      },
    },
    {
      kind: "write",
      name: "PL · submitPaymentReceipt",
      // OWNER/GENERAL ✅ necesita Storage: el camino feliz está en saas-billing.test.ts. Acá, los rechazos.
      cells: { BASIC: "deny", ASSISTANT: "deny", BILLING: "deny", SUPPORT: "ro" },
      act: () => {
        const fd = new FormData();
        fd.set("file", new File([new Uint8Array([37, 80, 68, 70])], "comprobante.pdf", { type: "application/pdf" }));
        fd.set("method", "TRANSFER");
        fd.set("amount", "1000");
        fd.set("paidOn", "2026-10-01");
        return settle(submitPaymentReceipt(fd));
      },
      effect: async (fx, db) => (await db.saasPayment.count({ where: { tenantId: fx.host.tenantId } })) > 0,
    },
    {
      kind: "read",
      name: "PL · getReceiptUrl de un comprobante de K",
      // OWNER/GENERAL ✅ firma en Storage (saas-billing.test.ts). Acá: nadie más lo abre, ni otro consultorio.
      cells: { XT: "deny", BASIC: "deny", ASSISTANT: "deny", BILLING: "deny", SUPPORT: "deny" },
      setup: async (fx) => {
        const pay = await db.saasPayment.create({
          data: { tenantId: fx.host.tenantId, source: "MANUAL", method: "TRANSFER", status: "PENDING_REVIEW", amountCents: 100_000, receiptPath: `${fx.host.tenantId}/s26b.pdf`, receiptMimeType: "application/pdf", receiptSizeBytes: 4 },
        });
        fx.paymentId = pay.id;
      },
      seen: async (fx) => (await settle(getReceiptUrl(fx.paymentId))).ok,
    },
    // ─────────────────────── MPS-3a · suscripción con Mercado Pago (C-MPS10, lib/saas-billing-mp.ts) ───────────────────────
    // Misma barrera que applyPlanChange: `account.billing` (Titular / «Planes y pagos»), soporte nunca. El step-up está
    // mockeado arriba (frontera externa); que se exija lo fija mps-3a-actions.test.ts. Modo `manual`: estas cuatro no
    // hablan con Mercado Pago (las que sí, con el MP falso, también están en mps-3a-actions.test.ts).
    {
      kind: "write",
      name: "MPS · setCollectionMethod (Transferencia)",
      cells: { XT: "isolated", OWNER: "ok", BASIC: "deny", ASSISTANT: "deny", BILLING: "deny", ADMIN: { exp: "ok", note: "«Planes y pagos» por default" }, CO_OWNER: { exp: "deny", note: "contrato (d)" }, GENERAL: "ok", SUPPORT: { exp: "ro", note: "soporte nunca `account.*`" } },
      act: () => withSaasMode("manual", () => settle(setCollectionMethod({ method: "TRANSFER" }))),
      effect: async (fx, db) => {
        const changed = (await db.saasSubscription.findUnique({ where: { tenantId: fx.host.tenantId } }))?.collectionMethod === "TRANSFER";
        await db.saasSubscription.updateMany({ where: { tenantId: { in: [fx.host.tenantId, Other.tenantId] } }, data: { collectionMethod: null } });
        return changed;
      },
    },
    {
      kind: "write",
      name: "MPS · scheduleCancel (baja a fin de período)",
      cells: { XT: "isolated", OWNER: "ok", BASIC: "deny", ASSISTANT: "deny", BILLING: "deny", ADMIN: "ok", CO_OWNER: "deny", GENERAL: "ok", SUPPORT: "ro" },
      act: () => withSaasMode("manual", () => settle(scheduleCancel())),
      effect: async (fx, db) => {
        const changed = (await db.saasSubscription.findUnique({ where: { tenantId: fx.host.tenantId } }))?.cancelAtPeriodEnd === true;
        await db.saasSubscription.updateMany({
          where: { tenantId: { in: [fx.host.tenantId, Other.tenantId] } },
          data: { cancelAtPeriodEnd: false, cancelEffectiveOn: null, cancelRequestedAt: null, cancelRequestedById: null },
        });
        return changed;
      },
    },
    {
      kind: "write",
      name: "MPS · undoCancel",
      cells: { XT: "isolated", OWNER: "ok", BASIC: "deny", ASSISTANT: "deny", BILLING: "deny", ADMIN: "ok", GENERAL: "ok", SUPPORT: "ro" },
      setup: async (fx) => {
        const on = new Date(Date.now() + 20 * 86_400_000);
        await db.saasSubscription.upsert({
          where: { tenantId: fx.host.tenantId },
          create: { tenantId: fx.host.tenantId, cancelAtPeriodEnd: true, cancelEffectiveOn: on, cancelRequestedAt: new Date() },
          update: { cancelAtPeriodEnd: true, cancelEffectiveOn: on, cancelRequestedAt: new Date() },
        });
      },
      act: () => withSaasMode("manual", () => settle(undoCancel())),
      effect: async (fx, db) => {
        const changed = (await db.saasSubscription.findUnique({ where: { tenantId: fx.host.tenantId } }))?.cancelAtPeriodEnd === false;
        await db.saasSubscription.updateMany({
          where: { tenantId: fx.host.tenantId },
          data: { cancelAtPeriodEnd: false, cancelEffectiveOn: null, cancelRequestedAt: null, cancelRequestedById: null },
        });
        return changed;
      },
    },
    {
      kind: "write",
      name: "MPS · cancelScheduledPlanChange",
      cells: { XT: "isolated", OWNER: "ok", BASIC: "deny", ASSISTANT: "deny", BILLING: "deny", ADMIN: "ok", GENERAL: "ok", SUPPORT: "ro" },
      setup: async (fx) => {
        const on = new Date(Date.now() + 20 * 86_400_000);
        await db.saasSubscription.upsert({
          where: { tenantId: fx.host.tenantId },
          create: { tenantId: fx.host.tenantId, pendingPlan: "INDIVIDUAL", pendingPlanEffectiveOn: on, pendingPlanRequestedAt: new Date() },
          update: { pendingPlan: "INDIVIDUAL", pendingPlanEffectiveOn: on, pendingPlanRequestedAt: new Date() },
        });
      },
      act: () => withSaasMode("manual", () => settle(cancelScheduledPlanChange())),
      effect: async (fx, db) => {
        const changed = (await db.saasSubscription.findUnique({ where: { tenantId: fx.host.tenantId } }))?.pendingPlan === null;
        await db.saasSubscription.updateMany({
          where: { tenantId: fx.host.tenantId },
          data: { pendingPlan: null, pendingPlanEffectiveOn: null, pendingPlanDisableIds: [], pendingPlanRequestedById: null, pendingPlanRequestedAt: null },
        });
        return changed;
      },
    },
    {
      kind: "read",
      name: "MPS · refreshAutoDebit (estado del débito)",
      cells: { OWNER: "ok", BASIC: "deny", ASSISTANT: "deny", BILLING: "deny", ADMIN: "ok", GENERAL: "ok", SUPPORT: { exp: "deny", note: "soporte nunca `account.*`" } },
      seen: () => withSaasMode("manual", async () => (await settle(refreshAutoDebit())).ok),
    },
    {
      kind: "write",
      name: "PL · setSharedPatientView",
      cells: {
        XT: "isolated",
        OWNER: "ok",
        BASIC: "deny",
        ASSISTANT: "deny",
        ASSISTANT_CFG: { exp: "deny", note: "«quién ve la HC» es tenant.sensitive (T3c-1t)" },
        BILLING: "deny",
        ADMIN: "ok",
        PRO_CFG: { exp: "ok", note: "decisión 4 del 19-oct" },
        CO_OWNER: { exp: "ok", note: "tenant.sensitive, lo del Titular" },
        GENERAL: "ok",
        SUPPORT: "ro",
      },
      act: () => settle(setSharedPatientView(true)),
      effect: async (fx, db) => {
        const changed = (await tenantRow(fx.host.tenantId)).sharedPatientView;
        for (const id of [fx.host.tenantId, Other.tenantId]) await db.tenant.update({ where: { id }, data: { sharedPatientView: false } });
        return changed;
      },
    },
    {
      kind: "write",
      name: "PL · setPublicBookingEnabled (apagar el turnero)",
      cells: {
        XT: "isolated",
        OWNER: "ok",
        BASIC: "deny",
        ASSISTANT: "deny",
        ASSISTANT_CFG: { exp: "deny", note: "el turnero es tenant.sensitive (T3c-1t)" },
        BILLING: "deny",
        ADMIN: "ok",
        PRO_CFG: { exp: "ok", note: "decisión 4 del 19-oct" },
        CO_OWNER: "ok",
        GENERAL: "ok",
        SUPPORT: { exp: "ok", note: "BO decisión 3: está en SUPPORT_WRITABLE_ACTIONS (el brief decía RO)" },
      },
      act: () => settle(setPublicBookingEnabled(false)),
      effect: async (fx, db) => {
        const changed = !(await tenantRow(fx.host.tenantId)).publicBookingEnabled;
        for (const id of [fx.host.tenantId, Other.tenantId]) await db.tenant.update({ where: { id }, data: { publicBookingEnabled: true } });
        return changed;
      },
    },
    {
      kind: "write",
      name: "PL · updateTenantBasics",
      cells: {
        XT: "isolated",
        OWNER: "ok",
        BASIC: "deny",
        ASSISTANT: "deny",
        ASSISTANT_CFG: { exp: "deny", note: "datos del consultorio: tenant.sensitive (T3c-1t)" },
        BILLING: "deny",
        ADMIN: "ok",
        PRO_CFG: "ok",
        CO_OWNER: "ok",
        GENERAL: "ok",
        SUPPORT: { exp: "ok", note: "BO decisión 3: está en SUPPORT_WRITABLE_ACTIONS (el brief decía RO)" },
      },
      setup: async (fx) => {
        fx.prevName = (await tenantRow(fx.host.tenantId)).name;
        fx.prevOtherName = (await tenantRow(Other.tenantId)).name;
      },
      act: () => settle(updateTenantBasics({ name: "Consultorio S26b" })),
      effect: async (fx, db) => {
        const changed = (await tenantRow(fx.host.tenantId)).name === "Consultorio S26b";
        await db.tenant.update({ where: { id: fx.host.tenantId }, data: { name: fx.prevName as string } });
        await db.tenant.update({ where: { id: Other.tenantId }, data: { name: fx.prevOtherName as string } });
        return changed;
      },
    },
    // ─────────────────────────────────────────── Equipo y soporte (lo delicado, T3c-1t / 1s) ───────────────────────────────────────────
    {
      kind: "write",
      name: "Equipo · createInvitation (Secretaria)",
      // `requireTeamManager` = tenant.sensitive. Se invita un rol NO clínico: sumar a alguien que atiende tiene su propia
      // barrera (`clinicalAssignError`, PL-Z a3#5), que no es lo que mide esta fila.
      cells: {
        XT: "isolated",
        OWNER: "ok",
        BASIC: "deny",
        ASSISTANT: "deny",
        ASSISTANT_CFG: { exp: "deny", note: "equipo: tenant.sensitive (decisión 3 del 19-oct)" },
        BILLING: "deny",
        ADMIN: "ok",
        PRO_CFG: { exp: "ok", note: "decisión 4 del 19-oct" },
        CO_OWNER: { exp: "ok", note: "equipo: tenant.sensitive" },
        GENERAL: "ok",
        SUPPORT: { exp: "ok", note: "BO decisión 3: usuarios desde Configuración (SUPPORT_WRITABLE_ACTIONS)" },
      },
      setup: async (fx) => {
        __rateLimitInternals.reset();
        fx.inviteEmail = `s26b-inv-${uniqueSuffix()}@example.com`;
        // La fila mide el permiso, no el cupo: K tiene 7 miembros (Consultorio admite 5). Clínica mientras dura la
        // celda; `effect` la devuelve a Consultorio y borra la invitación, para no contaminar las filas de PL.
        await db.tenant.update({ where: { id: fx.host.tenantId }, data: { saasPlan: "CLINICA" } });
      },
      act: (fx) => settle(createInvitation({ email: fx.inviteEmail as string, firstName: "In", lastName: "Vitada", role: "ASSISTANT" })),
      effect: async (fx, db) => {
        const where = { tenantId: fx.host.tenantId, email: fx.inviteEmail as string };
        const created = (await db.invitation.count({ where })) > 0;
        await db.invitation.deleteMany({ where });
        await db.tenant.update({ where: { id: fx.host.tenantId }, data: { saasPlan: "CONSULTORIO" } });
        return created;
      },
    },
    {
      kind: "write",
      name: "Soporte · endSupportAccessForTenant (terminar un acceso desde el consultorio)",
      cells: {
        XT: { exp: "deny", note: "id de K desde otro consultorio: `tenantId` a mano en el canal service" },
        OWNER: "ok",
        BASIC: "deny",
        ASSISTANT: "deny",
        ASSISTANT_CFG: { exp: "deny", note: "tenant.sensitive (corte de staff)" },
        BILLING: "deny",
        ADMIN: "ok",
        PRO_CFG: { exp: "ok", note: "decisión 4 del 19-oct" },
        GENERAL: "ok",
        SUPPORT: { exp: "deny", note: "soporte sale con «Salir de soporte», no termina accesos" },
      },
      setup: async (fx) => {
        // Una abierta por superadmin (índice parcial de M7): se cierra la de la celda anterior antes de abrir otra.
        await db.supportSession.updateMany({ where: { superadminId: fxSuperadminId, endedAt: null }, data: { endedAt: new Date(), endedReason: "test" } });
        const row = await db.supportSession.create({
          data: { tenantId: fx.host.tenantId, superadminId: fxSuperadminId, reason: "Fixture S26b" },
        });
        fx.supportSessionId = row.id;
      },
      act: (fx) => settle(endSupportAccessForTenant({ id: fx.supportSessionId as string })),
      effect: async (fx, db) => {
        const row = await db.supportSession.findUniqueOrThrow({ where: { id: fx.supportSessionId as string } });
        return row.endedAt !== null && row.endedReason === "tenant";
      },
    },
    // ─────────────────────────────────────────── Ejercicios globales ───────────────────────────────────────────
    {
      kind: "write",
      name: "Ejercicios globales · addSessionExercise con un global",
      cells: { XT: "deny", OWNER: { exp: "ok", note: "desde Consultorio" }, ASSISTANT: "deny", BILLING: "deny", ADMIN: "deny", GENERAL: "deny", SUPPORT: "ro" },
      setup: fxPlan,
      act: (fx) => addSessionExercise({ sessionId: (fx.sessionIds as string[])[0], exerciseId: globalExerciseId }),
      effect: async (fx, db) => (await db.sessionExercise.count({ where: { sessionId: (fx.sessionIds as string[])[0] } })) > 0,
    },
    // ─────────────────────────────────────────── Cobros online (T5, TP-K3) ───────────────────────────────────────────
    // §25.4: `own` exige `actor.practitionerId` (la Secretaria y Facturación no atienden: sin profesional); `clinic` solo el
    // Titular (`account.owner` + step-up, decisión 1; el step-up está mockeado arriba); soporte nunca; la delegación la
    // cambia solo el dueño de la cuenta. §25.7: links con `canCollectCopago` + delegación de la cuenta salvo su dueño
    // (también para el Titular, TP-D12). Nada nuevo en SUPPORT_WRITABLE_ACTIONS (C-TP14).
    {
      kind: "write",
      name: "MP · startMpConnect (own)",
      cells: {
        OWNER: "ok",
        BASIC: { exp: "ok", note: "own solo exige practitionerId (C-TP4)" },
        ASSISTANT: { exp: "deny", note: "«Solo un profesional conecta su Mercado Pago.»" },
        ASSISTANT_CFG: "deny",
        BILLING: "deny",
        ADMIN: { exp: "deny", note: "no atiende: sin profesional" },
        PRO_CFG: "ok",
        GENERAL: "ok",
        SUPPORT: { exp: "deny", note: "soporte nunca (§25.4)" },
      },
      setup: async () => {
        cookies().delete(MP_OAUTH_COOKIE);
      },
      act: () => withFakeMp(() => settle(startMpConnect({ target: "own" }))),
      // El efecto de «conectar» es la cookie de state firmada (la cuenta se escribe recién en el callback).
      effect: async () => {
        const set = Boolean(cookies().get(MP_OAUTH_COOKIE)?.value);
        cookies().delete(MP_OAUTH_COOKIE);
        return set;
      },
    },
    {
      kind: "write",
      name: "MP · startMpConnect (cuenta del consultorio)",
      cells: {
        OWNER: { exp: "ok", note: "Titular + step-up" },
        BASIC: "deny",
        ASSISTANT: "deny",
        ASSISTANT_CFG: "deny",
        BILLING: "deny",
        ADMIN: { exp: "deny", note: "solo el Titular (account.owner), decisión 1" },
        PRO_CFG: { exp: "deny", note: "«Configuración» no es account.owner" },
        CO_OWNER: { exp: "deny", note: "D-CT-K1-1: la cuenta MP del consultorio es del principal (account.owner)" },
        GENERAL: "ok",
        SUPPORT: { exp: "deny", note: "soporte nunca (§25.4)" },
      },
      setup: async () => {
        cookies().delete(MP_OAUTH_COOKIE);
      },
      act: () => withFakeMp(() => settle(startMpConnect({ target: "clinic" }))),
      effect: async () => {
        const set = Boolean(cookies().get(MP_OAUTH_COOKIE)?.value);
        cookies().delete(MP_OAUTH_COOKIE);
        return set;
      },
    },
    {
      kind: "write",
      name: "MP · disconnectMpAccount (own)",
      cells: {
        XT: { exp: "isolated", note: "own no lleva ids: el de otro consultorio no alcanza la cuenta de K" },
        OWNER: "ok",
        BASIC: "ok",
        ASSISTANT: { exp: "deny", note: "sin profesional: no tiene cuenta propia" },
        PRO_CFG: "ok",
        GENERAL: "ok",
        SUPPORT: { exp: "deny", note: "soporte nunca (§25.4)" },
      },
      // La cuenta es la del actor de la celda (PRO_CFG: la suya); en las demás, la del profesional de la fixture.
      setup: (fx) => fxMpAccount(fx, { owner: "practitioner", practitionerId: fx.col === "PRO_CFG" ? proCfg.practitionerId : undefined }),
      act: () => withFakeMp(() => settle(disconnectMpAccount({ target: "own" }))),
      effect: async (fx) => (await mpAccountRow(fx)).status === "DISCONNECTED",
    },
    {
      kind: "write",
      name: "MP · disconnectMpAccount (cuenta del consultorio)",
      cells: {
        XT: "isolated",
        OWNER: { exp: "ok", note: "Titular + step-up" },
        BASIC: "deny",
        ASSISTANT: "deny",
        BILLING: "deny",
        ADMIN: { exp: "deny", note: "solo el Titular" },
        PRO_CFG: "deny",
        CO_OWNER: { exp: "deny", note: "D-CT-K1-1" },
        GENERAL: "ok",
        SUPPORT: { exp: "deny", note: "soporte nunca (§25.4)" },
      },
      setup: (fx) => fxMpAccount(fx, { owner: "clinic" }),
      act: () => withFakeMp(() => settle(disconnectMpAccount({ target: "clinic" }))),
      effect: async (fx) => (await mpAccountRow(fx)).status === "DISCONNECTED",
    },
    {
      kind: "write",
      name: "MP · setMpLinksDelegated (own)",
      cells: {
        XT: "isolated",
        OWNER: "ok",
        BASIC: { exp: "ok", note: "el dueño de la cuenta" },
        ASSISTANT: { exp: "deny", note: "la delegación la cambia solo el dueño de la cuenta" },
        BILLING: "deny",
        ADMIN: "deny",
        SUPPORT: { exp: "deny", note: "soporte nunca" },
      },
      setup: (fx) => fxMpAccount(fx, { owner: "practitioner", linksDelegated: false }),
      act: () => settle(setMpLinksDelegated({ target: "own", delegated: true })),
      effect: async (fx) => (await mpAccountRow(fx)).linksDelegated,
    },
    {
      kind: "write",
      name: "MP · setMpLinksDelegated (cuenta del consultorio)",
      cells: {
        XT: "isolated",
        OWNER: "ok",
        ASSISTANT: "deny",
        BILLING: "deny",
        ADMIN: { exp: "deny", note: "la del consultorio la delega el Titular (§25.4)" },
        PRO_CFG: "deny",
        SUPPORT: { exp: "deny", note: "soporte nunca" },
      },
      setup: (fx) => fxMpAccount(fx, { owner: "clinic", linksDelegated: false }),
      act: () => settle(setMpLinksDelegated({ target: "clinic", delegated: true })),
      effect: async (fx) => (await mpAccountRow(fx)).linksDelegated,
    },
    {
      kind: "write",
      name: "Cobros online · savePaymentPolicy",
      cells: {
        XT: "isolated",
        OWNER: "ok",
        BASIC: "deny",
        ASSISTANT: "deny",
        ASSISTANT_CFG: { exp: "deny", note: "tenant.sensitive: la Secretaria con «Configuración» no (§25.13)" },
        BILLING: { exp: "deny", note: "Facturación no (§25.13)" },
        ADMIN: { exp: "ok", note: "tenant.sensitive" },
        PRO_CFG: { exp: "ok", note: "decisión 4 del 19-oct" },
        CO_OWNER: { exp: "ok", note: "tenant.sensitive" },
        GENERAL: "ok",
        SUPPORT: { exp: "ro", note: "nada nuevo en SUPPORT_WRITABLE_ACTIONS (C-TP14)" },
      },
      setup: async (fx) => {
        await db.bookingPaymentPolicy.deleteMany({ where: { tenantId: { in: [fx.host.tenantId, Other.tenantId] } } });
      },
      act: () => settle(savePaymentPolicy({ ...POLICY_K3 }, null)),
      effect: async (fx, db) => {
        const row = await db.bookingPaymentPolicy.findUnique({ where: { tenantId: fx.host.tenantId } });
        await db.bookingPaymentPolicy.deleteMany({ where: { tenantId: { in: [fx.host.tenantId, Other.tenantId] } } });
        return row?.mode === "OPTIONAL";
      },
    },
    {
      kind: "read",
      name: "Cobros online · getOnlinePaymentsSettings",
      cells: {
        OWNER: "ok",
        BASIC: "deny",
        ASSISTANT: "deny",
        ASSISTANT_CFG: { exp: "deny", note: "tenant.sensitive" },
        BILLING: "deny",
        ADMIN: "ok",
        PRO_CFG: "ok",
        GENERAL: "ok",
      },
      seen: async () => (await settleNull(getOnlinePaymentsSettings())) !== null,
    },
    {
      kind: "write",
      name: "Links · createPaymentLink (lo que falta del turno, cuenta delegada)",
      cells: {
        XT: { exp: "deny", note: "paciente, turno y profesional de K" },
        OWNER: "ok",
        BASIC: { exp: "ok", note: "propio: collectOwn y dueño de la cuenta" },
        ASSISTANT: { exp: "ok", note: "billing.collect + delegación" },
        BILLING: "ok",
        ADMIN: "ok",
        PRO_CFG: { exp: "deny", note: "turno del Titular: sin billing.collect" },
        GENERAL: "ok",
        SUPPORT: { exp: "deny", note: "soporte no crea ni anula (§25.7)" },
      },
      setup: (fx) => fxBookingWithAccount(fx, true),
      act: (fx) =>
        withFakeMp(() =>
          settle(
            createPaymentLink({
              patientId: fx.patientId,
              bookingId: fx.bookingId as string,
              practitionerId: fx.practitionerId,
              purpose: "REST",
              concept: "Sesión de la semana",
              idempotencyKey: randomUUID(),
            })
          )
        ),
      effect: async (fx, db) => (await db.onlineCharge.count({ where: { bookingId: fx.bookingId as string, origin: "LINK" } })) > 0,
    },
    {
      kind: "write",
      name: "Links · createPaymentLink con la cuenta de otro profesional sin delegación",
      cells: {
        OWNER: { exp: "deny", note: "TP-D12: también el Titular necesita la delegación" },
        BASIC: { exp: "ok", note: "es el dueño de la cuenta" },
        ASSISTANT: "deny",
        BILLING: "deny",
        ADMIN: "deny",
      },
      setup: async (fx) => {
        // El turno y la cuenta son del profesional básico en todas las columnas (en BASIC ya lo son por `baseFx`).
        fx.practitionerId = basic.practitionerId;
        await fxBookingWithAccount(fx, false);
      },
      act: (fx) =>
        withFakeMp(() =>
          settle(
            createPaymentLink({
              patientId: fx.patientId,
              bookingId: fx.bookingId as string,
              practitionerId: fx.practitionerId,
              purpose: "REST",
              concept: "Sesión de la semana",
              idempotencyKey: randomUUID(),
            })
          )
        ),
      effect: async (fx, db) => (await db.onlineCharge.count({ where: { bookingId: fx.bookingId as string, origin: "LINK" } })) > 0,
    },
    {
      kind: "write",
      name: "Links · cancelPaymentLink",
      cells: {
        XT: { exp: "deny", note: "cobro de K" },
        OWNER: "ok",
        BASIC: { exp: "ok", note: "propio (collectOwn)" },
        ASSISTANT: "ok",
        BILLING: "ok",
        ADMIN: "ok",
        PRO_CFG: { exp: "deny", note: "turno del Titular: sin billing.collect" },
        GENERAL: "ok",
        SUPPORT: { exp: "deny", note: "soporte no crea ni anula (§25.7)" },
      },
      setup: fxLiveLink,
      act: (fx) => withFakeMp(() => settle(cancelPaymentLink({ chargeId: fx.chargeId as string }))),
      effect: async (fx, db) => (await db.onlineCharge.findUniqueOrThrow({ where: { id: fx.chargeId as string } })).status === "CANCELLED",
    },
    {
      kind: "read",
      name: "Cobros online · getBookingOnlineCharges (cobros de un turno)",
      cells: {
        XT: { exp: "deny", note: "turno de K" },
        OWNER: "ok",
        BASIC: { exp: "ok", note: "propio (collectOwn): mismo criterio que crear/anular el link (`canCollectCopago`)" },
        ASSISTANT: "ok",
        BILLING: "ok",
        ADMIN: "ok",
        SUPPORT: { exp: "deny", note: "soporte no ve cobros online" },
      },
      setup: fxLiveLink,
      seen: async (fx) => {
        const r = await settle(getBookingOnlineCharges({ bookingId: fx.bookingId as string }));
        return r.ok && "data" in r && Array.isArray(r.data) && r.data.some((c: { id: string }) => c.id === fx.chargeId);
      },
    },
    // ─────────────────────────────────────────── WhatsApp (T6, WA-S5, WA-D25) ───────────────────────────────────────────
    {
      kind: "read",
      name: "WhatsApp · getBookingWhatsAppPanel (sección del drawer)",
      cells: {
        XT: { exp: "deny", note: "turno de K" },
        OWNER: "ok",
        BASIC: { exp: "deny", note: "paciente en básico: aunque el turno sea suyo, el consentimiento y el historial son del paciente; ampliación por turno apagada", bookingDataAccess: false },
        ASSISTANT: "ok",
        BILLING: { exp: "ok", note: "admin: ve canal e historial (enmascarado), no manda" },
        ADMIN: "ok",
        PRO_CFG: { exp: "deny", note: "básico" },
        GENERAL: "ok",
        SUPPORT: { exp: "ok", note: "admin, como la Secretaria (lectura)" },
      },
      setup: async (fx) => {
        await fxBooking(fx);
        await fxWhatsApp(fx);
      },
      seen: (fx) => withFakeWa(fx, async () => (await getBookingWhatsAppPanel(fx.bookingId as string)) !== null),
    },
    {
      kind: "write",
      name: "WhatsApp · sendBookingReminderNow",
      cells: {
        XT: { exp: "deny", note: "turno de K" },
        OWNER: "ok",
        BASIC: { exp: "ok", note: "profesional del turno, aunque vea al paciente en básico" },
        ASSISTANT: "ok",
        BILLING: { exp: "deny", note: "no opera turnos" },
        ADMIN: "ok",
        PRO_CFG: { exp: "deny", note: "turno del Titular, sin agenda.operateAll" },
        GENERAL: "ok",
        SUPPORT: { exp: "deny", note: "soporte no le escribe a pacientes" },
      },
      setup: async (fx) => {
        await fxBooking(fx);
        await fxWhatsApp(fx);
      },
      act: (fx) => withFakeWa(fx, () => settle(sendBookingReminderNow({ bookingId: fx.bookingId as string, idempotencyKey: randomUUID() }))),
      effect: async (fx, db) =>
        (await db.whatsAppMessage.count({ where: { bookingId: fx.bookingId as string, kind: "BOOKING_REMINDER", trigger: "MANUAL" } })) > 0,
    },
    {
      kind: "write",
      name: "WhatsApp · dismissPatientReply",
      cells: {
        XT: { exp: "deny", note: "turno de K" },
        OWNER: "ok",
        BASIC: { exp: "ok", note: "profesional del turno" },
        ASSISTANT: "ok",
        BILLING: { exp: "deny", note: "no opera turnos" },
        ADMIN: "ok",
        PRO_CFG: { exp: "deny", note: "turno del Titular" },
        GENERAL: "ok",
        SUPPORT: { exp: "deny", note: "soporte no opera la agenda" },
      },
      setup: async (fx) => {
        await fxBooking(fx);
        const b = await db.booking.findUniqueOrThrow({ where: { id: fx.bookingId as string } });
        // Como el webhook (WA-D22): SQL sin mover updatedAt.
        await db.$executeRawUnsafe(
          `UPDATE "Booking" SET "patientConfirmedAt" = $1, "patientReplyFor" = $2 WHERE id = $3`,
          new Date(),
          b.scheduledFor,
          b.id
        );
      },
      act: (fx) => settle(dismissPatientReply({ bookingId: fx.bookingId as string })),
      effect: async (fx, db) => (await db.booking.findUniqueOrThrow({ where: { id: fx.bookingId as string } })).patientReplyFor === null,
    },
    {
      kind: "write",
      name: "WhatsApp · setPatientWhatsAppConsent (otorgar)",
      cells: {
        XT: { exp: "deny", note: "paciente de K" },
        OWNER: "ok",
        BASIC: { exp: "deny", note: "básico" },
        ASSISTANT: { exp: "ok", note: "patients.editAdmin" },
        ASSISTANT_CFG: "ok",
        BILLING: { exp: "deny", note: "admin sin patients.editAdmin" },
        ADMIN: "ok",
        PRO_CFG: { exp: "deny", note: "básico" },
        GENERAL: "ok",
        SUPPORT: { exp: "deny", note: "soporte sin patients.editAdmin" },
      },
      setup: (fx) => fxWhatsApp(fx, { consent: false, account: false }),
      act: (fx) => settle(setPatientWhatsAppConsent({ patientId: fx.patientId, granted: true, version: WA_CONSENT_VERSION })),
      effect: async (fx, db) => (await db.patient.findUniqueOrThrow({ where: { id: fx.patientId } })).waConsent === "GRANTED",
    },
    // ─────────────────────────────────────────── ICS ───────────────────────────────────────────
    {
      kind: "read",
      name: "ICS · exportBookingsIcs: título clínico del turno",
      cells: {
        XT: "deny",
        OWNER: "ok",
        BASIC: { exp: "deny", note: "sin título" },
        ASSISTANT: "deny",
        BILLING: "deny",
        ADMIN: { exp: "deny", note: "sin clinical.read" },
        CO_OWNER: { exp: "deny", note: "C-HCR9 (R-AG): el turno es del Titular; `full` = datos" },
        GENERAL: "ok",
        SUPPORT: { exp: "deny", note: "según destino: soporte no tiene clinical.read" },
      },
      setup: async (fx) => {
        // En BASIC el turno es de OTRO profesional (el Titular): el básico ve la agenda pero no lo clínico.
        if (fx.col === "BASIC") fx.practitionerId = K.practitionerId;
        await fxBooking(fx, { title: "Titulo clinico S26b" });
      },
      seen: async (fx) => {
        const at = (await db.booking.findUniqueOrThrow({ where: { id: fx.bookingId as string } })).scheduledFor;
        const out = await exportBookingsIcs(await getActor(), { from: new Date(+at - 3_600_000), to: new Date(+at + 3_600_000) });
        // GENERAL: sin «Sesión» (no hay planes); vale para todas las columnas, ningún turno suelto lleva «Sesión».
        expect(out).not.toMatch(/Sesi[oó]n \d+\/\d+/);
        return out.includes("Titulo clinico S26b");
      },
    },
  ];

  beforeAll(async () => {
    db = ownerClient();
    K = await createEphemeralTenant(db, { vertical: "KINESIOLOGY", saasPlan: "CONSULTORIO" });
    Other = await createEphemeralTenant(db, { vertical: "KINESIOLOGY", saasPlan: "CONSULTORIO" });
    G = await createEphemeralTenant(db, { vertical: "GENERAL", saasPlan: "CONSULTORIO" });
    H = await createEphemeralTenant(db);
    basic = await addPractitioner(db, K, "PRACTITIONER");
    assistant = await addPractitioner(db, K, "ASSISTANT");
    billing = await addPractitioner(db, K, "BILLING");
    // T3c-1i: las columnas de T3 (las filas se insertan directo: K queda con más miembros de los que admite
    // Consultorio, y la fila de invitar lo sube a Clínica mientras dura la celda).
    admin = await addStaff(db, K, "ADMIN", { grantSettings: true, grantBilling: true });
    assistantCfg = await addStaff(db, K, "ASSISTANT", { grantSettings: true });
    proCfg = await addPractitioner(db, K, "PRACTITIONER");
    await db.membership.update({ where: { userId_tenantId: { userId: proCfg.userId, tenantId: K.tenantId } }, data: { grantSettings: true } });
    coOwner = await addCoOwner(db, K);
    fxSuperadminId = `test-user-sa-${uniqueSuffix()}`;
    portalUsers.push(fxSuperadminId);
    await db.userProfile.create({ data: { id: fxSuperadminId, email: `${fxSuperadminId}@test.local`, fullName: "Soporte S26b", isPlatformAdmin: true } });
    globalExerciseId = (
      await db.exercise.create({ data: { slug: `s26b-global-${uniqueSuffix()}`, name: "Global S26b", isBasic: true } })
    ).id;
    // Sesión de soporte REAL (BO): superadmin de H entra a K. La cookie se guarda y la columna SUPPORT la repone.
    await db.userProfile.update({ where: { id: H.userId }, data: { isPlatformAdmin: true } });
    asUser(H.userId);
    const s = await startSupport(K.tenantId, "Matriz de autorización S26b");
    if (!s.ok) throw new Error(`startSupport: ${s.error}`);
    supportCookie = cookies().get(SUPPORT_COOKIE)?.value ?? "";
    if (!supportCookie) throw new Error("startSupport no dejó la cookie de soporte");
    expect((await getActor()).support?.sessionId).toBe(s.data.sessionId);
    cookies().delete(SUPPORT_COOKIE);
  });

  afterAll(async () => {
    cookies().delete(SUPPORT_COOKIE);
    if (db && H) {
      await db.supportSession.updateMany({ where: { superadminId: H.userId, endedAt: null }, data: { endedAt: new Date(), endedReason: "test" } });
    }
    for (const t of [K, Other, G, H]) await t?.cleanup();
    if (portalUsers.length) await db?.userProfile.deleteMany({ where: { id: { in: portalUsers } } });
    if (globalExerciseId) await db?.exercise.delete({ where: { id: globalExerciseId } }).catch(() => {});
    await db?.$disconnect();
  });

  const LABEL: Record<Exp, string> = {
    ok: "✅",
    deny: "⛔ sin escribir / sin ver",
    ro: "RO (ok:false, intacto)",
    isolated: "opera el suyo, K intacto",
  };

  for (const row of ROWS_S26B) {
    for (const col of COLS) {
      const raw = row.cells[col];
      if (!raw) continue;
      const cell: Cell = typeof raw === "string" ? { exp: raw } : raw;
      const title = `${cell.fails ? `[${cell.fails}] ` : ""}${row.name} · ${col} → ${LABEL[cell.exp]}${cell.note ? ` (${cell.note})` : ""}`;
      (cell.fails ? it.fails : it)(title, async () => {
        if (cell.bookingDataAccess !== undefined) __setHcrBookingDataAccessForTests(cell.bookingDataAccess);
        try {
          const fx = await baseFx(col);
          await row.setup?.(fx);
          become(col);
          if (row.kind === "write") {
            const r = await row.act(fx);
            if (cell.exp === "ok") expect(r.ok, JSON.stringify(r)).toBe(true);
            if (cell.exp === "deny" || cell.exp === "ro") expect(r.ok, JSON.stringify(r)).toBe(false);
            expect(await row.effect(fx, db)).toBe(cell.exp === "ok");
          } else {
            expect(await row.seen(fx)).toBe(cell.exp === "ok");
          }
        } finally {
          __setHcrBookingDataAccessForTests(null);
        }
      });
    }
  }

  // INT-W2 · C-HCR1 + D-HCR-1 con `HCR_BOOKING_DATA_ACCESS` prendida: un turno no cancelado CONMIGO da `full` de DATOS,
  // y con `full` el profesional opera los turnos de ese paciente como el a cargo (y ve el canal de WhatsApp del turno,
  // que es dato de contacto). Las mismas filas, con la constante tal como quedó (sin override).
  for (const name of ["Turnos · updateBooking (reprogramar)", "Turnos · setBookingStatus (cancelar)", "WhatsApp · getBookingWhatsAppPanel (sección del drawer)"]) {
    it(`[HCR-V-INT-W2] ${name} · BASIC con SU turno y la ampliación prendida → ✅ (C-HCR1, D-HCR-1)`, async () => {
      const row = ROWS_S26B.find((r) => r.name === name);
      if (!row) throw new Error(`fila ${name}`);
      const fx = await baseFx("BASIC");
      await row.setup?.(fx);
      become("BASIC");
      if (row.kind === "write") {
        const r = await row.act(fx);
        expect(r.ok, JSON.stringify(r)).toBe(true);
        expect(await row.effect(fx, db)).toBe(true);
      } else {
        expect(await row.seen(fx)).toBe(true);
      }
    });
  }

  it("Ejercicios globales · KINE INDIVIDUAL (ex FREE) no asigna un global (enmienda EV0 de S26b)", async () => {
    const KF = await createEphemeralTenant(db, { vertical: "KINESIOLOGY", saasPlan: "INDIVIDUAL" });
    try {
      const patientId = await addPatient(db, KF);
      const p = await insertPlan(db, KF, { patientId, sessions: 1 });
      become("OWNER");
      asUser(KF.userId);
      const r = await addSessionExercise({ sessionId: p.sessionIds[0], exerciseId: globalExerciseId });
      expect(r.ok).toBe(false);
      expect(await db.sessionExercise.count({ where: { sessionId: p.sessionIds[0] } })).toBe(0);
    } finally {
      await KF.cleanup();
    }
  });

  // [HCR-CAP9] BC2 (C-HCR7, EV2-D15 enmendada, PA-4): el CUSTODIO de un profesional que se fue anula y enmienda sus
  // fichas; el Titular no (ve los datos del paciente, no su HC). Nació `it.fails`; lo dio vuelta R-HC (W2): el gate le
  // pasa la custodia del scope (`gate.custodyAuthorIds`, lib/clinical-visibility-*) a `voidDecision`/`amendDecision`/
  // `permissionsFor`, con K-VIS dando `full` por el grant vivo. El grant va por insert del owner: acá se mide la puerta
  // de anular/enmendar, no la de transferir (eso es [HCR-X*] de K-GRANT).
  it("[HCR-CAP9] el custodio anula y enmienda la ficha del profesional que se fue; el Titular no", async () => {
    const gone = await addPractitioner(db, K, "PRACTITIONER");
    const custodian = await addPractitioner(db, K, "PRACTITIONER");
    const patientId = await addPatient(db, K, { assignedPractitionerId: gone.practitionerId });
    const goneNote = async (body: string) =>
      (
        await db.clinicalNote.create({
          data: {
            tenantId: K.tenantId,
            patientId,
            kind: "EVOLUTION",
            body,
            occurredAt: new Date(Date.now() - 3_600_000),
            authorUserId: gone.userId,
            authorPractitionerId: gone.practitionerId,
            authorName: "Profesional que se fue",
            idempotencyKey: randomUUID(),
          },
          select: { id: true },
        })
      ).id;
    const toVoid = await goneNote("HCR-SENTINEL-NOTE-gone a anular");
    const toAmend = await goneNote("HCR-SENTINEL-NOTE-gone a enmendar");
    await db.membership.update({
      where: { userId_tenantId: { userId: gone.userId, tenantId: K.tenantId } },
      data: { disabledAt: new Date() },
    });
    await db.clinicalAccessGrant.create({
      data: {
        tenantId: K.tenantId,
        patientId,
        scope: "CUSTODY",
        authorPractitionerId: gone.practitionerId,
        granteePractitionerId: custodian.practitionerId,
        source: "CUSTODY_TRANSFER",
        createdByUserId: K.userId,
      },
    });

    // El Titular: ni anula ni enmienda lo ajeno (EV2-D15 enmendada, PA-4).
    become("OWNER");
    expect((await voidClinicalNote({ noteId: toVoid, expectedRevision: 1, reason: "Titular" })).ok).toBe(false);
    expect((await settle(amendClinicalNote({ noteId: toAmend, body: "Titular", idempotencyKey: randomUUID() }))).ok).toBe(false);
    expect(await db.clinicalNote.count({ where: { amendsNoteId: toAmend } })).toBe(0);

    // El custodio: anula y enmienda.
    asUser(custodian.userId);
    const v = await voidClinicalNote({ noteId: toVoid, expectedRevision: 1, reason: "Cargada por error" });
    expect(v.ok, JSON.stringify(v)).toBe(true);
    expect((await db.clinicalNote.findUniqueOrThrow({ where: { id: toVoid } })).voidedByUserId).toBe(custodian.userId);
    const a = await amendClinicalNote({ noteId: toAmend, body: "Aclaración del custodio", idempotencyKey: randomUUID() });
    expect(a.ok, JSON.stringify(a)).toBe(true);
    expect(await db.clinicalNote.count({ where: { amendsNoteId: toAmend, authorUserId: custodian.userId } })).toBe(1);
  });
});
