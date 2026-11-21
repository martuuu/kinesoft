"use client";

import Link from "next/link";
import { AGENDA_PLAN_SCOPES, AGENDA_PLAN_SCOPE_LABEL, type AgendaPlanScope, type AgendaVisibility } from "@/lib/agenda-filters";
import type { AgendaViewZoom } from "@/lib/preferences-constants";
import { useAlertPrefs } from "@/components/providers/arrival-alerts";
import { Switch } from "@/components/ui/switch";
import styles from "./view-options-panel.module.css";

/**
 * [AS-0z] T3a-0z3 · Contenido del menú «Vista» de la agenda (densidad, franja, turnos de plan, mostrar, avisos).
 *
 * Por qué es un archivo aparte: solo se ve con el menú abierto (después de un click), así que no tiene por qué estar en
 * el first load de /agenda (178,1/180 kB gz al arrancar T3; meta de T3a ≤ 173,1). `ViewOptionsMenu` deja en el first
 * load el botón «Vista» y el punto de «filtros activos» (se ven al cargar y se dibujan en el server), y este panel baja
 * con `import()` precargado en hover/foco del botón. Comportamiento y markup: los de antes, tal cual (el historial de
 * cada sección sigue en el comentario de `view-options-menu.tsx`).
 */

// GA SET-2A (D-SET-11, §2.4 `avisos.sala`): el menú ya no trae el control de avisos (su único hogar es Configuración ›
// Avisos, sección «Avisos de la sala de espera»); queda el estado con un enlace. Con eso se fue el chunk del control
// (`alert-prefs-controls`, que se bajaba en hover/foco del botón «Vista») y su precarga `preloadAlertControls`.

/**
 * Destino del enlace: `configTabHref("avisos", "sala")`. Literal y sin imports a propósito (C-SET10.4): este panel baja
 * con el menú «Vista» de /agenda, que está en el borde del presupuesto (179,2 de 180 kB), y `lib/path-hints` arrastra el
 * registro entero de Configuración. `tests/unit/render/ga-set-2a.test.tsx` lo ata al registro.
 */
export const SALA_ALERTS_HREF = "/configuracion?tab=avisos#sala";

const ZOOMS: ReadonlyArray<AgendaViewZoom> = [15, 30, 60];

export type ViewOptionsPanelProps = {
  density: "comfortable" | "compact";
  setDensity: (d: "comfortable" | "compact") => void;
  visibility: AgendaVisibility;
  setVisibility: (v: AgendaVisibility) => void;
  zoom?: AgendaViewZoom | null;
  setZoom?: (z: AgendaViewZoom) => void;
  planScope?: AgendaPlanScope | null;
  setPlanScope?: (s: AgendaPlanScope) => void;
  /**
   * [MB2-ZF1] (ZB-M2) `sheet` = adentro de la hoja «⋯» del celular: grupos blancos con filas de 44 y switches, como el
   * resto de la hoja (`.k-sheet-group`, prototipo `agenda-390.html`). `menu` (default) = el menú «Vista» de escritorio,
   * igual que siempre.
   */
  variant?: "menu" | "sheet";
};

export function ViewOptionsPanel(props: ViewOptionsPanelProps) {
  return props.variant === "sheet" ? <ViewOptionsSheet {...props} /> : <ViewOptionsMenuBody {...props} />;
}

