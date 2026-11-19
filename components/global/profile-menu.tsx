"use client";

import dynamic from "next/dynamic";
import { useEffect, useRef, useState } from "react";
import { UserAvatar } from "@/components/layout/user-photo-context";
import { IconBell, IconCal, IconHome, IconLogout, IconSettings, IconShield } from "@/components/ui/icons";
import type { Preferences } from "@/lib/preferences-constants";
import type { KpiRevenueScope } from "@/lib/dashboard-kpi-options";
import type { InstallEntryVariant } from "@/components/layout/install-entry";
import { CHOOSE_TENANT_HREF, useTenantChoice } from "@/components/layout/tenant-switcher";
import { useUiTier } from "@/components/layout/ui-prefs-context";

/**
 * PL-F1b (decisión de Martin, 16-oct: «profesionales también, porque pueden necesitar ayuda con algo»): Soporte
 * (Mensajes + Accesos de soporte) es de cualquier miembro; la entrada directa está acá, en el menú de perfil (desde
 * CF4-NAV «Configuración» del nav también es de todo miembro y suma «Mi agenda» para quien atiende). PF1.0-a: la constante vive en `shell-links` (sin dependencias:
 * el menú de cuenta del topbar la importaba de acá y arrastraba este módulo al shell); acá queda el re-export.
 */
export { SUPPORT_HELP_HREF } from "@/components/layout/shell-links";
import { MY_AGENDA_HREF, SUPPORT_HELP_HREF } from "@/components/layout/shell-links";
import { MY_PROFILE_HREF } from "@/components/layout/my-profile-href";

/**
 * PF1.1-dashboard (C-PF2): «Ajustes» (paleta + indicadores fijados) se baja al abrirlo. `ssr: false` es seguro: nunca
 * está abierto en el primer render. Lo usan este menú y el botón «Ajustes» del tablero con barra superior.
 */
const loadSettingsModal = () => import("./settings-modal");

/**
 * [MB2-DASH] (handoff PWA→DASH, C-MB2-INSTALL) «Instalar la app» también con la barra lateral, donde el menú de cuenta
 * es este y no `TopbarAccountMenu`: sin la entrada, en la computadora la guía solo se reencontraba en Configuración ›
 * Avisos. Baja con un `import()` cacheado y no estático, mismo patrón que `topbar-account-menu.tsx` (nota del integrador
 * de W2, E10): este menú está en el first load de `/dashboard` y la entrada trae su ícono, su copy y `pwa-install-core`.
 * Se pide en un idle después de montar y al pasar el puntero / enfocar / tocar el avatar; cargada, se dibuja directo
 * (sin `React.lazy`, que la haría aparecer un tick tarde y correría los ítems de abajo).
 */
type EntryModule = typeof import("@/components/layout/install-entry");
let entryModule: EntryModule | undefined;
let entryLoad: Promise<EntryModule> | undefined;
/** Exportada para el render test (`renderToStaticMarkup` no corre effects: el test la espera antes de dibujar). */
export function loadInstallEntry(): Promise<EntryModule> {
  entryLoad ??= import("@/components/layout/install-entry").then(
    (m) => (entryModule = m),
    (err) => {
      entryLoad = undefined; // se reintenta en la próxima apertura
      throw err;
    }
  );
  return entryLoad;
}
/** Mismo nombre y props que el real; sin el módulo todavía no pinta nada (como en el SSR del real). */
function InstallEntry(props: { variant: InstallEntryVariant; onOpen?: () => void }) {
  const Loaded = entryModule?.InstallEntry;
  return Loaded ? <Loaded {...props} /> : null;
}

/**
 * [MB2-DASH] (E10) El switch «Aparece en el turnero online» (con su action y el `Switch`) también baja aparte, como en
 * `topbar-account-menu.tsx` (CF2-ZF4): solo se ve con el menú abierto y ficha propia. Era estático y con la entrada de
 * instalar de arriba `/dashboard` pasaba de 153,3 a 153,7 kB; sin él vuelve a bajar. Se pide junto con la entrada (idle
 * y hover/foco/toque del avatar); si se abre antes de que llegue, va un esqueleto del alto del switch.
 */
type SwitchModule = typeof import("@/components/configuracion/panels/practitioners/public-booking-switch");
let switchModule: SwitchModule | undefined;
let switchLoad: Promise<SwitchModule> | undefined;
/** Exportada para el render test (como `loadSwitch` del menú del topbar). */
export function loadOwnSwitch(): Promise<SwitchModule> {
  switchLoad ??= import("@/components/configuracion/panels/practitioners/public-booking-switch").then(
    (m) => (switchModule = m),
    (err) => {
      switchLoad = undefined; // se reintenta en la próxima apertura
      throw err;
    }
  );
  return switchLoad;
}

