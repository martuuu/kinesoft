/**
 * [GA-TEL-USHOW-I*] GA WA2 · W3b · TEL-U-SHOW: el consentimiento de WhatsApp adopta D-TEL-3 (decisión del orquestador).
 * `writeWaConsentInTx` (`lib/whatsapp/consent-internal.ts`) pasó de `normalizeArMobile` (solo celular AR) a
 * `toWhatsAppE164` de `lib/phone.ts`, el mismo criterio que el envío (`patientBlock`, WA2-K2) y el turnero
 * (`lib/public-booking-wa-consent.ts`): un celular del exterior con `+` registra el consentimiento anclado a su E.164;
 * un fijo AR sigue `invalid_phone`. Corre con `runWithRls` sobre la conexión de `lib/db`: con `test:integration` es
 * `kinesoft_app` (RLS) y con `test:integration:owner`, el owner BYPASSRLS (prod).
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { PrismaClient } from "@prisma/client";
import { ownerClient, createEphemeralTenant, addPatient, type EphemeralTenant } from "@/tests/helpers/tenant-factory";
import { runWithRls } from "@/lib/rls";
import { writeWaConsentInTx } from "@/lib/whatsapp/consent-internal";
import { WA_CONSENT_VERSION } from "@/lib/whatsapp/types";

const RUN = process.env.INTEGRATION === "1";

describe.skipIf(!RUN)("[GA-TEL-USHOW-I] consentimiento de WhatsApp con D-TEL-3", () => {
  let db: PrismaClient;
  let T: EphemeralTenant;

  beforeAll(async () => {
    db = ownerClient();
    T = await createEphemeralTenant(db);
  });

  afterAll(async () => {
    await T?.cleanup();
    await db?.$disconnect();
  });

  const grant = (patientId: string) =>
    runWithRls(T.tenantId, (tx) =>
      writeWaConsentInTx(tx, {
        tenantId: T.tenantId,
        patientId,
        granted: true,
        version: WA_CONSENT_VERSION,
        source: "STAFF",
        byUserId: T.userId,
        actorId: T.userId,
      })
    );

  it("[GA-TEL-USHOW-I1] un celular del exterior registra el consentimiento, anclado a su E.164", async () => {
    const pid = await addPatient(db, T, { phone: "+598 99 123 456" });
    expect(await grant(pid)).toMatchObject({ ok: true, status: "GRANTED", changed: true });
    const row = await db.patient.findFirstOrThrow({ where: { id: pid, tenantId: T.tenantId }, select: { waConsent: true, waPhoneE164: true } });
    expect(row).toEqual({ waConsent: "GRANTED", waPhoneE164: "+59899123456" });
    // Idempotente: el mismo número y versión no reescriben.
    expect(await grant(pid)).toMatchObject({ ok: true, changed: false });
  });

  it("[GA-TEL-USHOW-I2] un fijo AR sigue `invalid_phone` y no toca la ficha", async () => {
    const pid = await addPatient(db, T, { phone: "011 4321-5678" });
    expect(await grant(pid)).toEqual({ ok: false, reason: "invalid_phone" });
    const row = await db.patient.findFirstOrThrow({ where: { id: pid, tenantId: T.tenantId }, select: { waConsent: true, waPhoneE164: true } });
    expect(row).toEqual({ waConsent: null, waPhoneE164: null });
  });

  it("[GA-TEL-USHOW-I3] el celular AR, igual que antes (cargado crudo, queda en E.164)", async () => {
    const pid = await addPatient(db, T, { phone: "011 15 2345-6789" });
    expect(await grant(pid)).toMatchObject({ ok: true, status: "GRANTED" });
    const row = await db.patient.findFirstOrThrow({ where: { id: pid, tenantId: T.tenantId }, select: { waPhoneE164: true } });
    expect(row.waPhoneE164).toBe("+5491123456789");
  });
});
