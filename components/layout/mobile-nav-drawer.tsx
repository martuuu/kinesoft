"use client";

/**
 * «Más» del celular (PF1.0-a, MB-0c; MB2-NAV, C-MB2-NAV y D-MB2-9): hoja inferior (`Drawer side="bottom"`, PRIM) con
 * filas `.k-sheet-row` en grupos `.k-sheet-group`, como el prototipo aprobado (`design_source/mb2/shared.js`,
 * `moreSheet`):
 *   0. quién y dónde: nombre, rol y consultorio activo (solo con `userName`);
 *   1. secciones: lo que NO está en la barra (`moreNavFor`) + Plataforma para el superadmin;
 *   2. ajustes: Configuración, Apariencia, «Instalar la app» (`InstallEntry`, PWA) y Ayuda y soporte; GA SET-2M
 *      (D-SET-12): Apariencia es el único hogar de la paleta y de la vista semanal, y su bajada lo dice;
 *   3. cuenta: Cambiar de consultorio (2+), Mi perfil (CF6d), Mi perfil público y Cerrar sesión.
 *
 * Por qué una hoja y no el Drawer lateral con el `SidebarBody` de antes: con la barra abajo, la mitad del nav repetía
 * destinos que ya estaban a un toque, y el Drawer de 300 px mandaba «Cerrar sesión» al fondo de una columna angosta;
 * la hoja deja todo al alcance del pulgar (filas de 52) y deja ver de dónde se vino.
 *
 * Lo abre «Más» de la barra inferior (`bottom-nav.tsx`) con `next/dynamic` recién al primer toque: en escritorio nunca
 * se baja (C-PF2). Al cerrarse, el Drawer devuelve el foco a «Más».
 *
 * DIR-3d (C-DIR9) / HD-9: «Mi perfil público» solo para quien atiende (`showsPublicProfileEntry`; acá «atiende en el
 * activo» = `clinical.read` en sus caps, que soporte nunca tiene) y con el directorio prendido. `<a>` y no `next/link`
 * en `/cuenta/*` y `/elegir-consultorio`: están fuera de `(app)` (navegación dura, como el menú de cuenta).
 */
import Link from "next/link";
import { useMemo, type ComponentType, type ReactNode } from "react";
import { usePathname, useSearchParams } from "next/navigation";
import { Drawer } from "@/components/ui/drawer";
import type { Capability } from "@/lib/capabilities";
import { moreNavFor, navFor, type NavItem } from "@/lib/nav";
import { tenantOptionRoleLabel } from "@/lib/co-owner-types";
import {
  IconBookmark,
  IconBuilding,
  IconChevR,
  IconHelp,
  IconLogout,
  IconPalette,
  IconSettings,
  IconUsers,
} from "@/components/ui/icons";
import { InstallEntry } from "./install-entry";
import { CONFIG_HREF, NAV_ICONS, PLATFORM_HREF, activeNavHref, useCapSet, useOnlinePayments } from "./sidebar";
import { SUPPORT_HELP_HREF } from "./shell-links";
import { PUBLIC_PROFILE_HREF, showsPublicProfileEntry } from "./topbar-account-menu";
import { MY_PROFILE_HREF } from "./my-profile-href";
import { CHOOSE_TENANT_HREF, useTenantChoice } from "./tenant-switcher";
import { useTenantBrand } from "./tenant-brand-context";
import { UserAvatar } from "./user-photo-context";
import { useTenantModules } from "./tenant-modules-context";
import styles from "./bottom-nav.module.css";

type IconC = ComponentType<{ size?: number }>;

/**
 * Contenido de una fila: ícono en caja de 36, texto (con bajada opcional) y chevron (prototipo `.row`). `glyph` (CF6d)
 * reemplaza al ícono por otro nodo: «Mi perfil» lleva el avatar propio.
 */
function RowBody({
  Icon,
  glyph,
  label,
  sub,
  end,
  chevron = true,
}: {
  Icon?: IconC;
  glyph?: ReactNode;
  label: string;
  sub?: string;
  end?: ReactNode;
  chevron?: boolean;
}) {
  return (
    <>
      <span className={styles.rowIco} aria-hidden="true">
        {glyph ?? (Icon ? <Icon size={19} /> : null)}
      </span>
      <span className={styles.rowTxt}>
        {label}
        {sub && <span className={styles.rowSub}>{sub}</span>}
      </span>
      {(end || chevron) && (
        <span className={styles.rowEnd} aria-hidden="true">
          {end}
          {chevron && <IconChevR size={18} />}
        </span>
      )}
    </>
  );
}

