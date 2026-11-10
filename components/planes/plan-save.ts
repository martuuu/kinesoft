/**
 * CF5-L (§32, diseño UX §1a/§1d) · puente entre las escrituras de Planes y `useSaveAction`.
 *
 * Por qué hace falta: las actions de Planes no devuelven un `ActionResult` plano. Traen ramas que la UI tiene que
 * leer DESPUÉS de guardar (`lib/plans-edit-types.ts`):
 * - `stale` (CAS perdido) → la card recarga (`onStale`) y el diálogo re-pide su preview;
 * - `stale-preview` (el motor re-clasificó) → filas marcadas con el banner C13; esta rama NO trae `error`, así que
 *   tal cual no entra en `Saveable` (que exige `error: string`);
 * - `needs-confirmation` (reabrir un completado) → `useConfirm` y reenvío con `confirm`;
 * - `createPlan` devuelve `{ ok, programId, idempotent }` sin `data`.
 * `SaveOutcome` solo guarda `error`/`fieldErrors`, así que el resultado crudo se captura acá y se devuelve junto con
 * la clasificación. El reenvío (confirmar, forzar) lo hace el que llama DESPUÉS de que `run` resuelve: un `run`
 * adentro de otro vuelve `skipped` (la compuerta del hook).
 *
 * Puro (sin React): `runPlanWrite` recibe el `run` del hook. Lo testea `tests/unit/cf5-l-plan-save.test.ts` con el
 * `runSave` real de `lib/save-action-core.ts`.
 */
import type { SaveOptions, SaveOutcome, Saveable } from "@/lib/save-action-core";

/** Cualquier resultado de escritura de Planes (o `ActionResult`). */
export type PlanActionResult = { ok: true } | { ok: false; kind?: string; error?: string; fieldErrors?: Record<string, string[]> };

type OkOf<R> = Extract<R, { ok: true }>;
type FailOf<R> = Extract<R, { ok: false }>;

/** Las ramas que la UI reenvía o resuelve por su cuenta (no son «un error para mostrar»). */
export type PlanFailKind = "stale" | "stale-preview" | "needs-confirmation" | "error";

export type PlanWriteOutcome<R> =
  /** Se guardó. `result` es el resultado crudo de la action (con `notice`, `data`, `programId`…). */
  | { kind: "ok"; result: OkOf<R> }
  /** La action rechazó. `fail` dice qué rama; `error` es el copy a mostrar (vacío en `stale-preview`). */
  | { kind: "failed"; fail: PlanFailKind; result: FailOf<R>; error: string; fieldErrors?: Record<string, string[]> }
  /** Tiró (sin red, redactado, modo lectura): `error` ya viene clasificado por el hook. */
  | { kind: "thrown"; error: string }
  /** Doble clic (`skipped`) o el usuario canceló a mitad (`cancelled`): sin feedback. */
  | { kind: "silent" };

/** Copy de `stale-preview` cuando hay que mostrar algo en un toast/inline (la rama no trae `error`). */
export const PLAN_SAVE_COPY = {
  stalePreview: "La agenda cambió mientras revisabas los turnos. Revisá las filas marcadas.",
} as const;

export function planFailKind(r: { ok: false; kind?: string }): PlanFailKind {
  return r.kind === "stale" || r.kind === "stale-preview" || r.kind === "needs-confirmation" ? r.kind : "error";
}

/** El resultado crudo → `Saveable` (el ok lleva el resultado entero como `data`). */
export function planSaveable<R extends PlanActionResult>(r: R): Saveable<OkOf<R>> {
  if (r.ok) return { ok: true, data: r as OkOf<R> };
  const f = r as { error?: string; fieldErrors?: Record<string, string[]> };
  const error = typeof f.error === "string" && f.error ? f.error : PLAN_SAVE_COPY.stalePreview;
  return f.fieldErrors ? { ok: false, error, fieldErrors: f.fieldErrors } : { ok: false, error };
}

type RunFn = <T>(fn: () => Promise<Saveable<T> | null>, options?: SaveOptions<T>) => Promise<SaveOutcome<T>>;

/**
 * Corre UNA escritura de Planes por `save.run` y devuelve el resultado crudo clasificado. `call` devuelve `null` si el
 * usuario canceló a mitad (sin feedback). Las opciones son las del hook (`key`, `success`, `errorTo`…); `success`
 * recibe el resultado crudo del ok.
 */
export async function runPlanWrite<R extends PlanActionResult>(
  run: RunFn,
  call: () => Promise<R | null>,
  options?: SaveOptions<OkOf<R>>
): Promise<PlanWriteOutcome<R>> {
  const box: { raw: R | null } = { raw: null };
  const out = await run<OkOf<R>>(async () => {
    const r = await call();
    if (r === null) return null;
    box.raw = r;
    return planSaveable(r);
  }, options);
  if (out.kind === "ok") return { kind: "ok", result: (box.raw ?? out.data) as OkOf<R> };
  if (out.kind === "rejected" && box.raw && !box.raw.ok) {
    const result = box.raw as FailOf<R>;
    return {
      kind: "failed",
      fail: planFailKind(result as { ok: false; kind?: string }),
      result,
      error: planFailKind(result as { ok: false; kind?: string }) === "stale-preview" ? "" : out.error,
      ...(out.fieldErrors ? { fieldErrors: out.fieldErrors } : {}),
    };
  }
  if (out.kind === "thrown") return { kind: "thrown", error: out.error };
  return { kind: "silent" };
}

/** El error a pintar inline después de una escritura (null = nada). `stale-preview` lo resuelve el banner de filas. */
export function planWriteError<R extends PlanActionResult>(o: PlanWriteOutcome<R>): string | null {
  if (o.kind === "thrown") return o.error;
  if (o.kind === "failed" && o.fail !== "stale-preview") return o.error || null;
  return null;
}
