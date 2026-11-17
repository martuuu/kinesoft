/**
 * CF6a W1 · EJP-K (ADR-053, contratos C-EJP1..C-EJP4 y C-EJP14 de `wip-20/cf6-design-a.md` §A.4): el núcleo de la
 * audiencia de los ejercicios propios («Solo yo» / «Todo el consultorio»).
 *
 * Qué se afirma, con las funciones REALES (solo se mockea la sesión, que en `gatingForActor` es la cookie):
 *   - K1: el fragmento `visibility` de `resolveCapabilities` por viewer (C-EJP2), en los tres `catalogScope`.
 *   - K2: el default CERRADO (sin viewer = `NO_VIEWER` = solo lo «Todo el consultorio»).
 *   - K3: `viewerKey` (va en la clave del cache de la biblioteca: dos usuarios no comparten slot, D-CF6-A16).
 *   - K4: `exerciseViewerOf` para Titular, Co-titular, Profesional, ADMIN, Secretaria, soporte y sin membresía, y
 *     `gatingForActor` armándolo desde `actor.membership` (0 sentencias).
 *   - K5: `canSeeExercise` / `exerciseManageVerdict` (C-EJP3, con D-CF6-A24) y el copy literal (C-EJP14); los dos
 *     lectores de `exercise-audience-internal` (C-EJP4) contra una tx falsa que solo graba las sentencias: una por
 *     llamada, ninguna sin ids, siempre atadas al consultorio, y la regla de `manages` (D-CF6-A12).
 *   - K6: la firma de 2 argumentos de `resolveCapabilities` intacta (contrato de `plan-gating.test.ts:41-45`).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import type { Prisma, Role, SaasPlan } from "@prisma/client";

const sessionMock = vi.hoisted(() => ({ actor: null as unknown }));

// `lib/authz` (que `gatingForActor` usa para `getMemberAccess`) envuelve su lectura en `react.cache`, que fuera del
// bundle `react-server` no existe: se lo deja pasar tal cual (como `module-segment-guard.test.ts`).
vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  return { ...actual, default: actual, cache: <T>(fn: T) => fn };
});

// `gatingForActor` lee el actor de la cookie (`getActor`): se mockea la sesión, nunca la función bajo test.
vi.mock("@/lib/session", () => ({
  getActor: vi.fn(async () => {
    if (!sessionMock.actor) throw new Error("sin actor en el test");
    return sessionMock.actor;
  }),
  ForbiddenError: class ForbiddenError extends Error {},
}));

import {
  NO_VIEWER,
  assignableExerciseWhere,
  exerciseViewerOf,
  gatingForActor,
  resolveCapabilities,
  type ExerciseViewer,
} from "@/lib/plan-gating";
import {
  EXERCISE_AUDIENCES,
  EXERCISE_AUDIENCE_COPY,
  EXERCISE_AUDIENCE_LABEL,
  NO_VIEWER as NO_VIEWER_PURE,
  canSeeExercise,
  exerciseManageVerdict,
  isExerciseAudience,
} from "@/lib/exercise-audience";
import { exerciseAuthorStatesInTx, privateExerciseBlockersInTx } from "@/lib/exercise-audience-internal";
import { MEMBER_NO_NAME } from "@/lib/display-name";

const T = "tenant-1";
const ANA = "user-ana";
const BETO = "user-beto";
const PLANS: SaasPlan[] = ["INDIVIDUAL", "CONSULTORIO", "CLINICA", "LIBRE"];

const ALL: ExerciseViewer = { userId: ANA, seesAll: true };
const USER: ExerciseViewer = { userId: BETO, seesAll: false };

/** Fragmento «propios» de C-EJP2 por viewer (escrito a mano: es el contrato, no se deriva del código). */
const OWN_ALL = { tenantId: T };
const OWN_USER = { tenantId: T, OR: [{ audience: "TENANT" }, { createdById: BETO }] };
const OWN_ANON = { tenantId: T, audience: "TENANT" };

