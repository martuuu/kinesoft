/**
 * [PP-ID] Identidad del portal del paciente y contexto del consultorio (PP-W2, plan §33 §5.2 C-PP1, §5.1, D-PP-15/16).
 *
 * C-PP1 (literal): «En el portal autorizan solo `requirePortalPatient(slug)` (por `(tenantId, userId)`) o, para un
 * invitado, la cookie de gestión de **un** turno. Nunca el email. `getPortalUser` rechaza además
 * `UserProfile.disabledAt` e `isPlatformAdmin`.» Hasta PP-ID un superadmin o una cuenta deshabilitada por Plataforma
 * con una ficha vinculada veían el portal de ese consultorio (solo se miraba la Membership).
 *
 * Además fija los dos DTOs que consumen W3 y W4:
 *   - `loadPortalClinicContext(tenantId)`: marca (paleta, logo D-PP-15 solo de consultorios activos, nombre), WhatsApp
 *     y teléfono (E4), plazos de autogestión, aviso del día, `planPaymentMode`, módulos y flags. Allow-list, sin PHI.
 *   - `loadPortalHubContext()`: los consultorios de la cuenta con su marca y su próximo turno, y la instalación única
 *     (D-PP-16). Los rechazos de C-PP1 aplican igual.
 *
 * Fronteras mockeadas: la sesión de Supabase (con `email_confirmed_at` controlable) y los clientes de `@/lib/db` con un
 * listener de sentencias (mismos clientes; nada del código bajo test se reemplaza).
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from "vitest";
import { randomBytes } from "node:crypto";
import type { PrismaClient } from "@prisma/client";

/** Sesión de Supabase del test: `confirmed = false` es la cuenta sin verificar. */
const session = vi.hoisted(() => ({ user: null as null | { id: string; email: string; confirmed: boolean } }));

vi.mock("@/lib/supabase/server", () => ({
  getSupabaseServerClient: () => ({
    auth: {
      getSession: async () => ({ data: { session: null }, error: null }),
      getUser: async () => ({
        data: {
          user: session.user
            ? {
                id: session.user.id,
                email: session.user.email,
                email_confirmed_at: session.user.confirmed ? new Date(0).toISOString() : null,
                user_metadata: {},
              }
            : null,
        },
        error: null,
      }),
    },
  }),
}));

vi.mock("@/lib/db", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/db")>();
  const { installQueryCounter } = await import("@/tests/helpers/query-counter");
  return { ...actual, ...installQueryCounter() };
});

import {
  getPortalUser,
  requirePortalPatient,
  loadPortalClinicContext,
  loadPortalHubContext,
  portalAccountDenial,
  portalInstallTarget,
  PORTAL_CLINIC_CONTEXT_KEYS,
  PORTAL_HUB_CLINIC_KEYS,
  PORTAL_HUB_BOOKING_KEYS,
} from "@/lib/portal-identity-internal";
import { measure } from "@/tests/helpers/query-counter";
import { hubManifest, hubPwaScope } from "@/lib/portal-paths";
import {
  ownerClient,
  createEphemeralTenant,
  addPatient,
  uniqueSuffix,
  type EphemeralTenant,
} from "@/tests/helpers/tenant-factory";

const RUN = process.env.INTEGRATION === "1";
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

type Account = { id: string; email: string };

/** Todas las claves (anidadas) de un valor JSON-serializable: el barrido de allow-list. */
function allKeys(v: unknown, prefix = ""): string[] {
  if (Array.isArray(v)) return v.flatMap((x) => allKeys(x, `${prefix}[]`));
  if (v && typeof v === "object" && !(v instanceof Date)) {
    return Object.entries(v as Record<string, unknown>).flatMap(([k, x]) => [`${prefix}${k}`, ...allKeys(x, `${prefix}${k}.`)]);
  }
  return [];
}

