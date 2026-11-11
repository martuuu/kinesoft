"use client";

import { useEffect, useId, useRef, useState } from "react";
import { useTweaks, type WaitingCue } from "./tweaks-context";
import { useUiPrefsOptional, useUiTier, type useUiPrefs } from "./ui-prefs-context";
import { Drawer } from "@/components/ui/drawer";
import { DUR } from "@/lib/motion";
import type { UiBarStyle, UiPrefs, UiTierPref } from "@/lib/ui-tier";
import { useTenantModules } from "./tenant-modules-context";
import { IconX } from "@/components/ui/icons";
import { useToast } from "@/components/ui/toast";
import type { ReceptionLayout } from "@/lib/preferences-constants";
import { paletteOptionsFor } from "./appearance-options";
import { useTenantBrand } from "./tenant-brand-context";

/**
 * Panel «Apariencia» (ex «Tweaks» con la marca; Martin lo mantiene, §20.18: «se arreglan las opciones que no
 * funcionan»). PL-F1c, inventario de lo que queda y quién lo lee (cada una con su test en
 * `tests/unit/render/pl-f1c-tweaks.test.tsx`):
 *   - Paleta → `data-palette` de `<html>` (efecto de `TweaksProvider`) y `UserPreferences.palette` en el server.
 *     BR-P: las cuatro generales y, solo para los miembros del consultorio que la tiene asignada
 *     (`useTenantBrand().palette`), su paleta de marca (hoy «TMP», `lib/brand-palettes.ts`).
 *   - Navegación «Barra lateral / Barra superior» → `dashChrome`, lo lee `AppShell` (monta `Sidebar` o `TopBar`).
 *   - «Barra lateral contraída» → `sidebarCollapsed`, prop `collapsed` del `Sidebar` (solo con barra lateral).
 *   - Vista semanal (encabezado, sábado, domingo) → prefs del server (`setAgenda`), las lee la agenda semanal.
 *   - [HF-2a] Agenda → «Aviso de espera: Punto / Borde que late» → `waitingCue` (localStorage), `data-waiting-cue` de
 *     `<html>`; lo lee el CSS del latido (`.k-wait-host` en `app/globals.css`).
 *   - RX-1e «Recepción» → «Escritorio de recepción» (`receptionLayout`, server-backed), lo lee `SalaClient` para
 *     elegir la cara de `/sala`. Solo con el módulo `salaEspera` y la capacidad `agenda.reception` (`canReception`,
 *     la calcula `AppShell` con sus `caps`); test en `tests/unit/render/tweaks-panel.test.tsx`.
 *   - MB2-TWK (E2, C-MB2-NAV) «Barra inferior» (solo < 768): «Estilo: Fija / Flotante» → `ks_ui` `bar` y
 *     `data-k-bnav`; «Ocultar al scrollear: Sí / No» → `hide` y `data-k-bnav-autohide`. Los lee la barra (NAV) y el CSS
 *     de PRIM. Default Flotante + Sí.
 *   - MB2-TWK (C-MB2-T) «Diseño de pantalla» (desde 768): Automático / Tablet → `ks_ui` `tier` y `data-ui-tier`; lo leen
 *     las reglas de tier del plugin `scripts/postcss-ui-tier.cjs`. Con [Deshacer]. Tests de las dos en
 *     `tests/unit/render/mb2-twk.test.tsx`. Navegación y contraída ya van a la misma cookie (vía `tweaks-context`).
 * Se quitaron «Timeline / Semana / Lista» y «Card de paciente»: nadie los leía (regla del 16-oct).
 *
 * Arranca cerrado y, cerrado, no deja nada flotando: el engranaje fijo abajo a la derecha (zIndex 100) tapaba el pie
 * de los Drawers («Guardar»). Se abre desde el pie del sidebar, el menú de cuenta de la barra superior o «Más» de la
 * barra inferior; abierto, el panel va debajo de modales, Drawers y toasts (zIndex 35 < 40/45/90). En el celular es
 * una hoja inferior (MB2-TWK, ver `TweaksPanel`).
 */
