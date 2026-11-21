/**
 * [GA-SET-1D1-5] (C-SET9) «Portal del paciente» partido en dos tarjetas de dos pestañas, con un solo guardado en el
 * server: dos guardados seguidos desde tarjetas distintas dejan los tres valores bien.
 *
 * La action REAL (`savePortalSettings`, cookie mockeada con `asUser`) y el input que arma cada tarjeta con la MISMA
 * función que usa el componente (`portalPartInput`): borrador de lo que muestra, lo guardado (lo que devuelve el loader
 * REAL de /configuracion después de la revalidación) de lo que no. Corre en `test:integration` (kinesoft_app, RLS) y
 * `:owner` (BYPASSRLS, como prod).
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { PrismaClient } from "@prisma/client";
import { getActor } from "@/lib/session";
import { capabilitiesForActor } from "@/lib/authz";
import { savePortalSettings } from "@/lib/portal-settings";
import { loadConfiguracionPage } from "@/lib/configuracion-page-loader";
import { portalSettingsDraft, type PortalSettingsView } from "@/lib/portal-settings-logic";
import { portalPartInput } from "@/components/configuracion/panels/portal-settings-parts";
import { asUser } from "@/tests/helpers/actor";
import { createEphemeralTenant, ownerClient, type EphemeralTenant } from "@/tests/helpers/tenant-factory";

const RUN = process.env.INTEGRATION === "1";

describe.skipIf(!RUN)("[GA-SET-1D1-5] plazos y aviso del día desde tarjetas distintas", () => {
  let db: PrismaClient;
  let A: EphemeralTenant;

  const row = () =>
    db.tenant.findUniqueOrThrow({
      where: { id: A.tenantId },
      select: { portalCancelMinMinutes: true, portalRescheduleMinMinutes: true, patientDayReminderHour: true },
    });
  /** Lo que la tarjeta recibe por props: el `portal` del loader real de /configuracion. */
  const saved = async (): Promise<PortalSettingsView> => {
    const actor = await getActor();
    const page = await loadConfiguracionPage(actor, await capabilitiesForActor(actor));
    expect(page.portal).not.toBeNull();
    return page.portal!;
  };

  beforeAll(async () => {
    db = ownerClient();
    A = await createEphemeralTenant(db, { saasPlan: "CLINICA" });
  });
  afterAll(async () => {
    await A?.cleanup();
    await db?.$disconnect();
  });
  beforeEach(async () => {
    await db.tenant.update({
      where: { id: A.tenantId },
      data: { portalCancelMinMinutes: 1440, portalRescheduleMinMinutes: 720, patientDayReminderHour: 8 },
    });
  });

  it("plazos y después aviso: los tres valores quedan bien (ninguna tarjeta pisa lo de la otra)", async () => {
    asUser(A.userId);
    // «Cancelaciones, seña y ausencias»: cambia los dos plazos. Su borrador viejo del aviso (9) no viaja.
    const plazosProps = await saved();
    const plazos = portalPartInput("plazos", { cancel: "2880", reschedule: "", dayHour: "9" }, plazosProps);
    expect(await savePortalSettings(plazos)).toEqual({ ok: true, data: undefined });
    expect(await row()).toEqual({ portalCancelMinMinutes: 2880, portalRescheduleMinMinutes: null, patientDayReminderHour: 8 });

    // «Turnero y portal»: con las props ya revalidadas, cambia el aviso; manda los plazos guardados recién.
    const avisoProps = await saved();
    const draft = { ...portalSettingsDraft(avisoProps), cancel: "120", dayHour: "7" }; // el borrador de plazos no viaja
    expect(await savePortalSettings(portalPartInput("aviso", draft, avisoProps))).toEqual({ ok: true, data: undefined });
    expect(await row()).toEqual({ portalCancelMinMinutes: 2880, portalRescheduleMinMinutes: null, patientDayReminderHour: 7 });
  });

  it("aviso y después plazos: al revés, igual", async () => {
    asUser(A.userId);
    const p1 = await saved();
    expect(await savePortalSettings(portalPartInput("aviso", { cancel: "", reschedule: "", dayHour: "" }, p1))).toEqual({
      ok: true,
      data: undefined,
    });
    expect(await row()).toEqual({ portalCancelMinMinutes: 1440, portalRescheduleMinMinutes: 720, patientDayReminderHour: null });

    const p2 = await saved();
    expect(await savePortalSettings(portalPartInput("plazos", { cancel: "4320", reschedule: "1440", dayHour: "9" }, p2))).toEqual({
      ok: true,
      data: undefined,
    });
    expect(await row()).toEqual({ portalCancelMinMinutes: 4320, portalRescheduleMinMinutes: 1440, patientDayReminderHour: null });
  });
});
