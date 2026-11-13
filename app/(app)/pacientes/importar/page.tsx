import { getActor, writableError } from "@/lib/session";
import { memberCapabilitiesForActor } from "@/lib/authz";
import { canImportPatients } from "@/lib/patient-import/access";
import { getOpenPatientImport, getPatientImportBatch } from "@/lib/patient-import";
import { IMPORT_COPY, IMPORT_ERROR_COPY } from "@/lib/patient-import/copy";
import { PageHeader } from "@/components/ui/page-header";
import { ButtonLink } from "@/components/ui/button";
import { ImportIntro } from "@/components/patients/import/setup/import-intro";
import { ImportNoAccess } from "@/components/patients/import/setup/import-no-access";
import { OpenImportCard, type OpenImport } from "@/components/patients/import/setup/open-import-card";
import { SETUP_COPY } from "@/components/patients/import/setup/setup-copy";
import styles from "@/components/patients/import/setup/setup.module.css";

export const metadata = { title: IMPORT_COPY.pageTitle };
export const dynamic = "force-dynamic";

/**
 * Por qué cada corte (C-IMP2, literal: «Chequeo con `memberCapabilitiesForActor(actor).has("tenant.sensitive")` y
 * `!actor.support`, en TODA action, página y ruta de importación»):
 * - Soporte primero y con su copy: `memberCapabilitiesForActor` ya le saca `tenant.sensitive`, pero «Solo el titular…»
 *   le diría algo falso a quien sí es titular de otro lado.
 * - Las caps del MIEMBRO, no `capabilitiesForActor` (ahí el soporte trae `SUPPORT_CAPS`, con `tenant.sensitive`).
 * - Solo lectura: subir ya escribe (el borrador), así que también se corta acá con el copy del modo.
 * Las actions vuelven a chequear todo: esto es UX (que no se vea una zona de subida que va a rebotar), la barrera es el
 * server. Sin permiso se explica el motivo en vez de un 404 (ver `ImportNoAccess`).
 */
async function importAccess(): Promise<{ ok: true } | { ok: false; reason: string }> {
  const actor = await getActor();
  if (actor.support) return { ok: false, reason: IMPORT_ERROR_COPY.support };
  // IMP-UP-1 (INT-W3): Titular o co-titular (`tenant.sensitive` + `account.export`).
  if (!canImportPatients(await memberCapabilitiesForActor(actor))) {
    return { ok: false, reason: IMPORT_ERROR_COPY.forbidden };
  }
  const ro = writableError(actor);
  if (ro) return { ok: false, reason: ro };
  return { ok: true };
}

/**
 * Lo abierto del consultorio, con su resumen. Un lote en DRAFT, COMMITTING o UNDOING (IMP-UNDO-3) se retoma: un tramo
 * cortado deja el lote en ese estado y esta página es por donde se vuelve. `null` = se puede subir otro.
 */
async function loadOpenImport(): Promise<{ ok: true; open: OpenImport | null } | { ok: false; reason: string }> {
  const open = await getOpenPatientImport();
  if (!open.ok) return { ok: false, reason: open.error };
  if (!open.data) return { ok: true, open: null };
  const summary = await getPatientImportBatch(open.data.batchId);
  return {
    ok: true,
    // INT-W3 (IMP-UI1-1): ejemplos por columna para el paso «Columnas» (el server los manda solo si el borrador los pide).
    open: {
      ...open.data,
      summary: summary.ok ? summary.data : null,
      samples: summary.ok ? (summary.data.mappingSamples ?? null) : null,
    },
  };
}

/**
 * /pacientes/importar (BC1 · IMP-UI1, plan §34.4 «Importar: flujo» 1-3): la entrada de «Importar pacientes».
 *
 * - Sin importación abierta: «Cómo funciona» + zona de subida (CSV o XLSX, ≤ 4 MB, 10.000 filas).
 * - Con una abierta: la tarjeta «Tenés una importación en curso» con «Retomar» (y «Descartar» si es borrador). Si el
 *   borrador todavía pide columnas, el paso de columnas va acá mismo.
 * - La vista previa y el confirmar viven en `/pacientes/importar/[batchId]` (IMP-UI2). Las URLs llevan solo el id del
 *   lote (opaco): nunca un nombre ni un DNI.
 */
export default async function ImportarPacientesPage() {
  const access = await importAccess();
  const state = access.ok ? await loadOpenImport() : access;

  return (
    <div className={styles.page}>
      <PageHeader
        eyebrow={SETUP_COPY.eyebrow}
        title={IMPORT_COPY.pageTitle}
        description={state.ok ? IMPORT_COPY.pageIntro : undefined}
        actions={
          <ButtonLink href="/pacientes" variant="ghost">
            {SETUP_COPY.back}
          </ButtonLink>
        }
      />
      {!state.ok ? (
        <ImportNoAccess reason={state.reason} />
      ) : state.open ? (
        <OpenImportCard open={state.open} />
      ) : (
        <ImportIntro />
      )}
    </div>
  );
}
