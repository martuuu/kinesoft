/**
 * LEG-K (CF6c W1, §36 Anexo C §C.4 y §C.6): contratos puros del versionado de los legales en `lib/legal.ts`.
 *
 * Es la segunda de las tres capas de L5 («bloqueo del bump prematuro»): la acción del aviso no avisa con menos de 15
 * días (LEG-NOTICE), ESTE test impide subir una versión con fecha futura o sin su fila de historial, y el gate
 * `pre.LEG.notice` del precheck lee en prod que el aviso de esa versión se completó (handoff LEG-K → INT-W1).
 *
 *   [CF6-LEG-K1] `LEGAL_VERSION` = la última fila de `LEGAL_HISTORY` (subir la versión sin su fila = rojo); el historial va
 *                ordenado, sin repetidos, y solo la fila inicial tiene `noticeCompletedOn = null`.
 *   [CF6-LEG-K2] ninguna versión con fecha futura (hoy en AR): un `LEGAL_VERSION` adelantado no se puede mergear.
 *   [CF6-LEG-K3] cada versión posterior a la inicial entra en vigencia ≥ 15 días después de completado su aviso.
 *   [CF6-LEG-K4] `LEGAL_NEXT`, si existe, es posterior a `LEGAL_VERSION`, con estado `draft` | `announced` y su label.
 *   [CF6-LEG-K5] `lib/legal.ts` sigue PURO y sin imports (bundle público y el `tsx` del precheck lo importan por ruta
 *                relativa); el borrado de fichas sale apagado y `LEGAL_ENTITY` suma `aaipRegistration`.
 *
 * Fechas: las versiones son claves `YYYY-MM-DD`; la aritmética de días se hace sobre medianoche UTC de esa clave (no
 * sobre el reloj del host) y «hoy» sale de `toARDateKey` (AGENTS §4: nada de `toISOString().slice(0,10)` sobre `now`).
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, expectTypeOf, it } from "vitest";
import {
  LEGAL_ENTITY,
  LEGAL_HISTORY,
  LEGAL_NEXT,
  LEGAL_NOTICE_MIN_DAYS,
  LEGAL_VERSION,
  TENANT_RECORD_ERASURE_ENABLED,
  type LegalAcceptVia,
} from "@/lib/legal";
import { toARDateKey } from "@/lib/datetime-ar";

const ROOT = join(__dirname, "..", "..");
/**
 * `LEGAL_HISTORY` es `as const` (hoy su única fila tiene `noticeCompletedOn: null` literal): se ensancha al tipo que va a
 * tener con el push B para que los chequeos de las filas futuras compilen hoy.
 */
const HISTORY: readonly { version: string; noticeCompletedOn: string | null }[] = LEGAL_HISTORY;
const DAY_KEY = /^\d{4}-\d{2}-\d{2}$/;

/** `YYYY-MM-DD` + n días, sobre medianoche UTC de la clave (independiente del TZ del host). */
function addDays(key: string, n: number): string {
  const t = Date.parse(`${key}T00:00:00Z`);
  if (Number.isNaN(t)) throw new Error(`clave de fecha inválida: ${key}`);
  return new Date(t + n * 86_400_000).toISOString().slice(0, 10);
}

/** Las claves válidas son fechas reales (no «2026-02-30»). */
function isRealDay(key: string): boolean {
  return DAY_KEY.test(key) && addDays(key, 0) === key;
}

