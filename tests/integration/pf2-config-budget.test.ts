/**
 * [PF2-d] `/configuracion` en ≤ 3 transacciones (C-PF8, brief PF §2.4) sin cambiar ningún resultado.
 *
 * Qué se fija, sobre el loader REAL que llama la página (`loadConfiguracionPage(actor, caps)`, mismos argumentos:
 * el actor de `getActor()` y las capacidades de `capabilitiesForActor`, que es lo que hace `getCapabilities()`):
 *   1. Presupuesto: el Titular (todas las pestañas + «Plan y uso» + Facturación) abre ≤ 3 tx: 1 de Configuración y
 *      las 2 de los lectores de plata de PL (`getTenantPlanUsage`, `getBillingOverview`), que no se reescriben.
 *      Quien no tiene «Planes y pagos» (ADMIN con «Configuración») o un Profesional sin delegaciones: 1 tx.
 *   2. Igualdad: cada lista sale IGUAL que el lector de siempre (`listInsurers`, `listServicesWithCounts`,
 *      `listTeamMembers`, `listPendingInvitations`, `getTenantSettings`, `listCustomConditions`,
 *      `listLocations({ includeArchived })`, `getPractitionerScheduleSummary`, `listRooms({ includeArchived })`,
 *      `listSupportSessionsForTenant`). Se compara contra los símbolos reales, no contra una copia: si alguien cambia
 *      un lector y no la variante en tx (o al revés), esto se pone rojo.
 *   3. Aislamiento: nada de otro consultorio se cuela (en el rol owner BYPASSRLS el `where: { tenantId }` a mano es
 *      la única barrera).
 *   5. [TP-3a] «Cobros online» y «Mi Mercado Pago» entran en la MISMA tx (sin tx nueva, §25.11) e iguales a sus
 *      lectores del contrato C-TP4 (`getOnlinePaymentsSettings`, `getMyMpAccount`), sin secretos de la cuenta.
 *   4. [DIR-3c] Con `DIRECTORY_MODE=preview` la pestaña «Directorio» y las especialidades entran en la MISMA tx (el
 *      Titular sigue en ≤ 3) + una lectura del canal service sin tx (estado del perfil, SERVICE_ONLY); estados por
 *      profesional; sin `userId`, email ni datos del perfil personal en lo que viaja; nada del otro consultorio; y con
 *      `off` (default) no se lee nada del directorio.
 *
 * `@/lib/db` se instrumenta con `installQueryCounter` (solo un listener de `query`); el loader corre tal cual.
 */
import { vi, describe, it, expect, beforeAll, afterAll } from "vitest";

vi.mock("@/lib/db", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/db")>();
  const { installQueryCounter } = await import("@/tests/helpers/query-counter");
  return { ...actual, ...installQueryCounter() };
});

import { randomBytes } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { measure } from "@/tests/helpers/query-counter";
import { asUser } from "@/tests/helpers/actor";
import {
  ownerClient,
  createEphemeralTenant,
  addPractitioner,
  type EphemeralTenant,
} from "@/tests/helpers/tenant-factory";
import { getActor } from "@/lib/session";
import { startSupport } from "@/lib/platform-support";
import { SUPPORT_COOKIE } from "@/lib/support-session-internal";
import { cookies } from "next/headers";
import { uniqueSuffix } from "@/tests/helpers/tenant-factory";
import { capabilitiesForActor } from "@/lib/authz";
import { loadConfiguracionPage } from "@/lib/configuracion-page-loader";
import { getTenantSettings } from "@/lib/tenant-settings";
import { listInsurers } from "@/lib/insurers";
import { listServicesWithCounts } from "@/lib/services";
import { listTeamMembers, listPendingInvitations } from "@/lib/invitations";
import { listCustomConditions } from "@/lib/conditions";
import { listLocations } from "@/lib/locations";
import { listRooms } from "@/lib/rooms";
import { getPractitionerScheduleSummary } from "@/lib/practitioner-schedule";
import { listSupportSessionsForTenant } from "@/lib/platform-support";
import { addStaff } from "@/tests/helpers/tenant-factory";
import { connectFakeAccount, installFakeMp, setPaymentPolicy, type InstalledFakeMp } from "@/tests/helpers/mp-connect-fake";
import { getMyMpAccount } from "@/lib/mp-connect-actions";
import { getOnlinePaymentsSettings } from "@/lib/online-payments-settings-internal";

// [DIR-3c] Entrar como soporte pide el step-up de 2FA; se da por hecho (el corte real lo prueba two-factor.test.ts).
vi.mock("@/lib/two-factor-step-up", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/two-factor-step-up")>()),
  requireStepUp: async () => {},
}));

const RUN = process.env.INTEGRATION === "1";
const DAY = 86_400_000;

/** Fechas a string como las ve el cliente (props serializadas): la igualdad es de lo que viaja. */
const plain = <T,>(v: T): unknown => JSON.parse(JSON.stringify(v));