/**
 * [MB2-ZF2] fila 54 (revisor B5 de W3) · pide los chunks del menú (la entrada «Instalar la app» y el switch del turnero)
 * y avisa con `onReady` CADA vez que llega uno, por separado. Era un `Promise.all`: si fallaba uno (red cortada a
 * mitad, deploy nuevo que borró el chunk viejo) el otro llegaba pero el menú nunca se re-renderizaba y quedaba el
 * esqueleto del switch para siempre (o sin «Instalar la app»), aunque el módulo ya estuviera cargado. Un chunk que
 * falla no avisa: su loader se resetea solo y se reintenta en la próxima apertura. Exportada para el test.
 */
export function loadMenuChunks(loaders: ReadonlyArray<(() => Promise<unknown>) | null>, onReady: () => void): void {
  for (const load of loaders) {
    if (!load) continue;
    void load().then(onReady, () => {});
  }
}

/**
 * [MB2-ZF2] fila 54 · la precarga en un idle solo tiene sentido donde el menú se ve. Bajo 1024 y en el modo tablet
 * forzado el `ProfileMenu` del Inicio está oculto por CSS (el avatar va en la barra de arriba o en el riel,
 * `accountMenuRow` de `dashboard.module.css`): ahí la precarga bajaba dos chunks que nadie iba a usar. Al abrir (o al
 * pasar el puntero) se piden igual, en cualquier tier.
 */
export function shouldIdlePreloadMenu(tier: "phone" | "tablet" | "desktop"): boolean {
  return tier === "desktop";
}

/**
 * TP-ZF3: estilo de los ítems `<a>` del menú (cambiar de consultorio, seguridad, ayuda, Mi Mercado Pago). Era el mismo
 * objeto literal copiado en cada uno: uno compartido no cambia nada visible y un ítem nuevo no puede quedar distinto.
 */
const menuLinkStyle = {
  // [MB2-DASH] R-MB-14 (handoff BRAND→DASH): 44 px de área tocable (antes 40: 10 + 13 × ~1,5 + 10), como el del topbar.
  minHeight: 44,
  boxSizing: "border-box",
  padding: "10px 12px",
  fontSize: 13,
  fontWeight: 500,
  color: "var(--navy-700)",
  borderRadius: 10,
  display: "flex",
  alignItems: "center",
  gap: 10,
  textDecoration: "none",
} as const;
export const preloadSettingsModal = (): void => void loadSettingsModal();
export const SettingsModalLazy = dynamic(() => loadSettingsModal().then((m) => m.SettingsModal), {
  ssr: false,
  loading: () => null,
});

/**
 * Profile menu — the avatar in the dashboard top-right.
 *
 * Click → dropdown with the practitioner name + "Ajustes" + "Cerrar
 * sesión". Ajustes opens a modal with palette picker (mirrors Tweaks,
 * but persisted server-side) + pinned KPIs picker.
 *
 * SRZ-FX3 (B8): `revenueScope` (SR-D5I) decide si el picker ofrece la KPI de
 * ingresos y con qué rótulo (`kpiOptionsFor`). Default `tenant` = lo de antes.
 *
 * IAM-3b (decisión 6: un usuario puede trabajar en varios consultorios): con 2+ consultorios usables suma
 * «Cambiar de consultorio» → `/elegir-consultorio`. Es la salida con el chrome «topbar», que no tiene el selector
 * del sidebar. Las opciones salen de `TenantChoiceProvider` (AppShell): sin provider o con uno solo, no aparece.
 *
 * PL-2a (C-PL6): «Seguridad de la cuenta» → `/cuenta/seguridad` (verificación en dos pasos). `<a>` y no `next/link`:
 * la pantalla está fuera de `(app)`, navegación dura como «Cambiar de consultorio».
 *
 * PL-Z (a): el profesional (con ficha, `ownPublicBooking`) prende/apaga su propio «Aparece en el turnero online» desde
 * acá: quien no tiene «Configuración» no llega a Configuración → Profesionales. Mismo switch y misma action
 * (`setPractitionerPublicBooking`, que acepta al propio profesional); con el turnero del consultorio apagado queda
 * deshabilitado con «Primero el consultorio tiene que prender el turnero».
 *
 * TP-3b (TP-UI-D2): con ficha propia, «Mi Mercado Pago» → la pestaña `mercado-pago` de Configuración (mismo criterio y
 * mismo href que el menú del topbar). El href va literal y no importado de `topbar-account-menu`: importarlo arrastraría
 * ese módulo (selector de consultorio, Apariencia) a este menú, lo mismo que PF1.0-a evitó con `shell-links`. El test
 * `[TP-3b]` fija que los dos sean `/configuracion?tab=${MY_MP_TAB}`.
 */
