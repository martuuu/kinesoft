import type { ReactNode } from "react";
import { MarketingShell } from "@/components/marketing/shell";

/**
 * GA WEB-0 B (plan «GA» §5.2) · Grupo del sitio de la marca: `/funcionalidades[/<modulo>]`, `/precios`, `/seguridad` y
 * `/para/<tipo>`. La home (`app/page.tsx`) se queda en la raíz, fuera del grupo.
 *
 * Superficie pública (C-F3 / C-F7): server, sin `UIProviders`, framer, toast, modal ni drawer (lo vigila
 * `tests/unit/public-surface-imports.test.ts`). No lee cookies ni headers: todas las páginas son `force-static` y el 404
 * del grupo (`not-found.tsx`) es estático por lo mismo que el de la sede (el del root lee la cookie, DIR-Z-F1).
 * Es un shell de bundle (`SHELL_LAYOUTS` de `next.config.mjs`, lo exige `cf5-zf7-shell-chunks`).
 *
 * WEB-1: el marco es el shell real (`components/marketing/shell.tsx`): encabezado, menú del celular y pie del sistema de
 * LAB-4. Su única isla es la barra del encabezado; el contenido de cada página sigue siendo provisorio hasta WEB-2.
 */
export default function MarketingLayout({ children }: { children: ReactNode }) {
  return <MarketingShell surface="marketing">{children}</MarketingShell>;
}
