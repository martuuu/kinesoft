/**
 * [CF6-PSM-JG] CF6b W1 · PSM-T · guard estático de C-PSM14 (ADR-052, M38 `cf6_plan_sena_multa`). Diseño:
 * `wip-20/cf6-design-psm.md` §B.3 C-PSM14 y enmiendas P0-8 / P0-15. Molde: `tests/unit/cf6-exercise-read-guard.test.ts`
 * (escanea `lib/` y `app/` SIN comentarios: un comentario que explica la regla no es una violación).
 *
 * C-PSM14 (literal): «Ninguna sentencia une `BookingFee` con `AbsenceFeeRule` por JOIN interno. Hoy lo hacen
 * `lib/portal-account-internal.ts:252` y `lib/portal-payments-internal.ts:917`, y dejarían afuera los cargos de plan: pasan a
 * LEFT JOIN a las dos reglas con `COALESCE(r."chargeViaMp", pr."chargeViaMp", false)`. Ninguna sentencia nueva une
 * `OnlineChargeAllocation` con `OnlineCharge` por JOIN interno fuera de una allowlist: el reparto P5 (Caja y su copia de
 * Reportes) y las lecturas por `chargeId`. Las que hoy lo hacen y tienen que ver las dos fuentes: `planMoneyByProgramInTx`,
 * el cobro a mano (`lib/bookings.ts:2365-2375`) y `planCovered` del webhook (`lib/mp-connect/consume.ts:590`).»
 *
 *   [CF6-PSM-JG1] (guarda) fuera de los dos archivos del portal, ninguna sentencia une `BookingFee` con `AbsenceFeeRule` por
 *                 JOIN interno. Verde hoy: es el ratchet para que nadie sume una tercera.
 *   [CF6-PSM-JG2] (PSM-PORT, dado vuelta en W2c) los dos del portal pasan a LEFT JOIN a `AbsenceFeeRule` y a `PlanPolicyRule` con
 *                 `COALESCE(r."chargeViaMp", pr."chargeViaMp", false)`.
 *   [CF6-PSM-JG3] (guarda) todo JOIN interno de `OnlineChargeAllocation` con `OnlineCharge` (por `chargeId`, en cualquier
 *                 orientación) está en ALLOW (reparto P5 de Caja y de Reportes) o en MUST_FIX (los que W2 cambia). Uno nuevo
 *                 rompe el test. Verde hoy.
 *   [CF6-PSM-JG4] (PSM-PAY, dado vuelta en W2a) `planMoneyByProgramInTx` (`lib/plan-payments-internal.ts`) y el `planCovered` del
 *                 webhook (`consumeConnectWebhook`, `lib/mp-connect/consume.ts`) ya no unen la asignación con el cobro por
 *                 JOIN interno (ven la fuente `depositId`).
 *   [CF6-PSM-JG5] (PSM-BK; lo dio vuelta PSM-PORT, dueña del archivo, en W2c) el cobro a mano de `toggleBilling` (`lib/bookings.ts`, `planAllocatedCents` y
 *                 `planCreditCents`) tampoco.
 *
 * Las lecturas por `chargeId` sin JOIN (P0-8: `plan-payments-staff.ts:249`, `plan-payments-internal.ts:852/:895/:483`, …)
 * no son JOIN: no entran al escaneo. Regrabar ALLOW es del integrador, cada fila con su motivo.
 */
import { describe, it, expect } from "vitest";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const ROOT = join(__dirname, "..", "..");
// CF6b W2: los `it.fails` de PSM-T (JG2 / JG4 / JG5) ya están dados vuelta (JG4 PSM-PAY; JG2 y JG5 PSM-PORT, dueña del
// archivo: JG5 pasaba desde PSM-BK). Sin pendientes, sin `itFails`.

function walk(dir: string, acc: string[] = []): string[] {
  if (!existsSync(dir)) return acc;
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name.startsWith(".")) continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, acc);
    else if (/\.(ts|tsx)$/.test(name)) acc.push(p);
  }
  return acc;
}

