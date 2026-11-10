/**
 * [CF5-ZA4] Ratchet: hoy NINGÚN camino cambia el profesional de un turno existente (revisor ZA, `wip-20/cf5-za.md`
 * ZA-4; riesgo 9 / fila 25 de `cf5-hallazgos.md`).
 *
 * Por qué importa: la imputación de un cobro online (M26, D-CF5-3/6) exige que el turno destino sea del MISMO
 * profesional que el cobro, y lo valida al imputar. Si después alguien pudiera reasignar ese turno a otro profesional,
 * la plata imputada quedaría en la agenda (y en la Caja / el reparto) de quien no la cobró. El revisor verificó que
 * hoy es inalcanzable: `BookingUpdate` no tiene `practitionerId` (y `z.object` sin `.passthrough()` descarta la clave),
 * `applyBookingUpdateInTx` usa siempre `before.practitionerId`, y ningún UPDATE de `Booking` en `lib/` escribe esa
 * columna (el replan cancela y recrea, y deja quietos los turnos con plata). Por eso NO se agregó un EXISTS en
 * `updateBooking` (código muerto en un camino con techo STRICT de sentencias).
 *
 * Este test congela ese estado: si algún día aparece «reasignar turno», falla acá, y ese action tiene que llevar el
 * chequeo de imputación (cobro imputado con el profesional viejo → bloquear) con las dos columnas, en la MISMA sentencia
 * que lee el turno. Recién entonces se actualiza este ratchet.
 */
import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { BookingUpdate } from "@/lib/validation";

const ROOT = join(__dirname, "..", "..");
const LIB = join(ROOT, "lib");

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(ts|tsx)$/.test(name) && !/\.d\.ts$/.test(name)) out.push(p);
  }
  return out;
}

