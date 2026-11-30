/**
 * PP-ACC (W2) · cuenta del paciente: perfil, domicilios, facturación, propagación a los consultorios y «Eliminar mi
 * cuenta» (plan §33 §5.1; D-PP-12/13/14/20, G3, R6). Símbolos reales (`lib/patient-user-profile.ts`,
 * `lib/portal-profile.ts`, `lib/portal-profile-internal.ts`) contra Postgres en los 3 roles:
 *   `npm run test:integration -- pp-acc` (kinesoft_app + service por DIRECT_URL), `:owner` (BYPASSRLS, = prod hoy) y
 *   `:service` (prismaService = kinesoft_service, el rol real de las tablas SERVICE_ONLY).
 * Se mockea solo lo externo: la sesión de Supabase (tests/helpers/actor.ts vía integration-setup), cookies y
 * `next/cache`. Cada rechazo afirma el efecto observable: las filas quedan como estaban.
 *
 *   [PP-ACC1] un domicilio de OTRA cuenta: editar, quitar y hacer principal → rechazo; filas intactas (C-PP5).
 *   [PP-ACC2] tope de 5 domicilios vivos; un archivado libera el lugar.
 *   [PP-ACC3] principal único: el primero es principal aunque llegue `false`; marcar otro baja el viejo; no se desmarca.
 *   [PP-ACC4] quitar el principal = archivar (nunca DELETE) y sube el vivo más viejo.
 *   [PP-ACC5] un PENDING por consultorio, solo a los elegidos; un slug ajeno se descarta en silencio; fusiona.
 *   [PP-ACC6] DNI y nombre no se propagan (ni el email): el pedido no los trae y la ficha no cambia.
 *   [PP-ACC7] «Eliminar mi cuenta» ARCHIVA la cuenta en el acto, sin ticket (BC4 D-ARC-14 / [ARC-PORT8]; antes G3 = ticket).
 *   [PP-ACC8] staff y sin sesión → rechazo sin escribir.
 *   [PP-ACC9] datos de facturación: se guarda el número normalizado; CUIT inválido → rechazo.
 *   [PP-ACC10] Perfil del consultorio: datos de la ficha + pedido abierto; «Pedir un cambio» con un domicilio de la
 *              cuenta (ajeno → rechazo).
 *   [PP-ACC11] CAS: un `expectedUpdatedAt` viejo da «otra pestaña» y no escribe.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from "vitest";
import type { PrismaClient } from "@prisma/client";
import {
  ownerClient,
  createEphemeralTenant,
  addPatient,
  addPractitioner,
  uniqueSuffix,
  type EphemeralTenant,
} from "@/tests/helpers/tenant-factory";
import { asAnonymous, asUser } from "@/tests/helpers/actor";
import { __rateLimitInternals } from "@/lib/rate-limit";
import {
  addAddress,
  archiveAddress,
  getMyAccount,
  requestAccountDeletion,
  setPrimaryAddress,
  updateAddress,
  updateBillingData,
  updateMyProfile,
} from "@/lib/patient-user-profile";
import { requestPortalProfileChange } from "@/lib/portal-profile";
import { loadPortalClinicProfile } from "@/lib/portal-profile-internal";
import { ADDRESS_PLAN_COPY } from "@/lib/patient-user-profile-types";
import { __setAuthAdminForTests } from "@/lib/identity/auth-admin";
import { __setEmailTransportForTests, type SendEmailInput, type SendEmailResult } from "@/lib/email";
import { GotrueFake } from "@/tests/helpers/gotrue-fake";

const RUN = process.env.INTEGRATION === "1";

describe.skipIf(!RUN)("PP-ACC · cuenta del paciente", () => {
  let db: PrismaClient;
  let A: EphemeralTenant;
  let B: EphemeralTenant;
  let C: EphemeralTenant;
  const users: string[] = [];

  beforeAll(async () => {
    db = ownerClient();
    A = await createEphemeralTenant(db);
    B = await createEphemeralTenant(db);
    C = await createEphemeralTenant(db);
  });
  afterAll(async () => {
    if (users.length) {
      // BC4 ([PP-ACC7]): archivar la cuenta escribe UserSecurityEvent (solo inserción, trigger de M8): la limpieza de TEST
      // lo saltea en modo réplica, como `arc-port.test.ts`.
      await db.$transaction([
        db.$executeRawUnsafe(`SET LOCAL session_replication_role = replica`),
        db.$executeRaw`DELETE FROM "UserSecurityEvent" WHERE "userId" = ANY(${users}::text[])`,
      ]);
      const threads = await db.supportThread.findMany({ where: { createdById: { in: users } }, select: { id: true } });
      const ids = threads.map((t) => t.id);
      if (ids.length) {
        await db.supportMessage.deleteMany({ where: { threadId: { in: ids } } });
        await db.supportThread.deleteMany({ where: { id: { in: ids } } });
      }
    }
    for (const t of [A, B, C]) await t?.cleanup();
    // Cascada desde UserProfile (depth 2): el guard `pp_no_hard_delete` la deja pasar.
    if (users.length) await db.userProfile.deleteMany({ where: { id: { in: users } } });
    await db?.$disconnect();
  });
  beforeEach(() => __rateLimitInternals.reset());
  afterEach(() => asAnonymous());

  async function account(): Promise<string> {
    const id = `pp-acc-${uniqueSuffix()}`;
    await db.userProfile.create({ data: { id, email: `${id}@test.local`, fullName: "Lucía Paciente" } });
    users.push(id);
    return id;
  }
  async function linkTo(t: EphemeralTenant, userId: string, data: Parameters<typeof addPatient>[2] = {}) {
    const patientId = await addPatient(db, t, data);
    await db.patient.update({ where: { id: patientId }, data: { userId } });
    return patientId;
  }
  const slugOf = async (t: EphemeralTenant) =>
    (await db.tenant.findUniqueOrThrow({ where: { id: t.tenantId }, select: { slug: true } })).slug;
  const addr = (line: string, extra: Record<string, unknown> = {}) => ({
    line,
    city: "Rosario",
    provinceCode: "S",
    postalCode: "s2000",
    ...extra,
  });
  const allAddresses = (userId: string) =>
    db.patientUserAddress.findMany({ where: { userId }, orderBy: { createdAt: "asc" } });
  const PROFILE = {
    firstName: "Lucía",
    lastName: "Fernández",
    documentId: "34.567.890",
    dateOfBirth: "1989-03-14",
    phone: "+54 11 5023-4417",
  };

  it("[PP-ACC1] un domicilio de otra cuenta: editar, quitar y hacer principal dan rechazo y no tocan nada", async () => {
    const owner = await account();
    const intruder = await account();
    asUser(owner);
    const r = await addAddress(addr("Thames 1520"));
    expect(r.ok).toBe(true);
    const before = await allAddresses(owner);

    asUser(intruder);
    const theirs = r.ok ? r.data.id : "";
    const u = await updateAddress({ id: theirs, ...addr("Otra 1"), isPrimary: true });
    const s = await setPrimaryAddress({ id: theirs });
    const a = await archiveAddress({ id: theirs });
    for (const x of [u, s, a]) {
      expect(x.ok).toBe(false);
      if (!x.ok) expect(x.error).toBe(ADDRESS_PLAN_COPY.not_found);
    }
    expect(await allAddresses(owner)).toEqual(before);
    expect(await allAddresses(intruder)).toHaveLength(0);
  });

  it("[PP-ACC2] tope de 5 domicilios vivos; quitar uno libera el lugar", async () => {
    const me = await account();
    asUser(me);
    for (let i = 1; i <= 5; i++) expect((await addAddress(addr(`Calle ${i}00`))).ok).toBe(true);
    const sixth = await addAddress(addr("Calle 600"));
    expect(sixth).toEqual({ ok: false, error: ADDRESS_PLAN_COPY.max });
    expect(await db.patientUserAddress.count({ where: { userId: me } })).toBe(5);

    const acc = await getMyAccount();
    expect(acc.ok && acc.data.canAddAddress).toBe(false);
    const victim = (await allAddresses(me))[4]!;
    expect((await archiveAddress({ id: victim.id })).ok).toBe(true);
    expect((await addAddress(addr("Calle 600"))).ok).toBe(true);
    expect(await db.patientUserAddress.count({ where: { userId: me, archivedAt: null } })).toBe(5);
    expect(await db.patientUserAddress.count({ where: { userId: me } })).toBe(6);
  });

  it("[PP-ACC2] tope de 5 con 6 «Agregar» simultáneos: entran exactamente 5 (lock por cuenta)", async () => {
    const me = await account();
    asUser(me);
    const rs = await Promise.all(Array.from({ length: 6 }, (_, i) => addAddress(addr(`Paralela ${i + 1}00`))));
    expect(rs.filter((r) => r.ok)).toHaveLength(5);
    expect(await db.patientUserAddress.count({ where: { userId: me, archivedAt: null } })).toBe(5);
    expect(await db.patientUserAddress.count({ where: { userId: me, archivedAt: null, isPrimary: true } })).toBe(1);
  });

  it("[PP-ACC3] principal único: el primero lo es aunque llegue false; marcar otro baja el viejo; no se desmarca", async () => {
    const me = await account();
    asUser(me);
    const first = await addAddress({ ...addr("Primera 100"), isPrimary: false });
    const second = await addAddress({ ...addr("Segunda 200"), isPrimary: true });
    expect(first.ok && second.ok).toBe(true);
    let rows = await allAddresses(me);
    expect(rows.map((x) => [x.line, x.isPrimary])).toEqual([
      ["Primera 100", false],
      ["Segunda 200", true],
    ]);

    expect((await setPrimaryAddress({ id: rows[0]!.id })).ok).toBe(true);
    rows = await allAddresses(me);
    expect(rows.filter((x) => x.isPrimary).map((x) => x.line)).toEqual(["Primera 100"]);

    // Desmarcar el principal sin elegir otro: rechazo, nada cambia.
    const before = await allAddresses(me);
    const r = await updateAddress({ id: rows[0]!.id, ...addr("Primera 100"), isPrimary: false });
    expect(r).toEqual({ ok: false, error: ADDRESS_PLAN_COPY.needs_primary });
    expect(await allAddresses(me)).toEqual(before);

    // Editar el no-principal marcándolo principal: baja el viejo y sube este, en una tx (sin 23505).
    expect((await updateAddress({ id: rows[1]!.id, ...addr("Segunda 250"), isPrimary: true })).ok).toBe(true);
    rows = await allAddresses(me);
    expect(rows.map((x) => [x.line, x.isPrimary])).toEqual([
      ["Primera 100", false],
      ["Segunda 250", true],
    ]);
    // El postal se guarda en mayúsculas (CPA) y las indicaciones vacías quedan NULL.
    expect(rows[1]!.postalCode).toBe("S2000");
    expect(rows[1]!.notes).toBeNull();
  });

  it("[PP-ACC4] quitar el principal = archivar y sube el vivo más viejo; el último deja la cuenta sin principal", async () => {
    const me = await account();
    asUser(me);
    await addAddress(addr("Uno 100"));
    await addAddress(addr("Dos 200"));
    await addAddress(addr("Tres 300"));
    const [one, two, three] = await allAddresses(me);
    expect((await setPrimaryAddress({ id: three!.id })).ok).toBe(true);

    const r = await archiveAddress({ id: three!.id });
    expect(r.ok && r.data.newPrimaryId).toBe(one!.id);
    const after = await db.patientUserAddress.findMany({ where: { userId: me }, orderBy: { createdAt: "asc" } });
    expect(after).toHaveLength(3); // nada se borró (D-PP-20)
    const archived = after.find((x) => x.id === three!.id)!;
    expect(archived.archivedAt).not.toBeNull();
    expect(archived.isPrimary).toBe(false);
    expect(after.filter((x) => x.isPrimary && !x.archivedAt).map((x) => x.id)).toEqual([one!.id]);

    // Quitar uno archivado otra vez: ya no está.
    expect(await archiveAddress({ id: three!.id })).toEqual({ ok: false, error: ADDRESS_PLAN_COPY.not_found });

    await archiveAddress({ id: one!.id });
    const r2 = await archiveAddress({ id: two!.id });
    expect(r2.ok && r2.data.newPrimaryId).toBeNull();
    expect(await db.patientUserAddress.count({ where: { userId: me } })).toBe(3);
    expect(await db.patientUserAddress.count({ where: { userId: me, archivedAt: null } })).toBe(0);
  });

  it("[PP-ACC5] un PENDING por consultorio, solo a los elegidos; un slug ajeno se descarta; fusiona con el abierto", async () => {
    const me = await account();
    const pa = await linkTo(A, me);
    const pb = await linkTo(B, me);
    const [sa, sb, sc] = [await slugOf(A), await slugOf(B), await slugOf(C)];
    asUser(me);

    const r1 = await updateMyProfile({ ...PROFILE, propagateToSlugs: [sa, sc, "no-existe"] });
    expect(r1.ok).toBe(true);
    if (r1.ok) {
      expect(r1.data.sentTo.map((x) => x.slug)).toEqual([sa]);
      expect(r1.data.fields).toEqual(["phone", "dateOfBirth"]);
    }
    expect(await db.patientChangeRequest.count({ where: { patientId: pb } })).toBe(0);
    expect(await db.patientChangeRequest.count({ where: { tenantId: C.tenantId } })).toBe(0);

    // Domicilio principal nuevo + otro celular: el pedido de A sigue siendo UNO y trae lo último.
    const ad = await addAddress({ ...addr("Thames 1520", { unit: "4.° A", label: "Casa", notes: "Timbre 4A" }), propagateToSlugs: [sa, sb] });
    expect(ad.ok && ad.data.fields).toEqual(["address"]);
    const r2 = await updateMyProfile({ ...PROFILE, phone: "+541161440298", propagateToSlugs: [sa] });
    expect(r2.ok && r2.data.fields).toEqual(["phone"]);

    const pendA = await db.patientChangeRequest.findMany({ where: { patientId: pa, status: "PENDING" } });
    expect(pendA).toHaveLength(1);
    expect(pendA[0]!.changes).toEqual({
      phone: "+541161440298",
      dateOfBirth: "1989-03-14",
      address: { line: "Thames 1520", unit: "4.° A", city: "Rosario", provinceCode: "S", postalCode: "S2000" },
    });
    expect(pendA[0]!.requestedByUserId).toBe(me);
    const pendB = await db.patientChangeRequest.findMany({ where: { patientId: pb, status: "PENDING" } });
    expect(pendB).toHaveLength(1);
    // Etiqueta e indicaciones son de la cuenta: nunca viajan.
    expect(JSON.stringify(pendB[0]!.changes)).not.toMatch(/Casa|Timbre/);

    // Guardar sin cambios en lo que se propaga no crea ni toca pedidos.
    const before = await db.patientChangeRequest.findFirstOrThrow({ where: { patientId: pa, status: "PENDING" } });
    const r3 = await updateMyProfile({ ...PROFILE, phone: "+541161440298", firstName: "Lu", propagateToSlugs: [sa] });
    expect(r3.ok && r3.data.sentTo).toEqual([]);
    const after = await db.patientChangeRequest.findFirstOrThrow({ where: { patientId: pa, status: "PENDING" } });
    expect(+after.updatedAt).toBe(+before.updatedAt);
  });

  it("[PP-ACC6] DNI, nombre y email no se propagan: el pedido no los trae y la ficha no cambia", async () => {
    const me = await account();
    const pa = await linkTo(A, me, { firstName: "Ana", lastName: "Viejo", documentId: "11222333" });
    const sa = await slugOf(A);
    const fichaBefore = await db.patient.findUniqueOrThrow({ where: { id: pa } });
    asUser(me);
    const r = await updateMyProfile({
      ...PROFILE,
      firstName: "Otra",
      lastName: "Persona",
      documentId: "99888777",
      propagateToSlugs: [sa],
    });
    expect(r.ok).toBe(true);
    const req = await db.patientChangeRequest.findFirstOrThrow({ where: { patientId: pa, status: "PENDING" } });
    expect(Object.keys(req.changes as object).sort()).toEqual(["dateOfBirth", "phone"]);
    expect(JSON.stringify(req.changes)).not.toMatch(/Otra|Persona|99888777|test\.local/);
    // La ficha NUNCA se escribe desde el portal (S24d): ni nombre, ni DNI, ni `updatedAt`.
    expect(await db.patient.findUniqueOrThrow({ where: { id: pa } })).toEqual(fichaBefore);
    // La cuenta sí quedó con lo nuevo (precarga), normalizado.
    const prof = await db.patientUserProfile.findUniqueOrThrow({ where: { userId: me } });
    expect([prof.firstName, prof.documentId]).toEqual(["Otra", "99888777"]);
  });

  it("[PP-ACC7] «Eliminar mi cuenta» archiva la cuenta en el acto, sin ticket (BC4 D-ARC-14, ver [ARC-PORT8])", async () => {
    const me = await account();
    const pa = await linkTo(A, me);
    asUser(me);
    await updateMyProfile(PROFILE);
    await addAddress(addr("Thames 1520"));
    // Auth y mail con fakes (el ban y el aviso salen después del commit y no revierten la baja).
    const gotrue = new GotrueFake();
    const now = new Date().toISOString();
    gotrue.users.set(me, { id: me, email: `${me}@test.local`, emailConfirmedAt: now, lastSignInAt: now, createdAt: now, bannedUntil: null, password: null, fullName: null });
    const sent: SendEmailInput[] = [];
    __setAuthAdminForTests(gotrue);
    __setEmailTransportForTests(async (i: SendEmailInput): Promise<SendEmailResult> => {
      sent.push(i);
      return { ok: true, transport: "resend", providerId: `re_${sent.length}` };
    });
    try {
      expect(await requestAccountDeletion({ confirm: false as unknown as true })).toMatchObject({ ok: false });
      expect((await db.userProfile.findUniqueOrThrow({ where: { id: me } })).archivedAt).toBeNull();

      const r1 = await requestAccountDeletion({ confirm: true, message: "Ya no me atiendo más." });
      // ARC-PORT-H2 (ZF1): `"archived"` = la baja HECHA (era `"requested"` de G3, cuando abría un ticket). ZG.
      expect(r1).toEqual({ ok: true, data: { status: "archived" } });
      // Sin ticket: la baja queda hecha (cuenta archivada, ficha desvinculada con rastro, domicilios archivados).
      expect(await db.supportThread.count({ where: { createdById: me } })).toBe(0);
      expect(await db.userProfile.findUniqueOrThrow({ where: { id: me } })).toMatchObject({ archivedReason: "portal_self" });
      expect(await db.patient.findUniqueOrThrow({ where: { id: pa } })).toMatchObject({ userId: null, portalUnlinkedUserId: me });
      expect((await allAddresses(me)).every((x) => x.archivedAt !== null)).toBe(true);
      expect(gotrue.users.get(me)?.bannedUntil).not.toBeNull();
      // El texto libre se valida y se descarta: no viaja en el mail.
      expect(sent).toHaveLength(1);
      expect(JSON.stringify(sent[0])).not.toContain("Ya no me atiendo más.");

      expect((await requestAccountDeletion({ confirm: true })).ok).toBe(false);
    } finally {
      __setAuthAdminForTests(null);
      __setEmailTransportForTests(null);
    }
  });

  it("[PP-ACC8] staff y sin sesión → rechazo sin escribir", async () => {
    asAnonymous();
    expect((await getMyAccount()).ok).toBe(false);
    expect((await addAddress(addr("Nadie 1"))).ok).toBe(false);
    const staff = await addPractitioner(db, A, "PRACTITIONER");
    asUser(staff.userId);
    expect((await getMyAccount()).ok).toBe(false);
    expect((await updateMyProfile(PROFILE)).ok).toBe(false);
    expect((await addAddress(addr("Staff 1"))).ok).toBe(false);
    expect((await requestAccountDeletion({ confirm: true })).ok).toBe(false);
    expect(await db.patientUserProfile.count({ where: { userId: staff.userId } })).toBe(0);
    expect(await db.patientUserAddress.count({ where: { userId: staff.userId } })).toBe(0);
    expect(await db.supportThread.count({ where: { createdById: staff.userId } })).toBe(0);
  });

  it("[PP-ACC9] facturación: guarda el número normalizado; un CUIT con verificador mal es rechazo", async () => {
    const me = await account();
    asUser(me);
    const bad = await updateBillingData({
      billingName: "Lucía Fernández",
      billingTaxIdKind: "CUIT",
      billingTaxId: "27-34567890-5",
      billingTaxCondition: "MONOTRIBUTO",
    });
    expect(bad.ok).toBe(false);
    expect(await db.patientUserProfile.count({ where: { userId: me } })).toBe(0);
    // 27-34567890-? → el verificador que corresponde.
    const digits = "2734567890";
    const w = [5, 4, 3, 2, 7, 6, 5, 4, 3, 2];
    const mod = 11 - (w.reduce((a, wi, i) => a + wi * Number(digits[i]), 0) % 11);
    const dv = mod === 11 ? 0 : mod;
    const ok = await updateBillingData({
      billingName: "Lucía Fernández",
      billingTaxIdKind: "CUIT",
      billingTaxId: `27-34567890-${dv}`,
      billingTaxCondition: "MONOTRIBUTO",
    });
    if (dv !== 10) {
      expect(ok.ok).toBe(true);
      const row = await db.patientUserProfile.findUniqueOrThrow({ where: { userId: me } });
      expect(row.billingTaxId).toBe(`${digits}${dv}`);
      expect(row.billingTaxCondition).toBe("MONOTRIBUTO");
    }
    const acc = await getMyAccount();
    expect(acc.ok && acc.data.billing.billingTaxIdKind).toBe(dv !== 10 ? "CUIT" : null);
  });

  it("[PP-ACC10] Perfil del consultorio: ficha + pedido abierto; «Pedir un cambio» con un domicilio de la cuenta", async () => {
    const me = await account();
    const other = await account();
    const pa = await linkTo(A, me, { phone: "1144445555" });
    const sa = await slugOf(A);
    asUser(other);
    const foreign = await addAddress(addr("Ajena 900"));
    asUser(me);
    const mine = await addAddress(addr("Thames 1520"));
    expect(mine.ok && foreign.ok).toBe(true);

    // Domicilio ajeno: rechazo, sin pedido.
    const bad = await requestPortalProfileChange({
      tenantSlug: sa,
      changes: {},
      accountAddressId: foreign.ok ? foreign.data.id : "",
    });
    expect(bad.ok).toBe(false);
    expect(await db.patientChangeRequest.count({ where: { patientId: pa } })).toBe(0);

    const okr = await requestPortalProfileChange({
      tenantSlug: sa,
      changes: { phone: "1166667777" },
      accountAddressId: mine.ok ? mine.data.id : "",
    });
    expect(okr).toEqual({ ok: true, data: { fields: ["phone", "address"] } });

    const dto = await loadPortalClinicProfile(sa);
    expect(dto?.patient.phone).toBe("1144445555");
    expect(dto?.pending?.fields).toEqual(["phone", "address"]);
    expect(dto?.pending?.changes.address).toEqual({
      line: "Thames 1520",
      unit: null,
      city: "Rosario",
      provinceCode: "S",
      postalCode: "S2000",
    });
    expect(dto?.accountAddresses.map((a) => a.isPrimary)).toEqual([true]);
    // Allow-list: nada clínico ni de otra ficha.
    expect(Object.keys(dto!.patient).sort()).toEqual(
      // HF-PASS (M42e): + el pasaporte de la ficha (administrativo, llega con un pedido aprobado).
      ["address", "coverage", "dateOfBirth", "documentId", "passport", "email", "emergencyContact", "firstName", "lastName", "phone"].sort()
    );
    // Otro consultorio (sin ficha vinculada) → null.
    expect(await loadPortalClinicProfile(await slugOf(C))).toBeNull();
  });

  it("[PP-ACC11] CAS: un expectedUpdatedAt viejo da «otra pestaña» y no escribe", async () => {
    const me = await account();
    asUser(me);
    await updateMyProfile(PROFILE);
    const acc = await getMyAccount();
    const stale = acc.ok ? acc.data.profile.updatedAt! : "";
    // GA WA2 · TEL-S1: en E.164, como se guarda (C-TEL-2).
    await updateMyProfile({ ...PROFILE, phone: "+5491155556666" });
    const r = await updateMyProfile({ ...PROFILE, phone: "+5491177778888", expectedUpdatedAt: stale });
    expect(r.ok).toBe(false);
    expect((await db.patientUserProfile.findUniqueOrThrow({ where: { userId: me } })).phone).toBe("+5491155556666");

    const ad = await addAddress(addr("Cas 100"));
    const row = (await allAddresses(me))[0]!;
    await updateAddress({ id: row.id, ...addr("Cas 200"), isPrimary: true });
    const r2 = await updateAddress({
      id: row.id,
      ...addr("Cas 300"),
      isPrimary: true,
      expectedUpdatedAt: row.updatedAt.toISOString(),
    });
    expect(ad.ok).toBe(true);
    expect(r2.ok).toBe(false);
    expect((await allAddresses(me))[0]!.line).toBe("Cas 200");
  });
});
