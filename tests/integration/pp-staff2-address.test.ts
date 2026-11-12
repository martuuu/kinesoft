/**
 * PP-STAFF2 (W3, plan §33 §5.5; D-PP-13) · domicilio de la ficha desde el consultorio.
 *
 * Símbolos REALES de `lib/patients.ts` (`setPatientAddress`, `createPatient`, `getPatientAddressOrigin`) y de
 * `lib/patient-portal-requests.ts` (`decidePatientPortalRequest`, para el origen «portal»), con el `getActor()` real
 * (solo se mockea la sesión de Supabase con `asUser`). Corre en los 3 roles (`test:integration` = kinesoft_app con
 * RLS; `:owner` = BYPASSRLS como prod; `:service`).
 *
 *   [PP-STAFF2-I1] escribir y limpiar: las 6 columnas juntas (`Patient_address_check`), audit sin el domicilio.
 *   [PP-STAFF2-I2] rangos y todo o nada: un domicilio a medias o fuera de rango no escribe nada.
 *   [PP-STAFF2-I3] el mismo domicilio no escribe ni audita (no mueve `addressUpdatedAt`).
 *   [PP-STAFF2-I4] lock optimista: `expectedUpdatedAt` viejo → «cambió en otra sesión», sin escribir.
 *   [PP-STAFF2-I5] permisos: Secretaria (`patients.editAdmin`) sí; Facturación y acceso básico no.
 *   [PP-STAFF2-I6] tenant: ficha de otro consultorio → «no encontrado» y la de él intacta.
 *   [PP-STAFF2-I7] alta con domicilio en la misma tx; con el domicilio inválido no se crea la ficha.
 *   [PP-STAFF2-I8] origen: un pedido del portal aprobado → «portal»; editado después desde el perfil → «staff».
 */
import { describe, it, expect, beforeAll, afterAll, afterEach } from "vitest";
import type { PrismaClient } from "@prisma/client";
import { createPatient, getPatientAddressOrigin, setPatientAddress } from "@/lib/patients";
import { decidePatientPortalRequest } from "@/lib/patient-portal-requests";
import { PATIENT_ADDRESS_COPY } from "@/lib/patient-address";
import {
  ownerClient,
  createEphemeralTenant,
  addPatient,
  addPractitioner,
  addStaff,
  uniqueSuffix,
  type EphemeralTenant,
} from "@/tests/helpers/tenant-factory";
import { asUser } from "@/tests/helpers/actor";

const RUN = process.env.INTEGRATION === "1";

const ADDR = { line: "Thames 1520", unit: "4.° A", city: "Rosario", provinceCode: "S", postalCode: "s2000" };
const COLS = [
  "addressLine",
  "addressUnit",
  "addressCity",
  "addressProvinceCode",
  "addressPostalCode",
  "addressUpdatedAt",
] as const;