describe("[CF6-EJP-K1] visibility por viewer (C-EJP2)", () => {
  it("own: Titular/Co-titular = todo el consultorio; usuario = TENANT ∪ los suyos; sin usuario = solo TENANT", () => {
    expect(resolveCapabilities("INDIVIDUAL", T, "KINESIOLOGY", undefined, ALL).visibility).toEqual(OWN_ALL);
    expect(resolveCapabilities("INDIVIDUAL", T, "KINESIOLOGY", undefined, USER).visibility).toEqual(OWN_USER);
    expect(resolveCapabilities("INDIVIDUAL", T, "KINESIOLOGY", undefined, NO_VIEWER).visibility).toEqual(OWN_ANON);
  });

  it("full: { OR: [own(viewer), global] } para los tres viewers", () => {
    for (const p of ["CONSULTORIO", "CLINICA", "LIBRE"] as const) {
      expect(resolveCapabilities(p, T, "KINESIOLOGY", undefined, ALL).visibility).toEqual({ OR: [OWN_ALL, { tenantId: null }] });
      expect(resolveCapabilities(p, T, "KINESIOLOGY", undefined, USER).visibility).toEqual({ OR: [OWN_USER, { tenantId: null }] });
      expect(resolveCapabilities(p, T, "KINESIOLOGY", undefined, NO_VIEWER).visibility).toEqual({
        OR: [OWN_ANON, { tenantId: null }],
      });
    }
  });

  it("none: nada, sea quien sea el viewer", () => {
    for (const v of [ALL, USER, NO_VIEWER]) {
      expect(resolveCapabilities("CLINICA", T, "GENERAL", undefined, v).visibility).toEqual({ id: { in: [] } });
    }
  });

  it("el fragmento de usuario NUNCA abre un AUTHOR ajeno: el OR solo tiene TENANT y el propio autor", () => {
    const v = resolveCapabilities("CLINICA", T, "KINESIOLOGY", undefined, USER).visibility as { OR: unknown[] };
    const own = v.OR[0] as { tenantId: string; OR: Record<string, unknown>[] };
    expect(own.tenantId).toBe(T);
    expect(own.OR).toHaveLength(2);
    expect(JSON.stringify(own.OR)).not.toContain("AUTHOR");
  });

  it("un viewer con seesAll pero sin userId sigue viendo todo (seesAll manda) y uno con userId vacío no abre nada", () => {
    expect(resolveCapabilities("INDIVIDUAL", T, "KINESIOLOGY", undefined, { userId: null, seesAll: true }).visibility).toEqual(
      OWN_ALL
    );
    // `""` no es un usuario: `createdById = ''` no matchearía nada, pero se trata como anónimo (falla cerrado y legible).
    expect(resolveCapabilities("INDIVIDUAL", T, "KINESIOLOGY", undefined, { userId: "", seesAll: false }).visibility).toEqual(
      OWN_ANON
    );
  });

  it("assignableExerciseWhere no cambia: AND de la visibilidad del viewer y no archivado", () => {
    const gate = resolveCapabilities("CLINICA", T, "KINESIOLOGY", undefined, USER);
    expect(assignableExerciseWhere(gate)).toEqual({ AND: [{ OR: [OWN_USER, { tenantId: null }] }, { archivedAt: null }] });
    expect((assignableExerciseWhere(gate) as { AND: unknown[] }).AND[0]).toBe(gate.visibility);
  });

  it("canSeeExercise es el espejo en memoria de own(viewer) sobre filas del consultorio", () => {
    const rows = [
      { tenantId: T, audience: "TENANT", createdById: ANA },
      { tenantId: T, audience: "TENANT", createdById: null },
      { tenantId: T, audience: "AUTHOR", createdById: ANA },
      { tenantId: T, audience: "AUTHOR", createdById: BETO },
      { tenantId: T, audience: "RARO", createdById: ANA }, // valor fuera del CHECK: falla cerrado como el SQL
      { tenantId: null, audience: "TENANT", createdById: null }, // global: la audiencia no aplica
    ];
    expect(rows.map((r) => canSeeExercise(ALL, r))).toEqual([true, true, true, true, true, true]);
    expect(rows.map((r) => canSeeExercise(USER, r))).toEqual([true, true, false, true, false, true]);
    expect(rows.map((r) => canSeeExercise(NO_VIEWER, r))).toEqual([true, true, false, false, false, true]);
  });
});