// PF1.0-a: las paletas viven en `appearance-options.ts` (solo datos) para que quien solo las lista no baje el panel.
export { PALETTE_OPTIONS } from "./appearance-options";

/** RX-1e: las tres caras de `/sala`, con una línea que explica cada una (orden = `RECEPTION_LAYOUTS`). */
export const RECEPTION_LAYOUT_OPTIONS: ReadonlyArray<{ value: ReceptionLayout; label: string; hint: string }> = [
  { value: "board", label: "Tablero", hint: "Columnas por estado, como hasta ahora." },
  { value: "list", label: "Lista y panel", hint: "Los turnos del día en una tabla y la sala de espera al costado." },
  { value: "flow", label: "Flujo", hint: "La línea del día a la izquierda y la sala en carriles." },
];

/** [HF-2a] (D-LL1) Opciones de «Aviso de espera» (orden = el default primero). */
export const WAITING_CUE_OPTIONS: { value: WaitingCue; label: string }[] = [
  { value: "dot", label: "Punto" },
  { value: "border", label: "Borde que late" },
];

export const RECEPTION_SAVE_ERROR = "No pudimos guardar la vista. Probá de nuevo.";

/**
 * RX-1e: ¿el valor del contexto volvió solo al anterior? `setReceptionLayout` (C-RX2) es optimista y, si el server
 * rechaza el cambio (o tira), vuelve al previo sin avisar: «si RX-1e quiere avisar, que lea el valor». `pending` es el
 * último cambio pedido desde este panel; si el valor actual es su `prev` (y no su `next`), el server lo rechazó.
 * Puro y exportado para el test (sin DOM no hay effects).
 */
export function receptionRolledBack(
  pending: { next: ReceptionLayout; prev: ReceptionLayout } | null,
  current: ReceptionLayout
): boolean {
  return pending !== null && pending.next !== pending.prev && current === pending.prev;
}

/** MB2-TWK (C-MB2-NAV, E2): ayuda de «Barra inferior», una línea por estilo (copy del prototipo aprobado). */
export const BAR_STYLE_HINT: Record<UiBarStyle, string> = {
  fixed: "Pegada abajo, siempre a la vista.",
  floating: "Una píldora que flota sobre el contenido. Nada queda tapado: la lista deja lugar abajo.",
};
export const BAR_HIDE_HINT =
  "Se esconde al bajar y vuelve al subir o al llegar al final. Si tu celular tiene «Reducir movimiento», queda siempre visible.";

/** MB2-TWK (C-MB2-T): ayuda de «Diseño de pantalla». */
export const TIER_HELP_TEXT = "En pantallas chicas, el diseño tablet muestra el menú en un riel y barras más compactas.";
export const TIER_NATURAL_TEXT = "Esta pantalla mide menos de 1024 px: ya usa el diseño tablet.";
/**
 * [MB2-ZF1] (ZB-M6, hallazgo 15) En diseño tablet (natural o forzado) el chrome es siempre el riel y la agenda no tiene
 * tira de días: «Navegación», «Barra lateral contraída» y «Tira de días» no cambiaban nada en pantalla. Se esconden y
 * queda esta línea, para que no parezca que se perdieron.
 */
export const TABLET_NAV_TEXT = "En diseño tablet el menú va en el riel de la izquierda y la agenda elige el día con el botón de la fecha.";

/** Lo que dura la salida de la hoja (`sheetVariants.exit`, DUR.base): recién ahí se desmonta Apariencia. */
const SHEET_EXIT_MS = Math.round(DUR.base * 1000) + 20;

type UiPrefsSetter = { set: (partial: Partial<UiPrefs>) => void };
type ToastSuccess = {
  success: (title: string, opts?: { action?: { label: string; onClick: () => void } }) => string;
};

/**
 * MB2-TWK: cambia «Diseño de pantalla» al instante (cookie `ks_ui` + `data-ui-tier` en `<html>`, sin recargar: lo hace
 * `useUiPrefs().set`) y avisa con [Deshacer] que vuelve a `prev`. El cambio le rearma toda la pantalla (riel, sin
 * topbar): si fue sin querer, el Deshacer está a un toque. Elegir el que ya está no escribe ni avisa.
 */
