/**
 * GA WA2 · [GA-WA2-WH] Webhook y respuestas con varias cuentas por consultorio (diseño `wip-20/ga-wa2-design.md` §B
 * «Webhook y respuestas», hallazgo 3, D-WA2-6, D-WA2-13, D-WA2-14).
 *
 * Por el `POST` REAL de `app/api/webhooks/whatsapp/route.ts` (firma incluida) contra Postgres, en los dos roles
 * (`npm run test:integration` = `kinesoft_app`; `:owner` = BYPASSRLS como prod). Lo único reemplazado es la red: el
 * simulador de Meta (`installFakeGraph`). El texto que sale se lee del cuerpo del POST a `/messages` (espía sobre el
 * `fetch` del simulador, que sigue respondiendo): el simulador no guarda el texto libre.
 *
 * El consultorio A tiene DOS cuentas vivas: la del consultorio (`accC`, solo API) y la del número propio del profesional
 * 2 (`accP`, coexistencia). Lo que fija:
 *   - WH1: un entrante al número del profesional queda en SU cuenta y la respuesta sale por SU número;
 *   - WH2: el botón de un recordatorio de la cuenta del consultorio, apretado por el número del profesional → `unknown_message`;
 *   - WH3: BAJA por el número del profesional revoca en todo el consultorio y cancela la cola de TODAS sus cuentas;
 *   - WH4: respuesta con el texto propio renderizado, y `{telefono}` sin el número de la cuenta que responde (hallazgo 3);
 *   - WH5: un mensaje desde otro número vivo del consultorio → `own_number`, sin respuesta (dos coexistencias no se
 *     contestan en bucle);
 *   - WH6: coexistencia con la respuesta apagada (default de D-WA2-6) → sin respuesta;
 *   - WH7: `smb_message_echoes` / `history` / `smb_app_state_sync` → 200 `ignored`, sin filas ni log del cuerpo;
 *   - WH8: PARTNER_REMOVED desconecta SOLO esa cuenta y avisa a su dueño (D-WA2-14);
 *   - WH9: un `account_update` de problema se marca en la cuenta ruteada, no en la del consultorio;
 *   - WH10: el tope de 1 respuesta automática cada 24 h es por cuenta y número.
 */
