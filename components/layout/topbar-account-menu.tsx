"use client";

import { useEffect, useRef, useState } from "react";
import { IconBell, IconCal, IconCheck, IconHome, IconLogout, IconSettings, IconUsers } from "@/components/ui/icons";
import { MY_AGENDA_HREF, SUPPORT_HELP_HREF } from "./shell-links";
import { preloadAppearance } from "./appearance-loader";
import { CHOOSE_TENANT_HREF, useTenantChoice } from "./tenant-switcher";
import { useTenantBrand } from "./tenant-brand-context";
import { UserAvatar } from "./user-photo-context";
import type { InstallEntryVariant } from "./install-entry";
import type { TenantOption } from "@/lib/tenant-choice";

/**
 * [MB2-W2 integrador · E10] «Instalar la app» (MB2-PWA) baja aparte, igual que el switch de abajo: este menú está en el
 * first load de todas las rutas del equipo, la entrada solo se ve con el menú abierto y traía su ícono, su copy y
 * `pwa-install-core` (~0,7 kB gz; /agenda estaba en 182,9/180). Se pide en un idle después de montar y al pasar el
 * puntero / enfocar / tocar el avatar; cargada, se dibuja directo (sin `React.lazy`, que suspendería un tick y la haría
 * aparecer tarde, corriendo los ítems de abajo). Si se abre antes de que llegue, aparece al llegar.
 */
type EntryModule = typeof import("./install-entry");
let entryModule: EntryModule | undefined;
let entryLoad: Promise<EntryModule> | undefined;
function loadInstallEntry() {
  entryLoad ??= import("./install-entry").then(
    (m) => (entryModule = m),
    (err) => {
      entryLoad = undefined; // se reintenta en la próxima apertura
      throw err;
    }
  );
  return entryLoad;
}
/** Mismo nombre y props que el real: el menú lo usa igual; sin el módulo todavía, no pinta nada (como en el SSR). */
function InstallEntry(props: { variant: InstallEntryVariant; onOpen?: () => void }) {
  const Loaded = entryModule?.InstallEntry;
  return Loaded ? <Loaded {...props} /> : null;
}

/**
 * [CF2-ZF4] El switch «Aparece en el turnero online» (con su action y el `Switch`) baja aparte: este menú está en el
 * first load de todas las rutas del equipo y el switch solo se ve con el menú abierto y ficha propia. Se pide en un
 * idle después de montar (solo con ficha propia) y al pasar el puntero / enfocar / tocar el avatar; al abrir ya está.
 * Cargado, se dibuja directo (sin `React.lazy`, mismo patrón que `view-options-menu.tsx`).
 */
type SwitchModule = typeof import("@/components/configuracion/panels/practitioners/public-booking-switch");
let switchModule: SwitchModule | undefined;
let switchLoad: Promise<SwitchModule> | undefined;
/** Exportada para el render test (`renderToStaticMarkup` no corre effects: el test la espera antes de dibujar). */
export function loadSwitch() {
  switchLoad ??= import("@/components/configuracion/panels/practitioners/public-booking-switch").then(
    (m) => (switchModule = m),
    (err) => {
      switchLoad = undefined; // se reintenta en la próxima apertura
      throw err;
    }
  );
  return switchLoad;
}

/** DIR-3d (DIR-D11): el perfil del directorio es POR PERSONA y vive fuera de `(app)`, junto a `/cuenta/seguridad`. */
export const PUBLIC_PROFILE_HREF = "/cuenta/perfil-publico";