export function changeTier(ui: UiPrefsSetter, prev: UiTierPref, next: UiTierPref, toast: ToastSuccess): void {
  if (next === prev) return;
  ui.set({ tier: next });
  toast.success(next === "tablet" ? "Diseño tablet activado en este dispositivo." : "Volviste al diseño automático.", {
    action: { label: "Deshacer", onClick: () => ui.set({ tier: prev }) },
  });
}

/**
 * Apariencia. MB2-TWK (C-MB2-NAV): en el celular (< 768) es una hoja inferior (`Drawer side="bottom"`: modal, foco
 * atrapado, filas de 52 y cierre de 44); desde 768 sigue el panel flotante, con cierre y switches de área tocable 44
 * (`.k-hit44`, D-MB2-17). Elegir hoja o panel por `useUiTier()` es comportamiento y no markup del SSR: el panel se baja
 * con `next/dynamic` sin SSR y se monta recién al abrirlo (AppShell), así que no hay hidratación que pueda saltar.
 */
export function TweaksPanel({ canReception = false }: { canReception?: boolean } = {}) {
  const { t } = useTweaks();
  const tier = useUiTier();
  if (t.minimised) return null;
  return tier === "phone" ? (
    <AppearanceSheet canReception={canReception} />
  ) : (
    <AppearancePanel canReception={canReception} />
  );
}

function AppearanceSheet({ canReception }: { canReception: boolean }) {
  const { set } = useTweaks();
  // Abierta mientras está montada; al cerrar se deja salir la hoja (300/220 ms) y recién después se marca minimizada
  // (eso la desmonta en el AppShell). Con «reducir movimiento» la salida dura 0 y los 240 ms no se notan.
  const [open, setOpen] = useState(true);
  const exitTimer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(exitTimer.current), []);
  const close = () => {
    setOpen(false);
    window.clearTimeout(exitTimer.current);
    exitTimer.current = window.setTimeout(() => set("minimised", true), SHEET_EXIT_MS);
  };
  return (
    <Drawer open={open} onClose={close} title="Apariencia" side="bottom">
      <AppearanceBody variant="sheet" canReception={canReception} />
    </Drawer>
  );
}

function AppearancePanel({ canReception }: { canReception: boolean }) {
  const { set } = useTweaks();

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") set("minimised", true);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [set]);

  return (
    <aside
      aria-label="Apariencia"
      className="k-glass-strong"
      style={{
        position: "fixed",
        right: 14,
        // MB-0c: bajo 768 px la barra inferior fija publica `--k-bottom-nav-h`; sin ella vale 0.
        bottom: "calc(14px + var(--k-bottom-nav-h, 0px))",
        width: 296,
        maxHeight: "calc(100dvh - 28px - var(--k-bottom-nav-h, 0px))",
        overflowY: "auto",
        borderRadius: "var(--r-xl)",
        padding: 16,
        zIndex: 35,
      }}
    >
      <header
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          marginBottom: 14,
        }}
      >
        <h2
          style={{
            margin: 0,
            fontSize: 11,
            fontWeight: 700,
            letterSpacing: "0.08em",
            textTransform: "uppercase",
            color: "var(--navy-500)",
          }}
        >
          Apariencia
        </h2>
        {/* Se ve de 32 (no agranda el encabezado); se toca en 44 en tablet (`.k-hit44`, E4). */}
        <button
          type="button"
          aria-label="Cerrar Apariencia"
          className="k-hit44"
          onClick={() => set("minimised", true)}
          style={{
            border: "none",
            background: "rgba(255,255,255,0.6)",
            borderRadius: 8,
            width: 32,
            height: 32,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            cursor: "pointer",
            color: "var(--navy-500)",
          }}
        >
          <IconX size={14} />
        </button>
      </header>
      <AppearanceBody variant="panel" canReception={canReception} />
    </aside>
  );
}

type Variant = "sheet" | "panel";