describe.skipIf(!RUN)("PP-STAFF2 · domicilio de la ficha (staff)", () => {
  let db: PrismaClient;
  let K: EphemeralTenant;
  let B: EphemeralTenant;
  let pK: string;
  let pB: string;

  const row = (id: string) =>
    db.patient.findUniqueOrThrow({
      where: { id },
      select: {
        addressLine: true,
        addressUnit: true,
        addressCity: true,
        addressProvinceCode: true,
        addressPostalCode: true,
        addressUpdatedAt: true,
        updatedAt: true,
      },
    });
  const audits = (patientId: string) =>
    db.auditEvent.findMany({
      where: { entityId: patientId, action: "patient.address.update" },
      orderBy: { createdAt: "asc" },
      select: { tenantId: true, actorId: true, payload: true },
    });

  beforeAll(async () => {
    db = ownerClient();
    K = await createEphemeralTenant(db);
    B = await createEphemeralTenant(db);
    pK = await addPatient(db, K, { email: `pk-${uniqueSuffix()}@test.local` });
    pB = await addPatient(db, B);
  });

  afterEach(() => asUser(K.userId));

  afterAll(async () => {
    if (!db) return;
    await K?.cleanup();
    await B?.cleanup();
    await db.$disconnect();
  });

  it("[PP-STAFF2-I1] escribir y limpiar: las 6 columnas juntas y audit sin el domicilio", async () => {
    asUser(K.userId);
    const r = await setPatientAddress({ patientId: pK, address: ADDR });
    expect(r.ok).toBe(true);
    const a = await row(pK);
    expect(a).toMatchObject({
      addressLine: "Thames 1520",
      addressUnit: "4.° A",
      addressCity: "Rosario",
      addressProvinceCode: "S",
      addressPostalCode: "S2000",
    });
    expect(a.addressUpdatedAt).toBeInstanceOf(Date);
    if (r.ok) expect(r.data.updatedAt).toBe(a.updatedAt.toISOString());

    const c = await setPatientAddress({ patientId: pK, address: null });
    expect(c.ok).toBe(true);
    const b = await row(pK);
    for (const k of COLS) expect(b[k], k).toBeNull();

    const ev = await audits(pK);
    expect(ev.map((e) => e.payload)).toEqual([{ cleared: false }, { cleared: true }]);
    expect(ev.every((e) => e.tenantId === K.tenantId && e.actorId === K.userId)).toBe(true);
    // Sin PHI en el audit: ni la calle ni la ciudad.
    expect(JSON.stringify(ev)).not.toMatch(/Thames|Rosario/);
  });

  it("[PP-STAFF2-I2] a medias o fuera de rango → rechazo por campo y nada escrito", async () => {
    asUser(K.userId);
    const before = await row(pK);
    const half = await setPatientAddress({ patientId: pK, address: { line: "Thames 1520" } as never });
    expect(half.ok).toBe(false);
    if (!half.ok) {
      expect(half.error).toBe(PATIENT_ADDRESS_COPY.invalid);
      expect(Object.keys(half.fieldErrors ?? {}).sort()).toEqual(["addressCity", "addressProvinceCode"]);
    }
    for (const bad of [
      { ...ADDR, line: "ab" },
      { ...ADDR, city: "x".repeat(81) },
      { ...ADDR, provinceCode: "XX" },
      { ...ADDR, postalCode: "12" },
      { ...ADDR, unit: "x".repeat(41) },
    ]) {
      const r = await setPatientAddress({ patientId: pK, address: bad });
      expect(r.ok, JSON.stringify(bad)).toBe(false);
    }
    // Columnas sueltas no pasan el `.strict()`.
    expect((await setPatientAddress({ patientId: pK, addressLine: "x" } as never)).ok).toBe(false);
    expect(await row(pK)).toEqual(before);
  });

  it("[PP-STAFF2-I3] el mismo domicilio → ok sin escribir ni auditar", async () => {
    asUser(K.userId);
    expect((await setPatientAddress({ patientId: pK, address: ADDR })).ok).toBe(true);
    const first = await row(pK);
    const n = (await audits(pK)).length;
    // Mismo domicilio con otro formato (CP en minúscula, espacios): se normaliza y es igual.
    const again = await setPatientAddress({ patientId: pK, address: { ...ADDR, city: " Rosario " } });
    expect(again.ok).toBe(true);
    expect(await row(pK)).toEqual(first);
    expect((await audits(pK)).length).toBe(n);
  });

  it("[PP-STAFF2-I4] `expectedUpdatedAt` viejo → stale y sin escribir; el actual pasa", async () => {
    asUser(K.userId);
    const cur = await row(pK);
    const stale = await setPatientAddress({
      patientId: pK,
      address: { ...ADDR, line: "Otra 1" },
      expectedUpdatedAt: new Date(+cur.updatedAt - 60_000).toISOString(),
    });
    expect(stale).toEqual({ ok: false, error: PATIENT_ADDRESS_COPY.stale });
    expect(await row(pK)).toEqual(cur);
    const ok = await setPatientAddress({
      patientId: pK,
      address: { ...ADDR, line: "Otra 1" },
      expectedUpdatedAt: cur.updatedAt.toISOString(),
    });
    expect(ok.ok).toBe(true);
    expect((await row(pK)).addressLine).toBe("Otra 1");
  });

  it("[PP-STAFF2-I5] Secretaria sí (`patients.editAdmin`); Facturación y acceso básico no", async () => {
    const sec = await addStaff(db, K, "ASSISTANT");
    const bil = await addStaff(db, K, "BILLING");
    const basic = await addPractitioner(db, K);
    asUser(sec.userId);
    expect((await setPatientAddress({ patientId: pK, address: { ...ADDR, line: "Secretaria 10" } })).ok).toBe(true);
    expect((await row(pK)).addressLine).toBe("Secretaria 10");
    const before = await row(pK);
    asUser(bil.userId);
    expect(await setPatientAddress({ patientId: pK, address: null })).toEqual({
      ok: false,
      error: PATIENT_ADDRESS_COPY.noEditAdmin,
    });
    asUser(basic.userId);
    expect(await setPatientAddress({ patientId: pK, address: null })).toEqual({
      ok: false,
      error: PATIENT_ADDRESS_COPY.forbidden,
    });
    // `basic` tampoco lee el origen.
    expect(await getPatientAddressOrigin(pK)).toBeNull();
    expect(await row(pK)).toEqual(before);
  });

  it("[PP-STAFF2-I6] ficha de otro consultorio → no encontrado y sin escribir", async () => {
    asUser(K.userId);
    const before = await row(pB);
    expect(await setPatientAddress({ patientId: pB, address: ADDR })).toEqual({
      ok: false,
      error: PATIENT_ADDRESS_COPY.notFound,
    });
    expect(await getPatientAddressOrigin(pB)).toBeNull();
    expect(await row(pB)).toEqual(before);
  });

  it("[PP-STAFF2-I7] alta con domicilio en la misma action; inválido → no crea la ficha", async () => {
    asUser(K.userId);
    const dni = `${Math.floor(Math.random() * 9e7) + 1e7}`;
    const created = await createPatient({ firstName: "Ana", lastName: "Domicilio", documentId: dni }, undefined, ADDR);
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    const p = await row(created.data.id);
    expect(p).toMatchObject({ addressLine: "Thames 1520", addressProvinceCode: "S", addressPostalCode: "S2000" });
    expect(p.addressUpdatedAt).toBeInstanceOf(Date);

    const dni2 = `${Math.floor(Math.random() * 9e7) + 1e7}`;
    const bad = await createPatient({ firstName: "Ana", lastName: "Mal", documentId: dni2 }, undefined, {
      line: "Thames 1520",
    } as never);
    expect(bad.ok).toBe(false);
    expect(await db.patient.count({ where: { tenantId: K.tenantId, documentId: dni2 } })).toBe(0);

    // Sin domicilio: las 6 en NULL (los callers de siempre no lo mandan).
    const dni3 = `${Math.floor(Math.random() * 9e7) + 1e7}`;
    const plain = await createPatient({ firstName: "Ana", lastName: "Sin", documentId: dni3 });
    expect(plain.ok).toBe(true);
    if (plain.ok) for (const k of COLS) expect((await row(plain.data.id))[k], k).toBeNull();
  });

  it("[PP-STAFF2-I8] origen: pedido del portal aprobado → «portal»; editado después → «staff»", async () => {
    asUser(K.userId);
    const p = await addPatient(db, K);
    const req = await db.patientChangeRequest.create({
      data: {
        tenantId: K.tenantId,
        patientId: p,
        changes: { address: { line: "Portal 99", city: "Córdoba", provinceCode: "X", unit: null, postalCode: null } },
      },
      select: { id: true, updatedAt: true },
    });
    const d = await decidePatientPortalRequest({
      id: req.id,
      expectedUpdatedAt: req.updatedAt.toISOString(),
      decision: "APPROVE",
    });
    expect(d.ok).toBe(true);
    expect((await row(p)).addressLine).toBe("Portal 99");
    const o = await getPatientAddressOrigin(p);
    expect(o?.source).toBe("portal");

    // Editado a mano después: el `addressUpdatedAt` nuevo queda lejos del `decidedAt`… salvo que pase en el mismo
    // minuto (la tolerancia es 60 s). Se corre el pedido una hora para atrás para medir la regla, no el reloj.
    await db.patientChangeRequest.update({
      where: { id: req.id },
      // `createdAt` también: `decidedAt ≥ createdAt` es CHECK.
      data: { createdAt: new Date(Date.now() - 3_601_000), decidedAt: new Date(Date.now() - 3_600_000) },
    });
    expect((await setPatientAddress({ patientId: p, address: { ...ADDR } })).ok).toBe(true);
    expect(await getPatientAddressOrigin(p)).toEqual({ source: "staff" });

    // Sin domicilio → null.
    expect((await setPatientAddress({ patientId: p, address: null })).ok).toBe(true);
    expect(await getPatientAddressOrigin(p)).toBeNull();
  });
});
