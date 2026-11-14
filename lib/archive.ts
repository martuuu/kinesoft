"use server";
/**
 * BC4 W1 · ARC-K (`wip-20/bc-design-arc.md` C-ARC1/2/3) · las actions de la pestaña «Archivados» de Configuración.
 * Solo exporta async (regla de `"use server"`): los tipos y el copy están en `lib/archive-types.ts`, la lógica pura en
 * `lib/archive-logic.ts` y los cuerpos (con el Actor ya resuelto) en `lib/archive-internal.ts`.
 *
 * Presupuesto (C-ARC1): el panel es `next/dynamic` y llama `getArchivedSummary` AL ABRIR (+0 sentencias en el render de
 * `/configuracion`): 1 tx y 1 sentencia. Cada página de la lista: 1 tx y 1 sentencia. Restaurar: la tx del área.
 * Cada action: `getActor()` → zod → gate del tipo → `runWithRls` con `where: { tenantId }` a mano dentro de cada área.
 */
import { withReadOnlyResult } from "@/lib/read-only-result";
import { getActor } from "@/lib/session";
import type { ActionResult } from "@/lib/validation";
import type { ArchiveRef, ArchivedPage, ArchivedSummary, ListArchivedInput } from "@/lib/archive-types";
import { archivedSummaryFor, listArchivedFor, restoreArchivedFor } from "@/lib/archive-internal";

/** Chips con contador de los tipos que el actor ve + el link de pacientes archivados (1 tx, 1 sentencia). */
export async function getArchivedSummary(): Promise<ActionResult<ArchivedSummary>> {
  return withReadOnlyResult(async () => archivedSummaryFor(await getActor()));
}

/** Una página (50) de un tipo, `archivedAt DESC, id DESC`; `cursor` = el `nextCursor` de la anterior (1 tx, 1 sentencia). */
export async function listArchived(input: ListArchivedInput): Promise<ActionResult<ArchivedPage>> {
  return withReadOnlyResult(async () => listArchivedFor(await getActor(), input));
}

/**
 * Restaura (también es el [Deshacer] del toast de archivar). Re-chequea el gate del tipo acá y el de la fila en la tx del
 * área; un choque de únicos vuelve como copy de C-ARC5 (nunca un 500). Las revalidaciones las hace cada área (sabe qué
 * pantallas muestran su tipo).
 */
export async function restoreArchived(ref: ArchiveRef): Promise<ActionResult<{ notice?: string }>> {
  return withReadOnlyResult(async () => restoreArchivedFor(await getActor(), ref));
}