/**
 * Las opciones. Qué aparece en cada variante:
 *   - Hoja (< 768): Paleta, Barra inferior (E2: «Estilo» y «Ocultar al scrollear»), Vista semanal (sábado y domingo),
 *     Agenda (aviso de espera), Recepción. Sin Navegación (en el celular no hay sidebar ni topbar de escritorio: hay
 *     barra superior móvil + barra inferior), sin «Tira de días» (E3: no aplica bajo 768) y sin «Diseño de pantalla»
 *     (el teléfono gana siempre al tier forzado, `uiTierFrom`).
 *   - Panel (≥ 768): Paleta, Diseño de pantalla, Navegación, Vista semanal, Agenda, Recepción. Sin «Barra inferior»
 *     (solo existe bajo 768).
 * «Barra inferior» y «Diseño de pantalla» escriben la cookie `ks_ui` por `useUiPrefs().set` (por dispositivo); fuera de
 * `UiPrefsProvider` (render tests sueltos) no se muestran.
 */
function AppearanceBody({ variant, canReception }: { variant: Variant; canReception: boolean }) {
  const { t, set, agenda, setAgenda } = useTweaks();
  const ui = useUiPrefsOptional();
  const modules = useTenantModules();
  const paletteOptions = paletteOptionsFor(useTenantBrand().palette);
  const showReception = canReception && modules.has("salaEspera");
  const sheet = variant === "sheet";
  // [MB2-ZF1] (ZB-M6) Comportamiento, no markup del SSR: el panel baja sin SSR y se monta al abrirse (AppShell).
  const tablet = useUiTier() === "tablet";

  return (
    <>
      <Group variant={variant} label="Paleta">
        <div style={{ display: "flex", gap: 8, padding: sheet ? "4px 8px 8px" : 0 }}>
          {paletteOptions.map((p) => {
            const on = p.value === t.palette;
            return (
              <button
                key={p.value}
                type="button"
                onClick={() => set("palette", p.value)}
                aria-label={`Paleta ${p.label}`}
                aria-pressed={on}
                title={p.label}
                style={{
                  flex: 1,
                  minHeight: sheet ? 52 : 44,
                  padding: 6,
                  borderRadius: 12,
                  border: on ? "2px solid var(--sky-700)" : "1px solid rgba(15,30,51,0.08)",
                  background: "rgba(255,255,255,0.7)",
                  cursor: "pointer",
                  display: "flex",
                  alignItems: "stretch",
                  gap: 3,
                }}
              >
                {p.swatch.map((c) => (
                  <span key={c} style={{ flex: 1, minHeight: 22, borderRadius: 6, background: c }} />
                ))}
              </button>
            );
          })}
        </div>
      </Group>

      {sheet && ui && (
        <Group variant={variant} label="Barra inferior">
          <BarStyleControls bar={ui.prefs.bar} hide={ui.prefs.hide} onChange={ui.set} />
        </Group>
      )}

      {!sheet && ui && <TierSection ui={ui} />}

      {!sheet && tablet && (
        <Group variant={variant} label="Navegación">
          <p style={HINT_STYLE}>{TABLET_NAV_TEXT}</p>
        </Group>
      )}

      {!sheet && !tablet && (
        <Group variant={variant} label="Navegación">
          <Radio
            ariaLabel="Navegación"
            value={t.dashChrome}
            options={[
              { value: "sidebar", label: "Barra lateral" },
              { value: "topbar", label: "Barra superior" },
            ]}
            onChange={(v) => set("dashChrome", v as typeof t.dashChrome)}
          />
          {/* Solo con barra lateral: con la superior no hay nada que contraer. */}
          {t.dashChrome === "sidebar" && (
            <Toggle
              variant={variant}
              label="Barra lateral contraída"
              value={t.sidebarCollapsed}
              onChange={(v) => set("sidebarCollapsed", v)}
            />
          )}
        </Group>
      )}

      <Group variant={variant} label="Vista semanal de la agenda">
        {/* [CF2-WS] D-CF2-6: la pref solo controla la tira de Día, Lista y Recepción; en Semana el encabezado siempre
            está. ZB-8: mismo nombre que en Configuración («Tira de días») y el hint dice dónde aparece; Recepción
            solo se nombra a quien la tiene (el resto del panel ya la oculta con `showReception`). MB2 (E3): en el
            celular la agenda no tiene tira de días, así que en la hoja no se ofrece. */}
        {!sheet && !tablet && (
          <Toggle
            variant={variant}
            label="Tira de días"
            hint={showReception ? "Arriba de Día, Lista y Recepción." : "Arriba de Día y Lista."}
            value={agenda.agendaShowWeekHeader}
            onChange={(v) => setAgenda("agendaShowWeekHeader", v)}
          />
        )}
        <Toggle
          variant={variant}
          label="Mostrar sábado"
          value={agenda.agendaShowSaturday}
          onChange={(v) => setAgenda("agendaShowSaturday", v)}
        />
        <Toggle
          variant={variant}
          label="Mostrar domingo"
          value={agenda.agendaShowSunday}
          onChange={(v) => setAgenda("agendaShowSunday", v)}
        />
      </Group>

      {/* [HF-2a] (D-LL1): cómo marca la agenda a quien está en sala de espera. «Punto» es el default. */}
      <Group variant={variant} label="Agenda">
        <SubLabel>Aviso de espera</SubLabel>
        <Radio
          ariaLabel="Aviso de espera"
          value={t.waitingCue}
          options={WAITING_CUE_OPTIONS}
          onChange={(v) => set("waitingCue", v)}
        />
      </Group>

      {/* Componente aparte: el `useToast` solo corre cuando la sección se ve (los render tests de PL-F1c montan el
          panel sin `ToastProvider`; en la app lo pone `UIProviders` en el layout raíz). */}
      {showReception && <ReceptionSection variant={variant} />}
    </>
  );
}

