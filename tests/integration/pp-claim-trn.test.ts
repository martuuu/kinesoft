/**
 * [PP-CLAIM-TRN] Turnero → ficha creada online → reclamo desde el portal (plan §33, C-PP3 con el default más estricto de
 * la fila 53 / PP-W1-FIX M3; R1, R7, PP0-e, D-PP-9/10; K-MAIL «Por sesión»; route `/portal/reclamar`, M4).
 *
 * Símbolos REALES contra Postgres (canal service, como en prod): `submitPublicBooking`, `claimSelfCreatedPatientCas`,
 * `consumePortalClaimOnSignIn`, la route `GET /portal/reclamar`. Se mockea solo lo externo: rate limit, la sesión de
 * Supabase (`asUser`), las cookies de Next (jar del setup) y el transporte de mail (`__setEmailTransportForTests`: la
 * validación, el armado y EmailLog son los reales).
 *
 * Cada condición de C-PP3 se prueba sola: rechazo (o pedido R1) y las filas intactas (`Patient.userId` NULL, sin
 * `PatientTenantLink`, `updatedAt` igual cuando no corresponde escribir).
 */
import { vi, describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from "vitest";

vi.mock("@/lib/rate-limit", () => ({
  rateLimit: async () => ({ ok: true, remaining: 99, retryAfterMs: 0 }),
}));

import { randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { cookies } from "next/headers";
import { submitPublicBooking, listPublicSlots } from "@/lib/public-booking";
import { resolvePublicPatient, TURNERO_SELF_SESSION_ERROR } from "@/lib/public-booking-internal";
import type { SubmitPublicBookingInput } from "@/lib/public-booking-types";
import {
  claimSelfCreatedPatientCas,
  isPortalSignInNext,
  linkPortalPatientOnCallback,
  linkPortalPatientsOnSignIn,
  portalAccountEligibility,
  type LinkUser,
} from "@/lib/portal-link-internal";
import { consumePortalClaimOnSignIn, listPendingPortalLinkRequests } from "@/lib/portal-claim";
import {
  PORTAL_CLAIM_COOKIE,
  makePortalClaimCookie,
  makePortalClaimMailToken,
  verifyPortalClaimCookie,
  verifyPortalClaimMailToken,
} from "@/lib/portal-claim-token";
import { verifyBookingIcsToken, verifyBookingManageToken } from "@/lib/booking-manage-token";
import { __setEmailTransportForTests, type SendEmailInput, type SendEmailResult } from "@/lib/email";
import { env } from "@/lib/env";
import { GET as reclamarGET } from "@/app/(portal)/portal/reclamar/route";
import { localToARIso, toARDateKey, toARDow } from "@/lib/datetime-ar";
import { asAnonymous, asUser } from "@/tests/helpers/actor";
import {
  ownerClient,
  createEphemeralTenant,
  addService,
  addPatient,
  uniqueSuffix,
  type EphemeralTenant,
} from "@/tests/helpers/tenant-factory";

const RUN = process.env.INTEGRATION === "1";

/** Un día hábil (no domingo) entre 7 y 13 días adelante, en calendario AR. */
function futureWeekday(offset = 0): string {
  for (let d = 7 + offset; ; d++) {
    const key = toARDateKey(new Date(Date.now() + d * 86_400_000));
    if (toARDow(new Date(localToARIso(`${key}T12:00:00`))) !== 0) return key;
  }
}

const rnd = (n: number) => Math.floor(Math.random() * 10 ** n).toString().padStart(n, "0");

describe.skipIf(!RUN)("[PP-CLAIM-TRN] turnero → reclamo de la ficha creada online (C-PP3)", () => {
  let db: PrismaClient;
  let K: EphemeralTenant;
  let svc: string;
  let slots: string[] = [];
  let slotCursor = 0;
  const profiles: string[] = [];
  const sent: SendEmailInput[] = [];
  const DAY = futureWeekday();

  const jar = () => cookies() as unknown as {
    get(n: string): { value: string } | undefined;
    delete(n: string): void;
    set(n: string, v: string): void;
  };
  const claimCookie = () => jar().get(PORTAL_CLAIM_COOKIE)?.value || null;

  /** Un horario libre distinto por reserva (el único parcial paciente+instante no deja repetir con la misma ficha). */
  const nextSlot = () => {
    const s = slots[slotCursor % slots.length];
    slotCursor++;
    return s;
  };

  type P = Partial<SubmitPublicBookingInput["patient"]>;
  function input(patient: P, extra: Partial<SubmitPublicBookingInput> = {}): SubmitPublicBookingInput {
    return {
      tenantSlug: K.slug,
      idempotencyKey: randomUUID(),
      practitionerId: K.practitionerId,
      serviceId: svc,
      scheduledFor: nextSlot(),
      ...extra,
      patient: {
        firstName: "Ana",
        lastName: "Pérez",
        email: `ana-${uniqueSuffix()}@test.local`,
        phone: `11${rnd(8)}`,
        documentId: `4${rnd(7)}`,
        title: "Lumbalgia",
        ...patient,
      } as SubmitPublicBookingInput["patient"],
    };
  }

  /** Cuenta de paciente (UserProfile sin Membership). */
  const account = async (o: { isPlatformAdmin?: boolean; disabled?: boolean } = {}) => {
    const id = `test-pp-claim-${uniqueSuffix()}`;
    const email = `${id}@test.local`;
    await db.userProfile.create({
      data: { id, email, isPlatformAdmin: o.isPlatformAdmin ?? false, disabledAt: o.disabled ? new Date() : null },
    });
    profiles.push(id);
    return { id, email };
  };
  const verified = (u: { id: string; email: string }): LinkUser => ({ id: u.id, email: u.email, emailVerified: true });

  /** Turnero anónimo que crea la ficha con `email` (o sin email). Devuelve ids y la cookie que dejó. */
  async function selfCreated(email: string | "", extra: P = {}) {
    jar().delete(PORTAL_CLAIM_COOKIE);
    const req = input({ email, ...extra });
    const r = await submitPublicBooking(req);
    expect(r.ok, JSON.stringify(r)).toBe(true);
    if (!r.ok) throw new Error("submit");
    const b = await db.booking.findUniqueOrThrow({ where: { id: r.data.bookingId }, select: { patientId: true, scheduledFor: true } });
    return { req, result: r.data, bookingId: r.data.bookingId, patientId: b.patientId!, scheduledFor: b.scheduledFor, cookie: claimCookie() };
  }

  const patientRow = (id: string) =>
    db.patient.findUniqueOrThrow({ where: { id }, select: { userId: true, updatedAt: true, selfCreatedAt: true, email: true, phone: true } });
  const requests = (patientId: string) => db.portalLinkRequest.findMany({ where: { tenantId: K.tenantId, patientId } });
  const linkRows = (patientId: string) => db.patientTenantLink.count({ where: { patientId, tenantId: K.tenantId } });
  const bells = () => db.notification.count({ where: { tenantId: K.tenantId, title: { contains: "pidió acceso a la ficha" } } });

  /** Rechazo «limpio»: ni vínculo, ni link, ni pedido, ni escritura en la ficha. */
  async function expectUntouched(patientId: string, before: { updatedAt: Date }) {
    const p = await patientRow(patientId);
    expect(p.userId).toBeNull();
    expect(p.updatedAt.getTime()).toBe(before.updatedAt.getTime());
    expect(await linkRows(patientId)).toBe(0);
    expect(await requests(patientId)).toEqual([]);
  }
  /** R1: no vinculó y quedó UN pedido PENDING con el turno de la prueba. */
  async function expectRequested(patientId: string, userId: string, bookingId: string | null) {
    const p = await patientRow(patientId);
    expect(p.userId === userId).toBe(false);
    const rows = await requests(patientId);
    expect(rows.filter((r) => r.status === "PENDING" && r.userId === userId)).toHaveLength(1);
    if (bookingId) expect(rows.find((r) => r.userId === userId)!.bookingId).toBe(bookingId);
  }

  /** Links absolutos del mail (href), con `&amp;` resuelto. */
  const hrefs = (m: SendEmailInput) =>
    [...(m.html ?? "").matchAll(/href="([^"]+)"/g)].map((x) => x[1].replace(/&amp;/g, "&"));
  const tokenOf = (url: string) => new URL(url).searchParams.get("t");

  beforeAll(async () => {
    db = ownerClient();
    // Sin `sweepOrphanTestTenants`: la máquina la comparten otras sesiones y el barrido toma locks sobre sus tenants.
    K = await createEphemeralTenant(db);
    svc = await addService(db, K, { name: "Evaluación", durationMin: 60, priceCents: 0, maxConcurrent: 200 });
    const list = await listPublicSlots({ tenantSlug: K.slug, practitionerId: K.practitionerId, serviceId: svc, date: DAY });
    slots = list.filter((x) => x.available).map((x) => x.iso);
    if (slots.length < 4) throw new Error("sin horarios libres en el día de prueba");
  });
  afterAll(async () => {
    __setEmailTransportForTests(null);
    await K?.cleanup();
    if (profiles.length) await db.userProfile.deleteMany({ where: { id: { in: profiles } } });
    await db?.$disconnect();
  });
  beforeEach(() => {
    sent.length = 0;
    __setEmailTransportForTests(async (i): Promise<SendEmailResult> => {
      sent.push(i);
      return { ok: true, transport: "resend", providerId: `re_${sent.length}` };
    });
    asAnonymous();
    jar().delete(PORTAL_CLAIM_COOKIE);
  });
  afterEach(() => vi.restoreAllMocks());

  // ── Turnero anónimo ────────────────────────────────────────────────────────────────────────────────────────────

  it("[PP-CLAIM-TRN1] crea la ficha: selfCreatedAt, ks_claim atada a (consultorio, ficha, turno) y el mail con los 3 links", async () => {
    const email = `ana-${uniqueSuffix()}@test.local`;
    const s = await selfCreated(email);
    const p = await patientRow(s.patientId);
    expect(p.selfCreatedAt).not.toBeNull();
    expect(p.userId).toBeNull();
    // Cookie: valida y con los tres ids.
    const v = verifyPortalClaimCookie(s.cookie, { expected: { tenantId: K.tenantId } });
    expect(v.ok).toBe(true);
    if (v.ok) expect(v.claims).toMatchObject({ tenantId: K.tenantId, patientId: s.patientId, bookingId: s.bookingId });
    // R7: link de gestión en el resultado + el mail salió.
    expect(s.result.manageLinkPath).toMatch(new RegExp(`^/booking/${s.bookingId}/gestionar\\?t=`));
    expect(s.result.confirmationEmailSent).toBe(true);
    // Mail: uno, al email tipeado, kind del paciente, con gestión + .ics + reclamo (todos del origen canónico).
    const mails = sent.filter((m) => m.kind === "booking_confirmed_patient");
    expect(mails).toHaveLength(1);
    const m = mails[0];
    expect(m.to).toBe(email);
    expect(m.tenantId).toBe(K.tenantId);
    expect(m.entityId).toBe(s.bookingId);
    const links = hrefs(m);
    const origin = new URL(env.NEXT_PUBLIC_APP_URL).origin;
    const manage = links.find((u) => u.includes(`/booking/${s.bookingId}/gestionar`));
    const ics = links.find((u) => u.includes(`/booking/${s.bookingId}/ics`));
    const claim = links.find((u) => u.includes("/portal/reclamar"));
    expect(manage && ics && claim, links.join("\n")).toBeTruthy();
    for (const u of [manage!, ics!, claim!]) expect(new URL(u).origin).toBe(origin);
    expect(verifyBookingManageToken(tokenOf(manage!), { expectedBookingId: s.bookingId }).status).toBe("ok");
    expect(verifyBookingIcsToken(tokenOf(ics!), { expectedBookingId: s.bookingId }).status).toBe("ok");
    // El token del .ics NO es el de gestión (M5) ni al revés.
    expect(verifyBookingManageToken(tokenOf(ics!), { expectedBookingId: s.bookingId }).status).toBe("invalid");
    const ct = verifyPortalClaimMailToken(tokenOf(claim!), { bookingScheduledFor: s.scheduledFor });
    expect(ct.ok).toBe(true);
    if (ct.ok) expect(ct.claims).toMatchObject({ tenantId: K.tenantId, patientId: s.patientId, bookingId: s.bookingId });
    // C-PP6: ni el DNI ni el diagnóstico en el mail.
    expect(m.html).not.toContain(s.req.patient.documentId);
    expect(m.html).not.toContain("Lumbalgia");
  });

  it("[PP-CLAIM-TRN2] ficha existente por DNI: sin cookie, sin selfCreatedAt nuevo, mail a la ficha y sin link de reclamo", async () => {
    const dni = `3${rnd(7)}`;
    const fichaEmail = `ficha-${uniqueSuffix()}@test.local`;
    const pid = await addPatient(db, K, { documentId: dni, email: fichaEmail });
    const before = await patientRow(pid);
    const r = await submitPublicBooking(input({ documentId: dni, email: `otro-${uniqueSuffix()}@test.local` }));
    expect(r.ok, JSON.stringify(r)).toBe(true);
    if (!r.ok) return;
    const b = await db.booking.findUniqueOrThrow({ where: { id: r.data.bookingId }, select: { patientId: true } });
    expect(b.patientId).toBe(pid);
    expect(claimCookie()).toBeNull();
    const after = await patientRow(pid);
    expect(after.selfCreatedAt).toBeNull();
    expect(after.userId).toBeNull();
    expect(after.updatedAt.getTime()).toBe(before.updatedAt.getTime());
    const m = sent.find((x) => x.kind === "booking_confirmed_patient");
    // El mail va a la ficha (nunca al email tipeado de una ficha ajena) y sin reclamo: solo el ingreso común.
    expect(m?.to).toBe(fichaEmail);
    expect(hrefs(m!).some((u) => u.includes("/portal/reclamar"))).toBe(false);
  });

  it("[PP-CLAIM-TRN3] solo teléfono: reserva, ficha sin email, sin mail (R7: link en el resultado) y con cookie", async () => {
    const s = await selfCreated("");
    const p = await patientRow(s.patientId);
    expect(p.email).toBeNull();
    // GA WA2 · TEL-S1 (C-TEL-2): el celular del turnero (`11xxxxxxxx`) se guarda en E.164.
    expect(p.phone).toBe(`+549${s.req.patient.phone}`);
    expect(sent.filter((x) => x.kind === "booking_confirmed_patient")).toHaveLength(0);
    expect(s.result.confirmationEmailSent).toBeUndefined();
    expect(s.result.manageLinkPath).toMatch(/\/gestionar\?t=/);
    expect(s.cookie).not.toBeNull();
  });

  it("[PP-CLAIM-TRN4] solo email: reserva, ficha sin teléfono y mail", async () => {
    const s = await selfCreated(`solo-${uniqueSuffix()}@test.local`, { phone: "" });
    const p = await patientRow(s.patientId);
    expect(p.phone).toBeNull();
    expect(p.email).toBe(s.req.patient.email);
    expect(sent.filter((x) => x.kind === "booking_confirmed_patient")).toHaveLength(1);
  });

  it("[PP-CLAIM-TRN5] sin teléfono ni email → error y nada escrito; PP0-e: el diagnóstico sigue obligatorio", async () => {
    const before = await db.patient.count({ where: { tenantId: K.tenantId } });
    const r = await submitPublicBooking(input({ email: "", phone: "" }));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toBe("Datos inválidos");
    const noDx = await submitPublicBooking(input({ email: "", title: "" }));
    expect(noDx).toMatchObject({ ok: false, error: "Completá el diagnóstico." });
    expect(await db.patient.count({ where: { tenantId: K.tenantId } })).toBe(before);
  });

  // ── C-PP3: reclamo ─────────────────────────────────────────────────────────────────────────────────────────────

  it("[PP-CLAIM-TRN6] todo se cumple (cookie, mismo email) → linked por CAS + PatientTenantLink; repetir = already sin escribir", async () => {
    const me = await account();
    const s = await selfCreated(me.email);
    const r = await claimSelfCreatedPatientCas(verified(me), { kind: "cookie", value: s.cookie });
    expect(r).toMatchObject({ status: "linked", patientId: s.patientId, tenantId: K.tenantId, tenantSlug: K.slug });
    const p = await patientRow(s.patientId);
    expect(p.userId).toBe(me.id);
    expect(await linkRows(s.patientId)).toBe(1);
    const again = await claimSelfCreatedPatientCas(verified(me), { kind: "cookie", value: s.cookie });
    expect(again.status).toBe("already");
    expect((await patientRow(s.patientId)).updatedAt.getTime()).toBe(p.updatedAt.getTime());
    expect(await requests(s.patientId)).toEqual([]);
  });

  it("[PP-CLAIM-TRN7] cuenta sin verificar / staff / superadmin / deshabilitada → refused, sin pedido (M3) y filas intactas", async () => {
    const me = await account();
    const s = await selfCreated(me.email);
    const before = await patientRow(s.patientId);
    const proof = { kind: "cookie" as const, value: s.cookie };
    expect((await claimSelfCreatedPatientCas({ ...verified(me), emailVerified: false }, proof)).status).toBe("refused");
    await expectUntouched(s.patientId, before);

    // Staff: el Titular del consultorio con una ficha creada online con SU email.
    const staffEmail = `${K.userId}@test.local`;
    const st = await selfCreated(staffEmail);
    const stBefore = await patientRow(st.patientId);
    const rs = await claimSelfCreatedPatientCas({ id: K.userId, email: staffEmail, emailVerified: true }, { kind: "cookie", value: st.cookie });
    expect(rs.status).toBe("refused");
    await expectUntouched(st.patientId, stBefore);

    for (const flags of [{ isPlatformAdmin: true }, { disabled: true }]) {
      const a = await account(flags);
      const x = await selfCreated(a.email);
      const xb = await patientRow(x.patientId);
      expect((await claimSelfCreatedPatientCas(verified(a), { kind: "cookie", value: x.cookie })).status).toBe("refused");
      await expectUntouched(x.patientId, xb);
    }
  });

  it("[PP-CLAIM-TRN8] prueba inválida, vencida o de otro dominio → refused y filas intactas", async () => {
    const me = await account();
    const s = await selfCreated(me.email);
    const before = await patientRow(s.patientId);
    const tampered = s.cookie!.slice(0, -2) + (s.cookie!.endsWith("A") ? "BB" : "AA");
    for (const proof of [
      { kind: "cookie" as const, value: null },
      { kind: "cookie" as const, value: tampered },
      // El token del mail no vale como cookie (dominios de MAC distintos).
      { kind: "cookie" as const, value: makePortalClaimMailToken({ tenantId: K.tenantId, patientId: s.patientId, bookingId: s.bookingId, scheduledFor: s.scheduledFor }) },
    ]) {
      expect((await claimSelfCreatedPatientCas(verified(me), proof)).status).toBe("refused");
    }
    // Vencida: la misma cookie 3 h después.
    const later = new Date(Date.now() + 3 * 3600_000);
    expect((await claimSelfCreatedPatientCas(verified(me), { kind: "cookie", value: s.cookie }, { now: later })).status).toBe("refused");
    await expectUntouched(s.patientId, before);
  });

  it("[PP-CLAIM-TRN9] el turno de la prueba no es de esa ficha, no es del turnero (key ≠ pub:) o es de otro consultorio → refused", async () => {
    const me = await account();
    const s = await selfCreated(me.email);
    const other = await selfCreated(`otra-${uniqueSuffix()}@test.local`);
    const before = await patientRow(s.patientId);
    // Turno de OTRA ficha firmado con esta ficha.
    const cross = makePortalClaimCookie({ tenantId: K.tenantId, patientId: s.patientId, bookingId: other.bookingId });
    expect((await claimSelfCreatedPatientCas(verified(me), { kind: "cookie", value: cross })).status).toBe("refused");
    // Turno de la agenda (key sin `pub:`) de ESTA ficha.
    const staffBooking = await db.booking.create({
      data: {
        tenantId: K.tenantId,
        practitionerId: K.practitionerId,
        serviceId: svc,
        patientId: s.patientId,
        scheduledFor: new Date(Date.now() + 20 * 86_400_000),
        durationMin: 60,
        idempotencyKey: `agenda:${randomUUID()}`,
        status: "CONFIRMED",
      },
      select: { id: true },
    });
    const agenda = makePortalClaimCookie({ tenantId: K.tenantId, patientId: s.patientId, bookingId: staffBooking.id });
    expect((await claimSelfCreatedPatientCas(verified(me), { kind: "cookie", value: agenda })).status).toBe("refused");
    // Otro consultorio en la prueba (el turno no está ahí: `where { id, tenantId }`, B-6).
    const foreign = makePortalClaimCookie({ tenantId: `${K.tenantId}x`, patientId: s.patientId, bookingId: s.bookingId });
    expect((await claimSelfCreatedPatientCas(verified(me), { kind: "cookie", value: foreign })).status).toBe("refused");
    await expectUntouched(s.patientId, before);
  });

  it("[PP-CLAIM-TRN10] [PP-W2F6] email distinto con cookie (dispositivo compartido) → refused, SIN pedido ni campana", async () => {
    const me = await account();
    const s = await selfCreated(`otra-persona-${uniqueSuffix()}@test.local`);
    const before = await patientRow(s.patientId);
    const bellsBefore = await bells();
    const r = await claimSelfCreatedPatientCas(verified(me), { kind: "cookie", value: s.cookie });
    expect(r).toEqual({ status: "refused" });
    await expectUntouched(s.patientId, before);
    expect(await bells()).toBe(bellsBefore);
    expect(await listPendingPortalLinkRequests(me.id)).toEqual([]);
  });

  it("[PP-CLAIM-TRN11] ficha sin email (solo celular) → nunca vínculo directo: PortalLinkRequest (M3), una campana neutra", async () => {
    const me = await account();
    const s = await selfCreated("");
    const bellsBefore = await bells();
    const r = await claimSelfCreatedPatientCas(verified(me), { kind: "cookie", value: s.cookie });
    expect(r).toMatchObject({ status: "requested", tenantName: expect.any(String) });
    await expectRequested(s.patientId, me.id, s.bookingId);
    const firstBells = (await bells()) - bellsBefore;
    expect(firstBells).toBeGreaterThan(0);
    // [PP-W2F7] M2: la campana no afirma que lo pidió el paciente (nombre corto, sin email).
    const bell = await db.notification.findFirstOrThrow({
      where: { tenantId: K.tenantId, title: { contains: "pidió acceso a la ficha" } },
      orderBy: { createdAt: "desc" },
      select: { title: true, body: true, link: true },
    });
    expect(bell.title).toBe("Una cuenta del portal pidió acceso a la ficha de Ana P.");
    expect(bell.link).toBe(`/pacientes/${s.patientId}`);
    expect(`${bell.title} ${bell.body}`).not.toMatch(/@|Pérez/);
    // Reintento: sigue UN pedido PENDING y no se vuelve a avisar.
    expect((await claimSelfCreatedPatientCas(verified(me), { kind: "cookie", value: s.cookie })).status).toBe("requested");
    expect((await requests(s.patientId)).filter((x) => x.status === "PENDING")).toHaveLength(1);
    expect((await bells()) - bellsBefore).toBe(firstBells);
    expect((await listPendingPortalLinkRequests(me.id)).map((x) => x.tenantSlug)).toEqual([K.slug]);
  });

  it("[PP-CLAIM-TRN12] ficha sin selfCreatedAt, ya vinculada a otra cuenta o archivada → requested, sin tocar el vínculo", async () => {
    const me = await account();
    // Sin selfCreatedAt: ficha de la agenda con un turno `pub:` (no lo dejaría el turnero, pero la base lo admite).
    const manual = await addPatient(db, K, { email: me.email });
    const pubB = await db.booking.create({
      data: {
        tenantId: K.tenantId,
        practitionerId: K.practitionerId,
        serviceId: svc,
        patientId: manual,
        scheduledFor: new Date(Date.now() + 21 * 86_400_000),
        durationMin: 60,
        idempotencyKey: `pub:${K.tenantId}:${randomUUID()}`,
        status: "CONFIRMED",
      },
      select: { id: true },
    });
    const c1 = makePortalClaimCookie({ tenantId: K.tenantId, patientId: manual, bookingId: pubB.id });
    expect((await claimSelfCreatedPatientCas(verified(me), { kind: "cookie", value: c1 })).status).toBe("requested");
    expect((await patientRow(manual)).userId).toBeNull();

    // Vinculada a otra cuenta.
    const owner = await account();
    const me2 = await account();
    const s = await selfCreated(me2.email);
    await db.patient.update({ where: { id: s.patientId }, data: { userId: owner.id } });
    expect((await claimSelfCreatedPatientCas(verified(me2), { kind: "cookie", value: s.cookie })).status).toBe("requested");
    expect((await patientRow(s.patientId)).userId).toBe(owner.id);

    // Archivada.
    const me3 = await account();
    const a = await selfCreated(me3.email);
    await db.patient.update({ where: { id: a.patientId }, data: { archivedAt: new Date() } });
    expect((await claimSelfCreatedPatientCas(verified(me3), { kind: "cookie", value: a.cookie })).status).toBe("requested");
    expect((await patientRow(a.patientId)).userId).toBeNull();
  });

  it("[PP-CLAIM-TRN13] ficha con evolución o con plan (lo cargó el consultorio) → requested, nunca linked", async () => {
    const me = await account();
    const s = await selfCreated(me.email);
    await db.clinicalNote.create({
      data: {
        tenantId: K.tenantId,
        patientId: s.patientId,
        kind: "EVOLUTION",
        body: "Primera consulta",
        occurredAt: new Date(),
        authorUserId: K.userId,
        authorPractitionerId: K.practitionerId,
        authorName: "Profesional",
        idempotencyKey: randomUUID(),
      },
    });
    expect((await claimSelfCreatedPatientCas(verified(me), { kind: "cookie", value: s.cookie })).status).toBe("requested");
    expect((await patientRow(s.patientId)).userId).toBeNull();
    expect(await linkRows(s.patientId)).toBe(0);

    const me2 = await account();
    const s2 = await selfCreated(me2.email);
    await db.treatmentProgram.create({ data: { tenantId: K.tenantId, patientId: s2.patientId, title: "Plan", startDate: new Date() } });
    expect((await claimSelfCreatedPatientCas(verified(me2), { kind: "cookie", value: s2.cookie })).status).toBe("requested");
    expect((await patientRow(s2.patientId)).userId).toBeNull();
  });

  it("[PP-CLAIM-TRN14] la cuenta ya tiene otra ficha viva en el consultorio → requested (sin P2002 ni 500)", async () => {
    const me = await account();
    const mine = await addPatient(db, K, {});
    await db.patient.update({ where: { id: mine }, data: { userId: me.id } });
    const s = await selfCreated(me.email);
    expect((await claimSelfCreatedPatientCas(verified(me), { kind: "cookie", value: s.cookie })).status).toBe("requested");
    expect((await patientRow(s.patientId)).userId).toBeNull();
    expect((await patientRow(mine)).userId).toBe(me.id);
  });

  it("[PP-CLAIM-TRN15] prueba por token del mail: vale hasta el turno; reprogramado al pasado → refused", async () => {
    const me = await account();
    const s = await selfCreated(me.email);
    const token = makePortalClaimMailToken({ tenantId: K.tenantId, patientId: s.patientId, bookingId: s.bookingId, scheduledFor: s.scheduledFor });
    // El turno «llegó» (se movió a hace una hora): el token ya no sirve.
    await db.booking.update({ where: { id: s.bookingId }, data: { scheduledFor: new Date(Date.now() - 3600_000) } });
    expect((await claimSelfCreatedPatientCas(verified(me), { kind: "mail", token })).status).toBe("refused");
    expect((await patientRow(s.patientId)).userId).toBeNull();
    await db.booking.update({ where: { id: s.bookingId }, data: { scheduledFor: s.scheduledFor } });
    expect((await claimSelfCreatedPatientCas(verified(me), { kind: "mail", token })).status).toBe("linked");
  });

  it("[PP-CLAIM-TRN16] reintento después de perder el horario: la ficha ya creada (selfCreatedAt, sin turnos) vuelve a dar prueba", async () => {
    const me = await account();
    const req = input({ email: me.email });
    // El primer intento creó la ficha y perdió el horario (la ficha queda sin turno: la crea `resolvePublicPatient`
    // ANTES de la tx del turno).
    const first = await resolvePublicPatient(
      K.tenantId,
      {
        firstName: req.patient.firstName,
        lastName: req.patient.lastName,
        email: req.patient.email || null,
        phone: req.patient.phone || null,
        documentId: req.patient.documentId,
        dateOfBirth: null,
      },
      { practitionerId: K.practitionerId }
    );
    expect(first.created).toBe(true);
    expect(await db.booking.count({ where: { patientId: first.patientId } })).toBe(0);
    // Reintento con los MISMOS datos → misma ficha, con cookie, y el reclamo vincula.
    jar().delete(PORTAL_CLAIM_COOKIE);
    const r = await submitPublicBooking({ ...req, idempotencyKey: randomUUID() });
    expect(r.ok, JSON.stringify(r)).toBe(true);
    const cookie = claimCookie();
    expect(verifyPortalClaimCookie(cookie).ok).toBe(true);
    expect((await claimSelfCreatedPatientCas(verified(me), { kind: "cookie", value: cookie })).status).toBe("linked");

    // Con otro contacto tipeado (no es el mismo flujo) → sin cookie.
    const req2 = input({ email: `x-${uniqueSuffix()}@test.local` });
    await resolvePublicPatient(
      K.tenantId,
      {
        firstName: req2.patient.firstName,
        lastName: req2.patient.lastName,
        email: req2.patient.email || null,
        phone: req2.patient.phone || null,
        documentId: req2.patient.documentId,
        dateOfBirth: null,
      },
      { practitionerId: K.practitionerId }
    );
    jar().delete(PORTAL_CLAIM_COOKIE);
    const r2 = await submitPublicBooking({ ...req2, idempotencyKey: randomUUID(), patient: { ...req2.patient, email: `y-${uniqueSuffix()}@test.local` } });
    expect(r2.ok, JSON.stringify(r2)).toBe(true);
    expect(claimCookie()).toBeNull();
  });

  // ── Turnero con sesión ─────────────────────────────────────────────────────────────────────────────────────────

  it("[PP-CLAIM-TRN17] «Para mí» con ficha vinculada: usa esa ficha (identidad tipeada ignorada), sin ficha nueva ni cookie", async () => {
    const me = await account();
    const mine = await addPatient(db, K, { email: me.email });
    await db.patient.update({ where: { id: mine }, data: { userId: me.id } });
    asUser(me.id);
    const before = await db.patient.count({ where: { tenantId: K.tenantId } });
    const r = await submitPublicBooking(input({ documentId: `5${rnd(7)}`, firstName: "Otro", email: "otro@test.local" }, { forWhom: "self" }));
    expect(r.ok, JSON.stringify(r)).toBe(true);
    if (!r.ok) return;
    const b = await db.booking.findUniqueOrThrow({ where: { id: r.data.bookingId }, select: { patientId: true, guestName: true } });
    expect(b.patientId).toBe(mine);
    expect(b.guestName).toBeNull();
    expect(await db.patient.count({ where: { tenantId: K.tenantId } })).toBe(before);
    expect(claimCookie()).toBeNull();
    expect(r.data.portalLink).toBeUndefined();
    // El mail no ofrece crear cuenta (ya la tiene).
    const m = sent.find((x) => x.kind === "booking_confirmed_patient");
    expect(m?.to).toBe(me.email);
    expect(hrefs(m!).some((u) => u.includes("/portal/reclamar"))).toBe(false);
  });

  it("[PP-CLAIM-TRN18] «Para mí» sin ficha: la crea con el email de la cuenta y la vincula en la misma tx", async () => {
    const me = await account();
    asUser(me.id);
    const r = await submitPublicBooking(input({ email: `tipeado-${uniqueSuffix()}@test.local` }, { forWhom: "self" }));
    expect(r.ok, JSON.stringify(r)).toBe(true);
    if (!r.ok) return;
    expect(r.data.portalLink).toBe("linked");
    const b = await db.booking.findUniqueOrThrow({ where: { id: r.data.bookingId }, select: { patientId: true } });
    const p = await patientRow(b.patientId!);
    expect(p.userId).toBe(me.id);
    expect(p.email).toBe(me.email);
    expect(p.selfCreatedAt).not.toBeNull();
    expect(await linkRows(b.patientId!)).toBe(1);
    expect(claimCookie()).toBeNull();
  });

  it("[PP-CLAIM-TRN19] «Para mí» con el DNI de una ficha ajena: reserva en esa ficha, sin vínculo y con pedido (R1)", async () => {
    const me = await account();
    const dni = `6${rnd(7)}`;
    const pid = await addPatient(db, K, { documentId: dni, email: `ajena-${uniqueSuffix()}@test.local` });
    asUser(me.id);
    const r = await submitPublicBooking(input({ documentId: dni }, { forWhom: "self" }));
    expect(r.ok, JSON.stringify(r)).toBe(true);
    if (!r.ok) return;
    expect(r.data.portalLink).toBe("requested");
    const b = await db.booking.findUniqueOrThrow({ where: { id: r.data.bookingId }, select: { patientId: true } });
    expect(b.patientId).toBe(pid);
    expect((await patientRow(pid)).userId).toBeNull();
    await expectRequested(pid, me.id, r.data.bookingId);
    expect(claimCookie()).toBeNull();
  });

  it("[PP-CLAIM-TRN20] «Para mí» con sesión de staff → error antes de escribir; «Para otra persona» nunca vincula ni deja prueba", async () => {
    asUser(K.userId);
    const before = await db.patient.count({ where: { tenantId: K.tenantId } });
    const bookingsBefore = await db.booking.count({ where: { tenantId: K.tenantId } });
    const r = await submitPublicBooking(input({}, { forWhom: "self" }));
    expect(r).toMatchObject({ ok: false, error: TURNERO_SELF_SESSION_ERROR });
    expect(await db.patient.count({ where: { tenantId: K.tenantId } })).toBe(before);
    expect(await db.booking.count({ where: { tenantId: K.tenantId } })).toBe(bookingsBefore);

    const me = await account();
    asUser(me.id);
    const o = await submitPublicBooking(input({ email: me.email }, { forWhom: "other" }));
    expect(o.ok, JSON.stringify(o)).toBe(true);
    if (!o.ok) return;
    const b = await db.booking.findUniqueOrThrow({ where: { id: o.data.bookingId }, select: { patientId: true } });
    expect((await patientRow(b.patientId!)).userId).toBeNull();
    expect(claimCookie()).toBeNull();
    expect(o.data.portalLink).toBeUndefined();
    const m = sent.find((x) => x.kind === "booking_confirmed_patient");
    expect(hrefs(m!).some((u) => u.includes("/portal/reclamar"))).toBe(false);
  });

  // ── Consumo en el ingreso y route del mail ─────────────────────────────────────────────────────────────────────

  it("[PP-CLAIM-TRN21] ks_claim se consume SOLO con next al portal (no /portal/vincular ni el dashboard) y vincula", async () => {
    expect(isPortalSignInNext("/portal")).toBe(true);
    expect(isPortalSignInNext("/portal/c/x/turnos")).toBe(true);
    expect(isPortalSignInNext("/portal?c=x")).toBe(true);
    expect(isPortalSignInNext("/portal/vincular?t=1")).toBe(false);
    expect(isPortalSignInNext("/agenda")).toBe(false);
    expect(isPortalSignInNext("/portales")).toBe(false);

    const me = await account();
    const s = await selfCreated(me.email);
    expect(await consumePortalClaimOnSignIn(verified(me), "/agenda")).toBeNull();
    expect(claimCookie()).toBe(s.cookie); // intacta
    expect((await patientRow(s.patientId)).userId).toBeNull();
    const r = await consumePortalClaimOnSignIn(verified(me), "/portal");
    expect(r?.status).toBe("linked");
    expect(claimCookie()).toBeNull(); // consumida
    expect((await patientRow(s.patientId)).userId).toBe(me.id);
    // Sin cookie, nada.
    expect(await consumePortalClaimOnSignIn(verified(me), "/portal")).toBeNull();
  });

  it("[PP-CLAIM-TRN22] GET /portal/reclamar: canjea el token por ks_claim, 303 a /portal sin el token, sin escribir", async () => {
    const me = await account();
    const s = await selfCreated(me.email);
    const token = makePortalClaimMailToken({ tenantId: K.tenantId, patientId: s.patientId, bookingId: s.bookingId, scheduledFor: s.scheduledFor })!;
    const counts = async () => ({
      patients: await db.patient.count({ where: { tenantId: K.tenantId } }),
      bookings: await db.booking.count({ where: { tenantId: K.tenantId } }),
      requests: await db.portalLinkRequest.count({ where: { tenantId: K.tenantId } }),
      links: await db.patientTenantLink.count({ where: { tenantId: K.tenantId } }),
      p: (await patientRow(s.patientId)).updatedAt.getTime(),
    });
    const before = await counts();

    const res = await reclamarGET(new Request(`http://localhost:3000/portal/reclamar?t=${encodeURIComponent(token)}`));
    expect(res.status).toBe(303);
    const loc = new URL(res.headers.get("location")!);
    expect(loc.pathname).toBe("/portal");
    expect(loc.search).not.toContain(token);
    expect(res.headers.get("referrer-policy")).toBeNull(); // de next.config ([PP-ZF4-1], hallazgo 150)
    expect(res.headers.get("cache-control")).toContain("no-store");
    expect(res.headers.get("x-robots-tag")).toContain("noindex");
    const set = res.headers.get("set-cookie") ?? "";
    const m = /ks_claim=([^;]+)/.exec(set);
    expect(m, set).not.toBeNull();
    expect(set).toMatch(/HttpOnly/i);
    expect(set).toMatch(/Path=\//);
    const v = verifyPortalClaimCookie(decodeURIComponent(m![1]));
    expect(v.ok).toBe(true);
    if (v.ok) expect(v.claims).toMatchObject({ tenantId: K.tenantId, patientId: s.patientId, bookingId: s.bookingId });
    expect(await counts()).toEqual(before);

    // Token inválido o turno ya llegado → mismo 303, sin cookie.
    for (const bad of ["basura", s.cookie!]) {
      const r = await reclamarGET(new Request(`http://localhost:3000/portal/reclamar?t=${encodeURIComponent(bad)}`));
      expect(r.status).toBe(303);
      expect(r.headers.get("set-cookie") ?? "").not.toContain("ks_claim=");
    }
    await db.booking.update({ where: { id: s.bookingId }, data: { scheduledFor: new Date(Date.now() - 60_000) } });
    const late = await reclamarGET(new Request(`http://localhost:3000/portal/reclamar?t=${encodeURIComponent(token)}`));
    expect(late.headers.get("set-cookie") ?? "").not.toContain("ks_claim=");
    // [PP-W2F18] Turno dentro de 30 min: la cookie (firma y Max-Age) vive hasta el turno, no 2 h.
    const soon = new Date(Date.now() + 30 * 60_000);
    await db.booking.update({ where: { id: s.bookingId }, data: { scheduledFor: soon } });
    const near = await reclamarGET(new Request(`http://localhost:3000/portal/reclamar?t=${encodeURIComponent(token)}`));
    const nearSet = near.headers.get("set-cookie") ?? "";
    const maxAge = Number(/Max-Age=(\d+)/i.exec(nearSet)?.[1]);
    expect(maxAge).toBeGreaterThan(25 * 60);
    expect(maxAge).toBeLessThanOrEqual(30 * 60);
    const nv = verifyPortalClaimCookie(decodeURIComponent(/ks_claim=([^;]+)/.exec(nearSet)![1]));
    expect(nv.ok && nv.claims.exp * 1000).toBeLessThanOrEqual(soon.getTime());
    await db.booking.update({ where: { id: s.bookingId }, data: { scheduledFor: s.scheduledFor } });
    expect((await counts()).requests).toBe(before.requests);
  });

  // ── H-ID-2: una sola regla de cuenta para autorizar, vincular por email (PD-15) y reclamar ─────────────────────────

  it("[PP-CLAIM-TRN23] superadmin o deshabilitada con una ficha libre de su email → el vínculo por email (PD-15) no la toma", async () => {
    for (const flags of [{ isPlatformAdmin: true }, { disabled: true }]) {
      const a = await account(flags);
      const pid = await addPatient(db, K, { email: a.email });
      const before = await patientRow(pid);
      expect(await linkPortalPatientOnCallback(verified(a), K.slug)).toBe("staff");
      expect(await linkPortalPatientsOnSignIn(verified(a), "/portal")).toEqual(["staff"]);
      await expectUntouched(pid, before);
      expect(await portalAccountEligibility(verified(a))).toBe(flags.isPlatformAdmin ? "superadmin" : "disabled");
    }
    // Control: la misma ficha libre con una cuenta de paciente común sí se vincula (no es un falso verde por el email).
    const ok = await account();
    const pid = await addPatient(db, K, { email: ok.email });
    expect(await portalAccountEligibility(verified(ok))).toBe("ok");
    expect(await linkPortalPatientOnCallback(verified(ok), K.slug)).toBe("linked");
    expect((await patientRow(pid)).userId).toBe(ok.id);
  });
});
