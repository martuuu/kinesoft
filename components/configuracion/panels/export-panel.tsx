import { ButtonLink } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { EyebrowLabel } from "@/components/ui/eyebrow";
import { StepUpProvider } from "@/components/account/step-up-modal";
import { ExportButton } from "./export-button";
import { EXPORT_COPY } from "./export-download";
import { ScopeTag } from "../scope-tag";

/**
 * Configuración → «Exportar datos» (BO5-C, plan §19.5; BO-D4). Solo para el OWNER: el export completo es la vía
 * más corta para sacar toda la PHI del consultorio y llevársela es decisión del titular (ADMIN no lo ve; la ruta
 * igual lo rechaza con 403, esto es UX). CF3b (M23, decisión de Martin del 05-nov): también el co-titular (es
 * profesional del consultorio; `canExportTenantData` de CT-K1 en la ruta). Por eso el aviso de abajo dice que cada
 * descarga queda registrada: con dos personas que pueden bajarla, el registro es lo que la hace auditable.
 *
 * La descarga es `GET /api/consultorio/export` (OWNER, 3 por hora por consultorio, soporte → 403), con un `<a download>`
 * y no un `fetch`: el navegador baja el archivo en streaming sin cargarlo entero en la memoria de la pestaña. `tenantId`
 * va en la URL solo cuando el que lo monta lo pasa (los consultorios bloqueados).
 *
 * CZ-EXP (CZ W1, ZA-8 de BC2; decisión 4 de Martin del 15-nov): desde CZ la ruta pide la 2FA prendida y el código
 * fresco de esta sesión (toda la HC del consultorio sale por acá). El link pasó a ser `ExportButton` (export-button.tsx):
 * confirma con `useStepUpAction` y recién después navega. Por eso el panel monta su `StepUpProvider` (en `(app)` no hay
 * uno global) y dice ANTES del clic por qué se pide el código (`EXPORT_COPY.stepUpReason`).
 *
 * Lo que incluye y lo que no sale de `EXPORT_FIELDS` (lib/tenant-export-logic.ts); si cambia allá, cambia acá. BC2
 * (C-HCR8): incluye TODA la historia clínica de todos los autores, más permisos, resúmenes por profesional y
 * confirmaciones; los exports por paciente o por ficha llevan solo lo visible para quien los pide.
 */
// CZ-EXP: la URL vive en export-download.tsx (lo liviano que también usa /suspendido, que ya no importa este archivo:
// el panel trae el modal de step-up y /suspendido es superficie pública). Se re-exporta para los que la leían de acá.
export { EXPORT_ROUTE, exportHref } from "./export-download";

const LIST_STYLE = {
  margin: "10px 0 0",
  paddingLeft: 18,
  display: "grid",
  gap: 6,
  fontSize: 13.5,
  lineHeight: 1.5,
  color: "var(--navy-700)",
} as const;

/** Consultorio bloqueado del que el usuario es OWNER (`AccessSnapshot.tenantBlocks` con `role === "OWNER"`). */
export type ExportBlockedTenant = { tenantId: string; tenantName: string; kind: "suspended" | "closed" };

/**
 * [BO-Z B6] Orden de los botones de consultorios bloqueados: el que pide la URL (`?tenant=`, el link del mail de
 * Plataforma) primero. Puro, para el test.
 */
export function orderExportBlocks(blocks: ExportBlockedTenant[], requestedTenantId?: string | null): ExportBlockedTenant[] {
  if (!requestedTenantId) return blocks;
  const hit = blocks.find((b) => b.tenantId === requestedTenantId);
  return hit ? [hit, ...blocks.filter((b) => b !== hit)] : blocks;
}

