/**
 * [PP-UI-PERFIL] `/portal/ajustes`: ruta vieja. GA SET-3P (corrida 7, C-SET23, D-SET-20): Ajustes se juntó con Perfil en
 * **«Mi cuenta»** (`/portal/perfil`). Avisos, App, Legales, «Domicilios quitados» y la Cuenta (cerrar sesión, cerrar
 * sesión en todos lados, «Eliminar mi cuenta») se mudaron tal cual, con las mismas islas y las mismas actions.
 *
 * La ruta queda para que nada se rompa: marcadores, la PWA instalada, los textos legales vigentes («abrí Ajustes») y
 * los links viejos de los mails. Redirige a la sección «Cuenta» (`hubSettings()` = `/portal/perfil#cuenta`), que es lo
 * que esas instrucciones buscan. Sin lecturas: con o sin sesión, el destino decide (Mi cuenta manda al ingreso con
 * `?next=` si no hay sesión; el `#cuenta` lo conserva el navegador).
 */
import { redirect } from "next/navigation";
import { hubSettings } from "@/lib/portal-paths";

export const dynamic = "force-dynamic";

export default function PortalLegacySettings(): never {
  redirect(hubSettings());
}
