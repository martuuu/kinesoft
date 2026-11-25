/**
 * GA WA2 · W2b [GA-WA2-CONS] Consentimiento por defecto (B2, D-WA2-10..12) y los flags que pretildan la casilla, contra
 * Postgres real y en los dos roles (`kinesoft_app` con RLS y owner BYPASSRLS). Diseño `wip-20/ga-wa2-design.md` §B
 * «Consentimiento por defecto (B2)» y §A «Adopción» (comparaciones con `phoneKey`).
 *
 * Símbolos REALES: `whatsAppPatientUiFlags` (`lib/whatsapp-patient-ui-internal.ts`), `setWhatsAppConsentDefault`,
 * `setPatientWhatsAppConsent`, `setMyWhatsAppConsent` / `getMyWhatsAppConsent`, `writeWaConsentInTx`,
 * `getPatientWhatsAppConsentState`, `getPublicClinic` y `submitPublicBooking` (canal de servicio, sin Actor). Se mockea
 * solo lo externo: el rate-limit, y se cuentan las sentencias del cliente de Prisma.
 *
 * Fija:
 *   - CONS1 los flags `{ active, consentDefault }`: el default solo cuenta con un remitente activo.
 *   - CONS2 prender el default desde Configuración revalida el tag de las cuentas: un cache real no queda viejo.
 *   - CONS3 `preset` en el audit `patient.whatsapp_consent`: true solo si llegó tildada de entrada, el consultorio
 *     tiene el default prendido y la ficha estaba sin respuesta (un REVOKED nunca se pretilda).
 *   - CONS4 turnero de un profesional con SOLO su número activo → el wizard ofrece la casilla para él y el submit la
 *     guarda.
 *   - CONS5 consultorio con cuenta ACTIVE pero avisos apagados → no cae al número del profesional (D-WA2-1).
 *   - CONS6 `phoneKey`: `+54 9 11 …` y `011 15 …` son el mismo número al comparar el contacto de una ficha existente.
 *   - CONS7 el texto v1 sigue valiendo (D-WA2-12).
 *   - CONS8 con `WHATSAPP_MODE=off`: flags en false sin sentencias.
 */
import { vi, describe, it, expect, beforeAll, afterAll, afterEach } from "vitest";

vi.mock("@/lib/db", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/db")>();
  const { installQueryCounter } = await import("@/tests/helpers/query-counter");
  return { ...actual, ...installQueryCounter() };
});
vi.mock("@/lib/rate-limit", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/rate-limit")>()),
  rateLimit: async () => ({ ok: true, remaining: 99, retryAfterMs: 0 }),
}));

import { randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { measure } from "@/tests/helpers/query-counter";
import { asUser } from "@/tests/helpers/actor";
import { usePassthroughUnstableCache, useRealUnstableCache } from "@/tests/helpers/integration-setup";
import { installFakeGraph, connectFakeWhatsApp, type InstalledFakeGraph } from "@/tests/helpers/whatsapp-fake";
import {
  ownerClient,
  createEphemeralTenant,
  addService,
  addPatient,
  uniqueSuffix,
  type EphemeralTenant,
} from "@/tests/helpers/tenant-factory";
import { listPublicSlots, submitPublicBooking } from "@/lib/public-booking";
import { getPublicClinic } from "@/lib/public-booking-read-internal";
import type { SubmitPublicBookingInput } from "@/lib/public-booking-types";
import { whatsAppPatientUiFlags } from "@/lib/whatsapp-patient-ui-internal";
import { getPatientWhatsAppConsentState } from "@/lib/whatsapp-patient-ui";
import { setWhatsAppConsentDefault } from "@/lib/whatsapp-actions";
import { setPatientWhatsAppConsent } from "@/lib/whatsapp-consent-actions";
import { setMyWhatsAppConsent, getMyWhatsAppConsent } from "@/lib/portal-whatsapp-consent";
import { writeWaConsentInTx } from "@/lib/whatsapp/consent-internal";
import { PUBLIC_CONTACT_MISMATCH_NOTE } from "@/lib/public-booking-internal";
import { WA_CONSENT_DEFAULT_VERSION, WA_CONSENT_VERSION } from "@/lib/whatsapp/types";
import { localToARIso, toARDateKey, toARDow } from "@/lib/datetime-ar";

const RUN = process.env.INTEGRATION === "1";
const recorded = () =>
  (globalThis as unknown as { __kineQueryRecorder: { events: { query: string }[] } }).__kineQueryRecorder.events;
const digits8 = () => Math.floor(Math.random() * 1e8).toString().padStart(8, "0");
/** Celular AR único (`+54911` + 8 dígitos); nunca termina en un número mágico del simulador. */
const uniqueMobile = () => `+54911${String(Math.floor(Math.random() * 1e7)).padStart(7, "0")}${Math.floor(Math.random() * 9)}`;

/** Un día hábil (no domingo) entre 7 y 13 días adelante, en calendario AR. */
function futureWeekday(): string {
  for (let d = 7; ; d++) {
    const key = toARDateKey(new Date(Date.now() + d * 86_400_000));
    if (toARDow(new Date(localToARIso(`${key}T12:00:00`))) !== 0) return key;
  }
}

describe.skipIf(!RUN)("[GA-WA2-CONS] consentimiento por defecto y flags del paciente", () => {
  let db: PrismaClient;
  /** Staff y portal: cuenta del consultorio ACTIVE. */
  let T: EphemeralTenant;
  /** Turnero: SOLO el número propio del profesional principal. */
  let A: EphemeralTenant;
  /** Turnero: cuenta del consultorio ACTIVE con los dos avisos apagados + número propio con avisos. */
  let B: EphemeralTenant;
  let serviceA: string;
  let serviceB: string;
  let fake: InstalledFakeGraph;
  const portalUsers: string[] = [];
  const DAY = futureWeekday();
  let slotIdx = 0;

  const fakeMode = () => {
    vi.stubEnv("VERCEL_ENV", undefined as unknown as string);
    vi.stubEnv("VERCEL", undefined as unknown as string);
    vi.stubEnv("WHATSAPP_MODE", "fake");
  };
  const setDefault = (t: EphemeralTenant, on: boolean) =>
    db.tenant.update({
      where: { id: t.tenantId },
      data: on
        ? { waConsentDefault: true, waConsentDefaultAt: new Date(), waConsentDefaultByUserId: t.userId, waConsentDefaultVersion: WA_CONSENT_DEFAULT_VERSION }
        : { waConsentDefault: false },
    });
  const lastConsentAudit = async (tenantId: string, patientId: string) =>
    (
      await db.auditEvent.findFirstOrThrow({
        where: { tenantId, action: "patient.whatsapp_consent", entityId: patientId },
        orderBy: { createdAt: "desc" },
      })
    ).payload as Record<string, unknown>;

  async function nextSlot(t: EphemeralTenant, serviceId: string): Promise<string> {
    const slots = await listPublicSlots({ tenantSlug: t.slug, practitionerId: t.practitionerId, serviceId, date: DAY });
    const free = slots.filter((s) => s.available);
    const s = free[slotIdx++ % free.length];
    if (!s) throw new Error("sin horarios libres en el día de prueba");
    return s.iso;
  }

  async function turneroInput(
    t: EphemeralTenant,
    serviceId: string,
    o: { documentId: string; phone: string; email?: string; waConsent?: boolean; emergency?: { name: string; phone: string } }
  ): Promise<SubmitPublicBookingInput> {
    return {
      tenantSlug: t.slug,
      idempotencyKey: randomUUID(),
      practitionerId: t.practitionerId,
      serviceId,
      scheduledFor: await nextSlot(t, serviceId),
      patient: {
        firstName: "Ana",
        lastName: "Pérez",
        email: o.email ?? `ana-${randomUUID().slice(0, 8)}@test.local`,
        phone: o.phone,
        documentId: o.documentId,
        dateOfBirth: "1990-05-10",
        title: "Lumbalgia",
        ...(o.emergency ? { emergencyName: o.emergency.name, emergencyPhone: o.emergency.phone } : {}),
      },
      ...(o.waConsent === undefined ? {} : { waConsent: o.waConsent }),
    } as SubmitPublicBookingInput;
  }

  beforeAll(async () => {
    db = ownerClient();
    fake = installFakeGraph();
    T = await createEphemeralTenant(db);
    A = await createEphemeralTenant(db);
    B = await createEphemeralTenant(db);
    serviceA = await addService(db, A, { name: "Evaluación", durationMin: 30, priceCents: 0, maxConcurrent: 20 });
    serviceB = await addService(db, B, { name: "Evaluación", durationMin: 30, priceCents: 0, maxConcurrent: 20 });
    await connectFakeWhatsApp(db, T);
    await connectFakeWhatsApp(db, A, { practitionerId: A.practitionerId, autoBookingNotice: true, autoReminder: true });
    await connectFakeWhatsApp(db, B, { autoBookingNotice: false, autoReminder: false });
    await connectFakeWhatsApp(db, B, { practitionerId: B.practitionerId, autoBookingNotice: true, autoReminder: true });
  });
  afterEach(() => {
    usePassthroughUnstableCache();
    vi.unstubAllEnvs();
  });
  afterAll(async () => {
    fake?.uninstall();
    await T?.cleanup();
    await A?.cleanup();
    await B?.cleanup();
    if (portalUsers.length) await db?.userProfile.deleteMany({ where: { id: { in: portalUsers } } });
    await db?.$disconnect();
  });

  it("[GA-WA2-CONS1] flags: el default apagado/prendido, y sin remitente activo nunca pretilda", async () => {
    fakeMode();
    await setDefault(T, false);
    expect(await whatsAppPatientUiFlags(T.tenantId)).toEqual({ active: true, consentDefault: false });
    await setDefault(T, true);
    expect(await whatsAppPatientUiFlags(T.tenantId)).toEqual({ active: true, consentDefault: true });
    // Otro modo (la cuenta es `fake`): no hay remitente → tampoco se pretilda, aunque el default esté prendido.
    vi.stubEnv("WHATSAPP_MODE", "sandbox");
    expect(await whatsAppPatientUiFlags(T.tenantId)).toEqual({ active: false, consentDefault: false });
    await setDefault(T, false);
  });

  it("[GA-WA2-CONS2] prender el default desde Configuración revalida el cache de los flags", async () => {
    fakeMode();
    await setDefault(T, false);
    const cache = useRealUnstableCache();
    expect(await whatsAppPatientUiFlags(T.tenantId)).toEqual({ active: true, consentDefault: false });
    expect(cache.keyParts.some((k) => k.some((p) => p.includes("consent-default")))).toBe(true);
    // Cacheado: un cambio por fuera de la action (sin revalidar) no se ve.
    await setDefault(T, true);
    expect((await whatsAppPatientUiFlags(T.tenantId)).consentDefault).toBe(false);
    await setDefault(T, false);

    asUser(T.userId);
    const r = await setWhatsAppConsentDefault({ on: true, accept: true });
    expect(r, JSON.stringify(r)).toMatchObject({ ok: true });
    expect(await whatsAppPatientUiFlags(T.tenantId)).toEqual({ active: true, consentDefault: true });
    const off = await setWhatsAppConsentDefault({ on: false });
    expect(off.ok).toBe(true);
    expect((await whatsAppPatientUiFlags(T.tenantId)).consentDefault).toBe(false);
  });

  it("[GA-WA2-CONS3] `preset` en el audit: solo tildada de entrada, con el default prendido y la ficha sin respuesta", async () => {
    fakeMode();
    asUser(T.userId);
    const p1 = await addPatient(db, T, { phone: uniqueMobile() });
    const p2 = await addPatient(db, T, { phone: uniqueMobile() });
    const p3 = await addPatient(db, T, { phone: uniqueMobile() });

    // Default apagado: aunque la UI diga `preset`, no lo fue (no había casilla pretildada).
    await setDefault(T, false);
    expect((await setPatientWhatsAppConsent({ patientId: p1, granted: true, version: WA_CONSENT_VERSION, preset: true })).ok).toBe(true);
    expect(await lastConsentAudit(T.tenantId, p1)).toMatchObject({ status: "GRANTED", source: "STAFF", preset: false });

    await setDefault(T, true);
    expect((await setPatientWhatsAppConsent({ patientId: p2, granted: true, version: WA_CONSENT_VERSION, preset: true })).ok).toBe(true);
    expect(await lastConsentAudit(T.tenantId, p2)).toMatchObject({ status: "GRANTED", from: null, preset: true });
    // Sin `preset` (la tildó a mano, o «Editar paciente», D-WA2-11) → false.
    expect((await setPatientWhatsAppConsent({ patientId: p3, granted: true, version: WA_CONSENT_VERSION })).ok).toBe(true);
    expect(await lastConsentAudit(T.tenantId, p3)).toMatchObject({ preset: false });

    // Un REVOKED nunca se pretilda: volver a GRANTED con `preset` queda como false.
    expect((await setPatientWhatsAppConsent({ patientId: p2, granted: false, version: WA_CONSENT_VERSION })).ok).toBe(true);
    expect(await lastConsentAudit(T.tenantId, p2)).toMatchObject({ status: "REVOKED", preset: false });
    const w = await db.$transaction((tx) =>
      writeWaConsentInTx(tx, { tenantId: T.tenantId, patientId: p2, granted: true, version: WA_CONSENT_VERSION, source: "STAFF", byUserId: T.userId, actorId: T.userId, preset: true })
    );
    expect(w).toMatchObject({ ok: true, changed: true });
    expect(await lastConsentAudit(T.tenantId, p2)).toMatchObject({ status: "GRANTED", from: "REVOKED", preset: false });

    // Portal: la tarjeta dice `consentDefault` mientras la ficha no respondió; el alta pretildada queda con `preset`.
    const pp = await addPatient(db, T, { phone: uniqueMobile() });
    const user = `test-wa2c-${uniqueSuffix()}`;
    await db.userProfile.create({ data: { id: user, email: `${user}@test.local` } });
    portalUsers.push(user);
    await db.patient.update({ where: { id: pp }, data: { userId: user } });
    asUser(user);
    expect(await getMyWhatsAppConsent(T.slug)).toMatchObject({ status: null, consentDefault: true });
    expect((await setMyWhatsAppConsent({ slug: T.slug, granted: true, version: WA_CONSENT_VERSION, preset: true })).ok).toBe(true);
    expect(await lastConsentAudit(T.tenantId, pp)).toMatchObject({ status: "GRANTED", source: "PORTAL", preset: true });
    expect(await getMyWhatsAppConsent(T.slug)).toMatchObject({ status: "GRANTED", consentDefault: false });
    await setDefault(T, false);
  });

  it("[GA-WA2-CONS4] turnero de un profesional con SOLO su número activo → casilla para él y el submit la guarda", async () => {
    fakeMode();
    await setDefault(A, true);
    const c = await getPublicClinic(A.slug);
    expect(c?.whatsappNotices).toBe(true);
    expect(c?.whatsappNoticesByPractitioner).toEqual({ [A.practitionerId]: true });
    expect(c?.whatsappConsentDefault).toBe(true);
    expect(await whatsAppPatientUiFlags(A.tenantId, A.practitionerId, { purpose: "notices" })).toEqual({ active: true, consentDefault: true });
    // Sin profesional (null = solo el consultorio, que no tiene número): no hay remitente.
    expect(await whatsAppPatientUiFlags(A.tenantId, null, { purpose: "notices" })).toEqual({ active: false, consentDefault: false });

    const sub = digits8();
    const r = await submitPublicBooking(await turneroInput(A, serviceA, { documentId: `5${digits8()}`, phone: `011 15 ${sub}`, waConsent: true }));
    expect(r.ok, JSON.stringify(r)).toBe(true);
    if (!r.ok) return;
    expect(r.data.whatsappConsent).toBe("saved");
    const b = await db.booking.findUniqueOrThrow({ where: { id: r.data.bookingId }, select: { patientId: true } });
    expect(await db.patient.findUniqueOrThrow({ where: { id: b.patientId! } })).toMatchObject({
      waConsent: "GRANTED",
      waConsentSource: "TURNERO",
      waPhoneE164: `+54911${sub}`,
    });
    await setDefault(A, false);
  });

  it("[GA-WA2-CONS5] consultorio ACTIVE con los avisos apagados → no cae al número del profesional", async () => {
    fakeMode();
    await setDefault(B, true);
    const c = await getPublicClinic(B.slug);
    expect(c?.whatsappNotices).toBe(false);
    expect(c?.whatsappNoticesByPractitioner ?? {}).toEqual({});
    expect(c?.whatsappConsentDefault).toBe(false);
    expect(await whatsAppPatientUiFlags(B.tenantId, B.practitionerId, { purpose: "notices" })).toEqual({ active: false, consentDefault: false });
    // El canal (documentos, avisos manuales) sí está: sale por el número del consultorio.
    expect(await whatsAppPatientUiFlags(B.tenantId, B.practitionerId)).toEqual({ active: true, consentDefault: true });

    const r = await submitPublicBooking(await turneroInput(B, serviceB, { documentId: `6${digits8()}`, phone: `11${digits8()}`, waConsent: true }));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.data.whatsappConsent).toBe("unavailable");
    await setDefault(B, false);
  });

  it("[GA-WA2-CONS6] `phoneKey`: `+54 9 11 …` de la ficha y `011 15 …` tipeado son el mismo contacto", async () => {
    const sub = digits8();
    const emergencySub = digits8();
    const dni = `7${digits8()}`;
    const email = `ana-${randomUUID().slice(0, 8)}@test.local`;
    const pid = await addPatient(db, A, { firstName: "Ana", lastName: "Pérez", email, phone: `+54 9 11 ${sub.slice(0, 4)}-${sub.slice(4)}`, documentId: dni });
    await db.emergencyContact.create({ data: { patientId: pid, name: "Juan", phone: `+54911${emergencySub}` } });
    const r = await submitPublicBooking(
      await turneroInput(A, serviceA, { documentId: dni, phone: `011 15 ${sub}`, email, emergency: { name: "Juan", phone: `11 15 ${emergencySub}` } })
    );
    expect(r.ok, JSON.stringify(r)).toBe(true);
    if (!r.ok) return;
    const b = await db.booking.findUniqueOrThrow({ where: { id: r.data.bookingId }, select: { patientId: true, notes: true } });
    expect(b.patientId).toBe(pid);
    expect(b.notes ?? "").not.toContain(PUBLIC_CONTACT_MISMATCH_NOTE);
    expect(b.notes ?? "").not.toContain("Contacto de emergencia declarado online");

    // Un número distinto sigue siendo «contacto distinto».
    const r2 = await submitPublicBooking(await turneroInput(A, serviceA, { documentId: dni, phone: `011 15 ${digits8()}`, email }));
    expect(r2.ok).toBe(true);
    if (!r2.ok) return;
    const b2 = await db.booking.findUniqueOrThrow({ where: { id: r2.data.bookingId }, select: { notes: true } });
    expect(b2.notes ?? "").toContain(PUBLIC_CONTACT_MISMATCH_NOTE);
  });

  it("[GA-WA2-CONS7] el texto v1 sigue valiendo (D-WA2-12): no figura como versión vieja", async () => {
    fakeMode();
    asUser(T.userId);
    const phone = uniqueMobile();
    const pid = await addPatient(db, T, { phone });
    await db.patient.update({
      where: { id: pid },
      data: { waConsent: "GRANTED", waConsentAt: new Date(), waConsentSource: "STAFF", waConsentVersion: "wa-2026-10-v1", waPhoneE164: phone },
    });
    const s = await getPatientWhatsAppConsentState({ patientId: pid });
    expect(s).toMatchObject({ ok: true, data: { status: "GRANTED", versionOutdated: false, phoneChanged: false } });
  });

  it("[GA-WA2-CONS8] `WHATSAPP_MODE=off` → flags en false sin sentencias", async () => {
    vi.stubEnv("WHATSAPP_MODE", "off");
    await setDefault(T, true);
    const res = await measure(async () => {
      const r = await whatsAppPatientUiFlags(T.tenantId);
      const r2 = await whatsAppPatientUiFlags(A.tenantId, A.practitionerId, { purpose: "notices" });
      await new Promise((ok) => setImmediate(ok));
      return [r, r2];
    });
    expect(res.result).toEqual([
      { active: false, consentDefault: false },
      { active: false, consentDefault: false },
    ]);
    expect(recorded().map((e) => e.query)).toEqual([]);
    expect(res.m.statements).toBe(0);
    const c = await getPublicClinic(A.slug);
    expect(c).toMatchObject({ whatsappNotices: false, whatsappConsentDefault: false });
    await setDefault(T, false);
  });
});