/**
 * MB2-TWK (E2): los dos ejes de la barra inferior, independientes. Sin hooks y exportado: el test lo llama como función
 * y dispara el `onClick` real de cada botón contra el `set` real de `useUiPrefs` (cookie + atributo de `<html>`).
 */
export function BarStyleControls({
  bar,
  hide,
  onChange,
}: {
  bar: UiBarStyle;
  hide: boolean;
  onChange: (partial: Partial<UiPrefs>) => void;
}) {
  return (
    <>
      <SubLabel>Estilo</SubLabel>
      <Radio
        ariaLabel="Estilo de la barra inferior"
        value={bar}
        options={[
          { value: "fixed", label: "Fija" },
          { value: "floating", label: "Flotante" },
        ]}
        onChange={(v) => onChange({ bar: v })}
      />
      <SubLabel>Ocultar al scrollear</SubLabel>
      <Radio
        ariaLabel="Ocultar la barra inferior al scrollear"
        value={hide ? "1" : "0"}
        options={[
          { value: "1", label: "Sí" },
          { value: "0", label: "No" },
        ]}
        onChange={(v) => onChange({ hide: v === "1" })}
      />
      <p style={HINT_STYLE}>
        {BAR_STYLE_HINT[bar]}
        {hide ? ` ${BAR_HIDE_HINT}` : ""}
      </p>
    </>
  );
}

/** MB2-TWK (C-MB2-T): Automático / Tablet. Sin hooks y exportado (mismo motivo que `BarStyleControls`). */
export function TierControl({ tier, onChange }: { tier: UiTierPref; onChange: (v: UiTierPref) => void }) {
  return (
    <Radio
      ariaLabel="Diseño de pantalla"
      value={tier}
      options={[
        { value: "auto", label: "Automático" },
        { value: "tablet", label: "Tablet" },
      ]}
      onChange={onChange}
    />
  );
}

/**
 * «Diseño de pantalla» (solo en el panel: < 768 el teléfono gana siempre). Entre 768 y 1023 la pantalla YA es tablet
 * (natural): elegir no cambiaría nada, así que se dice eso en vez de ofrecer el segmentado (prototipo
 * `design_source/mb2/apariencia.html`). Con el tablet forzado sí se ofrece, para poder volver a Automático.
 */
