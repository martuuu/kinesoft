/**
 * [PP-UI-HUB] Entrada de página del hub sin framer (plan §33 §5.1: opacidad + 6 px, 160 ms; 0 con reduced motion).
 *
 * Por qué acá y no en `app/(portal)/portal/template.tsx`: Next monta un template POR SEGMENTO HIJO de su nivel y solo lo
 * vuelve a montar cuando ese segmento cambia. Puesto en `/portal`, el hijo es `(hub)` para Inicio, Consultorios, Perfil
 * y Ajustes (y `c` para todo el consultorio): cambiar de pestaña no lo re-montaba y la entrada nunca se veía; además
 * envolvía el marco entero (header y barra) y su `transform` animado descolocaba la barra `fixed` durante la entrada.
 * Acá el hijo es la pestaña (`""`, `consultorios`, `perfil`, `ajustes`): anima solo el contenido y la barra queda
 * quieta. El consultorio pone el suyo en `c/[slug]/template.tsx` (UI-CLI).
 */
import type { ReactNode } from "react";
import { PageEnter } from "@/components/portal/ui/page-enter";

export default function HubTemplate({ children }: { children: ReactNode }) {
  return <PageEnter>{children}</PageEnter>;
}
