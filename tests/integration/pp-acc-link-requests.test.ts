/**
 * PP-ACC (W2, R1) · pedidos de vínculo al portal, lado consultorio (`listPortalLinkRequests`, `resolvePortalLinkRequest`
 * de `lib/patient-portal-requests.ts`). Símbolos reales con `getActor` real contra Postgres en los 3 roles
 * (`npm run test:integration -- pp-acc`, `:owner`, `:service`). El pedido lo siembra el owner con la forma que deja
 * CLAIM-TRN (PENDING, `bookingId` sin FK).
 *
 *   [PP-ACC-L1] la lista trae los PENDING de la ficha; el turno solo si es de ESTE consultorio (B-6).
 *   [PP-ACC-L2] «Vincular»: la ficha queda con la cuenta, el pedido LINKED con quién y `decidedAt ≥ createdAt` (reloj
 *               de la base); los otros PENDING de esa ficha quedan DISMISSED por el sistema; audit sin email.
 *   [PP-ACC-L3] CAS: si la ficha ya tiene otra cuenta, rechazo; pedido PENDING y ficha intactos.
 *   [PP-ACC-L4] «Descartar»: DISMISSED; la ficha no cambia; nunca DELETE.
 *   [PP-ACC-L5] otro consultorio no ve ni resuelve los pedidos (filas intactas).
 *   [PP-ACC-L6] permisos: sin acceso → rechazo; vincular pide acceso completo; un pedido ya decidido → «otra persona».
 *   [PP-ACC-L7] la cuenta es staff de este consultorio o ya tiene otra ficha acá → rechazo sin vincular.
 */
import { describe, it, expect, beforeAll, afterAll, afterEach } from "vitest";
import type { PrismaClient } from "@prisma/client";
import { listPortalLinkRequests, resolvePortalLinkRequest } from "@/lib/patient-portal-requests";
import { PORTAL_LINK_REQUEST_COPY as COPY } from "@/lib/portal-link-requests-types";
import { asUser } from "@/tests/helpers/actor";
import {
  ownerClient,
  createEphemeralTenant,
  addPatient,
  addPractitioner,
  uniqueSuffix,
  type EphemeralTenant,
} from "@/tests/helpers/tenant-factory";

const RUN = process.env.INTEGRATION === "1";

