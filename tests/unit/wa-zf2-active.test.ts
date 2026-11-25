/**
 * [ZF2] La regla «WhatsApp activo» unificada (`lib/whatsapp/active-internal.ts`) y sus tres usuarios: turnero
 * (`turneroWhatsAppActive`, variante `notices`), agenda (`agendaWhatsAppFor`, `channel`) y pantallas del paciente
 * (`tenantWhatsAppActive`, `channel`). Se reemplaza SOLO la lectura de las cuentas (`getLiveAccountsCached`, que es
 * base + cache de Next; GA WA2: consultorio + números propios); las reglas son las reales.
 */
import { vi, describe, it, expect, beforeEach } from "vitest";

const live = vi.hoisted(() => ({ fn: vi.fn() }));
vi.mock("@/lib/whatsapp/account-internal", () => ({ getLiveAccountsCached: live.fn }));

import { anyWhatsAppActive, isWhatsAppActive, tenantWhatsAppActiveFor, whatsAppActiveFor, type WaActiveAccount } from "@/lib/whatsapp/active-internal";
import type { LiveWaAccount, LiveWaAccounts } from "@/lib/whatsapp/account-internal";
import { readFileSync } from "node:fs";
import { tenantWhatsAppActive } from "@/lib/whatsapp-patient-ui-internal";

/** El turnero y la agenda arrastran `lib/bookings` (cache de React): su cableado se fija por fuente; el efecto, en
 *  integración (tests/integration/wa-s8-turnero.test.ts, wa-s7-agenda.test.ts). */
const src = (f: string) => readFileSync(f, "utf8");

const acc = (o: Partial<WaActiveAccount> = {}): WaActiveAccount => ({
  status: "ACTIVE",
  mode: "fake",
  autoBookingNotice: true,
  autoReminder: true,
  ...o,
});

describe("[ZF2] isWhatsAppActive", () => {
  it("[ZF2] channel: ACTIVE y mismo modo; nada más", () => {
    expect(isWhatsAppActive(acc(), "fake", "channel")).toBe(true);
    expect(isWhatsAppActive(acc({ autoBookingNotice: false, autoReminder: false }), "fake", "channel")).toBe(true);
    expect(isWhatsAppActive(acc({ status: "SETUP" }), "fake", "channel")).toBe(false);
    expect(isWhatsAppActive(acc({ status: "REAUTH_REQUIRED" }), "fake", "channel")).toBe(false);
    expect(isWhatsAppActive(acc(), "sandbox", "channel")).toBe(false);
    expect(isWhatsAppActive(acc(), "off", "channel")).toBe(false);
    expect(isWhatsAppActive(null, "fake", "channel")).toBe(false);
  });

  it("[ZF2] notices: además, al menos un aviso automático prendido", () => {
    expect(isWhatsAppActive(acc(), "fake", "notices")).toBe(true);
    expect(isWhatsAppActive(acc({ autoBookingNotice: false }), "fake", "notices")).toBe(true);
    expect(isWhatsAppActive(acc({ autoReminder: false }), "fake", "notices")).toBe(true);
    expect(isWhatsAppActive(acc({ autoBookingNotice: false, autoReminder: false }), "fake", "notices")).toBe(false);
    expect(isWhatsAppActive(acc({ mode: "live" }), "fake", "notices")).toBe(false);
  });
});

