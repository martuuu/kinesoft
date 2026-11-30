import Link from "next/link";
import { canImportPatients } from "@/lib/patient-import/access";
import { listPatients } from "@/lib/patients";
import { listInsurers } from "@/lib/insurers";
import { loadFilterFacets } from "@/lib/exercises";
import { getCapabilities, getTenantModules } from "@/lib/authz";
import { getActor } from "@/lib/session";
import { listPractitioners } from "@/lib/bookings";
import { whatsAppPatientUiFlags } from "@/lib/whatsapp-patient-ui-internal";
import { displayMemberName } from "@/lib/display-name";
import { newPatientMode } from "@/components/patients/patient-form-payload";
import { listPractitionerNames } from "@/lib/practitioner-names-internal";
import type { PatientSort } from "@/lib/patients-types";
import {
  DIRECTORY_IMPORT_FILTER_VALUES,
  normalizeDirectoryFilter,
  parseDirectoryImportFilters,
} from "@/lib/patients-list-logic";
import { Card } from "@/components/ui/card";
import { PageHeader } from "@/components/ui/page-header";
import directory from "@/components/patients/patients-directory.module.css";
import { ButtonLink } from "@/components/ui/button";
import { DownloadButton } from "@/components/ui/download-button";
import { IconUsers } from "@/components/ui/icons";
import { NewPatientButton } from "@/components/patients/new-patient-button";
import { PatientsSearchBar } from "@/components/patients/patients-search-bar";
import { PatientsList, PatientsListHead } from "@/components/patients/patients-list";
import { AdvancedPatientFilters } from "@/components/patients/advanced-filters";
import { ScrollFadeRow } from "@/components/patients/scroll-fade-row";
import { InsurerFilterSelect } from "@/components/patients/insurer-filter-select";
import { BulkActionBar, BulkSelectProvider } from "@/components/patients/bulk-select";
import { PatientsPageIndicator, PatientsPagination } from "@/components/patients/patients-pagination";
import { PATIENTS_EXPORT_STATUS_MESSAGES } from "@/lib/patients-export-copy";

/** Separador de miles AR en el conteo del h1 («1.234 pacientes»). */
const COUNT = new Intl.NumberFormat("es-AR");

export const metadata = { title: "Pacientes" };
export const dynamic = "force-dynamic";

type SP = {
  q?: string;
  /** CF2 (decisión 3): solo `archived` filtra; `active`/`no-program` de un link viejo se leen como `all`. */
  filter?: string;
  sort?: PatientSort;
  /** T3e-2p: id del catálogo o `particular` (antes `?insurer=` de texto, que ya no se lee). */
  os?: string;
  ageMin?: string;
  ageMax?: string;
  diagnosisSlug?: string;
  lastVisitFrom?: string;
  lastVisitTo?: string;
  /** HD-10: página del directorio (1-based); el server la recorta a `[1, pageCount]`. */
  page?: string;
  /** BC1: `?dni=falta`, `?asignado=comun`, `?origen=importados` (`parseDirectoryImportFilters`; otro valor = apagado). */
  dni?: string;
  asignado?: string;
  origen?: string;
};

const SORT_OPTIONS: { value: PatientSort; label: string }[] = [
  { value: "lastName.asc", label: "Apellido A→Z" },
  { value: "lastName.desc", label: "Apellido Z→A" },
  { value: "createdAt.desc", label: "Más recientes" },
  { value: "upcoming.asc", label: "Próximo turno" },
  { value: "lastVisit.desc", label: "Última visita" },
];