export function ProfileMenu({
  name,
  preferences,
  revenueScope = "tenant",
  seesPlans = true,
  ownPublicBooking = null,
  defaultOpen = false,
}: {
  name: string;
  preferences: Preferences;
  revenueScope?: KpiRevenueScope;
  /** CF5-ZF3 (handoff CF5-D 4): sin `plans.manage`, «Ajustes» no ofrece las KPIs de planes (`DashboardData.seesPlans`). */
  seesPlans?: boolean;
  /**
   * Ficha propia del usuario y su `publicBookingEnabled`. null = no atiende (sin switch). `myMp` (TP-3z): existe
   * «Mi Mercado Pago» (cobros online prendidos); sin él no hay ítem.
   */
  ownPublicBooking?: { practitionerId: string; enabled: boolean; myMp?: boolean } | null;
  /** Solo para el test de render (sin jsdom no hay click). */
  defaultOpen?: boolean;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const { canSwitch } = useTenantChoice();
  const [showSettings, setShowSettings] = useState(false);
  // Montado desde la primera apertura: el Modal anima la salida y la segunda apertura no vuelve a pedir el chunk.
  const [settingsMounted, setSettingsMounted] = useState(false);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const [, setLazyReady] = useState(0);
  const hasSwitch = ownPublicBooking !== null;
  const tier = useUiTier();
  const preloadEntry = () => {
    void loadInstallEntry().catch(() => {});
    if (hasSwitch) void loadOwnSwitch().catch(() => {});
  };

  // «Instalar la app» y el switch del turnero: en un idle, y sí o sí al abrir (ver `loadInstallEntry`).
  useEffect(() => {
    if (entryModule && (!hasSwitch || switchModule)) return;
    let alive = true;
    const go = () =>
      loadMenuChunks([entryModule ? null : loadInstallEntry, hasSwitch && !switchModule ? loadOwnSwitch : null], () => {
        if (alive) setLazyReady((n) => n + 1);
      });
    if (open) {
      go();
      return () => {
        alive = false;
      };
    }
    if (!shouldIdlePreloadMenu(tier)) return;
    const ric = typeof window.requestIdleCallback === "function" ? window.requestIdleCallback : null;
    const id = ric ? ric(go, { timeout: 4000 }) : window.setTimeout(go, 1500);
    return () => {
      alive = false;
      if (ric) window.cancelIdleCallback(id);
      else window.clearTimeout(id);
    };
  }, [open, hasSwitch, tier]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <div ref={wrapRef} style={{ position: "relative" }}>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        onPointerEnter={preloadEntry}
        onPointerDown={preloadEntry}
        onFocus={preloadEntry}
        aria-haspopup="true"
        aria-expanded={open}
        aria-label="Menú de perfil"
        style={{
          padding: 0,
          border: "none",
          background: "transparent",
          cursor: "pointer",
          borderRadius: "50%",
          // Abierto = anillo del foco (token). Antes, cerrado, el outline en «none» tapaba el foco del teclado.
          boxShadow: open ? "var(--focus-ring)" : undefined,
        }}
      >
        {/* CF3b PH-U1: la foto propia si hay (`UserPhotoProvider` del AppShell); si no, las iniciales. */}
        <UserAvatar name={name} size={36} />
      </button>

      {open && (
        // [MB2-DASH] R-MB-14 (handoff BRAND→DASH): opaco, igual que el menú de cuenta del topbar. Con `k-glass-strong`
        // el H1 del tablero se leía a través de los ítems.
        <div
          role="menu"
          style={{
            position: "absolute",
            top: 44,
            right: 0,
            width: ownPublicBooking ? 280 : 240,
            borderRadius: 14,
            padding: 6,
            zIndex: 30,
            background: "var(--card-bg)",
            border: "1px solid rgba(15,30,51,0.08)",
            boxShadow: "0 1px 2px rgba(15,30,51,0.06), 0 18px 48px rgba(15,30,51,0.16)",
          }}
        >
          <div
            style={{
              padding: "10px 12px",
              fontSize: 11,
              fontWeight: 700,
              letterSpacing: "0.06em",
              textTransform: "uppercase",
              color: "var(--navy-400)",
            }}
          >
            {name}
          </div>
          <MenuItem
            icon={<IconSettings size={14} />}
            label="Ajustes"
            onPreload={preloadSettingsModal}
            onClick={() => {
              setOpen(false);
              setSettingsMounted(true);
              setShowSettings(true);
            }}
          />
          {/* MB2-PWA (C-MB2-INSTALL): reabre la guía de instalación (se oculta sola en la app instalada). Cierra el menú
              antes; si no, queda abierto detrás de la guía. */}
          <InstallEntry variant="account-menu" onOpen={() => setOpen(false)} />
          {canSwitch && (
            // `<a>` y no `next/link`: navegación dura, como el selector del sidebar (la pantalla está fuera de `(app)`).
            <a
              href={CHOOSE_TENANT_HREF}
              role="menuitem"
              style={menuLinkStyle}
            >
              <IconHome size={14} /> Cambiar de consultorio
            </a>
          )}
          {/* CF6d (C-QF-PRF, QF-E2E-B-H1): la foto (y la matrícula si atiende) de todo miembro. Con la barra lateral (el
              default de escritorio) este es el menú de cuenta: sin la entrada, el Titular que no atiende solo llegaba
              a su foto por Configuración → «Mi perfil». Avatar de 18 como en `topbar-account-menu-panel.tsx` (ZB-6:
              el mismo menú con dos tamaños se nota, y a 14 la foto es un punto). */}
          <a href={MY_PROFILE_HREF} role="menuitem" data-my-profile style={menuLinkStyle}>
            <span aria-hidden="true" style={{ display: "inline-flex" }}>
              <UserAvatar name={name} size={18} />
            </span>
            Mi perfil
          </a>
          <a
            href="/cuenta/seguridad"
            role="menuitem"
            style={menuLinkStyle}
          >
            <IconShield size={14} /> Seguridad de la cuenta
          </a>
          {/* CF4-NAV (§31.4): quien atiende (ficha propia) llega a sus servicios, horarios y turnero desde acá. Antes no
              había camino salvo «Ayuda y soporte» → cambiar de pestaña, y el profesional no encontraba «Nuevo servicio». */}
          {ownPublicBooking && (
            <a href={MY_AGENDA_HREF} role="menuitem" data-my-agenda style={menuLinkStyle}>
              <IconCal size={14} /> Mi agenda
            </a>
          )}
          <a
            href={SUPPORT_HELP_HREF}
            role="menuitem"
            style={menuLinkStyle}
          >
            <IconBell size={14} /> Ayuda y soporte
          </a>
          {ownPublicBooking?.myMp && (
            <a
              href="/configuracion?tab=mercado-pago"
              role="menuitem"
              style={menuLinkStyle}
            >
              <IconSettings size={14} /> Mi Mercado Pago
            </a>
          )}
          {ownPublicBooking && (
            <div
              role="none"
              data-own-public-booking
              style={{ padding: "10px 12px", margin: "4px 0", borderTop: "1px solid rgba(15,30,51,0.06)", borderBottom: "1px solid rgba(15,30,51,0.06)" }}
            >
              {switchModule ? (
                <switchModule.PublicBookingSwitch
                  practitionerId={ownPublicBooking.practitionerId}
                  name={name}
                  enabled={ownPublicBooking.enabled}
                  offHint={switchModule.OWN_TURNERO_OFF_HINT}
                />
              ) : (
                // Sin el chunk todavía (se abrió antes de que llegara la red): el alto del switch, sin control falso.
                <div aria-hidden className="k-skel" style={{ height: 36, borderRadius: 8 }} />
              )}
            </div>
          )}
          <form action="/api/auth/sign-out" method="post">
            <button
              type="submit"
              role="menuitem"
              style={{
                width: "100%",
                textAlign: "left",
                background: "transparent",
                border: "none",
                minHeight: 44,
                boxSizing: "border-box",
                padding: "10px 12px",
                fontSize: 13,
                fontWeight: 500,
                color: "var(--danger-fg)",
                cursor: "pointer",
                borderRadius: 10,
                display: "flex",
                alignItems: "center",
                gap: 10,
              }}
            >
              <IconLogout size={14} /> Cerrar sesión
            </button>
          </form>
        </div>
      )}

      {settingsMounted && (
        <SettingsModalLazy
          open={showSettings}
          preferences={preferences}
          revenueScope={revenueScope}
          seesPlans={seesPlans}
          onClose={() => setShowSettings(false)}
        />
      )}
    </div>
  );
}

function MenuItem({
  icon,
  label,
  onClick,
  onPreload,
}: {
  icon: React.ReactNode;
  label: string;
  onClick: () => void;
  onPreload?: () => void;
}) {
  return (
    <button
      type="button"
      role="menuitem"
      onClick={onClick}
      onPointerEnter={onPreload}
      onFocus={onPreload}
      style={{
        width: "100%",
        textAlign: "left",
        background: "transparent",
        border: "none",
        minHeight: 44,
        boxSizing: "border-box",
        padding: "10px 12px",
        fontSize: 13,
        fontWeight: 500,
        color: "var(--navy-700)",
        cursor: "pointer",
        borderRadius: 10,
        display: "flex",
        alignItems: "center",
        gap: 10,
      }}
    >
      {icon} {label}
    </button>
  );
}

