/**
 * [CF6-SUPG] CF6c W1 · SUP-G · mutaciones en memoria del guard C-ARC6 + C-SUP9 (ADR-054, «nada se borra en duro» con una
 * única excepción: la supresión a pedido del titular).
 *
 * `tests/unit/arc-no-hard-delete.test.ts` mira el árbol real. `[ARC-G7..G9]` nacieron `it.fails` en W1 (sin el módulo) y
 * INT-W2 los dio vuelta cuando SUP-ERASE (W2a) y SUP-PLAT (W2b) escribieron el módulo y su importador. Un guard en verde no
 * distingue «pasa por la razón correcta» de «pasa porque está roto»: este archivo lo cierra con los predicados REALES del
 * guard (los importa del test, no los copia) sobre el árbol real más archivos sintéticos:
 *   - `[CF6-SUPG0]` el árbol real da el mismo veredicto que el control positivo (todos los predicados);
 *   - `[CF6-SUPG1]` la tabla ERASURE es coherente (modelos del schema, sin repetidos, fuera de la allowlist general);
 *   - `[CF6-SUPG2]` control positivo: el módulo de C-SUP4/C-SUP6 tal como lo pide el contrato pasa TODOS los guards;
 *   - `[CF6-SUPG3..7]` las mutaciones de ZA: un borrado fuera del módulo cae, un segundo importador cae, una cantidad
 *     distinta cae, reescribir el audit afuera cae, un bucket sin resolver cae y un export `delete*` cae.
 *   - `[CF6-SUP-ZF1-11]` (cierre Z, ZA-6): los cinco bypass que ZA dejó en verde ahora caen (corchetes con el nombre
 *     literal, cliente desestructurado, `UPDATE "AuditEvent"` crudo, `auditEvent.upsert` e `import(\`…\`)`).
 * Los archivos sintéticos REEMPLAZAN al real si ya existe (por `rel`): sigue valiendo cuando W2 escriba el módulo.
 */
import { describe, it, expect } from "vitest";

// Con la marca, `arc-no-hard-delete.test.ts` exporta sus predicados sin registrar sus tests (si no, correrían acá también).
// El import es dinámico para que la marca quede puesta antes de evaluar el módulo (un import estático se iza).
// La marca se saca enseguida: si un pool sin aislamiento reusara el proceso, el guard real no puede quedar silenciado.
(globalThis as { __ARC_G_AS_LIBRARY__?: boolean }).__ARC_G_AS_LIBRARY__ = true;
const g = await import("./arc-no-hard-delete.test");
delete (globalThis as { __ARC_G_AS_LIBRARY__?: boolean }).__ARC_G_AS_LIBRARY__;

const PRIVACY = "lib/platform-privacy.ts";
const PORTAL_ERASURE = "lib/portal-erasure.ts";

/** El árbol real con `files` agregados o reemplazados por ruta (cada fuente pasa por el mismo `stripComments`). */
function tree(files: Record<string, string>): import("./arc-no-hard-delete.test").Source[] {
  const over = new Map(Object.entries(files).map(([rel, src]) => [rel, g.stripComments(src)]));
  const base = g.SOURCES.filter((f) => !over.has(f.rel));
  return [...base, ...[...over].map(([rel, src]) => ({ rel, src }))];
}

/**
 * El módulo de supresión sintético: un borrado de Prisma por cada fila de `rows` (con `delete` para `userProfile`, como
 * C-SUP4 paso 12), el `auditEvent.updateMany` del paso 8 y el `storageRemove("practice-assets", …)` de C-SUP6.4.
 */
function erasureModule(rows: readonly { model: string; n: number }[] = g.ERASURE, extra = ""): string {
  const calls = rows.flatMap(({ model, n }) =>
    Array.from({ length: n }, (_, i) => `  await tx.${model}.${model === "userProfile" ? "delete" : "deleteMany"}({ where: { id: ids[${i}] } });`),
  );
  return [
    'import "server-only";',
    'import { storageRemove } from "@/lib/storage-internal";',
    "// Este comentario nombra tx.patient.deleteMany y @/lib/patient-erasure-internal: no cuenta.",
    "export async function executePatientErasureInTx(tx: any, ids: string[]) {",
    ...calls,
    '  await tx.auditEvent.updateMany({ where: { entityId: ids[0] }, data: { payload: null } });',
    "}",
    "export async function finalizePatientErasure(key: string) {",
    '  await storageRemove("practice-assets", [key]);',
    "}",
    extra,
  ].join("\n");
}

const privacyImporter = (extra = "") =>
  ['"use server";', 'import { executePatientErasureInTx } from "@/lib/patient-erasure-internal";', "export async function executeErasure() {}", extra].join(
    "\n",
  );

