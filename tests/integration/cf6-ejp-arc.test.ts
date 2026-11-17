/**
 * CF6a · EJP-T (W1) → EJP-ARC (W2) · Archivados › «Ejercicios y maniobras» con autor: cada Profesional ve y restaura lo
 * suyo; Titular y Co-titular ven todo y restauran lo que el autor ya no administra (ADR-053; `wip-20/cf6-design-a.md`
 * §A.4 y §A.8).
 *
 * Contratos que la suite fija (literales de §A.4):
 *   - C-EJP9 · Archivados. `archiveScopeFor("ownExercise")` devuelve `all` para Titular o Co-titular, `own` para
 *     PRACTITIONER y `null` para el resto. El área filtra `createdById = ctx.userId` en `own`. En `all` calcula
 *     `canRestore` con C-EJP3 y `blockedReason = "Lo restaura quien lo creó (<nombre>)."`. `restore` lo re-chequea en la
 *     tx.
 *   - C-EJP5 (parte): el `restore` de `lib/archived/own-exercise.ts` conserva `ownExerciseGateError` y suma
 *     `exerciseManageVerdict` en la tx; uno que lo ve y no es el autor recibe `EXERCISE_AUDIENCE_COPY.notAuthor`.
 *   - Bordes de §A.4: «Autor que se va o cambia a un rol que no crea: pasa a «del consultorio»» · «Restaurar miembro:
 *     recupera la autoría».
 *
 *   [CF6-EJP-ARC1] un Profesional ve en Archivados SOLO los que creó (lista y contador); la Secretaria no ve el tipo.
 *   [CF6-EJP-ARC2] Titular y Co-titular ven todos: lo de un autor que administra va con `canRestore` false y
 *                  `blockedReason` con su nombre; lo propio y lo «del consultorio» (sin autor), restaurables.
 *   [CF6-EJP-ARC3] `restore` re-chequea en la tx: ni el Titular ni otro Profesional restauran lo de un autor vigente
 *                  (`notAuthor`; el «Solo yo» ajeno, `notFound` para el Profesional; la fila sigue archivada, sin
 *                  audit); el autor sí.
 *   [CF6-EJP-ARC4] autor que se va y vuelve: quitado del equipo, el Titular lo restaura; restaurada la membresía,
 *                  vuelve a ser solo del autor.
 *
 * Nació en W1 (EJP-T) con los 4 como `it.fails`; EJP-ARC (W2) los dio vuelta con `lib/archive-logic.ts` y
 * `lib/archived/own-exercise.ts`.
 *
 * Símbolos REALES (`listArchived`, `getArchivedSummary`, `restoreArchived` de `lib/archive.ts`) con el `getActor()`
 * real; solo se mockean la sesión (`asUser`) y `next/cache` (integration-setup). Los archivados se arman por el owner
 * (`archivedAt` + `archivedByUserId`, como `archiveStamp`).
 */
import { describe, it, expect, beforeAll, afterAll, afterEach } from "vitest";
import type { PrismaClient } from "@prisma/client";
import { getArchivedSummary, listArchived, restoreArchived } from "@/lib/archive";
import { ARCHIVE_COPY, type ArchivedRow } from "@/lib/archive-types";
import { EXERCISE_AUDIENCE_COPY } from "@/lib/exercise-audience";
import { displayMemberName } from "@/lib/display-name";
import {
  ownerClient,
  createEphemeralTenant,
  addPractitioner,
  addStaff,
  uniqueSuffix,
  type EphemeralTenant,
} from "@/tests/helpers/tenant-factory";
import { asUser } from "@/tests/helpers/actor";

const RUN = process.env.INTEGRATION === "1";
const blocked = (name: string) => `Lo restaura quien lo creó (${name}).`; // C-EJP9, literal

