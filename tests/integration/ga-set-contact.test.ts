/**
 * GA · SET-2S (C-SET8): el contacto del consultorio (teléfono, WhatsApp, email) con un solo hogar, «Datos del
 * consultorio» › Contacto (`lib/clinic-contact.ts`). Antes lo escribía «Sitio web» junto con la frase y la descripción;
 * desde SET-2S `updateSiteSettings` deja de tocarlo aunque se lo manden.
 *
 * Corren las actions REALES con el `getActor()` real contra Postgres; solo se mockean la sesión de Supabase,
 * `next/headers` y `next/cache` (integration-setup.ts). Se corre con los dos roles (`kinesoft_app` con RLS y el owner
 * BYPASSRLS de prod): el resultado tiene que ser el mismo, porque el filtro por consultorio va a mano.
 *
 * Las lecturas de [GA-SET-2S-1] son los símbolos que usan la app y las caras públicas: `getSiteSettings` (resumen de
 * Sitio web), `getPublicBookingGate` (contacto del turnero cerrado) y `loadPortalClinicContext` (contacto del portal).
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { cookies } from "next/headers";
import type { PrismaClient } from "@prisma/client";
import {
  addPractitioner,
  addStaff,
  createEphemeralTenant,
  ownerClient,
  uniqueSuffix,
  type EphemeralTenant,
} from "@/tests/helpers/tenant-factory";
import { asUser } from "@/tests/helpers/actor";
import { revalidatePathSpy, revalidateTagSpy } from "@/tests/helpers/integration-setup";

vi.mock("@/lib/two-factor-step-up", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/two-factor-step-up")>()),
  requireStepUp: async () => {},
}));

const RUN = process.env.INTEGRATION === "1";
const SITES = "global:sites";
const DIRECTORY = "global:directory";
const STALE = "Otro cambio se guardó antes. Recargá y revisá.";

describe.skipIf(!RUN)("[GA-SET-2S] contacto del consultorio (C-SET8)", () => {
  let db: PrismaClient;
  let A: EphemeralTenant;
  let B: EphemeralTenant;
  let secretaria: { userId: string };
  let proSinConfig: { userId: string };
  const s = uniqueSuffix();
  const contact = () => import("@/lib/clinic-contact");

  const row = (t: EphemeralTenant) =>
    db.tenant.findUniqueOrThrow({
      where: { id: t.tenantId },
      select: { phone: true, whatsapp: true, publicEmail: true, siteTagline: true, updatedAt: true },
    });
  const stamp = async (t: EphemeralTenant) => (await row(t)).updatedAt.toISOString();
  const audits = (t: EphemeralTenant) => db.auditEvent.findMany({ where: { tenantId: t.tenantId, action: "tenant.contact.update" } });
  const input = {
    phone: "0341 455-1234",
    whatsapp: "341 15 555-1234",
    publicEmail: `Hola-${s}@Consultorio.TEST`,
  };

  beforeAll(async () => {
    db = ownerClient();
    A = await createEphemeralTenant(db);
    B = await createEphemeralTenant(db);
    secretaria = await addStaff(db, A, "ASSISTANT", { grantSettings: true });
    proSinConfig = await addPractitioner(db, A, "PRACTITIONER");
    await db.tenant.update({ where: { id: B.tenantId }, data: { phone: "0351 400-0000", whatsapp: "+5493515550000", publicEmail: `b-${s}@b.test` } });
  });

  afterAll(async () => {
    await A?.cleanup();
    await B?.cleanup();
    await db?.$disconnect();
  });

  beforeEach(() => {
    revalidateTagSpy.mockClear();
    revalidatePathSpy.mockClear();
  });

  it("[GA-SET-2S-1] el Titular guarda (normalizado, audit con las claves, revalida) y se lee desde Sitio web, el turnero y el portal", async () => {
    asUser(A.userId);
    const { getClinicContact, updateClinicContact } = await contact();
    const read = await getClinicContact();
    expect(read).toEqual({ ok: true, data: { phone: null, whatsapp: null, publicEmail: null, updatedAt: await stamp(A) } });

    const r = await updateClinicContact(input, (read as { data: { updatedAt: string } }).data.updatedAt);
    expect(r.ok).toBe(true);
    const t = await row(A);
    expect(t).toMatchObject({ phone: "+543414551234", whatsapp: "+5493415551234", publicEmail: `hola-${s}@consultorio.test` }); // GA WA2 TEL-S2: el teléfono también en E.164
    const data = (r as { data: { updatedAt: string; changed: string[] } }).data;
    expect(data.updatedAt).toBe(t.updatedAt.toISOString());
    expect(new Set(data.changed)).toEqual(new Set(["phone", "whatsapp", "publicEmail"]));

    const log = await audits(A);
    expect(log).toHaveLength(1);
    expect(new Set((log[0].payload as { changed: string[] }).changed)).toEqual(new Set(["phone", "whatsapp", "publicEmail"]));
    // Solo las claves: nunca los valores.
    expect(JSON.stringify(log[0].payload)).not.toContain("455");
    expect(JSON.stringify(log[0].payload)).not.toContain("consultorio.test");

    expect(revalidateTagSpy.mock.calls.map((c) => c[0])).toEqual(expect.arrayContaining([SITES, DIRECTORY]));
    expect(revalidatePathSpy.mock.calls.map((c) => c[0])).toEqual(
      expect.arrayContaining([`/${A.slug}`, `/c/${A.slug}/booking`, "/configuracion"])
    );

    // Sitio web (el resumen con el enlace).
    const { getSiteSettings } = await import("@/lib/clinic-site-settings");
    expect(await getSiteSettings()).toMatchObject({
      ok: true,
      data: { phone: "+543414551234", whatsapp: "+5493415551234", publicEmail: `hola-${s}@consultorio.test` },
    });
    // El turnero: abierto (el del fixture) lo muestra en el wizard; cerrado, en «Turnos online no disponibles».
    const { getPublicClinic } = await import("@/lib/public-booking-read-internal");
    expect(await getPublicClinic(A.slug)).toMatchObject({ clinicPhone: "+543414551234", clinicWhatsapp: "+5493415551234" });
    await db.tenant.update({ where: { id: A.tenantId }, data: { publicBookingEnabled: false, updatedAt: t.updatedAt } });
    const { getPublicBookingGate } = await import("@/lib/public-booking-internal");
    expect(await getPublicBookingGate(A.slug)).toMatchObject({
      state: "closed",
      contact: { phone: "+543414551234", whatsapp: "+5493415551234", email: `hola-${s}@consultorio.test` },
    });
    // El portal del paciente.
    const { loadPortalClinicContext } = await import("@/lib/portal-identity-internal");
    expect((await loadPortalClinicContext(A.tenantId))?.contact).toEqual({ whatsapp: "+5493415551234", phone: "+543414551234" });

    // Mismo contenido (ya normalizado o no) = no-op: sin write, sin audit, sin revalidar, misma versión.
    revalidateTagSpy.mockClear();
    revalidatePathSpy.mockClear();
    const v = await stamp(A);
    expect(await updateClinicContact({ ...input, phone: " 0341 455-1234 " }, v)).toEqual({ ok: true, data: { updatedAt: v, changed: [] } });
    expect(await stamp(A)).toBe(v);
    expect(await audits(A)).toHaveLength(1);
    expect(revalidateTagSpy).not.toHaveBeenCalled();
    expect(revalidatePathSpy).not.toHaveBeenCalled();
  });

  it("[GA-SET-2S-2] CAS: con la versión vieja no escribe; una versión con forma inválida, tampoco; un valor inválido marca el campo", async () => {
    asUser(A.userId);
    const { updateClinicContact } = await contact();
    const before = await row(A);
    const old = new Date(before.updatedAt.getTime() - 60_000).toISOString();
    expect(await updateClinicContact({ ...input, phone: "0341 499-9999" }, old)).toEqual({ ok: false, error: STALE });
    expect(await updateClinicContact({ ...input, phone: "0341 499-9999" }, "ayer")).toEqual({ ok: false, error: STALE });
    expect(await row(A)).toEqual(before);

    for (const [patch, field] of [
      [{ whatsapp: "0341 455-1234" }, "whatsapp"],
      [{ phone: "455-1234" }, "phone"],
      [{ publicEmail: "no-es-email" }, "publicEmail"],
    ] as const) {
      const r = await updateClinicContact({ ...input, ...patch }, before.updatedAt.toISOString());
      expect(r).toMatchObject({ ok: false });
      expect((r as { fieldErrors?: Record<string, string[]> }).fieldErrors?.[field]?.length).toBeGreaterThan(0);
    }
    // Un campo de más (el nombre, el slug) se rechaza: la tarjeta no escribe otras columnas.
    expect(await updateClinicContact({ ...input, name: "Otro" } as never, before.updatedAt.toISOString())).toMatchObject({ ok: false });
    expect(await row(A)).toEqual(before);
    expect(await audits(A)).toHaveLength(1);
    expect(revalidateTagSpy).not.toHaveBeenCalled();
  });

  it("[GA-SET-2S-3] la Secretaría con «Configuración» y un profesional sin ella: rechazo al leer y al guardar, sin cambios", async () => {
    const { getClinicContact, updateClinicContact } = await contact();
    const before = await row(A);
    for (const u of [secretaria.userId, proSinConfig.userId]) {
      asUser(u);
      const g = await getClinicContact();
      expect(g.ok).toBe(false);
      const w = await updateClinicContact({ phone: "", whatsapp: "", publicEmail: "" }, before.updatedAt.toISOString());
      expect(w.ok).toBe(false);
      expect((w as { error: string }).error).toContain("Secretaría y Facturación no tienen acceso");
    }
    expect(await row(A)).toEqual(before);
    expect(await audits(A)).toHaveLength(1);
    expect(revalidateTagSpy).not.toHaveBeenCalled();
  });

  it("[GA-SET-2S-4] el guardado de un consultorio no toca el contacto del otro (el `where` va a mano)", async () => {
    const { getClinicContact, updateClinicContact } = await contact();
    const bBefore = await row(B);
    asUser(A.userId);
    // Con la versión de B (que A no debería poder usar para nada): rebota por CAS contra la fila de A, no escribe en B.
    expect(await updateClinicContact({ ...input, phone: "0341 411-1111" }, bBefore.updatedAt.toISOString())).toEqual({ ok: false, error: STALE });
    const r = await updateClinicContact({ ...input, phone: "0341 411-1111" }, await stamp(A));
    expect(r.ok).toBe(true);
    expect((await row(A)).phone).toBe("+543414111111");
    expect(await row(B)).toEqual(bBefore);
    expect(await audits(B)).toHaveLength(0);
    // Y la lectura de A no trae lo de B.
    expect(await getClinicContact()).toMatchObject({ ok: true, data: { phone: "+543414111111", whatsapp: "+5493415551234" } });
  });

  it("[GA-SET-2S-5] «Sitio web» ya no cambia el contacto aunque se lo manden (y lo demás se guarda igual)", async () => {
    asUser(A.userId);
    const { updateSiteSettings } = await import("@/lib/clinic-site-settings");
    const before = await row(A);
    const r = await updateSiteSettings(
      {
        siteEnabled: false,
        siteTagline: `Frase ${s}`,
        publicDescription: null,
        phone: "0341 400-0000",
        whatsapp: "341 15 400-0000",
        publicEmail: "otro@otro.test",
      },
      before.updatedAt.toISOString()
    );
    expect(r.ok).toBe(true);
    expect((r as { data: { changed: string[] } }).data.changed).toEqual(["siteTagline"]);
    const t = await row(A);
    expect(t).toMatchObject({ phone: before.phone, whatsapp: before.whatsapp, publicEmail: before.publicEmail, siteTagline: `Frase ${s}` });
    // Sin contacto en el input también anda (ya no lo exige).
    const r2 = await updateSiteSettings({ siteEnabled: false, siteTagline: `Frase ${s}`, publicDescription: null }, t.updatedAt.toISOString());
    expect(r2).toEqual({ ok: true, data: { updatedAt: t.updatedAt.toISOString(), changed: [] } });
    // Cambiar solo la frase no revalida el turnero (el contacto no cambió).
    expect(revalidatePathSpy.mock.calls.map((c) => c[0])).not.toContain(`/c/${A.slug}/booking`);
    expect(await audits(A)).toHaveLength(2);
  });

  it("[GA-SET-2S-9] soporte ayuda con el contacto (está en `SUPPORT_WRITABLE_ACTIONS`, como los datos del consultorio)", async () => {
    const { startSupport } = await import("@/lib/platform-support");
    const { SUPPORT_COOKIE } = await import("@/lib/support-session-internal");
    const { getActor } = await import("@/lib/session");
    const H = await createEphemeralTenant(db);
    await db.userProfile.update({ where: { id: H.userId }, data: { isPlatformAdmin: true } });
    const { updateClinicContact } = await contact();
    try {
      cookies().delete(SUPPORT_COOKIE);
      asUser(H.userId);
      const started = await startSupport(A.tenantId, "Cargar el contacto ([GA-SET-2S-9])");
      if (!started.ok) throw new Error(started.error);
      expect((await getActor()).support).toBeTruthy();
      const r = await updateClinicContact({ ...input, phone: "0341 422-2222" }, await stamp(A));
      expect(r.ok).toBe(true);
      expect((await row(A)).phone).toBe("+543414222222");
    } finally {
      cookies().delete(SUPPORT_COOKIE);
      await db.supportSession.deleteMany({ where: { superadminId: H.userId } });
      await H.cleanup();
    }
  });
});
