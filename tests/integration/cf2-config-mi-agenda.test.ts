/**
 * [CF2-TL] Pestaña personal «Mi agenda» de `/configuracion` (brief CF2 T.C) y la anticipación por profesional en
 * Profesionales (T.A), sobre el loader REAL (`loadConfiguracionPage(actor, caps)`, como la página).
 *
 * Qué se fija:
 *   1. Quién la recibe: el miembro clínico con profesional propio (mismo gate que «Mis fichas»); la Secretaria (aun con
 *      «Configuración») y el soporte no (null).
 *   2. Shape: las columnas de M21 del profesional PROPIO tal cual están en la base (nunca las de otro), el switch
 *      propio del turnero (el mismo dato que lee el layout), la anticipación del consultorio para «Usar la del
 *      consultorio (N)» y el estado del turnero del consultorio.
 *   3. Presupuesto: sin tx nueva; el Titular y el ADMIN, 0 sentencias nuevas (la anticipación del consultorio ya viene en
 *      la fila del Tenant); el Profesional sin delegaciones, +1 (no lee el Tenant: ver la cabecera del loader).
 *   4. Profesionales: cada fila del resumen trae su `publicMinLeadMinutes` y el del consultorio, del select de siempre.
 *   5. Aislamiento: nada del otro consultorio (en el rol owner BYPASSRLS el `where: { tenantId }` es la única barrera).
 */
import { vi, describe, it, expect, beforeAll, afterAll } from "vitest";

vi.mock("@/lib/db", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/db")>();
  const { installQueryCounter } = await import("@/tests/helpers/query-counter");
  return { ...actual, ...installQueryCounter() };
});

// Entrar como soporte pide el step-up de 2FA; se da por hecho (el corte real lo prueba two-factor.test.ts).
vi.mock("@/lib/two-factor-step-up", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/two-factor-step-up")>()),
  requireStepUp: async () => {},
}));

import type { PrismaClient } from "@prisma/client";
import { createECDH } from "node:crypto";
import { cookies } from "next/headers";
import { measure } from "@/tests/helpers/query-counter";
import { asUser } from "@/tests/helpers/actor";
import {
  ownerClient,
  createEphemeralTenant,
  addPractitioner,
  addStaff,
  type EphemeralTenant,
} from "@/tests/helpers/tenant-factory";
import { getActor } from "@/lib/session";
import { capabilitiesForActor } from "@/lib/authz";
import { startSupport } from "@/lib/platform-support";
import { SUPPORT_COOKIE } from "@/lib/support-session-internal";
import { loadConfiguracionPage } from "@/lib/configuracion-page-loader";

const RUN = process.env.INTEGRATION === "1";

/** Fechas a string como las ve el cliente (props serializadas). */
const plain = <T,>(v: T): unknown => JSON.parse(JSON.stringify(v));

