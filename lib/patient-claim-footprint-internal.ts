import "server-only";
import type { Prisma } from "@prisma/client";

/**
 * [PP · CLAIM-TRN] ¿La ficha creada online ya tiene algo cargado por el consultorio? (plan §33, C-PP3).
 *
 * Por qué existe: C-PP3 solo deja reclamar una ficha creada en el turnero mientras siga «vacía» del lado clínico: sin
 * evoluciones de la historia clínica, sin fichas compartidas (`PatientDocument`) y sin plan de tratamiento. Si el
 * consultorio ya cargó algo, el vínculo lo decide el consultorio (pedido de vínculo, R1), nunca un reclamo automático:
 * quien reclama con una prueba vieja o ajena no puede quedarse con lo que el equipo escribió.
 *
 * Por qué en un módulo propio y no en `lib/portal-link-internal.ts`: los guards del portal (el estático de evoluciones,
 * EV2-1a, y el del grafo de imports, FC-1e) prohíben que un archivo `lib/portal*.ts` (o cualquier cosa que el portal
 * alcance por imports) nombre el modelo de las evoluciones, comentarios incluidos. Esta consulta es la ÚNICA excepción que
 * necesita el reclamo y se aísla acá: un EXISTS que no selecciona ninguna columna (devuelve un booleano), en una sola
 * línea fija que el guard del grafo acepta por regex exacta (handoff PP-CLAIM-TRN → `portal-documents-guard`). Nada
 * de la historia clínica sale de este módulo.
 *
 * Corre dentro de la tx del reclamo, DESPUÉS del `SELECT … FOR UPDATE` de la ficha: un alta de evolución, documento o
 * plan sobre esa ficha toma `FOR KEY SHARE` por su FK y espera a que el reclamo termine (o el reclamo la ve si llegó
 * antes). Sin ese orden, una carga del consultorio entre este chequeo y el CAS dejaba vinculada una ficha con datos.
 */
export async function patientHasClinicFootprintInTx(
  tx: Prisma.TransactionClient,
  tenantId: string,
  patientId: string,
): Promise<boolean> {
  const rows = await tx.$queryRaw<Array<{ has: boolean }>>`
    SELECT (
      EXISTS (SELECT 1 FROM "ClinicalNote" WHERE "tenantId" = ${tenantId} AND "patientId" = ${patientId})
      OR EXISTS (SELECT 1 FROM "PatientDocument" WHERE "tenantId" = ${tenantId} AND "patientId" = ${patientId})
      OR EXISTS (SELECT 1 FROM "TreatmentProgram" WHERE "tenantId" = ${tenantId} AND "patientId" = ${patientId})
    ) AS "has"`;
  // Fail closed: sin fila (no debería pasar con un SELECT de una expresión) cuenta como «tiene».
  return rows[0]?.has !== false;
}
