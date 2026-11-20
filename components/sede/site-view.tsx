/**
 * GA SIT-R0 (corrida 6, `wip-20/ga-c6-design.md` §4.5; SIT-D §4.1) · el despachador de la sede `/<slug>`: elige el
 * diseño EN EL SERVER a partir del DTO cerrado (`ClinicSite`). Lo usan la página y, cuando vuelva la vista previa con
 * link (diferida por el recorte del 21-nov), también ella: C-SIT5, un solo render.
 *
 *   tier base  ─▶ «Centrada» (`base/base-centered.tsx`) | «Partida» (`base/base-split.tsx`)        ← SIT-RB
 *   tier sitio ─▶ template «clasica» ─▶ `sede-page.tsx` (el de hoy, congelado: C-SIT14)
 *                 template «precisa» ─▶ `sitio/precisa/precisa-site.tsx`                         ← SIT-RP
 *                 «calida» / «editorial» ─▶ «Precisa» (recorte del 21-nov: es el único estilo construido; el
 *                   builder ya los mapea con `siteTemplateView`, esto cubre un DTO armado a mano)
 *                 sin template ─▶ Base (no hay con qué pintar un Sitio; `[GA-SIT-R02]`)
 *
 * Contrato de props para W2b (`SiteDesignProps`): cada diseño recibe SOLO `{ site }`, el DTO ya recortado (C-SIT3: lo
 * que el nivel o un interruptor no muestran no viaja; un diseño no vuelve a filtrar por nivel). Server components, sin
 * cookies, headers ni query (C-SIT6); sin framer, toast, modal ni drawer (`public-surface-imports`); la única isla es
 * `sitio/sitio-live.tsx`. Piezas comunes en `parts/` (logo, botones de turno, horarios, sedes, coberturas, contacto,
 * pie, contenedor con paleta y skip link, «Sacar turno» fijo del celular) y copy/armado puro en `sede-copy.ts`.
 *
 * CSS (SIT-D §4.5, R-14): en el App Router de Next 14 el CSS de los módulos importados por la ruta viaja en la hoja de
 * `/[slug]` aunque se pinte un solo diseño (lo midió SIT-R0: ver el informe de la sesión). Por eso lo común va en
 * `parts/parts.module.css` y el tope de la hoja es un ratchet de 25 kB gz.
 */
import type { ClinicSite } from "@/lib/clinic-site-types";
import { BaseCentered } from "./base/base-centered";
import { BaseSplit } from "./base/base-split";
import { SedePage } from "./sede-page";
import { PrecisaSite } from "./sitio/precisa/precisa-site";

/** Lo que recibe cada diseño de Base y del Sitio (W2b). Es el DTO entero: un diseño no lee nada más. */
export type SiteDesignProps = { site: ClinicSite };

export type SiteViewProps = { site: ClinicSite };

export type SiteDesign = "base-centrada" | "base-partida" | "clasica" | "precisa";

/** Matriz pura nivel × variante × estilo → diseño. El nivel manda: un DTO de Base nunca se pinta como Sitio. */
export function siteDesignOf(site: Pick<ClinicSite, "tier" | "baseLayout" | "template">): SiteDesign {
  const base: SiteDesign = site.baseLayout === "centrada" ? "base-centrada" : "base-partida";
  if (site.tier !== "sitio" || site.template === null) return base;
  return site.template === "clasica" ? "clasica" : "precisa";
}

const DESIGNS: Record<SiteDesign, (p: SiteDesignProps) => JSX.Element> = {
  "base-centrada": BaseCentered,
  "base-partida": BaseSplit,
  clasica: SedePage,
  precisa: PrecisaSite,
};

export function SiteView({ site }: SiteViewProps) {
  const Design = DESIGNS[siteDesignOf(site)];
  return <Design site={site} />;
}
