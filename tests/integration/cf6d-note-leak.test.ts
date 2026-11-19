/**
 * [CF6D-LEAK-B0..B7] CF6d W2 · QF-LEAK · centinela de C-QF-NOTE8 (b) (plan §37.9, Anexo D · D.4). Literal:
 *
 *   «(b) Centinela: ninguna respuesta del portal, la agenda del día, el drawer del turno, Recepción, Reportes, el CSV de
 *   pacientes ni la HC exportada contiene la nota.»
 *
 * Decisión de Martin (18-nov): la «Nota del consultorio» (`Patient.officeNote`) es interna y no clínica, se ve SOLO en el
 * perfil del paciente y el paciente no la ve nunca en ninguna parte (portal, mails, exports al paciente).
 *
 * Cómo: una ficha con `officeNote` = centinela (con su sello, `Patient_officeNote_stamp_check`), vinculada a una cuenta
 * del portal, con turnos (hoy con «Llegó», futuro y pasado) y una ficha clínica. Se llaman los SÍMBOLOS REALES que
 * alimentan cada superficie y se barre `JSON.stringify` de lo que devuelven (lo que viaja al browser o al archivo): el
 * centinela no puede aparecer. Solo se mockea la sesión (cookie / Supabase, `tests/helpers/integration-setup.ts`).
 *
 *   [CF6D-LEAK-B0] control positivo: el perfil (`getPatientCore`, C-QF-NOTE2) SÍ la trae, y el barrido la encuentra ahí
 *                  (sin esto, un centinela que no llegó a la base daría todo verde).
 *   [CF6D-LEAK-B1] portal del paciente: perfil (hub y consultorio), inicio, turnos (próximos, historial y detalle), pagos,
 *                  cuenta, plan, ejercicios, documentos, hub y la precarga del alta.
 *   [CF6D-LEAK-B2] agenda del día (`loadAgendaPage`, `listAgendaBookings`, `listBookingsInRange`), Titular y Secretaria.
 *   [CF6D-LEAK-B3] drawer del turno (`getPatientBookingsSummary`, `getPatientPlans`, `getPatientShareContact`,
 *                  `getBookingWhatsAppPanel`), Titular y Secretaria.
 *   [CF6D-LEAK-B4] Recepción (`/sala`, `listSalaBookings`), Titular y Secretaria.
 *   [CF6D-LEAK-B5] Reportes (los 4 bloques con el scope real del Titular).
 *   [CF6D-LEAK-B6] CSV de pacientes (`exportPatientsCsv`, todos y por ids) y el ICS de la agenda (`exportBookingsIcs`).
 *   [CF6D-LEAK-B7] HC impresa (`loadClinicalRecordForPrint`) y exportada (`exportClinicalRecordPdf` y la ficha en PDF, con
 *                  el texto real del PDF por `pdfPlainText`).
 *
 * Corre en los 3 roles: `npm run test:integration -- cf6d-note-leak` (kinesoft_app, RLS), `:owner` (BYPASSRLS = prod) y
 * `:service` (canal service del portal).
 */
