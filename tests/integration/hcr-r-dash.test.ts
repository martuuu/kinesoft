/**
 * BC2 · HC por registro (M32, ADR-046) · sesión R-DASH (W2). Inicio («Pacientes recientes») y el directorio de
 * pacientes, sin contenido clínico ajeno, con la matriz de 15 actores (`tests/integration/hcr-matrix-harness.ts`).
 * Lecturas de bc-design-hcr §0.1: R39 (`lib/dashboard.ts`, condición del caso en «Recientes») y R40
 * (`lib/patients-list-internal.ts`: `Patient.notes`, filtro por diagnóstico; el título del plan es operativo, D-HCR-5).
 * Corre en `test:integration` (kinesoft_app, RLS), `:owner` (BYPASSRLS = prod) y `:service`.
 *
 * Se llaman las lecturas REALES (`getDashboardPageData`, la que usa la página; `listPatients`, la action del
 * directorio; `listPatientsDirectory(…, "all")`, la vía del CSV). Solo se mockean la sesión y la cookie de soporte
 * (`m.asActor`). La ampliación por turno (`HCR_BOOKING_DATA_ACCESS`) se prende acá para que el autor (que tiene un
 * turno con el paciente, no lo tiene a cargo) llegue a `full` de DATOS: es lo que la matriz espera al cerrar W2.
 *
 *   [HCR-R-DASH1] Inicio: la condición del caso (centinela `case-author`) solo para quien ve el caso (autor y su atajo);
 *                 ⛔ para el resto de los 15 actores (`JSON.stringify` de la respuesta no lo contiene), y la fila
 *                 tampoco lleva los ids del autor del caso.
 *   [HCR-R-DASH2] Inicio con el cache REAL de los counts: la entrada `"all"` se comparte (Titular, co-titular, no
 *                 clínicos) pero la condición se resuelve por actor y por request: un AUTHOR hacia el Titular la abre
 *                 en la carga siguiente (hit), al co-titular no, y revocarlo la cierra sin esperar el TTL.
 *   [HCR-R-DASH3] Directorio: `Patient.notes`/`diagnosis*` (congeladas desde M32) no viajan a nadie, ni en la página
 *                 ni en la vía del CSV; ningún centinela de la matriz en la respuesta.
 *   [HCR-R-DASH4] Directorio filtrado por diagnóstico: el paciente aparece solo para quien VE el caso con ese
 *                 diagnóstico (antes: el Titular, el co-titular, el a cargo y «todo el consultorio» lo encontraban
 *                 por el diagnóstico de otro autor).
 *   [HCR-R-DASH5] Presupuesto (C-HCR3, query-counter): Inicio suma a lo sumo 1 sentencia del resolver (0 para quien no
 *                 lee HC); el directorio sin filtro clínico, 0; con el filtro sobre un caso PROPIO, 0 (va en la
 *                 sentencia de la fase 1); solo un caso AJENO compartido cuesta el scope + los casos visibles.
 */
import { vi, describe, it, expect, beforeAll, afterAll, afterEach } from "vitest";

vi.mock("@/lib/db", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/db")>();
  const { installQueryCounter } = await import("@/tests/helpers/query-counter");
  return { ...actual, ...installQueryCounter() };
});

import { randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { getDashboardPageData } from "@/lib/dashboard";
import { listPatients } from "@/lib/patients";
import { listPatientsDirectory } from "@/lib/patients-list-internal";
import { __setHcrBookingDataAccessForTests } from "@/lib/visibility";
import type { PatientsPage } from "@/lib/patients-types";
import { measure, type QueryEvent } from "@/tests/helpers/query-counter";
import { ownerClient, sweepOrphanTestTenants } from "@/tests/helpers/tenant-factory";
import { useRealUnstableCache, usePassthroughUnstableCache } from "@/tests/helpers/integration-setup";
import {
  HCR_ACTORS,
  createHcrMatrix,
  hcrExpectVisible,
  hcrLeaked,
  hcrMissing,
  hcrSentinel,
  type HcrActor,
  type HcrMatrix,
} from "@/tests/integration/hcr-matrix-harness";

const RUN = process.env.INTEGRATION === "1";

/** Centinela de las columnas CONGELADAS del paciente (M32): no es un registro de la matriz, no lo ve nadie en la app. */
const FROZEN = "HCR-SENTINEL-frozen-patient";

/** Sentencias del resolver (`loadClinicalScope`: su alias `authorGrantors` no aparece en ningún otro SQL). */
const recorded = (): QueryEvent[] =>
  (globalThis as unknown as { __kineQueryRecorder: { events: QueryEvent[] } }).__kineQueryRecorder.events;
const resolverStatements = () => recorded().filter((e) => e.query.includes(`"authorGrantors"`)).length;
const caseStatements = () => recorded().filter((e) => /FROM "public"\."ClinicalCase"/.test(e.query)).length;

describe.skipIf(!RUN)("BC2 R-DASH · Inicio y directorio sin HC ajena (C-HCR2, C-HCR3)", () => {
  let db: PrismaClient;
  let m: HcrMatrix;
  let condSlug: string;
  const COND = hcrSentinel("case-author");

  beforeAll(async () => {
    db = ownerClient();
    await sweepOrphanTestTenants(db);
    m = await createHcrMatrix(db);
    // El caso del autor (`case-author`) pasa a tener un diagnóstico cuya condición ES el centinela, y cuelga del plan P
    // (responsable = autor), que tiene las 3 sesiones cerradas: así el paciente es «reciente» y su fila trae `cond`.
    condSlug = `hcr-dash-${randomUUID()}`;
    const cond = await db.condition.create({ data: { slug: condSlug, name: COND, tenantId: m.tenantId } });
    await db.diagnosis.create({ data: { caseId: m.records["case-author"].id, conditionId: cond.id, matchScore: 0.9, rank: 1 } });
    await db.treatmentProgram.update({ where: { id: m.programs.p }, data: { caseId: m.records["case-author"].id } });
    // Columnas congeladas del paciente (M32): las lee solo el export completo.
    await db.patient.update({
      where: { id: m.patientId },
      data: { notes: FROZEN, diagnosisTitle: FROZEN, diagnosisNote: FROZEN },
    });
    __setHcrBookingDataAccessForTests(true);
  }, 120_000);

  afterEach(() => {
    usePassthroughUnstableCache();
  });

  afterAll(async () => {
    __setHcrBookingDataAccessForTests(null);
    await m?.cleanup();
    await db?.$disconnect();
  });

  /** Quién VE la fila con datos (`full`) y además el caso: los únicos que reciben la condición. */
  const seesCond = (a: HcrActor) => hcrExpectVisible(a, "case-author");

  it("[HCR-R-DASH1] Inicio: la condición del caso solo para quien ve el caso; ⛔ para los demás", async () => {
    const seen: HcrActor[] = [];
    for (const a of HCR_ACTORS) {
      await m.asActor(a);
      const res = await getDashboardPageData();
      expect(hcrLeaked(a, res), a).toEqual([]);
      expect(hcrMissing(a, res, ["case-author"]), a).toEqual([]);
      expect(JSON.stringify(res), a).not.toContain(FROZEN);
      const row = res.data.recent.find((r) => r.id === m.patientId);
      // El paciente es reciente para todos (sale de las sesiones del consultorio); lo que cambia es la proyección.
      expect(row, a).toBeDefined();
      if (row!.cond === COND) seen.push(a);
      else expect(row!.cond, a).toBe("");
      // Los ids del autor del caso son de la fila cruda del cache: no viajan.
      expect(Object.keys(row!).sort(), a).toEqual(
        ["access", "cond", "id", "name", "nextBookingAt", "nextBookingId", "nextBookingUpdatedAt", "sessionsDone", "sessionsTotal"],
      );
    }
    expect(seen.sort()).toEqual(HCR_ACTORS.filter(seesCond).sort());
    // Anti-false-green: el Titular, el a cargo y «todo el consultorio» tienen la fila con DATOS (`full`) y aun así sin
    // la condición (antes la veían: `full` era HC).
    for (const a of ["owner", "coOwner", "assigned", "sharedView"] as const) {
      await m.asActor(a);
      const row = (await getDashboardPageData()).data.recent.find((r) => r.id === m.patientId);
      expect(row, a).toMatchObject({ access: "full", cond: "" });
    }
  });

  it("[HCR-R-DASH2] cache real de los counts: la condición se resuelve por actor y por request", async () => {
    useRealUnstableCache();
    await m.asActor("owner");
    const cold = await getDashboardPageData();
    expect(cold.data.recent.find((r) => r.id === m.patientId)).toMatchObject({ access: "full", cond: "" });

    // «Compartir mi HC con…» del autor hacia el Titular (fixture con el owner: el alta real la prueba K-GRANT).
    const g = await db.clinicalAccessGrant.create({
      data: {
        tenantId: m.tenantId,
        patientId: m.patientId,
        scope: "AUTHOR",
        authorPractitionerId: m.pid("author"),
        granteePractitionerId: m.pid("owner"),
        source: "MANUAL",
        createdByUserId: m.actors.author.userId,
      },
      select: { id: true },
    });
    try {
      await m.asActor("owner");
      const { result: warm, m: mw } = await measure(() => getDashboardPageData());
      // Hit del cache de los counts (1 tx: la de la página) y la condición se abre igual: el filtro no está adentro.
      expect(mw.transactions).toBeLessThanOrEqual(1);
      expect(warm.data.recent.find((r) => r.id === m.patientId)?.cond).toBe(COND);
      // Mismo token `"all"`, misma entrada del cache, otro actor: nada.
      await m.asActor("coOwner");
      const co = await getDashboardPageData();
      expect(co.data.recent.find((r) => r.id === m.patientId)?.cond).toBe("");
      expect(hcrLeaked("coOwner", co)).toEqual([]);
    } finally {
      await db.$executeRaw`UPDATE "ClinicalAccessGrant" SET "revokedAt" = GREATEST(now() AT TIME ZONE 'UTC', "createdAt"),
        "revokedByUserId" = ${m.actors.author.userId}, "revokeReason" = 'MANUAL' WHERE id = ${g.id}`;
    }
    // Revocado: la próxima carga (todavía hit del cache) ya no la trae.
    await m.asActor("owner");
    expect((await getDashboardPageData()).data.recent.find((r) => r.id === m.patientId)?.cond).toBe("");
  });

  it("[HCR-R-DASH3] directorio: las columnas congeladas del paciente no viajan; ningún centinela", async () => {
    for (const a of HCR_ACTORS) {
      await m.asActor(a);
      const page = (await listPatients({})) as PatientsPage;
      expect(hcrLeaked(a, page), a).toEqual([]);
      expect(JSON.stringify(page), a).not.toContain(FROZEN);
      for (const r of page.rows) expect(r.notes, a).toBeNull();
      const all = await listPatientsDirectory({}, "all");
      expect(hcrLeaked(a, all), a).toEqual([]);
      expect(JSON.stringify(all), a).not.toContain(FROZEN);
    }
  });

  it("[HCR-R-DASH4] directorio filtrado por diagnóstico: solo quien VE el caso encuentra al paciente", async () => {
    const found: HcrActor[] = [];
    for (const a of HCR_ACTORS) {
      await m.asActor(a);
      const page = (await listPatients({ diagnosisSlug: condSlug })) as PatientsPage;
      expect(hcrLeaked(a, page), a).toEqual([]);
      const ids = page.rows.map((r) => r.id);
      // El otro paciente no tiene ese diagnóstico: nunca aparece.
      expect(ids, a).not.toContain(m.otherPatientId);
      if (ids.includes(m.patientId)) found.push(a);
      // El total tampoco lo delata.
      expect(page.total, a).toBe(ids.includes(m.patientId) ? 1 : 0);
    }
    expect(found.sort()).toEqual(HCR_ACTORS.filter(seesCond).sort());
  });

  it("[HCR-R-DASH5] presupuesto: ≤ 1 sentencia del resolver en Inicio, 0 en el directorio sin filtro clínico", async () => {
    // Inicio: el autor (lee HC, su fila trae condición) → exactamente 1 sentencia del resolver, en la tx de la página.
    await m.asActor("author");
    const { m: ma } = await measure(() => getDashboardPageData());
    expect(resolverStatements()).toBe(1);
    expect(caseStatements()).toBeLessThanOrEqual(1); // la de los counts (miss: cache en pass-through), ninguna más
    expect(ma.transactions).toBeLessThanOrEqual(2);
    // La Secretaria no lee HC: 0 (el scope vacío sale sin ir a la base).
    await m.asActor("secretary");
    await measure(() => getDashboardPageData());
    expect(resolverStatements()).toBe(0);

    // Directorio sin filtro clínico: el resolver no entra.
    await m.asActor("author");
    const plain = await measure(() => listPatients({}));
    expect(resolverStatements()).toBe(0);
    expect(caseStatements()).toBe(0);
    // Con el filtro sobre un caso PROPIO: va en la sentencia de la fase 1 (`_count`), 0 extra.
    const own = await measure(() => listPatients({ diagnosisSlug: condSlug }));
    expect(resolverStatements()).toBe(0);
    expect(caseStatements()).toBe(0);
    expect(own.m.statements).toBeLessThanOrEqual(plain.m.statements);
    // Quien no ve ningún caso propio ni ajeno (el a cargo): el scope (1) y nada más.
    await m.asActor("assigned");
    const assignedPlain = await measure(() => listPatients({}));
    const assignedDx = await measure(() => listPatients({ diagnosisSlug: condSlug }));
    expect(resolverStatements()).toBe(1);
    expect(caseStatements()).toBe(0);
    expect(assignedDx.m.statements).toBeLessThanOrEqual(assignedPlain.m.statements + 1);
    // Caso AJENO compartido por el atajo (AUTHOR): el scope + los casos visibles (HCR-R-DASH-H1: el único camino +2).
    await m.asActor("shortcut");
    const shortcutPlain = await measure(() => listPatients({}));
    const shortcutDx = await measure(() => listPatients({ diagnosisSlug: condSlug }));
    expect(resolverStatements()).toBe(1);
    expect(caseStatements()).toBe(1);
    expect(shortcutDx.m.statements).toBeLessThanOrEqual(shortcutPlain.m.statements + 2);
  });
});
