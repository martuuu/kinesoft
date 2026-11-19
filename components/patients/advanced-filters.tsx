"use client";

/**
 * Collapsible "Filtros avanzados" panel for /pacientes. Submits via
 * URL query params (GET) so the result is SSR + shareable. Uses native
 * inputs (no dual-slider dependency) — two numeric fields for the age
 * range cover the use case with less surface area.
 *
 * GA · LOAD-PAC1 (relevamiento LOAD-0 §2.d): el form era un GET nativo y «Aplicar filtros» recargaba el documento
 * entero, sin señal. Ahora es `NavForm`: navega dentro de la app (barra global, «Actualizando…», campos atenuados) a la
 * misma `/pacientes?<campos>`; sin JS sigue siendo el GET de siempre. Los vacíos no viajan (el server ya los trataba
 * como ausentes: `searchParams.ageMin ? … : undefined`).
 */
import { useState } from "react";
import { useTenantModules } from "@/components/layout/tenant-modules-context";
import { Tag } from "@/components/ui/tag";
import { NavForm } from "@/components/ui/nav-form";
import { DIRECTORY_IMPORT_FILTER_VALUES } from "@/lib/patients-list-logic";
import { IMPORT_BADGES } from "@/lib/patient-import/badges";
import styles from "./patients-directory.module.css";

/**
 * BC1 IMP-UI3 (decisiones 4 y 25 de Martin): «Mostrar solo» del import. `name`/`value` son los literales de la URL
 * (`?dni=falta`, `?asignado=comun`, `?origen=importados`) que lee `parseDirectoryImportFilters`; cualquier otro valor
 * el server lo ignora. Se combinan con AND (como el resto de los filtros).
 */
const IMPORT_FLAG_FILTERS = [
  { name: "dni", value: DIRECTORY_IMPORT_FILTER_VALUES.dni, label: IMPORT_BADGES.missingDni, key: "missingDni" },
  { name: "asignado", value: DIRECTORY_IMPORT_FILTER_VALUES.asignado, label: IMPORT_BADGES.common, key: "commonOnly" },
  { name: "origen", value: DIRECTORY_IMPORT_FILTER_VALUES.origen, label: "Importados", key: "importedOnly" },
] as const;

type ConditionOption = { slug: string; name: string };

