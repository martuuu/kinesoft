/**
 * [PP-STAFF1] Configuración del portal del paciente contra Postgres (plan §33: R10/E9, G2, C-PP-M5; §5.5 W3).
 *
 * Los setters REALES (`savePortalSettings`, `savePlanPaymentMode`) con la cookie mockeada (`asUser`); corre igual en
 * `test:integration` (kinesoft_app, RLS), `:owner` (BYPASSRLS, como prod) y `:service`.
 *   [PP-STAFF1-I1] plazos y hora: escribe las 3 columnas de M27, audita `tenant.portal_settings` {from,to} en la misma tx,
 *                  mismo valor = ni write ni audit; vuelve igual por el loader de /configuracion (R10: NULL al crear).
 *   [PP-STAFF1-I2] rangos = CHECK de M27: los bordes (0, 20160, 6, 11) pasan la base; fuera de rango vuelve `ok:false`
 *                  sin escribir (nunca un 23514 crudo).
 *   [PP-STAFF1-I3] permisos: `tenant.sensitive` (Titular, Administrador/a con «Configuración»); la Secretaria con
 *                  «Configuración» y Facturación no (ForbiddenError, sin write).
 *   [PP-STAFF1-I4] aislamiento: cada actor escribe solo su consultorio (`tenantId` del Actor, nunca un input).
 *   [PP-STAFF1-I5] planPaymentMode: sin fila + «Por turno» = no-op; otro modo crea la fila con los defaults de M18
 *                  (`created`), después UPDATE sin mover `updatedAt` (el optimistic lock de la política sigue valiendo);
 *                  audit; vuelve por `getOnlinePaymentsSettings`; permisos y aislamiento.
 *   [PP-W3F10]     (B2 del revisor de W3) guardar la tarjeta del portal NO mueve `Tenant.updatedAt`: es la versión del
 *                  formulario de General (si se mueve, el formulario se remonta y pierde lo que se estaba tipeando).
 *   [PP-STAFF1-I6] (INT-W3, H-STAFF1-1) aviso R10 en Inicio por el loader REAL (`getDashboardPageData`): Titular con
 *                  los dos plazos en NULL → `portalWindowsNotice: true`; con uno prendido o con el descarte vigente
 *                  (`dismissReminder`, la action real) → false; Secretaria y Facturación (sin `tenant.sensitive`) → false.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { PrismaClient } from "@prisma/client";
import { ForbiddenError, getActor } from "@/lib/session";
import { capabilitiesForActor } from "@/lib/authz";
import { savePlanPaymentMode, savePortalSettings } from "@/lib/portal-settings";
import { savePaymentPolicy } from "@/lib/booking-payment-policy";
import { getOnlinePaymentsSettings } from "@/lib/online-payments-settings-internal";
import { loadConfiguracionPage } from "@/lib/configuracion-page-loader";
import { DEFAULT_PAYMENT_POLICY } from "@/lib/booking-payment-policy-types";
import { getDashboardPageData } from "@/lib/dashboard";
import { dismissReminder } from "@/lib/notifications";
import { PORTAL_WINDOWS_NOTICE_HOURS, PORTAL_WINDOWS_NOTICE_KEY } from "@/lib/portal-settings-logic";
import { asUser } from "@/tests/helpers/actor";
import { addStaff, createEphemeralTenant, ownerClient, type EphemeralTenant } from "@/tests/helpers/tenant-factory";

const RUN = process.env.INTEGRATION === "1";
const OFF = { cancelMinMinutes: null, rescheduleMinMinutes: null, dayReminderHour: null };

describe.skipIf(!RUN)("[PP-STAFF1] Configuración del portal del paciente", () => {
  let db: PrismaClient;
  let A: EphemeralTenant;
  let B: EphemeralTenant;
  let secretaria: { userId: string };
  let facturacion: { userId: string };
  let admin: { userId: string };
  const prevMp = process.env.MP_CONNECT_MODE;

  const portalRow = (tenantId: string) =>
    db.tenant.findUniqueOrThrow({
      where: { id: tenantId },
      select: { portalCancelMinMinutes: true, portalRescheduleMinMinutes: true, patientDayReminderHour: true },
    });
  const audits = (tenantId: string, action: string) =>
    db.auditEvent.findMany({ where: { tenantId, action }, orderBy: { createdAt: "asc" } });

  beforeAll(async () => {
    // «Cobros online» existe solo con Mercado Pago prendido (gate del loader); el fake alcanza (sin red).
    process.env.MP_CONNECT_MODE = "fake";
    db = ownerClient();
    A = await createEphemeralTenant(db, { saasPlan: "CLINICA" });
    B = await createEphemeralTenant(db, { saasPlan: "CLINICA" });
    secretaria = await addStaff(db, A, "ASSISTANT", { grantSettings: true });
    facturacion = await addStaff(db, A, "BILLING", { grantSettings: true, grantBilling: true });
    admin = await addStaff(db, A, "ADMIN", { grantSettings: true });
  });
  afterAll(async () => {
    process.env.MP_CONNECT_MODE = prevMp;
    await A?.cleanup();
    await B?.cleanup();
    await db?.$disconnect();
  });
  beforeEach(async () => {
    for (const t of [A, B]) {
      await db.tenant.update({
        where: { id: t.tenantId },
        data: { portalCancelMinMinutes: null, portalRescheduleMinMinutes: null, patientDayReminderHour: null },
      });
      await db.bookingPaymentPolicy.deleteMany({ where: { tenantId: t.tenantId } });
      await db.auditEvent.deleteMany({
        where: { tenantId: t.tenantId, action: { in: ["tenant.portal_settings", "bookingPaymentPolicy.planPaymentMode"] } },
      });
      await db.dismissedReminder.deleteMany({ where: { tenantId: t.tenantId, reminderKey: PORTAL_WINDOWS_NOTICE_KEY } });
    }
  });

  it("[PP-STAFF1-I1] R10: arranca en NULL; guarda, audita {from,to}, el mismo valor no re-escribe y vuelve por el loader", async () => {
    expect(await portalRow(A.tenantId)).toEqual({
      portalCancelMinMinutes: null,
      portalRescheduleMinMinutes: null,
      patientDayReminderHour: null,
    });
    asUser(A.userId);
    const to = { cancelMinMinutes: 1440, rescheduleMinMinutes: 720, dayReminderHour: 8 };
    expect(await savePortalSettings(to)).toEqual({ ok: true, data: undefined });
    expect(await portalRow(A.tenantId)).toEqual({
      portalCancelMinMinutes: 1440,
      portalRescheduleMinMinutes: 720,
      patientDayReminderHour: 8,
    });
    const ev = await audits(A.tenantId, "tenant.portal_settings");
    expect(ev).toHaveLength(1);
    expect(ev[0]).toMatchObject({ actorId: A.userId, entity: "Tenant", entityId: A.tenantId });
    expect(ev[0].payload).toEqual({ from: OFF, to });

    // Mismo valor: ni write ni audit.
    expect(await savePortalSettings(to)).toEqual({ ok: true, data: undefined });
    expect(await audits(A.tenantId, "tenant.portal_settings")).toHaveLength(1);

    // Apagar uno vuelve a NULL (no a 0).
    expect(await savePortalSettings({ ...to, rescheduleMinMinutes: null, dayReminderHour: null })).toEqual({ ok: true, data: undefined });
    expect(await portalRow(A.tenantId)).toMatchObject({ portalRescheduleMinMinutes: null, patientDayReminderHour: null });

    // El loader de /configuracion lo trae para la tarjeta (y `tenant` sigue sin estas columnas).
    const actor = await getActor();
    const page = await loadConfiguracionPage(actor, await capabilitiesForActor(actor));
    expect(page.portal).toEqual({ cancelMinMinutes: 1440, rescheduleMinMinutes: null, dayReminderHour: null });
    expect(page.tenant && "portalCancelMinMinutes" in page.tenant).toBe(false);
  });

  it("[PP-W3F10] B2: guardar plazos y hora no mueve `Tenant.updatedAt` (el formulario de General no se remonta)", async () => {
    asUser(A.userId);
    const before = await db.tenant.findUniqueOrThrow({ where: { id: A.tenantId }, select: { updatedAt: true } });
    const to = { cancelMinMinutes: 2880, rescheduleMinMinutes: 1440, dayReminderHour: 7 };
    expect(await savePortalSettings(to)).toEqual({ ok: true, data: undefined });
    const after = await db.tenant.findUniqueOrThrow({
      where: { id: A.tenantId },
      select: { updatedAt: true, portalCancelMinMinutes: true, portalRescheduleMinMinutes: true, patientDayReminderHour: true },
    });
    expect(after).toMatchObject({ portalCancelMinMinutes: 2880, portalRescheduleMinMinutes: 1440, patientDayReminderHour: 7 });
    expect(after.updatedAt.getTime()).toBe(before.updatedAt.getTime());
    // Y el audit sigue en la misma tx.
    expect((await audits(A.tenantId, "tenant.portal_settings")).map((e) => e.payload)).toEqual([{ from: OFF, to }]);
  });

  it("[PP-STAFF1-I2] rangos = CHECK de M27: los bordes pasan la base; fuera de rango no escribe", async () => {
    asUser(A.userId);
    expect(await savePortalSettings({ cancelMinMinutes: 0, rescheduleMinMinutes: 20_160, dayReminderHour: 6 })).toEqual({
      ok: true,
      data: undefined,
    });
    expect(await savePortalSettings({ cancelMinMinutes: 20_160, rescheduleMinMinutes: 0, dayReminderHour: 11 })).toEqual({
      ok: true,
      data: undefined,
    });
    const before = await portalRow(A.tenantId);
    for (const bad of [
      { ...OFF, cancelMinMinutes: -1 },
      { ...OFF, cancelMinMinutes: 20_161 },
      { ...OFF, rescheduleMinMinutes: 1.5 },
      { ...OFF, dayReminderHour: 5 },
      { ...OFF, dayReminderHour: 12 },
    ]) {
      const r = await savePortalSettings(bad);
      expect(r.ok, JSON.stringify(bad)).toBe(false);
    }
    expect(await portalRow(A.tenantId)).toEqual(before);
  });

  it("[PP-STAFF1-I3] permisos: Administrador/a con «Configuración» sí; Secretaria y Facturación no (sin write)", async () => {
    asUser(admin.userId);
    expect(await savePortalSettings({ ...OFF, cancelMinMinutes: 120 })).toEqual({ ok: true, data: undefined });
    for (const who of [secretaria, facturacion]) {
      asUser(who.userId);
      await expect(savePortalSettings({ ...OFF, cancelMinMinutes: 4320 })).rejects.toBeInstanceOf(ForbiddenError);
      await expect(savePlanPaymentMode("TOTAL")).rejects.toBeInstanceOf(ForbiddenError);
    }
    expect((await portalRow(A.tenantId)).portalCancelMinMinutes).toBe(120);
    expect(await db.bookingPaymentPolicy.findUnique({ where: { tenantId: A.tenantId } })).toBeNull();
    // La tarjeta no llega a quien no tiene `tenant.sensitive` (aunque tenga «Configuración»).
    asUser(secretaria.userId);
    const actor = await getActor();
    expect((await loadConfiguracionPage(actor, await capabilitiesForActor(actor))).portal).toBeNull();
  });

  it("[PP-STAFF1-I4] aislamiento: el Titular de B escribe solo B", async () => {
    asUser(A.userId);
    await savePortalSettings({ cancelMinMinutes: 1440, rescheduleMinMinutes: 720, dayReminderHour: 7 });
    asUser(B.userId);
    expect(await savePortalSettings({ cancelMinMinutes: 120, rescheduleMinMinutes: null, dayReminderHour: 9 })).toEqual({
      ok: true,
      data: undefined,
    });
    expect(await savePlanPaymentMode("BOTH")).toEqual({ ok: true, data: { created: true } });
    expect(await portalRow(A.tenantId)).toEqual({
      portalCancelMinMinutes: 1440,
      portalRescheduleMinMinutes: 720,
      patientDayReminderHour: 7,
    });
    expect(await portalRow(B.tenantId)).toEqual({
      portalCancelMinMinutes: 120,
      portalRescheduleMinMinutes: null,
      patientDayReminderHour: 9,
    });
    expect(await db.bookingPaymentPolicy.findUnique({ where: { tenantId: A.tenantId } })).toBeNull();
    expect((await audits(B.tenantId, "tenant.portal_settings"))[0]?.actorId).toBe(B.userId);
    expect(await audits(A.tenantId, "bookingPaymentPolicy.planPaymentMode")).toHaveLength(0);
  });

  it("[PP-STAFF1-I5] planPaymentMode: crea con defaults, actualiza sin mover el lock de la política, audita y vuelve por la vista", async () => {
    asUser(A.userId);
    // Sin fila y «Por turno» (el default): no crea nada.
    expect(await savePlanPaymentMode("PER_BOOKING")).toEqual({ ok: true, data: { created: false } });
    expect(await db.bookingPaymentPolicy.findUnique({ where: { tenantId: A.tenantId } })).toBeNull();

    // Otro modo: crea la fila con la política de M18 por defecto (el turnero sigue sin cobro).
    expect(await savePlanPaymentMode("TOTAL")).toEqual({ ok: true, data: { created: true } });
    const row = await db.bookingPaymentPolicy.findUniqueOrThrow({ where: { tenantId: A.tenantId } });
    expect(row).toMatchObject({ ...DEFAULT_PAYMENT_POLICY, planPaymentMode: "TOTAL", updatedByUserId: A.userId });

    // UPDATE: no mueve `updatedAt` → el form de la política guarda con el `updatedAt` que tenía.
    expect(await savePlanPaymentMode("BOTH")).toEqual({ ok: true, data: { created: false } });
    const row2 = await db.bookingPaymentPolicy.findUniqueOrThrow({ where: { tenantId: A.tenantId } });
    expect(row2.planPaymentMode).toBe("BOTH");
    expect(row2.updatedAt.getTime()).toBe(row.updatedAt.getTime());
    const saved = await savePaymentPolicy(
      { ...DEFAULT_PAYMENT_POLICY, cancellationNote: "Avisanos 24 h antes" },
      row.updatedAt.toISOString()
    );
    expect(saved.ok).toBe(true);
    // Y guardar la política no pisa el modo de planes.
    expect((await db.bookingPaymentPolicy.findUniqueOrThrow({ where: { tenantId: A.tenantId } })).planPaymentMode).toBe("BOTH");

    const ev = await audits(A.tenantId, "bookingPaymentPolicy.planPaymentMode");
    expect(ev.map((e) => e.payload)).toEqual([
      { from: "PER_BOOKING", to: "TOTAL" },
      { from: "TOTAL", to: "BOTH" },
    ]);
    // Mismo valor: sin audit.
    await savePlanPaymentMode("BOTH");
    expect(await audits(A.tenantId, "bookingPaymentPolicy.planPaymentMode")).toHaveLength(2);

    // Valor inválido: no escribe (el CHECK daría 23514).
    expect((await savePlanPaymentMode("per_booking" as never)).ok).toBe(false);

    // Vuelve por el lector de referencia y por el loader (iguales).
    const view = await getOnlinePaymentsSettings();
    expect(view?.planPaymentMode).toBe("BOTH");
    const actor = await getActor();
    const page = await loadConfiguracionPage(actor, await capabilitiesForActor(actor));
    expect(page.onlinePayments?.planPaymentMode).toBe("BOTH");
  });

  it("[PP-STAFF1-I6] aviso R10 en Inicio: Titular con plazos en NULL sí; prendido, descartado o sin tenant.sensitive no", async () => {
    const notice = async (userId: string) => {
      asUser(userId);
      return (await getDashboardPageData()).data.portalWindowsNotice;
    };
    // Plazos en NULL (beforeEach): el Titular lo ve; quien no puede configurarlos, no.
    expect(await notice(A.userId)).toBe(true);
    expect(await notice(secretaria.userId)).toBe(false);
    expect(await notice(facturacion.userId)).toBe(false);
    // Administrador/a con «Configuración» tiene `tenant.sensitive` (I3): también lo ve.
    expect(await notice(admin.userId)).toBe(true);

    // Con UN plazo prendido ya no hace falta.
    asUser(A.userId);
    expect(await savePortalSettings({ cancelMinMinutes: 1440, rescheduleMinMinutes: null, dayReminderHour: null })).toEqual({
      ok: true,
      data: undefined,
    });
    expect(await notice(A.userId)).toBe(false);

    // Apagado otra vez + descartado por el Titular (la action real): él no lo ve; el/la Administrador/a sí (por usuario).
    expect(await savePortalSettings({ cancelMinMinutes: null, rescheduleMinMinutes: null, dayReminderHour: null })).toEqual({
      ok: true,
      data: undefined,
    });
    expect(await notice(A.userId)).toBe(true);
    asUser(A.userId);
    expect((await dismissReminder({ key: PORTAL_WINDOWS_NOTICE_KEY, hours: PORTAL_WINDOWS_NOTICE_HOURS })).ok).toBe(true);
    expect(await notice(A.userId)).toBe(false);
    expect(await notice(admin.userId)).toBe(true);

    // Descarte vencido → vuelve.
    await db.dismissedReminder.updateMany({
      where: { tenantId: A.tenantId, userId: A.userId, reminderKey: PORTAL_WINDOWS_NOTICE_KEY },
      data: { dismissedUntil: new Date(Date.now() - 60_000) },
    });
    expect(await notice(A.userId)).toBe(true);
  });
});
