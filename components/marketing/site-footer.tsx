import Link from "next/link";
import { KineLogo } from "@/components/ui/kine-logo";
import { BRAND_NAME } from "@/lib/brand";
import { LEGAL_ENTITY, PRIVACY_PATH, TERMS_PATH } from "@/lib/legal";
import { LEGAL_REQUEST_HREF, LEGAL_REQUEST_LABEL, LEGAL_REQUEST_TOPICS } from "@/lib/support-ticket-sources";
import {
  AYUDA_PATH,
  CONDICIONES_PATH,
  CONSULTORIOS_PATH,
  FUNCIONALIDADES_PATH,
  PRECIOS_PATH,
  SEGURIDAD_PATH,
  segmentRoutes,
  type MarketingPath,
} from "@/lib/marketing/routes";
import type { ShellNavItem } from "./mobile-nav";
import { directoryNavItems, isNavLive, navItem } from "./site-header";
import s from "./site-footer.module.css";

/**
 * GA WEB-1 «Shell» (plan «GA» §5.2) · Pie del sitio de la marca. Diseño aprobado: `brand-kit/prototipos/lab-4-sistema`
 * (`_fuente/parts.mjs` `footer`, `_fuente/kit.css` `.ft`): Navy, la marca a la izquierda y cuatro columnas.
 *
 * Server component sin estado. Todos los links salen del registro (`lib/marketing/routes.ts`): el rótulo es su `label`
 * (o su `title` donde el diseño usa el nombre largo: «Centro de ayuda»). Repite todo lo del menú: sin JS el botón del
 * menú del celular no abre, y acá queda a mano.
 *
 * Lo que el prototipo dibuja y acá NO va todavía (eran marcadores «pendientes a completar», no diseño; ver handoffs):
 *   - «Sitio web» (columna «Para tu consultorio»): no hay ruta registrada; la oferta vive en `/precios` (WEB-2).
 *   - La leyenda de la Res. 446/2025 que dibuja el prototipo: la revisa el abogado (`.docs/LEGALES-ABOGADO.md`, A21).
 * GA WA2 LEGC-K (decisión 7 de Martin, 24-nov): `/condiciones` entra en «Legales», y «Botón de arrepentimiento» y
 * «Darme de baja» van en la base, a la vista en toda página del sitio (no metidos en una columna). Llevan a
 * `/contacto?motivo=arrepentimiento|baja`, que abre el pedido como ticket con su tema y le muestra el número de pedido.
 *   - Razón social, CUIT y domicilio: salen de `LEGAL_ENTITY` y solo si están cargados (hoy `null`: nunca un dato
 *     inventado ni un «CUIT: null»).
 *   - El dominio a la derecha de la base: el de prod sale de una variable de entorno (`siteOrigin()`), y en local o en
 *     un preview mostraría otro host. La base queda con el © solo.
 * Datos de contacto: solo el horario aprobado por Martin (lunes a viernes de 8 a 17). Sin teléfono ni mail.
 *
 * `prefetch={false}` en los links: son una docena y entran todos juntos al viewport; los del encabezado ya precargan
 * las páginas principales. La navegación sigue siendo blanda.
 */

type Column = { title: string; items: readonly ShellNavItem[] };

const live = (paths: readonly MarketingPath[]): MarketingPath[] => paths.filter(isNavLive);

export function footerColumns(): Column[] {
  return [
    {
      title: "Producto",
      // DIR-3a: «Buscá un profesional» solo con `DIRECTORY_MODE=public` (`directoryNavItems`, ver site-header.tsx).
      items: [
        ...live([FUNCIONALIDADES_PATH, PRECIOS_PATH, SEGURIDAD_PATH, CONSULTORIOS_PATH]).map((p) => navItem(p)),
        ...directoryNavItems(),
      ],
    },
    {
      // El prototipo tenía dos segmentos; el mapa del SEO (§5.7) quedó en cinco: van los del registro, en su orden.
      title: "Para tu consultorio",
      items: segmentRoutes().map((r) => ({ href: r.path, label: r.label })),
    },
    {
      title: "Ayuda",
      // «Centro de ayuda» es el `title` de `/ayuda`: bajo el título «Ayuda», el rótulo corto se repetía.
      items: [navItem(AYUDA_PATH, "title"), navItem("/contacto"), navItem("/login")],
    },
    {
      title: "Legales",
      items: [navItem(TERMS_PATH), navItem(PRIVACY_PATH), navItem(CONDICIONES_PATH)],
    },
  ];
}

/** «Razón social · CUIT … · domicilio», con lo que esté cargado; `null` si no hay nada. */
function legalEntityLine(): string | null {
  const parts = [LEGAL_ENTITY.name, LEGAL_ENTITY.cuit ? `CUIT ${LEGAL_ENTITY.cuit}` : null, LEGAL_ENTITY.address].filter(
    (p): p is string => Boolean(p)
  );
  return parts.length > 0 ? parts.join(" · ") : null;
}

export function SiteFooter() {
  const entity = legalEntityLine();
  return (
    <footer className={s.footer}>
      <div className={s.wrap}>
        <div className={s.top}>
          <div className={s.brand}>
            <Link href="/" className={s.logo} aria-label={`${BRAND_NAME}, inicio`}>
              <KineLogo size={30} light />
            </Link>
            <p>Software de gestión para consultorios de salud. Agenda, turnos online, historia clínica, cobros y caja.</p>
            <p>Soporte de lunes a viernes, de 8 a 17.</p>
          </div>
          <nav className={s.cols} aria-label="Pie de página">
            {footerColumns().map((col, i) => (
              <div key={col.title}>
                <h2 className={s.colTitle} id={`mk-ft-${i}`}>
                  {col.title}
                </h2>
                <ul role="list" aria-labelledby={`mk-ft-${i}`}>
                  {col.items.map((it) => (
                    <li key={it.href}>
                      {it.href === "/login" ? (
                        // `<a>` plano: §5.8 barrera 4, salir del embudo hacia la app es navegación dura.
                        <a href={it.href}>{it.label}</a>
                      ) : (
                        <Link href={it.href} prefetch={false}>
                          {it.label}
                        </Link>
                      )}
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </nav>
        </div>
        <div className={s.legal}>
          <span>
            © 2026 {BRAND_NAME}
            {entity ? ` · ${entity}` : null}
          </span>
          {/* Un `<div>` y no un `<nav>`: son dos links sueltos, y el shell tiene sus tres landmarks con nombre ([GA-WEB-1S-7]). */}
          <div className={s.requests}>
            {LEGAL_REQUEST_TOPICS.map((t) => (
              <Link key={t} href={LEGAL_REQUEST_HREF[t]} prefetch={false} className={s.request}>
                {LEGAL_REQUEST_LABEL[t]}
              </Link>
            ))}
          </div>
        </div>
      </div>
    </footer>
  );
}
