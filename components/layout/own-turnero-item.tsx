"use client";

/**
 * GA SET-2M (D-SET-8, Anexo A «Menús») · «Turnero online · Aparecés / No aparecés» de los dos menús de cuenta (el del
 * topbar, `topbar-account-menu-panel.tsx`, y el de la barra lateral del Inicio, `components/global/profile-menu.tsx`).
 *
 * Antes cada menú traía el INTERRUPTOR propio (`PublicBookingSwitch` + su action): un segundo hogar de la misma opción.
 * Desde SET-2 el hogar es «Mi agenda», sección Turnero (`mi-agenda#turnero`, C-SET6: `data-set-home="turnero.propio"`),
 * y acá queda el ESTADO con un enlace: un `role="menuitem"` que no cambia nada. Sin `Switch`, sin action y sin `import()`
 * diferido: el chunk del switch (MB2-DASH E10) se va de los dos menús.
 *
 * «Aparecés» solo si el consultorio tiene el turnero prendido (`turneroPublico`) Y la ficha propia lo tiene prendido:
 * con el del consultorio apagado nadie aparece, aunque lo propio esté en sí (antes el switch se veía deshabilitado con
 * «Primero el consultorio tiene que prender el turnero»). El motivo se ve en Mi agenda, donde se cambia.
 *
 * El href va literal (como `MY_AGENDA_HREF` de `shell-links.ts`): importar `lib/path-hints` metería el registro entero
 * en el first load de `/dashboard`. `[GA-SET-2M-2]` fija que sea `configTabHref("mi-agenda", "turnero")`.
 */
import type { CSSProperties } from "react";
import { IconEye } from "@/components/ui/icons";
import { Tag } from "@/components/ui/tag";
import { useTenantModules } from "./tenant-modules-context";

export const OWN_TURNERO_HREF = "/configuracion?tab=mi-agenda#turnero";

export const OWN_TURNERO_COPY = {
  label: "Turnero online",
  on: "Aparecés",
  off: "No aparecés",
} as const;

/** Pura (para el test): ¿la persona aparece hoy en el turnero online? */
export function ownTurneroAppears(tenantOpen: boolean, enabled: boolean): boolean {
  return tenantOpen && enabled;
}

export function OwnTurneroMenuItem({ enabled, style }: { enabled: boolean; style: CSSProperties }) {
  const appears = ownTurneroAppears(useTenantModules().has("turneroPublico"), enabled);
  return (
    <a href={OWN_TURNERO_HREF} role="menuitem" data-set-link="turnero.propio" data-own-turnero={appears ? "on" : "off"} style={style}>
      <IconEye size={14} /> {OWN_TURNERO_COPY.label}
      <span style={{ marginLeft: "auto", display: "inline-flex" }}>
        <Tag tone={appears ? "lime" : "soft"}>{appears ? OWN_TURNERO_COPY.on : OWN_TURNERO_COPY.off}</Tag>
      </span>
    </a>
  );
}