describe.skipIf(!RUN)("[CF2-TL] /configuracion: «Mi agenda» y la anticipación por profesional", () => {
  let db: PrismaClient;
  let T: EphemeralTenant;
  let U: EphemeralTenant;
  let pro: { userId: string; practitionerId: string };
  let secretaryUserId: string;
  const consentAt = new Date("2026-11-01T13:00:00.000Z");

  beforeAll(async () => {
    db = ownerClient();
    T = await createEphemeralTenant(db, { saasPlan: "CLINICA" });
    U = await createEphemeralTenant(db, { saasPlan: "CLINICA" });
    pro = await addPractitioner(db, T, "PRACTITIONER");
    secretaryUserId = (await addStaff(db, T, "ASSISTANT", { grantSettings: true })).userId;
    await db.tenant.update({ where: { id: T.tenantId }, data: { publicBookingEnabled: true, publicMinLeadMinutes: 120 } });
    await db.practitioner.update({
      where: { id: pro.practitionerId },
      data: {
        publicBookingEnabled: true,
        publicMinLeadMinutes: 180,
        contactWhatsapp: "+5491155550101",
        showContactInLeadWindow: true,
        contactConsentAt: consentAt,
        contactConsentVersion: "cf2-lead-contact-v1",
        notifyBookingEmail: true,
        notifyBookingPush: false,
      },
    });
    // Del otro consultorio, con valores que no se tienen que colar en T.
    await db.tenant.update({ where: { id: U.tenantId }, data: { publicMinLeadMinutes: 999 } });
    await db.practitioner.update({
      where: { id: U.practitionerId },
      data: { publicMinLeadMinutes: 777, contactWhatsapp: "+5491199990202", notifyBookingPush: true },
    });
  }, 60_000);

  afterAll(async () => {
    if (db) {
      for (const t of [T, U]) await t?.cleanup();
      await db.$disconnect();
    }
  });

  async function load(userId: string) {
    asUser(userId);
    const actor = await getActor();
    const caps = await capabilitiesForActor(actor);
    return measure(() => loadConfiguracionPage(actor, caps));
  }

  it("[CF2-TL1] Profesional sin delegaciones: «Mi agenda» con sus columnas y la anticipación del consultorio (1 tx, +1 sentencia)", async () => {
    const { result: r, m } = await load(pro.userId);
    console.info(`[CF2-TL1] /configuracion Profesional: ${m.transactions} tx · ${m.statements} sentencias (app ${m.byClient.app} · service ${m.byClient.service})`);
    expect(m.transactions).toBeLessThanOrEqual(1);
    // +1 declarada: la anticipación del consultorio (el Profesional sin delegaciones no lee la fila del Tenant).
    // [CT-L] +1 más DECLARADA (05-nov): la matrícula de la persona para «Mi agenda» (UserProfile, `ownLicenseInTx`).
    // [CF4 PNU] +1 más DECLARADA (09-nov): las preferencias de avisos de la pestaña «Avisos» (UserPreferences.notificationPrefs),
    // la misma que sube pf2-config-budget (Profesional 6 → 7).
    // [AUS-U3] +1 más DECLARADA (14-nov, BC3 E15): sus plazos, seña y cargo por ausencia (`loadBookingPolicyConfigInTx`),
    // la misma que sube pf2-config-budget (Profesional 7 → 8). Los plazos y la seña del consultorio viajan en la lectura
    // de la anticipación (LEFT JOIN, +0).
    expect(m.statements).toBeLessThanOrEqual(PRO_BASELINE_STATEMENTS + 4);
    expect(plain(r.miAgenda)).toEqual({
      practitionerId: pro.practitionerId,
      name: expect.any(String),
      publicBookingEnabled: true,
      tenantPublicBookingEnabled: true,
      publicMinLeadMinutes: 180,
      tenantPublicMinLeadMinutes: 120,
      contactWhatsapp: "+5491155550101",
      showContactInLeadWindow: true,
      contactConsentAt: consentAt.toISOString(),
      notifyBookingEmail: true,
      notifyBookingPush: false,
      // CF3 AU-C (D-CF3-3/5/12): los switches de M22 (defaults) y el link propio, sin sentencias nuevas.
      ownPublicBookingEnabled: true,
      showPublicPrice: true,
      showContactForInsured: false,
      tenantSlug: T.slug,
      bookingUrl: `/c/${T.slug}/booking?pro=${pro.practitionerId}`,
      // CF3b CT-L (M23): la matrícula de la persona (no cargó).
      license: { license: null, updatedAt: null },
      // CF3b PH-S (M24): la foto de la persona (no subió) y el opt-in de este consultorio (default false). 0 sentencias:
      // viaja en la misma lectura de UserProfile que la matrícula y en el select del profesional.
      photo: { url: null, showPublic: false },
      // [AUS-U3] BC3: lo del consultorio que hereda (sin plazos ni cargo; sin cobros online la seña no viaja) y lo suyo.
      bookingPolicy: {
        // CF6b C-PSM15 (PSM-POL): la regla del plan viaja con la del turno (`planRule`, null = sin regla).
        clinic: { cancelMinMinutes: null, rescheduleMinMinutes: null, deposit: null, feeRule: null, planRule: null },
        own: { practitionerId: pro.practitionerId, name: expect.any(String), policy: null, feeRule: null, planRule: null, depositAccountReady: null },
      },
    });
    // El nombre es el del actor (el mismo que ve en la agenda), nunca el email.
    expect(r.miAgenda?.name).not.toContain("@");
    const blob = JSON.stringify(r.miAgenda);
    expect(blob).not.toContain(U.practitionerId);
    expect(blob).not.toMatch(/999|777|5491199990202/);
  });

  it("[CF2-TL2] Titular: «Mi agenda» sin sentencias nuevas (la anticipación del consultorio sale de la fila del Tenant)", async () => {
    const { result: r, m } = await load(T.userId);
    expect(m.transactions).toBeLessThanOrEqual(3);
    // Mismo techo que pf2-config-budget (42): «Mi agenda» y la anticipación de Profesionales son columnas de selects
    // que ya corrían.
    // [CT-L] 42 → 43: la matrícula de la persona, +1 declarada (también en pf2-config-budget).
    // [CF4 PNU] 43 → 44: preferencias de «Avisos», +1 declarada (también en pf2-config-budget).
    expect(m.statements).toBeLessThanOrEqual(44);
    expect(r.miAgenda).toMatchObject({
      practitionerId: T.practitionerId,
      publicMinLeadMinutes: null,
      tenantPublicMinLeadMinutes: 120,
      contactWhatsapp: null,
      showContactInLeadWindow: false,
      contactConsentAt: null,
      notifyBookingEmail: false,
      notifyBookingPush: false,
    });
  });

  it("[CF2-TL3] Profesionales: cada fila del resumen trae su anticipación y la del consultorio", async () => {
    const { result: r } = await load(T.userId);
    const by = Object.fromEntries(r.scheduleSummary.map((s) => [s.practitionerId, s.publicLead]));
    expect(by[pro.practitionerId]).toEqual({ own: 180, tenant: 120 });
    expect(by[T.practitionerId]).toEqual({ own: null, tenant: 120 });
    expect(Object.keys(by)).not.toContain(U.practitionerId);
  });

  it("[CF2-TL4] la Secretaria con «Configuración» y el soporte no reciben «Mi agenda»", async () => {
    const s = await load(secretaryUserId);
    expect(s.result.miAgenda).toBeNull();
    expect(s.result.fichas).toBeNull();

    const H = await createEphemeralTenant(db);
    await db.userProfile.update({ where: { id: H.userId }, data: { isPlatformAdmin: true } });
    try {
      cookies().delete(SUPPORT_COOKIE);
      asUser(H.userId);
      const started = await startSupport(T.tenantId, "Revisar Mi agenda (CF2-TL)");
      if (!started.ok) throw new Error(started.error);
      const actor = await getActor();
      expect(actor.support).toBeTruthy();
      const r = await loadConfiguracionPage(actor, await capabilitiesForActor(actor));
      expect(r.miAgenda).toBeNull();
    } finally {
      cookies().delete(SUPPORT_COOKIE);
      await db.supportSession.deleteMany({ where: { superadminId: H.userId } });
      await H.cleanup();
    }
  });
});