describe.skipIf(!RUN)("PP-ACC · pedidos de vínculo (R1)", () => {
  let db: PrismaClient;
  let A: EphemeralTenant;
  let B: EphemeralTenant;
  const users: string[] = [];

  beforeAll(async () => {
    db = ownerClient();
    A = await createEphemeralTenant(db);
    B = await createEphemeralTenant(db);
  });
  afterEach(() => asUser(A.userId));
  afterAll(async () => {
    for (const t of [A, B]) await t?.cleanup();
    if (users.length) await db.userProfile.deleteMany({ where: { id: { in: users } } });
    await db?.$disconnect();
  });

  async function account(): Promise<string> {
    const id = `pp-accl-${uniqueSuffix()}`;
    await db.userProfile.create({ data: { id, email: `${id}@test.local`, fullName: "Cuenta Portal" } });
    users.push(id);
    return id;
  }
  async function seed(t: EphemeralTenant, patientId: string, userId: string, bookingId: string | null = null) {
    return db.portalLinkRequest.create({
      data: { tenantId: t.tenantId, patientId, userId, bookingId },
      select: { id: true, createdAt: true },
    });
  }
  const reqRow = (id: string) => db.portalLinkRequest.findUniqueOrThrow({ where: { id } });
  const patientRow = (id: string) =>
    db.patient.findUniqueOrThrow({ where: { id }, select: { userId: true, updatedAt: true } });

  it("[PP-ACC-L1] lista los PENDING de la ficha; el turno solo si es de este consultorio", async () => {
    const pid = await addPatient(db, A);
    const u1 = await account();
    const u2 = await account();
    // `bookingId` de un turno que no es de A (no hay FK): no se muestra.
    const r1 = await seed(A, pid, u1, `ajeno-${uniqueSuffix()}`);
    const r2 = await seed(A, pid, u2);
    const decided = await account();
    await db.portalLinkRequest.create({
      data: { tenantId: A.tenantId, patientId: pid, userId: decided, status: "DISMISSED", decidedAt: new Date(Date.now() + 1000) },
    });

    asUser(A.userId);
    const r = await listPortalLinkRequests({ patientId: pid });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.data.map((x) => x.id).sort()).toEqual([r1.id, r2.id].sort());
    const row1 = r.data.find((x) => x.id === r1.id)!;
    expect(row1.account).toEqual({ email: `${u1}@test.local`, fullName: "Cuenta Portal" });
    expect(row1.booking).toBeNull();
    expect(Object.keys(row1).sort()).toEqual(["account", "booking", "createdAt", "emailMatches", "id"]);
  });

  it("[PP-ACC-L2] «Vincular»: ficha vinculada, pedido LINKED con quién y fecha de la base; los otros se descartan", async () => {
    const pid = await addPatient(db, A);
    const u = await account();
    const other = await account();
    const req = await seed(A, pid, u);
    const rival = await seed(A, pid, other);

    asUser(A.userId);
    // La ficha no tiene email: el staff confirmó que la cuenta es del paciente (M2 del fixer de W2, ver L9).
    const r = await resolvePortalLinkRequest({ id: req.id, decision: "LINK", confirmMismatch: true });
    expect(r).toEqual({ ok: true, data: { status: "LINKED" } });

    expect((await patientRow(pid)).userId).toBe(u);
    const done = await reqRow(req.id);
    expect(done.status).toBe("LINKED");
    expect(done.decidedByUserId).toBe(A.userId);
    expect(+done.decidedAt!).toBeGreaterThanOrEqual(+done.createdAt);
    const rv = await reqRow(rival.id);
    expect(rv.status).toBe("DISMISSED");
    expect(rv.decidedByUserId).toBeNull();
    expect(await db.patientTenantLink.count({ where: { patientId: pid, tenantId: A.tenantId } })).toBe(1);

    const audits = await db.auditEvent.findMany({ where: { entityId: pid, action: "patient.portalLinkRequest.link" } });
    expect(audits).toHaveLength(1);
    expect(JSON.stringify(audits[0]!.payload)).not.toContain("@test.local");

    // Volver a resolver el mismo: ya decidido.
    expect(await resolvePortalLinkRequest({ id: req.id, decision: "DISMISS" })).toEqual({ ok: false, error: COPY.stale });
  });

  it("[PP-ACC-L3] CAS: la ficha ya tiene otra cuenta → rechazo; pedido PENDING y ficha intactos", async () => {
    const pid = await addPatient(db, A);
    const holder = await account();
    await db.patient.update({ where: { id: pid }, data: { userId: holder } });
    const u = await account();
    const req = await seed(A, pid, u);
    const before = await patientRow(pid);

    asUser(A.userId);
    expect(await resolvePortalLinkRequest({ id: req.id, decision: "LINK" })).toEqual({
      ok: false,
      error: COPY.alreadyLinked,
    });
    expect(await patientRow(pid)).toEqual(before);
    const row = await reqRow(req.id);
    expect([row.status, row.decidedAt, row.decidedByUserId]).toEqual(["PENDING", null, null]);
  });

  it("[PP-ACC-L3] la ficha ya es de la misma cuenta → se cierra como LINKED sin reescribir la ficha", async () => {
    const pid = await addPatient(db, A);
    const u = await account();
    await db.patient.update({ where: { id: pid }, data: { userId: u } });
    const req = await seed(A, pid, u);
    const before = await patientRow(pid);
    asUser(A.userId);
    expect(await resolvePortalLinkRequest({ id: req.id, decision: "LINK" })).toEqual({
      ok: true,
      data: { status: "LINKED" },
    });
    expect(await patientRow(pid)).toEqual(before);
  });

  it("[PP-ACC-L4] «Descartar»: DISMISSED con quién; la ficha no cambia; la fila sigue (nunca DELETE)", async () => {
    const pid = await addPatient(db, A);
    const u = await account();
    const req = await seed(A, pid, u);
    const before = await patientRow(pid);
    asUser(A.userId);
    expect(await resolvePortalLinkRequest({ id: req.id, decision: "DISMISS" })).toEqual({
      ok: true,
      data: { status: "DISMISSED" },
    });
    const row = await reqRow(req.id);
    expect(row.status).toBe("DISMISSED");
    expect(row.decidedByUserId).toBe(A.userId);
    expect(+row.decidedAt!).toBeGreaterThanOrEqual(+row.createdAt);
    expect(await patientRow(pid)).toEqual(before);
    const list = await listPortalLinkRequests({ patientId: pid });
    expect(list.ok && list.data).toEqual([]);
  });

  it("[PP-ACC-L5] otro consultorio no ve ni resuelve los pedidos; filas intactas", async () => {
    const pid = await addPatient(db, A);
    const u = await account();
    const req = await seed(A, pid, u);
    const before = { req: await reqRow(req.id), patient: await patientRow(pid) };

    asUser(B.userId);
    expect(await listPortalLinkRequests({ patientId: pid })).toEqual({ ok: false, error: COPY.patientNotFound });
    expect(await resolvePortalLinkRequest({ id: req.id, decision: "LINK" })).toEqual({ ok: false, error: COPY.notFound });
    expect(await resolvePortalLinkRequest({ id: req.id, decision: "DISMISS" })).toEqual({
      ok: false,
      error: COPY.notFound,
    });
    expect(await reqRow(req.id)).toEqual(before.req);
    expect(await patientRow(pid)).toEqual(before.patient);
  });

  it("[PP-ACC-L6] permisos: profesional sin acceso no ve ni resuelve; la Secretaria descarta pero no vincula", async () => {
    const pid = await addPatient(db, A);
    const u = await account();
    const req = await seed(A, pid, u);
    const basic = await addPractitioner(db, A, "PRACTITIONER");
    asUser(basic.userId);
    expect(await listPortalLinkRequests({ patientId: pid })).toEqual({ ok: false, error: COPY.forbiddenView });
    expect(await resolvePortalLinkRequest({ id: req.id, decision: "LINK" })).toEqual({
      ok: false,
      error: COPY.forbiddenLink,
    });
    expect((await reqRow(req.id)).status).toBe("PENDING");

    const sec = await addPractitioner(db, A, "ASSISTANT");
    asUser(sec.userId);
    const list = await listPortalLinkRequests({ patientId: pid });
    expect(list.ok).toBe(true);
    expect(await resolvePortalLinkRequest({ id: req.id, decision: "LINK" })).toEqual({
      ok: false,
      error: COPY.forbiddenLink,
    });
    expect((await patientRow(pid)).userId).toBeNull();
    expect(await resolvePortalLinkRequest({ id: req.id, decision: "DISMISS" })).toEqual({
      ok: true,
      data: { status: "DISMISSED" },
    });
  });

  it("[PP-ACC-L7] la cuenta es staff de este consultorio o ya tiene otra ficha viva acá → rechazo sin vincular", async () => {
    const pid = await addPatient(db, A);
    const staff = await addPractitioner(db, A, "PRACTITIONER");
    const reqStaff = await seed(A, pid, staff.userId);
    asUser(A.userId);
    expect(await resolvePortalLinkRequest({ id: reqStaff.id, decision: "LINK" })).toEqual({
      ok: false,
      error: COPY.accountNotPatient,
    });
    expect((await patientRow(pid)).userId).toBeNull();

    const u = await account();
    const otherPid = await addPatient(db, A);
    await db.patient.update({ where: { id: otherPid }, data: { userId: u } });
    const req = await seed(A, pid, u);
    expect(await resolvePortalLinkRequest({ id: req.id, decision: "LINK" })).toEqual({
      ok: false,
      error: COPY.accountHasOther,
    });
    expect((await patientRow(pid)).userId).toBeNull();
    expect((await reqRow(req.id)).status).toBe("PENDING");
  });

  // Fixer de PP-W2 (M3): `staffHere` solo ve la Membership de ESTE consultorio (RLS). Un profesional de OTRO consultorio
  // con un pedido acá se vinculaba y la ficha le abría el portal a una cuenta staff (C-PP1). La regla es UNA:
  // `portalAccountDenial` (canal service, todas las membresías).
  it("[PP-ACC-L8] [PP-W2F8] la cuenta es staff de OTRO consultorio → accountNotPatient, sin vincular", async () => {
    const pid = await addPatient(db, A);
    const req = await seed(A, pid, B.userId);
    asUser(A.userId);
    expect(await resolvePortalLinkRequest({ id: req.id, decision: "LINK", confirmMismatch: true })).toEqual({
      ok: false,
      error: COPY.accountNotPatient,
    });
    expect((await patientRow(pid)).userId).toBeNull();
    expect((await reqRow(req.id)).status).toBe("PENDING");
  });

  // Fixer de PP-W2 (M2): quien pide es una CUENTA, no necesariamente el paciente. Con el email de la cuenta distinto del
  // de la ficha (o la ficha sin email), «Vincular» exige confirmarlo; la fila trae `emailMatches` calculado en el server.
  it("[PP-ACC-L9] [PP-W2F9] emails distintos: `emailMatches` en la fila y «Vincular» pide confirmMismatch", async () => {
    const u = await account();
    const match = await addPatient(db, A, { email: `${u.toUpperCase()}@TEST.local` });
    const reqMatch = await seed(A, match, u);
    const other = await addPatient(db, A, { email: `otra-${uniqueSuffix()}@test.local` });
    const u2 = await account();
    const reqOther = await seed(A, other, u2);
    const none = await addPatient(db, A);
    const u3 = await account();
    const reqNone = await seed(A, none, u3);

    asUser(A.userId);
    const rowOf = async (pid: string) => {
      const r = await listPortalLinkRequests({ patientId: pid });
      if (!r.ok) throw new Error(r.error);
      return r.data[0]!;
    };
    expect((await rowOf(match)).emailMatches).toBe(true);
    expect((await rowOf(other)).emailMatches).toBe(false);
    expect((await rowOf(none)).emailMatches).toBe(false);

    // Distinto o sin email: sin confirmar → error tipado y nada escrito.
    for (const [pid, req] of [[other, reqOther], [none, reqNone]] as const) {
      const before = await patientRow(pid);
      expect(await resolvePortalLinkRequest({ id: req.id, decision: "LINK" })).toEqual({
        ok: false,
        error: COPY.needsMismatchConfirm,
        code: "needsMismatchConfirm",
      });
      expect(await patientRow(pid)).toEqual(before);
      expect((await reqRow(req.id)).status).toBe("PENDING");
    }
    // Confirmado: vincula.
    expect(await resolvePortalLinkRequest({ id: reqOther.id, decision: "LINK", confirmMismatch: true })).toEqual({
      ok: true,
      data: { status: "LINKED" },
    });
    expect((await patientRow(other)).userId).toBe(u2);
    // Mismo email (sin importar mayúsculas): no hace falta confirmar. «Descartar» nunca pide confirmación.
    expect(await resolvePortalLinkRequest({ id: reqMatch.id, decision: "LINK" })).toEqual({ ok: true, data: { status: "LINKED" } });
    expect(await resolvePortalLinkRequest({ id: reqNone.id, decision: "DISMISS" })).toEqual({ ok: true, data: { status: "DISMISSED" } });
  });
});