describe("[ZF2] los tres usuarios usan la regla común con su variante", () => {
  beforeEach(() => {
    live.fn.mockReset();
  });

  it("[ZF2] con `off` no se lee la cuenta", async () => {
    expect(await tenantWhatsAppActive("t1", "off")).toBe(false);
    expect(await tenantWhatsAppActiveFor("t1", "notices", { mode: "off", logEvent: "x" })).toBe(false);
    expect(live.fn).not.toHaveBeenCalled();
  });

  it("[ZF2] con los dos avisos apagados: `notices` false; el paciente sigue con el canal", async () => {
    live.fn.mockResolvedValue({ clinic: { ...acc({ autoBookingNotice: false, autoReminder: false }), id: "a", tenantId: "t1" }, byPractitioner: {} });
    expect(await tenantWhatsAppActiveFor("t1", "notices", { mode: "fake", logEvent: "x" })).toBe(false);
    expect(await tenantWhatsAppActive("t1", "fake")).toBe(true);
  });

  it("[ZF2] turnero (notices), agenda y paciente (channel) delegan en la regla común: no queda ninguna copia", () => {
    const turnero = src("lib/public-booking-internal.ts");
    // GA WA2 (WA2-CONS): el turnero es por profesional (el remitente de un turno de cada uno, C-WA2-1), con la misma regla.
    expect(turnero).toMatch(/whatsAppActiveFor\(tenantId, practitionerId, "notices"/);
    expect(turnero).toMatch(/isWhatsAppActive\(pickWaSender\(accounts, pid, mode\)\?\.account \?\? null, mode, "notices"\)/);
    expect(src("lib/agenda-page-loader.ts")).toMatch(/tenantWhatsAppActiveFor\(tenantId, "channel"/);
    expect(src("lib/whatsapp-patient-ui-internal.ts")).toMatch(/tenantWhatsAppActiveFor\(tenantId, "channel"/);
    for (const f of ["lib/public-booking-internal.ts", "lib/agenda-page-loader.ts", "lib/whatsapp-patient-ui-internal.ts"]) {
      expect(src(f)).not.toMatch(/a\??\.status === "ACTIVE" && a\.mode === mode/);
    }
  });

  it("[ZF2] si la lectura falla → false, no tira", async () => {
    live.fn.mockRejectedValue(new Error("db down"));
    expect(await tenantWhatsAppActiveFor("t1", "channel", { mode: "fake", logEvent: "x" })).toBe(false);
    expect(await tenantWhatsAppActive("t1", "fake")).toBe(false);
  });
});

/** GA WA2 (W2a, WA2-ACT): la regla con cuentas por profesional, sobre la MISMA elección que el envío (`resolveWaSender`). */
describe("[GA-WA2-ACT] activo con números propios", () => {
  const full = (o: Partial<LiveWaAccount> = {}): LiveWaAccount => ({
    id: "x",
    tenantId: "t1",
    practitionerId: null,
    coexistence: false,
    practitionerActive: true,
    mode: "fake",
    status: "ACTIVE",
    setupStep: "DONE",
    wabaId: "1",
    phoneNumberId: "2",
    autoBookingNotice: true,
    autoReminder: true,
    autoReplyText: true,
    paymentIssueAt: null,
    connectedAt: "2026-11-25T00:00:00.000Z",
    ...o,
  });
  const accounts = (o: Partial<LiveWaAccounts> = {}): LiveWaAccounts => ({ clinic: null, byPractitioner: {}, ...o });

  it("[GA-WA2-ACT] consultorio vivo decide solo (sin segunda caída); sin él alcanza un número propio", () => {
    const p = full({ id: "p", practitionerId: "P" });
    const quietClinic = full({ id: "c", autoBookingNotice: false, autoReminder: false });
    expect(anyWhatsAppActive(accounts({ byPractitioner: { P: p } }), "fake", "notices")).toBe(true);
    expect(anyWhatsAppActive(accounts({ clinic: quietClinic, byPractitioner: { P: p } }), "fake", "notices")).toBe(false);
    expect(anyWhatsAppActive(accounts({ clinic: quietClinic }), "fake", "channel")).toBe(true);
    // Consultorio reconectando (SETUP): cae a los profesionales.
    expect(anyWhatsAppActive(accounts({ clinic: full({ status: "SETUP" }), byPractitioner: { P: p } }), "fake", "notices")).toBe(true);
    expect(anyWhatsAppActive(accounts({ byPractitioner: { P: full({ mode: "live" }) } }), "fake", "channel")).toBe(false);
    expect(anyWhatsAppActive(accounts({ byPractitioner: { P: p } }), "off", "channel")).toBe(false);
  });

  it("[GA-WA2-ACT] whatsAppActiveFor: el remitente del turno de ESE profesional", async () => {
    live.fn.mockReset();
    live.fn.mockResolvedValue(accounts({ byPractitioner: { P: full({ id: "p", practitionerId: "P" }) } }));
    expect(await whatsAppActiveFor("t1", "P", "notices", { mode: "fake" })).toBe(true);
    expect(await whatsAppActiveFor("t1", "Q", "channel", { mode: "fake" })).toBe(false);
    expect(await whatsAppActiveFor("t1", null, "channel", { mode: "fake" })).toBe(false);
    live.fn.mockReset();
    expect(await whatsAppActiveFor("t1", "P", "channel", { mode: "off" })).toBe(false);
    expect(live.fn).not.toHaveBeenCalled();
    live.fn.mockRejectedValue(new Error("db down"));
    expect(await whatsAppActiveFor("t1", "P", "channel", { mode: "fake" })).toBe(false);
  });
});