describe.skipIf(!RUN)("[PF2-d] /configuracion: presupuesto de tx e igualdad con los lectores", () => {
  let db: PrismaClient;
  let T: EphemeralTenant;
  let U: EphemeralTenant;
  let practitionerUserId: string;
  let adminUserId: string;

  async function seed(t: EphemeralTenant, tag: string) {
    const loc = await db.location.create({ data: { tenantId: t.tenantId, name: `Sede ${tag}`, isPrimary: true } });
    const archived = await db.location.create({ data: { tenantId: t.tenantId, name: `Vieja ${tag}`, active: false } });
    const room = await db.room.create({ data: { tenantId: t.tenantId, locationId: loc.id, name: `Consultorio ${tag}` } });
    await db.room.create({ data: { tenantId: t.tenantId, locationId: archived.id, name: `Archivada ${tag}`, active: false } });
    await db.practitionerSchedule.create({
      data: { tenantId: t.tenantId, practitionerId: t.practitionerId, locationId: loc.id, roomId: room.id, dow: 1, startMin: 540, endMin: 780 },
    });
    // Vencida: no cuenta en el resumen ni en el `scheduleCount` de la sala.
    await db.practitionerSchedule.create({
      data: {
        tenantId: t.tenantId,
        practitionerId: t.practitionerId,
        locationId: loc.id,
        roomId: room.id,
        dow: 3,
        startMin: 600,
        endMin: 720,
        validUntil: new Date(Date.now() - 30 * DAY),
      },
    });
    await db.condition.create({ data: { slug: `pf2d-${randomBytes(5).toString("hex")}`, name: `Lumbalgia ${tag}`, tenantId: t.tenantId } });
    await db.insurer.create({ data: { tenantId: t.tenantId, name: `OSDE ${tag}`, copagoCents: 150000, active: false } });
    const inv = await db.invitation.create({
      data: {
        tenantId: t.tenantId,
        email: `inv-${randomBytes(4).toString("hex")}@test.local`,
        firstName: "Inv",
        lastName: tag,
        role: "PRACTITIONER",
        token: randomBytes(16).toString("hex"),
        invitedById: t.userId,
        expiresAt: new Date(Date.now() + 7 * DAY),
      },
    });
    await db.emailLog.create({
      data: {
        tenantId: t.tenantId,
        kind: "staff_invite",
        entity: "Invitation",
        entityId: inv.id,
        toHash: randomBytes(32).toString("hex"),
        toMasked: "i***@test.local",
        status: "sent",
        transport: "resend",
      },
    });
    await db.supportSession.create({
      data: { tenantId: t.tenantId, superadminId: t.userId, reason: `Ayuda con la agenda ${tag}`, endedAt: new Date() },
    });
  }

  beforeAll(async () => {
    db = ownerClient();
    // Clínica: salas prendidas; Kinesiología (default de la base): diagnóstico prendido.
    T = await createEphemeralTenant(db, { saasPlan: "CLINICA" });
    U = await createEphemeralTenant(db, { saasPlan: "CLINICA" });
    practitionerUserId = (await addPractitioner(db, T, "PRACTITIONER")).userId;
    adminUserId = (await addPractitioner(db, T, "ADMIN")).userId;
    await seed(T, "T");
    await seed(U, "U");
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

  it("Titular: ≤ 3 tx (1 de Configuración + las 2 de plata de PL) y todas las pestañas iguales a sus lectores", async () => {
    const { result: r, m } = await load(T.userId);
    console.info(`[PF2-d] /configuracion Titular: ${m.transactions} tx · ${m.statements} sentencias · ${m.dbMs} ms DB`);
    expect(m.transactions).toBeLessThanOrEqual(3);
    // [CF-U4] Las reglas de agenda de M20 (consultorio y profesional) son columnas en los selects de siempre: ninguna
    // sentencia nueva (42 medidas antes de CF-U4, 30-oct). [CF2-TL] «Mi agenda» y la anticipación de Profesionales
    // (M21) tampoco: columnas de la ficha propia y del select de Profesionales; la del consultorio, de la fila del Tenant.
    // [CT-L] +1 DECLARADA (42 → 43, 05-nov): la matrícula de la persona para «Mi agenda» (`ownLicenseInTx`, UserProfile;
    // ver la cabecera del loader). [CF4-PNU2] +1 DECLARADA (43 → 44, 09-nov): las prefs de avisos de la persona para la
    // pestaña «Avisos» (`UserPreferences.notificationPrefs`; ver la cabecera del loader). [AUS-U3] +1 DECLARADA (44 → 45,
    // 14-nov, BC3 E15): plazos, seña y cargo por ausencia del consultorio y por profesional (`loadBookingPolicyConfigInTx`).
    // GA WA2 (cierre de W2b, 25-nov): 46 medidas. Ninguna sentencia nueva viene de WhatsApp ni de teléfonos (el loader no
    // llama a ninguno de los módulos de W2). +1 DECLARADA (45 → 46), atribuida por el revisor ZA de WA2 (AUDIT «Ronda GA ·
    // WA2»): es el `saasAdjustment.count({ where: { tenantId, idempotencyKey: stub.idempotencyKey } })` de `readLedger`
    // (`lib/saas-billing-internal.ts`, el stub del prorrateo del primer mes), que lee `getBillingOverview` (pestaña de la
    // suscripción). Solo corre con `baseCents !== null`, y apareció porque M42d cargó los precios de los planes: antes
    // CLINICA tenía precio NULL y esa rama no se ejecutaba. No es una lectura nueva de código: es una rama que ahora corre.
    expect(m.statements).toBeLessThanOrEqual(46);

    asUser(T.userId);
    const [settings, insurers, services, team, pending, conditions, locations, summary, rooms, support] =
      await Promise.all([
        getTenantSettings(),
        listInsurers(),
        listServicesWithCounts(),
        listTeamMembers(),
        listPendingInvitations(),
        listCustomConditions(),
        listLocations({ includeArchived: true }),
        getPractitionerScheduleSummary(),
        listRooms({ includeArchived: true }),
        listSupportSessionsForTenant(),
      ]);
    expect(plain(r.tenant)).toEqual(plain(settings));
    expect(plain(r.insurers)).toEqual(plain(insurers));
    expect(plain(r.services)).toEqual(plain(services));
    expect(plain(r.team)).toEqual(plain(team));
    expect(plain(r.pending)).toEqual(plain(pending));
    expect(plain(r.customConditions)).toEqual(plain(conditions));
    expect(plain(r.locations)).toEqual(plain(locations));
    // T3e-2c (C-AS3): el loader suma a cada fila el tope del profesional y el del consultorio (`bookingCap`, mismas
    // columnas del mismo select); sin eso, la fila es la del lector.
    // CF-U4: ídem con las reglas de agenda (`agendaRules`). CF2 (T.A/T.B): ídem con la anticipación (`publicLead`) y
    // con el contacto en el turnero (`leadContactShown`): no existen en el lector viejo. CF3 (PR-U): ídem con el switch
    // propio del turnero y el WhatsApp para OS (`publicBookingEnabled`, `insuredContactShown`, mismo select).
    expect(
      plain(r.scheduleSummary.map(({ bookingCap: _cap, agendaRules: _rules, publicLead: _lead, leadContactShown: _shown, publicBookingEnabled: _pb, insuredContactShown: _ins, ...row }) => row))
    ).toEqual(plain(summary));
    const caps = await db.practitioner.findMany({
      where: { id: { in: summary.map((s) => s.practitionerId) } },
      select: {
        id: true,
        bookingCapMode: true,
        bookingCapCount: true,
        bookingCapIntervalMin: true,
        allowParallelServices: true,
        agendaSlotStepMin: true,
        publicSlotStepMin: true,
        publicMinLeadMinutes: true,
      },
    });
    for (const row of r.scheduleSummary) {
      const c = caps.find((x) => x.id === row.practitionerId)!;
      // [CF2-TL] anticipación cruda del profesional y la del consultorio (= getTenantSettings), del mismo select.
      expect(row.publicLead).toEqual({ own: c.publicMinLeadMinutes, tenant: settings.publicMinLeadMinutes });
      expect(row.agendaRules).toEqual({
        allowParallelServices: c.allowParallelServices,
        agendaSlotStepMin: c.agendaSlotStepMin,
        publicSlotStepMin: c.publicSlotStepMin,
        tenant: { agendaSlotStepMin: settings.agendaSlotStepMin, publicSlotStepMin: settings.publicSlotStepMin },
      });
      expect(row.bookingCap).toEqual({
        mode: c.bookingCapMode,
        count: c.bookingCapCount,
        intervalMin: c.bookingCapIntervalMin,
        tenant:
          settings.bookingCapCount != null && settings.bookingCapIntervalMin != null
            ? { count: settings.bookingCapCount, intervalMin: settings.bookingCapIntervalMin }
            : null,
      });
    }
    expect(plain(r.rooms)).toEqual(plain(rooms));
    expect(plain(r.supportSessions)).toEqual(plain(support));
    // Los pickers de profesionales: los mismos (y en el mismo orden) que el resumen de horarios.
    expect(r.practitioners).toEqual(summary.map((s) => ({ id: s.practitionerId, name: s.name })));
    expect(r.planUsage).not.toBeNull();
    expect(r.billingOverview).not.toBeNull();

    // Fixture no trivial: si una lista viniera vacía, la igualdad no diría nada.
    expect(insurers.length).toBe(2);
    expect(team.length).toBe(3);
    expect(pending.length).toBe(1);
    expect(pending[0].lastEmail).not.toBeNull();
    expect(conditions.length).toBe(1);
    expect(locations.map((l) => l.active)).toEqual([true, false]);
    expect(rooms.length).toBe(2);
    expect(rooms.find((x) => x.active)?.scheduleCount).toBe(1);
    expect(summary.find((s) => s.practitionerId === T.practitionerId)?.rangeCount).toBe(1);
    expect(support.length).toBe(1);

    // Aislamiento: nada de U (los nombres de U terminan en « U»).
    const blob = JSON.stringify(r);
    expect(blob).not.toContain(U.tenantId);
    expect(blob).not.toMatch(/(Sede|Vieja|Consultorio|Archivada|Lumbalgia|OSDE) U"/);
    expect(blob).not.toContain("agenda U");
  });

  it("ADMIN con «Configuración» y sin «Planes y pagos»: 1 tx, sin plan ni facturación", async () => {
    const { result: r, m } = await load(adminUserId);
    console.info(`[PF2-d] /configuracion ADMIN: ${m.transactions} tx · ${m.statements} sentencias`);
    expect(m.transactions).toBeLessThanOrEqual(1);
    // [CF-U4] Sin sentencias nuevas por las reglas de agenda (21 antes de CF-U4). [AUS-U3] +1 DECLARADA (21 → 22, BC3
    // E15): la sección «Cargo por ausencia» / «Por profesional» de General (`loadBookingPolicyConfigInTx`).
    // [CF6D-PRF6] +1 DECLARADA (22 → 23, 18-nov, CF6d C-QF-PRF): este ADMIN no atiende y ahora tiene «Mi perfil» (su
    // foto); la lectura de `UserProfile` que antes corría solo con «Mi agenda» corre también para él (ver la cabecera
    // del loader). El Titular y el Profesional ya la pagaban: sin cambio.
    expect(m.statements).toBeLessThanOrEqual(23);
    expect(r.planUsage).toBeNull();
    expect(r.billingOverview).toBeNull();
    expect(r.catalog).toEqual([]);
    expect(r.tenant?.slug).toBe(T.slug);
    expect(r.team?.length).toBe(3);
  });

  it("Profesional sin delegaciones: 1 tx y solo «Accesos de soporte»", async () => {
    const { result: r, m } = await load(practitionerUserId);
    console.info(`[PF2-d] /configuracion Profesional: ${m.transactions} tx · ${m.statements} sentencias (app ${m.byClient.app} · service ${m.byClient.service})`);
    expect(m.transactions).toBeLessThanOrEqual(1);
    // [CF2-TL] 4 medidas antes de CF2 (02-nov, 3 app + 1 service) + 1 DECLARADA: la anticipación del consultorio para
    // «Usar la del consultorio (N)» de «Mi agenda» (sin `tenant.admin` no se lee la fila del Tenant; ver la cabecera
    // del loader). [CT-L] +1 DECLARADA (5 → 6, 05-nov): la matrícula de la persona para «Mi agenda». [CF4-PNU2] +1
    // DECLARADA (6 → 7, 09-nov): las prefs de avisos de la persona para «Avisos». [AUS-U3] +1 DECLARADA (7 → 8, BC3 E15):
    // sus plazos, seña y cargo en «Mi agenda» (`loadBookingPolicyConfigInTx` filtrada a él; la seña del consultorio viaja
    // en la misma sentencia que la anticipación, LEFT JOIN, +0).
    expect(m.statements).toBeLessThanOrEqual(8);
    expect(r.miAgenda?.practitionerId).toBeTruthy();
    expect(r.tenant).toBeNull();
    expect(r.team).toBeNull();
    expect(r.pending).toBeNull();
    for (const k of ["insurers", "services", "practitioners", "customConditions", "locations", "scheduleSummary", "rooms"] as const) {
      expect(r[k]).toEqual([]);
    }
    expect(r.planUsage).toBeNull();
    asUser(practitionerUserId);
    expect(plain(r.supportSessions)).toEqual(plain(await listSupportSessionsForTenant()));
    expect(r.supportSessions?.length).toBe(1);
    // [FC-4i] «Mis fichas» sale de la MISMA tx (antes la página abría otra en paralelo); sin `tenant.sensitive`, sin logo.
    expect(r.fichas?.backupScope).toEqual({ tenantId: T.tenantId, userId: practitionerUserId });
    expect(r.fichas?.me.signature).toEqual({ has: false, updatedAt: null });
    expect(r.logo).toBeNull();
  });

  it("[CF4-PNU2] «Avisos»: quien atiende ve los 4 eventos y sus «Turnos online»; el Titular, «Paciente nuevo» del consultorio; ADMIN y Secretaria, la vista de la sala sin eventos ni lecturas (GA SET-1)", async () => {
    // Prefs de la persona en la base: lo que se apagó llega apagado; el resto, prendido (NULL = todo prendido).
    await db.userPreferences.upsert({
      where: { userId: practitionerUserId },
      create: { userId: practitionerUserId, notificationPrefs: { push: { patientArrived: false } } },
      update: { notificationPrefs: { push: { patientArrived: false } } },
    });
    const pro = (await load(practitionerUserId)).result;
    expect(pro.avisos?.events).toEqual(["bookingForMe", "bookingChanged", "patientArrived", "patientNew"]);
    expect(pro.avisos?.patientNewScope).toBe("mine");
    expect(pro.avisos?.prefs).toEqual({
      push: { bookingForMe: true, bookingChanged: true, patientArrived: false, patientNew: true },
    });
    const own = await db.practitioner.findFirstOrThrow({
      where: { tenantId: T.tenantId, userId: practitionerUserId },
      select: { notifyBookingEmail: true, notifyBookingPush: true },
    });
    expect(pro.avisos?.onlineBooking).toEqual({ email: own.notifyBookingEmail, push: own.notifyBookingPush });
    // Sin VAPID en el entorno de tests: la pestaña igual existe (dispositivo «todavía no habilitados»).
    expect(pro.avisos?.pushConfigured).toBe(false);
    expect(pro.avisos?.vapidPublicKey).toBeNull();

    // Titular: «Paciente nuevo» de todo el consultorio; los 4 si además atiende.
    const ownerM = await db.membership.findFirstOrThrow({ where: { tenantId: T.tenantId, userId: T.userId }, select: { clinical: true } });
    const owner = (await load(T.userId)).result;
    expect(owner.avisos?.patientNewScope).toBe("clinic");
    expect(owner.avisos?.events).toEqual(
      ownerM.clinical ? ["bookingForMe", "bookingChanged", "patientArrived", "patientNew"] : ["patientNew"]
    );
    expect(owner.avisos?.onlineBooking === null).toBe(!ownerM.clinical);

    // GA SET-1 (C-SET3, D-SET-11): ADMIN (no atiende, no es co-titular) y Secretaria con «Configuración» operan la agenda
    // de todos → tienen «Avisos» por la tarjeta de la sala de espera, con la vista vacía y SIN leer sus preferencias:
    // lo guardado en la base (un aviso apagado) no llega, y el presupuesto del ADMIN (≤ 23, de antes de SET-1) no se mueve.
    const roomOnly = {
      prefs: { push: { bookingForMe: true, bookingChanged: true, patientArrived: true, patientNew: true } },
      events: [],
      patientNewScope: "mine",
      onlineBooking: null,
      pushConfigured: false,
      vapidPublicKey: null,
    };
    await db.userPreferences.upsert({
      where: { userId: adminUserId },
      create: { userId: adminUserId, notificationPrefs: { push: { patientArrived: false } } },
      update: { notificationPrefs: { push: { patientArrived: false } } },
    });
    const adm = await load(adminUserId);
    expect(adm.result.avisos).toEqual(roomOnly);
    expect(adm.m.statements).toBeLessThanOrEqual(23);
    const sec = await addStaff(db, T, "ASSISTANT", { grantSettings: true });
    const s = await load(sec.userId);
    expect(s.result.avisos).toEqual(roomOnly);
    // Aislamiento: nada de las prefs de otra persona en la vista del Titular.
    expect(owner.avisos?.prefs.push.patientArrived).toBe(true);
  });

  it("[CF6D-PRF6] «Mi perfil»: todo miembro recibe su foto; el switch y la matrícula solo quien atiende", async () => {
    // Foto del ADMIN (no atiende) directo en la base: la clave sigue el CHECK de M24 (`users/<id>/photo/<hex>.png`).
    const at = new Date("2026-11-18T12:00:00.000Z");
    await db.userProfile.update({
      where: { id: adminUserId },
      data: { photoStorageKey: `users/${adminUserId}/photo/${randomBytes(12).toString("hex")}.png`, photoUpdatedAt: at },
    });
    try {
      const admin = (await load(adminUserId)).result;
      expect(admin.miPerfil).toEqual({
        name: expect.any(String),
        photo: { url: `/api/me/photo?v=${at.getTime()}` },
        attending: null,
      });
      // No atiende: ni «Mi agenda» ni el switch (que es de su `Practitioner`) ni la matrícula.
      expect(admin.miAgenda).toBeNull();

      // Profesional: la foto, el switch de ESTE consultorio y la matrícula, de la misma lectura que «Mi agenda».
      const pro = (await load(practitionerUserId)).result;
      const own = await db.practitioner.findFirstOrThrow({
        where: { tenantId: T.tenantId, userId: practitionerUserId },
        select: { showPhotoPublic: true, bio: true },
      });
      // GA corrida 6 (SIT-BIO, M42): «Mi perfil» suma la presentación del profesional para el sitio, del MISMO select de
      // su `Practitioner` (0 sentencias nuevas: el presupuesto de arriba no cambia).
      expect(pro.miPerfil?.attending).toEqual({
        showPhotoPublic: own.showPhotoPublic,
        license: pro.miAgenda?.license,
        bio: own.bio ?? null,
      });
      expect(pro.miPerfil?.photo).toEqual({ url: pro.miAgenda?.photo.url ?? null });

      // Titular: la tiene atienda o no; `attending` sigue a `clinical`.
      const ownerM = await db.membership.findFirstOrThrow({ where: { tenantId: T.tenantId, userId: T.userId }, select: { clinical: true } });
      const owner = (await load(T.userId)).result;
      expect(owner.miPerfil).not.toBeNull();
      expect(owner.miPerfil?.attending === null).toBe(!ownerM.clinical);

      // Secretaria con «Configuración» y Facturación: la foto, sin switch ni matrícula.
      for (const role of ["ASSISTANT", "BILLING"] as const) {
        const staff = await addStaff(db, T, role, role === "ASSISTANT" ? { grantSettings: true } : {});
        const r = (await load(staff.userId)).result;
        expect(r.miPerfil, role).toEqual({ name: expect.any(String), photo: { url: null }, attending: null });
      }

      // Aislamiento: la foto del ADMIN no viaja en la vista de nadie más.
      expect(JSON.stringify(owner.miPerfil)).not.toContain(String(at.getTime()));
    } finally {
      await db.userProfile.update({ where: { id: adminUserId }, data: { photoStorageKey: null, photoUpdatedAt: null } });
    }
  });

  it("[FC-4i] Titular: logo y «Mis fichas» dentro de la tx de Configuración (sigue ≤ 3 tx)", async () => {
    const { result: r, m } = await load(T.userId);
    expect(m.transactions).toBeLessThanOrEqual(3);
    expect(r.logo).toEqual({ has: false, updatedAt: null });
    expect(r.fichas?.backupScope).toEqual({ tenantId: T.tenantId, userId: T.userId });
  });
});

describe.skipIf(!RUN)("[DIR-3c] /configuracion: pestaña «Directorio» dentro de la tx de PF2", () => {
  let db: PrismaClient;
  let T: EphemeralTenant;
  let U: EphemeralTenant;
  let published: { userId: string; practitionerId: string };
  let hidden: { userId: string; practitionerId: string };
  let withdrawn: { userId: string; practitionerId: string };
  const specialtyIds: string[] = [];
  let archivedSpecialtyId = "";
  let prevMode: string | undefined;
  let serviceOff = -1;

  beforeAll(async () => {
    prevMode = process.env.DIRECTORY_MODE;
    db = ownerClient();
    T = await createEphemeralTenant(db, { saasPlan: "CLINICA" });
    U = await createEphemeralTenant(db, { saasPlan: "CLINICA" });
    published = await addPractitioner(db, T, "PRACTITIONER");
    hidden = await addPractitioner(db, T, "PRACTITIONER");
    withdrawn = await addPractitioner(db, T, "PRACTITIONER");
    const now = new Date();
    await db.tenant.update({
      where: { id: T.tenantId },
      data: {
        directoryListed: true,
        directoryListedAt: now,
        publicDescription: "Kinesiología deportiva en el centro.",
        directoryHiddenAt: now,
        directoryHiddenReason: "Datos de contacto incompletos",
        directoryHiddenById: T.userId,
        publicBookingEnabled: true,
      },
    });
    await db.practitioner.update({ where: { id: published.practitionerId }, data: { publicBookingEnabled: true } });
    await db.practitioner.update({ where: { id: hidden.practitionerId }, data: { publicBookingEnabled: false } });
    const consent = { consentAt: now, consentVersion: "2026-10-v1" };
    await db.professionalPublicProfile.create({
      data: { userId: published.userId, publicName: "Lic. Publicada DIR3C", listed: true, ...consent, licenseKind: "MN", licenseNumber: "DIR3C-777" },
    });
    await db.professionalPublicProfile.create({
      data: { userId: hidden.userId, publicName: "Oculta DIR3C", listed: true, ...consent, hiddenAt: now, hiddenReason: "Matrícula dudosa", hiddenById: T.userId },
    });
    await db.professionalPublicProfile.create({
      data: { userId: withdrawn.userId, publicName: "Retirada DIR3C", listed: false, ...consent, consentWithdrawnAt: now },
    });
    // Del otro consultorio: publicado (no tiene que verse desde T).
    await db.professionalPublicProfile.create({ data: { userId: U.userId, publicName: "Ajena DIR3C", listed: true, ...consent } });
    const src = { aliases: [], source: "CURATED" as const, sourceDate: new Date("2026-09-01") };
    for (const n of ["A", "B"]) {
      const sfx = uniqueSuffix();
      specialtyIds.push((await db.specialty.create({ data: { slug: `dir3c-${sfx}`, name: `Esp DIR3C ${n} ${sfx}`, matchKey: `dir3c ${sfx}`, ...src } })).id);
    }
    const sfx = uniqueSuffix();
    archivedSpecialtyId = (
      await db.specialty.create({
        data: { slug: `dir3c-arch-${sfx}`, name: `Archivada DIR3C ${sfx}`, matchKey: `dir3c arch ${sfx}`, archivedAt: new Date(), ...src },
      })
    ).id;
    await db.practitionerSpecialty.createMany({
      data: [
        { tenantId: T.tenantId, practitionerId: published.practitionerId, specialtyId: specialtyIds[0] },
        { tenantId: T.tenantId, practitionerId: published.practitionerId, specialtyId: archivedSpecialtyId },
        { tenantId: U.tenantId, practitionerId: U.practitionerId, specialtyId: specialtyIds[1] },
      ],
    });
  }, 60_000);

  afterAll(async () => {
    if (prevMode === undefined) delete process.env.DIRECTORY_MODE;
    else process.env.DIRECTORY_MODE = prevMode;
    if (db) {
      const ids = [...specialtyIds, archivedSpecialtyId].filter(Boolean);
      await db.practitionerSpecialty.deleteMany({ where: { specialtyId: { in: ids } } });
      for (const t of [T, U]) await t?.cleanup();
      await db.specialty.deleteMany({ where: { id: { in: ids } } });
      await db.$disconnect();
    }
  });

  async function load(userId: string) {
    asUser(userId);
    const actor = await getActor();
    const caps = await capabilitiesForActor(actor);
    return measure(() => loadConfiguracionPage(actor, caps));
  }

  it("modo off (default): sin pestaña ni lecturas del directorio", async () => {
    delete process.env.DIRECTORY_MODE;
    const { result: r, m } = await load(T.userId);
    expect(r.directory).toBeNull();
    // El resto de la página ya usa el canal service (catálogo de planes, acceso): se compara contra preview.
    serviceOff = m.byClient.service;
  });

  it("modo preview, Titular: ≤ 3 tx, 1 lectura service sin tx, estados, moderación y especialidades vigentes", async () => {
    process.env.DIRECTORY_MODE = "preview";
    const { result: r, m } = await load(T.userId);
    console.info(`[DIR-3c] /configuracion Titular (preview): ${m.transactions} tx · ${m.statements} sentencias`);
    expect(m.transactions).toBeLessThanOrEqual(3);
    // Exactamente UNA sentencia más por el canal service (el estado de los perfiles, SERVICE_ONLY), sin tx propia.
    expect(serviceOff).toBeGreaterThanOrEqual(0);
    expect(m.byClient.service).toBe(serviceOff + 1);
    const d = r.directory!;
    expect(d).not.toBeNull();
    expect(d.mode).toBe("preview");
    expect(d.slug).toBe(T.slug);
    expect(d.listed).toBe(true);
    expect(d.description).toBe("Kinesiología deportiva en el centro.");
    expect(d.hidden?.reason).toBe("Datos de contacto incompletos");
    expect(d.turneroOn).toBe(true);
    const by = Object.fromEntries(d.practitioners.map((p) => [p.practitionerId, p]));
    expect(by[published.practitionerId]).toMatchObject({ status: "published", inTurnero: true });
    expect(by[hidden.practitionerId]).toMatchObject({ status: "hidden", inTurnero: false });
    expect(by[withdrawn.practitionerId]?.status).toBe("none");
    expect(by[T.practitionerId]?.status).toBe("none"); // el Titular: sin perfil
    // Mismo orden y nombres que los pickers (sin email: decisión 19).
    expect(d.practitioners.map((p) => ({ id: p.practitionerId, name: p.name }))).toEqual(r.practitioners);
    // Especialidades: la archivada no se ofrece ni se cuenta como asignada.
    expect(d.specialtyCatalog.map((c) => c.id)).toEqual(expect.arrayContaining(specialtyIds));
    expect(d.specialtyCatalog.map((c) => c.id)).not.toContain(archivedSpecialtyId);
    expect(d.specialtiesByPractitioner[published.practitionerId]).toEqual([specialtyIds[0]]);
    // `tenant` sigue siendo exactamente `getTenantSettings` (los campos del directorio no se cuelan).
    asUser(T.userId);
    expect(plain(r.tenant)).toEqual(plain(await getTenantSettings()));

    // Privacidad y aislamiento: ni userIds, ni emails, ni datos del perfil personal, ni nada de U.
    const blob = JSON.stringify(d);
    for (const id of [T.userId, published.userId, hidden.userId, withdrawn.userId, U.userId]) expect(blob).not.toContain(id);
    expect(blob).not.toContain("@");
    expect(blob).not.toMatch(/DIR3C-777|Publicada DIR3C|Matrícula dudosa|Ajena DIR3C/);
    expect(blob).not.toContain(U.practitionerId);
    expect(Object.keys(d.specialtiesByPractitioner)).not.toContain(U.practitionerId);
  });

  it("soporte la lee (solo lectura en la UI) y un Profesional sin delegaciones no", async () => {
    process.env.DIRECTORY_MODE = "public";
    const pro = await load(published.userId);
    expect(pro.result.directory).toBeNull();

    // Plataforma «como soporte»: `SUPPORT_CAPS` trae `tenant.admin`, así que ve la pestaña (las actions lo rechazan,
    // tests/integration/directory-settings.test.ts). Admin de Plataforma en un consultorio aparte, como allá.
    const H = await createEphemeralTenant(db);
    await db.userProfile.update({ where: { id: H.userId }, data: { isPlatformAdmin: true } });
    try {
      cookies().delete(SUPPORT_COOKIE);
      asUser(H.userId);
      const started = await startSupport(T.tenantId, "Revisar el directorio (DIR-3c)");
      if (!started.ok) throw new Error(started.error);
      const actor = await getActor();
      expect(actor.support).toBeTruthy();
      const caps = await capabilitiesForActor(actor);
      const r = await loadConfiguracionPage(actor, caps);
      expect(r.directory?.mode).toBe("public");
      expect(r.directory?.practitioners.length).toBe(4);
      // [CF6D-PRF6] El soporte no es miembro: sin «Mi perfil» (su foto no es de este consultorio).
      expect(r.miPerfil).toBeNull();
    } finally {
      cookies().delete(SUPPORT_COOKIE);
      await db.supportSession.deleteMany({ where: { superadminId: H.userId } });
      await H.cleanup();
    }
  });
});

describe.skipIf(!RUN)("[TP-3a] /configuracion: «Cobros online» y «Mi Mercado Pago» dentro de la tx de PF2", () => {
  let db: PrismaClient;
  let T: EphemeralTenant;
  let U: EphemeralTenant;
  let pro: { userId: string; practitionerId: string };
  let gone: { userId: string; practitionerId: string };
  let secretaryUserId: string;
  let fake: InstalledFakeMp;
  const secrets: string[] = [];

  beforeAll(async () => {
    // MP falso local (regla de T5: nada de MP real). Solo hace falta el modo: el loader no llama a la red.
    fake = installFakeMp();
    db = ownerClient();
    T = await createEphemeralTenant(db, { saasPlan: "CLINICA" });
    U = await createEphemeralTenant(db, { saasPlan: "CLINICA" });
    pro = await addPractitioner(db, T, "PRACTITIONER");
    gone = await addPractitioner(db, T, "PRACTITIONER");
    secretaryUserId = (await addStaff(db, T, "ASSISTANT", { grantSettings: true })).userId;
    // Precio de referencia: el servicio con más turnos; sin turnos, el primero por nombre con precio ≥ $1.
    await db.service.create({ data: { tenantId: T.tenantId, name: "A gratis TP3A", durationMin: 30, priceCents: 0 } });
    await db.service.create({ data: { tenantId: T.tenantId, name: "B sesión TP3A", durationMin: 45, priceCents: 2_000_000 } });
    await db.service.create({ data: { tenantId: T.tenantId, name: "C evaluación TP3A", durationMin: 60, priceCents: 3_000_000 } });
    await setPaymentPolicy(db, T.tenantId, { mode: "OPTIONAL", chargeKind: "PERCENT", percentBps: 3000, cancellationNote: "Cancelá con 24 h" });
    // Titular (con profesional propio): ACTIVE; consultorio: ACTIVE delegada; `gone`: una DISCONNECTED vieja y una
    // REAUTH más nueva (gana la viva); `pro`: sin cuenta. Del otro consultorio: una ACTIVE que no se tiene que ver.
    const own = await connectFakeAccount(db, T, { seller: 1 });
    const clinic = await connectFakeAccount(db, T, { seller: 2, kind: "CLINIC", linksDelegated: true });
    const old = await connectFakeAccount(db, T, { seller: 2, practitionerId: gone.practitionerId, status: "DISCONNECTED" });
    await db.mpAccount.update({ where: { id: old.accountId }, data: { connectedAt: new Date(Date.now() - 86_400_000) } });
    const reauth = await connectFakeAccount(db, T, { seller: 1, practitionerId: gone.practitionerId, status: "REAUTH_REQUIRED" });
    const foreign = await connectFakeAccount(db, U, { seller: 1 });
    for (const a of [own, clinic, old, reauth, foreign]) secrets.push(a.webhookRef, a.mpUserId, a.accessToken, a.refreshToken, a.accountId);
    secrets.push(U.tenantId, U.practitionerId);
  }, 60_000);

  afterAll(async () => {
    fake?.uninstall();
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

  it("Titular: sigue en ≤ 3 tx y las dos pestañas salen iguales a sus lectores, sin secretos ni nada de otro consultorio", async () => {
    const { result: r, m } = await load(T.userId);
    console.info(`[TP-3a] /configuracion Titular: ${m.transactions} tx · ${m.statements} sentencias`);
    expect(m.transactions).toBeLessThanOrEqual(3);
    asUser(T.userId);
    const [settings, mine] = await Promise.all([getOnlinePaymentsSettings(), getMyMpAccount()]);
    expect(settings).not.toBeNull();
    expect(plain(r.onlinePayments)).toEqual(plain(settings));
    expect(plain(r.myMp)).toEqual(plain(mine));

    // Fixture no trivial: si todo viniera vacío, la igualdad no diría nada.
    const op = r.onlinePayments!;
    expect(op.policy).toMatchObject({ mode: "OPTIONAL", chargeKind: "PERCENT", percentBps: 3000 });
    expect(op.policyUpdatedAt).not.toBeNull();
    expect(op.connectMode).toBe("fake");
    expect(op.canManageClinicAccount).toBe(true);
    expect(op.clinicAccount).toMatchObject({ status: "ACTIVE", linksDelegated: true, badge: "fake" });
    const by = Object.fromEntries(op.practitioners.map((p) => [p.practitionerId, p.status]));
    expect(by[T.practitionerId]).toBe("ACTIVE");
    expect(by[gone.practitionerId]).toBe("REAUTH_REQUIRED");
    expect(by[pro.practitionerId]).toBe("NONE");
    expect(op.withoutMpCount).toBe(2);
    expect(r.myMp?.status).toBe("ACTIVE");
    expect(r.previewServicePriceCents).toBe(2_000_000);
    // TP-ZF3 (A1): el precio de Particular viaja para el aviso «Particular está en $ 0» (null = sin la fila).
    const particular = await db.insurer.findFirst({ where: { tenantId: T.tenantId, isParticular: true }, select: { copagoCents: true } });
    expect(op.particularCopagoCents).toBe(particular ? particular.copagoCents : null);

    const blob = JSON.stringify({ a: r.onlinePayments, b: r.myMp });
    for (const x of secrets) expect(blob).not.toContain(x);
  });

  it("ADMIN con «Configuración»: ve el estado de la cuenta del consultorio pero no la maneja (1 tx)", async () => {
    const admin = await addPractitioner(db, T, "ADMIN");
    const { result: r, m } = await load(admin.userId);
    expect(m.transactions).toBeLessThanOrEqual(1);
    expect(r.onlinePayments?.clinicAccount.status).toBe("ACTIVE");
    expect(r.onlinePayments?.canManageClinicAccount).toBe(false);
    asUser(admin.userId);
    expect(plain(r.onlinePayments)).toEqual(plain(await getOnlinePaymentsSettings()));
    expect(plain(r.myMp)).toEqual(plain(await getMyMpAccount()));
  });

  it("Profesional sin delegaciones: «Mi Mercado Pago» sin «Cobros online» (1 tx); la Secretaria con «Configuración», ninguna", async () => {
    const p = await load(pro.userId);
    expect(p.m.transactions).toBeLessThanOrEqual(1);
    expect(p.result.onlinePayments).toBeNull();
    expect(p.result.previewServicePriceCents).toBeNull();
    asUser(pro.userId);
    expect(plain(p.result.myMp)).toEqual(plain(await getMyMpAccount()));
    expect(p.result.myMp?.status).toBe("NONE");

    const g = await load(gone.userId);
    expect(g.result.myMp?.status).toBe("REAUTH_REQUIRED");

    const s = await load(secretaryUserId);
    expect(s.result.onlinePayments).toBeNull();
    expect(s.result.myMp).toBeNull();
    asUser(secretaryUserId);
    expect(await getOnlinePaymentsSettings()).toBeNull();
  });

  it("[TP-3z] con MP_CONNECT_MODE=off no existen «Cobros online» ni «Mi Mercado Pago» (ni sus lecturas)", async () => {
    const prev = process.env.MP_CONNECT_MODE;
    process.env.MP_CONNECT_MODE = "off";
    try {
      const { result: r } = await load(T.userId);
      expect(r.onlinePayments).toBeNull();
      expect(r.myMp).toBeNull();
      expect(r.previewServicePriceCents).toBeNull();
    } finally {
      process.env.MP_CONNECT_MODE = prev;
    }
  });
});
