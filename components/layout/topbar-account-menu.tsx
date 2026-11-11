"use client";

import { useEffect, useRef, useState } from "react";
import { useTenantChoice } from "./tenant-switcher";
import { useTenantBrand } from "./tenant-brand-context";
import { UserAvatar } from "./user-photo-context";
import type { TenantOption } from "@/lib/tenant-choice";

/**
 * [MB2-ZF1] (ZA-M1, «opción A» de los hallazgos 26/46/51) El panel del menú baja aparte
 * (`topbar-account-menu-panel.tsx`): este componente está en el first load de todas las rutas del equipo y el panel solo
 * existe abierto. Se pide en un idle después de montar y al pasar el puntero / enfocar / tocar el avatar; cargado, se
 * dibuja directo (sin `React.lazy`, que suspendería un tick). Si se abre antes de que llegue (red lenta), aparece al
 * llegar. Reemplaza los dos `import()` de antes («Instalar la app» de MB2-PWA y el switch del turnero de CF2-ZF4): el
 * panel los trae adentro.
 */
type PanelModule = typeof import("./topbar-account-menu-panel");
let panelModule: PanelModule | undefined;
let panelLoad: Promise<PanelModule> | undefined;
/** Exportada para los render tests (`renderToStaticMarkup` no corre effects: el test la espera antes de dibujar). */
export function loadAccountPanel() {
  panelLoad ??= import("./topbar-account-menu-panel").then(
    (m) => (panelModule = m),
    (err) => {
      panelLoad = undefined; // se reintenta en la próxima apertura
      throw err;
    }
  );
  return panelLoad;
}
/** [CF2-ZF4] El switch del turnero propio viene con el panel: esperarlo es esperar el panel (lo usan los tests). */
export const loadSwitch = loadAccountPanel;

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
  const [, setPanelReady] = useState(Boolean(panelModule));
  const preloadPanel = () => void loadAccountPanel().catch(() => {});

  // El panel: en un idle, y sí o sí al abrir (ver `loadAccountPanel`).
  useEffect(() => {
    if (panelModule) return;
    let alive = true;
    const go = () =>
      void loadAccountPanel().then(
        () => alive && setPanelReady(true),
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

  const Panel = panelModule?.AccountMenuPanel;
  return (
    <div ref={wrapRef} style={{ position: "relative" }}>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        onPointerEnter={preloadPanel}
        onPointerDown={preloadPanel}
        onFocus={preloadPanel}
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

      {open && Panel && (
        <Panel
          name={name}
          brandName={brand.name}
          onOpenAppearance={onOpenAppearance}
          ownPublicBooking={ownPublicBooking}
          canSwitch={canSwitch}
          showPublicProfile={showPublicProfile}
          setOpen={setOpen}
        />
      )}
    </div>
  );
}