describe("[CF6-LEG-K] versionado de los legales (lib/legal.ts)", () => {
  it("[CF6-LEG-K1] LEGAL_VERSION es la última fila de LEGAL_HISTORY; historial ordenado y solo la inicial sin aviso", () => {
    expect(HISTORY.length).toBeGreaterThanOrEqual(1);
    expect(HISTORY[HISTORY.length - 1].version).toBe(LEGAL_VERSION);
    // La fila inicial es la v1 vigente desde el 31-oct (la que aceptaron todos antes de CF6c) y no tuvo aviso.
    expect(LEGAL_HISTORY[0]).toEqual({ version: "2026-10-31", noticeCompletedOn: null });
    const versions = HISTORY.map((h) => h.version);
    expect(new Set(versions).size).toBe(versions.length);
    for (let i = 0; i < HISTORY.length; i++) {
      const h = HISTORY[i];
      expect(isRealDay(h.version), h.version).toBe(true);
      if (i > 0) {
        expect(h.version > HISTORY[i - 1].version, h.version).toBe(true);
        // Solo la inicial puede no tener aviso: toda versión posterior se publicó con el aviso de 15 días completo.
        expect(h.noticeCompletedOn, h.version).not.toBeNull();
      }
    }
  });

  it("[CF6-LEG-K2] ninguna versión del historial (ni la vigente) tiene fecha futura en AR", () => {
    const todayAr = toARDateKey(new Date());
    expect(LEGAL_VERSION <= todayAr, `LEGAL_VERSION ${LEGAL_VERSION} > hoy ${todayAr}`).toBe(true);
    for (const h of HISTORY) {
      expect(h.version <= todayAr, h.version).toBe(true);
      if (h.noticeCompletedOn !== null) expect(h.noticeCompletedOn <= todayAr, h.noticeCompletedOn).toBe(true);
    }
  });

  it("[CF6-LEG-K3] cada versión posterior a la inicial entra en vigencia ≥ 15 días después de completar el aviso", () => {
    expect(LEGAL_NOTICE_MIN_DAYS).toBe(15);
    for (const h of HISTORY.slice(1)) {
      const done = h.noticeCompletedOn;
      expect(done, h.version).not.toBeNull();
      expect(isRealDay(done!), `${h.version}: ${done}`).toBe(true);
      expect(h.version >= addDays(done!, LEGAL_NOTICE_MIN_DAYS), `${h.version} < ${done} + 15 días`).toBe(true);
    }
    // Autotest de la aritmética (si `addDays` se rompe, K3 daría verde de mentira).
    expect(addDays("2026-12-16", 15)).toBe("2026-12-31");
    expect(addDays("2026-02-20", 15)).toBe("2026-03-07");
    expect(isRealDay("2026-02-30")).toBe(false);
  });

  it("[CF6-LEG-K4] LEGAL_NEXT (si existe) es posterior a la vigente, con estado draft | announced y su label", () => {
    if (LEGAL_NEXT === null) return;
    expect(isRealDay(LEGAL_NEXT.version), LEGAL_NEXT.version).toBe(true);
    expect(LEGAL_NEXT.version > LEGAL_VERSION, `${LEGAL_NEXT.version} <= ${LEGAL_VERSION}`).toBe(true);
    expect(["draft", "announced"]).toContain(LEGAL_NEXT.status);
    expect(LEGAL_NEXT.label.trim().length).toBeGreaterThan(0);
    expect(HISTORY.some((h) => h.version === LEGAL_NEXT!.version)).toBe(false);
    // CF6c: el v2 entra como borrador (push A lo pasa a `announced` con el OK del abogado; C-LEG6).
    expect(LEGAL_NEXT).toEqual({
      version: "2026-12-31",
      label: "Versión 2 · vigente desde el 31 de diciembre de 2026",
      status: "draft",
    });
  });

  it("[CF6-LEG-K5] lib/legal.ts sin imports; borrado de fichas apagado; aaipRegistration y portal_reaccept", () => {
    const src = readFileSync(join(ROOT, "lib/legal.ts"), "utf8");
    expect(src).not.toMatch(/^\s*import\s/m);
    expect(src).not.toMatch(/^\s*export\s[^\n;]*\sfrom\s+["']/m);
    expect(src).not.toMatch(/\brequire\(/);
    expect(src).not.toMatch(/\bimport\(/);
    // C-SUP12 / D-CF6-C1: `true` recién en el push B (vigencia del v2). Mientras tanto se suprime solo la cuenta.
    expect(TENANT_RECORD_ERASURE_ENABLED).toBe(false);
    // C-LEG8: el número de inscripción en la AAIP lo da Martin para el push A; hasta entonces null (nunca inventado).
    expect(LEGAL_ENTITY.aaipRegistration).toBeNull();
    expectTypeOf(LEGAL_ENTITY.aaipRegistration).toEqualTypeOf<string | null>();
    // C-LEG4: la re-aceptación del portal registra su propia vía.
    expectTypeOf<"portal_reaccept">().toMatchTypeOf<LegalAcceptVia>();
    expect(src).toMatch(/\|\s*"portal_reaccept"/);
  });
});
