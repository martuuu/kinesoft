/**
 * [CF5-EFF] Turno y efecto EFECTIVOS de un cobro online (CF5 · M26, sesión EFF; `cf5-design-mon.md` §3.2, §6 y riesgo 1).
 * Unit, sin base:
 *   - los helpers de `lib/online-charge-effective-sql.ts` (texto y parámetros exactos de la SQL, y su par de Prisma);
 *   [CF5-EFF4] D-CF5-14: el saldo P7 (`planBalance`) cuenta la seña de los turnos impagos del plan como cobrado;
 *   [CF5-EFF5] ratchet: en `lib/**` ninguna SQL sobre "OnlineCharge" filtra el cobro por `"bookingId" =` crudo junto a
 *              `'DEPOSIT'`/`'FULL'` (ni compara `"kind"` crudo con esos efectos) fuera del helper. Sin excepciones:
 *              `toggleBilling` (`lib/bookings.ts`) lo convirtió BK en MON-W2 y sacó su entrada de `ALLOW`.
 * La lectura real contra Postgres (Caja, Ingresos, Facturación, link de pago, plan) está en
 * `tests/integration/cf5-eff.test.ts`.
 */
import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync, statSync } from "fs";
import { join, relative } from "path";
import { Prisma } from "@prisma/client";
import {
  chargeSeenAtCollectSql,
  effectiveBookingSql,
  effectiveBookingWhere,
  effectiveKindSql,
  effectiveKindWhere,
  type ChargeSqlAlias,
} from "@/lib/online-charge-effective-sql";
import { planBalance } from "@/lib/plan-pricing";

const flat = (s: Prisma.Sql) => s.sql.replace(/\s+/g, " ").trim();

describe("[CF5-EFF] helpers del turno y efecto efectivos", () => {
  it("effectiveBookingSql: forma OR (usa los dos índices) con la ref dos veces; columna o parámetro", () => {
    const col = effectiveBookingSql("c", Prisma.sql`b."id"`);
    expect(flat(col)).toBe(`((c."bookingId" = b."id" AND c."imputedBookingId" IS NULL) OR c."imputedBookingId" = b."id")`);
    expect(col.values).toEqual([]);
    const param = effectiveBookingSql("oc", Prisma.sql`${"bk_1"}`);
    expect(flat(param)).toBe(`((oc."bookingId" = ? AND oc."imputedBookingId" IS NULL) OR oc."imputedBookingId" = ?)`);
    expect(param.values).toEqual(["bk_1", "bk_1"]);
  });

  it("effectiveKindSql: COALESCE(imputedKind, kind) contra un literal cerrado (sin parámetro ni cast)", () => {
    expect(flat(effectiveKindSql("c", "DEPOSIT"))).toBe(`COALESCE(c."imputedKind", c."kind") = 'DEPOSIT'`);
    expect(flat(effectiveKindSql("c", "FULL"))).toBe(`COALESCE(c."imputedKind", c."kind") = 'FULL'`);
    expect(effectiveKindSql("c", "FULL").values).toEqual([]);
  });

  it("chargeSeenAtCollectSql: «visto al cobrar» = COALESCE(imputedAt, settledAt) <= ref", () => {
    expect(flat(chargeSeenAtCollectSql("c", Prisma.sql`b."copagoPaidAt"`))).toBe(`COALESCE(c."imputedAt", c."settledAt") <= b."copagoPaidAt"`);
  });

  it("un alias o efecto fuera de la unión (un `as` en el caller) tira en vez de colar SQL", () => {
    expect(() => effectiveBookingSql(`c"; DROP TABLE x; --` as ChargeSqlAlias, Prisma.sql`1`)).toThrow(/alias inválido/);
    expect(() => effectiveKindSql("c", "FREE" as "FULL")).toThrow(/efecto inválido/);
    expect(() => effectiveKindWhere("x' OR 1=1" as "FULL")).toThrow(/efecto inválido/);
  });

  it("effectiveBookingWhere / effectiveKindWhere: el mismo predicado en Prisma", () => {
    expect(effectiveBookingWhere("bk_1")).toEqual({
      OR: [{ bookingId: "bk_1", imputedBookingId: null }, { imputedBookingId: "bk_1" }],
    });
    expect(effectiveKindWhere("FULL")).toEqual({ OR: [{ imputedKind: "FULL" }, { imputedKind: null, kind: "FULL" }] });
  });
});