function TierSection({ ui }: { ui: ReturnType<typeof useUiPrefs> }) {
  const toast = useToast();
  const naturalTablet = useUiTier() === "tablet" && ui.prefs.tier === "auto";
  return (
    <Group variant="panel" label="Diseño de pantalla">
      {naturalTablet ? (
        <p style={{ ...HINT_STYLE, color: "var(--navy-700)" }}>{TIER_NATURAL_TEXT}</p>
      ) : (
        <TierControl tier={ui.prefs.tier} onChange={(v) => changeTier(ui, ui.prefs.tier, v, toast)} />
      )}
      <p style={HINT_STYLE}>{TIER_HELP_TEXT} Se guarda solo en este dispositivo.</p>
    </Group>
  );
}

function ReceptionSection({ variant }: { variant: Variant }) {
  const { receptionLayout, setReceptionLayout } = useTweaks();
  const toast = useToast();
  // Último cambio pedido desde acá. Se limpia al detectar el rechazo para no avisar dos veces.
  const pending = useRef<{ next: ReceptionLayout; prev: ReceptionLayout } | null>(null);

  useEffect(() => {
    if (receptionRolledBack(pending.current, receptionLayout)) {
      pending.current = null;
      toast.error(RECEPTION_SAVE_ERROR);
    }
  }, [receptionLayout, toast]);

  return (
    <Group variant={variant} label="Recepción">
      <ReceptionLayoutControl
        value={receptionLayout}
        onChange={(v) => {
          if (v === receptionLayout) return;
          pending.current = { next: v, prev: receptionLayout };
          setReceptionLayout(v);
        }}
      />
    </Group>
  );
}

/**
 * RX-1e: segmentado vertical (tres opciones con su línea de explicación no entran a lo ancho en 296 px). Sin hooks y
 * exportado: el test lo llama como función y dispara el `onClick` real de cada botón (no hay jsdom).
 */
export function ReceptionLayoutControl({
  value,
  onChange,
}: {
  value: ReceptionLayout;
  onChange: (v: ReceptionLayout) => void;
}) {
  return (
    <div
      role="group"
      aria-label="Escritorio de recepción"
      style={{
        display: "flex",
        flexDirection: "column",
        gap: 4,
        padding: 3,
        borderRadius: 12,
        background: "rgba(15,30,51,0.04)",
      }}
    >
      <div style={{ fontSize: 12.5, color: "var(--navy-700)", padding: "4px 7px 2px" }}>Escritorio de recepción</div>
      {RECEPTION_LAYOUT_OPTIONS.map((o) => {
        const on = o.value === value;
        return (
          <button
            key={o.value}
            type="button"
            aria-pressed={on}
            data-layout={o.value}
            onClick={() => onChange(o.value)}
            style={{
              display: "flex",
              flexDirection: "column",
              alignItems: "flex-start",
              gap: 2,
              minHeight: 44,
              padding: "7px 10px",
              borderRadius: 9,
              border: "none",
              textAlign: "left",
              cursor: "pointer",
              background: on ? "#fff" : "transparent",
              boxShadow: on ? "0 2px 6px rgba(15,30,51,0.08)" : "none",
            }}
          >
            <span style={{ fontSize: 12, fontWeight: 600, color: on ? "var(--navy-900)" : "var(--navy-500)" }}>
              {o.label}
            </span>
            <span style={{ fontSize: 11, lineHeight: 1.35, color: "var(--navy-500)" }}>{o.hint}</span>
          </button>
        );
      })}
    </div>
  );
}

const HINT_STYLE: React.CSSProperties = { margin: 0, padding: "2px 4px 6px", fontSize: 12, lineHeight: 1.45, color: "var(--navy-500)" };

/**
 * Sección. En el panel, el rótulo chico de siempre; en la hoja, el grupo del prototipo (`.k-sheet-group`, tarjeta
 * blanca con sus filas; globals.css de PRIM) con el rótulo arriba, adentro.
 */
function Group({ variant, label, children }: { variant: Variant; label: string; children: React.ReactNode }) {
  const sheet = variant === "sheet";
  return (
    <div className={sheet ? "k-sheet-group" : undefined} style={sheet ? undefined : { marginBottom: 16 }}>
      <div
        style={{
          fontSize: sheet ? 11 : 10,
          fontWeight: 700,
          letterSpacing: "0.06em",
          textTransform: "uppercase",
          color: sheet ? "var(--navy-500)" : "var(--navy-300)",
          padding: sheet ? "10px 12px 6px" : 0,
          marginBottom: sheet ? 0 : 8,
        }}
      >
        {label}
      </div>
      <div style={sheet ? { padding: "0 4px 4px" } : undefined}>{children}</div>
    </div>
  );
}

