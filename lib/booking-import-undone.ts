import { Prisma } from "@prisma/client";

/**
 * INT-W1 (CZ): el mapeo del P0001 de M33b vive en un módulo HOJA (solo `@prisma/client`) y `lib/bookings-core.ts` lo
 * re-exporta. Por qué: `lib/public-booking.ts` lo necesita y está en la cadena de imports del wizard público; importarlo de
 * `bookings-core` (como quedó en W0) arrastraba `lib/visibility` → `react.cache` y rompía la colección de los render tests
 * que montan el wizard (`pp-ui-trn-br`, `cf3-sede-page`: «cache is not a function»). Es el mismo motivo por el que
 * `public-booking.ts` carga el reintento con `import()` (ver su comentario de `startPublicPayRetry`).
 */

/**
 * CZ M33b (§H-1 de BC3): el trigger "Booking_reject_import_undone" rechaza en la BASE un INSERT, o un cambio de `patientId`,
 * hacia un «Import deshecho» (`Patient.archivedReason = 'import_undo'`) con `RAISE EXCEPTION 'import-undone' USING ERRCODE =
 * 'P0001', HINT = 'kinesoft:import-undone'`. La app ya lo rechaza antes (`validateBookingRefsInTx` y
 * `lockAgendaKeysReadingImportUndone`, con la ficha `FOR KEY SHARE`), así que en la agenda esto es un respaldo; donde la app NO
 * miraba (el motor de Planes, `commitPlanRowsInTx`) es el único freno. Este mapeo evita que el P0001 llegue como 500 o como
 * «No pudimos…» genérico: el caller lo convierte en `bookingRefsError({ kind: "import-undone" })`.
 *
 * Cómo llega: el P0001 de un trigger durante una consulta de Prisma atraviesa como `PrismaClientUnknownRequestError` (o
 * `KnownRequestError` P2010 en las crudas) con el texto `import-undone` y el SQLSTATE en el mensaje; el HINT no siempre
 * viaja, así que se reconoce por el texto exacto del RAISE y, si el SQLSTATE vino, tiene que ser P0001. `null` = no es este
 * rechazo (el caller sigue con su manejo de siempre).
 *
 * ZF1 de CF6a (ZA-4): el texto `import-undone` ya no es «único en la base» como decía este comentario ([CZ-MIG7] lo fijó
 * cuando solo existía el trigger de M33b). Desde M36 lo levantan DOS funciones: la de M33b y
 * `booking_reject_import_undone_reopen` (reabrir un turno cancelado de un «Import deshecho»). Las dos significan lo mismo
 * —el turno apunta a un «Import deshecho»— y se mapean igual, así que el reconocimiento por texto sigue siendo correcto.
 */
export function importUndoneDbRejection(e: unknown): { kind: "import-undone" } | null {
  if (!(e instanceof Prisma.PrismaClientKnownRequestError || e instanceof Prisma.PrismaClientUnknownRequestError)) return null;
  const msg = e.message;
  if (!/\bimport-undone\b/.test(msg)) return null;
  const code = /SQLSTATE[: ]+([0-9A-Z]{5})|code: "([0-9A-Z]{5})"|Code: `([0-9A-Z]{5})`/.exec(msg);
  const sqlstate = code?.[1] ?? code?.[2] ?? code?.[3] ?? null;
  return sqlstate === null || sqlstate === "P0001" ? { kind: "import-undone" } : null;
}
