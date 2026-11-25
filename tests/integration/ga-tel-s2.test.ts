/**
 * GA WA2 · TEL-S2 (C-TEL-2, D-TEL-2, D-TEL-3, filas 11-14 y 17-20 de «Adopción»): los schemas de server de los
 * teléfonos del consultorio, de las sedes, del contacto del profesional (Mi agenda), de Plataforma, del lead de la web y
 * del ticket de sesión pasan a `phoneField` / `phonePatchField` (`lib/phone-schema.ts`). Antes cada uno tenía su
 * `z.string()`: el teléfono del consultorio y de la sede se guardaban como los escribió la persona, Plataforma con un
 * regex suelto, y el mismo número quedaba de tres formas. Ahora: siempre E.164 al escribir, lectura tolerante (lo viejo
 * no se reescribe: sin backfill).
 *
 * Corren las actions REALES con el `getActor()` real contra Postgres (solo se mockean la sesión, `next/headers` y
 * `next/cache` en integration-setup.ts). Se corre con los dos roles: el resultado tiene que ser el mismo.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { PrismaClient } from "@prisma/client";
import {
  addPractitioner,
  createEphemeralTenant,
  ownerClient,
  uniqueSuffix,
  type EphemeralTenant,
} from "@/tests/helpers/tenant-factory";
import { asAnonymous, asUser } from "@/tests/helpers/actor";
import { PHONE_COPY } from "@/lib/phone-schema";
import { __setEmailTransportForTests, type SendEmailInput, type SendEmailResult } from "@/lib/email";
import { __rateLimitInternals } from "@/lib/rate-limit";

vi.mock("@/lib/two-factor-step-up", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/two-factor-step-up")>()),
  requireStepUp: async () => {},
}));

const RUN = process.env.INTEGRATION === "1";
const INBOX = "soporte-gatels2@test.local";
const MARK = `gatels2${Date.now().toString(36)}`;

const mail = {
  sent: [] as SendEmailInput[],
  transport: async (i: SendEmailInput): Promise<SendEmailResult> => {
    mail.sent.push(i);
    return { ok: true, transport: "resend", providerId: `re_${mail.sent.length}` };
  },
};

function fd(fields: Record<string, string>): FormData {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) f.set(k, v);
  return f;
}

describe.skipIf(!RUN)("[GA-TEL-S2] teléfonos en E.164 al escribir (C-TEL-2)", () => {
  let db: PrismaClient;
  let A: EphemeralTenant;
  let S: EphemeralTenant;
  let pro: { userId: string; practitionerId: string };
  const users: string[] = [];
  const prevInbox = process.env.PLATFORM_INBOX_EMAIL;
  const s = uniqueSuffix();
  let n = 0;
  const email = () => `${MARK}-${++n}@test.local`;

  const tenantRow = (id: string) =>
    db.tenant.findUniqueOrThrow({ where: { id }, select: { phone: true, whatsapp: true, publicEmail: true, updatedAt: true } });

  beforeAll(async () => {
    db = ownerClient();
    A = await createEphemeralTenant(db);
    S = await createEphemeralTenant(db);
    await db.userProfile.update({ where: { id: S.userId }, data: { isPlatformAdmin: true } });
    const p = await addPractitioner(db, A, "PRACTITIONER");
    pro = { userId: p.userId, practitionerId: p.practitionerId };
  });

  afterAll(async () => {
    if (prevInbox === undefined) delete process.env.PLATFORM_INBOX_EMAIL;
    else process.env.PLATFORM_INBOX_EMAIL = prevInbox;
    __setEmailTransportForTests(null);
    if (db) {
      const rows = await db.supportThread.findMany({
        where: { kind: "LEAD", OR: [{ leadEmail: { startsWith: MARK } }, { createdById: { in: users } }] },
        select: { id: true },
      });
      const ids = rows.map((r) => r.id);
      await db.emailLog.deleteMany({ where: { entityId: { in: ids } } });
      await db.supportTicketNote.deleteMany({ where: { threadId: { in: ids } } });
      await db.supportMessage.deleteMany({ where: { threadId: { in: ids } } });
      await db.supportThreadRead.deleteMany({ where: { threadId: { in: ids } } });
      await db.supportThread.deleteMany({ where: { id: { in: ids } } });
    }
    await A?.cleanup();
    await S?.cleanup();
    if (db) {
      if (users.length) {
        await db.userPreferences.deleteMany({ where: { userId: { in: users } } });
        await db.userProfile.deleteMany({ where: { id: { in: users } } });
      }
      await db.$disconnect();
    }
  });

  beforeEach(() => {
    process.env.PLATFORM_INBOX_EMAIL = INBOX;
    mail.sent.length = 0;
    __setEmailTransportForTests(mail.transport);
    __rateLimitInternals.reset();
  });
  afterEach(() => __setEmailTransportForTests(null));

  it("[GA-TEL-S2-1] contacto del consultorio: teléfono (any) y WhatsApp (mobile) en E.164; fijo como WhatsApp rechazado; extranjero aceptado; ausente = no tocar", async () => {
    asUser(A.userId);
    const { updateClinicContact } = await import("@/lib/clinic-contact");
    const r = await updateClinicContact(
      { phone: "0341 455-1234", whatsapp: "341 15 555-1234", publicEmail: `c-${s}@consultorio.test` },
      (await tenantRow(A.tenantId)).updatedAt.toISOString()
    );
    expect(r.ok).toBe(true);
    expect(await tenantRow(A.tenantId)).toMatchObject({ phone: "+543414551234", whatsapp: "+5493415551234" });

    const fixed = await updateClinicContact(
      { phone: "0341 455-1234", whatsapp: "0341 455-1234", publicEmail: `c-${s}@consultorio.test` },
      (await tenantRow(A.tenantId)).updatedAt.toISOString()
    );
    expect(fixed).toMatchObject({ ok: false, error: PHONE_COPY.landlineForWa, fieldErrors: { whatsapp: [PHONE_COPY.landlineForWa] } });

    const noArea = await updateClinicContact(
      { phone: "455-1234", whatsapp: "", publicEmail: "" },
      (await tenantRow(A.tenantId)).updatedAt.toISOString()
    );
    expect(noArea).toMatchObject({ ok: false, fieldErrors: { phone: [PHONE_COPY.missingArea] } });

    // D-TEL-3: un extranjero con «+» sirve para WhatsApp. D-TEL-4: el teléfono que no viaja no se toca.
    const foreign = await updateClinicContact(
      { whatsapp: "+598 99 123 456", publicEmail: `c-${s}@consultorio.test` },
      (await tenantRow(A.tenantId)).updatedAt.toISOString()
    );
    expect(foreign).toMatchObject({ ok: true, data: { changed: ["whatsapp"] } });
    expect(await tenantRow(A.tenantId)).toMatchObject({ phone: "+543414551234", whatsapp: "+59899123456" });

    // Lectura tolerante: un valor viejo crudo se lee tal cual y un guardado sin tocarlo no falla.
    await db.tenant.update({ where: { id: A.tenantId }, data: { phone: "4555 viejo" } });
    const untouched = await updateClinicContact(
      { publicEmail: `d-${s}@consultorio.test` },
      (await tenantRow(A.tenantId)).updatedAt.toISOString()
    );
    expect(untouched).toMatchObject({ ok: true, data: { changed: ["publicEmail"] } });
    expect((await tenantRow(A.tenantId)).phone).toBe("4555 viejo");
  });

  it("[GA-TEL-S2-2] sedes: alta y edición en E.164 (fijo y celular), sin área rechazado, \"\" borra y ausente no toca", async () => {
    asUser(A.userId);
    const { createLocation, updateLocation } = await import("@/lib/locations");
    const c = await createLocation({ name: `Sede ${s}`, phone: "011 4555-1234" });
    expect(c.ok).toBe(true);
    if (!c.ok) return;
    const loc = () => db.location.findUniqueOrThrow({ where: { id: c.data.id }, select: { phone: true, name: true } });
    expect((await loc()).phone).toBe("+541145551234");

    expect(await updateLocation(c.data.id, { phone: "455-1234" })).toMatchObject({ ok: false });
    expect((await loc()).phone).toBe("+541145551234");

    expect((await updateLocation(c.data.id, { phone: "11 15 2345-6789" })).ok).toBe(true);
    expect((await loc()).phone).toBe("+5491123456789");

    expect((await updateLocation(c.data.id, { name: `Sede ${s} 2` })).ok).toBe(true);
    expect(await loc()).toEqual({ phone: "+5491123456789", name: `Sede ${s} 2` });

    expect((await updateLocation(c.data.id, { phone: "" })).ok).toBe(true);
    expect((await loc()).phone).toBeNull();
  });

  it("[GA-TEL-S2-3] Mi agenda: el WhatsApp propio es celular de Argentina (CHECK `+549`): fijo y extranjero rechazados con su copy", async () => {
    asUser(pro.userId);
    const { setOwnLeadContact } = await import("@/lib/practitioner-self-settings");
    const row = () =>
      db.practitioner.findUniqueOrThrow({ where: { id: pro.practitionerId }, select: { contactWhatsapp: true } });

    expect(await setOwnLeadContact({ contactWhatsapp: "011 4321-5678", show: false })).toEqual({
      ok: false,
      error: PHONE_COPY.landlineForWa,
      fieldErrors: { contactWhatsapp: [PHONE_COPY.landlineForWa] },
    });
    expect(await setOwnLeadContact({ contactWhatsapp: "+598 99 123 456", show: false })).toEqual({
      ok: false,
      error: PHONE_COPY.foreignNotAllowed,
      fieldErrors: { contactWhatsapp: [PHONE_COPY.foreignNotAllowed] },
    });
    expect((await row()).contactWhatsapp).toBeNull();

    expect(await setOwnLeadContact({ contactWhatsapp: "11 15 2345-6789", show: false })).toEqual({
      ok: true,
      data: { contactWhatsapp: "+5491123456789", show: false },
    });
    expect((await row()).contactWhatsapp).toBe("+5491123456789");
  });

  it("[GA-TEL-S2-4] Plataforma: teléfono y WhatsApp del consultorio en E.164; fijo como WhatsApp rechazado; extranjero aceptado", async () => {
    asUser(S.userId);
    const { updatePlatformTenantProfile } = await import("@/lib/platform-tenant-lifecycle");
    const v = async () => (await tenantRow(A.tenantId)).updatedAt.toISOString();

    const r = await updatePlatformTenantProfile({
      tenantId: A.tenantId,
      expectedUpdatedAt: await v(),
      phone: "011 4000-1111",
      whatsapp: "+54 9 11 5000-2222",
    });
    expect(r.ok).toBe(true);
    expect(await tenantRow(A.tenantId)).toMatchObject({ phone: "+541140001111", whatsapp: "+5491150002222" });

    const fixed = await updatePlatformTenantProfile({ tenantId: A.tenantId, expectedUpdatedAt: await v(), whatsapp: "011 4000-1111" });
    expect(fixed.ok).toBe(false);
    expect((await tenantRow(A.tenantId)).whatsapp).toBe("+5491150002222");

    const foreign = await updatePlatformTenantProfile({ tenantId: A.tenantId, expectedUpdatedAt: await v(), whatsapp: "+598 99 123 456" });
    expect(foreign.ok).toBe(true);
    expect(await tenantRow(A.tenantId)).toMatchObject({ phone: "+541140001111", whatsapp: "+59899123456" });
  });

  it("[GA-TEL-S2-5] lead de la web: teléfono opcional en E.164; vacío = sin teléfono; inválido rechazado", async () => {
    asAnonymous();
    const { submitLead } = await import("@/lib/leads");
    const base = () => ({
      name: "Pablo Pérez",
      email: email(),
      clinicName: "Kine Norte",
      message: "¿Cuánto sale?",
      website: "",
      startedAt: Date.now() - 8_000,
    });
    const leadOf = (e: string) => db.supportThread.findFirstOrThrow({ where: { kind: "LEAD", leadEmail: e }, select: { leadPhone: true } });

    const a = base();
    expect((await submitLead({ ...a, phone: "011 15 5555-5555" })).ok).toBe(true);
    expect((await leadOf(a.email)).leadPhone).toBe("+5491155555555");

    const b = base();
    expect((await submitLead({ ...b, phone: "  " })).ok).toBe(true);
    expect((await leadOf(b.email)).leadPhone).toBeNull();

    const c = base();
    expect(await submitLead({ ...c, phone: "123" })).toMatchObject({ ok: false });
    expect(await db.supportThread.count({ where: { kind: "LEAD", leadEmail: c.email } })).toBe(0);
  });

  it("[GA-TEL-S2-6] ticket de sesión: teléfono opcional en E.164 (LEAD sin consultorio) e inválido rechazado", async () => {
    const id = `test-user-${uniqueSuffix()}`;
    await db.userProfile.create({ data: { id, email: `${id}@test.local`, fullName: `Alta ${id}` } });
    users.push(id);
    asUser(id);
    const { submitSessionTicket } = await import("@/lib/tickets");
    expect(await submitSessionTicket(null, fd({ message: "Hola", phone: "abc" }))).toMatchObject({ ok: false });
    expect((await submitSessionTicket(null, fd({ motivo: "onboarding", message: "Me trabé.", phone: "11 3333-3333" })))?.ok).toBe(
      true
    );
    const t = await db.supportThread.findFirstOrThrow({ where: { createdById: id }, select: { leadPhone: true, kind: true } });
    expect(t).toEqual({ kind: "LEAD", leadPhone: "+5491133333333" });
  });
});