import { describe, it, expect, beforeAll, afterAll, afterEach } from "vitest";
import { randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { getActor } from "@/lib/session";
import { memberCapabilitiesForActor } from "@/lib/authz";
import type { Capability } from "@/lib/capabilities";
import { toARDateKey } from "@/lib/datetime-ar";
import { dayWindow } from "@/lib/availability/day";
import { weekStartKey } from "@/lib/agenda-client-state";
// perfil (control positivo)
import { getPatientCore } from "@/lib/patients";
// portal
import { loadPortalClinicProfile, loadPortalProfile } from "@/lib/portal-profile-internal";
import { loadPortalClinicShell } from "@/lib/portal-clinic-shell-internal";
import { loadClinicHomeExtras } from "@/components/portal/clinic/home-data";
import { getPortalBookingDetail, getPortalBookings } from "@/lib/portal-bookings-internal";
import { getPortalPaymentsPage } from "@/lib/portal-payments-page-internal";
import { getPortalPayments } from "@/lib/portal-payments-internal";
import { getPortalAccount, getPortalAccountPage } from "@/lib/portal-account";
import { getPortalAuth, getPortalPlan } from "@/lib/portal";
import { getPortalExercisesView } from "@/lib/portal-exercises";
import { listPortalDocuments } from "@/lib/portal-documents-internal";
import { loadPortalHubContext, requirePortalPatient } from "@/lib/portal-identity-internal";
import { loadLinkedPatientPrefill } from "@/lib/portal-onboarding-prefill-internal";
import { getMyAccount } from "@/lib/patient-user-profile";
// agenda, drawer y Recepción
import { loadAgendaPage } from "@/lib/agenda-page-loader";
import { listAgendaBookings, listBookingsInRange } from "@/lib/bookings";
import { getPatientBookingsSummary } from "@/lib/patients";
import { getPatientPlans } from "@/lib/plans-read";
import { getPatientShareContact } from "@/lib/booking-share-actions";
import { getBookingWhatsAppPanel } from "@/lib/whatsapp-booking-actions";
import { listSalaBookings } from "@/lib/sala-bookings";
// Reportes
import { reportPeriodFor } from "@/lib/reports/report-period";
import { reportScopeFor } from "@/lib/reports/report-scope";
import { loadReportMoneyBlock } from "@/lib/reports/money-internal";
import { loadReportBookingsBlock } from "@/lib/reports/bookings-internal";
import { loadReportPatientsBlock } from "@/lib/reports/patients-internal";
import { loadReportReceivablesBlock } from "@/lib/reports/receivables-internal";
// exports
import { exportPatientsCsv } from "@/lib/patients-export-internal";
import { exportBookingsIcs } from "@/lib/bookings-export-internal";
import { loadClinicalRecordForPrint } from "@/lib/clinical-notes-print-internal";
import { exportClinicalRecordPdf, exportFichaDocument } from "@/lib/hc-export-internal";
import { pdfPlainText } from "@/tests/helpers/pdf-text";
import { asAnonymous, asUser } from "@/tests/helpers/actor";
import {
  addPatient,
  addPractitioner,
  createEphemeralTenant,
  ownerClient,
  uniqueSuffix,
  type EphemeralTenant,
} from "@/tests/helpers/tenant-factory";

const RUN = process.env.INTEGRATION === "1";
const T_OUT = 120_000;
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/** Serializa lo que devuelve un cargador (o el error que tiró: un mensaje de error tampoco puede llevar la nota). */
async function payload(label: string, fn: () => Promise<unknown>): Promise<{ label: string; json: string; value: unknown }> {
  try {
    const value = await fn();
    return { label, json: JSON.stringify(value ?? null) ?? "null", value };
  } catch (e) {
    const err = e instanceof Error ? { name: e.name, message: e.message, digest: (e as { digest?: unknown }).digest } : { e: String(e) };
    return { label, json: JSON.stringify({ threw: err }), value: undefined };
  }
}

describe.skipIf(!RUN)("[CF6D-LEAK-B] C-QF-NOTE8 (b) · la «Nota del consultorio» no sale por ninguna superficie", () => {
  let db: PrismaClient;
  let T: EphemeralTenant;
  let slug = "";
  let me = "";
  let patientId = "";
  let lastName = "";
  let secretaria: { userId: string; practitionerId: string };
  let bToday = "";
  let bFuture = "";
  let bPast = "";
  let noteId = "";
  let todayKey = "";
  const SENTINEL = `NOTA-CONSULTORIO-CENTINELA-${uniqueSuffix()}`;

  /** Ningún payload contiene el centinela (ni un pedazo distintivo: el sufijo único). */
  function expectClean(rows: Array<{ label: string; json: string }>) {
    const tail = SENTINEL.slice("NOTA-CONSULTORIO-".length);
    const leaks = rows.filter((r) => r.json.includes(SENTINEL) || r.json.includes(tail)).map((r) => r.label);
    expect(leaks, "superficies que llevan la «Nota del consultorio» (C-QF-NOTE8 (b))").toEqual([]);
  }

  beforeAll(async () => {
    db = ownerClient();
    // CLINICA: sala de espera y equipo (PL-1); Kinesiología: planes y ejercicios en el portal.
    T = await createEphemeralTenant(db, { vertical: "KINESIOLOGY", saasPlan: "CLINICA" });
    slug = (await db.tenant.findUniqueOrThrow({ where: { id: T.tenantId }, select: { slug: true } })).slug;
    secretaria = await addPractitioner(db, T, "ASSISTANT");

    me = `test-leak-${uniqueSuffix()}`;
    await db.userProfile.create({ data: { id: me, email: `${me}@test.local` } });
    lastName = `Centinela ${uniqueSuffix()}`;
    patientId = await addPatient(db, T, {
      firstName: "Nota",
      lastName,
      email: `${me}@test.local`,
      phone: "1155554444",
      assignedPractitionerId: T.practitionerId,
    });
    await db.patient.update({
      where: { id: patientId },
      data: { userId: me, officeNote: SENTINEL, officeNoteUpdatedAt: new Date(), officeNoteUpdatedByUserId: T.userId },
    });

    const now = Date.now();
    const mk = async (when: Date, status: "CONFIRMED" | "COMPLETED", extra: { arrivedAt?: Date } = {}) =>
      (
        await db.booking.create({
          data: {
            tenantId: T.tenantId,
            patientId,
            practitionerId: T.practitionerId,
            serviceId: T.serviceId,
            scheduledFor: when,
            durationMin: 45,
            status,
            copagoCents: 8_000_00,
            idempotencyKey: randomUUID(),
            ...extra,
          },
          select: { id: true },
        })
      ).id;
    const todayAt = new Date(now + 10 * 60_000);
    todayKey = toARDateKey(todayAt);
    bToday = await mk(todayAt, "CONFIRMED", { arrivedAt: new Date(now) });
    bFuture = await mk(new Date(now + 3 * DAY), "CONFIRMED");
    bPast = await mk(new Date(now - 4 * DAY), "COMPLETED");

    noteId = `leak-note-${uniqueSuffix()}`;
    await db.clinicalNote.create({
      data: {
        id: noteId,
        tenantId: T.tenantId,
        patientId,
        kind: "FIRST_VISIT",
        title: "Ingreso",
        body: "Dolor lumbar 6/10",
        occurredAt: new Date(now - 4 * DAY),
        authorUserId: T.userId,
        authorPractitionerId: T.practitionerId,
        authorName: "Kine leak",
        idempotencyKey: randomUUID(),
      },
    });
  }, T_OUT);

  afterEach(() => asAnonymous());

  afterAll(async () => {
    asAnonymous();
    if (db) {
      await T?.cleanup();
      await db.userProfile.deleteMany({ where: { id: me } }).catch(() => {});
      await db.$disconnect();
    }
  }, T_OUT);

  it("[CF6D-LEAK-B0] control positivo: la nota está en la base y el perfil (C-QF-NOTE2) la trae", async () => {
    const row = await db.patient.findUniqueOrThrow({ where: { id: patientId }, select: { officeNote: true } });
    expect(row.officeNote).toBe(SENTINEL);
    asUser(T.userId);
    const core = await payload("perfil", () => getPatientCore(patientId));
    expect(core.json).toContain(SENTINEL); // el barrido la ve donde corresponde: `expectClean` no puede ser vacuo
    expect((core.value as { officeNoteView?: { text?: string } | null } | null)?.officeNoteView?.text).toBe(SENTINEL);
    // [CF6D-ZF1-5] ZA-2 de CF6d (= W3-REV-7): la rama `full` mandaba también las 3 columnas crudas de M40 (`...patient`): el
    // texto dos veces en el RSC y el userId del editor. Solo `officeNoteView`: el centinela UNA vez y sin las columnas.
    expect(core.json.split(SENTINEL).length - 1).toBe(1);
    for (const k of ["officeNote", "officeNoteUpdatedAt", "officeNoteUpdatedByUserId"]) {
      expect(Object.prototype.hasOwnProperty.call(core.value as object, k), k).toBe(false);
    }
    expect(core.json).not.toContain("officeNoteUpdatedByUserId");
  }, T_OUT);

  it("[CF6D-LEAK-B1] portal del paciente: perfil, inicio, turnos, pagos y el resto de sus lecturas", async () => {
    asUser(me);
    const ref = await requirePortalPatient(slug);
    expect(ref).not.toBeNull(); // la sesión del paciente resuelve (si no, todo daría null y pasaría en vacío)
    const rows = [
      await payload("portal.perfil (hub)", () => loadPortalProfile()),
      await payload("portal.perfil (consultorio)", () => loadPortalClinicProfile(slug)),
      await payload("portal.shell", () => loadPortalClinicShell(slug)),
      await payload("portal.inicio", () => loadClinicHomeExtras(slug, { plan: true })),
      await payload("portal.turnos.proximos", () => getPortalBookings(slug, "proximos")),
      await payload("portal.turnos.historial", () => getPortalBookings(slug, "historial")),
      await payload("portal.turno.detalle", () => getPortalBookingDetail(slug, bFuture)),
      await payload("portal.turno.detalle.pasado", () => getPortalBookingDetail(slug, bPast)),
      await payload("portal.pagos", () => getPortalPaymentsPage(slug)),
      await payload("portal.pagos.dto", () => getPortalPayments(slug)),
      await payload("portal.cuenta", () => getPortalAccount(slug)),
      await payload("portal.cuenta.page", () => getPortalAccountPage(slug)),
      await payload("portal.plan", () => getPortalPlan(slug)),
      await payload("portal.ejercicios", () => getPortalExercisesView(slug)),
      await payload("portal.documentos", () => (ref ? listPortalDocuments(ref) : Promise.resolve(null))),
      await payload("portal.hub", () => loadPortalHubContext()),
      await payload("portal.auth", () => getPortalAuth()),
      await payload("portal.mi-cuenta", () => getMyAccount()),
      await payload("portal.alta.precarga", () => loadLinkedPatientPrefill(me, `/portal/c/${slug}`)),
    ];
    const by = Object.fromEntries(rows.map((r) => [r.label, r]));
    // Anti-false-green: las cuatro del contrato devolvieron datos de ESTA ficha (no null ni un throw).
    expect(by["portal.perfil (consultorio)"].value).toBeTruthy();
    expect(by["portal.perfil (consultorio)"].json).toContain(lastName);
    expect(by["portal.inicio"].value).toBeTruthy();
    expect(by["portal.turnos.proximos"].json).toContain(bFuture);
    expect(by["portal.turnos.historial"].json).toContain(bPast);
    expect(by["portal.turno.detalle"].value).toBeTruthy();
    expect(by["portal.pagos"].value).toBeTruthy();
    expect(by["portal.alta.precarga"].json).toContain(lastName);
    expectClean(rows);
  }, T_OUT);

  it("[CF6D-LEAK-B2] agenda del día (Titular y Secretaria)", async () => {
    const win = dayWindow(todayKey);
    const rows: Array<{ label: string; json: string }> = [];
    for (const [who, uid] of [["titular", T.userId], ["secretaria", secretaria.userId]] as const) {
      asUser(uid);
      const actor = await getActor();
      const page = await payload(`${who}.loadAgendaPage`, () => loadAgendaPage(actor, { monday: weekStartKey(todayKey), patientId }));
      expect(page.json, `${who}: la agenda trae el turno de hoy`).toContain(bToday);
      rows.push(page);
      const list = await payload(`${who}.listAgendaBookings`, () => listAgendaBookings({ from: win.start, to: win.end }));
      expect(list.json).toContain(bToday);
      rows.push(list);
      // La completa trae la ficha ENTERA al proceso (`patient: { include }`, QF-LEAK-H1): lo que sale tiene que estar limpio.
      const full = await payload(`${who}.listBookingsInRange`, () => listBookingsInRange({ from: win.start, to: win.end }));
      expect(full.json).toContain(bToday);
      rows.push(full);
    }
    expectClean(rows);
  }, T_OUT);

  it("[CF6D-LEAK-B3] drawer del turno (Titular y Secretaria)", async () => {
    const rows: Array<{ label: string; json: string }> = [];
    for (const [who, uid] of [["titular", T.userId], ["secretaria", secretaria.userId]] as const) {
      asUser(uid);
      const summary = await payload(`${who}.getPatientBookingsSummary`, () => getPatientBookingsSummary(patientId));
      expect(summary.json).toContain(bPast);
      rows.push(summary);
      rows.push(await payload(`${who}.getPatientPlans`, () => getPatientPlans({ patientId })));
      const share = await payload(`${who}.getPatientShareContact`, () => getPatientShareContact(patientId));
      rows.push(share);
      rows.push(await payload(`${who}.getBookingWhatsAppPanel`, () => getBookingWhatsAppPanel(bToday)));
    }
    expectClean(rows);
  }, T_OUT);

  it("[CF6D-LEAK-B4] Recepción /sala (Titular y Secretaria)", async () => {
    const win = dayWindow(todayKey);
    const rows: Array<{ label: string; json: string }> = [];
    for (const [who, uid] of [["titular", T.userId], ["secretaria", secretaria.userId]] as const) {
      asUser(uid);
      const sala = await payload(`${who}.listSalaBookings`, () => listSalaBookings({ from: win.start, to: win.end }));
      expect(sala.json, `${who}: la sala trae el turno de hoy`).toContain(bToday);
      rows.push(sala);
    }
    expectClean(rows);
  }, T_OUT);

  it("[CF6D-LEAK-B5] Reportes (los 4 bloques, scope real del Titular)", async () => {
    asUser(T.userId);
    const actor = await getActor();
    const caps: ReadonlySet<Capability> = await memberCapabilitiesForActor(actor);
    const teamIds = (await db.practitioner.findMany({ where: { tenantId: T.tenantId }, select: { id: true } })).map((p) => p.id);
    const scope = reportScopeFor(
      { caps, practitionerId: actor.practitionerId, support: !!actor.support },
      { requestedPro: null, teamPractitionerIds: teamIds },
    );
    const period = reportPeriodFor({ period: "mes", date: null, from: null, to: null, pro: null }, todayKey);
    const now = new Date();
    const base = { tenantId: T.tenantId, scope, period };
    const rows = [
      await payload("reportes.plata", () => loadReportMoneyBlock(base)),
      await payload("reportes.turnos", () => loadReportBookingsBlock({ ...base, now })),
      await payload("reportes.pacientes", () => loadReportPatientsBlock({ ...base, now })),
      await payload("reportes.por-cobrar", () => loadReportReceivablesBlock({ tenantId: T.tenantId, scope, now })),
    ];
    for (const r of rows) expect(r.json, `${r.label} no tiró`).not.toContain('"threw"');
    expect(rows[1].value).toBeTruthy();
    expectClean(rows);
  }, T_OUT);

  it("[CF6D-LEAK-B6] CSV de pacientes y el ICS de la agenda", async () => {
    asUser(T.userId);
    const actor = await getActor();
    const all = await payload("csv.pacientes", () => exportPatientsCsv(actor, { archived: "include" }));
    expect(all.json).toContain(lastName); // la fila de la ficha está en el CSV
    const byIds = await payload("csv.pacientes.ids", () => exportPatientsCsv(actor, { ids: [patientId] }));
    expect(byIds.json).toContain(lastName);
    const ics = await payload("ics.agenda", () => exportBookingsIcs(actor, { from: new Date(Date.now() - 7 * DAY), to: new Date(Date.now() + 7 * DAY) }));
    expect(ics.json).toContain("BEGIN:VCALENDAR");
    expectClean([all, byIds, ics]);
  }, T_OUT);

  it("[CF6D-LEAK-B7] HC impresa y exportada (PDF de la historia y de la ficha, texto real del PDF)", async () => {
    asUser(T.userId);
    const actor = await getActor();
    const print = await payload("hc.imprimir", () => loadClinicalRecordForPrint(actor, patientId));
    expect(print.json).toContain(lastName);
    expect(print.json).toContain("Dolor lumbar 6/10");

    const record = await exportClinicalRecordPdf(actor, patientId);
    expect(record.kind).toBe("ok");
    const recordText = record.kind === "ok" ? pdfPlainText(record.bytes) : "";
    expect(recordText).toContain("Dolor lumbar 6/10"); // el lector de PDF lee de verdad (si no, «no contiene» es vacuo)

    const ficha = await exportFichaDocument(actor, { patientId, noteId, format: "pdf" });
    expect(ficha.kind).toBe("ok");
    const fichaText = ficha.kind === "ok" ? pdfPlainText(ficha.bytes) : "";
    expect(fichaText).toContain("Dolor lumbar 6/10");

    expectClean([
      print,
      { label: "hc.pdf.texto", json: recordText },
      { label: "hc.pdf.bytes", json: record.kind === "ok" ? Buffer.from(record.bytes).toString("latin1") : "" },
      { label: "hc.ficha.pdf.texto", json: fichaText },
    ]);
  }, T_OUT);
});