function SubLabel({ children }: { children: React.ReactNode }) {
  return <div style={{ fontSize: 12.5, color: "var(--navy-700)", padding: "0 4px 6px" }}>{children}</div>;
}

/**
 * Segmentado. MB2-TWK: cada opción mide 44 de alto (área tocable real, no un pseudo: son vecinas a 4 px y un `::after`
 * de 44 se pisaría con la de al lado; E4, D-MB2-17). `aria-pressed` y no radios: es lo que ya leían los tests y los
 * lectores de pantalla lo anuncian bien en un grupo con nombre.
 */
function Radio<T extends string>({
  ariaLabel,
  value,
  options,
  onChange,
}: {
  ariaLabel: string;
  value: T;
  options: { value: T; label: string }[];
  onChange: (v: T) => void;
}) {
  return (
    <div
      role="group"
      aria-label={ariaLabel}
      style={{
        display: "flex",
        gap: 4,
        padding: 3,
        borderRadius: 12,
        background: "rgba(15,30,51,0.04)",
        marginBottom: 8,
      }}
    >
      {options.map((o) => {
        const on = o.value === value;
        return (
          <button
            key={o.value}
            type="button"
            aria-pressed={on}
            onClick={() => onChange(o.value)}
            style={{
              flex: 1,
              minHeight: 44,
              padding: "7px 10px",
              borderRadius: 9,
              border: "none",
              fontSize: 13,
              fontWeight: 600,
              cursor: "pointer",
              background: on ? "#fff" : "transparent",
              color: on ? "var(--navy-900)" : "var(--navy-500)",
              boxShadow: on ? "0 2px 6px rgba(15,30,51,0.08)" : "none",
            }}
          >
            {o.label}
          </button>
        );
      })}
    </div>
  );
}

/**
 * Switch con rótulo. En la hoja la fila entera es el `<label>` (`.k-sheet-row`, 52 de alto): tocar el texto activa el
 * switch (un `<button>` es etiquetable). En el panel, el switch se ve de 44×26 (prototipo) y se toca en 44 (`.k-hit44`).
 */
function Toggle({
  variant,
  label,
  hint,
  value,
  onChange,
}: {
  variant: Variant;
  label: string;
  /** ZB-8: aclaración corta bajo el rótulo (el switch la anuncia con `aria-describedby`). */
  hint?: string;
  value: boolean;
  onChange: (v: boolean) => void;
}) {
  const hintId = useId();
  const sheet = variant === "sheet";
  return (
    <label
      className={sheet ? "k-sheet-row" : undefined}
      style={
        sheet
          ? { justifyContent: "space-between" }
          : {
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 12,
              fontSize: 12.5,
              color: "var(--navy-700)",
              padding: "8px 4px",
              cursor: "pointer",
            }
      }
    >
      {hint ? (
        <span style={{ display: "grid", gap: 2 }}>
          {label}
          <span id={hintId} style={{ fontSize: 11, lineHeight: 1.35, color: "var(--navy-500)" }}>
            {hint}
          </span>
        </span>
      ) : (
        label
      )}
      <button
        type="button"
        role="switch"
        aria-checked={value}
        aria-label={label}
        aria-describedby={hint ? hintId : undefined}
        className="k-hit44"
        onClick={() => onChange(!value)}
        style={{
          flex: "none",
          width: 44,
          height: 26,
          borderRadius: 999,
          border: "none",
          cursor: "pointer",
          background: value ? "var(--sky-700)" : "rgba(15,30,51,0.18)",
          position: "relative",
          transition: "background .15s",
        }}
      >
        <span
          style={{
            position: "absolute",
            top: 3,
            left: value ? 21 : 3,
            width: 20,
            height: 20,
            borderRadius: "50%",
            background: "#fff",
            boxShadow: "0 1px 2px rgba(15,30,51,0.2)",
            transition: "left .15s",
          }}
        />
      </button>
    </label>
  );
}