function ViewOptionsMenuBody({
  density,
  setDensity,
  visibility,
  setVisibility,
  zoom,
  setZoom,
  planScope,
  setPlanScope,
}: ViewOptionsPanelProps) {
  return (
    <>
      <div style={menuLabel}>Densidad</div>
      <div
        style={{
          display: "flex",
          padding: 3,
          borderRadius: 999,
          background: "rgba(15,30,51,0.04)",
          marginBottom: 10,
        }}
      >
        {(["comfortable", "compact"] as const).map((d) => {
          const on = density === d;
          return (
            <button
              key={d}
              type="button"
              onClick={() => setDensity(d)}
              className="k-tap-m"
              style={{
                flex: 1,
                padding: "6px 10px",
                borderRadius: 999,
                border: "none",
                fontSize: 11.5,
                fontWeight: 600,
                background: on ? "var(--card-bg)" : "transparent",
                color: on ? "var(--navy-900)" : "var(--navy-500)",
                cursor: "pointer",
              }}
            >
              {d === "comfortable" ? "Cómoda" : "Compacta"}
            </button>
          );
        })}
      </div>
      {zoom != null && setZoom && (
        <>
          <div style={menuLabel}>Franja</div>
          <div
            role="radiogroup"
            aria-label="Duración de cada fila"
            style={{
              display: "flex",
              padding: 3,
              borderRadius: 999,
              background: "rgba(15,30,51,0.04)",
              marginBottom: 10,
            }}
          >
            {ZOOMS.map((z) => {
              const on = zoom === z;
              return (
                <button
                  key={z}
                  type="button"
                  role="radio"
                  aria-checked={on}
                  onClick={() => setZoom(z)}
                  className="k-tap-m"
                  style={{
                    flex: 1,
                    padding: "6px 10px",
                    borderRadius: 999,
                    border: "none",
                    fontSize: 11.5,
                    fontWeight: 600,
                    background: on ? "var(--card-bg)" : "transparent",
                    color: on ? "var(--navy-900)" : "var(--navy-500)",
                    cursor: "pointer",
                  }}
                >
                  {z} min
                </button>
              );
            })}
          </div>
        </>
      )}
      {planScope != null && setPlanScope && (
        <>
          <div style={menuLabel}>Turnos</div>
          <div
            role="radiogroup"
            aria-label="Resaltar turnos de plan o sueltos"
            style={{
              display: "flex",
              padding: 3,
              borderRadius: 999,
              background: "rgba(15,30,51,0.04)",
              marginBottom: 4,
            }}
          >
            {AGENDA_PLAN_SCOPES.map((sc) => {
              const on = planScope === sc;
              return (
                <button
                  key={sc}
                  type="button"
                  role="radio"
                  aria-checked={on}
                  onClick={() => setPlanScope(sc)}
                  className="k-tap-m"
                  style={{
                    flex: 1,
                    padding: "6px 8px",
                    borderRadius: 999,
                    border: "none",
                    fontSize: 11.5,
                    fontWeight: 600,
                    background: on ? "var(--card-bg)" : "transparent",
                    color: on ? "var(--navy-900)" : "var(--navy-500)",
                    cursor: "pointer",
                  }}
                >
                  {AGENDA_PLAN_SCOPE_LABEL[sc]}
                </button>
              );
            })}
          </div>
          <div style={{ fontSize: 11, color: "var(--navy-300)", padding: "0 4px 10px", lineHeight: 1.4 }}>
            Resalta esos turnos y atenúa el resto; no oculta ninguno.
          </div>
        </>
      )}
      <div style={menuLabel}>Mostrar</div>
      <div style={{ display: "grid", gap: 2, marginBottom: 10 }}>
        <ToggleRow
          label="Mostrar cancelados"
          checked={visibility.showCancelled}
          onChange={(v) => setVisibility({ ...visibility, showCancelled: v })}
        />
        <ToggleRow
          label="Mostrar ausentes"
          checked={visibility.showNoShow}
          onChange={(v) => setVisibility({ ...visibility, showNoShow: v })}
        />
      </div>
      <AvisosMenuSection />
      {/* [AS-3h] Ocupación (plan §23.9): ruta propia, server y sin JS; acá solo el link (0 kB en el first load). */}
      <div style={menuLabel}>Más</div>
      <Link
        href="/agenda/ocupacion"
        role="menuitem"
        className="k-tap-m"
        style={{
          display: "flex",
          alignItems: "center",
          padding: "6px 4px",
          marginBottom: 10,
          borderRadius: 8,
          fontSize: 12.5,
          fontWeight: 600,
          color: "var(--navy-700)",
          textDecoration: "none",
        }}
      >
        Ocupación
      </Link>
      <div style={{ fontSize: 11.5, color: "var(--navy-300)", padding: "2px 4px", lineHeight: 1.4 }}>
        {/* CF5-M (E5): era «Tweaks → «Vista semanal»», un camino con el nombre viejo del panel (hoy «Apariencia», en la
            barra lateral y en el menú de tu cuenta). En prosa, con el nombre de la sección tal como se lee ahí. */}
        El encabezado de días (tira + grilla) se elige en Apariencia, en la sección «Vista semanal de la agenda».
      </div>
    </>
  );
}

