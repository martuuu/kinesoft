/**
 * [GA-WA2-K2] C-WA2-1 / D-WA2-1 / B3 / B4 / D-TEL-3 · remitente (`lib/whatsapp/sender.ts`) y la lógica pura nueva de
 * `lib/whatsapp/logic.ts`: elegibilidad de la cancelación, `classifyRef` con `notify`, series por remitente, claves
 * `bx:`/`bxs:`, `reminderWillSend` y extranjeros con `+`.
 *
 * Se corre con TZ=UTC y TZ=AR: nada depende del reloj del host (todo `now` es fijo).
 */
import { describe, expect, it } from "vitest";
import { resolveWaSender, type WaSenderCandidate } from "@/lib/whatsapp/sender";
import {
  cancelEligibility,
  classifyRef,
  eligibility,
  groupSeries,
  idemKey,
  IDEM_KEY_RE,
  reminderWillSend,
  senderAllows,
  type WaCancelInput,
} from "@/lib/whatsapp/logic";

const M = 60_000;
const H = 60 * M;
const NOW = new Date("2026-11-25T15:00:00.000Z"); // 12:00 AR
const CONNECTED = new Date("2026-10-01T12:00:00.000Z");
const T = new Date(NOW.getTime() + 26 * H);
const PHONE = "11 2345-6789";
const E164 = "+5491123456789";

const acc = (over: Partial<WaSenderCandidate> = {}): WaSenderCandidate => ({
  id: "acc-c",
  status: "ACTIVE",
  mode: "fake",
  connectedAt: CONNECTED.toISOString(),
  autoBookingNotice: true,
  autoReminder: true,
  autoReplyText: true,
  ...over,
});
const pro = (over: Partial<WaSenderCandidate> = {}) => acc({ id: "acc-p", practitionerActive: true, ...over });

describe("[GA-WA2-K2] resolveWaSender (C-WA2-1, D-WA2-1)", () => {
  it("[GA-WA2-K2-1] el consultorio ACTIVE en el modo vigente gana aunque el profesional también tenga cuenta", () => {
    const r = resolveWaSender({ mode: "fake", clinic: acc(), practitioner: pro() });
    expect(r).toEqual({ account: acc(), scope: "clinic" });
  });

  it("[GA-WA2-K2-2] consultorio en SETUP o REAUTH_REQUIRED (o de otro modo) cae al profesional", () => {
    for (const clinic of [acc({ status: "SETUP" }), acc({ status: "REAUTH_REQUIRED" }), acc({ mode: "sandbox" }), null]) {
      expect(resolveWaSender({ mode: "fake", clinic, practitioner: pro() })).toEqual({ account: pro(), scope: "practitioner" });
    }
  });

  it("[GA-WA2-K2-3] profesional con la membresía deshabilitada (o sin el dato: falla cerrada) no cuenta", () => {
    expect(resolveWaSender({ mode: "fake", clinic: null, practitioner: pro({ practitionerActive: false }) })).toBeNull();
    expect(resolveWaSender({ mode: "fake", clinic: null, practitioner: pro({ practitionerActive: undefined }) })).toBeNull();
  });

  it("[GA-WA2-K2-4] modo distinto, estado no ACTIVE, canal apagado o ninguna cuenta → null", () => {
    expect(resolveWaSender({ mode: "live", clinic: acc(), practitioner: pro() })).toBeNull();
    expect(resolveWaSender({ mode: "fake", clinic: acc({ status: "SETUP" }), practitioner: pro({ status: "REAUTH_REQUIRED" }) })).toBeNull();
    expect(resolveWaSender({ mode: "off", clinic: acc(), practitioner: pro() })).toBeNull();
    expect(resolveWaSender({ mode: "fake", clinic: null, practitioner: null })).toBeNull();
  });

  it("[GA-WA2-K2-5] deciden las llaves y la plantilla de la cuenta elegida, sin segunda caída", () => {
    const clinic = acc({ autoReminder: false, autoBookingNotice: false });
    const s = resolveWaSender({ mode: "fake", clinic, practitioner: pro() });
    expect(s?.scope).toBe("clinic");
    expect(senderAllows(s, "reminder", "APPROVED")).toEqual({ ok: false, reason: "disabled" });
    expect(senderAllows(s, "notice", "APPROVED")).toEqual({ ok: false, reason: "disabled" });
    const s2 = resolveWaSender({ mode: "fake", clinic: acc(), practitioner: pro() });
    expect(senderAllows(s2, "notice", "PENDING")).toEqual({ ok: false, reason: "template_pending" });
    expect(senderAllows(s2, "notice", "APPROVED")).toEqual({ ok: true });
    expect(senderAllows(null, "notice", "APPROVED")).toEqual({ ok: false, reason: "no_account" });
  });
});

const cancelBase: WaCancelInput = {
  by: { userId: "u1" },
  status: "CANCELLED",
  cancelSource: "STAFF",
  scheduledFor: T,
  createdAt: new Date(NOW.getTime() - 3 * 24 * H),
  patientId: "pat1",
  patient: { phone: PHONE, waConsent: "GRANTED", waPhoneE164: E164 },
  noticeSent: false,
  connectedAt: CONNECTED,
};