import { vi, describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, type MockInstance } from "vitest";
import { randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { POST } from "@/app/api/webhooks/whatsapp/route";
import { dispatch, enqueue } from "@/lib/whatsapp/outbox-internal";
import { idemKey, WA_MIN_LEAD_MS } from "@/lib/whatsapp/logic";
import { phoneHash, maskPhone, signMetaPayload } from "@/lib/whatsapp/crypto";
import { TEMPLATE_SPECS } from "@/lib/whatsapp/templates";
import { WA_CONSENT_VERSION } from "@/lib/whatsapp/types";
import { renderAutoReply } from "@/lib/whatsapp/auto-reply";
import { bookingHref } from "@/lib/public-booking-links";
import { logger } from "@/lib/logger";
import { env } from "@/lib/env";
import { ownerClient, createEphemeralTenant, addPatient, addPractitioner, type EphemeralTenant } from "@/tests/helpers/tenant-factory";
import {
  installFakeGraph,
  connectFakeWhatsApp,
  fakeGraphAppEcho,
  fakeGraphPartnerRemoved,
  pressButton,
  sendInbound,
  FAKE_WA,
  FAKE_WA_APP_URL,
  type FakeWhatsAppAccount,
  type InstalledFakeGraph,
} from "@/tests/helpers/whatsapp-fake";

const RUN = process.env.INTEGRATION === "1";
const DAY = 86_400_000;
const HOOK = `${FAKE_WA_APP_URL}/api/webhooks/whatsapp`;

function uniquePhone(): string {
  const n = String(Math.floor(Math.random() * 1e6)).padStart(6, "0");
  return `+54911${n}9${Math.floor(Math.random() * 9)}`;
}
const digits = (s: string) => s.replace(/\D/g, "");

function signedRequest(body: unknown): Request {
  const raw = JSON.stringify(body);
  return new Request(HOOK, {
    method: "POST",
    headers: { "content-type": "application/json", "x-hub-signature-256": signMetaPayload(raw, FAKE_WA.WHATSAPP_APP_SECRET) },
    body: raw,
  });
}
function hookBody(wabaId: string, field: string, value: Record<string, unknown>) {
  return { object: "whatsapp_business_account", entry: [{ id: wabaId, time: Math.floor(Date.now() / 1000), changes: [{ field, value }] }] };
}
function inboundBody(acc: FakeWhatsAppAccount, from: string, message: Record<string, unknown>) {
  return hookBody(acc.wabaId, "messages", {
    messaging_product: "whatsapp",
    metadata: { display_phone_number: digits(acc.displayPhone), phone_number_id: acc.phoneNumberId },
    contacts: [{ profile: { name: "X" }, wa_id: digits(from) }],
    messages: [{ from: digits(from), id: `wamid.IN${randomUUID().replace(/-/g, "")}`, timestamp: String(Math.floor(Date.now() / 1000)), ...message }],
  });
}
async function resultOf(res: Response): Promise<string> {
  expect(res.status).toBe(200);
  return ((await res.json()) as { result: string }).result;
}

describe.skipIf(!RUN)("[GA-WA2-WH] webhook y respuestas con cuentas por profesional", () => {
  let db: PrismaClient;
  let A: EphemeralTenant;
  let prac2: { userId: string; practitionerId: string };
  let fake: InstalledFakeGraph;
  let accC: FakeWhatsAppAccount;
  let accP: FakeWhatsAppAccount;
  let fetchSpy: MockInstance<typeof fetch>;
  let slot = 0;

  beforeAll(async () => {
    db = ownerClient();
    A = await createEphemeralTenant(db);
    prac2 = await addPractitioner(db, A, "PRACTITIONER");
  });
  afterAll(async () => {
    await A?.cleanup();
    await db?.$disconnect();
  });
  beforeEach(async () => {
    fake = installFakeGraph({ webhook: POST });
    fetchSpy = vi.spyOn(globalThis, "fetch");
    await db.whatsAppInbound.deleteMany({ where: { tenantId: A.tenantId } });
    await db.whatsAppMessage.deleteMany({ where: { tenantId: A.tenantId } });
    await db.whatsAppTemplate.deleteMany({ where: { tenantId: A.tenantId } });
    await db.whatsAppCredential.deleteMany({ where: { tenantId: A.tenantId } });
    await db.whatsAppAccount.deleteMany({ where: { tenantId: A.tenantId } });
    await db.notification.deleteMany({ where: { tenantId: A.tenantId } });
    await db.tenant.update({ where: { id: A.tenantId }, data: { phone: null, whatsapp: null, publicEmail: null } });
    accC = await connectFakeWhatsApp(db, A);
    accP = await connectFakeWhatsApp(db, A, { practitionerId: prac2.practitionerId, coexistence: true, autoReplyText: true });
  });
  afterEach(() => {
    vi.restoreAllMocks();
    fake.uninstall();
    vi.unstubAllEnvs();
  });

  /** Textos libres que salieron hacia Meta (cuerpo del POST a `/{phone_number_id}/messages`). */
  function sentTexts(): { phoneNumberId: string; to: string; body: string }[] {
    const out: { phoneNumberId: string; to: string; body: string }[] = [];
    for (const [input, init] of fetchSpy.mock.calls) {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const m = /\/([0-9]{5,25})\/messages(?:\?|$)/.exec(url);
      if (!m || typeof init?.body !== "string") continue;
      const b = JSON.parse(init.body) as { type?: string; to?: string; text?: { body?: string } };
      if (b.type === "text" && typeof b.text?.body === "string") out.push({ phoneNumberId: m[1], to: String(b.to), body: b.text.body });
    }
    return out;
  }

  async function patientWith(phone: string, consent: "GRANTED" | "REVOKED" = "GRANTED") {
    const patientId = await addPatient(db, A, { firstName: "Martina", lastName: "Gómez", phone });
    await db.patient.update({
      where: { id: patientId },
      data: { waConsent: consent, waConsentAt: new Date(), waConsentSource: "STAFF", waConsentVersion: WA_CONSENT_VERSION, waPhoneE164: phone },
    });
    return patientId;
  }

  /** Turno CONFIRMED + recordatorio REAL por la cuenta `acc` (encolado y despachado por la cola). */
  async function reminder(acc: FakeWhatsAppAccount, phone = uniquePhone()) {
    const patientId = await patientWith(phone);
    slot += 1;
    const booking = await db.booking.create({
      data: {
        tenantId: A.tenantId,
        practitionerId: acc.practitionerId ?? A.practitionerId,
        serviceId: A.serviceId,
        patientId,
        scheduledFor: new Date(Date.now() + 3 * DAY + slot * 3_600_000),
        durationMin: 45,
        status: "CONFIRMED",
        idempotencyKey: `test-${randomUUID()}`,
      },
    });
    const at = booking.scheduledFor;
    const [id] = await enqueue([
      {
        tenantId: A.tenantId,
        accountId: acc.accountId,
        kind: "BOOKING_REMINDER",
        trigger: "CRON",
        idempotencyKey: idemKey({ t: "br", bookingId: booking.id, scheduledFor: at }),
        patientId,
        bookingId: booking.id,
        bookingScheduledFor: at,
        templateName: TEMPLATE_SPECS.BOOKING_REMINDER.name,
        toHash: phoneHash(phone),
        toMasked: maskPhone(phone),
        expiresAt: new Date(at.getTime() - WA_MIN_LEAD_MS),
      },
    ]);
    expect((await dispatch(id, { tenantId: A.tenantId })).outcome).toBe("sent");
    const msg = await db.whatsAppMessage.findUniqueOrThrow({ where: { id } });
    return { phone, patientId, booking, messageId: id, wamid: msg.wamid! };
  }

  function queuedRow(acc: FakeWhatsAppAccount, to: string) {
    return {
      tenantId: A.tenantId,
      accountId: acc.accountId,
      kind: "REPLY" as const,
      trigger: "INBOUND" as const,
      idempotencyKey: `rp:test-${randomUUID()}`,
      templateName: null,
      toHash: phoneHash(to),
      toMasked: maskPhone(to),
      expiresAt: new Date(Date.now() + 600_000),
    };
  }

  const inbounds = () => db.whatsAppInbound.findMany({ where: { tenantId: A.tenantId }, orderBy: { createdAt: "asc" } });
  const replies = () => db.whatsAppMessage.findMany({ where: { tenantId: A.tenantId, kind: "REPLY" }, orderBy: { createdAt: "asc" } });

  it("[GA-WA2-WH1] un entrante al número del profesional queda en SU cuenta y la respuesta sale por SU número", async () => {
    const r = await reminder(accP);
    const hook = await pressButton(r.wamid, "x");
    expect(hook.webhookResult).toBe("cancel_requested");
    const [inb] = await inbounds();
    expect(inb).toMatchObject({ accountId: accP.accountId, outcome: "cancel_requested", messageId: r.messageId });
    const [rep] = await replies();
    expect(rep).toMatchObject({ accountId: accP.accountId, status: "SENT", toHash: phoneHash(r.phone) });
    const texts = sentTexts();
    expect(texts).toHaveLength(1);
    expect(texts[0]).toMatchObject({ phoneNumberId: accP.phoneNumberId, to: digits(r.phone) });
    // La cuenta del consultorio no se enteró de nada.
    expect((await db.whatsAppAccount.findUniqueOrThrow({ where: { id: accC.accountId } })).lastWebhookAt).toBeNull();
  });

  it("[GA-WA2-WH2] el botón de un mensaje de OTRA cuenta del consultorio → unknown_message (no toca el turno)", async () => {
    const r = await reminder(accC);
    const res = await POST(signedRequest(inboundBody(accP, r.phone, { type: "button", button: { payload: `wa1.c.${r.messageId}`, text: "Confirmo" } })));
    expect(await resultOf(res)).toBe("unknown_message");
    expect((await db.booking.findUniqueOrThrow({ where: { id: r.booking.id } })).patientConfirmedAt).toBeNull();
    expect(await replies()).toEqual([]);
    // Por la cuenta que lo mandó, sí vale.
    expect((await pressButton(r.wamid, "c")).webhookResult).toBe("confirmed");
  });

  it("[GA-WA2-WH3] BAJA por el número del profesional revoca en todo el consultorio y cancela la cola de todas sus cuentas", async () => {
    const phone = uniquePhone();
    const p1 = await patientWith(phone);
    const p2 = await patientWith(uniquePhone());
    await db.patient.update({ where: { id: p2 }, data: { waPhoneE164: phone } }); // la madre con dos hijos pacientes
    const other = uniquePhone();
    const [qC, qP, qOther] = await enqueue([queuedRow(accC, phone), queuedRow(accP, phone), queuedRow(accC, other)]);
    expect((await sendInbound(phone, "BAJA", { phoneNumberId: accP.phoneNumberId })).webhookResult).toBe("opted_out");
    for (const id of [p1, p2]) expect((await db.patient.findUniqueOrThrow({ where: { id } })).waConsent).toBe("REVOKED");
    expect((await db.whatsAppMessage.findUniqueOrThrow({ where: { id: qC } })).status).toBe("CANCELLED");
    expect((await db.whatsAppMessage.findUniqueOrThrow({ where: { id: qP } })).status).toBe("CANCELLED");
    expect((await db.whatsAppMessage.findUniqueOrThrow({ where: { id: qOther } })).status).toBe("QUEUED");
    expect((await inbounds())[0]).toMatchObject({ accountId: accP.accountId, kind: "OPT_OUT", outcome: "opted_out" });
  });

  it("[GA-WA2-WH4] respuesta con el texto propio renderizado; {telefono} nunca es el número de la cuenta que responde", async () => {
    const t = await db.tenant.update({
      where: { id: A.tenantId },
      data: { phone: accP.displayPhone, whatsapp: "+54 9 11 4000-1234", publicEmail: "hola@consultorio.test", publicBookingEnabled: true },
      select: { name: true, slug: true },
    });
    const own = "Hola, soy {consultorio}. Escribinos al {telefono} o a {email}. Turnos: {turnero}";
    await db.whatsAppAccount.update({ where: { id: accP.accountId }, data: { autoReplyMessage: own } });
    const phone = uniquePhone();
    expect((await sendInbound(phone, "¿me pasás el turno?", { phoneNumberId: accP.phoneNumberId })).webhookResult).toBe("auto_replied");
    const [sent] = sentTexts();
    expect(sent.phoneNumberId).toBe(accP.phoneNumberId);
    expect(sent.body).toContain(`Hola, soy ${t.name}.`);
    expect(sent.body).toContain("+54 9 11 4000-1234");
    expect(sent.body).toContain("hola@consultorio.test");
    expect(sent.body).toContain(bookingHref(t.slug));
    expect(digits(sent.body)).not.toContain(digits(accP.displayPhone));
    expect(sent.body).toBe(
      renderAutoReply(own, {
        clinicName: t.name,
        phone: "+54 9 11 4000-1234",
        email: "hola@consultorio.test",
        turneroUrl: `${env.NEXT_PUBLIC_APP_URL.replace(/\/+$/, "")}${bookingHref(t.slug)}`,
        coexistence: true,
      })
    );

    // Sin texto propio (NULL) y con el único teléfono = el de la cuenta: el de siempre de coexistencia, sin teléfono.
    await db.tenant.update({ where: { id: A.tenantId }, data: { whatsapp: null, publicEmail: null } });
    await db.whatsAppAccount.update({ where: { id: accP.accountId }, data: { autoReplyMessage: null } });
    const phone2 = uniquePhone();
    expect((await sendInbound(phone2, "hola", { phoneNumberId: accP.phoneNumberId })).webhookResult).toBe("auto_replied");
    const def = sentTexts().find((x) => x.to === digits(phone2))!;
    expect(def.body).not.toContain("no lee los mensajes");
    expect(def.body).toContain("por los medios de siempre");
    expect(digits(def.body)).not.toContain(digits(accP.displayPhone));

    // El agradecimiento de un botón tampoco publica el número propio (mismo `contactForAutoReply`).
    const r = await reminder(accP);
    expect((await pressButton(r.wamid, "x")).webhookResult).toBe("cancel_requested");
    const thanks = sentTexts().find((x) => x.to === digits(r.phone))!;
    expect(thanks.body).toContain("Gracias por avisar");
    expect(digits(thanks.body)).not.toContain(digits(accP.displayPhone));
  });

  it("[GA-WA2-WH5] un mensaje desde otro número vivo del consultorio → own_number, sin respuesta", async () => {
    // Las dos con respuesta automática: sin el corte, cada respuesta dispararía la del otro número.
    await db.whatsAppAccount.update({ where: { id: accC.accountId }, data: { autoReplyText: true } });
    expect((await sendInbound(`+${digits(accC.displayPhone)}`, "Hola, te escribo desde el consultorio", { phoneNumberId: accP.phoneNumberId })).webhookResult).toBe(
      "own_number"
    );
    expect(await replies()).toEqual([]);
    expect(sentTexts()).toEqual([]);
    expect((await inbounds())[0]).toMatchObject({ accountId: accP.accountId, kind: "TEXT", outcome: "own_number" });
  });

  it("[GA-WA2-WH6] coexistencia con la respuesta automática apagada (default al conectar) → sin respuesta", async () => {
    const coex = await connectFakeWhatsApp(db, A, { practitionerId: A.practitionerId, coexistence: true });
    expect((await db.whatsAppAccount.findUniqueOrThrow({ where: { id: coex.accountId } })).autoReplyText).toBe(false);
    expect((await sendInbound(uniquePhone(), "hola", { phoneNumberId: coex.phoneNumberId })).webhookResult).toBe("ignored");
    expect(await replies()).toEqual([]);
    expect(sentTexts()).toEqual([]);
  });

  it("[GA-WA2-WH7] smb_message_echoes / history / smb_app_state_sync → 200 ignored, sin filas ni log del cuerpo", async () => {
    const spies = (["info", "warn", "error", "debug"] as const)
      .filter((k) => typeof (logger as Record<string, unknown>)[k] === "function")
      .map((k) => vi.spyOn(logger, k as "info"));
    const secret = "dolor de rodilla 7c1e";
    const to = uniquePhone();
    const echo = await fakeGraphAppEcho({ phoneNumberId: accP.phoneNumberId, to, text: secret });
    expect(echo.webhookStatus).toBe(200);
    expect(echo.webhookResult).toBe("ignored");
    const meta = { messaging_product: "whatsapp", metadata: { display_phone_number: digits(accP.displayPhone), phone_number_id: accP.phoneNumberId } };
    const history = hookBody(accP.wabaId, "history", {
      ...meta,
      history: [{ metadata: { phase: 0, chunk_order: 1, progress: 100 }, threads: [{ id: digits(to), messages: [{ from: digits(to), id: "wamid.H1", type: "text", text: { body: secret } }] }] }],
    });
    const sync = hookBody(accP.wabaId, "smb_app_state_sync", { ...meta, state_sync: [{ type: "contact", contact: { full_name: "Paciente 7c1e", phone_number: digits(to) }, action: "add" }] });
    for (const b of [history, sync]) expect(await resultOf(await POST(signedRequest(b)))).toBe("ignored");

    expect(await inbounds()).toEqual([]);
    expect(await db.whatsAppMessage.count({ where: { tenantId: A.tenantId } })).toBe(0);
    expect((await db.whatsAppAccount.findUniqueOrThrow({ where: { id: accP.accountId } })).lastWebhookAt).toBeNull();
    const logged = JSON.stringify(spies.flatMap((s) => s.mock.calls));
    expect(logged).not.toContain("7c1e");
    expect(logged).not.toContain(digits(to).slice(-6));
  });

  it("[GA-WA2-WH8] PARTNER_REMOVED desconecta SOLO esa cuenta y le avisa a su dueño (el profesional)", async () => {
    const phone = uniquePhone();
    const [qC, qP] = await enqueue([queuedRow(accC, phone), queuedRow(accP, phone)]);
    expect((await fakeGraphPartnerRemoved(accP.wabaId, { fromApp: true })).webhookStatus).toBe(200);
    const p = await db.whatsAppAccount.findUniqueOrThrow({ where: { id: accP.accountId } });
    expect(p.status).toBe("DISCONNECTED");
    expect(await db.whatsAppCredential.count({ where: { accountId: accP.accountId } })).toBe(0);
    expect((await db.whatsAppMessage.findUniqueOrThrow({ where: { id: qP } })).status).toBe("CANCELLED");
    // La del consultorio, intacta.
    expect((await db.whatsAppAccount.findUniqueOrThrow({ where: { id: accC.accountId } })).status).toBe("ACTIVE");
    expect(await db.whatsAppCredential.count({ where: { accountId: accC.accountId } })).toBe(1);
    expect((await db.whatsAppMessage.findUniqueOrThrow({ where: { id: qC } })).status).toBe("QUEUED");
    // D-WA2-14: el aviso va al profesional dueño del número, con el link de su pestaña; no a los titulares.
    const notes = await db.notification.findMany({ where: { tenantId: A.tenantId, kind: "WHATSAPP_ACCOUNT" } });
    expect(notes.map((n) => n.userId)).toEqual([prac2.userId]);
    expect(notes[0].link).toBe("/configuracion?tab=mi-whatsapp");
  });

  it("[GA-WA2-WH9] un problema de la cuenta (account_update) se marca en la cuenta ruteada, no en la del consultorio", async () => {
    const res = await POST(signedRequest(hookBody(accP.wabaId, "account_update", { event: "ACCOUNT_VIOLATION", waba_info: { waba_id: accP.wabaId } })));
    expect(res.status).toBe(200);
    expect((await db.whatsAppAccount.findUniqueOrThrow({ where: { id: accP.accountId } })).lastErrorCode).not.toBeNull();
    expect((await db.whatsAppAccount.findUniqueOrThrow({ where: { id: accC.accountId } })).lastErrorCode).toBeNull();
    const notes = await db.notification.findMany({ where: { tenantId: A.tenantId, kind: "WHATSAPP_ACCOUNT" } });
    expect(notes.map((n) => n.userId)).toEqual([prac2.userId]);
  });

  it("[GA-WA2-WH10] el tope de 1 respuesta automática cada 24 h es por cuenta y número", async () => {
    await db.whatsAppAccount.update({ where: { id: accC.accountId }, data: { autoReplyText: true } });
    const phone = uniquePhone();
    expect((await sendInbound(phone, "hola", { phoneNumberId: accC.phoneNumberId })).webhookResult).toBe("auto_replied");
    expect((await sendInbound(phone, "hola", { phoneNumberId: accP.phoneNumberId })).webhookResult).toBe("auto_replied");
    expect((await sendInbound(phone, "¿hola?", { phoneNumberId: accP.phoneNumberId })).webhookResult).toBe("auto_reply_limited");
    expect((await sendInbound(phone, "¿hola?", { phoneNumberId: accC.phoneNumberId })).webhookResult).toBe("auto_reply_limited");
    const reps = await replies();
    expect(reps.map((r) => r.accountId).sort()).toEqual([accC.accountId, accP.accountId].sort());
  });
});
