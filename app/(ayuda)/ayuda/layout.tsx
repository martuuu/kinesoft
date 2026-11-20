import type { ReactNode } from "react";
import { GaMount } from "@/components/analytics/ga-mount";
import { MarketingShell } from "@/components/marketing/shell";

/**
 * GA WEB-0 B (plan «GA» §5.2 y §6.2) · Grupo de la ayuda (`/ayuda` y, con el bloque AYU, sus artículos). El layout vive en
 * `app/(ayuda)/ayuda/` (no en el grupo) para que la ayuda tenga su marco y su 404 sin envolver otra ruta de primer nivel;
 * por eso la entrada de `SHELL_LAYOUTS` (`next.config.mjs`) es `"(ayuda)/ayuda"`.
 *
 * Superficie pública (C-F3 / C-F7): server, sin `UIProviders`, framer, toast, modal ni drawer (lo vigila
 * `tests/unit/public-surface-imports.test.ts`). No lee cookies ni headers: las páginas son `force-static` y el 404 es
 * estático (DIR-Z-F1).
 *
 * WEB-1: el marco es el shell del sitio de la marca (`components/marketing/shell.tsx`: encabezado, menú del celular y
 * pie), con `surface="ayuda"`. Si la ayuda «Guiada» necesita algo propio adentro (buscador, índice), lo define AYU.
 *
 * GA4-MNT (plan «GA» §5.8, corrida 5): `GaMount` va acá, fuera del shell y después de él (el banner de consentimiento
 * es fijo abajo y el script en línea tiene que encontrarlo ya parseado). Server, sin JS de React; sin
 * `NEXT_PUBLIC_GA_ID` no renderiza nada, así que la página estática sale idéntica con GA4 apagado. Nunca en el root
 * ni en la app: `[GA-GA4-MNT2]` fija dónde se monta.
 */
export default function AyudaLayout({ children }: { children: ReactNode }) {
  return (
    <>
      <MarketingShell surface="ayuda">{children}</MarketingShell>
      <GaMount />
    </>
  );
}