describe("[GA-WA2-K2] cancelEligibility (B3)", () => {
  it("[GA-WA2-K2-6] sale con las fuentes del equipo (STAFF, BLOCK, PLAN) y por el número consentido", () => {
    for (const cancelSource of ["STAFF", "BLOCK", "PLAN"]) {
      expect(cancelEligibility({ ...cancelBase, cancelSource }, NOW)).toEqual({ ok: true, e164: E164 });
    }
  });

  it("[GA-WA2-K2-7] no sale con PATIENT_*, ARCHIVE, HOLD_LAPSED, UNKNOWN ni NULL, ni sin actor del equipo", () => {
    for (const cancelSource of ["PATIENT_PORTAL", "PATIENT_LINK", "ARCHIVE", "HOLD_LAPSED", "UNKNOWN", null]) {
      expect(cancelEligibility({ ...cancelBase, cancelSource }, NOW)).toEqual({ ok: false, reason: "source" });
    }
    expect(cancelEligibility({ ...cancelBase, by: { userId: null } }, NOW)).toEqual({ ok: false, reason: "not_staff" });
    expect(cancelEligibility({ ...cancelBase, by: undefined }, NOW)).toEqual({ ok: false, reason: "not_staff" });
    expect(cancelEligibility({ ...cancelBase, status: "CONFIRMED" }, NOW)).toEqual({ ok: false, reason: "not_cancelled" });
    expect(cancelEligibility({ ...cancelBase, patient: { ...cancelBase.patient!, waConsent: "REVOKED" } }, NOW)).toEqual({
      ok: false,
      reason: "revoked",
    });
  });

  it("[GA-WA2-K2-8] solo turnos futuros, sin el mínimo de 60′ de los otros avisos", () => {
    expect(cancelEligibility({ ...cancelBase, scheduledFor: new Date(NOW.getTime() + 10 * M) }, NOW).ok).toBe(true);
    expect(cancelEligibility({ ...cancelBase, scheduledFor: NOW }, NOW)).toEqual({ ok: false, reason: "past" });
    expect(cancelEligibility({ ...cancelBase, scheduledFor: new Date(NOW.getTime() - H) }, NOW)).toEqual({ ok: false, reason: "past" });
  });

  it("[GA-WA2-K2-9] «lo conocía»: aviso enviado de ese turno, o creado antes de max(now−2h, connectedAt)", () => {
    const fresh = { ...cancelBase, createdAt: new Date(NOW.getTime() - 30 * M) };
    expect(cancelEligibility(fresh, NOW)).toEqual({ ok: false, reason: "unknown_to_patient" });
    expect(cancelEligibility({ ...fresh, noticeSent: true }, NOW).ok).toBe(true);
    // Creado hace 3 h (fuera de la ventana de «recién creado»), con la cuenta conectada antes: sale.
    const old3h = { ...cancelBase, createdAt: new Date(NOW.getTime() - 3 * H) };
    expect(cancelEligibility(old3h, NOW).ok).toBe(true);
    // Creado hace 30′ pero ANTES de conectar la cuenta (hace 10′): lo supo por otro lado → sale.
    expect(cancelEligibility({ ...fresh, connectedAt: new Date(NOW.getTime() - 10 * M) }, NOW).ok).toBe(true);
    // Creado hace 3 h y DESPUÉS de conectar (hace 4 h): ya pasó la ventana de 2 h → lo conocía, sale.
    expect(cancelEligibility({ ...old3h, connectedAt: new Date(NOW.getTime() - 4 * H) }, NOW).ok).toBe(true);
    // Creado hace 30′ y después de conectar (hace 5 h), sin aviso: no (es el `fresh` de arriba con otra conexión).
    expect(cancelEligibility({ ...fresh, connectedAt: new Date(NOW.getTime() - 5 * H) }, NOW).ok).toBe(false);
  });
});