/** El árbol que W2 tiene que dejar: módulo + único importador. */
const good = (over: Record<string, string> = {}) => tree({ [g.ERASURE_FILE]: erasureModule(), [PRIVACY]: privacyImporter(), ...over });

/**
 * Los predicados de G1, G2, G4a, G5, G7, G8 y G9 sobre un árbol, perezosos: cada caso calcula solo los que lee (G4a y G5
 * barren todo el árbol con regex por archivo y, calculados siempre, llevaban la suite de 2 s a 16 s). `toEqual` contra
 * el objeto entero los evalúa todos.
 */
function verdict(sources: readonly import("./arc-no-hard-delete.test").Source[]) {
  let sites: Map<string, number> | undefined;
  const s = () => (sites ??= g.deleteSites(sources));
  return {
    get g1() {
      return g.archivableHits(s());
    },
    get g2() {
      const { unexpected, stale } = g.allowlistDiff(s());
      return [...unexpected, ...stale.map((k) => `stale ${k}`)];
    },
    get g4a() {
      return g.storageRemoveViolations(sources);
    },
    get g5() {
      return g.forbiddenDeleteExports(sources);
    },
    get g7() {
      return g.erasureGot(s());
    },
    get g8() {
      return g.erasureImporters(sources);
    },
    get g9() {
      return g.auditRewriters(sources);
    },
    get g10() {
      return g.destructuredClients(sources);
    },
  };
}

/** Todos los predicados evaluados (para comparar el veredicto completo). */
const all = (v: ReturnType<typeof verdict>) => ({ g1: v.g1, g2: v.g2, g4a: v.g4a, g5: v.g5, g7: v.g7, g8: v.g8, g9: v.g9, g10: v.g10 });

const passing = () => ({ g1: [], g2: [], g4a: [], g5: [], g7: g.erasureExpected(), g8: [PRIVACY], g9: [g.ERASURE_FILE], g10: [] });

