/**
 * [PP-UI-PERFIL] Ajustes › App: «Instalar <app>» (D-PP-16: con un solo consultorio la app es la suya y se llama como
 * él; con 0 o 2+, la del hub con `BRAND_NAME`). Reusa la isla de UI-HUB (`HubInstallButton`: el botón y nada más; la
 * guía de MB2 baja con `import()` al tocar, dentro de `PortalSheet`). Con la app ya abierta desde el ícono la fila no
 * se muestra (CSS `display-mode: standalone`, sin parpadeo).
 */
import { HubInstallButton } from "@/components/portal/hub/install-button";
import { IconDownload } from "./icons";
import s from "./profile.module.css";
import list from "@/components/portal/ui/list.module.css";

export function InstallRow({ appName, title, sub }: { appName: string; title: string; sub: string }) {
  return (
    <li className={`${list.item} ${s.installOnly}`} data-install-row="">
      <div className={list.row} data-icon="brand">
        <span className={list.icon} aria-hidden="true">
          <IconDownload />
        </span>
        <span className={list.main}>
          <span className={list.rowTitle}>{title}</span>
          <span className={list.sub}>{sub}</span>
        </span>
        <HubInstallButton appName={appName} className={`${s.btn} ${s.btnSm} ${s.tinted}`} />
      </div>
    </li>
  );
}