describe("[CF5-EFF4] D-CF5-14: P7 cuenta la seña de un turno impago del plan como cobrado", () => {
  const pricing = { mode: "PER_SESSION" as const, pricePerSessionCents: 1_000_000 };
  const sessions = [
    { priceCents: 1_000_000, completed: true },
    { priceCents: 1_000_000, completed: true },
    { priceCents: 1_000_000, completed: false },
  ];

  it("[CF5-EFF4] seña de $3.000 en un turno UNPAID (y en uno cancelado) suma; el PAID ya la incluye en su copago", () => {
    const b = planBalance({
      pricing,
      sessions,
      bookings: [
        // Cobrado a mano: copago entero (la seña, si la hubo, ya está adentro de los $10.000).
        { status: "COMPLETED", paymentStatus: "PAID", copagoCents: 1_000_000, onlineDepositCents: 200_000 },
        // Realizado e impago con seña pagada: $3.000 ya cobrados.
        { status: "COMPLETED", paymentStatus: "UNPAID", copagoCents: 1_000_000, onlineDepositCents: 300_000 },
        // Cancelado con seña que no se reintegró (o que espera imputarse): plata cobrada del plan.
        { status: "CANCELLED", paymentStatus: "UNPAID", copagoCents: 1_000_000, onlineDepositCents: 150_000 },
        { status: "CONFIRMED", paymentStatus: "UNPAID", copagoCents: 1_000_000, onlineDepositCents: 0 },
      ],
    });
    expect(b).toMatchObject({ accruedCents: 2_000_000, collectedCents: 1_450_000, pendingCents: 550_000, creditCents: 0 });
  });

  it("[CF5-EFF4] AUTHORIZED con seña: la seña es cobrado y «en proceso» es solo el resto", () => {
    const b = planBalance({
      pricing,
      sessions,
      bookings: [{ status: "COMPLETED", paymentStatus: "AUTHORIZED", copagoCents: 1_000_000, onlineDepositCents: 400_000 }],
    });
    expect(b).toMatchObject({ collectedCents: 400_000, inProcessCents: 600_000 });
  });

  it("[CF5-EFF4] sin `onlineDepositCents` (callers viejos) da lo mismo que antes", () => {
    const b = planBalance({
      pricing,
      sessions,
      bookings: [
        { status: "COMPLETED", paymentStatus: "PAID", copagoCents: 1_000_000 },
        { status: "COMPLETED", paymentStatus: "AUTHORIZED", copagoCents: 1_000_000 },
      ],
    });
    expect(b).toMatchObject({ collectedCents: 1_000_000, inProcessCents: 1_000_000, pendingCents: 1_000_000 });
  });
});

// ─── [CF5-EFF5] ratchet ─────────────────────────────────────────────────────────────────────────────────────────────

/**
 * Lo que queda crudo A PROPÓSITO, con su porqué. `file` + un pedazo literal de la SQL (no una línea: mover código no la
 * rompe). Esta lista no crece: una SQL nueva usa el helper. Quedó vacía en MON-W2 (BK convirtió `toggleBilling`).
 */
const ALLOW: { file: string; text: string; why: string }[] = [];

const HELPER = "lib/online-charge-effective-sql.ts";

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(ts|tsx)$/.test(name)) out.push(p);
  }
  return out;
}

export type TemplateLiteral = { text: string; line: number };

/**
 * Los template literals del archivo (también los anidados en un `${…}`), con cada `${…}` reemplazado por `${}`: lo que
 * arma un helper NO cuenta como texto crudo. Escáner mínimo: strings, comentarios y llaves anidadas. Un regex literal
 * con comillas o backticks lo confundiría; en `lib/` no hay (si aparece, el test de cordura de abajo lo dice).
 */
