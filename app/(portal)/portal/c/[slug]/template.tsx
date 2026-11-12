import type { ReactNode } from "react";
import { PageEnter } from "@/components/portal/ui/page-enter";

/**
 * [PP-UI-CLI] Entrada de cada pantalla del consultorio (§5.1: opacidad + 6 px, 160 ms, CSS puro; 0 con reduced motion).
 * Es `template` y no parte del layout: el template se vuelve a montar en cada navegación y el layout no, así la marca
 * y la barra no parpadean y solo entra el contenido.
 */
export default function ClinicTemplate({ children }: { children: ReactNode }) {
  return <PageEnter>{children}</PageEnter>;
}