/** Desde `open` (un `(` o `{`), el texto hasta su cierre balanceado (ignora strings y template literals simples). */
function balanced(src: string, open: number): string {
  const pairs: Record<string, string> = { "(": ")", "{": "}", "[": "]" };
  const stack: string[] = [];
  let quote: string | null = null;
  for (let i = open; i < src.length; i++) {
    const ch = src[i];
    if (quote) {
      if (ch === "\\") i++;
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") quote = ch;
    else if (pairs[ch]) stack.push(pairs[ch]);
    else if (ch === stack[stack.length - 1]) {
      stack.pop();
      if (stack.length === 0) return src.slice(open, i + 1);
    }
  }
  return src.slice(open);
}

/** El valor de la clave `key:` en el nivel superior del objeto `obj` (texto), hasta la coma de ese nivel. */
function topLevelValue(obj: string, key: string): string | null {
  let depth = 0;
  let quote: string | null = null;
  for (let i = 0; i < obj.length; i++) {
    const ch = obj[i];
    if (quote) {
      if (ch === "\\") i++;
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") quote = ch;
    else if ("({[".includes(ch)) depth++;
    else if (")}]".includes(ch)) depth--;
    else if (depth === 1 && obj.startsWith(key, i) && /^\s*:/.test(obj.slice(i + key.length)) && !/[\w$]/.test(obj[i - 1] ?? "")) {
      let j = obj.indexOf(":", i) + 1;
      const start = j;
      let d = 0;
      let q: string | null = null;
      for (; j < obj.length; j++) {
        const c = obj[j];
        if (q) {
          if (c === "\\") j++;
          else if (c === q) q = null;
          continue;
        }
        if (c === '"' || c === "'" || c === "`") q = c;
        else if ("({[".includes(c)) d++;
        else if (")}]".includes(c)) {
          if (d === 0) break;
          d--;
        } else if (c === "," && d === 0) break;
      }
      return obj.slice(start, j);
    }
  }
  return null;
}

type Hit = { file: string; line: number; what: string };

/** UPDATEs de `Booking` en el texto: `.booking.update/updateMany(...)` (su `data`), `.booking.upsert(...)` (su `update`) y SQL crudo (su SET). */
function bookingUpdateWrites(file: string, src: string): { writes: number; hits: Hit[] } {
  const hits: Hit[] = [];
  let writes = 0;
  const lineOf = (i: number) => src.slice(0, i).split("\n").length;
  for (const m of src.matchAll(/\.booking\.(update|updateMany|upsert)\s*\(/g)) {
    writes++;
    const arg = balanced(src, m.index! + m[0].length - 1);
    const obj = arg.slice(1, -1).trim();
    const value = topLevelValue(obj.startsWith("{") ? obj : `{${obj}}`, m[1] === "upsert" ? "update" : "data");
    if (value === null || /practitionerId/.test(value)) {
      hits.push({ file, line: lineOf(m.index!), what: value === null ? `${m[1]} sin ${m[1] === "upsert" ? "update" : "data"} legible` : `${m[1]} escribe practitionerId` });
    }
  }
  for (const m of src.matchAll(/UPDATE\s+(?:public\.)?"Booking"(?:\s+(?:AS\s+)?\w+)?\s+SET\b([\s\S]*?)(?:\bWHERE\b|\bFROM\b|`)/gi)) {
    writes++;
    if (/"practitionerId"/.test(m[1])) hits.push({ file, line: lineOf(m.index!), what: 'UPDATE "Booking" SET … "practitionerId"' });
  }
  return { writes, hits };
}

describe("[CF5-ZA4] el profesional de un turno existente no se puede cambiar", () => {
  it("BookingUpdate no acepta practitionerId (ni en el shape ni colado en el input)", () => {
    expect(Object.keys(BookingUpdate.shape)).not.toContain("practitionerId");
    expect(BookingUpdate.parse({ id: "x", practitionerId: "p2" } as never)).not.toHaveProperty("practitionerId");
  });

  it("ningún UPDATE de Booking en lib/** escribe practitionerId", () => {
    let writes = 0;
    const hits: Hit[] = [];
    for (const f of walk(LIB)) {
      const r = bookingUpdateWrites(relative(ROOT, f), readFileSync(f, "utf8"));
      writes += r.writes;
      hits.push(...r.hits);
    }
    // Piso: el escáner tiene que estar viendo los UPDATE reales (hoy ~14 de Prisma y ~9 crudos). Si da 0, se rompió.
    expect(writes).toBeGreaterThanOrEqual(15);
    expect(hits).toEqual([]);
  });

  it("el escáner detecta una reasignación (control del propio ratchet)", () => {
    const prisma = `await tx.booking.updateMany({ where: { id, tenantId, practitionerId: a }, data: { practitionerId: b, notes } });`;
    const ok = `await tx.booking.updateMany({ where: { id, tenantId, practitionerId: a }, data: { notes } });`;
    const upsert = `await tx.booking.upsert({ where: { idempotencyKey }, update: { practitionerId: p }, create: { practitionerId: p } });`;
    const upsertOk = `await tx.booking.upsert({ where: { idempotencyKey }, update: {}, create: { practitionerId: p } });`;
    const sql = 'await tx.$executeRaw`UPDATE "Booking" SET "practitionerId" = ${p} WHERE "id" = ${id}`;';
    const sqlOk = 'await tx.$executeRaw`UPDATE "Booking" b SET "notes" = ${n} WHERE b."practitionerId" = ${p}`;';
    expect(bookingUpdateWrites("x", prisma).hits).toHaveLength(1);
    expect(bookingUpdateWrites("x", ok).hits).toHaveLength(0);
    expect(bookingUpdateWrites("x", upsert).hits).toHaveLength(1);
    expect(bookingUpdateWrites("x", upsertOk).hits).toHaveLength(0);
    expect(bookingUpdateWrites("x", sql).hits).toHaveLength(1);
    expect(bookingUpdateWrites("x", sqlOk).hits).toHaveLength(0);
  });
});