/** Saca comentarios respetando strings y templates (con `${…}` anidados). Copia de `cf6-exercise-read-guard.test.ts`. */
function stripComments(src: string): string {
  let out = "";
  let mode: "code" | "sq" | "dq" | "tpl" | "line" | "block" = "code";
  const tplBraces: number[] = [];
  let braces = 0;
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    const d = src[i + 1];
    if (mode === "line") {
      if (c === "\n") {
        mode = "code";
        out += c;
      }
      continue;
    }
    if (mode === "block") {
      if (c === "*" && d === "/") {
        mode = "code";
        i++;
      } else if (c === "\n") out += c;
      continue;
    }
    if (mode === "sq" || mode === "dq") {
      out += c;
      if (c === "\\") {
        out += d ?? "";
        i++;
      } else if (c === "\n" || (mode === "sq" ? c === "'" : c === '"')) mode = "code";
      continue;
    }
    if (mode === "tpl") {
      out += c;
      if (c === "\\") {
        out += d ?? "";
        i++;
      } else if (c === "`") mode = "code";
      else if (c === "$" && d === "{") {
        out += d;
        i++;
        braces++;
        tplBraces.push(braces);
        mode = "code";
      }
      continue;
    }
    if (c === "/" && d === "/") {
      mode = "line";
      i++;
      continue;
    }
    if (c === "/" && d === "*") {
      mode = "block";
      i++;
      continue;
    }
    out += c;
    if (c === "\\") {
      out += d ?? "";
      i++;
    } else if (c === "'") mode = "sq";
    else if (c === '"') mode = "dq";
    else if (c === "`") mode = "tpl";
    else if (c === "{") braces++;
    else if (c === "}") {
      if (tplBraces.length > 0 && tplBraces[tplBraces.length - 1] === braces) {
        tplBraces.pop();
        mode = "tpl";
      }
      braces--;
    }
  }
  return out;
}

type Src = { rel: string; code: string };
const SOURCES: Src[] = [...walk(join(ROOT, "lib")), ...walk(join(ROOT, "app"))].map((f) => ({
  rel: relative(ROOT, f).split("\\").join("/"),
  code: stripComments(readFileSync(f, "utf8")),
}));

/** La función (o const) que encierra el índice: la última declaración antes de `at`. */
function enclosingFn(code: string, at: number): string {
  const head = code.slice(0, at);
  // Solo declaraciones `function` (las arrow internas, p. ej. `runTx`, cambiarían de nombre sin cambiar de dueño).
  const re = /function\s+([A-Za-z0-9_$]+)/g;
  let name = "<módulo>";
  for (let m = re.exec(head); m; m = re.exec(head)) name = m[1];
  return name;
}
const lineOf = (code: string, at: number) => code.slice(0, at).split("\n").length;

/** La sentencia SQL que rodea el índice: del backtick anterior al siguiente (las sentencias del repo son templates). */
function statementAround(code: string, at: number): string {
  const start = code.lastIndexOf("`", at);
  const end = code.indexOf("`", at);
  return code.slice(start < 0 ? 0 : start, end < 0 ? code.length : end);
}

type Hit = { file: string; fn: string; line: number; kind: "inner" | "left" };

/** JOINs de `AbsenceFeeRule` en una sentencia que también nombra `BookingFee`. */
function feeRuleJoins(): Hit[] {
  const out: Hit[] = [];
  for (const s of SOURCES) {
    const re = /(LEFT\s+(?:OUTER\s+)?)?JOIN\s+"AbsenceFeeRule"/g;
    for (let m = re.exec(s.code); m; m = re.exec(s.code)) {
      if (!/"BookingFee"/.test(statementAround(s.code, m.index))) continue;
      out.push({ file: s.rel, fn: enclosingFn(s.code, m.index), line: lineOf(s.code, m.index), kind: m[1] ? "left" : "inner" });
    }
  }
  return out;
}

/**
 * JOINs entre `OnlineChargeAllocation` y `OnlineCharge` por `chargeId`, en las dos orientaciones
 * (`… "OnlineChargeAllocation" a JOIN "OnlineCharge" c ON … "chargeId"` y `… "OnlineCharge" c JOIN "OnlineChargeAllocation" a ON … "chargeId"`).
 * El ON se mira en la misma línea del JOIN (así está escrito todo el repo).
 */
function allocChargeJoins(): Hit[] {
  const out: Hit[] = [];
  for (const s of SOURCES) {
    const re = /(LEFT\s+(?:OUTER\s+)?)?JOIN\s+"(OnlineCharge|OnlineChargeAllocation)"\s+(?:AS\s+)?\w+\s+ON\b[^\n]*"chargeId"/g;
    for (let m = re.exec(s.code); m; m = re.exec(s.code)) {
      const stmt = statementAround(s.code, m.index);
      const other = m[2] === "OnlineCharge" ? /"OnlineChargeAllocation"/ : /"OnlineCharge"(?!Allocation)/;
      if (!other.test(stmt)) continue;
      out.push({ file: s.rel, fn: enclosingFn(s.code, m.index), line: lineOf(s.code, m.index), kind: m[1] ? "left" : "inner" });
    }
  }
  return out;
}

