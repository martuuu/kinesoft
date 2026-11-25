/**
 * [GA-TEL-S1-*] GA WA2 · TEL-S1 (W2b; C-TEL-2, «Adopción» filas 1-10 y 15-16, D-TEL-2/3/4): los schemas del server de
 * los teléfonos que carga la gente pasan por `phoneField` / `phonePatchField` (`lib/phone-schema.ts`) y se GUARDAN en
 * E.164. Antes cada schema tenía su `z.string().min(6).max(30)` y el mismo número quedaba de tres formas en la base
 * («011 15 2345-6789», «1123456789», «+5491123456789»): los links `wa.me` y el remitente de WhatsApp no lo entendían.
 *
 * Sobre las actions REALES (`createPatient`, `updatePatient`, `submitPublicBooking`, `updateMyProfile`,
 * `requestPortalProfileChange`, `saveOnboardingClinic`), leyendo la fila que quedó. Lo viejo se lee tolerante (D-TEL-2,
 * sin backfill) y un teléfono que no viaja en la edición no se toca (D-TEL-4): un crudo viejo que no parsea no bloquea
 * guardar otra cosa. Corre igual en `test:integration` (kinesoft_app, RLS) y `:owner` (BYPASSRLS, como prod).
 */
import { vi, describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from "vitest";

vi.mock("@/lib/rate-limit", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/rate-limit")>();
  return { ...actual, rateLimit: async () => ({ ok: true, remaining: 99, retryAfterMs: 0 }) };
});

import { randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import {
  ownerClient,
  createEphemeralTenant,
  addService,
  addPatient,
  deleteTenantDeep,
  uniqueSuffix,
  type EphemeralTenant,
} from "@/tests/helpers/tenant-factory";
import { asAnonymous, asUser } from "@/tests/helpers/actor";
import { PHONE_COPY } from "@/lib/phone-schema";
import { createPatient, updatePatient } from "@/lib/patients";
import { listPublicSlots, submitPublicBooking } from "@/lib/public-booking";
import type { SubmitPublicBookingInput } from "@/lib/public-booking-types";
import { updateMyProfile } from "@/lib/patient-user-profile";
import { requestPortalProfileChange } from "@/lib/portal-profile";
import { parseStoredChanges } from "@/lib/patient-portal-requests-internal";
import { saveOnboardingClinic } from "@/lib/onboarding";
import { localToARIso, toARDateKey, toARDow } from "@/lib/datetime-ar";

const RUN = process.env.INTEGRATION === "1";

/** El mismo celular de AMBA dicho de varias formas: todas se guardan igual. */
const MOBILE_RAW = "011 15 2345-6789";
const MOBILE_E164 = "+5491123456789";
const LANDLINE_RAW = "011 4321-5678";
const LANDLINE_E164 = "+541143215678";
const CBA_LANDLINE_RAW = "0351 422-1234";
const CBA_LANDLINE_E164 = "+543514221234";
const FOREIGN_RAW = "+598 99 123 456";
const FOREIGN_E164 = "+59899123456";
/** Crudo viejo que no parsea (sin código de área): así hay filas en prod. */
const OLD_RAW = "4321-5678";

/** Un día hábil (no domingo) entre 7 y 13 días adelante, en calendario AR. */
function futureWeekday(): string {
  for (let d = 7; ; d++) {
    const key = toARDateKey(new Date(Date.now() + d * 86_400_000));
    if (toARDow(new Date(localToARIso(`${key}T12:00:00`))) !== 0) return key;
  }
}

describe.skipIf(!RUN)("[GA-TEL-S1] teléfonos en E.164 al escribir", () => {
  let db: PrismaClient;
  let T: EphemeralTenant;
  let serviceId: string;
  let slug: string;
  const users: string[] = [];
  const createdTenants: string[] = [];
  const DAY = futureWeekday();
  let slotIdx = 0;

  beforeAll(async () => {
    db = ownerClient();
    T = await createEphemeralTenant(db, { publicBookingEnabled: true });
    serviceId = await addService(db, T, { name: "Evaluación", durationMin: 30, priceCents: 0, maxConcurrent: 20 });
    slug = (await db.tenant.findUniqueOrThrow({ where: { id: T.tenantId }, select: { slug: true } })).slug;
  }, 60_000);
  afterAll(async () => {
    for (const id of createdTenants) await deleteTenantDeep(db, id);
    await T?.cleanup();
    if (users.length) {
      await db.patient.updateMany({ where: { userId: { in: users } }, data: { userId: null } });
      await db.userProfile.deleteMany({ where: { id: { in: users } } });
    }
    await db?.$disconnect();
  });
  beforeEach(() => asUser(T.userId));
  afterEach(() => asAnonymous());

  const phoneOf = async (id: string) =>
    (await db.patient.findUniqueOrThrow({ where: { id }, select: { phone: true } })).phone;

  // ─── Ficha del consultorio (filas 1-4) ────────────────────────────────────────────────────────────────────────────

  it("[GA-TEL-S1-1] alta del paciente: celular, fijo y extranjero se guardan en E.164 (principal y otros teléfonos)", async () => {
    const r = await createPatient({
      firstName: "Tel",
      lastName: "Alta",
      documentId: `9${uniqueSuffix().replace(/\D/g, "").slice(0, 7).padEnd(7, "1")}`,
      phone: MOBILE_RAW,
      // «11 2345-6789» y «+54 9 11 2345-6789» son el mismo celular: queda una vez; la celda vacía se ignora.
      otherPhones: [LANDLINE_RAW, FOREIGN_RAW, "", "11 2345-6789", "+54 9 11 2345-6789", CBA_LANDLINE_RAW],
    });
    expect(r.ok, JSON.stringify(r)).toBe(true);
    if (!r.ok) return;
    const row = await db.patient.findUniqueOrThrow({ where: { id: r.data.id }, select: { phone: true, otherPhones: true } });
    expect(row.phone).toBe(MOBILE_E164);
    expect(row.otherPhones).toEqual([LANDLINE_E164, FOREIGN_E164, MOBILE_E164, CBA_LANDLINE_E164]);

    const fijo = await createPatient({
      firstName: "Tel",
      lastName: "Fijo",
      documentId: `8${uniqueSuffix().replace(/\D/g, "").slice(0, 7).padEnd(7, "2")}`,
      phone: LANDLINE_RAW,
    });
    expect(fijo.ok, JSON.stringify(fijo)).toBe(true);
    if (fijo.ok) expect(await phoneOf(fijo.data.id)).toBe(LANDLINE_E164);

    const ext = await createPatient({
      firstName: "Tel",
      lastName: "Exterior",
      documentId: `7${uniqueSuffix().replace(/\D/g, "").slice(0, 7).padEnd(7, "3")}`,
      phone: FOREIGN_RAW,
    });
    expect(ext.ok, JSON.stringify(ext)).toBe(true);
    if (ext.ok) expect(await phoneOf(ext.data.id)).toBe(FOREIGN_E164);
  });

  it("[GA-TEL-S1-2] alta con un teléfono que no se entiende: rechazo con el copy de PHONE_COPY y no crea nada", async () => {
    const lastName = `SinArea${uniqueSuffix()}`;
    const r = await createPatient({ firstName: "Tel", lastName, documentId: "91919191", phone: OLD_RAW });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.fieldErrors?.phone).toEqual([PHONE_COPY.missingArea]);
    const other = await createPatient({ firstName: "Tel", lastName, documentId: "91919192", otherPhones: ["12"] });
    expect(other.ok).toBe(false);
    if (!other.ok) expect(other.fieldErrors?.otherPhones?.[0]).toBe(PHONE_COPY.invalid);
    expect(await db.patient.count({ where: { tenantId: T.tenantId, lastName } })).toBe(0);
  });

  it("[GA-TEL-S1-3] edición: sin el campo no toca el crudo viejo; «» lo borra; un valor nuevo va en E.164", async () => {
    const id = await addPatient(db, T, { phone: OLD_RAW });
    // D-TEL-4: el teléfono no viaja → guardar el nombre no lo valida ni lo toca (el crudo viejo no bloquea).
    const a = await updatePatient({ id, firstName: "Renombrada" });
    expect(a.ok, JSON.stringify(a)).toBe(true);
    expect(await phoneOf(id)).toBe(OLD_RAW);
    // Si viaja, se valida: el crudo viejo reenviado da el error (la UI no lo manda si no se editó).
    const b = await updatePatient({ id, phone: OLD_RAW });
    expect(b.ok).toBe(false);
    if (!b.ok) expect(b.fieldErrors?.phone).toEqual([PHONE_COPY.missingArea]);
    const c = await updatePatient({ id, phone: "11 2345 6789" });
    expect(c.ok, JSON.stringify(c)).toBe(true);
    expect(await phoneOf(id)).toBe(MOBILE_E164);
    const d = await updatePatient({ id, phone: "" });
    expect(d.ok, JSON.stringify(d)).toBe(true);
    expect(await phoneOf(id)).toBeNull();
  });

  // ─── Turnero (filas 5-6) ──────────────────────────────────────────────────────────────────────────────────────────

  async function nextSlot(): Promise<string> {
    asAnonymous();
    const slots = await listPublicSlots({ tenantSlug: slug, practitionerId: T.practitionerId, serviceId, date: DAY });
    const free = slots.filter((s) => s.available);
    const s = free[slotIdx++ % free.length];
    if (!s) throw new Error("sin horarios libres en el día de prueba");
    return s.iso;
  }
  async function submit(patient: Partial<SubmitPublicBookingInput["patient"]>) {
    const scheduledFor = await nextSlot();
    asAnonymous();
    return submitPublicBooking({
      tenantSlug: slug,
      idempotencyKey: randomUUID(),
      practitionerId: T.practitionerId,
      serviceId,
      scheduledFor,
      patient: {
        firstName: "Turnero",
        lastName: `Tel${uniqueSuffix()}`,
        email: `tel-${randomUUID().slice(0, 8)}@test.local`,
        documentId: `6${uniqueSuffix().replace(/\D/g, "").slice(0, 7).padEnd(7, "4")}`,
        dateOfBirth: "1990-05-10",
        title: "Lumbalgia",
        notes: "Dolor lumbar",
        ...patient,
      },
    });
  }
  const bookingPatient = async (bookingId: string) => {
    const b = await db.booking.findUniqueOrThrow({ where: { id: bookingId }, select: { patientId: true } });
    return db.patient.findUniqueOrThrow({
      where: { id: b.patientId! },
      select: { phone: true, emergency: { select: { phone: true } } },
    });
  };

  it("[GA-TEL-S1-4] turnero: el celular y la emergencia se guardan en E.164; un extranjero entra", async () => {
    const r = await submit({ phone: MOBILE_RAW, emergencyName: "Marta", emergencyPhone: CBA_LANDLINE_RAW });
    expect(r.ok, JSON.stringify(r)).toBe(true);
    if (!r.ok) return;
    const p = await bookingPatient(r.data.bookingId);
    expect(p.phone).toBe(MOBILE_E164);
    expect(p.emergency.map((e) => e.phone)).toEqual([CBA_LANDLINE_E164]);

    const ext = await submit({ phone: FOREIGN_RAW });
    expect(ext.ok, JSON.stringify(ext)).toBe(true);
    if (ext.ok) expect((await bookingPatient(ext.data.bookingId)).phone).toBe(FOREIGN_E164);
  });

  it("[GA-TEL-S1-5] turnero: un fijo en «Celular» se rechaza con el copy de PHONE_COPY y no crea la ficha", async () => {
    const lastName = `Fijo${uniqueSuffix()}`;
    const r = await submit({ lastName, phone: LANDLINE_RAW });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(JSON.stringify(r.fieldErrors)).toContain(PHONE_COPY.landlineForWa);
    // La emergencia admite fijos, pero no basura.
    const bad = await submit({ lastName, phone: MOBILE_RAW, emergencyName: "Marta", emergencyPhone: OLD_RAW });
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(JSON.stringify(bad.fieldErrors)).toContain(PHONE_COPY.missingArea);
    expect(await db.patient.count({ where: { tenantId: T.tenantId, lastName } })).toBe(0);
  });

  // ─── Portal (filas 7-10) ──────────────────────────────────────────────────────────────────────────────────────────

  async function account(): Promise<string> {
    const id = `ga-tel-${uniqueSuffix()}`;
    await db.userProfile.create({ data: { id, email: `${id}@test.local`, fullName: "Lucía Paciente" } });
    users.push(id);
    return id;
  }
  const PROFILE = { firstName: "Lucía", lastName: "Fernández", documentId: "34.567.890", dateOfBirth: "1989-03-14" };
  const accountPhone = async (userId: string) =>
    (await db.patientUserProfile.findUniqueOrThrow({ where: { userId }, select: { phone: true } })).phone;

  it("[GA-TEL-S1-6] cuenta del paciente: guarda E.164; sin el campo no toca el crudo viejo; vacío es «Cargá el teléfono.»", async () => {
    const userId = await account();
    asUser(userId);
    const a = await updateMyProfile({ ...PROFILE, phone: MOBILE_RAW });
    expect(a.ok, JSON.stringify(a)).toBe(true);
    expect(await accountPhone(userId)).toBe(MOBILE_E164);

    await db.patientUserProfile.update({ where: { userId }, data: { phone: OLD_RAW } });
    const b = await updateMyProfile({ ...PROFILE, firstName: "Lu" });
    expect(b.ok, JSON.stringify(b)).toBe(true);
    expect(await accountPhone(userId)).toBe(OLD_RAW);

    const c = await updateMyProfile({ ...PROFILE, phone: "" });
    expect(c.ok).toBe(false);
    if (!c.ok) expect(c.fieldErrors?.phone).toEqual([PHONE_COPY.required]);
    const d = await updateMyProfile({ ...PROFILE, phone: OLD_RAW });
    expect(d.ok).toBe(false);
    if (!d.ok) expect(d.fieldErrors?.phone).toEqual([PHONE_COPY.missingArea]);
    expect(await accountPhone(userId)).toBe(OLD_RAW);
  });

  it("[GA-TEL-S1-7] pedido de cambio del portal: teléfono y emergencia en E.164; uno sin área se rechaza; lo viejo se sigue leyendo", async () => {
    const userId = await account();
    const patientId = await addPatient(db, T, {});
    await db.patient.update({ where: { id: patientId }, data: { userId } });
    asUser(userId);
    const bad = await requestPortalProfileChange({ tenantSlug: slug, changes: { phone: OLD_RAW } });
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.fieldErrors?.phone).toEqual([PHONE_COPY.missingArea]);

    const r = await requestPortalProfileChange({
      tenantSlug: slug,
      changes: { phone: LANDLINE_RAW, emergencyContact: { name: "Marta", relation: null, phone: MOBILE_RAW } },
    });
    expect(r.ok, JSON.stringify(r)).toBe(true);
    const row = await db.patientChangeRequest.findFirstOrThrow({ where: { patientId, status: "PENDING" } });
    expect(row.changes).toMatchObject({ phone: LANDLINE_E164, emergencyContact: { name: "Marta", phone: MOBILE_E164 } });

    // D-TEL-2: un pedido guardado antes de WA2 con el crudo sigue siendo un pedido válido para el consultorio.
    expect(parseStoredChanges({ phone: OLD_RAW, emergencyContact: { name: "Ana", phone: "4444-5555" } })).toMatchObject({
      phone: OLD_RAW,
    });
  });

  // ─── Alta del consultorio (filas 15-16) ───────────────────────────────────────────────────────────────────────────

  it("[GA-TEL-S1-8] onboarding: teléfono (cualquiera) y WhatsApp (celular) del consultorio en E.164; WhatsApp fijo se rechaza", async () => {
    const userId = `test-user-onb-tel-${uniqueSuffix()}`;
    users.push(userId);
    asUser(userId);
    const bad = await saveOnboardingClinic({ acceptLegal: true, name: "Consultorio Tel", whatsapp: LANDLINE_RAW });
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.fieldErrors?.whatsapp).toEqual([PHONE_COPY.landlineForWa]);

    const r = await saveOnboardingClinic({
      acceptLegal: true,
      name: "Consultorio Tel",
      phone: LANDLINE_RAW,
      whatsapp: MOBILE_RAW,
    });
    expect(r.ok, JSON.stringify(r)).toBe(true);
    if (!r.ok) return;
    createdTenants.push(r.data.tenantId);
    const t = await db.tenant.findUniqueOrThrow({ where: { id: r.data.tenantId }, select: { phone: true, whatsapp: true } });
    expect(t).toEqual({ phone: LANDLINE_E164, whatsapp: MOBILE_E164 });
  });
});
