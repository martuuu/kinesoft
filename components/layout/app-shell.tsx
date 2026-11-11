"use client";

import { useEffect, useLayoutEffect, useRef, type ReactNode } from "react";
import dynamic from "next/dynamic";
import { OnlinePaymentsProvider, Sidebar } from "./sidebar";
import { TopBar } from "./topbar";
import { NotificationsBell } from "@/components/dashboard/notifications-bell";
import { MobileBar } from "./mobile-bar";
import { TopbarAccountMenu } from "./topbar-account-menu";
import { BottomNav } from "./bottom-nav";
import { CommandPaletteLauncher, openCommandPalette, preloadCommandPalette } from "./command-palette-launcher";
import { IconSearch } from "@/components/ui/icons";
import { useTweaks } from "./tweaks-context";
import { TenantModulesProvider } from "./tenant-modules-context";
import { loadTweaksPanel, preloadAppearance } from "./appearance-loader";
import styles from "./shell.module.css";
import type { TenantModule } from "@/lib/tenant-modules";
import type { TenantVertical } from "@prisma/client";
import type { Capability } from "@/lib/capabilities";
import { RealtimeProvider } from "@/components/providers/realtime-provider";
import type { RealtimeBootstrap } from "@/lib/realtime-events";
import { ArrivalAlerts } from "@/components/providers/arrival-alerts";
import type { AlertPrefs, AlertViewer } from "@/lib/arrival-alert-state";
import type { TenantOption } from "@/lib/tenant-choice";
import { TenantChoiceProvider, type SwitchTenantAction } from "./tenant-switcher";
import { DEFAULT_TENANT_BRAND, TenantBrandProvider, type TenantBrand } from "./tenant-brand-context";
import { UserPhotoProvider } from "./user-photo-context";
import { SwRegister } from "@/components/pwa/sw-register";
import { useUiPrefsOptional } from "./ui-prefs-context";
import { applyUiRootAttributes, clearUiRootAttributes } from "@/lib/ui-tier";

