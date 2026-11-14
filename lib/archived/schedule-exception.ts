/**
 * BC4 W1 · ARC-K · ESQUELETO del área «scheduleException» de Archivados (`wip-20/bc-design-arc.md` C-ARC1, §E). En W2 lo
 * reemplaza ENTERO su dueño (ARC-AG) manteniendo el nombre del export (`scheduleExceptionArea`), que es lo que importa el
 * dispatcher `AREAS` de `lib/archive-internal.ts`.
 *
 * Mientras tanto no cuenta, no lista y no restaura nada: `countSql` es un `SELECT 0` (el resumen sigue siendo UNA
 * sentencia), `listInTx` devuelve `[]` sin tocar la base y `restore` responde `ARCHIVE_COPY.pending` (nunca un 500).
 * Qué tiene que hacer cada método: la interfaz `ArchiveArea` de `lib/archive-types.ts` (modelo: `ScheduleException`).
 */
import "server-only";
import { Prisma } from "@prisma/client";
import { ARCHIVE_COPY, type ArchiveArea } from "@/lib/archive-types";

export const scheduleExceptionArea: ArchiveArea<"scheduleException"> = {
  kind: "scheduleException",
  countSql: () => Prisma.sql`SELECT 0`,
  listInTx: async () => [],
  restore: async () => ({ ok: false, error: ARCHIVE_COPY.pending }),
};