const key = (h: Pick<Hit, "file" | "fn">) => `${h.file}#${h.fn}`;

/** Los dos de C-PSM14 que PSM-PORT pasa a LEFT JOIN. */
const PORTAL_FEE_READERS = ["lib/portal-account-internal.ts", "lib/portal-payments-internal.ts"] as const;

/** P0-8 · allowlist (reparto P5 de Caja y su copia de Reportes): ven solo pagos del plan a propósito. */
const ALLOC_CHARGE_ALLOW: Record<string, string> = {
  "lib/caja-internal.ts#collectedLedgerInTx": "reparto P5 (planReal): la seña a mano no entra al reparto `plan` (C-PSM10)",
  "lib/reports/money-ledger-internal.ts#reportCollectedLedgerInTx": "copia de Reportes del reparto P5 (C-PSM10)",
};
/** P0-8 · los que hoy unen por JOIN interno y TIENEN que ver la fuente `depositId` (C-PSM14). Dueña en el valor. */
const ALLOC_CHARGE_MUST_FIX: Record<string, "PSM-PAY" | "PSM-BK"> = {
  "lib/plan-payments-internal.ts#planMoneyByProgramInTx": "PSM-PAY",
  "lib/mp-connect/consume.ts#consumeConnectWebhook": "PSM-PAY",
  "lib/bookings.ts#toggleBilling": "PSM-BK",
};

describe("[CF6-PSM-JG] C-PSM14: lecturas que tienen que ver los cargos de plan y la seña a mano", () => {
  it("[CF6-PSM-JG0] el escaneo encuentra los sitios que conoce P0-8 (si no, el resto pasa en vacío)", () => {
    const fee = feeRuleJoins().map((h) => h.file);
    for (const f of PORTAL_FEE_READERS) expect(fee, f).toContain(f);
    const alloc = allocChargeJoins().map(key);
    for (const k of Object.keys(ALLOC_CHARGE_ALLOW)) expect(alloc, k).toContain(k);
    expect(SOURCES.length).toBeGreaterThan(300);
  });

  it("[CF6-PSM-JG1] fuera del portal, ninguna sentencia une `BookingFee` con `AbsenceFeeRule` por JOIN interno", () => {
    const bad = feeRuleJoins().filter((h) => h.kind === "inner" && !(PORTAL_FEE_READERS as readonly string[]).includes(h.file));
    expect(bad).toEqual([]);
  });

  it("[CF6-PSM-JG2] PSM-PORT: los dos lectores del portal pasan a LEFT JOIN a las dos reglas con el COALESCE de `chargeViaMp`", () => {
    const hits = feeRuleJoins().filter((h) => (PORTAL_FEE_READERS as readonly string[]).includes(h.file));
    expect(hits.filter((h) => h.kind === "inner")).toEqual([]);
    for (const f of PORTAL_FEE_READERS) {
      const code = SOURCES.find((s) => s.rel === f)!.code;
      expect(code, f).toMatch(/LEFT\s+JOIN\s+"PlanPolicyRule"/);
      expect(code, f).toMatch(/COALESCE\(\s*r\."chargeViaMp"\s*,\s*pr\."chargeViaMp"\s*,\s*false\s*\)/);
    }
  });

  it("[CF6-PSM-JG3] todo JOIN interno de la asignación con el cobro está en la allowlist (P5) o en la lista que W2 cambia", () => {
    const inner = allocChargeJoins().filter((h) => h.kind === "inner");
    const unknown = inner.filter((h) => !(key(h) in ALLOC_CHARGE_ALLOW) && !(key(h) in ALLOC_CHARGE_MUST_FIX));
    expect(unknown).toEqual([]);
  });

  it("[CF6-PSM-JG4] PSM-PAY: `planMoneyByProgramInTx` y el `planCovered` del webhook ya no unen por JOIN interno", () => {
    const bad = allocChargeJoins().filter((h) => h.kind === "inner" && ALLOC_CHARGE_MUST_FIX[key(h)] === "PSM-PAY");
    expect(bad).toEqual([]);
  });

  it("[CF6-PSM-JG5] PSM-BK: el cobro a mano de `toggleBilling` (`planAllocatedCents`, `planCreditCents`) ya no une por JOIN interno", () => {
    const bad = allocChargeJoins().filter((h) => h.kind === "inner" && ALLOC_CHARGE_MUST_FIX[key(h)] === "PSM-BK");
    expect(bad).toEqual([]);
  });
});