/**
 * Authenticated workspace shell. Picks chrome (sidebar vs. topbar) based
 * on the live Tweaks context, applies the active palette via the root
 * effect inside TweaksProvider, and overlays the floating Tweaks panel.
 *
 * EV0 (EV-S): recibe del layout los módulos del consultorio y las
 * capabilities del rol (arrays: cruzan la frontera Server→Client) y monta
 * `TenantModulesProvider` sobre todo el workspace, así sidebar, topbar y
 * cualquier pantalla cliente leen `useTenantModules()` sin props.
 *
 * SV07b: también monta `RealtimeProvider` con el bootstrap del layout, así
 * agenda, Recepción y cualquier vista leen `useRealtime()` sin props. Con
 * `driver:"off"` el provider no carga nada de realtime.
 *
 * SV11b: `ArrivalAlerts` va DENTRO del `RealtimeProvider` (usa `useRealtime`) y
 * envuelve todo el workspace para que la Card de Configuración y el menú de la
 * agenda lean `useAlertPrefs()`. Sin canal (`driver:"off"`) no arranca nada.
 * HF-1b/HF-1c (§22.4): la agenda en vivo pasa a todos los planes (HF-1a saca el gate `salaEspera` del mint), pero los
 * avisos de llegada y de llamado (con sonido) siguen siendo de la Sala de espera, que solo tienen Clínica y Libre:
 * `arrivalAlertsLive` exige canal Y módulo. Sin esto, un consultorio en plan Consultorio empezaría a sonar.
 *
 * IAM-3b (decisión 6: un usuario puede trabajar en varios consultorios): `TenantChoiceProvider` publica los
 * consultorios usables de la sesión y el activo, que el layout ya leyó para el gate. Lo leen el selector del
 * sidebar y el «Cambiar de consultorio» del menú de perfil (que vive en el dashboard, dentro de este árbol).
 *
 * BO3-F: `banner` es la banda de soporte (`SupportBanner`, la arma el layout cuando `actor.support`). Va arriba de la
 * columna de contenido y no arriba de todo: el sidebar es sticky y una banda sticky de ancho completo lo pisaba.
 *
 * PL-F1c: `userName` (= `actor.practitionerName`) es el avatar y el menú de cuenta de la barra superior. El panel
 * «Apariencia» (ex Tweaks) arranca cerrado y ya no deja un engranaje flotante que tapaba el pie de los Drawers: se
 * abre desde el pie del sidebar o desde el menú de cuenta de la barra superior (`openAppearance`).
 *
 * RX-1e: `canReception` habilita la sección «Recepción» de Apariencia (la cara de `/sala`); el módulo lo mira el panel.
 *
 * PF1.0-a (bundle, §0.2 del brief PF): el shell pesaba ~56 kB gz en cada ruta de `(app)` antes de su página. Ahora:
 *   - Apariencia (`tweaks-panel.tsx`) y ⌘K (`command-palette.tsx`) se bajan con `next/dynamic` recién al abrirse
 *     (precarga en hover/foco del disparador y al apretar ⌘/Ctrl). Arrancan cerrados: no pintan en el primer render.
 *   - Sin framer `motion.*` (sidebar, selector de consultorio, campana: `m` dentro del `LazyMotion` de UIProviders).
 *   - Sin zod (el guard de realtime es TS puro; `tweaks-context` y el menú de cuenta ya no tocan
 *     `lib/preferences-constants.ts`).
 * Mobile clase A (S1): bajo 768 px sidebar y topbar se esconden (`.desktopOnly`) y aparece `MobileBar` (logo, ⌘K y
 * avatar). Todo por CSS: el HTML es el mismo en cualquier ancho.
 *
 * MB-0c (C-MB1): bajo 768 px también aparece `BottomNav` (barra inferior fija: 4 destinos + «Más» → Drawer con el nav
 * completo). `.shell` publica su alto en `--k-bottom-nav-h` para que `main`, toast, FAB y Apariencia no queden debajo,
 * y el alto mínimo es `100dvh` (respaldo `100vh`): en Safari iOS y en la PWA standalone `100vh` no es el alto real.
 * `SwRegister` (MB-0a, C-MB5) registra el service worker de instalación solo con sesión (MB-D5).
 *
 * IN (§27): `idle` (lo arma el layout con `idleShellState`) prende el cierre por inactividad (`IdleLogout`) para la
 * sesión «de navegador». null/ausente = sesión persistente: no se monta nada. Este es el ÚNICO lugar que importa
 * `idle-logout.tsx` (guard `[IN-6]`): `/tv`, el portal y `/plataforma` no están bajo `AppShell`.
 *
 * HD-9 (§27): `publicProfile` = el directorio público no está apagado (`directoryMode() !== "off"`, lo calcula el
 * layout). Viaja por `TenantChoiceProvider` hasta el menú de cuenta y el «Más»: con el directorio apagado, «Mi perfil
 * público» llevaba a una página de algo que no existe para nadie.
 *
 * CF2 (P-NAV): `onlinePayments` = cobros online prendidos (`mpConnectMode() !== "off"`, lo calcula el layout). Viaja
 * por `OnlinePaymentsProvider` (sidebar.tsx) a sidebar, topbar, barra inferior y su Drawer: sin él no hay «Cobros»
 * (`onlinePaymentsOnly`). Antes el layout sacaba `billing.collect` de `caps` (`shellNavCaps`), que escondía «Caja».
 *
 * CF3 (BR-L): `brand` = marca del consultorio activo (nombre, URL del logo, paleta; la arma el layout de la misma foto
 * de acceso, 0 sentencias). Se publica con `TenantBrandProvider` arriba de todo el workspace: la leen el selector del
 * sidebar/topbar, la barra móvil y el menú de cuenta (`useTenantBrand`), y BR-P para la paleta. Sin prop (tests,
 * render suelto) = `DEFAULT_TENANT_BRAND`: sin logo, el shell de siempre.
 *
 * CF3b PH-U1 (M24, contrato FOTO): `userPhotoUrl` = la foto PROPIA del usuario (`/api/me/photo?v=`, la arma el layout)
 * o null. Se publica con `UserPhotoProvider` (user-photo-context.tsx) y la pintan los avatares del menú de cuenta
 * (`UserAvatar`); sin foto, las iniciales de siempre. Contexto y no prop por `TopBar`/`MobileBar`/dashboard: tres
 * caminos al mismo avatar, y «Tu foto» la cambia al toque al subirla (setter del contexto) sin recargar el layout.
 *
 * MB2-TIER (C-MB2-TIER): el chrome (sidebar/topbar) y el riel salen de la cookie `ks_ui` desde el SSR (`useTweaks().t`
 * los toma de `UiPrefsProvider`, que monta el layout arriba de Tweaks). Los atributos de `<html>` que pone el script de
 * arranque (`data-palette`, `data-k-chrome`, `data-k-bnav`, `data-k-bnav-autohide`, `data-ui-tier`) se sacan al
 * desmontar el shell. `InstallGuideLauncher` (PWA, C-MB2-INSTALL) y `UiTierSuggest` (TWK, C-MB2-T) no pintan nada en el
 * server y bajan con `next/dynamic` (ver abajo).
 *
 * MB2-CHROME (C-MB2-T + E5): Sidebar y TopBar se renderizan SIEMPRE y el CSS (`shell.module.css`) elige: en escritorio
 * con `html[data-k-chrome]` (el atributo que pone el bootScript y que Apariencia cambia al instante); en tablet (768-1023
 * o ≥ 1024 con `html[data-ui-tier="tablet"]`) el sidebar es un riel de 64 px pegado (logo arriba; ⌘K, campana y avatar
 * abajo; rótulos de 10,5 px) y la barra superior no se ve, aunque la preferencia sea «Barra superior». Antes el chrome
 * se elegía con `dashChrome` en React: el server no sabe el ancho y `useUiTier` no decide markup (saltaría al
 * hidratar), así que no había forma de mostrar el riel a 768-1023 con «Barra superior». La campana oculta no pide
 * (`createBellGate`) y el `main` toma el relleno del CSS según chrome y tier.
 */