export default async function PacientesPage({ searchParams }: { searchParams: SP }) {
  // EV1-B: sin `diagnostico` (General) no hay filtro por diagnóstico. CF2 (decisión 3 de Martin): la columna de plan
  // y las pastillas «Con plan/Sin plan» salieron para todos. Un `?filter=active` o `?diagnosisSlug=` que llegue por
  // URL se normaliza acá para la UI (los links no lo arrastran) y `listPatients` también lo ignora: esconder es UX, la
  // barrera es el server.
  // CF2: sin `clinical.read` tampoco hay «Último diagnóstico» (HC); el slug de un link compartido se descarta acá
  // para que la lista no quede vacía sin un filtro visible que lo explique.
  // `capsP` se reusa abajo (alta de la recepción): una sola promesa de capabilities por request.
  const capsP = getCapabilities();
  const [modules, capsForFilters] = await Promise.all([getTenantModules(), capsP]);
  const clinicalRead = capsForFilters.has("clinical.read");
  const diagnosisEnabled = modules.has("diagnostico") && clinicalRead;
  const q = searchParams.q ?? "";
  // CF2 (decisión 3 de Martin): las pastillas «Con plan / Sin plan» salieron para todos; `?filter=` ≠ `archived` → `all`.
  const filter = normalizeDirectoryFilter(searchParams.filter);
  const sort = (searchParams.sort ?? "lastName.asc") as PatientSort;
  const os = searchParams.os?.trim() ?? "";
  const ageMin = searchParams.ageMin ? Number(searchParams.ageMin) : undefined;
  const ageMax = searchParams.ageMax ? Number(searchParams.ageMax) : undefined;
  const diagnosisSlug = diagnosisEnabled ? (searchParams.diagnosisSlug ?? "") : "";
  const lastVisitFrom = searchParams.lastVisitFrom ?? "";
  const lastVisitTo = searchParams.lastVisitTo ?? "";
  // BC1 IMP-UI3: «Falta DNI», «Consultorio común», «Importados». No están enmascarados (miran datos que también muestra
  // la fila básica), así que valen para todos los roles.
  const importFilters = parseDirectoryImportFilters(searchParams);
  const importFilterOn = importFilters.missingDni || importFilters.commonOnly || importFilters.importedOnly;

  // Conditions list — reusing `loadFilterFacets` keeps the catalog
  // cached (1h TTL) so the page renders without an extra DB roundtrip
  // on warm cache hits.
  // T3d-1u: la lista de profesionales del alta de la recepción sale de `listPractitioners` (cacheada por tag
  // `practitioners`, reservables y sin suspender: el mismo filtro que valida `createPatient`). Solo se pide en ese modo,
  // y en paralelo con el resto (encadenada a las capabilities, que ya están en el cache del request).
  // WA-U3: casilla de WhatsApp del alta. Con `WHATSAPP_MODE=off`, 0 sentencias; con cuenta, cacheada por tag.
  // GA WA2 (D-WA2-10): `whatsAppPatientUiFlags` suma `consentDefault` (casilla pretildada) bajo el mismo tag de las
  // cuentas: sin remitente activo no lee el `Tenant`.
  // HD-10: `listPatients` devuelve UNA página (50) con `total` y `totals` calculados sobre todas las filas visibles.
  // CF2 (decisión 2): nombres de TODOS los profesionales (también suspendidos y quitados) para la celda
  // «Profesional»; cacheado por tag `practitioners`, 0 sentencias en caliente.
  const [patientsPage, facets, insurers, caps, actor, assigneeRows, waFlags, practitionerNameRows] = await Promise.all([
    listPatients({
      q,
      filter,
      sort,
      insurerKey: os || undefined,
      ageMin: Number.isFinite(ageMin) ? ageMin : undefined,
      ageMax: Number.isFinite(ageMax) ? ageMax : undefined,
      diagnosisSlug: diagnosisSlug || undefined,
      lastVisitFrom: lastVisitFrom || undefined,
      lastVisitTo: lastVisitTo || undefined,
      page: searchParams.page ? Number(searchParams.page) : undefined,
      ...importFilters,
    }),
    loadFilterFacets(),
    listInsurers({ onlyActive: true }),
    capsP,
    getActor(),
    // BC1 IMP-UI3: la misma lista alimenta «Asignar a…» (mismo filtro que valida `bulkAssignPatients`:
    // `bookablePractitionerWhere(…, { includeDisabledFilter: true })`), así que también se pide con `tenant.sensitive`.
    Promise.all([capsP, getActor()]).then(([c, a]) =>
      newPatientMode(c, { support: !!a.support }) === "admin" || (c.has("tenant.sensitive") && !a.support)
        ? listPractitioners()
        : null
    ),
    getActor().then((a) => whatsAppPatientUiFlags(a.tenantId)),
    listPractitionerNames(),
  ]);
  const practitionerNames: Record<string, string> = Object.fromEntries(
    practitionerNameRows.map((p) => [p.id, p.name]),
  );
  // T3d-1u (plan §23.5): sin clinical.read, `createPatient` exige `assignTo` (el profesional a cargo). Antes (P0-S07sp)
  // el botón se escondía para la Secretaria y ella daba de alta solo desde el modal del turno; ahora el alta de la
  // recepción pide «Profesional a cargo» obligatorio y no tiene notas ni diagnóstico. Facturación sigue sin alta.
  const createMode = newPatientMode(caps, { support: !!actor.support });
  const canCreateHere = createMode !== null;
  const assignees =
    createMode === "admin"
      ? (assigneeRows ?? []).map((p) => ({ id: p.id, name: displayMemberName(p.user.fullName) }))
      : undefined;
  // BC1 IMP-UI3 (C-IMP2 / C-IMP7): importar y «Asignar a…» en lote son `tenant.sensitive` y nunca de soporte (las
  // actions lo rechazan igual: esconder es UX, la barrera es el server). `caps` de soporte es `SUPPORT_CAPS`, que puede
  // traer `tenant.sensitive`: por eso el `!actor.support` explícito.
  const canSensitive = caps.has("tenant.sensitive") && !actor.support;
  // IMP-UP-1 (INT-W3): importar es más estricto que «Asignar a…»: Titular o co-titular (`account.export`).
  const canImport = canSensitive && canImportPatients(caps);
  const assignTargets = canSensitive
    ? (assigneeRows ?? []).map((p) => ({ id: p.id, name: displayMemberName(p.user.fullName) }))
    : undefined;
  const osOptions = insurers.filter((i) => !i.isParticular).map((i) => ({ id: i.id, name: i.name }));
  const patients = patientsPage.rows;

  // HD-10: `page` NO es parte del estado que se arrastra. Solo la paginación la pone (`baseQS({ page })`); cualquier otro
  // link (orden, archivados) y los forms GET (`preserved` de la OS, `preservedParams` de los avanzados) salen sin ella:
  // la página 3 de «Apellido A→Z» no es la 3 de «Próximo turno», y un filtro que deja 12 filas caería recortado a la
  // última página en vez de mostrarse desde arriba.
  const filterParams: Record<string, string | undefined> = {
    q,
    filter,
    sort,
    os,
    ageMin: ageMin?.toString(),
    ageMax: ageMax?.toString(),
    diagnosisSlug,
    lastVisitFrom,
    lastVisitTo,
    // BC1: los filtros del import se arrastran como los demás (orden, archivados, paginación, cobertura).
    dni: importFilters.missingDni ? DIRECTORY_IMPORT_FILTER_VALUES.dni : undefined,
    asignado: importFilters.commonOnly ? DIRECTORY_IMPORT_FILTER_VALUES.asignado : undefined,
    origen: importFilters.importedOnly ? DIRECTORY_IMPORT_FILTER_VALUES.origen : undefined,
  };
  const baseQS = (override: Record<string, string | undefined> & { page?: string }) => {
    const sp = new URLSearchParams();
    const merged: Record<string, string | undefined> = { ...filterParams, page: undefined, ...override };
    // La 1 es la URL sin `page` (una sola URL canónica por vista).
    if (merged.page === "1") merged.page = undefined;
    for (const [k, v] of Object.entries(merged)) {
      if (v) sp.set(k, v);
    }
    const qs = sp.toString();
    return qs ? `?${qs}` : "";
  };

  const advancedCurrent = {
    ageMin: searchParams.ageMin,
    ageMax: searchParams.ageMax,
    diagnosisSlug,
    lastVisitFrom,
    lastVisitTo,
    ...importFilters,
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
      {/* PF1.1 (C-PF5.3): `PageHeader` (eyebrow + h1 + acciones). El conteo queda en el h1 con el color de marca. */}
      <PageHeader
        eyebrow="Pacientes"
        title={
          <>
            Directorio · <span style={{ color: "var(--sky-700)" }}>{COUNT.format(patientsPage.total)}</span>{" "}
            {patientsPage.total === 1 ? "paciente" : "pacientes"}
          </>
        }
        actions={
          <>
            {/* En "Archivados" exporta los archivados (la ruta excluye por default). */}
            {/* GA · LOAD-PAC1 (relevamiento LOAD-0 §2.e): antes un `<a target=_blank>` (PF1.1): pestaña en blanco hasta
                que llegaba el CSV y un 413/429 abría texto plano. `DownloadButton` baja con `fetch` + blob, dice
                «Preparando…» y el error legible va al lado; su lógica se carga al clic (no suma al first load). */}
            <DownloadButton
              href={`/api/pacientes/export${filter === "archived" ? "?archived=only" : ""}`}
              filename="pacientes.csv"
              statusMessages={PATIENTS_EXPORT_STATUS_MESSAGES}
            >
              Exportar CSV
            </DownloadButton>
            {/* BC1 IMP-UI3: secundario, al lado de «Nuevo paciente». No hay menú de acciones en el celular (las acciones
                bajan a una fila a lo ancho y el alta es un FAB): queda visible ahí también. */}
            {canImport && (
              <ButtonLink
                href="/pacientes/importar"
                variant="ghost"
                className={directory.headerTap}
                style={{ textDecoration: "none" }}
              >
                Importar pacientes
              </ButtonLink>
            )}
            {canCreateHere && (
              <NewPatientButton
                insurers={osOptions}
                assignees={assignees}
                whatsappActive={waFlags.active}
                whatsappConsentDefault={waFlags.consentDefault}
              />
            )}
          </>
        }
      />

      <PatientsSearchBar />

      {/* Sort + advanced filters row */}
      {/* MB2-PAC (R-MB-24): `ScrollFadeRow` prende el fade de borde cuando la fila scrollea (< 768). */}
      <ScrollFadeRow
        className={directory.sortRow}
        style={{
          display: "flex",
          alignItems: "center",
          gap: 12,
          flexWrap: "wrap",
          fontSize: 12,
          color: "var(--navy-500)",
        }}
      >
        <span style={{ fontWeight: 600 }}>Ordenar:</span>
        {SORT_OPTIONS.map((s) => {
          const on = sort === s.value;
          return (
            <Link
              key={s.value}
              href={`/pacientes${baseQS({ sort: s.value })}`}
              scroll={false}
              style={{
                padding: "5px 10px",
                borderRadius: 999,
                fontSize: 11.5,
                fontWeight: 600,
                background: on ? "var(--sky-700)" : "rgba(255,255,255,0.6)",
                color: on ? "#fff" : "var(--navy-700)",
                textDecoration: "none",
                border: on ? "none" : "1px solid rgba(15,30,51,0.06)",
              }}
            >
              {s.label}
            </Link>
          );
        })}
        <span style={{ marginLeft: 12, fontWeight: 600 }}>Cobertura:</span>
        {/* T3e-2p (§23.9): `<select>` nativo con el catálogo activo (sin la fila Particular, que es su propia opción). */}
        {/* GA · 4b-ZF (M2 del revisor, [GA-4B-ZF-3]): el `<select>` es no controlado y `NavForm` navega blando (React
            reusa el nodo): sin `key`, «Atrás» o «Ver archivados» dejaban pintada la OS de antes con la lista de otra. */}
        <InsurerFilterSelect
          key={os}
          value={os}
          insurers={osOptions}
          preserved={{ ...filterParams, os: undefined }}
        />
        <Link
          href={`/pacientes${baseQS({ filter: filter === "archived" ? "all" : "archived" })}`}
          scroll={false}
          style={{
            marginLeft: "auto",
            padding: "5px 10px",
            borderRadius: 999,
            fontSize: 11.5,
            fontWeight: 600,
            background: filter === "archived" ? "var(--navy-900)" : "rgba(255,255,255,0.6)",
            color: filter === "archived" ? "#fff" : "var(--navy-500)",
            textDecoration: "none",
            border: "1px solid rgba(15,30,51,0.06)",
          }}
        >
          {filter === "archived" ? "Volver a activos" : "Ver archivados"}
        </Link>
        {/* PV ZF2 (M6): la paginación también arriba, compacta, en la misma fila (ver PatientsPageIndicator). */}
        {patients.length > 0 && (
          <PatientsPageIndicator
            page={patientsPage.page}
            pageCount={patientsPage.pageCount}
            hrefFor={(p) => `/pacientes${baseQS({ page: String(p) })}`}
          />
        )}
      </ScrollFadeRow>

      {/* GA · 4b-ZF ([GA-4B-ZF-3]): mismo motivo que el select de OS: los campos del panel son `defaultValue`. La `key`
          serializa los filtros vigentes; cambiar solo el orden o la búsqueda no lo vuelve a montar (no cierra el panel). */}
      <AdvancedPatientFilters
        key={JSON.stringify(advancedCurrent)}
        conditions={facets.conditions}
        preservedParams={{ q, filter, sort, os }}
        clinicalRead={clinicalRead}
        current={advancedCurrent}
      />

      {patients.length === 0 ? (
        <EmptyState
          filtered={Boolean(importFilterOn || q || os || ageMin != null || ageMax != null || diagnosisSlug || lastVisitFrom || lastVisitTo || filter !== "all")}
          canCreate={canCreateHere}
        />
      ) : (
        // HD-10: `key` por URL = la selección es de ESTA página/vista; cambiar de página o de filtro la vacía (si no, el
        // provider sobrevive a la navegación suave y «Archivar» se llevaría filas que ya no se ven).
        <BulkSelectProvider key={baseQS({ page: String(patientsPage.page) })}>
        <Card style={{ padding: 0, overflow: "hidden" }}>
          {/* CF2: el encabezado vive junto a las filas (mismo rótulo por vertical y misma grilla). */}
          <PatientsListHead selectableIds={patients.filter((p) => p.access === "full").map((p) => p.id)} />
          {/* HF-ARC: «Eliminar paciente» en las filas `admin` para quien edita los datos (Secretaría, Titular sin
              agenda); `caps` de soporte no trae `patients.editAdmin` y además va en solo lectura. */}
          <PatientsList
            rows={patients}
            archived={filter === "archived"}
            practitionerNames={practitionerNames}
            canEditAdmin={caps.has("patients.editAdmin") && !actor.support}
          />
        </Card>
        <BulkActionBar archivedView={filter === "archived"} assignTo={filter === "archived" ? undefined : assignTargets} />
        </BulkSelectProvider>
      )}

      {/* HD-10: debajo de la lista; con una sola página no se muestra (el total ya está en el h1). */}
      {patients.length > 0 && (
        <PatientsPagination
          page={patientsPage.page}
          pageCount={patientsPage.pageCount}
          total={patientsPage.total}
          hrefFor={(p) => `/pacientes${baseQS({ page: String(p) })}`}
        />
      )}
    </div>
  );
}