export function templateLiterals(src: string): TemplateLiteral[] {
  const out: TemplateLiteral[] = [];
  let i = 0;
  const lineAt = (k: number) => src.slice(0, k).split("\n").length;
  const skipQuoted = (q: string) => {
    i += 1;
    while (i < src.length && src[i] !== q) {
      if (src[i] === "\\") i += 1;
      if (src[i] === "\n") return; // string sin cerrar: no es un string (un apóstrofo en un regex)
      i += 1;
    }
    i += 1;
  };
  const skipComment = (): boolean => {
    if (src[i] === "/" && src[i + 1] === "/") {
      while (i < src.length && src[i] !== "\n") i += 1;
      return true;
    }
    if (src[i] === "/" && src[i + 1] === "*") {
      const end = src.indexOf("*/", i + 2);
      i = end < 0 ? src.length : end + 2;
      return true;
    }
    return false;
  };
  // i en el backtick de apertura; deja i después del de cierre.
  const readTemplate = (): void => {
    const start = i;
    i += 1;
    let text = "";
    while (i < src.length && src[i] !== "`") {
      if (src[i] === "\\") {
        text += src[i] + (src[i + 1] ?? "");
        i += 2;
      } else if (src[i] === "$" && src[i + 1] === "{") {
        i += 2;
        readExpression();
        text += "${}";
      } else {
        text += src[i];
        i += 1;
      }
    }
    i += 1;
    out.push({ text, line: lineAt(start) });
  };
  // i después de `${`; deja i después de la `}` que lo cierra.
  const readExpression = (): void => {
    let depth = 1;
    while (i < src.length && depth > 0) {
      if (skipComment()) continue;
      const ch = src[i];
      if (ch === "`") readTemplate();
      else if (ch === "'" || ch === '"') skipQuoted(ch);
      else {
        if (ch === "{") depth += 1;
        else if (ch === "}") depth -= 1;
        i += 1;
      }
    }
  };
  while (i < src.length) {
    if (skipComment()) continue;
    const ch = src[i];
    if (ch === "`") readTemplate();
    else if (ch === "'" || ch === '"') skipQuoted(ch);
    else i += 1;
  }
  return out;
}

export type RawChargeHit = { file: string; line: number; reason: string; snippet: string };

/**
 * Una SQL (template literal) que menciona "OnlineCharge" con el cobro filtrado por turno crudo (`c."bookingId" =`,
 * `= c."bookingId"`, o `"bookingId" =` sin alias si el cobro no tiene alias) junto a un efecto `'DEPOSIT'`/`'FULL'`, o
 * con `c."kind"` crudo contra esos efectos. Los alias se leen de la misma SQL (`"OnlineCharge" c`), así el
 * `p."bookingId"` de `Payment` no cuenta.
 */