/** HF-1c: ¿arranca el motor de avisos de llegada? Canal realtime y módulo `salaEspera`, los dos. */
export function arrivalAlertsLive(realtime: Pick<RealtimeBootstrap, "driver">, modules: readonly TenantModule[]): boolean {
  return realtime.driver !== "off" && modules.includes("salaEspera");
}

// En el server no hay layout: `useEffect` (no corre) en lugar del aviso de `useLayoutEffect` (mismo molde que topbar.tsx).
const useIsoLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;

// [MB2-W2 integrador · E10] La guía de instalación y la sugerencia de tablet no pintan nada en el server ni al hidratar
// (la guía espera a un pedido o a 3 s de quietud; la sugerencia, a 5 s): `ssr: false` no cambia el HTML y las saca del
// first load de TODAS las rutas del equipo. Estáticas sumaban ~2 kB gz a `shell-app` y /agenda quedaba en 182,9/180.
// Un «Instalar la app» tocado antes de que baje el launcher no se pierde (`install-guide-events.ts`).
const InstallGuideLauncher = dynamic(
  () => import("@/components/pwa/install-guide-launcher").then((m) => m.InstallGuideLauncher),
  { ssr: false }
);
const UiTierSuggest = dynamic(() => import("./ui-tier-suggest").then((m) => m.UiTierSuggest), { ssr: false });
// Ídem el cierre por inactividad (IN, §27): solo arma timers, escucha actividad y deja un `<form hidden>`; no pinta nada
// visible hasta T−60 s. Estático eran ~1,5 kB gz en el first load de cada ruta. La barrera real es el layout `(app)`
// (compara la cookie con su reloj); acá el reloj arranca unos ms más tarde, y el offset con el server (medido al montar)
// queda corrido esos ms hacia el lado conservador: vence antes, nunca después, contra minutos de política.
const IdleLogout = dynamic(() => import("./idle-logout").then((m) => m.IdleLogout), { ssr: false });