/**
 * [TP-3b] (TP-UI-D2, hallazgo 13 de §25.2) «Mi Mercado Pago» es la pestaña `mercado-pago` de Configuración
 * (`MY_MP_TAB` de `lib/mp-connect-types.ts`), y la ve quien tiene profesional propio aunque no tenga «Configuración» en
 * el nav: sin este ítem, ese profesional no tenía cómo llegar. El href y el texto van LITERALES y no importados: este
 * menú está en el layout de todas las rutas staff y `/agenda` no tiene margen (§25.11, 171,4 de 171,6 kB); importar
 * `mp-connect-types`/`online-payments-copy` acá podía arrastrar esos módulos al first load. El test `[TP-3b]` fija que
 * sigan iguales a `MY_MP_TAB` y a `MP_CONNECT_COPY.myMpTab`. Lo usa también `ProfileMenu`.
 */
export const MY_MP_HREF = "/configuracion?tab=mercado-pago";

/**
 * DIR-3d (C-DIR9): «Mi perfil público» solo para quien atiende (es profesional clínico) en algún consultorio. El
 * perfil es por persona y cruza consultorios, pero el chrome solo conoce el consultorio activo, así que la regla es:
 *  - `attendsHere`: atiende en el activo (topbar: tiene ficha propia, `ownPublicBooking`; drawer: `clinical.read` en
 *    sus caps). `actor.practitionerId` ya es null para quien no es clínico (IAM-4a/PL-1e) y para soporte;
 *  - o es «Profesional» (rol PRACTITIONER, clínico siempre) en otro de sus consultorios usables (`TenantChoiceProvider`).
 * Un Titular/Admin que atiende SOLO en otro consultorio no se ve desde acá (la opción no trae el flag `clinical`): lo
 * ve al entrar a ese consultorio. Solo esconde UI: la barrera es `resolveProfileSession` de `lib/public-profile.ts`.
 */
export function showsPublicProfileEntry(attendsHere: boolean, options: readonly Pick<TenantOption, "role">[]): boolean {
  return attendsHere || options.some((o) => o.role === "PRACTITIONER");
}

/**
 * PL-F1c (H3 del barrido de UI muerta): menú de cuenta del chrome «Barra superior».
 *
 * Por qué existe: con ese chrome el sidebar no se monta y el dashboard esconde su `ProfileMenu` (`useSidebar &&`),
 * así que el topbar tenía un avatar hardcodeado («Lucía Méndez») y no quedaba ningún «Cerrar sesión», «Seguridad» ni
 * «Cambiar de consultorio» en toda la app. No se reusa `ProfileMenu` porque pide `preferences`/`revenueScope` del
 * dashboard (y es de otra sesión); este menú repite sus mismas salidas, con los mismos destinos:
 *   - «Seguridad de la cuenta» → `/cuenta/seguridad` (PL-2a, C-PL6);
 *   - «Cambiar de consultorio» → `/elegir-consultorio`, solo con 2+ consultorios (IAM-3b, `useTenantChoice`);
 *   - «Mi perfil público» → `/cuenta/perfil-publico` (DIR-3d), solo para quien atiende (`showsPublicProfileEntry`);
 *   - «Mi Mercado Pago» → `/configuracion?tab=mercado-pago` (TP-3b), solo con ficha propia (`ownPublicBooking`);
 *   - «Mi agenda» → `/configuracion?tab=mi-agenda` (CF4-NAV), solo con ficha propia (`ownPublicBooking`);
 *   - «Instalar la app» → abre la guía de instalación (MB2-PWA, `InstallEntry`; no se ve en la app instalada);
 *   - «Cerrar sesión» → `POST /api/auth/sign-out` (el mismo form del sidebar).
 * `<a>` y no `next/link`: esas pantallas están fuera de `(app)` (navegación dura, como en `ProfileMenu`).
 *
 * PL-F (handoff 8): también «Ayuda y soporte» (`SUPPORT_HELP_HREF`, PL-F1b: Soporte es de cualquier miembro) y el
 * switch «Aparece en el turnero online» del propio profesional (`ownPublicBooking`, lo lee el layout `(app)` una vez):
 * sin esto, con la barra superior no había forma de llegar a ninguno de los dos.
 *
 * `name` es `actor.practitionerName` (ya pasa por `displayUserName`: nunca el email, decisión 19).
 *
 * CF3 (BR-L): debajo del usuario, el nombre del consultorio activo (`useTenantBrand`). En mobile es el único lugar donde
 * se lee en texto en qué consultorio se está, justo arriba de «Cambiar de consultorio». MB2-BRAND: sin el logo (desde
 * MB2 ya es la marca de la barra, al lado de este avatar: repetirlo era ruido).
 *
 * MB2-BRAND (R-MB-14, relevamiento a 360/390): el panel era vidrio (`k-glass-strong`, 72 % de blanco) y el H1 del
 * dashboard se leía a través de los ítems; los ítems medían 40 px. Ahora es opaco (`--card-bg`, como `.k-solid` del
 * prototipo) y cada ítem tiene 44 px de área tocable.
 *
 * CF3b PH-U1: el avatar es la foto propia si hay (`UserAvatar`, del `UserPhotoProvider` del AppShell); si no, las
 * iniciales de siempre.
 */
