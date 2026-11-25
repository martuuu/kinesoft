/**
 * [IMP-UNQ] BC1 · W2 · contacto no único y DNI normalizado en los consumidores (C-IMP8, C-IMP1, D-IMP-2; diseño
 * `wip-20/bc-design-imp.md` §A «Consumidores del único email/phone» 2-4 y §C).
 *
 * Con M30 los únicos `(tenantId, email)` y `(tenantId, phone)` de Patient ya no existen (decisión 3 de Martin, 10-nov:
 * familias que comparten celular o mail). Lo que tiene que pasar en el código:
 *   [IMP-UNQ1] Turnero: la ficha NUEVA conserva el email y el teléfono aunque otra ficha ya los use (antes se creaba sin
 *              ellos y el contacto iba al snapshot del turno con la nota «¿familiar?»).
 *   [IMP-UNQ2] Pedido del portal: aprobar un teléfono o un email que ya usa otra ficha se aplica (antes «Ese teléfono ya
 *              está en otra ficha del consultorio.» y el pedido quedaba PENDING).
 *   [IMP-UNQ3] Auto-vínculo (PD-15): con dos fichas del MISMO email exacto en el consultorio sigue siendo `ambiguous`
 *              (ninguna se vincula) y el link del portal no nombra una ficha (`patientId: null`). Antes de M30 este caso
 *              solo existía con mayúsculas distintas.
 *   [IMP-UNQ4] Prefill del turnero (`take: 2`): con dos fichas del mismo email no precarga ninguna; la vinculada a la
 *              cuenta gana igual.
 *   [IMP-UNQ5] D-IMP-2: el DNI del turnero que coincide (normalizado, `patient_dni_norm`) con un «Import deshecho» lo
 *              REACTIVA y el turno va a esa ficha (sin duplicar: el único crudo del DNI lo impediría igual). Un archivado
 *              a mano NO se reactiva (decisión del consultorio; como hoy, el turno va a esa ficha). Una ficha viva con el
 *              mismo DNI normalizado gana sobre el archivado.
 *   [IMP-UNQ6] Filtros nuevos del directorio: `?dni=falta`, `?asignado=comun`, `?origen=importados` (y combinados con
 *              Archivados), con el actor real (`listPatients`, `runWithRls`).
 *
 * Símbolos REALES contra Postgres; corre en los 3 roles (`test:integration` = kinesoft_app con RLS, `:owner` =
 * BYPASSRLS como prod, `:service`). Se mockea solo lo externo: rate limit, sesión (`asUser`), cookies y `next/cache`
 * (integration-setup). Datos sintéticos.
 */
import { vi, describe, it, expect, beforeAll, afterAll } from "vitest";

vi.mock("@/lib/rate-limit", () => ({
  rateLimit: async () => ({ ok: true, remaining: 99, retryAfterMs: 0 }),
}));

import { randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import {
  findPatientByEmailForPrefill,
  resolvePublicPatient,
  PUBLIC_IMPORT_REACTIVATED_NOTE,
  type PublicPatientInput,
} from "@/lib/public-booking-internal";
import { decidePatientPortalRequest } from "@/lib/patient-portal-requests";
import { linkPortalPatientsOnSignIn } from "@/lib/portal-link-internal";
import { resolvePortalLinkTarget } from "@/lib/portal-auth-internal";
import { listPatients } from "@/lib/patients";
import type { ListPatientsOptions } from "@/lib/patients-types";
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

const rnd = (n: number) => Math.floor(Math.random() * 10 ** n).toString().padStart(n, "0");

describe.skipIf(!RUN)("[IMP-UNQ] contacto no único y DNI normalizado (C-IMP8, C-IMP1, D-IMP-2)", () => {
  let db: PrismaClient;
  let A: EphemeralTenant;
  /** Consultorio solo para los filtros del directorio (conteos exactos, sin las fichas de los otros casos). */
  let L: EphemeralTenant;
  const profiles: string[] = [];

  beforeAll(async () => {
    db = ownerClient();
    A = await createEphemeralTenant(db);
    L = await createEphemeralTenant(db);
  });

  afterAll(async () => {
    for (const t of [A, L]) await t?.cleanup();
    if (profiles.length) await db?.userProfile.deleteMany({ where: { id: { in: profiles } } });
    await db?.$disconnect();
  });

  const fresh = (tag: string) => `${tag}-${uniqueSuffix()}@test.local`;
  /** UserProfile de una identidad de paciente (sin Membership). */
  const patientProfile = async (email: string) => {
    const id = `test-imp-unq-${uniqueSuffix()}`;
    await db.userProfile.create({ data: { id, email } });
    profiles.push(id);
    return id;
  };

  const turneroInput = (patch: Partial<PublicPatientInput>): PublicPatientInput => ({
    firstName: "Hijo",
    lastName: "Familia",
    email: fresh("turnero"),
    phone: `11${rnd(8)}`,
    documentId: `4${rnd(7)}`,
    dateOfBirth: null,
    ...patch,
  });

  /** Lote de import ya cerrado (el único parcial admite uno ABIERTO por consultorio: estos no lo son). */
  async function importBatch(t: EphemeralTenant, status: "COMMITTED" | "UNDONE" = "UNDONE") {
    const id = randomUUID();
    await db.patientImportBatch.create({
      data: {
        id,
        tenantId: t.tenantId,
        status,
        source: "drapp",
        fileKind: "csv",
        fileSha256: "0".repeat(64),
        rowCount: 1,
        createdById: t.userId,
        purgeAfter: new Date(Date.now() + 7 * 86_400_000),
      },
    });
    return id;
  }

  /** Paciente creado por un import (con lote y origen externo); archivado por «Deshacer» si `undone`. */
  async function importedPatient(
    t: EphemeralTenant,
    batchId: string,
    o: { documentId?: string | null; undone?: boolean; common?: boolean; firstName?: string; lastName?: string } = {},
  ) {
    const s = uniqueSuffix();
    const p = await db.patient.create({
      data: {
        tenantId: t.tenantId,
        firstName: o.firstName ?? "Importado",
        lastName: o.lastName ?? `Drapp ${s}`,
        documentId: o.documentId === undefined ? `3${rnd(7)}` : o.documentId,
        importBatchId: batchId,
        externalSource: "drapp",
        externalId: `ext-${s}`,
        assignedPractitionerId: o.common ? null : t.practitionerId,
        autoAssignOnFirstBooking: o.common === true,
        ...(o.undone ? { archivedAt: new Date(), archivedReason: "import_undo" } : {}),
      },
      select: { id: true },
    });
    return p.id;
  }

  // ─────────────────────────────── [IMP-UNQ1] turnero ───────────────────────────────

  it("[IMP-UNQ1] turnero: la ficha nueva conserva el email y el teléfono que ya usa otra ficha (familia)", async () => {
    const email = fresh("familia");
    const phone = `11${rnd(8)}`;
    const mama = await addPatient(db, A, { firstName: "Mamá", email, phone });
    const r = await resolvePublicPatient(A.tenantId, turneroInput({ email, phone }), {
      practitionerId: A.practitionerId,
    });
    expect(r.created).toBe(true);
    expect(r.patientId).not.toBe(mama);
    // Nada al snapshot del turno ni a la nota: el contacto quedó en la ficha.
    expect(r.contactSnapshot).toBeNull();
    expect(r.reviewNotes).toEqual([]);
    expect(r.contactMismatch).toBe(false);
    const hijo = await db.patient.findUniqueOrThrow({ where: { id: r.patientId } });
    expect(hijo.email).toBe(email);
    expect(hijo.phone).toBe(phone);
    expect(hijo.assignedPractitionerId).toBe(A.practitionerId);
    // La ficha de la mamá no se toca.
    const m = await db.patient.findUniqueOrThrow({ where: { id: mama } });
    expect([m.email, m.phone]).toEqual([email, phone]);
  });

  // ─────────────────────────────── [IMP-UNQ2] pedido del portal ───────────────────────────────

  it("[IMP-UNQ2] pedido del portal con teléfono y email que ya usa otra ficha → se aprueba y se aplica", async () => {
    asUser(A.userId);
    const sharedPhone = `11${rnd(8)}`;
    const sharedEmail = fresh("compartido");
    const otra = await addPatient(db, A, { phone: sharedPhone, email: sharedEmail });
    const userId = await patientProfile(fresh("portal"));
    const patientId = await addPatient(db, A, { phone: "1100002222" });
    await db.patient.update({ where: { id: patientId }, data: { userId } });
    const req = await db.patientChangeRequest.create({
      data: {
        tenantId: A.tenantId,
        patientId,
        // Mayúsculas en el email: se guarda normalizado (como `updatePatient`) y es el MISMO que el de la otra ficha.
        changes: { phone: sharedPhone, email: sharedEmail.toUpperCase() } as object,
        requestedByUserId: userId,
      },
    });
    const r = await decidePatientPortalRequest({
      id: req.id,
      expectedUpdatedAt: req.updatedAt.toISOString(),
      decision: "APPROVE",
    });
    expect(r).toEqual({ ok: true, data: { unpaidCopagoBookings: 0 } });
    const p = await db.patient.findUniqueOrThrow({ where: { id: patientId } });
    expect(p.phone).toBe(`+549${sharedPhone}`); // GA WA2 TEL-S1: el pedido se aplica en E.164
    expect(p.email).toBe(sharedEmail);
    expect((await db.patientChangeRequest.findUniqueOrThrow({ where: { id: req.id } })).status).toBe("APPROVED");
    const o = await db.patient.findUniqueOrThrow({ where: { id: otra } });
    expect([o.phone, o.email]).toEqual([sharedPhone, sharedEmail]);
  });

  // ─────────────────────────────── [IMP-UNQ3] auto-vínculo ───────────────────────────────

  it("[IMP-UNQ3] auto-vínculo con dos fichas del MISMO email exacto → `ambiguous`, ninguna se vincula; el link no nombra ficha", async () => {
    const to = fresh("link-familia");
    const p1 = await addPatient(db, A, { email: to });
    const p2 = await addPatient(db, A, { email: to }); // antes de M30: P2002 de Patient_tenantId_email_key
    const uid = await patientProfile(to);
    const user = { id: uid, email: to, emailVerified: true };
    expect(await linkPortalPatientsOnSignIn(user, `/portal/c/${A.slug}`)).toEqual(["ambiguous"]);
    expect(await linkPortalPatientsOnSignIn(user, "/portal")).toEqual(["ambiguous"]);
    expect(await db.patient.count({ where: { id: { in: [p1, p2] }, userId: { not: null } } })).toBe(0);
    expect(await db.patientTenantLink.count({ where: { patientId: { in: [p1, p2] } } })).toBe(0);

    const target = await resolvePortalLinkTarget(to, A.slug);
    expect(target.kind).toBe("send");
    if (target.kind === "send") {
      expect(target.slug).toBe(A.slug);
      expect(target.patientId).toBeNull();
    }
  });

  // ─────────────────────────────── [IMP-UNQ4] prefill ───────────────────────────────

  it("[IMP-UNQ4] prefill del turnero con email compartido → sin precarga; la ficha vinculada a la cuenta gana", async () => {
    const to = fresh("prefill-familia");
    await addPatient(db, A, { email: to, firstName: "Mamá" });
    const hijo = await addPatient(db, A, { email: to, firstName: "Hijo" });
    expect(await findPatientByEmailForPrefill(to, { tenantId: A.tenantId })).toBeNull();
    const uid = await patientProfile(to);
    expect(await findPatientByEmailForPrefill(to, { tenantId: A.tenantId, userId: uid })).toBeNull();
    await db.patient.update({ where: { id: hijo }, data: { userId: uid } });
    expect((await findPatientByEmailForPrefill(to, { tenantId: A.tenantId, userId: uid }))?.firstName).toBe("Hijo");
  });

  // ─────────────────────────────── [IMP-UNQ5] D-IMP-2 ───────────────────────────────

  it("[IMP-UNQ5] DNI del turnero sobre un «Import deshecho» (con puntos) → lo reactiva y el turno va a esa ficha", async () => {
    const batch = await importBatch(A);
    const dni = `3${rnd(7)}`;
    const id = await importedPatient(A, batch, { documentId: dni, undone: true, common: true });
    const before = await db.patient.findUniqueOrThrow({ where: { id } });
    const total = await db.patient.count({ where: { tenantId: A.tenantId } });

    const dotted = `${dni.slice(0, 2)}.${dni.slice(2, 5)}.${dni.slice(5)}`;
    const r = await resolvePublicPatient(
      A.tenantId,
      turneroInput({ documentId: dotted, firstName: before.firstName, lastName: before.lastName }),
      { practitionerId: A.practitionerId },
    );
    expect(r.patientId).toBe(id);
    expect(r.created).toBe(false);
    expect(r.claimable).toBe(false); // la creó el import, no el turnero
    expect(r.reviewNotes).toContain(PUBLIC_IMPORT_REACTIVATED_NOTE);
    const after = await db.patient.findUniqueOrThrow({ where: { id } });
    expect(after.archivedAt).toBeNull();
    expect(after.archivedReason).toBeNull();
    // Reactivar no reescribe el origen ni la marca de auto-asignación (la consume el primer turno, trigger de M30).
    expect(after.importBatchId).toBe(batch);
    expect(after.autoAssignOnFirstBooking).toBe(true);
    expect(after.updatedAt.getTime()).toBeGreaterThan(before.updatedAt.getTime());
    expect(await db.patient.count({ where: { tenantId: A.tenantId } })).toBe(total);
    const audit = await db.auditEvent.findMany({
      where: { tenantId: A.tenantId, entityId: id, action: "patient.import.reactivate" },
    });
    expect(audit).toHaveLength(1);
    expect(audit[0].payload).toEqual({ via: "turnero" });
  });

  it("[IMP-UNQ5] un archivado A MANO con ese DNI no se reactiva (como hoy, el turno va a esa ficha)", async () => {
    const dni = `3${rnd(7)}`;
    const id = await addPatient(db, A, { documentId: dni });
    await db.patient.update({ where: { id }, data: { archivedAt: new Date() } });
    const r = await resolvePublicPatient(A.tenantId, turneroInput({ documentId: dni }), {
      practitionerId: A.practitionerId,
    });
    expect(r.patientId).toBe(id);
    expect(r.created).toBe(false);
    expect((await db.patient.findUniqueOrThrow({ where: { id } })).archivedAt).not.toBeNull();
    expect(await db.auditEvent.count({ where: { entityId: id, action: "patient.import.reactivate" } })).toBe(0);
  });

  it("[IMP-UNQ5] una ficha VIVA con el mismo DNI normalizado gana sobre el «Import deshecho» (que queda archivado)", async () => {
    const batch = await importBatch(A);
    const dni = `3${rnd(7)}`;
    const undone = await importedPatient(A, batch, { documentId: dni, undone: true });
    // Mismo DNI normalizado, otro crudo: el único crudo no choca y el normalizado ignora archivados.
    const live = await addPatient(db, A, { documentId: `${dni.slice(0, 2)}.${dni.slice(2)}` });
    const r = await resolvePublicPatient(A.tenantId, turneroInput({ documentId: dni }), {
      practitionerId: A.practitionerId,
    });
    expect(r.patientId).toBe(live);
    expect((await db.patient.findUniqueOrThrow({ where: { id: undone } })).archivedAt).not.toBeNull();
  });

  // ─────────────────────────────── [IMP-UNQ6] filtros del directorio ───────────────────────────────

  it("[IMP-UNQ6] filtros `dni=falta`, `asignado=comun`, `origen=importados` (solos, combinados y con Archivados)", async () => {
    const batch = await importBatch(L, "COMMITTED");
    const sinDni = await addPatient(db, L, { lastName: "Sin DNI" });
    await db.patient.update({ where: { id: sinDni }, data: { documentId: null } });
    const comun = await addPatient(db, L, { lastName: "Común", assignedPractitionerId: null });
    const importado = await importedPatient(L, batch, { documentId: null, common: true, lastName: "Importado" });
    const importadoConDni = await importedPatient(L, batch, { lastName: "Importado DNI" });
    const normal = await addPatient(db, L, { lastName: "Normal" });
    const deshecho = await importedPatient(L, batch, { undone: true, documentId: null, lastName: "Deshecho" });

    const ids = async (opts: ListPatientsOptions) => (await listPatients(opts)).rows.map((r) => r.id).sort();
    const sorted = (...xs: string[]) => [...xs].sort();

    asUser(L.userId);
    expect(await ids({})).toEqual(sorted(sinDni, comun, importado, importadoConDni, normal));
    expect(await ids({ missingDni: true })).toEqual(sorted(sinDni, importado));
    expect(await ids({ commonOnly: true })).toEqual(sorted(comun, importado));
    expect(await ids({ importedOnly: true })).toEqual(sorted(importado, importadoConDni));
    expect(await ids({ missingDni: true, commonOnly: true, importedOnly: true })).toEqual([importado]);
    expect(await ids({ importedOnly: true, q: "Importado DNI" })).toEqual([importadoConDni]);
    expect(await ids({ filter: "archived", importedOnly: true, missingDni: true })).toEqual([deshecho]);

    // La fila dice si vino de un import (chip de IMP-UI3).
    const rows = (await listPatients({})).rows;
    expect(rows.find((r) => r.id === importado)?.imported).toBe(true);
    expect(rows.find((r) => r.id === normal)?.imported).toBe(false);

    // Un profesional sin acceso a esas fichas (filas basic): los tres filtros miran lo que la fila basic muestra
    // (DNI, a cargo, origen), así que filtran igual (no son filtros enmascarados como edad u obra social).
    const pro = await addPractitioner(db, L, "PRACTITIONER");
    asUser(pro.userId);
    expect(await ids({ missingDni: true })).toEqual(sorted(sinDni, importado));
    expect(await ids({ commonOnly: true })).toEqual(sorted(comun, importado));
    expect(await ids({ importedOnly: true })).toEqual(sorted(importado, importadoConDni));
  });
});