describe("[GA-WA2-K2] classifyRef con notify, series por remitente y claves bx/bxs", () => {
  it("[GA-WA2-K2-10] classifyRef reconoce notify === \"cancelled\" (aunque sea recién creado); Recepción sigue afuera", () => {
    const fresh = { createdAt: new Date(NOW.getTime() - 5 * M), scheduledFor: T };
    expect(classifyRef({ scheduledFor: T, notify: "cancelled" }, fresh, NOW, CONNECTED)).toBe("cancelled");
    expect(classifyRef({ scheduledFor: T, notify: "created" }, fresh, NOW, CONNECTED)).toBe("created");
    expect(classifyRef({ scheduledFor: T, notify: "cancelled", kind: "reception" }, fresh, NOW, CONNECTED)).toBeNull();
  });

  it("[GA-WA2-K2-11] groupSeries agrupa por (remitente, serie)", () => {
    const b = (id: string, h: number, senderId?: string) => ({
      bookingId: id,
      seriesId: "s1",
      programId: null,
      scheduledFor: new Date(NOW.getTime() + h * H),
      senderId,
    });
    const g = groupSeries([b("a", 24, "acc-c"), b("b", 48, "acc-c"), b("c", 30, "acc-p"), b("d", 72, "acc-p")]);
    expect(g.map((x) => [x.seriesKey, x.senderId, x.bookings.map((y) => y.bookingId)])).toEqual([
      ["s1", "acc-c", ["a", "b"]],
      ["s1", "acc-p", ["c", "d"]],
    ]);
    // Una serie partida en dos remitentes con uno solo de cada lado: dos turnos sueltos.
    const g2 = groupSeries([b("a", 24, "acc-c"), b("c", 30, "acc-p")]);
    expect(g2.map((x) => [x.seriesKey, x.senderId])).toEqual([
      [null, "acc-c"],
      [null, "acc-p"],
    ]);
    // Sin remitente: lo de siempre.
    expect(groupSeries([b("a", 24), b("b", 48)])[0]).toMatchObject({ seriesKey: "s1", senderId: null });
  });

  it("[GA-WA2-K2-12] idemKey bx:/bxs: cumplen el CHECK de M15 y llevan el epoch del horario", () => {
    const bx = idemKey({ t: "bx", bookingId: "ckbooking123", scheduledFor: T });
    const bxs = idemKey({ t: "bxs", seriesKey: "p.ckprog456", scheduledFor: T });
    const ep = Math.floor(T.getTime() / 1000);
    expect(bx).toBe(`bx:ckbooking123:${ep}`);
    expect(bxs).toBe(`bxs:p.ckprog456:${ep}`);
    expect(IDEM_KEY_RE.test(bx) && IDEM_KEY_RE.test(bxs)).toBe(true);
    expect(() => idemKey({ t: "bx", bookingId: "con espacio", scheduledFor: T })).toThrow(RangeError);
  });
});

describe("[GA-WA2-K2] reminderWillSend (B4) y extranjeros (D-TEL-3)", () => {
  const sender = { account: acc(), scope: "clinic" as const };
  const base = {
    sender,
    template: "APPROVED" as const,
    tenant: { status: "ACTIVE", subscriptionStatus: "ACTIVE" },
    booking: { status: "CONFIRMED", patientId: "pat1", scheduledFor: T },
    patient: { phone: PHONE, waConsent: "GRANTED" as const, waPhoneE164: E164 },
    now: NOW,
  };

  it("[GA-WA2-K2-13] reminderWillSend: única regla del cron de las 18 y la predicción de las 08", () => {
    expect(reminderWillSend(base)).toEqual({ ok: true, e164: E164, accountId: "acc-c" });
    expect(reminderWillSend({ ...base, sender: null })).toEqual({ ok: false, reason: "no_account" });
    expect(reminderWillSend({ ...base, sender: { ...sender, account: acc({ autoReminder: false }) } })).toEqual({
      ok: false,
      reason: "disabled",
    });
    expect(reminderWillSend({ ...base, template: "PENDING" })).toEqual({ ok: false, reason: "template_pending" });
    expect(reminderWillSend({ ...base, template: null })).toEqual({ ok: false, reason: "template_pending" });
    expect(reminderWillSend({ ...base, tenant: { status: "SUSPENDED", subscriptionStatus: "ACTIVE" } })).toEqual({
      ok: false,
      reason: "tenant_inactive",
    });
    expect(reminderWillSend({ ...base, tenant: { status: "ACTIVE", subscriptionStatus: "CANCELLED" } })).toEqual({
      ok: false,
      reason: "tenant_inactive",
    });
    expect(reminderWillSend({ ...base, booking: { ...base.booking, status: "CANCELLED" } })).toEqual({ ok: false, reason: "not_confirmed" });
    expect(reminderWillSend({ ...base, patient: { ...base.patient, waConsent: null } })).toEqual({ ok: false, reason: "no_consent" });
    expect(reminderWillSend({ ...base, booking: { ...base.booking, scheduledFor: new Date(NOW.getTime() + 30 * M) } })).toEqual({
      ok: false,
      reason: "too_soon",
    });
  });

  it("[GA-WA2-K2-14] un extranjero con + y consentimiento es apto; un fijo argentino sigue sin serlo", () => {
    const uy = { phone: "+598 94 123 456", waConsent: "GRANTED" as const, waPhoneE164: "+59894123456" };
    expect(eligibility({ status: "CONFIRMED", patientId: "pat1", scheduledFor: T, patient: uy }, NOW)).toEqual({
      ok: true,
      e164: "+59894123456",
    });
    expect(cancelEligibility({ ...cancelBase, patient: uy }, NOW)).toEqual({ ok: true, e164: "+59894123456" });
    const fijo = { phone: "011 4321-5678", waConsent: "GRANTED" as const, waPhoneE164: E164 };
    expect(eligibility({ status: "CONFIRMED", patientId: "pat1", scheduledFor: T, patient: fijo }, NOW)).toEqual({
      ok: false,
      reason: "invalid_phone",
    });
  });
});