describe("[CF6-EJP-K2] default cerrado (NO_VIEWER)", () => {
  it("NO_VIEWER = { userId: null, seesAll: false }, congelado y el mismo objeto en plan-gating y en el módulo puro", () => {
    expect(NO_VIEWER).toEqual({ userId: null, seesAll: false });
    expect(Object.isFrozen(NO_VIEWER)).toBe(true);
    expect(NO_VIEWER).toBe(NO_VIEWER_PURE);
  });

  it("sin viewer (2, 3 o 4 argumentos) = NO_VIEWER: solo «Todo el consultorio»", () => {
    for (const p of PLANS) {
      const two = resolveCapabilities(p, T);
      expect(two).toEqual(resolveCapabilities(p, T, "KINESIOLOGY", undefined, NO_VIEWER));
      expect(resolveCapabilities(p, T, "KINESIOLOGY")).toEqual(two);
      expect(two.viewer).toEqual(NO_VIEWER);
      expect(JSON.stringify(two.visibility)).toContain('"audience":"TENANT"');
    }
  });

  it("los flags del catálogo no dependen del viewer", () => {
    for (const p of PLANS) {
      const pick = (v: ExerciseViewer) => {
        const g = resolveCapabilities(p, T, "KINESIOLOGY", undefined, v);
        return [g.plan, g.catalogScope, g.canCreate, g.canFavourite, g.canBuildTemplates, g.hasFullCatalog];
      };
      expect(pick(ALL)).toEqual(pick(NO_VIEWER));
      expect(pick(USER)).toEqual(pick(NO_VIEWER));
    }
  });
});

describe("[CF6-EJP-K3] viewerKey", () => {
  it('"all" si ve todo, "u:<userId>" con usuario, "anon" sin usuario', () => {
    expect(resolveCapabilities("CLINICA", T, "KINESIOLOGY", undefined, ALL).viewerKey).toBe("all");
    expect(resolveCapabilities("CLINICA", T, "KINESIOLOGY", undefined, USER).viewerKey).toBe(`u:${BETO}`);
    expect(resolveCapabilities("CLINICA", T, "KINESIOLOGY", undefined, NO_VIEWER).viewerKey).toBe("anon");
    expect(resolveCapabilities("CLINICA", T).viewerKey).toBe("anon");
  });

  it("dos profesionales distintos tienen claves distintas; dos que ven todo comparten (mismo fragmento)", () => {
    const a = resolveCapabilities("CLINICA", T, "KINESIOLOGY", undefined, { userId: ANA, seesAll: false });
    const b = resolveCapabilities("CLINICA", T, "KINESIOLOGY", undefined, { userId: BETO, seesAll: false });
    expect(a.viewerKey).not.toBe(b.viewerKey);
    const o1 = resolveCapabilities("CLINICA", T, "KINESIOLOGY", undefined, { userId: ANA, seesAll: true });
    const o2 = resolveCapabilities("CLINICA", T, "KINESIOLOGY", undefined, { userId: BETO, seesAll: true });
    expect(o1.viewerKey).toBe(o2.viewerKey);
    expect(o1.visibility).toEqual(o2.visibility);
  });

  it("el viewer viaja en las capacidades tal cual", () => {
    expect(resolveCapabilities("CLINICA", T, "KINESIOLOGY", undefined, USER).viewer).toEqual(USER);
  });
});

type Member = { role: Role; clinical: boolean; grantSettings: boolean; grantBilling: boolean; grantCoOwner?: boolean };
const member = (role: Role, over: Partial<Member> = {}): Member => ({
  role,
  clinical: role !== "ASSISTANT" && role !== "BILLING",
  grantSettings: false,
  grantBilling: false,
  grantCoOwner: false,
  ...over,
});
const SUPPORT = { sessionId: "s1", superadminEmail: "sa@test.local" };

