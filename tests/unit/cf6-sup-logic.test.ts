/**
 * CF6c · SUP-SCOPE (W1) · lógica pura de la supresión a pedido (ADR-054): `lib/patient-erasure-logic.ts` y las constantes
 * de `lib/patient-erasure-types.ts`. Contratos C-SUP1 (rechazos), C-SUP3 (lista cerrada), C-SUP12 (flag), S12 (scopeHash),
 * la forma de `result` de §C.2 y P0C-14 (asunto y centinelas literales).
 *   [CF6-SUP-L1] cada código de C-SUP3 conserva solo; todo en 0 → ERASE; con el flag apagado → RETAIN [TERMS_PENDING].
 *   [CF6-SUP-L2] los códigos salen en el orden de la tabla y sin repetir; un conteo > 0 cuenta, 0 / null / false no.
 *   [CF6-SUP-L3] rechazos de C-SUP1: inexistente, superadmin o con membresía (staff), con Practitioner o SupportSession.
 *   [CF6-SUP-L4] scopeHash: estable ante el orden y el nombre del consultorio; cambia con el veredicto, los códigos, el
 *                flag, la cuenta y los turnos de una borrable; no cambia con `link` ni con `accountArchived` (S3).
 *   [CF6-SUP-L5] result: el zod `.strict()` rechaza claves de más, textos libres en ids y códigos inventados; el tope de
 *                bytes cuenta el `jsonb::text` de Postgres; `erasureResultRecords` arma los records desde el alcance.
 *   [CF6-SUP-L6] `publicErasureScope` saca `patientId` y `link`; las constantes de P0C-14 son literales y caben en los
 *                CHECK de SupportThread / SupportMessage / SupportTicketNote.
 */
import { describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import {
  classifyErasureRecord,
  erasureRefusalOf,
  erasureResultJsonbBytes,
  erasureResultRecords,
  erasureScopeCanonical,
  erasureScopeHash,
  erasureScopeHashMatches,
  parseErasureResult,
  publicErasureScope,
  sortErasureReasons,
  type ErasureScopeHashInput,
} from "@/lib/patient-erasure-logic";
import {
  ERASURE_CLOSE_REASONS,
  ERASURE_COPY,
  ERASURE_EVIDENCE_REASONS,
  ERASURE_FINAL_THREAD_MESSAGE,
  ERASURE_REASONS,
  ERASURE_REASON_KIND,
  ERASURE_REASON_LABEL,
  ERASURE_SENTINEL_LEAD_EMAIL,
  ERASURE_SENTINEL_LEAD_NAME,
  ERASURE_SENTINEL_MESSAGE,
  ERASURE_SENTINEL_NOTE,
  ERASURE_STATUSES,
  ERASURE_THREAD_SUBJECT,
  type ErasureResult,
  type ErasureScope,
} from "@/lib/patient-erasure-types";

/** La tabla de C-SUP3, literal y en orden (el contrato manda: si cambia acá, cambió el contrato). */
const C_SUP3 = [
  "CLINICAL_NOTE",
  "DOCUMENT",
  "SUMMARY",
  "GRANT",
  "PROGRAM",
  "EVA",
  "FILE",
  "CASE",
  "LEGACY_TEXT",
  "EXERCISE_SHARE",
  "ATTENDED",
  "CHARGE",
  "FEE",
  "PAYMENT",
  "BOOKING_PAID",
  "INSURER",
  "TERMS_PENDING",
];

describe("CF6c SUP-SCOPE · lógica pura", () => {
  it("[CF6-SUP-L1] cada código conserva por sí solo; sin evidencia → ERASE; flag apagado → RETAIN [TERMS_PENDING]", () => {
    expect([...ERASURE_REASONS]).toEqual(C_SUP3);
    expect([...ERASURE_EVIDENCE_REASONS]).toEqual(C_SUP3.slice(0, -1));
    for (const code of ERASURE_EVIDENCE_REASONS) {
      for (const eraseRecords of [true, false]) {
        expect(classifyErasureRecord({ [code]: true }, { eraseRecords })).toEqual({ verdict: "RETAIN", reasons: [code] });
      }
    }
    expect(classifyErasureRecord({}, { eraseRecords: true })).toEqual({ verdict: "ERASE", reasons: [] });
    expect(classifyErasureRecord({}, { eraseRecords: false })).toEqual({ verdict: "RETAIN", reasons: ["TERMS_PENDING"] });
    // Con evidencia, el flag no suma TERMS_PENDING (la ficha se conserva por la ley, no por el flag).
    expect(classifyErasureRecord({ FEE: 1 }, { eraseRecords: false })).toEqual({ verdict: "RETAIN", reasons: ["FEE"] });
  });

  it("[CF6-SUP-L2] orden canónico y conteos", () => {
    const all = Object.fromEntries(ERASURE_EVIDENCE_REASONS.map((r) => [r, 2]));
    expect(classifyErasureRecord(all, { eraseRecords: true }).reasons).toEqual(C_SUP3.slice(0, -1));
    expect(classifyErasureRecord({ INSURER: true, PROGRAM: 3, CLINICAL_NOTE: 0, FEE: null, EVA: false }, { eraseRecords: true })).toEqual({
      verdict: "RETAIN",
      reasons: ["PROGRAM", "INSURER"],
    });
    expect(sortErasureReasons(["FEE", "PROGRAM", "FEE", "NADA", "TERMS_PENDING", "CHARGE"])).toEqual([
      "PROGRAM",
      "CHARGE",
      "FEE",
      "TERMS_PENDING",
    ]);
    // Cada código tiene su categoría y su etiqueta (la tarjeta y el mail no inventan un motivo).
    for (const r of ERASURE_REASONS) {
      expect(ERASURE_REASON_LABEL[r].length).toBeGreaterThan(0);
      expect(["HC", "MONEY", "FLAG"]).toContain(ERASURE_REASON_KIND[r]);
    }
    expect(ERASURE_REASONS.filter((r) => ERASURE_REASON_KIND[r] === "MONEY")).toEqual([
      "CHARGE",
      "FEE",
      "PAYMENT",
      "BOOKING_PAID",
      "INSURER",
    ]);
  });

  it("[CF6-SUP-L3] rechazos de C-SUP1", () => {
    const ok = { isPlatformAdmin: false, memberships: 0, practitioners: 0, supportSessions: 0 };
    expect(erasureRefusalOf(null)).toBe("not_found");
    expect(erasureRefusalOf(ok)).toBeNull();
    expect(erasureRefusalOf({ ...ok, isPlatformAdmin: true })).toBe("staff");
    expect(erasureRefusalOf({ ...ok, memberships: 1 })).toBe("staff");
    expect(erasureRefusalOf({ ...ok, practitioners: 1 })).toBe("staff_history");
    expect(erasureRefusalOf({ ...ok, supportSessions: 1 })).toBe("staff_history");
    // (b) gana sobre (c): una membresía con su Practitioner es «staff».
    expect(erasureRefusalOf({ ...ok, memberships: 1, practitioners: 1 })).toBe("staff");
    expect(ERASURE_COPY.staff).toBe("Esta cuenta también es del equipo de un consultorio: no se suprime por esta vía.");
    expect(ERASURE_COPY.scopeChanged).toBe("El alcance cambió desde la vista previa: revisalo de nuevo.");
    expect(ERASURE_COPY.busy).toBe("Hay actividad sobre esa cuenta en este momento. Probá de nuevo en un minuto.");
  });

  describe("[CF6-SUP-L4] scopeHash", () => {
    const base: ErasureScopeHashInput = {
      userId: "u1",
      refusal: null,
      eraseRecords: true,
      records: [
        { tenantId: "tB", patientId: "p2", verdict: "RETAIN", reasons: ["FEE", "CLINICAL_NOTE"], bookings: 4, futureBookings: 1 },
        { tenantId: "tA", patientId: "p1", verdict: "ERASE", reasons: [], bookings: 2, futureBookings: 1 },
      ],
    };
    const h = erasureScopeHash(base);

    it("es sha256 hex del canónico y no depende del orden", () => {
      expect(h).toMatch(/^[0-9a-f]{64}$/);
      expect(h).toBe(createHash("sha256").update(erasureScopeCanonical(base)).digest("hex"));
      const reordered = { ...base, records: [...base.records].reverse().map((r) => ({ ...r, reasons: [...r.reasons].reverse() })) };
      expect(erasureScopeHash(reordered)).toBe(h);
      // El canónico no lleva texto de nadie: solo ids, enums y números.
      expect(erasureScopeCanonical(base)).toBe(
        '{"v":1,"userId":"u1","refusal":null,"eraseRecords":true,"records":[["tA","p1","ERASE","",2,1],["tB","p2","RETAIN","CLINICAL_NOTE+FEE",-1,-1]]}'
      );
    });

    it("cambia con lo que cambia la ejecución", () => {
      const variants: ErasureScopeHashInput[] = [
        { ...base, userId: "u2" },
        { ...base, refusal: "staff" },
        { ...base, eraseRecords: false },
        { ...base, records: [base.records[0], { ...base.records[1], verdict: "RETAIN", reasons: ["CLINICAL_NOTE"] }] },
        { ...base, records: [{ ...base.records[0], reasons: ["FEE"] }, base.records[1]] },
        { ...base, records: [base.records[0], { ...base.records[1], bookings: 3 }] },
        { ...base, records: [base.records[0], { ...base.records[1], futureBookings: 0 }] },
        { ...base, records: [base.records[0]] },
        { ...base, records: [...base.records, { tenantId: "tC", patientId: "p3", verdict: "ERASE", reasons: [], bookings: 0, futureBookings: 0 }] },
      ];
      const hashes = variants.map(erasureScopeHash);
      for (const v of hashes) expect(v).not.toBe(h);
      expect(new Set(hashes).size).toBe(hashes.length);
    });

    it("no cambia con los conteos de una conservada, `link`, `accountArchived` ni el nombre del consultorio", () => {
      const keptCounts = { ...base, records: [{ ...base.records[0], bookings: 99, futureBookings: 9 }, base.records[1]] };
      expect(erasureScopeHash(keptCounts)).toBe(h);
      const scope: ErasureScope = {
        ...base,
        accountArchived: false,
        scopeHash: h,
        records: base.records.map((r) => ({ ...r, tenantName: "Consultorio", link: "LINKED" as const })),
      };
      const archived: ErasureScope = {
        ...scope,
        accountArchived: true,
        records: scope.records.map((r) => ({ ...r, tenantName: "Otro nombre", link: "UNLINKED" as const })),
      };
      expect(erasureScopeHash(scope)).toBe(h);
      expect(erasureScopeHash(archived)).toBe(h);
    });

    it("la comparación exige forma de hash", () => {
      expect(erasureScopeHashMatches(h, h)).toBe(true);
      expect(erasureScopeHashMatches(h.toUpperCase(), h.toUpperCase())).toBe(false);
      expect(erasureScopeHashMatches("", "")).toBe(false);
      expect(erasureScopeHashMatches(h, erasureScopeHash({ ...base, userId: "u9" }))).toBe(false);
    });
  });

  describe("[CF6-SUP-L5] result", () => {
    const good: ErasureResult = {
      v: 1,
      account: { addresses: 2, devices: 1, linkRequests: 0 },
      records: [
        { tenantId: "ckA0000000000000000000000", outcome: "ERASED", reasons: [], bookings: 3, futureBookings: 1 },
        { tenantId: "ckB0000000000000000000000", outcome: "RETAINED", reasons: ["CLINICAL_NOTE", "FEE"], bookings: 5, futureBookings: 0 },
      ],
      scrubbed: { auditEvents: 4, notifications: 1, emailLogs: 2, importRows: 1, threads: 1 },
    };

    it("acepta la forma de §C.2 y rechaza todo lo demás", () => {
      expect(parseErasureResult(good)).toEqual(good);
      const bad: unknown[] = [
        { ...good, v: 2 },
        { ...good, extra: 1 },
        { ...good, account: { ...good.account, email: "x@y.z" } },
        { ...good, scrubbed: { ...good.scrubbed, notes: "texto" } },
        { ...good, records: [{ ...good.records[0], tenantName: "Consultorio Pérez" }] },
        { ...good, records: [{ ...good.records[0], tenantId: "Juan Pérez" }] },
        { ...good, records: [{ ...good.records[0], tenantId: "a:b" }] },
        { ...good, records: [{ ...good.records[0], reasons: ["OTRA"] }] },
        { ...good, records: [{ ...good.records[0], outcome: "ERASE" }] },
        { ...good, records: [{ ...good.records[0], bookings: -1 }] },
        { ...good, records: [{ ...good.records[0], bookings: 1.5 }] },
        { ...good, account: { addresses: 1, devices: 1 } },
      ];
      for (const b of bad) expect(() => parseErasureResult(b)).toThrow();
    });

    it("cuenta los bytes de `result::text` (jsonb) y respeta el tope de 16 KiB del CHECK", () => {
      // `jsonb` imprime `{"a": 1, "b": [1, 2]}`: un espacio después de cada `:` y `,`.
      expect(erasureResultJsonbBytes({ a: 1, b: [1, 2] })).toBe('{"a": 1, "b": [1, 2]}'.length);
      const many = (n: number): ErasureResult => ({
        ...good,
        records: Array.from({ length: n }, (_, i) => ({
          tenantId: `ck${String(i).padStart(23, "0")}`,
          outcome: "RETAINED" as const,
          reasons: [...ERASURE_EVIDENCE_REASONS],
          bookings: 999_999,
          futureBookings: 999_999,
        })),
      });
      expect(() => parseErasureResult(many(10))).not.toThrow();
      expect(() => parseErasureResult(many(60))).toThrow(/16384/);
    });

    it("`erasureResultRecords` traduce el alcance (ERASE → ERASED) sin nombres", () => {
      const recs = erasureResultRecords({
        records: [
          { tenantId: "tA", tenantName: "Consultorio A", patientId: "p1", link: "UNLINKED", verdict: "ERASE", reasons: [], bookings: 2, futureBookings: 1 },
          { tenantId: "tB", tenantName: "Consultorio B", patientId: "p2", link: "LINKED", verdict: "RETAIN", reasons: ["FEE", "PROGRAM"], bookings: 1, futureBookings: 0 },
        ],
      });
      expect(recs).toEqual([
        { tenantId: "tA", outcome: "ERASED", reasons: [], bookings: 2, futureBookings: 1 },
        { tenantId: "tB", outcome: "RETAINED", reasons: ["PROGRAM", "FEE"], bookings: 1, futureBookings: 0 },
      ]);
      expect(() => parseErasureResult({ ...good, records: recs })).not.toThrow();
    });
  });

  it("[CF6-SUP-L6] proyección pública y constantes de P0C-14", () => {
    const scope: ErasureScope = {
      userId: "u1",
      refusal: null,
      accountArchived: true,
      eraseRecords: false,
      scopeHash: "f".repeat(64),
      records: [{ tenantId: "tA", tenantName: "Consultorio A", patientId: "p1", link: "LINKED", verdict: "RETAIN", reasons: ["TERMS_PENDING"], bookings: 0, futureBookings: 0 }],
    };
    const pub = publicErasureScope(scope);
    expect(pub.records).toEqual([{ tenantId: "tA", tenantName: "Consultorio A", verdict: "RETAIN", reasons: ["TERMS_PENDING"], bookings: 0, futureBookings: 0 }]);
    expect(JSON.stringify(pub)).not.toContain("p1");

    expect(ERASURE_THREAD_SUBJECT).toBe("Privacidad · Pedido de supresión");
    expect(ERASURE_SENTINEL_LEAD_NAME).toBe("Titular suprimido");
    expect(ERASURE_SENTINEL_LEAD_EMAIL).toBe("suprimido@privacidad.invalid");
    expect(ERASURE_SENTINEL_MESSAGE).toBe("[Mensaje suprimido a pedido del titular]");
    expect(ERASURE_SENTINEL_NOTE).toBe("[Nota suprimida]");
    expect([...ERASURE_CLOSE_REASONS]).toEqual(["not_confirmed", "expired", "staff_account", "withdrawn", "duplicate", "account_restored"]);
    expect([...ERASURE_STATUSES]).toEqual(["OPEN", "AWAITING", "CONFIRMED", "EXECUTED", "CLOSED"]);
    // CHECK de SupportThread (LEAD: leadName 1..120, leadEmail 3..254, subject 1..200) y de los cuerpos (1..5000 / 1..2000).
    expect(ERASURE_SENTINEL_LEAD_NAME.length).toBeLessThanOrEqual(120);
    expect(ERASURE_SENTINEL_LEAD_EMAIL.length).toBeGreaterThanOrEqual(3);
    expect(ERASURE_THREAD_SUBJECT.length).toBeLessThanOrEqual(200);
    for (const body of [ERASURE_SENTINEL_MESSAGE, ERASURE_SENTINEL_NOTE, ERASURE_FINAL_THREAD_MESSAGE]) {
      expect(body.length).toBeGreaterThan(0);
      expect(body.length).toBeLessThanOrEqual(2000);
      expect(body).not.toMatch(/@|\d/);
    }
  });
});
