/**
 * CF6c · SUP-SCOPE (W1) · lógica PURA de la supresión a pedido (ADR-054): clasificador de C-SUP3, rechazos de C-SUP1, hash
 * del alcance (S12), proyección pública (C-SUP8) y validación del `result` (§C.2). Sin base, sin Next, sin env: la prueba
 * `tests/unit/cf6-sup-logic.test.ts` y la usan `patient-erasure-scope-internal.ts` (lectura) y `patient-erasure-internal.ts`
 * (SUP-ERASE, ejecución).
 *
 * Importa `node:crypto` (sha256 del alcance): es de SERVIDOR. La UI importa solo `patient-erasure-types.ts`.
 *
 * Por qué el hash es un digest (sha256) y no un HMAC con secreto («firmado» en S12): el servidor RECALCULA el alcance bajo
 * lock y compara; un hash forjado solo puede coincidir con el alcance real, que es justo lo que se quiere ejecutar. Lo que
 * evita S12 es ejecutar sobre una vista previa vieja, no la falsificación (la acción ya es de un superadmin re-verificado).
 * Además no hay un secreto de servidor obligatorio en todos los entornos (`lib/env.ts`): con HMAC, un entorno sin la clave
 * no podría ejecutar ninguna supresión.
 */
import { createHash } from "node:crypto";
import {
  ERASURE_EVIDENCE_REASONS,
  ERASURE_REASONS,
  ERASURE_RESULT_MAX_BYTES,
  erasureResultSchema,
  type ErasureEvidenceReason,
  type ErasureOutcome,
  type ErasureReason,
  type ErasureRefusal,
  type ErasureResult,
  type ErasureScope,
  type ErasureScopeRecord,
  type ErasureVerdict,
  type PublicErasureScope,
} from "@/lib/patient-erasure-types";

// ─── C-SUP3 ─────────────────────────────────────────────────────────────────────────────────────────────────────────

/** Evidencia de una ficha: por código, si hay al menos una fila (o un conteo). Lo que falta cuenta como 0. */
export type ErasureEvidence = Partial<Record<ErasureEvidenceReason, boolean | number | null | undefined>>;

const REASON_RANK = new Map<ErasureReason, number>(ERASURE_REASONS.map((r, i) => [r, i]));

/** Ordena y deduplica códigos en el orden canónico de C-SUP3 (descarta lo que no es un código). */
export function sortErasureReasons(reasons: Iterable<string>): ErasureReason[] {
  const set = new Set<ErasureReason>();
  for (const r of reasons) if (REASON_RANK.has(r as ErasureReason)) set.add(r as ErasureReason);
  return [...set].sort((a, b) => (REASON_RANK.get(a) ?? 0) - (REASON_RANK.get(b) ?? 0));
}

const present = (v: boolean | number | null | undefined): boolean => v === true || (typeof v === "number" && v > 0);

/**
 * C-SUP3: la ficha se borra solo si TODA la evidencia da 0. Si sería borrable y `eraseRecords` es `false` (C-SUP12,
 * `TENANT_RECORD_ERASURE_ENABLED` apagado hasta la vigencia de los Términos v2), sale `RETAIN [TERMS_PENDING]`.
 */
export function classifyErasureRecord(
  evidence: ErasureEvidence,
  opts: { eraseRecords: boolean }
): { verdict: ErasureVerdict; reasons: ErasureReason[] } {
  const reasons = ERASURE_EVIDENCE_REASONS.filter((r) => present(evidence[r]));
  if (reasons.length > 0) return { verdict: "RETAIN", reasons };
  if (!opts.eraseRecords) return { verdict: "RETAIN", reasons: ["TERMS_PENDING"] };
  return { verdict: "ERASE", reasons: [] };
}

export const erasureOutcomeOf = (v: ErasureVerdict): ErasureOutcome => (v === "ERASE" ? "ERASED" : "RETAINED");

// ─── C-SUP1 ─────────────────────────────────────────────────────────────────────────────────────────────────────────

export type ErasureAccountFacts = {
  isPlatformAdmin: boolean;
  /** Cualquier `Membership` (aceptada, pendiente, suspendida o archivada). */
  memberships: number;
  practitioners: number;
  supportSessions: number;
};

/** C-SUP1 (a)-(c). `null` = la cuenta se puede suprimir (la condición (d), pedido CONFIRMED, la mira SUP-ERASE). */
export function erasureRefusalOf(account: ErasureAccountFacts | null): ErasureRefusal | null {
  if (!account) return "not_found";
  if (account.isPlatformAdmin || account.memberships > 0) return "staff";
  if (account.practitioners > 0 || account.supportSessions > 0) return "staff_history";
  return null;
}