describe("[CF6-EJP-K4] exerciseViewerOf (C-EJP1, D-CF6-A11 / A12 / A21)", () => {
  const actor = (support: typeof SUPPORT | null = null) => ({ userId: ANA, support });

  it("Titular principal (atienda o no) y Co-titular ven todo", () => {
    expect(exerciseViewerOf(actor(), member("OWNER"))).toEqual({ userId: ANA, seesAll: true });
    expect(exerciseViewerOf(actor(), member("OWNER", { clinical: false }))).toEqual({ userId: ANA, seesAll: true });
    expect(exerciseViewerOf(actor(), member("PRACTITIONER", { grantCoOwner: true }))).toEqual({ userId: ANA, seesAll: true });
  });

  it("Profesional: lo del consultorio y lo suyo", () => {
    expect(exerciseViewerOf(actor(), member("PRACTITIONER"))).toEqual({ userId: ANA, seesAll: false });
    expect(exerciseViewerOf(actor(), member("PRACTITIONER", { grantSettings: true, grantBilling: true }))).toEqual({
      userId: ANA,
      seesAll: false,
    });
  });

  it("ADMIN, Secretaria y Facturación no crean: ni ven todo ni ven «lo suyo» (D-CF6-A12: un ex autor que cambió de rol no conserva sus privados)", () => {
    for (const role of ["ADMIN", "ASSISTANT", "BILLING"] as const) {
      expect(exerciseViewerOf(actor(), member(role)), role).toEqual(NO_VIEWER);
      // un grantCoOwner mal cargado en otro rol no abre nada (isCoOwner mira el rol)
      expect(exerciseViewerOf(actor(), member(role, { grantCoOwner: true })), role).toEqual(NO_VIEWER);
    }
  });

  it("soporte de Plataforma no ve privados (D-CF6-A21), aunque le llegue una membresía de Titular", () => {
    expect(exerciseViewerOf(actor(SUPPORT), null)).toEqual(NO_VIEWER);
    expect(exerciseViewerOf(actor(SUPPORT), member("OWNER"))).toEqual(NO_VIEWER);
  });

  it("sin membresía (actor demo): NO_VIEWER", () => {
    expect(exerciseViewerOf(actor(), null)).toEqual(NO_VIEWER);
    expect(exerciseViewerOf(actor(), undefined)).toEqual(NO_VIEWER);
  });

  describe("gatingForActor arma el viewer desde actor.membership (0 sentencias)", () => {
    const entitlements = {
      vertical: "KINESIOLOGY" as const,
      plan: "CLINICA" as const,
      publicBookingEnabled: false,
      moduleGrants: [],
      moduleRevokes: [],
    };
    beforeEach(() => {
      sessionMock.actor = null;
    });

    it("Profesional → visibility de usuario y viewerKey u:<id>", async () => {
      sessionMock.actor = { tenantId: T, userId: BETO, support: null, entitlements, membership: member("PRACTITIONER") };
      const g = await gatingForActor();
      expect(g.viewer).toEqual({ userId: BETO, seesAll: false });
      expect(g.viewerKey).toBe(`u:${BETO}`);
      expect(g.visibility).toEqual({ OR: [OWN_USER, { tenantId: null }] });
    });

    it("Titular → ve todo; Co-titular → ve todo", async () => {
      sessionMock.actor = { tenantId: T, userId: ANA, support: null, entitlements, membership: member("OWNER") };
      expect((await gatingForActor()).viewerKey).toBe("all");
      sessionMock.actor = {
        tenantId: T,
        userId: ANA,
        support: null,
        entitlements,
        membership: member("PRACTITIONER", { grantCoOwner: true }),
      };
      expect((await gatingForActor()).visibility).toEqual({ OR: [OWN_ALL, { tenantId: null }] });
    });

    it("soporte → anon (no lee la membresía: getMemberAccess da null sin query)", async () => {
      sessionMock.actor = { tenantId: T, userId: ANA, support: SUPPORT, entitlements, membership: null };
      const g = await gatingForActor();
      expect(g.viewer).toEqual(NO_VIEWER);
      expect(g.viewerKey).toBe("anon");
    });
  });
});