export function ExportPanel({
  tenantId,
  blocked = [],
  requestedTenantId = null,
  showActive = true,
  canImport = false,
  showExport = true,
}: {
  tenantId?: string | null;
  /**
   * [BO-Z B6] Consultorios suspendidos o dados de baja de los que es titular. Un titular de VARIOS consultorios con
   * uno suspendido entra al activo (el gate no lo manda a /suspendido): antes el link del mail lo dejaba en el export
   * del activo y no había cómo bajar el del suspendido. La ruta acepta `?tenant=` (OWNER de ese consultorio).
   */
  blocked?: ExportBlockedTenant[];
  /** `?tenant=` de la URL: ese va primero y en primario. */
  requestedTenantId?: string | null;
  /** false = no es Titular ni co-titular del consultorio activo (solo ve los bloqueados). */
  showActive?: boolean;
  /**
   * GA SET-1 (Anexo D) / SET-2P (§2.2): quien tiene «Configuración» ve «Traer datos», el enlace a Importar pacientes. Es
   * la otra mitad de «Respaldo y exportación»: lo que sale y lo que entra, en la misma pestaña.
   */
  canImport?: boolean;
  /**
   * GA SET-2P: false = solo «Traer datos» (quien tiene «Configuración» y atiende, pero no puede bajar el export). Default
   * true: los que montaban el panel antes no cambian.
   */
  showExport?: boolean;
}) {
  const ordered = orderExportBlocks(blocked, requestedTenantId);
  const requestedBlocked = !!requestedTenantId && blocked.some((b) => b.tenantId === requestedTenantId);
  return (
    <div style={{ display: "grid", gap: 14 }}>
      {showExport && (
      <>
      <Card style={{ padding: 20 }}>
        <div style={HEAD_STYLE}>
          <EyebrowLabel>Qué incluye</EyebrowLabel>
          <ScopeTag scope="consultorio" />
        </div>
        <p style={{ margin: "10px 0 0", fontSize: 13.5, lineHeight: 1.5, color: "var(--navy-700)" }}>
          Un archivo con <strong>todos los datos de tu consultorio</strong>, para guardarlo o llevarlo a otro sistema:
        </p>
        <ul style={LIST_STYLE}>
          <li>Datos del consultorio, sedes, salas, servicios y obras sociales.</li>
          <li>Equipo y profesionales (nombre, email, rol), con sus horarios y bloqueos.</li>
          <li>Pacientes con sus coberturas y contactos de emergencia, archivados incluidos.</li>
          <li>Turnos y pagos.</li>
          <li>Planes de tratamiento, sesiones y ejercicios de cada sesión.</li>
          {/* CF (30-oct): sin «EVA». Las filas de `EvaScore` siguen saliendo en el archivo (los datos quedan, §28.1 punto 4),
              pero la app ya no tiene EVA y nombrarla acá la prometía. */}
          {/* BC2 (C-HCR8, AUDIT §5.50 ampliado; ZB-19: reemplaza la línea «Historia clínica: diagnósticos, evaluaciones y
              notas.», que quedaba repetida): en la app cada profesional ve solo la HC que escribió o que le
              compartieron, y el Titular no ve la ajena (decisión 7); el export completo es la excepción y la incluye
              TODA. Se dice explícito porque es lo que lo hace delicado. */}
          <li data-export-hc-all>
            <strong>Toda la historia clínica, de todos los profesionales</strong>, aunque en la app cada uno vea solo la
            suya y la que le compartieron. También con quién compartió cada uno, el diagnóstico de cada profesional y
            qué sesiones confirmó el responsable del plan.
          </li>
          <li>El registro de actividad de los últimos 12 meses.</li>
        </ul>
      </Card>

      <Card style={{ padding: 20 }}>
        <EyebrowLabel>Qué no incluye</EyebrowLabel>
        <ul style={LIST_STYLE}>
          <li>
            <strong>Los archivos adjuntos</strong> (PDF, imágenes, estudios): solo su nombre, tipo, tamaño y fecha. Cada
            archivo se descarga desde la ficha del paciente.
          </li>
          <li>Contraseñas, links de invitación y datos de las cuentas de acceso.</li>
          <li>El detalle técnico de Mercado Pago (los pagos sí están, con monto y estado).</li>
        </ul>
      </Card>

      <Card style={{ padding: 20 }}>
        <EyebrowLabel>Descargar</EyebrowLabel>
        <p style={{ margin: "10px 0 0", fontSize: 13.5, lineHeight: 1.5, color: "var(--navy-700)" }}>
          El archivo es un <strong>JSON</strong> (formato estándar que cualquier sistema puede leer). Tiene datos de
          salud de tus pacientes: guardalo en un lugar seguro y no lo mandes por mail ni chat.
        </p>
        {/* CZ-EXP: el aviso va ANTES del clic (el modal del código lo repite con `stepUpReason`): sin 2FA prendida no se puede descargar, y así no es una sorpresa. */}
        <p data-export-step-up-reason style={{ margin: "8px 0 14px", fontSize: 13.5, lineHeight: 1.5, color: "var(--navy-700)" }}>
          {EXPORT_COPY.stepUpReason}
        </p>
        <StepUpProvider stepUpReason={EXPORT_COPY.stepUpReason}>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "flex-start" }}>
            {ordered.map((b) => (
              <ExportButton
                key={b.tenantId}
                tenantId={b.tenantId}
                marker={b.tenantId}
                primary={b.tenantId === requestedTenantId || !showActive}
                label={`Descargar el export de ${b.tenantName} (${b.kind === "closed" ? "dado de baja" : "suspendido"})`}
              />
            ))}
            {showActive && (
              <ExportButton
                tenantId={tenantId}
                primary={!requestedBlocked}
                label={ordered.length > 0 ? "Descargar el export de este consultorio" : "Descargar export"}
              />
            )}
          </div>
        </StepUpProvider>
        <p style={{ margin: "12px 0 0", fontSize: 12.5, lineHeight: 1.5, color: "var(--navy-500)" }}>
          Con muchos pacientes puede tardar unos minutos: dejá la pestaña abierta hasta que termine. Podés descargarlo
          hasta 3 veces por hora. Cada descarga queda registrada.
        </p>
      </Card>
      </>
      )}

      {canImport && (
        <Card id="traer" style={{ padding: 20, scrollMarginTop: 80 }} data-export-import>
          <div style={HEAD_STYLE}>
            <EyebrowLabel>{EXPORT_PANEL_COPY.importTitle}</EyebrowLabel>
            <ScopeTag scope="consultorio" />
          </div>
          <p style={{ margin: "10px 0 12px", fontSize: 13.5, lineHeight: 1.5, color: "var(--navy-700)" }}>
            {EXPORT_PANEL_COPY.importIntro}
          </p>
          <ButtonLink href={IMPORT_PATIENTS_HREF} variant="ghost" size="sm">
            {EXPORT_PANEL_COPY.importLink}
          </ButtonLink>
        </Card>
      )}
    </div>
  );
}

/** GA SET-2P: destino de «Traer datos» (la ruta de BC1, `app/(app)/pacientes/importar`). */
export const IMPORT_PATIENTS_HREF = "/pacientes/importar";

export const EXPORT_PANEL_COPY = {
  importTitle: "Traer datos",
  importIntro:
    "¿Tenés tus pacientes en otro sistema o en una planilla? Subí el archivo (Excel o CSV) y los revisás antes de que entren.",
  importLink: "Importar pacientes",
} as const;

const HEAD_STYLE: React.CSSProperties = { display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap" };