const TweaksPanel = dynamic(() => loadTweaksPanel().then((m) => m.TweaksPanel), {
  ssr: false,
  // Misma caja y lugar que el panel abierto (fija abajo a la derecha): ni salto ni hueco mientras llega.
  loading: () => (
    <div className={`k-glass-strong ${styles.appearanceSkeleton}`} role="status" aria-label="Cargando Apariencia">
      Cargando…
    </div>
  ),
});
export function AppShell({
  children,
  isPlatformAdmin = false,
  modules,
  vertical,
  caps,
  realtime,
  alertViewer,
  initialAlertPrefs,
  tenantOptions = [],
  activeTenantId = null,
  switchTenantAction = null,
  banner = null,
  userName,
  ownPublicBooking = null,
  idle = null,
  publicProfile = false,
  onlinePayments = false,
  brand = DEFAULT_TENANT_BRAND,
  userPhotoUrl = null,
}: {
  /** CF3 (BR-L): marca del consultorio activo (`TenantBrand`). */
  brand?: TenantBrand;
  /** CF3b PH-U1: foto propia del usuario (`/api/me/photo?v=`) o null (iniciales). */
  userPhotoUrl?: string | null;
  /** CF2: cobros online prendidos (`MP_CONNECT_MODE` ≠ off). false = sin «Cobros» en el nav. */
  onlinePayments?: boolean;
  /** IN: cierre por inactividad (sesión «de navegador»). null = persistente, sin cierre. */
  idle?: { minutes: number; sessionTag: string; serverNowMs: number } | null;
  /** HD-9: directorio público prendido (preview/public): se ofrece «Mi perfil público». */
  publicProfile?: boolean;
  /** PL-F1c: nombre visible del usuario (ya sin email, `displayUserName`). */
  userName?: string;
  /** PL-F: ficha propia y su `publicBookingEnabled` para el switch del menú de cuenta del topbar. null = no atiende. */
  ownPublicBooking?: { practitionerId: string; enabled: boolean; myMp?: boolean } | null;
  children: ReactNode;
  /** BO3-F: banda de soporte (null fuera de soporte). */
  banner?: ReactNode;
  isPlatformAdmin?: boolean;
  modules: readonly TenantModule[];
  /** EV1: vertical del consultorio para el copy (ver `TenantModulesValue.vertical`). */
  vertical?: TenantVertical;
  caps: readonly Capability[];
  realtime: RealtimeBootstrap;
  alertViewer: AlertViewer;
  initialAlertPrefs: AlertPrefs;
  /** Consultorios usables de la sesión (solo los propios). Vacío = sin selector (actor demo). */
  tenantOptions?: readonly TenantOption[];
  activeTenantId?: string | null;
  /** Server action `switchTenant` (la pasa el layout: un módulo cliente no la importa, ver tenant-switcher). */
  switchTenantAction?: SwitchTenantAction | null;
}) {
  const { t, set } = useTweaks();
  const openAppearance = () => set("minimised", false);
  // MB2-TIER: el script de arranque puso los atributos antes de pintar; al desmontar (navegación blanda fuera del
  // workspace) se sacan, para que el tier forzado o la paleta no pinten `/plataforma`, el portal o una pública. Al montar
  // se re-aplican: en StrictMode (dev) el desmontaje de prueba los acaba de sacar.
  const ui = useUiPrefsOptional();
  const uiPrefsRef = useRef(ui?.prefs);
  uiPrefsRef.current = ui?.prefs;
  // [MB2-W2 revisor B2] Layout effect (antes de pintar): desde W2 el chrome lo decide solo el CSS por `html[data-k-chrome]`;
  // al entrar por navegación blanda desde Plataforma (que limpió los atributos) un `useEffect` dejaba un frame con el
  // sidebar para quien eligió «Barra superior».
  useIsoLayoutEffect(() => {
    if (uiPrefsRef.current) applyUiRootAttributes(document.documentElement, uiPrefsRef.current);
    return () => clearUiRootAttributes(document.documentElement);
  }, []);
  // MB-Z (integrador): alto real de la barra superior → `--k-topbar-h` (globals.css, default 94 px). La agenda y `/sala`
  // descontaban un fijo de 112 (94 + 18 de `main`), medido a 1728; a 1366 y 1024 los ítems del menú pasan a dos
  // líneas, la barra mide 135 y el documento scrolleaba 41 px en Recepción y en el Tablero (C-MB4).
  // MB2-CHROME: la barra está siempre montada; oculta (otro chrome, tablet, teléfono) mide 0 y publica 0. En tablet
  // además `.shell` fija `--k-topbar-h: 0` en el CSS (vale desde el primer pintado, antes de este effect).
  const topbarRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = topbarRef.current;
    const root = document.documentElement;
    if (!el || typeof ResizeObserver === "undefined") return;
    const publish = () => {
      const h = el.getBoundingClientRect().height;
      // Bajo 768 `.desktopOnly` no se ve (0 px). MB2-TIER: antes, con 0 no se escribía nada y quedaba el valor de la
      // última medición (ventana angosta o modo tablet sin topbar: la agenda descontaba una barra que no estaba). Oculta
      // = 0 de verdad; inline, para ganarle al default de 94 de globals.css.
      if (h > 0) root.style.setProperty("--k-topbar-h", `${Math.ceil(h)}px`);
      else root.style.setProperty("--k-topbar-h", "0px");
    };
    publish();
    const ro = new ResizeObserver(publish);
    ro.observe(el);
    return () => {
      ro.disconnect();
      root.style.removeProperty("--k-topbar-h");
    };
  }, []);

  return (
    <TenantBrandProvider value={brand}>
    <UserPhotoProvider value={userPhotoUrl}>
    <TenantChoiceProvider
      options={tenantOptions}
      activeTenantId={activeTenantId}
      switchTenant={switchTenantAction}
      publicProfile={publicProfile}
    >
      <TenantModulesProvider modules={modules} vertical={vertical}>
        <OnlinePaymentsProvider value={onlinePayments}>
        <RealtimeProvider bootstrap={realtime}>
          <ArrivalAlerts viewer={alertViewer} initialPrefs={initialAlertPrefs} live={arrivalAlertsLive(realtime, modules)}>
            <div className={`k-app ${styles.shell}`} style={{ background: "var(--bg-app)" }}>
              <Sidebar
                className={styles.desktopOnly}
                collapsed={t.sidebarCollapsed}
                isPlatformAdmin={isPlatformAdmin}
                caps={caps}
                onOpenAppearance={openAppearance}
                onPreloadAppearance={preloadAppearance}
                // [MB2-ZF1] (ZB-A1) Encabezado de la hoja «Más» del riel de tablet (la misma del celular).
                userName={userName}
                // [CF-F] Campana también con la barra lateral (antes solo en el dashboard). Panel al costado, por portal.
                bell={<NotificationsBell placement="side" />}
                // MB2-CHROME: ⌘K y avatar con el menú de cuenta al pie del riel de tablet (en escritorio no se ven).
                search={
                  <button
                    type="button"
                    className={`${styles.railIconButton} k-hit44`}
                    aria-label="Abrir búsqueda rápida"
                    onClick={openCommandPalette}
                    onPointerEnter={preloadCommandPalette}
                    onFocus={preloadCommandPalette}
                  >
                    <IconSearch size={19} />
                  </button>
                }
                account={
                  userName ? (
                    <TopbarAccountMenu name={userName} onOpenAppearance={openAppearance} ownPublicBooking={ownPublicBooking} />
                  ) : null
                }
              />
              <div className={styles.column}>
                {banner}
                {/* [ZF3] A1: campana también en la barra móvil. Cada campana pide solo si se ve (`createBellGate`): en
                    cualquier ancho hay una visible y un solo poller (la del chrome de escritorio queda en `.desktopOnly`). */}
                <MobileBar
                  userName={userName}
                  ownPublicBooking={ownPublicBooking}
                  onOpenAppearance={openAppearance}
                  bell={<NotificationsBell placement="bar" />}
                />
                <div ref={topbarRef} className={`${styles.desktopOnly} ${styles.topbarSlot}`}>
                  <TopBar
                    caps={caps}
                    isPlatformAdmin={isPlatformAdmin}
                    userName={userName}
                    ownPublicBooking={ownPublicBooking}
                    onOpenAppearance={openAppearance}
                  />
                </div>
                <main className={styles.main}>
                  {children}
                </main>
              </div>
              {/* MB2-NAV (handoff): el nombre arma el encabezado «quién y dónde» de la hoja «Más». */}
              <BottomNav isPlatformAdmin={isPlatformAdmin} caps={caps} onOpenAppearance={openAppearance} userName={userName} />
              {/* Montado solo abierto: cerrado, Apariencia no baja ni un byte (C-PF2). */}
              {!t.minimised && <TweaksPanel canReception={caps.includes("agenda.reception")} />}
              <CommandPaletteLauncher />
              <SwRegister />
              <InstallGuideLauncher />
              <UiTierSuggest onOpenAppearance={openAppearance} />
              {idle && <IdleLogout minutes={idle.minutes} sessionTag={idle.sessionTag} serverNowMs={idle.serverNowMs} />}
            </div>
          </ArrivalAlerts>
        </RealtimeProvider>
        </OnlinePaymentsProvider>
      </TenantModulesProvider>
    </TenantChoiceProvider>
    </UserPhotoProvider>
    </TenantBrandProvider>
  );
}