describe("[CF6-EJP-K5] veredicto de C-EJP3, copy de C-EJP14 y lectores de C-EJP4", () => {
  const row = (createdById: string | null) => ({ createdById });
  const manages = { name: "Ana", manages: true };
  const gone = { name: "Ana", manages: false };

  it("el autor administra lo suyo, sea cual sea su rol de viewer", () => {
    expect(exerciseManageVerdict({ userId: ANA, seesAll: false }, row(ANA), manages)).toEqual({ ok: true });
    expect(exerciseManageVerdict({ userId: ANA, seesAll: true }, row(ANA), manages)).toEqual({ ok: true });
  });

  it("D-CF6-A24: Titular y Co-titular NO administran lo ajeno mientras el autor lo administra (también un «Todo el consultorio»)", () => {
    expect(exerciseManageVerdict(ALL, row(BETO), manages)).toEqual({ ok: false, reason: "notAuthor" });
  });

  it("si el autor ya no administra (quitado, cambió de rol), sin autor o con un id huérfano: lo administran Titular y Co-titular", () => {
    expect(exerciseManageVerdict(ALL, row(BETO), gone)).toEqual({ ok: true });
    expect(exerciseManageVerdict(ALL, row(null), null)).toEqual({ ok: true });
    expect(exerciseManageVerdict(ALL, row("huerfano"), null)).toEqual({ ok: true });
  });

  it("un Profesional nunca administra lo ajeno, ni siquiera «del consultorio»", () => {
    expect(exerciseManageVerdict(USER, row(ANA), manages)).toEqual({ ok: false, reason: "notAuthor" });
    expect(exerciseManageVerdict(USER, row(ANA), gone)).toEqual({ ok: false, reason: "notAuthor" });
    expect(exerciseManageVerdict(USER, row(null), null)).toEqual({ ok: false, reason: "notAuthor" });
  });

  it("sin usuario no hay autoría que matchee: null === null no es «es mío»", () => {
    expect(exerciseManageVerdict(NO_VIEWER, row(null), null)).toEqual({ ok: false, reason: "notAuthor" });
    expect(exerciseManageVerdict({ userId: "", seesAll: false }, row(""), null)).toEqual({ ok: false, reason: "notAuthor" });
  });

  it("EXERCISE_AUDIENCES, guarda de tipo y etiquetas", () => {
    expect([...EXERCISE_AUDIENCES]).toEqual(["AUTHOR", "TENANT"]);
    expect(EXERCISE_AUDIENCES.every(isExerciseAudience)).toBe(true);
    expect([null, undefined, "", "author", "OWNER", 1].some(isExerciseAudience)).toBe(false);
    expect(EXERCISE_AUDIENCE_LABEL).toEqual({ TENANT: "Todo el consultorio", AUTHOR: "Solo yo" });
  });

  it("copy literal de C-EJP14", () => {
    expect(EXERCISE_AUDIENCE_COPY.notAuthor).toBe("Solo quien creó este ejercicio puede editarlo, archivarlo o restaurarlo.");
    expect(EXERCISE_AUDIENCE_COPY.clinicOwned).toBe(
      "Quien lo creó ya no está en el consultorio. Lo administran el Titular y el Co-titular."
    );
    expect(EXERCISE_AUDIENCE_COPY.privateOf("Ana Pérez")).toBe(
      "Ese ejercicio es privado de Ana Pérez. Pedile que lo pase a «Todo el consultorio» para poder usarlo."
    );
    expect(EXERCISE_AUDIENCE_COPY.privateOrphan).toBe(
      "Ese ejercicio era privado de alguien que ya no está. Pedile al Titular que lo pase a «Todo el consultorio»."
    );
    expect(EXERCISE_AUDIENCE_COPY.noAuthor).toBe("Este ejercicio no tiene autor, así que queda para todo el consultorio.");
    expect(EXERCISE_AUDIENCE_COPY.confirmToAuthor).toBe(
      "¿Dejarlo solo para vos? Tus colegas dejan de verlo en la biblioteca y no lo van a poder agregar. Donde ya está (planes, plantillas o ejercicios compartidos) se sigue viendo."
    );
  });

  /** Tx falsa: graba cada `$queryRaw` (la sentencia y sus parámetros) y devuelve las filas que se le den. */
  function fakeTx(rows: unknown[]) {
    const calls: Prisma.Sql[] = [];
    const tx = {
      $queryRaw: vi.fn(async (q: Prisma.Sql) => {
        calls.push(q);
        return rows;
      }),
    } as unknown as Prisma.TransactionClient;
    return { tx, calls };
  }

  describe("exerciseAuthorStatesInTx", () => {
    it("sin ids: 0 sentencias y mapa vacío", async () => {
      const { tx, calls } = fakeTx([]);
      expect((await exerciseAuthorStatesInTx(tx, T, [])).size).toBe(0);
      expect(calls).toHaveLength(0);
    });

    it("una sola sentencia sobre Membership atada al consultorio, con los ids sin repetir", async () => {
      const { tx, calls } = fakeTx([]);
      await exerciseAuthorStatesInTx(tx, T, [ANA, BETO, ANA]);
      expect(calls).toHaveLength(1);
      expect(calls[0].text).toMatch(/FROM "Membership" m/);
      expect(calls[0].text).toMatch(/m\."tenantId" = \$1/);
      expect(calls[0].values).toEqual([T, [ANA, BETO]]);
    });

    it("manages = membresía viva con rol OWNER o PRACTITIONER; el suspendido sigue siendo autor; nombre nunca el email", async () => {
      const { tx } = fakeTx([
        { userId: "u-owner", role: "OWNER", archivedAt: null, fullName: " Olga  " },
        { userId: "u-prac", role: "PRACTITIONER", archivedAt: null, fullName: "Pablo" },
        { userId: "u-susp", role: "PRACTITIONER", archivedAt: null, fullName: "Susana" }, // disabledAt no se mira
        { userId: "u-gone", role: "PRACTITIONER", archivedAt: new Date("2026-11-01T00:00:00Z"), fullName: "Gonzalo" },
        { userId: "u-admin", role: "ADMIN", archivedAt: null, fullName: "Adela" },
        { userId: "u-sec", role: "ASSISTANT", archivedAt: null, fullName: null },
      ]);
      const m = await exerciseAuthorStatesInTx(tx, T, ["u-owner", "u-prac", "u-susp", "u-gone", "u-admin", "u-sec", "u-nadie"]);
      expect(Object.fromEntries(m)).toEqual({
        "u-owner": { name: "Olga", manages: true },
        "u-prac": { name: "Pablo", manages: true },
        "u-susp": { name: "Susana", manages: true },
        "u-gone": { name: "Gonzalo", manages: false },
        "u-admin": { name: "Adela", manages: false },
        "u-sec": { name: MEMBER_NO_NAME, manages: false },
      });
      expect(m.has("u-nadie")).toBe(false); // sin membresía = no está: el veredicto lo trata como «del consultorio»
    });
  });

  describe("privateExerciseBlockersInTx", () => {
    it("Titular/Co-titular o sin ids: 0 sentencias (no hay nada que no vean)", async () => {
      const a = fakeTx([]);
      expect((await privateExerciseBlockersInTx(a.tx, T, ALL, ["e1"])).size).toBe(0);
      const b = fakeTx([]);
      expect((await privateExerciseBlockersInTx(b.tx, T, USER, [])).size).toBe(0);
      expect(a.calls.length + b.calls.length).toBe(0);
    });

    it("una sentencia, atada al consultorio y a AUTHOR; devuelve solo autor y si administra, nunca contenido", async () => {
      const { tx, calls } = fakeTx([
        { id: "e-ana", createdById: ANA, role: "PRACTITIONER", archivedAt: null, hasMember: true, fullName: "Ana" },
        { id: "e-gone", createdById: "u-gone", role: "PRACTITIONER", archivedAt: new Date(), hasMember: true, fullName: "Gon" },
        { id: "e-orphan", createdById: "u-x", role: null, archivedAt: null, hasMember: false, fullName: null },
        // el propio del viewer nunca bloquea (aunque la sentencia lo devolviera)
        { id: "e-beto", createdById: BETO, role: "PRACTITIONER", archivedAt: null, hasMember: true, fullName: "Beto" },
      ]);
      const m = await privateExerciseBlockersInTx(tx, T, USER, ["e-ana", "e-gone", "e-orphan", "e-beto", "e-ana"]);
      expect(calls).toHaveLength(1);
      expect(calls[0].text).toMatch(/FROM "Exercise" e/);
      expect(calls[0].text).toMatch(/e\."tenantId" = \$1/);
      expect(calls[0].text).toMatch(/e\."audience" = 'AUTHOR'/);
      expect(calls[0].values).toEqual([T, ["e-ana", "e-gone", "e-orphan", "e-beto"]]);
      expect(Object.fromEntries(m)).toEqual({
        "e-ana": { authorName: "Ana", authorManages: true },
        "e-gone": { authorName: "Gon", authorManages: false },
        "e-orphan": { authorName: null, authorManages: false },
      });
    });

    it("sin usuario (anon): todos los AUTHOR bloquean", async () => {
      const { tx } = fakeTx([
        { id: "e1", createdById: ANA, role: "OWNER", archivedAt: null, hasMember: true, fullName: "Ana" },
      ]);
      expect([...(await privateExerciseBlockersInTx(tx, T, NO_VIEWER, ["e1"])).keys()]).toEqual(["e1"]);
    });
  });
});

describe("[CF6-EJP-K6] firma de 2 argumentos intacta", () => {
  it("resolveCapabilities.length = 2 (vertical, overrides y viewer con default)", () => {
    expect(resolveCapabilities.length).toBe(2);
  });

  it("2 argumentos = 5 con los defaults explícitos", () => {
    for (const p of PLANS) {
      expect(resolveCapabilities(p, T)).toEqual(
        resolveCapabilities(p, T, "KINESIOLOGY", { moduleGrants: [], moduleRevokes: [] }, NO_VIEWER)
      );
    }
  });
});
