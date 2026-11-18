import type { ReactNode } from "react";
import { LegalShell } from "@/components/legal/legal-document";

/**
 * [LG-P] Grupo de los legales (`/terminos`, `/privacidad` y, desde CF6c, `/privacidad/confirmar`). Superficie pública
 * (C-F7): sin `UIProviders`, framer, toast, modal ni drawer (lo vigila `tests/unit/public-surface-imports.test.ts`).
 * El layout no lee cookies ni headers y se sirve igual con o sin sesión. `/terminos` y `/privacidad` son
 * `force-static`; CF6c SUP-PUB (P0C-13): `/privacidad/confirmar` (el link de confirmación de la supresión, C-SUP2) es
 * dinámica porque lee `searchParams` (`?r=&t=`), no escribe en el GET y su action solo lee la IP para el cupo. CF6c
 * LEG-PUB (C-LEG2): `/terminos/proxima` y `/privacidad/proxima`, `force-static`, noindex y 404 salvo `announced`.
 */
export default function LegalLayout({ children }: { children: ReactNode }) {
  return <LegalShell>{children}</LegalShell>;
}
