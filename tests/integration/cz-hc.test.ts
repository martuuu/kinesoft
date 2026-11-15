/**
 * CZ (cierre del Bloque C) · sesión CZ-HC (W1). W3-REV-6 y ZB-21, lado server. Corre en `test:integration`
 * (kinesoft_app, RLS), `:owner` (BYPASSRLS = prod) y `:service`. Se llaman las actions REALES (`getPatientClinicalSummary`,
 * `getPatientClinicalHome`, `getPatientPlans`, `getPlanDetail`, `listOpenSessions`); solo se mockea la sesión/cookie
 * (harness de la matriz HCR) y se instrumenta `@/lib/db` para contar sentencias.
 *
 * Contrato (brief §35.4, nota (c), literal):
 *   - «`hasHiddenHistory: boolean` en el resumen de la HC: un `EXISTS` de raíces vivas no visibles en la misma
 *     sentencia, según `wip-20/bc2-handoffs.md:1377-1384`. Da `false` sin `scope.canRead`.»
 *   - «`pendingConfirmation: boolean` en `PlanSessionDTO` y en `OpenSessionRow`: sesión con autor clínico suplente y sin
 *     confirmar. Solo es `true` para quien puede confirmar (el equipo del plan, C-HCR6).»
 *   - «+0 sentencias en los dos casos. Tests `[CZ-HC*]` con centinelas: el aviso no dice quién ni qué.»
 *
 *   [CZ-HC1] matriz × resumen: todo lector con HC ajena viva recibe `true`; el payload sin centinelas ajenos ni el id
 *            del autor ajeno; los no lectores (Titular sin agenda, Secretaria, Facturación, soporte) no reciben resumen.
 *   [CZ-HC2] casos `false`: paciente sin fichas, solo lo mío, raíz ajena ANULADA, raíz ajena con grant NOTE hacia mí; y la
 *            fila sale aunque no haya raíces visibles (el caso del aviso).
 *   [CZ-HC3] +0: el resumen cuesta lo mismo con y sin historia oculta, y lo mismo para quien no la puede pedir.
 *   [CZ-HC4] tarjeta del plan: S2 (suplente sin confirmar) `true` solo para el equipo (responsable, grant PLAN); falso
 *            para el atajo (solo lee), el suplente, el Titular y los demás; S1/S3 nunca; sin el id del suplente.
 *   [CZ-HC5] la sesión cargada por un miembro del EQUIPO (grant PLAN) sin confirmar NO es «de suplente».
 *   [CZ-HC6] +0 en el plan: sin candidatas, `pendingConfirmationSessionIdsInTx` no consulta nada.
 *   [CZ-HC7] Seguimiento: la fila de la sesión del suplente lleva `pendingConfirmation` solo para el equipo; al
 *            confirmar se apaga; la lista cuesta lo mismo con y sin la marca (+0).
 */
import { vi, describe, it, expect, beforeAll, afterAll } from "vitest";

vi.mock("@/lib/db", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/db")>();
  const { installQueryCounter } = await import("@/tests/helpers/query-counter");
  return { ...actual, ...installQueryCounter() };
});

import { randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { getPatientClinicalHome, getPatientClinicalSummary } from "@/lib/clinical-notes-read";
import { getPatientPlans, getPlanDetail } from "@/lib/plans-read";
import { listOpenSessions } from "@/lib/sessions";
import { confirmSessionClinical } from "@/lib/clinical-grants";
import { loadClinicalScope } from "@/lib/clinical-visibility-internal";
import { loadPlansInTx, pendingConfirmationSessionIdsInTx } from "@/lib/plans-read-internal";
import { getActor } from "@/lib/session";
import { runWithRls } from "@/lib/rls";
import { __setHcrBookingDataAccessForTests } from "@/lib/visibility";
import { measure } from "@/tests/helpers/query-counter";
import { addPatient, ownerClient, sweepOrphanTestTenants } from "@/tests/helpers/tenant-factory";
import { HCR_ACTORS, createHcrMatrix, hcrLeaked, type HcrActor, type HcrMatrix } from "@/tests/integration/hcr-matrix-harness";
import type { PlanDTO } from "@/lib/plans-read-types";

const RUN = process.env.INTEGRATION === "1";
/** Sin `clinical.read` (o soporte): el gate de la HC no les da resumen (C-HCR10). */
const NO_READ: readonly HcrActor[] = ["ownerNoAgenda", "secretary", "billing", "support"];
/** Equipo del plan P (responsable = author, grant PLAN = planTeam): los únicos que confirman (C-HCR6). */
const PLAN_P_TEAM: readonly HcrActor[] = ["author", "planTeam"];

describe.skipIf(!RUN)("CZ-HC · aviso de HC ajena y «Pendiente de confirmar» (W3-REV-6, ZB-21)", () => {
  let db: PrismaClient;
  let m: HcrMatrix;

  /** Raíz viva de `who` sobre `patientId` (owner: fixture, nunca la app). */
  async function note(who: HcrActor, patientId: string, body: string): Promise<string> {
    const a = m.actors[who];
    const n = await db.clinicalNote.create({
      data: {
        tenantId: m.tenantId,
        patientId,
        body,
        occurredAt: new Date(Date.now() - 3_600_000),
        authorUserId: a.userId,
        authorPractitionerId: m.pid(who),
        authorName: `Kine ${who}`,
        idempotencyKey: randomUUID(),
      },
      select: { id: true },
    });
    return n.id;
  }

  /**
   * Paciente nuevo de la matriz, a cargo de `assigned` por defecto. Ojo: los DATOS los abren solo el a cargo y quien ve
   * todo (Titular, co-titular); el autor de la matriz no, así que para «solo lo mío» el paciente va a cargo del autor y
   * el que «no la ve» es el Titular (ve todos los datos, nunca HC ajena: decisión 7).
   */
  const freshPatient = (lastName: string, assigned: HcrActor = "assigned") =>
    addPatient(db, m.tenant, { assignedPractitionerId: m.pid(assigned), firstName: "Paciente", lastName });

  beforeAll(async () => {
    db = ownerClient();
    await sweepOrphanTestTenants(db);
    m = await createHcrMatrix(db);
    // Igual que R-SES: la matriz se mide con la ampliación por turno prendida (constante de K-VIS).
    __setHcrBookingDataAccessForTests(true);
  });

  afterAll(async () => {
    __setHcrBookingDataAccessForTests(null);
    await m?.cleanup();
  });

  // ─── hasHiddenHistory ─────────────────────────────────────────────────────────────────────────────────────────────

  it("[CZ-HC1] matriz: todo lector con HC ajena viva recibe `true`, sin centinelas ni el id del autor ajeno", async () => {
    const readers: HcrActor[] = [];
    for (const a of HCR_ACTORS) {
      await m.asActor(a);
      const s = await getPatientClinicalSummary(m.patientId);
      if (NO_READ.includes(a)) {
        expect(s, a).toBeNull();
        continue;
      }
      if (s === null) continue; // sin DATOS del paciente: el gate corta antes (no es este contrato)
      readers.push(a);
      // En la matriz cada lector tiene algo vivo que no ve (R1/R2 del autor o la raíz del que se fue).
      expect(s.hasHiddenHistory, a).toBe(true);
      expect(typeof s.hasHiddenHistory).toBe("boolean");
      const json = JSON.stringify(s);
      expect(hcrLeaked(a, json), a).toEqual([]);
      // El aviso no dice de quién: ni el id del profesional que se fue (salvo para el custodio, que ve esa raíz como
      // «última»), ni (para quien no lo ve) el del autor.
      if (a !== "custodian") expect(json, a).not.toContain(m.departed.practitionerId);
      if (!["author", "shortcut", "recordGrantee"].includes(a)) expect(json, a).not.toContain(m.pid("author"));
    }
    // Anti-false-green: la matriz de verdad pasó por el aviso (no se saltearon todos por el gate).
    // (El suplente no figura: sin datos del paciente de la matriz, el gate le corta antes.)
    expect(readers).toEqual(expect.arrayContaining(["author", "assigned", "custodian", "recordGrantee", "owner", "planTeam"]));
  });

  it("[CZ-HC1] la tx 3 del perfil (getPatientClinicalHome) trae el mismo booleano", async () => {
    await m.asActor("assigned");
    const home = await getPatientClinicalHome(m.patientId);
    expect(home?.summary).toEqual({ latest: null, liveCount: 0, hasHiddenHistory: true });
    expect(hcrLeaked("assigned", JSON.stringify(home))).toEqual([]);
  });

  it("[CZ-HC2] `false`: sin fichas, solo lo mío, raíz ajena anulada, raíz ajena con grant NOTE hacia mí", async () => {
    // Sin fichas.
    const empty = await freshPatient("CZ vacío");
    await m.asActor("assigned");
    expect(await getPatientClinicalSummary(empty)).toEqual({ latest: null, liveCount: 0, hasHiddenHistory: false });

    // Solo lo mío: el autor lo ve todo → false; el Titular (datos sí, HC ajena no) → true, con la fila aunque no vea
    // ninguna raíz.
    const mine = await freshPatient("CZ solo mío", "author");
    const root = await note("author", mine, "CZ-HC-SENTINEL-mine");
    await m.asActor("author");
    const own = await getPatientClinicalSummary(mine);
    expect(own).toMatchObject({ liveCount: 1, hasHiddenHistory: false });
    expect(own?.latest?.id).toBe(root);
    await m.asActor("owner");
    const other = await getPatientClinicalSummary(mine);
    expect(other).toEqual({ latest: null, liveCount: 0, hasHiddenHistory: true });
    expect(JSON.stringify(other)).not.toContain("CZ-HC-SENTINEL-mine");
    expect(JSON.stringify(other)).not.toContain(m.pid("author"));

    // Grant NOTE de esa raíz hacia el Titular: ya la ve → false.
    await db.clinicalAccessGrant.create({
      data: {
        tenantId: m.tenantId,
        patientId: mine,
        scope: "NOTE",
        authorPractitionerId: m.pid("author"),
        granteePractitionerId: m.pid("owner"),
        noteId: root,
        source: "MANUAL",
        createdByUserId: m.actors.author.userId,
      },
    });
    await m.asActor("owner");
    expect(await getPatientClinicalSummary(mine)).toMatchObject({ liveCount: 1, hasHiddenHistory: false });

    // Anulada: deja de contar (no es historia viva; el aviso es de lo que se podría pedir). El co-titular, sin grant, ya
    // no tiene nada que pedir.
    await db.clinicalNote.update({
      where: { id: root },
      data: { voidedAt: new Date(), voidedByUserId: m.actors.author.userId, voidReason: "CZ-HC anulada" },
    });
    await m.asActor("coOwner");
    expect(await getPatientClinicalSummary(mine)).toEqual({ latest: null, liveCount: 0, hasHiddenHistory: false });
  });

  it("[CZ-HC3] +0 sentencias: con y sin historia oculta cuesta lo mismo (con y sin «última» visible)", async () => {
    // Sin «última» visible: el a cargo, sobre el paciente de la matriz (oculta) y sobre uno vacío.
    const empty = await freshPatient("CZ vacío 2");
    await m.asActor("assigned");
    const hidden = await measure(() => getPatientClinicalSummary(m.patientId));
    const none = await measure(() => getPatientClinicalSummary(empty));
    expect(hidden.result?.hasHiddenHistory).toBe(true);
    expect(none.result?.hasHiddenHistory).toBe(false);
    expect(hidden.m.statements).toBe(none.m.statements);
    // Con «última» visible: mismo paciente y mismo lector, antes y después de que aparezca una raíz ajena (más vieja, así
    // la «última» no cambia y el DTO de la ficha cuesta lo mismo). Solo cambia el booleano.
    const own = await freshPatient("CZ solo mío 2", "author");
    const ownRoot = await note("author", own, "CZ-HC-SENTINEL-own2");
    await m.asActor("author");
    const withoutHidden = await measure(() => getPatientClinicalSummary(own));
    const foreign = await db.clinicalNote.create({
      data: {
        tenantId: m.tenantId,
        patientId: own,
        body: "CZ-HC-SENTINEL-foreign",
        occurredAt: new Date(Date.now() - 7_200_000),
        authorUserId: m.actors.assigned.userId,
        authorPractitionerId: m.pid("assigned"),
        authorName: "Kine assigned",
        idempotencyKey: randomUUID(),
      },
      select: { id: true },
    });
    const withHidden = await measure(() => getPatientClinicalSummary(own));
    expect(withoutHidden.result).toMatchObject({ liveCount: 1, hasHiddenHistory: false });
    expect(withHidden.result).toMatchObject({ liveCount: 1, hasHiddenHistory: true });
    expect(withHidden.result?.latest?.id).toBe(ownRoot);
    expect(JSON.stringify(withHidden.result)).not.toContain("CZ-HC-SENTINEL-foreign");
    expect(JSON.stringify(withHidden.result)).not.toContain(foreign.id);
    expect(withHidden.m.statements).toBe(withoutHidden.m.statements);
  });

  // ─── PlanSessionDTO.pendingConfirmation ───────────────────────────────────────────────────────────────────────────

  const pendingOf = (plans: PlanDTO[] | null, programId: string) => {
    const p = plans?.find((x) => x.id === programId);
    return p ? Object.fromEntries(p.sessions.map((s) => [s.id, s.pendingConfirmation])) : null;
  };

  it("[CZ-HC4] tarjeta del plan: S2 «de suplente para confirmar» solo para el equipo; nunca dice quién", async () => {
    const { s1, s2, s3 } = m.sessions;
    for (const a of HCR_ACTORS) {
      await m.asActor(a);
      const r = await m.withSharedView(a === "sharedView", () => getPatientPlans({ patientId: m.patientId }));
      const plans = r.ok ? r.data : null;
      const map = pendingOf(plans, m.programs.p);
      if (map === null) continue; // no lee el plan P (o no lo ve en la lista): nada que marcar
      for (const v of Object.values(map)) expect(typeof v, a).toBe("boolean");
      expect(map[s1], a).toBe(false);
      expect(map[s3], a).toBe(false); // confirmada
      expect(map[s2], a).toBe(PLAN_P_TEAM.includes(a));
      // Sin quién: el id del suplente no viaja en la tarjeta (las sesiones no proyectan profesional ni autor).
      expect(JSON.stringify(plans), a).not.toContain(m.pid("substitute"));
    }
    // Anti-false-green: el equipo de verdad leyó el plan.
    await m.asActor("planTeam");
    const team = await getPatientPlans({ patientId: m.patientId });
    expect(team.ok && pendingOf(team.data, m.programs.p)?.[s2]).toBe(true);
    // El detalle del plan (editor / tarjeta expandida) da lo mismo.
    await m.asActor("author");
    const d = await getPlanDetail({ programId: m.programs.p });
    expect(d.ok && d.data.sessions.find((s) => s.id === s2)?.pendingConfirmation).toBe(true);
    await m.asActor("shortcut"); // AUTHOR del responsable: lee, no confirma
    const ds = await getPlanDetail({ programId: m.programs.p });
    expect(ds.ok && ds.data.sessions.find((s) => s.id === s2)?.pendingConfirmation).toBe(false);
  });

  it("[CZ-HC5] lo que cargó un miembro del EQUIPO (grant PLAN) sin confirmar no es «de suplente»", async () => {
    const s = await db.session.create({
      data: {
        programId: m.programs.p,
        practitionerId: m.pid("planTeam"),
        index: 40,
        scheduledFor: new Date("2026-11-01T13:00:00Z"),
        completedAt: new Date("2026-11-01T13:00:00Z"),
        notes: "CZ-HC-SENTINEL-team",
        clinicalAuthorPractitionerId: m.pid("planTeam"),
        clinicalAuthorUserId: m.actors.planTeam.userId,
        clinicalAuthoredAt: new Date(),
      },
      select: { id: true },
    });
    try {
      // El responsable la tiene como candidata en memoria (autor ≠ yo ≠ responsable): la sentencia dice que es del equipo.
      await m.asActor("author");
      const r = await getPatientPlans({ patientId: m.patientId });
      expect(r.ok && pendingOf(r.data, m.programs.p)?.[s.id]).toBe(false);
      expect(r.ok && pendingOf(r.data, m.programs.p)?.[m.sessions.s2]).toBe(true);
    } finally {
      await db.session.delete({ where: { id: s.id } });
    }
  });

  it("[CZ-HC6] +0 en el plan: sin candidatas no hay sentencia; con la del suplente, una sola", async () => {
    for (const [a, expected] of [
      ["owner", 0],
      ["shortcut", 0],
      ["substitute", 0],
      ["author", 1],
    ] as const) {
      await m.asActor(a);
      const actor = await getActor();
      const n = await runWithRls(m.tenantId, async (tx) => {
        const scope = await loadClinicalScope(tx, actor, [m.patientId]);
        const plans = await loadPlansInTx(tx, m.tenantId, { patientId: m.patientId });
        const { m: mm } = await measure(() => pendingConfirmationSessionIdsInTx(tx, m.tenantId, scope, plans));
        return mm.statements;
      });
      expect(n, a).toBe(expected);
    }
  });

  // ─── OpenSessionRow.pendingConfirmation (Seguimiento) ────────────────────────────────────────────────────────────

  it("[CZ-HC7] Seguimiento: la fila del suplente lleva la marca solo para el equipo; confirmada, se apaga; +0", async () => {
    // Sesión del suplente realizada ayer (bucket «Realizadas», 14 días), sin confirmar.
    const yesterday = new Date(Date.now() - 86_400_000);
    const s = await db.session.create({
      data: {
        programId: m.programs.p,
        practitionerId: m.pid("substitute"),
        index: 41,
        scheduledFor: yesterday,
        completedAt: yesterday,
        notes: "CZ-HC-SENTINEL-seg",
        clinicalAuthorPractitionerId: m.pid("substitute"),
        clinicalAuthorUserId: m.actors.substitute.userId,
        clinicalAuthoredAt: yesterday,
      },
      select: { id: true },
    });
    try {
      const rowFor = async (a: HcrActor) => {
        await m.asActor(a);
        const b = await m.withSharedView(a === "sharedView", () => listOpenSessions());
        return { row: b.recent.rows.find((r) => r.id === s.id) ?? null, json: JSON.stringify(b) };
      };
      const listed: HcrActor[] = [];
      for (const a of HCR_ACTORS) {
        const { row, json } = await rowFor(a);
        expect(json, a).not.toContain("CZ-HC-SENTINEL-seg");
        if (!row) continue;
        listed.push(a);
        expect(row.pendingConfirmation, a).toBe(PLAN_P_TEAM.includes(a));
      }
      // Anti-false-green: el equipo y al menos un lector de afuera del equipo listaron la fila (el suplente no: sin datos
      // del paciente, Seguimiento no lista sus filas).
      expect(listed).toEqual(expect.arrayContaining(["author", "planTeam", "owner", "assigned"]));

      await m.asActor("planTeam");
      const before = await measure(() => listOpenSessions());
      expect(before.result.recent.rows.find((r) => r.id === s.id)?.pendingConfirmation).toBe(true);

      // Confirma el responsable (la action real) → la marca se apaga para todos.
      await m.asActor("author");
      const c = await confirmSessionClinical({ sessionId: s.id });
      expect(c.ok).toBe(true);
      expect((await rowFor("author")).row?.pendingConfirmation).toBe(false);
      expect((await rowFor("planTeam")).row?.pendingConfirmation).toBe(false);

      await m.asActor("planTeam");
      const after = await measure(() => listOpenSessions());
      expect(after.m.statements).toBe(before.m.statements);
    } finally {
      await db.session.delete({ where: { id: s.id } });
    }
  });
});