/**
 * [MB2-ZF1] (ZB-M2) Las mismas opciones con el estilo de la hoja «⋯»: cada bloque es un grupo blanco (`.k-sheet-group`)
 * con filas de 44. Densidad, franja y turnos son filas con el círculo de «elegido» (como «Vista» arriba en la hoja);
 * «Mostrar» usa el `Switch` de las primitivas (antes checkboxes nativos). «El encabezado de días (tira + grilla)…» se
 * esconde bajo 768 (`.tiraNote`): ahí la agenda no tiene tira (E3) y la frase era falsa; si la hoja queda abierta al
 * agrandar la ventana, vuelve a valer y se ve.
 */
function ViewOptionsSheet({
  density,
  setDensity,
  visibility,
  setVisibility,
  zoom,
  setZoom,
  planScope,
  setPlanScope,
}: ViewOptionsPanelProps) {
  return (
    <>
      <SheetChoice
        label="Densidad"
        value={density}
        options={[
          { value: "comfortable", label: "Cómoda" },
          { value: "compact", label: "Compacta" },
        ]}
        onChange={setDensity}
      />
      {zoom != null && setZoom && (
        <SheetChoice
          label="Franja"
          ariaLabel="Duración de cada fila"
          value={zoom}
          options={ZOOMS.map((z) => ({ value: z, label: `${z} min` }))}
          onChange={setZoom}
        />
      )}
      {planScope != null && setPlanScope && (
        <SheetChoice
          label="Turnos"
          ariaLabel="Resaltar turnos de plan o sueltos"
          hint="Resalta esos turnos y atenúa el resto; no oculta ninguno."
          value={planScope}
          options={AGENDA_PLAN_SCOPES.map((sc) => ({ value: sc, label: AGENDA_PLAN_SCOPE_LABEL[sc] }))}
          onChange={setPlanScope}
        />
      )}
      <h4 className={styles.eyebrow}>Mostrar</h4>
      <div className={`k-sheet-group ${styles.group}`}>
        <SheetSwitch
          label="Mostrar cancelados"
          on={visibility.showCancelled}
          onChange={() => setVisibility({ ...visibility, showCancelled: !visibility.showCancelled })}
        />
        <SheetSwitch
          label="Mostrar ausentes"
          on={visibility.showNoShow}
          onChange={() => setVisibility({ ...visibility, showNoShow: !visibility.showNoShow })}
        />
      </div>
      <AvisosMenuSection variant="sheet" />
      <div className={`k-sheet-group ${styles.group}`}>
        <Link href="/agenda/ocupacion" className="k-sheet-row">
          Ocupación
        </Link>
      </div>
      <p className={`${styles.hint} ${styles.tiraNote}`}>
        El encabezado de días (tira + grilla) se elige en Apariencia, en la sección «Vista semanal de la agenda».
      </p>
    </>
  );
}

function SheetChoice<T extends string | number>({
  label,
  ariaLabel,
  hint,
  value,
  options,
  onChange,
}: {
  label: string;
  ariaLabel?: string;
  hint?: string;
  value: T;
  options: ReadonlyArray<{ value: T; label: string }>;
  onChange: (v: T) => void;
}) {
  return (
    <>
      <h4 className={styles.eyebrow}>{label}</h4>
      {/* `group` + `aria-pressed` (ZA-B2): cada fila aplica al tocarla, sin flechas de radiogroup. */}
      <div role="group" aria-label={ariaLabel ?? label} className={`k-sheet-group ${styles.group}`}>
        {options.map((o) => {
          const on = o.value === value;
          return (
            <button key={String(o.value)} type="button" aria-pressed={on} className={`k-sheet-row ${styles.row}`} onClick={() => onChange(o.value)}>
              <span className={styles.check} aria-hidden="true" />
              {o.label}
            </button>
          );
        })}
      </div>
      {hint && <p className={styles.hint}>{hint}</p>}
    </>
  );
}

