/**
 * [AUS-U1-*] BC3 W3 (C-AUS3, AUS-U1) · la pregunta del cargo por ausencia en el drawer, Turnos del paciente y el menú
 * de Inicio, con `hooks/use-booking-close.ts`.
 *
 * Lo que fija:
 * - el diálogo se abre DESPUÉS de que el intento (`save.run` / la transition) volvió, nunca adentro (molde
 *   `retryWithForce`, regla CF5-ZF6), y se reenvía la MISMA acción con `fee: { decision, quoteCents }`;
 * - cerrar = «No cobrar» (E7 / D-AUS-9);
 * - una multa nueva vuelve a preguntar; la MISMA multa ya contestada es error, sin loop;
 * - CERO bytes nuevos en el first load de `/agenda` (179,4 / 180 kB): el hook y su copy solo los importan chunks
 *   diferidos y no traen zod ni `lib/booking-fees-types` como valor.
 *
 * vitest corre React estable sin clics: la lógica va pura y el cableado de los tres llamadores, estático (AST).
 */
import { describe, expect, it } from "vitest";
import ts from "typescript";
import { readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import type { FeeDecision, FeePrompt } from "@/lib/booking-fees-types";
import { BOOKING_FEE_COPY } from "@/lib/booking-fees-types";
import {
  MAX_FEE_PROMPTS,
  askFeeWith,
  closeWithFee,
  feeDecisionOf,
  feePromptOf,
  feePromptToAsk,
  isFeePromptLoop,
  withFee,
} from "@/hooks/use-booking-close";
import { FEE_PROMPT_COPY, feePromptConfirm, feeSuccessText } from "@/components/agenda/booking-drawer/fee-prompt-copy";

const ROOT = process.cwd();
const read = (f: string) => readFileSync(resolve(ROOT, f), "utf8");

const DRAWER = "components/agenda/booking-drawer/index.tsx";
const TURNOS = "components/patients/profile/views/turnos-view.tsx";
const MENU = "components/dashboard/recent-patient-menu.tsx";
const HOOK = "hooks/use-booking-close.ts";
const COPY = "components/agenda/booking-drawer/fee-prompt-copy.ts";

function prompt(over: Partial<FeePrompt> = {}): FeePrompt {
  const quoteCents = over.quoteCents ?? 500000;
  return {
    bookingId: "b1",
    kind: "NO_SHOW",
    quoteCents,
    prepaidCents: 0,
    depositAppliedCents: 0,
    owedCents: quoteCents,
    title: BOOKING_FEE_COPY.promptTitle(quoteCents),
    line: null,
    chargeLabel: BOOKING_FEE_COPY.charge,
    skipLabel: BOOKING_FEE_COPY.skip,
    ...over,
  };
}

describe("[AUS-U1-1] copy del diálogo: lo arma el server, el cliente lo pasa a `useConfirm`", () => {
  it("[AUS-U1-1] Cobrar / No cobrar y la línea de la seña como mensaje (sin línea, sin mensaje)", () => {
    const withLine = prompt({ prepaidCents: 200000, depositAppliedCents: 200000, owedCents: 300000, line: BOOKING_FEE_COPY.promptDiscount(200000, 300000) });
    expect(feePromptConfirm(withLine)).toEqual({
      title: BOOKING_FEE_COPY.promptTitle(500000),
      message: BOOKING_FEE_COPY.promptDiscount(200000, 300000),
      confirmLabel: "Cobrar",
      cancelLabel: "No cobrar",
    });
    expect(feePromptConfirm(withLine).title).toBe(BOOKING_FEE_COPY.promptTitle(500000));
    expect(feePromptConfirm(prompt())).not.toHaveProperty("message");
    expect(feePromptConfirm(prompt({ line: BOOKING_FEE_COPY.promptRetained(900000) })).message).toBe(
      BOOKING_FEE_COPY.promptRetained(900000)
    );
  });

  it("[AUS-U1-1] el toast de éxito solo suma algo con «Cobrar» (voseo, formatARS, sin «→»)", () => {
    expect(feeSuccessText(null)).toBeNull();
    expect(feeSuccessText({ decision: { decision: "skip", quoteCents: 500000 } })).toBeNull();
    const t = feeSuccessText({ decision: { decision: "charge", quoteCents: 500000 } });
    expect(t).toBe(FEE_PROMPT_COPY.charged(500000));
    expect(t).toMatch(/^Se registró el cargo por ausencia de \$\s?5\.000\.$/);
    for (const s of [t!, FEE_PROMPT_COPY.loop]) expect(s).not.toContain("→");
  });
});

describe("[AUS-U1-2] la respuesta: cerrar = «No cobrar» (E7 / D-AUS-9)", () => {
  it("[AUS-U1-2] aceptar = charge; cancelar, Esc o fondo (false) = skip, siempre con la multa que se vio", async () => {
    const p = prompt({ quoteCents: 123400 });
    expect(feeDecisionOf(p, true)).toEqual({ decision: "charge", quoteCents: 123400 });
    expect(feeDecisionOf(p, false)).toEqual({ decision: "skip", quoteCents: 123400 });
    const seen: unknown[] = [];
    const closed = await askFeeWith(async (o) => {
      seen.push(o);
      return false;
    }, p);
    expect(closed).toEqual({ decision: "skip", quoteCents: 123400 });
    expect(seen).toEqual([feePromptConfirm(p)]);
    expect(await askFeeWith(async () => true, p)).toEqual({ decision: "charge", quoteCents: 123400 });
  });

  it("[AUS-U1-2] `withFee` suma la respuesta a los flags acumulados sin pisarlos", () => {
    const fee: FeeDecision = { decision: "skip", quoteCents: 1 };
    expect(withFee({ allowOverbooking: true }, fee)).toEqual({ allowOverbooking: true, fee });
    expect(withFee({ allowOverbooking: true }, undefined)).toEqual({ allowOverbooking: true });
  });
});

describe("[AUS-U1-3] el diálogo sale DESPUÉS del intento y se reenvía con `fee`", () => {
  it("[AUS-U1-3] primer intento sin fee → pregunta con el intento ya resuelto → segundo intento con la respuesta", async () => {
    const log: string[] = [];
    let inFlight = false;
    const p = prompt();
    const res = await closeWithFee(
      async (fee) => {
        inFlight = true;
        log.push(`attempt:${fee ? fee.decision : "none"}`);
        await Promise.resolve();
        inFlight = false;
        return fee ? { ok: true as const } : { ok: false as const, error: p.title, feePrompt: p };
      },
      (o) => feePromptOf(o),
      async (asked) => {
        expect(inFlight, "el diálogo no se abre con un intento en vuelo").toBe(false);
        log.push(`ask:${asked.quoteCents}`);
        return feeDecisionOf(asked, true);
      }
    );
    expect(log).toEqual(["attempt:none", "ask:500000", "attempt:charge"]);
    expect(res).toEqual({ outcome: { ok: true }, fee: { decision: "charge", quoteCents: 500000 }, unanswered: null });
  });

  it("[AUS-U1-3] sin pregunta (a tiempo, sin multa, otro error) no abre el diálogo", async () => {
    let asked = 0;
    const res = await closeWithFee(
      async () => ({ ok: false as const, error: "El turno cambió" }),
      (o) => feePromptOf(o),
      async (p) => {
        asked++;
        return feeDecisionOf(p, true);
      }
    );
    expect(asked).toBe(0);
    expect(res.unanswered).toBeNull();
    expect(res.fee).toBeUndefined();
  });
});

describe("[AUS-U1-4] multa cambiada = se vuelve a preguntar; la misma multa ya contestada = error sin loop", () => {
  it("[AUS-U1-4] la cotización cambió entre el diálogo y el reenvío: segunda pregunta con la nueva", async () => {
    const quotes = [500000, 600000];
    const asked: number[] = [];
    let call = 0;
    const res = await closeWithFee(
      async (fee) => {
        call++;
        if (call <= quotes.length) {
          const p = prompt({ quoteCents: quotes[call - 1] });
          return { ok: false as const, error: p.title, feePrompt: p };
        }
        return { ok: true as const, sent: fee };
      },
      (o) => feePromptOf(o),
      async (p) => {
        asked.push(p.quoteCents);
        return feeDecisionOf(p, false);
      }
    );
    expect(asked).toEqual([500000, 600000]);
    expect(res.unanswered).toBeNull();
    expect(res.fee).toEqual({ decision: "skip", quoteCents: 600000 });
  });

  it("[AUS-U1-4] el server repite la misma multa ya contestada: termina con `unanswered`, sin segunda pregunta", async () => {
    let asked = 0;
    const p = prompt();
    const res = await closeWithFee(
      async () => ({ ok: false as const, error: p.title, feePrompt: p }),
      (o) => feePromptOf(o),
      async (q) => {
        asked++;
        return feeDecisionOf(q, true);
      }
    );
    expect(asked).toBe(1);
    expect(res.unanswered).toEqual(p);
    expect(feePromptToAsk(res.outcome, res.fee)).toBeNull();
    expect(isFeePromptLoop(res.outcome, res.fee)).toBe(true);
  });

  it("[AUS-U1-4] tope: una multa que cambia siempre no pregunta más de MAX_FEE_PROMPTS veces", async () => {
    let asked = 0;
    let n = 0;
    const res = await closeWithFee(
      async () => {
        const p = prompt({ quoteCents: 100000 + ++n });
        return { ok: false as const, error: p.title, feePrompt: p };
      },
      (o) => feePromptOf(o),
      async (q) => {
        asked++;
        return feeDecisionOf(q, false);
      }
    );
    expect(asked).toBe(MAX_FEE_PROMPTS);
    expect(res.unanswered).not.toBeNull();
  });
});

describe("[AUS-U1-5] `feePromptOf` / `feePromptToAsk` sobre los resultados de las actions", () => {
  it("[AUS-U1-5] solo `{ ok: false, feePrompt }`", () => {
    const p = prompt();
    expect(feePromptOf({ ok: true, data: {} })).toBeNull();
    expect(feePromptOf({ ok: false, error: "x" })).toBeNull();
    expect(feePromptOf(null)).toBeNull();
    expect(feePromptOf({ ok: false, error: p.title, feePrompt: p })).toBe(p);
    expect(feePromptToAsk({ ok: false, error: p.title, feePrompt: p })).toBe(p);
    expect(feePromptToAsk({ ok: false, error: p.title, feePrompt: p }, { decision: "skip", quoteCents: 1 })).toBe(p);
    expect(feePromptToAsk({ ok: false, error: p.title, feePrompt: p }, { decision: "skip", quoteCents: p.quoteCents })).toBeNull();
    expect(isFeePromptLoop({ ok: false, error: "x" }, { decision: "skip", quoteCents: 1 })).toBe(false);
  });
});

// ── Cableado (estático, AST) ─────────────────────────────────────────────────────────────────────────────────────

/** Especificadores de imports de VALOR (los `import type` se borran al compilar). Mismo criterio que `[AS-0z]`. */
function staticValueSpecifiers(src: string): string[] {
  const out: string[] = [];
  const re = /^\s*(?:import|export)\s+(?!type\b)(?:[^;]*?\s+from\s+)?["']([^"']+)["']/gm;
  for (const m of src.matchAll(re)) out.push(m[1].replace(/\.(?:ts|tsx|js)$/, ""));
  return out;
}

const TRANSITION_CALLEE = /^(?:run|runRaw|start|startTransition)$/;

/**
 * Llamadas a `askFee(…)` / `close(…)` que quedan ADENTRO de la `fn` de una transition (`save.run`, `runRaw`,
 * `start`, `startTransition`): el diálogo abierto ahí no se pinta (CF5-ZF6). Devuelve las líneas que ofenden.
 */
function feeAskInsideTransition(rel: string, text = read(rel)): number[] {
  const sf = ts.createSourceFile(rel, text, ts.ScriptTarget.Latest, true, rel.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const bad: number[] = [];
  const calleeName = (e: ts.Expression): string | null =>
    ts.isIdentifier(e) ? e.text : ts.isPropertyAccessExpression(e) ? e.name.text : null;
  const visit = (n: ts.Node, inside: boolean) => {
    if (ts.isCallExpression(n)) {
      const name = calleeName(n.expression);
      if (inside && (name === "askFee" || name === "close" || name === "askFeeWith")) {
        bad.push(sf.getLineAndCharacterOfPosition(n.getStart()).line + 1);
      }
      if (name && TRANSITION_CALLEE.test(name)) {
        ts.forEachChild(n.expression, (c) => visit(c, inside));
        for (const a of n.arguments) visit(a, inside || ts.isArrowFunction(a) || ts.isFunctionExpression(a));
        return;
      }
    }
    ts.forEachChild(n, (c) => visit(c, inside));
  };
  visit(sf, false);
  return bad;
}

describe("[AUS-U1-6] los tres llamadores preguntan con el hook, entre intentos, y reenvían con `fee`", () => {
  it("[AUS-U1-6] el detector ve un `askFee` adentro de `save.run` (anti-false-green)", () => {
    const src = [
      "async function f() {",
      "  await save.run(async () => { const r = await call(); await askFee(r.feePrompt); return r; });",
      "  const out = await runRaw('k', () => call());",
      "  await askFee(p);",
      "  start(async () => { await x(); await close(a, b); });",
      "}",
    ].join("\n");
    expect(feeAskInsideTransition("fixture.ts", src)).toEqual([2, 5]);
  });

  it("[AUS-U1-6] drawer: `useBookingClose`, `feePromptToAsk` + `withFee` en «Cambiar estado» y `{ fee }` en Recepción", () => {
    const src = read(DRAWER);
    expect(staticValueSpecifiers(src)).toContain("@/hooks/use-booking-close");
    expect(src).toMatch(/useBookingClose\(\)/);
    expect(src).toMatch(/feePromptToAsk\(r, force\.fee\)/);
    expect(src).toMatch(/setStatus\(status, withFee\(force, /);
    expect(src).toMatch(/markReceptionAction\(from\.id, action, from\.updatedAt, fee \? \{ fee \} : undefined\)/);
    expect(src).toContain("FEE_PROMPT_COPY.loop");
    expect(feeAskInsideTransition(DRAWER)).toEqual([]);
  });

  it("[AUS-U1-6] Turnos del paciente: `close(…)` alrededor de UN `save.run` por intento, con `withFee`", () => {
    const src = read(TURNOS);
    expect(staticValueSpecifiers(src)).toContain("@/hooks/use-booking-close");
    expect(src).toMatch(/useBookingClose\(\)/);
    expect(src).toMatch(/setBookingStatus\(b\.id, status, expected, withFee\(force, fee\)\)/);
    expect(src).toContain("FEE_PROMPT_COPY.loop");
    expect(feeAskInsideTransition(TURNOS)).toEqual([]);
  });

  it("[AUS-U1-6] menú de Inicio: la transition vuelve con la pregunta y el diálogo se abre afuera", () => {
    const src = read(MENU);
    expect(staticValueSpecifiers(src)).toContain("@/hooks/use-booking-close");
    expect(src).toMatch(/useBookingClose\(\)/);
    expect(src).toMatch(/withFee\(force, fee\)/);
    expect(src).toContain("FEE_PROMPT_COPY.loop");
    expect(feeAskInsideTransition(MENU)).toEqual([]);
  });
});

describe("[AUS-U1-8] /agenda (179,4 / 180 kB): cero bytes nuevos en el first load", () => {
  const FIRST_LOAD = [
    "components/agenda/agenda-client.tsx",
    ...readdirSync(resolve(ROOT, "components/agenda"))
      .filter((f) => /^agenda-toolbar.*\.tsx?$/.test(f))
      .map((f) => `components/agenda/${f}`),
    "components/agenda/grid/booking-card.tsx",
  ];
  // CF6b PSM-PERF (B.0.5, P0-16): suma los módulos de la seña y la multa del plan (`lib/plan-policy{,-types,-logic,-internal}`,
  // `lib/plan-deposit-{types,logic,settle-internal}`, `lib/plan-deposits{,-internal}` y las tarjetas de Configuración
  // `panels/plan-policy-{card,logic}`): bajan solo en el drawer, el panel del plan y Configuración, nunca en el first load.
  const NEW =
    /(?:^|\/)(?:hooks\/use-booking-close|booking-drawer\/fee-prompt-copy|lib\/booking-fees-types|lib\/absence-fee-logic|plan-policy(?:-[a-z-]+)?|plan-deposits?(?:-[a-z-]+)?)$/;

  for (const f of FIRST_LOAD) {
    it(`[AUS-U1-8] ${f} no importa estáticamente el hook, su copy ni el núcleo del cargo`, () => {
      expect(staticValueSpecifiers(read(f)).filter((s) => NEW.test(s))).toEqual([]);
    });
  }

  it("[AUS-U1-8] el drawer y Recepción siguen bajando por `import()` (lo nuevo vive en su chunk)", () => {
    const src = read("components/agenda/agenda-client.tsx");
    expect(src).toMatch(/dynamic\(\(\) => import\("\.\/booking-drawer"\)/);
    expect(src).toMatch(/dynamic\(\(\) => import\("\.\/reception\/reception-view"\)/);
    expect(staticValueSpecifiers(src).some((s) => /\/booking-drawer(?:\/index)?$/.test(s))).toBe(false);
  });

  it("[AUS-U1-8] el hook y el copy son livianos: solo react, `useConfirm`, `formatARS` y el copy (tipos del cargo con `import type`)", () => {
    expect(staticValueSpecifiers(read(HOOK)).sort()).toEqual(
      ["@/components/agenda/booking-drawer/fee-prompt-copy", "@/components/ui/confirm-dialog", "react"].sort()
    );
    expect(staticValueSpecifiers(read(COPY))).toEqual(["@/lib/format"]);
    expect(read(HOOK)).toMatch(/import type \{ FeeDecision, FeePrompt \} from "@\/lib\/booking-fees-types"/);
    expect(read(COPY)).toMatch(/import type \{ FeeDecision, FeePrompt \} from "@\/lib\/booking-fees-types"/);
  });

  it("[AUS-U1-8] los llamadores toman el cargo solo como tipo (zod y `BOOKING_FEE_COPY` no entran a sus chunks)", () => {
    for (const f of [DRAWER, TURNOS, MENU]) {
      expect(staticValueSpecifiers(read(f)).filter((s) => /lib\/(?:booking-fees-types|absence-fee-logic|booking-fees)$/.test(s)), f).toEqual([]);
    }
  });
});