/**
 * Vacío del directorio (C-PF5.5). Antes decía «Usá el botón “Nuevo paciente”» en un `<span>` con ícono que parecía
 * un botón y no hacía nada. Con filtros: «Quitar filtros» (link real a la vista sin filtros). Sin filtros: el
 * texto apunta al botón del encabezado, que solo existe si el rol puede crear (desde T3d-1u también la Secretaria;
 * Facturación no da de alta).
 */
function EmptyState({ filtered, canCreate }: { filtered: boolean; canCreate: boolean }) {
  return (
    <Card style={{ padding: 40, textAlign: "center" }}>
      <div
        style={{
          width: 56,
          height: 56,
          borderRadius: "50%",
          background: "var(--sky-100)",
          color: "var(--sky-700)",
          margin: "0 auto 12px",
          display: "inline-flex",
          alignItems: "center",
          justifyContent: "center",
        }}
      >
        <IconUsers size={26} />
      </div>
      <h2 className="k-display" style={{ fontSize: 18, fontWeight: 700, margin: 0 }}>
        {filtered ? "Ningún paciente coincide con la búsqueda" : "Todavía no hay pacientes"}
      </h2>
      <p style={{ color: "var(--navy-500)", maxWidth: 380, margin: "8px auto 16px" }}>
        {filtered
          ? "Probá con otro nombre o DNI, o quitá los filtros."
          : canCreate
            ? "Creá el primero con «Nuevo paciente», arriba a la derecha."
            : "Los pacientes se dan de alta al agendar su primer turno."}
      </p>
      {filtered && (
        <ButtonLink href="/pacientes" variant="ghost" style={{ textDecoration: "none" }}>
          Quitar filtros
        </ButtonLink>
      )}
    </Card>
  );
}
