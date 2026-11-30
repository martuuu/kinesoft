/**
 * CF6d QF-PORT (C-QF-PORT, §37.1 ítem 6a) · la precarga de «Completá tus datos» (`/portal/incorporacion`) desde la ficha
 * que el consultorio ya cargó. Símbolo real (`loadOnboardingInitial`, el que llama `page.tsx`) contra Postgres en los 3
 * roles: `npm run test:integration -- cf6d-port`, `:owner` (BYPASSRLS, = prod hoy) y `:service` (`prismaService` =
 * kinesoft_service, el rol real del portal).
 *
 * Regla de privacidad (literal del contrato): la fuente permitida es SOLO `Patient` con `userId = me.id` y `archivedAt IS
 * NULL`. Nunca por email, ni por el token de la invitación, ni por `ks_claim`, ni por un `PortalLinkRequest` PENDING.
 * Orden: valores propios de `PatientUserProfile` → la ficha vinculada (la del `slug` de `next`; si no, solo si hay
 * exactamente una) → nombre de Google. La fecha de nacimiento NO se precarga.
 *
 *   [CF6D-PORT1] precarga nombre, apellido, DNI y celular desde la ficha vinculada (celular AR en la forma del form).
 *   [CF6D-PORT2] sin vínculo (o con la ficha archivada) no precarga: solo el nombre de Google.
 *   [CF6D-PORT3] dos fichas vinculadas sin slug no precarga; con el slug de `next`, la de ese consultorio.
 *   [CF6D-PORT4] una ficha con el MISMO email pero sin vínculo (o con un pedido de vínculo PENDING) no precarga.
 *   [CF6D-PORT5] los valores propios de la cuenta ganan, campo por campo; la fecha de nacimiento sale solo de la cuenta.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { PrismaClient } from "@prisma/client";
import {
  addPatient,
  createEphemeralTenant,
  ownerClient,
  uniqueSuffix,
  type EphemeralTenant,
} from "@/tests/helpers/tenant-factory";
import { loadOnboardingInitial } from "@/lib/portal-onboarding-prefill-internal";

const RUN = process.env.INTEGRATION === "1";

describe.skipIf(!RUN)("CF6d QF-PORT · precarga del alta del portal", () => {
  let db: PrismaClient;
  let A: EphemeralTenant;
  let B: EphemeralTenant;
  const users: string[] = [];

  beforeAll(async () => {
    db = ownerClient();
    A = await createEphemeralTenant(db);
    B = await createEphemeralTenant(db);
  });
  afterAll(async () => {
    await A?.cleanup();
    await B?.cleanup();
    if (users.length) await db.userProfile.deleteMany({ where: { id: { in: users } } });
    await db?.$disconnect();
  });

  async function account(fullName: string | null = "Lucía Google"): Promise<{ id: string; email: string }> {
    const id = `cf6d-port-${uniqueSuffix()}`;
    const email = `${id}@test.local`;
    await db.userProfile.create({ data: { id, email, fullName } });
    users.push(id);
    return { id, email };
  }
  async function linked(t: EphemeralTenant, userId: string, data: Parameters<typeof addPatient>[2] = {}): Promise<string> {
    const id = await addPatient(db, t, data);
    await db.patient.update({ where: { id }, data: { userId } });
    return id;
  }
  const load = (userId: string, next = "/portal", profile: Parameters<typeof loadOnboardingInitial>[0]["profile"] = null) =>
    loadOnboardingInitial({ userId, googleFullName: "Lucía Google", next, profile });

  it("[CF6D-PORT1] precarga desde la ficha vinculada (nombre, apellido, DNI y celular), editable", async () => {
    const me = await account();
    await linked(A, me.id, { firstName: "Lucía", lastName: "Fernández", documentId: "34.567.890", phone: "+5491150234417" });
    const v = await load(me.id);
    expect(v).toMatchObject({ firstName: "Lucía", lastName: "Fernández", documentId: "34.567.890", phone: "11 5023-4417" });
    // La fecha de nacimiento NO va al campo oculto (C-QF-PORT) y sin fila de la cuenta no hay CAS.
    expect(v.dateOfBirth).toBeNull();
    expect(v.expectedUpdatedAt).toBeNull();
    // Un fijo o un número raro va tal cual (recortado): se ve como lo cargó el consultorio y la persona lo corrige.
    const other = await account();
    await linked(A, other.id, { firstName: "Ana", lastName: "Paz", phone: "  011 4321-5678 " });
    expect((await load(other.id)).phone).toBe("011 4321-5678");
  });

  it("[CF6D-PORT2] sin vínculo no precarga (y una ficha vinculada pero archivada tampoco)", async () => {
    const me = await account();
    const v = await load(me.id);
    expect(v).toEqual({
      firstName: "Lucía",
      lastName: "Google",
      documentId: "",
      // HF-PASS (M42e): la precarga suma el pasaporte (de la cuenta o de la ficha vinculada); sin ninguna, vacío.
      passport: "",
      phone: "",
      dateOfBirth: null,
      expectedUpdatedAt: null,
    });
    const archived = await account();
    const pid = await linked(A, archived.id, { firstName: "Archi", lastName: "Vada", documentId: "30111222", phone: "1150001111" });
    await db.patient.update({ where: { id: pid }, data: { archivedAt: new Date(), archivedByUserId: A.userId } });
    expect(await load(archived.id)).toMatchObject({ firstName: "Lucía", lastName: "Google", documentId: "", phone: "" });
  });

  it("[CF6D-PORT3] dos fichas vinculadas: sin slug no precarga; con el slug de next, la de ese consultorio", async () => {
    const me = await account();
    await linked(A, me.id, { firstName: "Lu", lastName: "DeA", documentId: "30000001", phone: "1150000001" });
    await linked(B, me.id, { firstName: "Lucía", lastName: "DeB", documentId: "30000002", phone: "1150000002" });
    // Sin slug (hub) o con uno que no es de ninguna de sus fichas: ambiguo → nada de las fichas.
    for (const next of ["/portal", "/portal/bienvenida", "/portal/c/no-existe-xyz/turnos"]) {
      expect(await load(me.id, next), next).toMatchObject({ firstName: "Lucía", lastName: "Google", documentId: "", phone: "" });
    }
    // El slug del `next` (link directo a un turno, con query) elige la ficha de ese consultorio.
    expect(await load(me.id, `/portal/c/${B.slug}/turnos?id=x`)).toMatchObject({
      firstName: "Lucía",
      lastName: "DeB",
      documentId: "30000002",
      phone: "11 5000-0002", // en la forma del form
    });
    expect(await load(me.id, `/portal/c/${A.slug}`)).toMatchObject({ lastName: "DeA", documentId: "30000001" });
  });

  it("[CF6D-PORT4] una ficha con el mismo email pero sin vínculo (ni con un pedido PENDING) no precarga", async () => {
    const me = await account();
    // Misma dirección de email, sin `userId`: el consultorio la cargó, pero nadie probó que sea de esta cuenta.
    const pid = await addPatient(db, A, { firstName: "Otra", lastName: "Persona", email: me.email, documentId: "28999888", phone: "1150009999" });
    // Un pedido de vínculo PENDING tampoco alcanza: lo decide el consultorio.
    await db.portalLinkRequest.create({ data: { tenantId: A.tenantId, patientId: pid, userId: me.id } });
    // Vinculada a OTRA cuenta con el mismo email: tampoco.
    const twin = await account();
    await linked(B, twin.id, { firstName: "Gemela", lastName: "Ajena", email: me.email, documentId: "27000111" });
    for (const next of ["/portal", `/portal/c/${A.slug}`, `/portal/c/${B.slug}`]) {
      expect(await load(me.id, next), next).toMatchObject({ firstName: "Lucía", lastName: "Google", documentId: "", phone: "" });
    }
  });

  it("[CF6D-PORT5] los valores propios ganan, campo por campo; la fecha de nacimiento sale solo de la cuenta", async () => {
    const me = await account();
    await linked(A, me.id, { firstName: "Lucía", lastName: "Fernández", documentId: "35567891", phone: "+5491150234417" });
    await db.patientUserProfile.create({
      data: { userId: me.id, firstName: "Lu", documentId: "40111222", dateOfBirth: new Date("1990-05-04T00:00:00.000Z") },
    });
    const profile = await db.patientUserProfile.findUniqueOrThrow({ where: { userId: me.id } });
    const v = await load(me.id, "/portal", profile);
    expect(v.firstName).toBe("Lu"); // propio
    expect(v.documentId).toBe("40111222"); // propio
    expect(v.dateOfBirth).toBe("1990-05-04"); // propio (de la ficha, nunca)
    expect(v.expectedUpdatedAt).toBe(profile.updatedAt.toISOString());
    // Lo que la cuenta no tiene sale de la ficha vinculada (no de Google).
    expect(v.lastName).toBe("Fernández");
    expect(v.phone).toBe("11 5023-4417");
  });
});