export function TopbarAccountMenu({
  name,
  onOpenAppearance,
  defaultOpen = false,
  ownPublicBooking = null,
}: {
  name: string;
  /**
   * Ficha propia del usuario y su `publicBookingEnabled`. null = no atiende (sin switch). `myMp` (TP-3z): existe la
   * pestaña «Mi Mercado Pago» (cobros online prendidos, lo decide el layout); sin él no hay ítem.
   */
  ownPublicBooking?: { practitionerId: string; enabled: boolean; myMp?: boolean } | null;
  /** Abre el panel «Apariencia» (sin el sidebar, es la única forma de llegar). */
  onOpenAppearance?: () => void;
  /** Solo para el test de render (sin jsdom no hay click). */
  defaultOpen?: boolean;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const { canSwitch, options, publicProfile } = useTenantChoice();
  const brand = useTenantBrand();
  // HD-9: con el directorio apagado (`publicProfile` false) no hay perfil que editar (la página da 404).
  const showPublicProfile = publicProfile && showsPublicProfileEntry(ownPublicBooking !== null, options);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const [, setSwitchReady] = useState(Boolean(switchModule));
  const hasSwitch = ownPublicBooking !== null;
  const preloadSwitch = () => {
    if (hasSwitch) void loadSwitch().catch(() => {});
    void loadInstallEntry().catch(() => {});
  };
  const [, setEntryReady] = useState(Boolean(entryModule));

  // «Instalar la app»: en un idle, y sí o sí al abrir (ver `loadInstallEntry`).
  useEffect(() => {
    if (entryModule) return;
    let alive = true;
    const go = () =>
      void loadInstallEntry().then(
        () => alive && setEntryReady(true),
        () => {}
      );
    if (open) {
      go();
      return () => {
        alive = false;
      };
    }
    const ric = typeof window.requestIdleCallback === "function" ? window.requestIdleCallback : null;
    const id = ric ? ric(go, { timeout: 4000 }) : window.setTimeout(go, 1500);
    return () => {
      alive = false;
      if (ric) window.cancelIdleCallback(id);
      else window.clearTimeout(id);
    };
  }, [open]);

  // [CF2-ZF4] El switch: en un idle con ficha propia, y sí o sí al abrir.
  useEffect(() => {
    if (!hasSwitch || switchModule) return;
    let alive = true;
    const go = () =>
      void loadSwitch().then(
        () => alive && setSwitchReady(true),
        () => {}
      );
    if (open) {
      go();
      return () => {
        alive = false;
      };
    }
    const ric = typeof window.requestIdleCallback === "function" ? window.requestIdleCallback : null;
    const id = ric ? ric(go, { timeout: 4000 }) : window.setTimeout(go, 1500);
    return () => {
      alive = false;
      if (ric) window.cancelIdleCallback(id);
      else window.clearTimeout(id);
    };
  }, [hasSwitch, open]);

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
        onPointerEnter={preloadSwitch}
        onPointerDown={preloadSwitch}
        onFocus={preloadSwitch}
        aria-haspopup="true"
        aria-expanded={open}
        aria-label={`Menú de cuenta de ${name}`}
        style={{
          padding: 0,
          border: "none",
          background: "transparent",
          cursor: "pointer",
          borderRadius: "50%",
          outline: open ? "2px solid var(--sky-700)" : "none",
          outlineOffset: 2,
        }}
      >
        <UserAvatar name={name} size={36} />
      </button>

      {open && (
        <div
          role="menu"
          style={{
            position: "absolute",
            top: 44,
            right: 0,
            width: ownPublicBooking ? 280 : 250,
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
              color: "var(--navy-300)",
            }}
          >
            {name}
          </div>
          {brand.name && (
            <div
              data-active-tenant
              style={{ display: "flex", alignItems: "center", gap: 8, padding: "0 12px 10px", minWidth: 0 }}
            >
              <span
                title={brand.name}
                style={{ fontSize: 13, fontWeight: 600, color: "var(--navy-900)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}
              >
                {brand.name}
              </span>
            </div>
          )}
          {onOpenAppearance && (
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                setOpen(false);
                onOpenAppearance();
              }}
              onPointerEnter={preloadAppearance}
              onFocus={preloadAppearance}
              style={{ ...itemStyle, width: "100%", textAlign: "left", background: "transparent", border: "none", cursor: "pointer" }}
            >
              <IconSettings size={14} /> Apariencia
            </button>
          )}
          {/* MB2-PWA (C-MB2-INSTALL): reabre la guía de instalación (se oculta sola en la app instalada). Cierra el
              menú antes, si no queda abierto detrás de la guía. */}
          <InstallEntry variant="account-menu" onOpen={() => setOpen(false)} />
          {/* CF4-NAV: quien atiende llega a sus servicios, horarios y turnero sin pasar por «Ayuda y soporte». */}
          {ownPublicBooking && (
            <a href={MY_AGENDA_HREF} role="menuitem" data-my-agenda style={itemStyle}>
              <IconCal size={14} /> Mi agenda
            </a>
          )}
          <a href={SUPPORT_HELP_HREF} role="menuitem" style={itemStyle}>
            <IconBell size={14} /> Ayuda y soporte
          </a>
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
          {canSwitch && (
            <a href={CHOOSE_TENANT_HREF} role="menuitem" style={itemStyle}>
              <IconHome size={14} /> Cambiar de consultorio
            </a>
          )}
          {showPublicProfile && (
            <a href={PUBLIC_PROFILE_HREF} role="menuitem" style={itemStyle}>
              <IconUsers size={14} /> Mi perfil público
            </a>
          )}
          {/* TP-3b: con ficha propia en el consultorio activo (soporte no tiene: su `practitionerId` es null). Ícono
              reusado (Configuración) para no sumar uno nuevo al layout de todas las rutas. */}
          {ownPublicBooking?.myMp && (
            <a href={MY_MP_HREF} role="menuitem" style={itemStyle}>
              <IconSettings size={14} /> Mi Mercado Pago
            </a>
          )}
          <a href="/cuenta/seguridad" role="menuitem" style={itemStyle}>
            <IconCheck size={14} /> Seguridad de la cuenta
          </a>
          <form action="/api/auth/sign-out" method="post">
            <button
              type="submit"
              role="menuitem"
              style={{
                ...itemStyle,
                width: "100%",
                textAlign: "left",
                background: "transparent",
                border: "none",
                cursor: "pointer",
                color: "var(--danger-fg)",
              }}
            >
              <IconLogout size={14} /> Cerrar sesión
            </button>
          </form>
        </div>
      )}
    </div>
  );
}

const itemStyle: React.CSSProperties = {
  // R-MB-14: 44 px de área tocable (antes 40: 10 + 13 × ~1,5 + 10).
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
};