export function MobileNavDrawer({
  open,
  onClose,
  isPlatformAdmin,
  caps,
  onOpenAppearance,
  userName,
  sections: sectionsOverride,
}: {
  open: boolean;
  onClose: () => void;
  isPlatformAdmin: boolean;
  caps: readonly Capability[];
  onOpenAppearance?: () => void;
  /** Encabezado «quién y dónde» (`actor.practitionerName`, ya sin email). Sin él, la hoja arranca en las secciones. */
  userName?: string;
  /**
   * [MB2-ZF1] (ZB-A1) Secciones a listar en lugar de `moreNavFor` (lo que no está en la barra inferior). La pasa el riel
   * de tablet con lo que no le entró por alto: es la misma hoja, con otras secciones.
   */
  sections?: readonly NavItem[];
}) {
  const pathname = usePathname();
  const search = useSearchParams();
  const { list: modules } = useTenantModules();
  const capSet = useCapSet(caps);
  const onlinePayments = useOnlinePayments();
  const { canSwitch, options, active: activeTenant, publicProfile } = useTenantChoice();
  const brand = useTenantBrand();
  const sections = useMemo(
    () => sectionsOverride ?? moreNavFor(modules, capSet, { onlinePayments }),
    [sectionsOverride, modules, capSet, onlinePayments]
  );
  // Configuración (todo miembro desde CF4-NAV, `memberOnly`): el mismo filtro del nav, sin repetir la regla acá.
  const hasConfig = useMemo(
    () => navFor(modules, capSet, { onlinePayments }).some((it) => it.href === CONFIG_HREF),
    [modules, capSet, onlinePayments]
  );
  const current = activeNavHref(
    [...sections.map((it) => it.href), CONFIG_HREF, ...(isPlatformAdmin ? [PLATFORM_HREF] : [])],
    pathname,
    search
  );
  // HD-9: con el directorio apagado no se ofrece (la página da 404).
  const showPublicProfile = publicProfile && showsPublicProfileEntry(caps.includes("clinical.read"), options);
  const tenantName = brand.name || activeTenant?.name || "";
  const role = activeTenant ? tenantOptionRoleLabel(activeTenant) : "";
  const where = [role, tenantName].filter(Boolean).join(" · ");
  const rowClass = (on: boolean) => (on ? `k-sheet-row ${styles.rowOn}` : "k-sheet-row");

  return (
    <Drawer open={open} onClose={onClose} title="Más" side="bottom">
      {userName && (
        <div className={styles.sheetMe}>
          <UserAvatar name={userName} size={44} />
          <span className={styles.rowTxt}>
            <b>{userName}</b>
            {where && <span className={styles.rowSub}>{where}</span>}
          </span>
        </div>
      )}

      {(sections.length > 0 || isPlatformAdmin) && (
        <nav aria-label="Secciones" className="k-sheet-group">
          {sections.map((it) => {
            const on = current === it.href;
            return (
              <Link
                key={it.href}
                href={it.href}
                aria-current={on ? "page" : undefined}
                className={rowClass(on)}
                onClick={onClose}
              >
                <RowBody Icon={NAV_ICONS[it.icon]} label={it.label} />
              </Link>
            );
          })}
          {isPlatformAdmin && (
            <Link
              href={PLATFORM_HREF}
              aria-current={current === PLATFORM_HREF ? "page" : undefined}
              className={rowClass(current === PLATFORM_HREF)}
              onClick={onClose}
            >
              <RowBody Icon={IconBookmark} label="Plataforma" />
            </Link>
          )}
        </nav>
      )}

      <div className="k-sheet-group">
        {hasConfig && (
          <Link
            href={CONFIG_HREF}
            aria-current={current === CONFIG_HREF ? "page" : undefined}
            className={rowClass(current === CONFIG_HREF)}
            onClick={onClose}
          >
            <RowBody Icon={IconSettings} label="Configuración" />
          </Link>
        )}
        {onOpenAppearance && (
          <button
            type="button"
            className="k-sheet-row"
            onClick={() => {
              // Apariencia es su propio panel (hoja en el celular): con «Más» abierta quedaría debajo de su fondo.
              onClose();
              onOpenAppearance();
            }}
          >
            <RowBody Icon={IconPalette} label="Apariencia" sub="Colores, vista semanal, barra inferior y diseño" />
          </button>
        )}
        {/* «Instalar la app» (C-MB2-INSTALL): la fila la dibuja PWA (no aparece si ya está instalada). El clic cierra
            «Más» después de que la fila abra la guía: dos hojas apiladas tapaban la guía con el fondo de esta. */}
        <div className={styles.contents} onClick={onClose}>
          <InstallEntry variant="more" />
        </div>
        {/* Soporte es de cualquier miembro (PL-F1b), como en el menú de cuenta. */}
        <Link href={SUPPORT_HELP_HREF} className="k-sheet-row" onClick={onClose}>
          <RowBody Icon={IconHelp} label="Ayuda y soporte" />
        </Link>
      </div>

      <div className="k-sheet-group">
        {canSwitch && (
          <a href={CHOOSE_TENANT_HREF} className="k-sheet-row">
            <RowBody
              Icon={IconBuilding}
              label="Cambiar de consultorio"
              end={<span className={styles.rowCount}>{options.length}</span>}
            />
          </a>
        )}
        {/* CF6d (C-QF-PRF): la foto (y la matrícula si atiende) de todo miembro, arriba de «Mi perfil público». En la PWA
            «Mi agenda» queda lejos y quien no atiende no la tiene: sin esto no había forma de llegar a subir la foto.
            Mismo gate que «Configuración» (`memberOnly`). `<a>` y no `next/link`, a propósito: desde `/configuracion` en otra
            pestaña, la navegación suave cambia la URL pero `ConfiguracionClient` conserva su estado (la pestaña inicial
            sale de un `useState` con inicializador) y la pantalla no cambiaba (QF-PRF-H1). El ícono es el avatar propio
            (la caja del ícono ya es `aria-hidden`). */}
        {hasConfig && (
          <a href={MY_PROFILE_HREF} className="k-sheet-row" data-my-profile onClick={onClose}>
            <RowBody glyph={<UserAvatar name={userName ?? ""} size={22} />} label="Mi perfil" />
          </a>
        )}
        {showPublicProfile && (
          <a href={PUBLIC_PROFILE_HREF} className="k-sheet-row" onClick={onClose}>
            <RowBody Icon={IconUsers} label="Mi perfil público" />
          </a>
        )}
        <form action="/api/auth/sign-out" method="post" className={styles.contents}>
          <button type="submit" className={`k-sheet-row ${styles.rowDanger}`}>
            <RowBody Icon={IconLogout} label="Cerrar sesión" chevron={false} />
          </button>
        </form>
      </div>
    </Drawer>
  );
}
