"use client";

import type { CSSProperties } from "react";
import { IconBell, IconCal, IconCheck, IconHome, IconLogout, IconSettings, IconUsers } from "@/components/ui/icons";
import { PublicBookingSwitch, OWN_TURNERO_OFF_HINT } from "@/components/configuracion/panels/practitioners/public-booking-switch";
import { MY_AGENDA_HREF, SUPPORT_HELP_HREF } from "./shell-links";
import { preloadAppearance } from "./appearance-loader";
import { CHOOSE_TENANT_HREF } from "./tenant-switcher";
import { InstallEntry } from "./install-entry";
import { MY_MP_HREF, PUBLIC_PROFILE_HREF } from "./topbar-account-menu";
import { MY_PROFILE_HREF } from "./my-profile-href";
import { UserAvatar } from "./user-photo-context";

/**
 * [MB2-ZF1] (ZA-M1, «opción A» de los hallazgos 26/46/51) Panel del menú de cuenta (`TopbarAccountMenu`), en su propio
 * chunk: baja al abrir el menú (y antes, en un idle o al pasar el puntero / enfocar / tocar el avatar). El avatar y el
 * menú están en el first load de TODAS las rutas del equipo (barra superior, barra móvil y riel), pero el panel solo
 * existe abierto: con sus ítems, sus estilos inline, «Instalar la app» y el switch del turnero propio eran ~1,4 kB gz
 * en /agenda, que estaba en 179,8/180 (objetivo E10: ≤ 178,5).
 *
 * Por eso «Instalar la app» y el switch se importan directo acá (antes cada uno tenía su `import()` en el menú): el
 * panel entero ya baja aparte. El contenido, el orden y los destinos son los de antes (historia en
 * `topbar-account-menu.tsx`).
 */
export function AccountMenuPanel({
  name,
  brandName,
  onOpenAppearance,
  ownPublicBooking,
  canSwitch,
  showPublicProfile,
  setOpen,
}: {
  name: string;
  brandName: string;
  onOpenAppearance?: () => void;
  ownPublicBooking: { practitionerId: string; enabled: boolean; myMp?: boolean } | null;
  canSwitch: boolean;
  showPublicProfile: boolean;
  setOpen: (open: boolean) => void;
}) {
  return (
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
      {brandName && (
        <div data-active-tenant style={{ display: "flex", alignItems: "center", gap: 8, padding: "0 12px 10px", minWidth: 0 }}>
          <span
            title={brandName}
            style={{ fontSize: 13, fontWeight: 600, color: "var(--navy-900)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}
          >
            {brandName}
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
      {/* MB2-PWA (C-MB2-INSTALL): reabre la guía de instalación (se oculta sola en la app instalada). Cierra el menú
          antes, si no queda abierto detrás de la guía. */}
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
          <PublicBookingSwitch
            practitionerId={ownPublicBooking.practitionerId}
            name={name}
            enabled={ownPublicBooking.enabled}
            offHint={OWN_TURNERO_OFF_HINT}
          />
        </div>
      )}
      {canSwitch && (
        <a href={CHOOSE_TENANT_HREF} role="menuitem" style={itemStyle}>
          <IconHome size={14} /> Cambiar de consultorio
        </a>
      )}
      {/* CF6d (C-QF-PRF): la foto (y la matrícula si atiende) de TODO miembro, arriba de «Mi perfil público». Para quien
          no atiende es el único camino: no tiene «Mi agenda» y el Titular entra a Configuración por General. El ícono es
          su propio avatar (decorativo: el texto ya dice adónde va). El chrome no sabe si es una sesión de soporte: con
          ella, Configuración no tiene la pestaña y el link cae en la primera que ve (QF-PRF-D2). */}
      <a href={MY_PROFILE_HREF} role="menuitem" data-my-profile style={itemStyle}>
        <span aria-hidden="true" style={{ display: "inline-flex" }}>
          <UserAvatar name={name} size={18} />
        </span>
        Mi perfil
      </a>
      {showPublicProfile && (
        <a href={PUBLIC_PROFILE_HREF} role="menuitem" style={itemStyle}>
          <IconUsers size={14} /> Mi perfil público
        </a>
      )}
      {/* TP-3b: con ficha propia en el consultorio activo (soporte no tiene: su `practitionerId` es null). Ícono reusado
          (Configuración). */}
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
  );
}

const itemStyle: CSSProperties = {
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