function SheetSwitch({ label, on, onChange }: { label: string; on: boolean; onChange: () => void }) {
  return (
    <div className={`k-sheet-row ${styles.switchRow}`}>
      <span className={styles.switchLabel}>{label}</span>
      <Switch on={on} onChange={onChange} aria-label={label} />
    </div>
  );
}

/** Estado de los avisos de la sala que le aplican a quien mira (GA SET-2A): prendidos si alguno no está «Apagado». */
export function salaAlertsStatus(a: {
  appliesArrival: boolean;
  appliesCall: boolean;
  arrivalAlert: string;
  callAlert: string;
}): string {
  const modes = [a.appliesArrival ? a.arrivalAlert : null, a.appliesCall ? a.callAlert : null].filter((m) => m !== null);
  return modes.some((m) => m !== "off") ? "Avisos de la sala: prendidos." : "Avisos de la sala: apagados.";
}

const SALA_ALERTS_LINK = "Se cambian en Avisos.";

/**
 * SV11b: «Avisos» del menú. Solo si le aplica alguna fila al usuario; ninguna (BILLING, fuera del provider) → no se
 * muestra. Sin canal realtime tampoco (FX2b, M4): el estado de algo que todavía no anda confundía.
 *
 * GA SET-2A (D-SET-11): ya no hay controles acá (eran un segundo hogar de la misma preferencia, con su chunk). Queda el
 * estado y el enlace a `avisos#sala` (`data-set-link`, C-SET6). En la hoja «⋯» del celular, como fila de la hoja.
 */
export function AvisosMenuSection({ variant = "menu" }: { variant?: "menu" | "sheet" }) {
  const a = useAlertPrefs();
  if (!a.live || (!a.appliesArrival && !a.appliesCall)) return null;
  const status = salaAlertsStatus(a);
  if (variant === "sheet") {
    return (
      <>
        <h4 className={styles.eyebrow}>Avisos</h4>
        <div className={`k-sheet-group ${styles.group}`}>
          <Link href={SALA_ALERTS_HREF} className="k-sheet-row" data-set-link="avisos.sala">
            <span style={{ display: "grid", gap: 2, minWidth: 0 }}>
              <span>{status}</span>
              <span style={{ fontSize: 12.5, color: "var(--navy-500)", fontWeight: 500 }}>{SALA_ALERTS_LINK}</span>
            </span>
          </Link>
        </div>
      </>
    );
  }
  return (
    <>
      <div style={menuLabel}>Avisos</div>
      <div data-set-link="avisos.sala" style={{ display: "grid", gap: 2, marginBottom: 10, padding: "0 4px" }}>
        <div style={menuItemText}>{status}</div>
        <Link
          href={SALA_ALERTS_HREF}
          role="menuitem"
          className="k-tap-m"
          style={{ fontSize: 12, fontWeight: 600, color: "var(--sky-700)", textDecoration: "underline", padding: "2px 0" }}
        >
          {SALA_ALERTS_LINK}
        </Link>
      </div>
    </>
  );
}

function ToggleRow({
  label,
  checked,
  onChange,
}: {
  label: string;
  checked: boolean;
  onChange: (v: boolean) => void;
}) {
  return (
    <label
      role="menuitemcheckbox"
      aria-checked={checked}
      style={{
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        gap: 8,
        padding: "6px 4px",
        borderRadius: 8,
        fontSize: 12.5,
        fontWeight: 600,
        color: "var(--navy-700)",
        cursor: "pointer",
      }}
    >
      {label}
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
    </label>
  );
}

const menuLabel: React.CSSProperties = {
  fontSize: 10,
  fontWeight: 700,
  letterSpacing: "0.06em",
  textTransform: "uppercase",
  color: "var(--navy-300)",
  padding: "0 4px 6px",
};

const menuItemText: React.CSSProperties = {
  fontSize: 12,
  fontWeight: 600,
  color: "var(--navy-700)",
};