describe.skipIf(!RUN)("[PP-ID] identidad del portal y contexto del consultorio", () => {
  let db: PrismaClient;
  /** Consultorio «completo»: logo, paleta, contacto, plazos, política y Mercado Pago. */
  let A: EphemeralTenant;
  /** Otro consultorio (sin nada configurado). */
  let B: EphemeralTenant;
  /** Suspendido con logo (D-PP-15: no se publica). */
  let S: EphemeralTenant;
  /** De baja con logo. */
  let C: EphemeralTenant;
  const profiles: string[] = [];
  const LOGO_AT = new Date("2026-11-01T12:00:00.000Z");
  const PREV_MP = process.env.MP_CONNECT_MODE;

  const account = async (data: { isPlatformAdmin?: boolean; disabledAt?: Date } = {}): Promise<Account> => {
    const id = `test-ppid-${uniqueSuffix()}`;
    await db.userProfile.create({ data: { id, email: `${id}@test.local`, ...data } });
    profiles.push(id);
    return { id, email: `${id}@test.local` };
  };
  const as = (a: Account | null, confirmed = true) => {
    session.user = a ? { id: a.id, email: a.email, confirmed } : null;
  };
  const linked = async (t: EphemeralTenant, a: Account, data: Parameters<typeof addPatient>[2] = {}) => {
    const id = await addPatient(db, t, { email: a.email, ...data });
    await db.patient.update({ where: { id }, data: { userId: a.id } });
    return id;
  };
  const booking = async (
    t: EphemeralTenant,
    patientId: string,
    scheduledFor: Date,
    status: "PENDING" | "CONFIRMED" | "CANCELLED" | "NO_SHOW" | "COMPLETED" = "CONFIRMED"
  ) =>
    (
      await db.booking.create({
        data: {
          tenantId: t.tenantId,
          patientId,
          practitionerId: t.practitionerId,
          serviceId: t.serviceId,
          durationMin: 45,
          scheduledFor,
          status,
          idempotencyKey: `ppid-${uniqueSuffix()}`,
          notes: "NOTA-INTERNA-PPID",
        },
        select: { id: true },
      })
    ).id;

  beforeAll(async () => {
    db = ownerClient();
    A = await createEphemeralTenant(db);
    B = await createEphemeralTenant(db, { publicBookingEnabled: false });
    S = await createEphemeralTenant(db);
    C = await createEphemeralTenant(db);
    await db.tenant.update({
      where: { id: A.tenantId },
      data: {
        palette: "mint",
        logoStorageKey: `tenants/${A.tenantId}/logo.png`,
        logoUpdatedAt: LOGO_AT,
        phone: "+54 11 4000-0000",
        whatsapp: "+54 9 11 5000-0000",
        publicEmail: "consultorio-ppid@test.local",
        portalCancelMinMinutes: 1440,
        portalRescheduleMinMinutes: 720,
        patientDayReminderHour: 8,
      },
    });
    await db.bookingPaymentPolicy.create({
      data: { tenantId: A.tenantId, mode: "OPTIONAL", chargeKind: "COPAGO", planPaymentMode: "BOTH" },
    });
    await db.mpAccount.create({
      data: {
        tenantId: A.tenantId,
        practitionerId: A.practitionerId,
        kind: "PRACTITIONER",
        mpUserId: "987654",
        liveMode: false,
        webhookRef: randomBytes(16).toString("base64url"),
        connectedByUserId: A.userId,
        connectedAt: new Date(),
      },
    });
    for (const [t, status] of [
      [S, "SUSPENDED"],
      [C, "CLOSED"],
    ] as const) {
      await db.tenant.update({
        where: { id: t.tenantId },
        data: {
          status,
          statusChangedAt: new Date(),
          logoStorageKey: `tenants/${t.tenantId}/logo.png`,
          logoUpdatedAt: LOGO_AT,
        },
      });
    }
  });
  afterAll(async () => {
    await A?.cleanup();
    await B?.cleanup();
    await S?.cleanup();
    await C?.cleanup();
    if (profiles.length) await db.userProfile.deleteMany({ where: { id: { in: profiles } } });
    await db?.$disconnect();
  });
  beforeEach(() => {
    process.env.MP_CONNECT_MODE = "fake";
  });
  afterEach(() => {
    as(null);
    if (PREV_MP === undefined) delete process.env.MP_CONNECT_MODE;
    else process.env.MP_CONNECT_MODE = PREV_MP;
  });

  // ── C-PP1 · quién es paciente ──────────────────────────────────────────────────────────────────────────────────

  it("[PP-ID1] paciente en su consultorio → ref por (tenantId, userId); sin rechazo", async () => {
    const me = await account();
    const pa = await linked(A, me);
    as(me);
    expect(await getPortalUser()).toMatchObject({ id: me.id, isStaff: false, denied: null });
    const ref = await requirePortalPatient(A.slug);
    expect(ref).toMatchObject({ userId: me.id, tenantId: A.tenantId, patientId: pa });
  });

  it("[PP-ID2] paciente con la ficha de OTRO consultorio → rechazo en este (por tenantId, no solo por userId)", async () => {
    const me = await account();
    await linked(A, me);
    await addPatient(db, B, { email: me.email }); // en B existe con su email, sin vincular
    as(me);
    expect(await requirePortalPatient(B.slug)).toBeNull();
    // Y un slug de un consultorio donde no tiene nada.
    expect(await requirePortalPatient(S.slug)).toBeNull();
  });

  it("[PP-ID3] otra cuenta → rechazo (la ficha es de la primera)", async () => {
    const owner = await account();
    await linked(A, owner);
    const other = await account();
    as(other);
    expect(await requirePortalPatient(A.slug)).toBeNull();
  });

  it("[PP-ID4] staff (con Membership) y ficha vinculada a su cuenta → rechazo, motivo «staff»", async () => {
    const pb = await addPatient(db, B, { email: `${A.userId}@test.local` });
    await db.patient.update({ where: { id: pb }, data: { userId: A.userId } });
    as({ id: A.userId, email: `${A.userId}@test.local` });
    expect(await getPortalUser()).toMatchObject({ id: A.userId, isStaff: true, denied: "staff" });
    expect(await requirePortalPatient(B.slug)).toBeNull();
    expect(await portalAccountDenial(A.userId)).toBe("staff");
  });

  it("[PP-ID5] superadmin de Plataforma con ficha vinculada → rechazo, motivo «platform-admin»", async () => {
    const admin = await account({ isPlatformAdmin: true });
    await linked(A, admin);
    as(admin);
    expect(await getPortalUser()).toMatchObject({ id: admin.id, isStaff: true, denied: "platform-admin" });
    expect(await requirePortalPatient(A.slug)).toBeNull();
    expect(await portalAccountDenial(admin.id)).toBe("platform-admin");
  });

  it("[PP-ID6] cuenta deshabilitada por Plataforma con ficha vinculada → rechazo, motivo «disabled»", async () => {
    const off = await account({ disabledAt: new Date() });
    await linked(A, off);
    as(off);
    expect(await getPortalUser()).toMatchObject({ id: off.id, isStaff: true, denied: "disabled" });
    expect(await requirePortalPatient(A.slug)).toBeNull();
    expect(await portalAccountDenial(off.id)).toBe("disabled");
    // Deshabilitada gana a superadmin (el motivo más fuerte primero).
    await db.userProfile.update({ where: { id: off.id }, data: { isPlatformAdmin: true } });
    expect(await portalAccountDenial(off.id)).toBe("disabled");
  });

  it("[PP-ID7] sin verificar (email_confirmed_at null) → sin usuario del portal, aunque tenga la ficha vinculada", async () => {
    const me = await account();
    await linked(A, me);
    as(me, false);
    expect(await getPortalUser()).toBeNull();
    expect(await requirePortalPatient(A.slug)).toBeNull();
    expect(await loadPortalHubContext()).toEqual({ status: "signed-out" });
  });

  it("[PP-ID8] mismo email, otro userId → rechazo (nunca autoriza el email)", async () => {
    const owner = await account();
    const me = await account();
    // La ficha de A lleva el email de MI sesión, pero está vinculada a otra cuenta.
    await linked(A, owner, { email: me.email });
    // Y en B hay una ficha libre con mi email: tampoco autoriza (se vincula solo por PD-15 / invitación).
    await addPatient(db, B, { email: me.email.toUpperCase() });
    as(me);
    expect(await requirePortalPatient(A.slug)).toBeNull();
    expect(await requirePortalPatient(B.slug)).toBeNull();
    const hub = await loadPortalHubContext();
    expect(hub.status === "ok" && hub.clinics).toEqual([]);
  });

  it("[PP-ID9] cuenta sin UserProfile todavía (primer ingreso) → no se rechaza por eso", async () => {
    // Supabase ya tiene el usuario; `UserProfile` lo crea el callback. Sin fila no es staff, superadmin ni deshabilitada.
    const ghost = { id: `test-ppid-ghost-${uniqueSuffix()}`, email: `ghost-${uniqueSuffix()}@test.local` };
    as(ghost);
    expect(await getPortalUser()).toMatchObject({ id: ghost.id, isStaff: false, denied: null });
    expect(await portalAccountDenial(ghost.id)).toBeNull();
    expect(await requirePortalPatient(A.slug)).toBeNull();
  });

  it("[PP-ID10] presupuesto: getPortalUser 1 sentencia, requirePortalPatient ≤ 3 (como ES4-S26s)", async () => {
    const me = await account();
    await linked(A, me);
    as(me);
    const u = await measure(() => getPortalUser());
    // GA SET-3K: +1 lectura por PK del corte de sesiones (M42b); en prod, una por request.
    expect(u.m.statements).toBe(2);
    const r = await measure(() => requirePortalPatient(A.slug));
    expect(r.result?.tenantId).toBe(A.tenantId);
    expect(r.m.statements).toBeLessThanOrEqual(4); // GA SET-3K: +1 del corte (M42b); en el test no hay store de request que lo memoice entre las dos medidas
  });

  // ── Contexto del consultorio (W3/W4) ───────────────────────────────────────────────────────────────────────────

  it("[PP-ID11] loadPortalClinicContext: allow-list exacta y valores del consultorio", async () => {
    const ctx = await loadPortalClinicContext(A.tenantId);
    expect(ctx).not.toBeNull();
    expect(allKeys(ctx).sort()).toEqual([...PORTAL_CLINIC_CONTEXT_KEYS].sort());
    expect(ctx).toMatchObject({
      slug: A.slug,
      palette: "mint",
      logoUrl: `/${A.slug}/logo?v=${LOGO_AT.getTime()}`,
      contact: { whatsapp: "+54 9 11 5000-0000", phone: "+54 11 4000-0000" },
      windows: { cancelMinMinutes: 1440, rescheduleMinMinutes: 720 },
      dayReminderHour: 8,
      payments: { policyMode: "OPTIONAL", planPaymentMode: "BOTH", mpConnected: true },
      bookingOpen: true,
      surfacesOpen: true,
    });
    expect(ctx!.modules).toContain("turneroPublico");
    // Sin PHI ni internos: ni la clave del objeto del logo, ni el email del consultorio, ni ids de cuentas de MP.
    const json = JSON.stringify(ctx);
    expect(json).not.toContain("tenants/");
    expect(json).not.toContain("@");
    expect(json).not.toContain(A.tenantId);
    // Serializable tal cual (cruza a componentes de cliente).
    expect(JSON.parse(json)).toEqual(ctx);
  });

  it("[PP-ID12] loadPortalClinicContext sin configurar: plazos y aviso apagados, política OFF, sin Mercado Pago", async () => {
    const ctx = await loadPortalClinicContext(B.tenantId);
    expect(ctx).toMatchObject({
      slug: B.slug,
      palette: "sky",
      logoUrl: null,
      contact: { whatsapp: null, phone: null },
      windows: { cancelMinMinutes: null, rescheduleMinMinutes: null },
      dayReminderHour: null,
      payments: { policyMode: "OFF", planPaymentMode: "PER_BOOKING", mpConnected: false },
      bookingOpen: false,
    });
    expect(allKeys(ctx).sort()).toEqual([...PORTAL_CLINIC_CONTEXT_KEYS].sort());
    expect(await loadPortalClinicContext(`no-existe-${uniqueSuffix()}`)).toBeNull();
  });

  it("[PP-ID13] MP_CONNECT_MODE apagado → mpConnected false aunque haya cuenta ACTIVE", async () => {
    delete process.env.MP_CONNECT_MODE;
    const ctx = await loadPortalClinicContext(A.tenantId);
    expect(ctx?.payments.mpConnected).toBe(false);
    // La política sigue viniendo (el portal muestra el modo del plan aunque hoy no se pueda cobrar online).
    expect(ctx?.payments.planPaymentMode).toBe("BOTH");
  });

  it("[PP-ID14] D-PP-15: logo solo de consultorios activos (suspendido y de baja → null)", async () => {
    expect((await loadPortalClinicContext(A.tenantId))?.logoUrl).toBe(`/${A.slug}/logo?v=${LOGO_AT.getTime()}`);
    for (const t of [S, C]) {
      const ctx = await loadPortalClinicContext(t.tenantId);
      expect(ctx).not.toBeNull();
      expect(ctx!.logoUrl).toBeNull();
      expect(ctx!.surfacesOpen).toBe(false);
      expect(ctx!.bookingOpen).toBe(false);
    }
  });

  it("[PP-ID15] plazos o aviso fuera de rango (dato roto) → apagados (fail-closed)", async () => {
    // El CHECK de M27 impide escribirlos; se simula el dato roto sin la base: la lectura normaliza con la misma regla.
    const { normalizePortalWindow, normalizeDayReminderHour } = await import("@/lib/portal-identity-internal");
    expect(normalizePortalWindow(-1)).toBeNull();
    expect(normalizePortalWindow(20_161)).toBeNull();
    expect(normalizePortalWindow(1.5)).toBeNull();
    expect(normalizePortalWindow(0)).toBe(0);
    expect(normalizePortalWindow(20_160)).toBe(20_160);
    expect(normalizeDayReminderHour(5)).toBeNull();
    expect(normalizeDayReminderHour(12)).toBeNull();
    expect(normalizeDayReminderHour(6)).toBe(6);
    expect(normalizeDayReminderHour(11)).toBe(11);
  });

  it("[PP-ID16] presupuesto: loadPortalClinicContext ≤ 3 sentencias", async () => {
    const r = await measure(() => loadPortalClinicContext(A.tenantId));
    expect(r.result?.slug).toBe(A.slug);
    expect(r.m.statements).toBeLessThanOrEqual(3);
  });

  // ── Hub (Inicio y Consultorios) ────────────────────────────────────────────────────────────────────────────────

  it("[PP-ID17] hub: sus consultorios con marca y próximo turno; nada de fichas ajenas, archivadas ni turnos caídos", async () => {
    const me = await account();
    const other = await account();
    const pa = await linked(A, me);
    const pb = await linked(B, me);
    const otherPa = await linked(S, other);
    const now = Date.now();
    await booking(A, pa, new Date(now - DAY)); // pasado
    await booking(A, pa, new Date(now + 2 * HOUR), "CANCELLED");
    const nextA = await booking(A, pa, new Date(now + 3 * DAY));
    await booking(A, pa, new Date(now + 5 * DAY));
    await booking(S, otherPa, new Date(now + DAY)); // de otra cuenta
    // Ficha archivada vinculada en C: no aparece.
    await linked(C, me).then((id) => db.patient.update({ where: { id }, data: { archivedAt: new Date() } }));
    as(me);

    const hub = await loadPortalHubContext();
    expect(hub.status).toBe("ok");
    if (hub.status !== "ok") return;
    expect(hub.clinics.map((c) => c.slug)).toEqual([A.slug, B.slug]);
    for (const c of hub.clinics) {
      const expected = [
        ...PORTAL_HUB_CLINIC_KEYS,
        ...(c.nextBooking ? PORTAL_HUB_BOOKING_KEYS.map((k) => `nextBooking.${k}`) : []),
      ];
      expect(allKeys(c).sort()).toEqual(expected.sort());
    }
    const a = hub.clinics.find((c) => c.slug === A.slug)!;
    expect(a).toMatchObject({ name: expect.any(String), palette: "mint", logoUrl: `/${A.slug}/logo?v=${LOGO_AT.getTime()}` });
    expect(a.nextBooking).toMatchObject({ id: nextA, status: "CONFIRMED", durationMin: 45 });
    expect(typeof a.nextBooking!.scheduledForIso).toBe("string");
    expect(hub.clinics.find((c) => c.slug === B.slug)!.nextBooking).toBeNull();
    expect(hub.install).toEqual({ scope: "hub", manifest: hubManifest(), pwaScope: hubPwaScope() });
    const json = JSON.stringify(hub);
    expect(json).not.toContain("NOTA-INTERNA-PPID");
    expect(json).not.toContain("@");
    expect(json).not.toContain(pa);
    expect(json).not.toContain(pb);
    // Presupuesto: rechazo (1) + fichas y su consultorio (2) + el próximo turno de todos en una consulta (1).
    const m = await measure(() => loadPortalHubContext());
    expect(m.result.status).toBe("ok");
    expect(m.m.statements).toBeLessThanOrEqual(5); // GA SET-3K: +1 lectura del corte de sesiones (M42b)
  });

  it("[PP-ID18] hub con un solo consultorio → instalación del consultorio (D-PP-16)", async () => {
    const me = await account();
    await linked(B, me);
    as(me);
    const hub = await loadPortalHubContext();
    expect(hub.status === "ok" && hub.install).toEqual(portalInstallTarget([B.slug]));
    expect(portalInstallTarget([B.slug])).toMatchObject({ scope: "clinic", slug: B.slug });
    expect(portalInstallTarget([])).toMatchObject({ scope: "hub" });
    expect(portalInstallTarget([A.slug, B.slug])).toMatchObject({ scope: "hub" });
  });

  it("[PP-ID19] hub: staff, superadmin y deshabilitada → denied sin consultorios; sin sesión → signed-out", async () => {
    const admin = await account({ isPlatformAdmin: true });
    await linked(A, admin);
    const off = await account({ disabledAt: new Date() });
    await linked(A, off);
    // El staff de A con una ficha vinculada en C ([PP-ID4] ya usó B: el único (tenantId, userId) no admite otra).
    const pc = await addPatient(db, C, { email: `${A.userId}@test.local` });
    await db.patient.update({ where: { id: pc }, data: { userId: A.userId } });

    as({ id: A.userId, email: `${A.userId}@test.local` });
    expect(await loadPortalHubContext()).toEqual({ status: "denied", reason: "staff" });
    as(admin);
    expect(await loadPortalHubContext()).toEqual({ status: "denied", reason: "platform-admin" });
    as(off);
    expect(await loadPortalHubContext()).toEqual({ status: "denied", reason: "disabled" });
    as(null);
    expect(await loadPortalHubContext()).toEqual({ status: "signed-out" });
  });
});