describe.skipIf(!RUN)("CF6-EJP-ARC · Archivados de ejercicios propios con autor", () => {
  let db: PrismaClient;
  let K: EphemeralTenant;
  let A: { userId: string; practitionerId: string };
  let B: { userId: string; practitionerId: string };
  let co: { userId: string; practitionerId: string };
  let sec: string;
  const names = new Map<string, string>();
  let aTen: string; // de A, «Todo el consultorio»
  let aPriv: string; // de A, «Solo yo»
  let bOwn: string; // de B
  let tOwn: string; // del Titular
  let orphan: string; // sin autor (los de antes de mayo)
  const s = uniqueSuffix().replace(/[^a-z0-9]/gi, "").toLowerCase();

  const archived = async (by: string | null, audience: "AUTHOR" | "TENANT" = "TENANT") =>
    (
      await db.exercise.create({
        data: {
          slug: `cf6ejparc-${uniqueSuffix()}`,
          name: `EJPARC ${s} ${uniqueSuffix()}`,
          tenantId: K.tenantId,
          createdById: by,
          audience,
          archivedAt: new Date(),
          archivedByUserId: by ?? K.userId,
        },
        select: { id: true },
      })
    ).id;

  const nameOf = async (userId: string) =>
    displayMemberName((await db.userProfile.findUniqueOrThrow({ where: { id: userId }, select: { fullName: true } })).fullName);

  const rows = async (): Promise<ArchivedRow[]> => {
    const r = await listArchived({ kind: "ownExercise" });
    if (!r.ok) throw new Error(`listArchived: ${r.error}`);
    return r.data.rows;
  };
  const rowOf = (list: ArchivedRow[], id: string) => list.find((r) => r.id === id);
  const isArchived = async (id: string) =>
    (await db.exercise.findUniqueOrThrow({ where: { id }, select: { archivedAt: true } })).archivedAt !== null;
  const restoreAudits = (id: string) =>
    db.auditEvent.count({ where: { tenantId: K.tenantId, entityId: id, action: "exercise.restore" } });

  const setMemberGone = (userId: string, gone: boolean) => {
    const at = gone ? new Date() : null;
    // CHECK `Membership_archived_check` de M34: archivedAt ⇒ disabledAt.
    return db.membership.update({
      where: { userId_tenantId: { userId, tenantId: K.tenantId } },
      data: { archivedAt: at, disabledAt: at },
    });
  };

  beforeAll(async () => {
    db = ownerClient();
    K = await createEphemeralTenant(db, { saasPlan: "CONSULTORIO" });
    A = await addPractitioner(db, K);
    B = await addPractitioner(db, K);
    co = await addPractitioner(db, K);
    await db.membership.update({
      where: { userId_tenantId: { userId: co.userId, tenantId: K.tenantId } },
      data: { grantCoOwner: true },
    });
    sec = (await addStaff(db, K, "ASSISTANT")).userId;
    for (const u of [A.userId, B.userId, K.userId]) names.set(u, await nameOf(u));
    aTen = await archived(A.userId);
    aPriv = await archived(A.userId, "AUTHOR");
    bOwn = await archived(B.userId);
    tOwn = await archived(K.userId);
    orphan = await archived(null);
  });

  afterEach(() => {
    asUser(K.userId);
  });

  afterAll(async () => {
    if (!db) return;
    await K?.cleanup();
    await db.$disconnect();
  });

  it("[CF6-EJP-ARC1] un Profesional ve SOLO los que creó (lista y contador); la Secretaria no ve el tipo", async () => {
    asUser(B.userId);
    const list = await rows();
    expect(list.map((r) => r.id)).toEqual([bOwn]);
    expect(rowOf(list, bOwn)).toMatchObject({ canRestore: true, blockedReason: null });
    const sum = await getArchivedSummary();
    if (!sum.ok) throw new Error(sum.error);
    expect(sum.data.kinds.find((k) => k.kind === "ownExercise")?.count).toBe(1);

    asUser(sec);
    const secSum = await getArchivedSummary();
    if (!secSum.ok) throw new Error(secSum.error);
    expect(secSum.data.kinds.map((k) => k.kind)).not.toContain("ownExercise");
  });

  it("[CF6-EJP-ARC2] Titular y Co-titular ven todos; lo de un autor vigente va bloqueado con su nombre", async () => {
    asUser(K.userId);
    const t = await rows();
    expect(t.map((r) => r.id).sort()).toEqual([aTen, aPriv, bOwn, tOwn, orphan].sort());
    expect(rowOf(t, aTen)).toMatchObject({ canRestore: false, blockedReason: blocked(names.get(A.userId)!) });
    expect(rowOf(t, aPriv)).toMatchObject({ canRestore: false, blockedReason: blocked(names.get(A.userId)!) });
    expect(rowOf(t, bOwn)).toMatchObject({ canRestore: false, blockedReason: blocked(names.get(B.userId)!) });
    expect(rowOf(t, tOwn)).toMatchObject({ canRestore: true, blockedReason: null });
    expect(rowOf(t, orphan)).toMatchObject({ canRestore: true, blockedReason: null });

    asUser(co.userId);
    const c = await rows();
    expect(c.map((r) => r.id).sort()).toEqual([aTen, aPriv, bOwn, tOwn, orphan].sort());
    // El del Titular es de un autor vigente: tampoco lo restaura el Co-titular (D-CF6-A24).
    expect(rowOf(c, tOwn)).toMatchObject({ canRestore: false, blockedReason: blocked(names.get(K.userId)!) });
    expect(rowOf(c, orphan)).toMatchObject({ canRestore: true, blockedReason: null });
  });

  it("[CF6-EJP-ARC3] `restore` re-chequea en la tx: ni el Titular ni otro Profesional restauran lo de un autor vigente", async () => {
    asUser(K.userId);
    expect(await restoreArchived({ kind: "ownExercise", id: aTen })).toEqual({
      ok: false,
      error: EXERCISE_AUDIENCE_COPY.notAuthor,
    });
    expect(await isArchived(aTen)).toBe(true);

    // W1-REV-6: copy exacto, así un rechazo por otra causa (gate, fixture) no pasa en verde. C-EJP5: el «Todo el
    // consultorio» ajeno lo VE y no lo administra (`notAuthor`); el «Solo yo» ajeno no lo ve (`notFound`, sin el autor).
    asUser(B.userId);
    expect(await restoreArchived({ kind: "ownExercise", id: aTen })).toEqual({
      ok: false,
      error: EXERCISE_AUDIENCE_COPY.notAuthor,
    });
    const p = await restoreArchived({ kind: "ownExercise", id: aPriv });
    expect(p).toEqual({ ok: false, error: ARCHIVE_COPY.notFound });
    expect(JSON.stringify(p)).not.toContain(names.get(A.userId)!);
    expect(await isArchived(aTen)).toBe(true);
    expect(await isArchived(aPriv)).toBe(true);
    expect(await restoreAudits(aTen)).toBe(0);
    expect(await restoreAudits(aPriv)).toBe(0);

    // El autor sí (control: el rechazo de arriba es por el autor, no por el fixture).
    asUser(A.userId);
    expect(await restoreArchived({ kind: "ownExercise", id: aTen })).toMatchObject({ ok: true });
    expect(await isArchived(aTen)).toBe(false);
  });

  it("[CF6-EJP-ARC4] autor que se va y vuelve: quitado, lo restaura el Titular; restaurado, vuelve a ser solo suyo", async () => {
    const A4 = await addPractitioner(db, K);
    const name4 = await nameOf(A4.userId);
    const x1 = await archived(A4.userId);
    const x2 = await archived(A4.userId, "AUTHOR");

    asUser(K.userId);
    expect(rowOf(await rows(), x1)).toMatchObject({ canRestore: false, blockedReason: blocked(name4) });

    // Se va: pasa a «del consultorio» (D-CF6-A12).
    await setMemberGone(A4.userId, true);
    const gone = await rows();
    expect(rowOf(gone, x1)).toMatchObject({ canRestore: true, blockedReason: null });
    expect(rowOf(gone, x2)).toMatchObject({ canRestore: true, blockedReason: null });
    expect(await restoreArchived({ kind: "ownExercise", id: x1 })).toMatchObject({ ok: true });
    expect(await isArchived(x1)).toBe(false);

    // Vuelve (Restaurar miembro, C-RM1): recupera la autoría.
    await setMemberGone(A4.userId, false);
    expect(rowOf(await rows(), x2)).toMatchObject({ canRestore: false, blockedReason: blocked(name4) });
    expect(await restoreArchived({ kind: "ownExercise", id: x2 })).toEqual({
      ok: false,
      error: EXERCISE_AUDIENCE_COPY.notAuthor,
    });
    expect(await isArchived(x2)).toBe(true);
    asUser(A4.userId);
    expect(await restoreArchived({ kind: "ownExercise", id: x2 })).toMatchObject({ ok: true });
  });
});