// ─── S12 · scopeHash ────────────────────────────────────────────────────────────────────────────────────────────────

export type ErasureScopeHashInput = Pick<ErasureScope, "userId" | "refusal" | "eraseRecords"> & {
  records: readonly Pick<ErasureScopeRecord, "tenantId" | "patientId" | "verdict" | "reasons" | "bookings" | "futureBookings">[];
};

/**
 * Forma canónica del alcance: lo que, si cambia entre la vista previa y «Suprimir», cambia lo que se ejecuta.
 *  - Entra: la cuenta, el rechazo, el flag, y por ficha (orden `tenantId`, `patientId`) el veredicto y sus códigos; para
 *    las que se BORRAN, también cuántos turnos se borran y cuántos liberan cupo (el aviso al Titular dice «Se liberaron N»).
 *  - NO entra: `accountArchived` ni `link` (S3: la ejecución archiva la cuenta antes de clasificar, y archivar pasa cada
 *    ficha de `LINKED` a `UNLINKED`; si entraran, toda cuenta sin archivar daría «El alcance cambió»), ni el nombre del
 *    consultorio (renombrarlo no cambia qué se borra), ni los conteos de las conservadas (no se tocan).
 */
export function erasureScopeCanonical(s: ErasureScopeHashInput): string {
  const records = [...s.records]
    .sort((a, b) => cmp(a.tenantId, b.tenantId) || cmp(a.patientId, b.patientId))
    .map((r) => [
      r.tenantId,
      r.patientId,
      r.verdict,
      sortErasureReasons(r.reasons).join("+"),
      r.verdict === "ERASE" ? r.bookings : -1,
      r.verdict === "ERASE" ? r.futureBookings : -1,
    ]);
  return JSON.stringify({ v: 1, userId: s.userId, refusal: s.refusal, eraseRecords: s.eraseRecords, records });
}

const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** S12: sha256 hex (64) de `erasureScopeCanonical`. */
export function erasureScopeHash(s: ErasureScopeHashInput): string {
  return createHash("sha256").update(erasureScopeCanonical(s), "utf8").digest("hex");
}

export const SCOPE_HASH_RE = /^[0-9a-f]{64}$/;

/** Comparación del hash esperado (C-SUP4 paso 7). Un valor sin forma de hash nunca coincide. */
export function erasureScopeHashMatches(expected: string, actual: string): boolean {
  return SCOPE_HASH_RE.test(expected) && expected === actual;
}

// ─── C-SUP8 · proyección hacia Plataforma ───────────────────────────────────────────────────────────────────────────

/** Saca `patientId` y `link` de cada ficha: la tarjeta muestra consultorio, veredicto, códigos y conteos. */
export function publicErasureScope(s: ErasureScope): PublicErasureScope {
  return {
    ...s,
    records: s.records.map(({ patientId: _p, link: _l, ...rest }) => rest),
  };
}

// ─── §C.2 · result ──────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * Bytes de `result::text` en Postgres: `jsonb` se imprime con un espacio después de cada `:` y cada `,` estructurales. Con
 * `erasureResultSchema` ningún string lleva `:` ni `,` (ids con forma de id y enums), así que contar todos alcanza y la
 * cuenta es exacta (todo ASCII).
 */
export function erasureResultJsonbBytes(result: unknown): number {
  const s = JSON.stringify(result);
  let seps = 0;
  for (const ch of s) if (ch === ":" || ch === ",") seps += 1;
  return new TextEncoder().encode(s).length + seps;
}

/**
 * Valida el `result` antes del CAS `CONFIRMED → EXECUTED` (C-SUP4 paso 13): zod `.strict()` + el tope del CHECK. Tira
 * (y con eso revierte la tx) ante cualquier clave de más o texto libre.
 */
export function parseErasureResult(raw: unknown): ErasureResult {
  const r = erasureResultSchema.parse(raw);
  const bytes = erasureResultJsonbBytes(r);
  if (bytes > ERASURE_RESULT_MAX_BYTES) throw new Error(`ErasureResult: ${bytes} bytes > ${ERASURE_RESULT_MAX_BYTES}`);
  return r;
}

/** El `records` del `result` a partir del alcance clasificado bajo lock (mismo orden que el alcance). */
export function erasureResultRecords(scope: Pick<ErasureScope, "records">): ErasureResult["records"] {
  return scope.records.map((r) => ({
    tenantId: r.tenantId,
    outcome: erasureOutcomeOf(r.verdict),
    reasons: sortErasureReasons(r.reasons),
    bookings: r.bookings,
    futureBookings: r.futureBookings,
  }));
}