export function findRawChargePredicates(file: string, src: string): RawChargeHit[] {
  const hits: RawChargeHit[] = [];
  for (const t of templateLiterals(src)) {
    if (!t.text.includes(`"OnlineCharge"`)) continue;
    const aliases = new Set<string>();
    let bare = false;
    for (const m of t.text.matchAll(/"OnlineCharge"(\s+(?:AS\s+)?([a-z_][a-z0-9_]*))?/gi)) {
      const a = m[2];
      if (a && !/^(set|where|on|join|left|inner|using|for|returning|values|group|order|limit)$/i.test(a)) aliases.add(a);
      else bare = true;
    }
    const kindLiteral = /'(DEPOSIT|FULL)'/.test(t.text);
    const reasons: string[] = [];
    for (const a of aliases) {
      const col = (c: string) => new RegExp(`(?<![\\w"])${a}\\."${c}"`);
      const bookingEq = new RegExp(`${col("bookingId").source}\\s*=|=\\s*${col("bookingId").source}`);
      if (kindLiteral && bookingEq.test(t.text)) reasons.push(`${a}."bookingId" crudo junto a 'DEPOSIT'/'FULL'`);
      if (new RegExp(`${col("kind").source}\\s*(=|IN\\s*\\()\\s*'(DEPOSIT|FULL)'`).test(t.text)) {
        reasons.push(`${a}."kind" crudo (el efecto efectivo es COALESCE("imputedKind", "kind"))`);
      }
    }
    if (bare && kindLiteral && /(?<![\w."])"bookingId"\s*=/.test(t.text)) reasons.push(`"bookingId" crudo junto a 'DEPOSIT'/'FULL'`);
    if (!reasons.length) continue;
    if (ALLOW.some((x) => x.file === file && t.text.includes(x.text))) continue;
    hits.push({ file, line: t.line, reason: reasons.join(" · "), snippet: t.text.replace(/\s+/g, " ").slice(0, 160) });
  }
  return hits;
}

describe("[CF5-EFF5] ratchet: el turno efectivo es la única forma en lib/**", () => {
  it("[CF5-EFF5] ninguna SQL sobre OnlineCharge filtra por turno o efecto crudos fuera del helper (ALLOW vacío)", () => {
    const root = process.cwd();
    const files = walk(join(root, "lib"))
      .map((p) => relative(root, p).split("\\").join("/"))
      .filter((f) => f !== HELPER);
    const hits = files.flatMap((f) => findRawChargePredicates(f, readFileSync(join(root, f), "utf8")));
    expect(hits, hits.map((h) => `${h.file}:${h.line} · ${h.reason}\n    ${h.snippet}`).join("\n")).toEqual([]);
    // [CF5-BK] Los turnos (serial: `lib/bookings*.ts`) no vuelven a tener excepción: `toggleBilling` usa el helper.
    expect(ALLOW.filter((x) => x.file.startsWith("lib/bookings"))).toEqual([]);
  });

  it("[CF5-EFF5] el detector ve lo que tiene que ver (y no el Payment ni el helper)", () => {
    const raw = 'await tx.$queryRaw`SELECT sum(c."amountCents") FROM "OnlineCharge" c WHERE c."bookingId" = ${id} AND c."kind" = \'DEPOSIT\'`;';
    expect(findRawChargePredicates("lib/x.ts", raw).map((h) => h.reason)).toEqual([
      `c."bookingId" crudo junto a 'DEPOSIT'/'FULL' · c."kind" crudo (el efecto efectivo es COALESCE("imputedKind", "kind"))`,
    ]);
    // Anidado en un `${Prisma.sql\`…\`}` dentro de otra SQL: también.
    const nested = 'tx.$queryRaw`SELECT 1 FROM "Booking" b ${Prisma.sql`JOIN "OnlineCharge" oc ON oc."bookingId" = b."id" AND oc."kind" IN (\'FULL\')`}`;';
    expect(findRawChargePredicates("lib/x.ts", nested)).toHaveLength(1);
    // Sin alias (UPDATE "OnlineCharge" … WHERE "bookingId" = …) con efecto: también.
    const bare = 'tx.$executeRaw`UPDATE "OnlineCharge" SET "status" = \'CANCELLED\' WHERE "bookingId" = ${id} AND "kind" = \'FULL\'`;';
    expect(findRawChargePredicates("lib/x.ts", bare)).toHaveLength(1);
    // Con el helper: el `${…}` no es texto crudo. Y el `p."bookingId"` de Payment en la misma SQL no cuenta.
    const ok =
      'tx.$queryRaw`SELECT 1 FROM "Booking" b LEFT JOIN LATERAL (SELECT sum(c."amountCents") FROM "OnlineCharge" c WHERE ${effectiveBookingSql("c", Prisma.sql`b."id"`)} AND ${effectiveKindSql("c", "DEPOSIT")}) d ON true WHERE NOT EXISTS (SELECT 1 FROM "Payment" p WHERE p."bookingId" = b."id" AND p."status" = \'PAID\') AND \'FULL\' = \'FULL\'`;';
    expect(findRawChargePredicates("lib/x.ts", ok)).toEqual([]);
    // Un cobro por turno SIN efecto (los ACTIVE del link, que nunca están imputados: M26 imputa solo PAID) no cuenta.
    const live = 'tx.$queryRaw`UPDATE "OnlineCharge" SET "status" = \'CANCELLED\' WHERE "bookingId" = ${id} AND "status" = \'ACTIVE\'`;';
    expect(findRawChargePredicates("lib/x.ts", live)).toEqual([]);
  });

  it("[CF5-EFF5] cordura del escáner: cada archivo de lib/ se recorre entero (sin template sin cerrar)", () => {
    const root = process.cwd();
    for (const p of walk(join(root, "lib"))) {
      const src = readFileSync(p, "utf8");
      const ts = templateLiterals(src);
      // Un template que se tragó el resto del archivo es un escaneo roto: ninguna SQL real pasa de 12 kB.
      for (const t of ts) expect([relative(root, p), t.line, t.text.length < 12_000]).toEqual([relative(root, p), t.line, true]);
    }
  });
});