describe("[CF6-SUPG] guard de la supresión (C-SUP9): mutaciones de ZA sobre los predicados reales", () => {
  // CF6c INT-W2 (18-nov): nació como testigo de que [ARC-G7..G9] fallaban solo por la ausencia del módulo (`it.runIf`
  // sin el archivo). Con el módulo y su importador en el árbol, INT-W2 los dio vuelta a `it`; ahora el testigo es el
  // veredicto completo del árbol REAL: igual al del control positivo (nada de más, nada de menos en ningún predicado).
  it("[CF6-SUPG0] el árbol real (módulo de SUP-ERASE + importador de SUP-PLAT) pasa todos los guards", () => {
    expect(all(verdict(g.SOURCES))).toEqual(passing());
  });

  it("[CF6-SUPG1] la tabla ERASURE es coherente: modelos del schema, sin repetidos, n ≥ 1, fuera de la allowlist general", () => {
    expect(g.ERASURE_REASON.length).toBeGreaterThan(0);
    expect(g.ERASURE.filter((r) => !g.MODELS.has(r.model)).map((r) => r.model)).toEqual([]);
    expect(new Set(g.ERASURE.map((r) => r.model)).size).toBe(g.ERASURE.length);
    expect(g.ERASURE.filter((r) => !Number.isInteger(r.n) || r.n < 1)).toEqual([]);
    expect(g.ALLOWLIST.filter((r) => r.file === g.ERASURE_FILE)).toEqual([]);
    // Los archivables que solo la supresión puede borrar (C-SUP4 pasos 8 y 12): todo lo demás de ARCHIVABLE sigue prohibido.
    expect(g.ERASURE.filter((r) => g.ARCHIVABLE.has(r.model)).map((r) => r.model).sort()).toEqual(["booking", "patient", "payment", "userProfile"]);
    // P0C-11: CF6a, CF6b y CF6c no abren la allowlist general. GA SIT-IMG (C6 W1b) suma una: el puntero de la foto del
    // sitio (`TenantSiteImage`, M42 sin archivedAt) se borra al reemplazar, como el logo se pone en NULL.
    expect(g.ALLOWLIST.length).toBe(30);
  });

  it("[CF6-SUPG2] control positivo: el módulo de C-SUP4/C-SUP6 con su único importador pasa todos los guards", () => {
    expect(all(verdict(good()))).toEqual(passing());
    // P0C-11 b: el bucket con `const` local también se resuelve.
    const local = erasureModule().replace('storageRemove("practice-assets", [key])', "storageRemove(PHOTO_BUCKET, [key])") + '\nconst PHOTO_BUCKET = "practice-assets";';
    expect(verdict(good({ [g.ERASURE_FILE]: local })).g4a).toEqual([]);
  });

  describe("[CF6-SUPG3] un borrado fuera del módulo cae", () => {
    it("modelo de ERASURE no archivable (favorite) en otro archivo → [ARC-G2]", () => {
      const v = verdict(good({ [PORTAL_ERASURE]: "export async function f(tx: any) { await tx.favorite.deleteMany({}); }" }));
      expect(v.g2).toEqual([`${PORTAL_ERASURE}|favorite ×1 (allowlist ×0)`]);
      expect(v.g7).toEqual(g.erasureExpected());
    });

    it("modelo archivable (patient) en el importador → [ARC-G1]", () => {
      const v = verdict(good({ [PRIVACY]: privacyImporter("export async function x(tx: any) { await tx.patient.delete({ where: { id: '1' } }); }") }));
      expect(v.g1).toEqual([`${PRIVACY}|patient`]);
    });

    it("el mismo módulo con otro nombre → [ARC-G1], [ARC-G2] y [ARC-G7] caen", () => {
      // INT-W2 (SUP-ERASE-H10): con el módulo real en el árbol, `g7` lo vería; se saca para simular «solo existe la copia».
      const v = verdict(tree({ "lib/patient-erasure-v2-internal.ts": erasureModule(), [PRIVACY]: privacyImporter() }).filter((f) => f.rel !== g.ERASURE_FILE));
      expect(v.g1.sort()).toEqual(["booking", "patient", "payment", "userProfile"].map((m) => `lib/patient-erasure-v2-internal.ts|${m}`));
      expect(v.g2.length).toBeGreaterThan(0);
      expect(v.g7).toEqual([]);
    });

    it("un borrado de más de un modelo de la allowlist en su archivo (favourites ×2) → [ARC-G2]", () => {
      const sites = g.deleteSites(good());
      sites.set("lib/favourites.ts|favorite", 2);
      expect(g.allowlistDiff(sites).unexpected).toEqual(["lib/favourites.ts|favorite ×2 (allowlist ×1)"]);
    });
  });

  describe("[CF6-SUPG4] un segundo importador cae", () => {
    const second: Record<string, string> = {
      "alias @/": 'import { executePatientErasureInTx } from "@/lib/patient-erasure-internal";',
      "ruta relativa": 'import { executePatientErasureInTx } from "./patient-erasure-internal";',
      "relativa con .ts": "import { executePatientErasureInTx } from '../lib/patient-erasure-internal.ts';",
      "import() dinámico": 'export async function f() { const m = await import("@/lib/patient-erasure-internal"); return m; }',
      "re-export": 'export { executePatientErasureInTx } from "./patient-erasure-internal";',
      "import de efecto": 'import "@/lib/patient-erasure-internal";',
    };
    for (const [label, line] of Object.entries(second)) {
      it(`${label} → [ARC-G8]`, () => {
        const v = verdict(good({ [PORTAL_ERASURE]: line }));
        expect(v.g8.sort()).toEqual([PORTAL_ERASURE, PRIVACY].sort());
      });
    }

    it("sin importador (Plataforma lo dejó de usar) → [ARC-G8]", () => {
      expect(verdict(good({ [PRIVACY]: '"use server";\nexport async function executeErasure() {}' })).g8).toEqual([]);
    });

    it("no cuentan: un comentario, un string que no es import ni un módulo vecino (`-types`, `-scope-internal`)", () => {
      const v = verdict(
        good({
          [PORTAL_ERASURE]: [
            "// import { x } from \"@/lib/patient-erasure-internal\";",
            'import type { ErasureResult } from "@/lib/patient-erasure-types";',
            'import { classify } from "@/lib/patient-erasure-scope-internal";',
            'const label = "lib/patient-erasure-internal.ts";',
          ].join("\n"),
        }),
      );
      expect(v.g8).toEqual([PRIVACY]);
    });
  });

  describe("[CF6-SUPG5] una cantidad distinta cae ([ARC-G7], ratchet en los dos sentidos)", () => {
    const withN = (model: string, n: number) => g.ERASURE.map((r) => (r.model === model ? { model, n } : r));
    const cases: [string, { model: string; n: number }[]][] = [
      ["emailLog ×2 (falta uno)", withN("emailLog", 2)],
      ["booking ×2 (uno de más)", withN("booking", 2)],
      ["notification ×3", withN("notification", 3)],
      ["sin userProfile.delete", g.ERASURE.filter((r) => r.model !== "userProfile")],
      ["un modelo fuera de ERASURE (coverage)", [...g.ERASURE, { model: "coverage", n: 1 }]],
      ["un modelo de HC (clinicalNote)", [...g.ERASURE, { model: "clinicalNote", n: 1 }]],
    ];
    for (const [label, rows] of cases) {
      it(label, () => {
        const v = verdict(good({ [g.ERASURE_FILE]: erasureModule(rows) }));
        expect(v.g7).not.toEqual(g.erasureExpected());
        expect(v.g7).toEqual(rows.map((r) => `${r.model}×${r.n}`).sort());
        // [ARC-G2] no mira el módulo (P0C-11 a): solo [ARC-G7] lo ve, por eso tiene que ser exacto.
        expect(v.g2).toEqual([]);
      });
    }
  });

  describe("[CF6-SUPG6] reescribir el audit del consultorio fuera del módulo cae ([ARC-G9])", () => {
    it("auditEvent.update en Plataforma", () => {
      const v = verdict(good({ [PRIVACY]: privacyImporter("export async function x(tx: any) { await tx.auditEvent.update({ where: { id: '1' }, data: {} }); }") }));
      expect(v.g9.sort()).toEqual([g.ERASURE_FILE, PRIVACY].sort());
    });

    it("el módulo sin el updateMany del paso 8", () => {
      const src = erasureModule().replace(/^.*auditEvent\.updateMany.*$/m, "");
      expect(verdict(good({ [g.ERASURE_FILE]: src })).g9).toEqual([]);
    });
  });

  describe("[CF6-SUP-ZF1-11] ZA-6: los bypass que dejaban el guard en verde ahora caen", () => {
    it("corchetes con el nombre literal (`tx[\"booking\"].deleteMany`) → [ARC-G1]", () => {
      const v = verdict(good({ [PORTAL_ERASURE]: 'export async function f(tx: any) { await tx["booking"].deleteMany({}); }' }));
      expect(v.g1).toEqual([`${PORTAL_ERASURE}|booking`]);
      const tpl = verdict(good({ [PORTAL_ERASURE]: "export async function f(tx: any) { await tx[`favorite`].delete({ where: { id: '1' } }); }" }));
      expect(tpl.g2).toEqual([`${PORTAL_ERASURE}|favorite ×1 (allowlist ×0)`]);
    });

    it("cliente desestructurado (`const { booking } = tx`) → [ARC-G10]; desestructurar un resultado no cuenta", () => {
      const v = verdict(
        good({ [PORTAL_ERASURE]: "export async function f(tx: any) {\n  const { booking } = tx;\n  await booking.deleteMany({});\n}" }),
      );
      expect(v.g10).toEqual([`${PORTAL_ERASURE}|const { booking } = tx`]);
      const ok = verdict(
        good({ [PORTAL_ERASURE]: "export async function f(db: any) {\n  const { count } = await db.booking.updateMany({});\n  const { a } = db?.x ?? {};\n  return count + a;\n}" }),
      );
      expect(ok.g10).toEqual([]);
    });

    it("`UPDATE \"AuditEvent\"` crudo y `auditEvent.upsert` fuera del módulo → [ARC-G9]", () => {
      const raw = verdict(good({ [PRIVACY]: privacyImporter('export async function x(tx: any) { await tx.$executeRaw`UPDATE "AuditEvent" SET payload = NULL`; }') }));
      expect(raw.g9.sort()).toEqual([g.ERASURE_FILE, PRIVACY].sort());
      const up = verdict(good({ [PORTAL_ERASURE]: "export async function x(tx: any) { await tx.auditEvent.upsert({ where: { id: '1' }, create: {}, update: {} }); }" }));
      expect(up.g9.sort()).toEqual([g.ERASURE_FILE, PORTAL_ERASURE].sort());
    });

    it("`import(\`…\`)` con backtick → [ARC-G8]", () => {
      const v = verdict(good({ [PORTAL_ERASURE]: "export async function f() { return import(`@/lib/patient-erasure-internal`); }" }));
      expect(v.g8.sort()).toEqual([PORTAL_ERASURE, PRIVACY].sort());
    });
  });

  describe("[CF6-SUPG7] storage y exports del módulo", () => {
    it("storageRemove con bucket sin resolver o \"patient-files\" → [ARC-G4a] (P0C-11 b)", () => {
      const param = erasureModule().replace('storageRemove("practice-assets", [key])', "storageRemove(bucket, [key])");
      expect(verdict(good({ [g.ERASURE_FILE]: param })).g4a).toEqual([`${g.ERASURE_FILE}: storageRemove(bucket) → null`]);
      const files = erasureModule().replace('"practice-assets"', '"patient-files"');
      expect(verdict(good({ [g.ERASURE_FILE]: files })).g4a).toEqual([`${g.ERASURE_FILE}: storageRemove("patient-files") → patient-files`]);
    });

    for (const name of ["deletePatient", "deleteAccount", "deleteUserProfile"]) {
      it(`export ${name} → [ARC-G5]`, () => {
        const v = verdict(good({ [g.ERASURE_FILE]: erasureModule(g.ERASURE, `export async function ${name}() {}`) }));
        expect(v.g5).toEqual([`${g.ERASURE_FILE}|${name}`]);
      });
    }
  });
});