export function AdvancedPatientFilters({
  conditions,
  preservedParams,
  current,
  clinicalRead,
}: {
  conditions: ConditionOption[];
  /**
   * CF2 (§29): el actor tiene `clinical.read`. Sin eso (Secretaria, Admin, Facturación) «Último diagnóstico» no se
   * ofrece: el diagnóstico es HC y el server ya acota ese filtro a filas `full` (`clinicalFilter`), así que para ese
   * rol el select solo podía vaciar la lista.
   */
  clinicalRead: boolean;
  /** Hidden inputs to preserve (q, filter, sort, insurer). */
  preservedParams: Record<string, string | undefined>;
  current: {
    ageMin?: string;
    ageMax?: string;
    diagnosisSlug?: string;
    lastVisitFrom?: string;
    lastVisitTo?: string;
    /** BC1: filtros del import prendidos en la URL (`parseDirectoryImportFilters`). */
    missingDni?: boolean;
    commonOnly?: boolean;
    importedOnly?: boolean;
  };
}) {
  // EV1-B: sin `diagnostico` (General) no hay «Último diagnóstico»: el select
  // quedaba vacío (sin condiciones) y `listPatients` ignora el slug igual.
  const diagnosisEnabled = useTenantModules().has("diagnostico") && clinicalRead;
  const importFlagsOn = IMPORT_FLAG_FILTERS.filter((f) => current[f.key]).length;
  const activeCount =
    (current.ageMin ? 1 : 0) +
    (current.ageMax ? 1 : 0) +
    (current.diagnosisSlug ? 1 : 0) +
    (current.lastVisitFrom ? 1 : 0) +
    (current.lastVisitTo ? 1 : 0) +
    importFlagsOn;
  // Abierto si hay un filtro del FORMULARIO prendido. ZB-8: los del import NO lo abren: quien llega desde «Con «Falta
  // DNI»» del import a 390 veía el formulario (~1.000 px) en vez de los pacientes. Con el panel cerrado, los del import
  // prendidos se muestran como chips al lado del botón, para que se vea por qué la lista está acotada.
  const [open, setOpen] = useState(activeCount - importFlagsOn > 0);
  const importFlagsActive = IMPORT_FLAG_FILTERS.filter((f) => current[f.key]);

  return (
    <div style={{ width: "100%" }}>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        // MB2-PAC (R-MB-24): 31 px en el celular → 44 en tablet hacia abajo (por clase: el inline no se pisa).
        className={styles.filtersToggle}
        style={{
          padding: "6px 12px",
          borderRadius: 999,
          fontSize: 11.5,
          fontWeight: 600,
          background: activeCount > 0 ? "var(--lime-300)" : "rgba(255,255,255,0.7)",
          color: "var(--navy-900)",
          border: "1px solid rgba(15,30,51,0.08)",
          cursor: "pointer",
          display: "inline-flex",
          alignItems: "center",
          gap: 6,
        }}
      >
        <span
          aria-hidden
          style={{
            display: "inline-block",
            transition: "transform 160ms ease",
            transform: open ? "rotate(90deg)" : "none",
          }}
        >
          ›
        </span>
        Filtros avanzados
        {activeCount > 0 && (
          <span
            style={{
              padding: "1px 6px",
              borderRadius: 999,
              background: "var(--navy-900)",
              color: "#fff",
              fontSize: 10,
            }}
          >
            {activeCount}
          </span>
        )}
      </button>
      {!open && importFlagsActive.length > 0 && (
        <span
          data-testid="import-flag-chips"
          style={{ display: "inline-flex", flexWrap: "wrap", gap: 6, marginLeft: 8, verticalAlign: "middle" }}
        >
          {importFlagsActive.map((f) => (
            <Tag key={f.key} tone="sky">
              {f.label}
            </Tag>
          ))}
        </span>
      )}

      {open && (
        <NavForm
          action="/pacientes"
          className={styles.filtersForm}
          pendingClassName={styles.filtersPending}
          style={{
            marginTop: 10,
            padding: 14,
            borderRadius: 14,
            background: "rgba(255,255,255,0.7)",
            border: "1px solid rgba(15,30,51,0.08)",
          }}
        >
          {/* La grilla va adentro: la región de estado de `NavForm` (siempre montada) sería otra celda y sumaría una
              fila vacía con su `gap` al pie del panel. */}
          <div
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))",
              gap: 12,
              alignItems: "end",
            }}
          >
            {/* Preserve existing search/sort/etc. params */}
            {Object.entries(preservedParams).map(([k, v]) =>
              v ? <input key={k} type="hidden" name={k} value={v} /> : null
            )}

            <Field label="Edad mínima">
              <input
                type="number"
                name="ageMin"
                min={0}
                max={120}
                defaultValue={current.ageMin ?? ""}
                placeholder="—"
                className={styles.field} style={inputStyle}
              />
            </Field>
            <Field label="Edad máxima">
              <input
                type="number"
                name="ageMax"
                min={0}
                max={120}
                defaultValue={current.ageMax ?? ""}
                placeholder="—"
                className={styles.field} style={inputStyle}
              />
            </Field>

            {diagnosisEnabled && (
            <Field label="Último diagnóstico">
              <select name="diagnosisSlug" defaultValue={current.diagnosisSlug ?? ""} className={styles.field} style={inputStyle}>
                <option value="">Cualquiera</option>
                {conditions.map((c) => (
                  <option key={c.slug} value={c.slug}>
                    {c.name}
                  </option>
                ))}
              </select>
            </Field>
            )}

            <Field label="Última visita desde">
              <input
                type="date"
                name="lastVisitFrom"
                defaultValue={current.lastVisitFrom ?? ""}
                className={styles.field} style={inputStyle}
              />
            </Field>
            <Field label="Última visita hasta">
              <input
                type="date"
                name="lastVisitTo"
                defaultValue={current.lastVisitTo ?? ""}
                className={styles.field} style={inputStyle}
              />
            </Field>

            <fieldset className={styles.flagsField}>
              <legend className={styles.flagsLegend}>Mostrar solo</legend>
              <div className={styles.flagsRow}>
                {IMPORT_FLAG_FILTERS.map((f) => (
                  <label key={f.name} className={styles.flagChip}>
                    <input type="checkbox" name={f.name} value={f.value} defaultChecked={!!current[f.key]} />
                    {f.label}
                  </label>
                ))}
              </div>
            </fieldset>

            <div style={{ display: "flex", gap: 6, justifyContent: "flex-end", gridColumn: "1 / -1" }}>
              <a
                href={`/pacientes${makeResetQs(preservedParams)}`}
                style={{
                  padding: "8px 14px",
                  borderRadius: 999,
                  background: "transparent",
                  color: "var(--navy-500)",
                  fontSize: 12,
                  fontWeight: 600,
                  textDecoration: "none",
                }}
              >
                Limpiar
              </a>
              <button
                type="submit"
                style={{
                  padding: "8px 14px",
                  borderRadius: 999,
                  background: "var(--sky-700)",
                  color: "#fff",
                  fontSize: 12,
                  fontWeight: 600,
                  border: "none",
                  cursor: "pointer",
                }}
              >
                Aplicar filtros
              </button>
            </div>
          </div>
        </NavForm>
      )}
    </div>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label style={{ display: "block", fontSize: 11 }}>
      <span style={{ fontWeight: 600, color: "var(--navy-500)", textTransform: "uppercase", letterSpacing: "0.06em" }}>
        {label}
      </span>
      {children}
    </label>
  );
}

/** PF1.1 (C-PF5.4): el foco lo pinta `.field` (borde + `--focus-ring`); antes se apagaba el contorno sin reemplazo. */
const inputStyle: React.CSSProperties = {
  marginTop: 4,
  padding: "6px 10px",
  borderRadius: 8,
  border: "1px solid rgba(15,30,51,0.1)",
  background: "#fff",
  width: "100%",
  fontSize: 13,
  color: "var(--navy-900)",
  boxSizing: "border-box",
};

function makeResetQs(preserved: Record<string, string | undefined>): string {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(preserved)) {
    if (v) sp.set(k, v);
  }
  const s = sp.toString();
  return s ? `?${s}` : "";
}