/**
 * [CF4-ZF2-2] (ZB-2): «Avisos» del Titular que NO atiende depende de VAPID. Sin claves solo tendría «todavía no
 * disponibles» (su único evento es push, «Paciente nuevo», y no recibe mails de turnos): la pestaña no existe. Quien
 * atiende la sigue teniendo sin VAPID (el mail de «Turnos online» no depende del push).
 */
describe.skipIf(!RUN)("[CF4-ZF2-2] /configuracion: «Avisos» del Titular que no atiende, con y sin VAPID", () => {
  let db: PrismaClient;
  let W: EphemeralTenant;
  const b64url = (buf: Buffer) => buf.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  // La privada de P-256 sale con 31 bytes 1 de cada 256 veces (cero adelante) y no pasa `VAPID_PRIVATE_SHAPE`
  // (43 caracteres): `webPushVapid()` daría null y el test fallaría al azar. Lo vio PP-PUSH en cf2-push-subscriptions;
  // INT-W3 regenera en todos los pares VAPID de prueba hasta que la privada tenga 32 bytes.
  let ecdh = createECDH("prime256v1");
  do {
    ecdh = createECDH("prime256v1");
    ecdh.generateKeys();
  } while (ecdh.getPrivateKey().length !== 32);
  const stubVapid = (on: boolean) => {
    vi.stubEnv("WEB_PUSH_VAPID_PUBLIC_KEY", on ? b64url(ecdh.getPublicKey()) : "");
    vi.stubEnv("WEB_PUSH_VAPID_PRIVATE_KEY", on ? b64url(ecdh.getPrivateKey()) : "");
    vi.stubEnv("WEB_PUSH_VAPID_SUBJECT", on ? "mailto:avisos@consultorio.online" : "");
  };

  beforeAll(async () => {
    db = ownerClient();
    W = await createEphemeralTenant(db, { saasPlan: "CLINICA" });
    // El Titular deja de atender (`clinical: false`): `clinicalSelf` falso, solo `patientOwner`.
    await db.membership.updateMany({ where: { tenantId: W.tenantId, userId: W.userId }, data: { clinical: false } });
  }, 60_000);

  afterAll(async () => {
    vi.unstubAllEnvs();
    if (db) {
      await W?.cleanup();
      await db.$disconnect();
    }
  });

  async function loadOwner() {
    asUser(W.userId);
    const actor = await getActor();
    return loadConfiguracionPage(actor, await capabilitiesForActor(actor));
  }

  // GA SET-1A (D-SET-11): la sala de espera vive en «Avisos» (`#sala`), así que quien opera todo el consultorio ve la
  // pestaña aunque no haya VAPID; sin claves no hay eventos push (las secciones de push no se pintan, `avisosShowsPush`).
  it("sin VAPID: «Avisos» solo con la sala (sin eventos push); con VAPID: la pestaña con «Paciente nuevo» del consultorio", async () => {
    stubVapid(false);
    const off = await loadOwner();
    expect(off.miAgenda).toBeNull();
    expect(off.avisos).toMatchObject({ events: [], pushConfigured: false });

    stubVapid(true);
    const on = await loadOwner();
    expect(on.avisos).toMatchObject({ events: ["patientNew"], patientNewScope: "clinic", onlineBooking: null, pushConfigured: true });
  });
});

/** Sentencias del Profesional sin delegaciones ANTES de CF2 (medido el 02-nov sobre el loader de 476bdf5). */
const PRO_BASELINE_STATEMENTS = 3;
