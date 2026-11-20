/**
 * GA SIT-RB (corrida 6, W2b; `wip-20/ga-c6-design.md` §4.5, decisión 4 de GA y §2b del plan) · Base «Centrada»: una
 * sola pantalla con el logo, el nombre, la frase, «Sacar turno» e «Ingresar», y abajo la línea de dirección (la sede
 * principal) y el WhatsApp del consultorio (decisión del 20-nov: Base muestra la dirección en «Centrada»).
 * Prototipo: `brand-kit/prototipos/sit-0-sitio/base.html?v=1&info=1`.
 *
 * Server component, 0 JS (C-SIT6). Recibe SOLO el DTO ya recortado (C-SIT3): no vuelve a filtrar por nivel. Con el
 * turnero cerrado las piezas `BookCta`/`LoginCta` no pintan nada y tampoco va la ayuda «¿Ya tenés un turno?…»: un
 * texto que manda a un botón que no está confunde.
 *
 * `BaseLogo` y `BaseCtas` los usa también «Partida» (`base-split.tsx`): mismo logo, mismos botones.
 */
import { buttonClassName } from "@/components/ui/button";
import type { ClinicSite } from "@/lib/clinic-site-types";
import type { SiteDesignProps } from "../site-view";
import { ClinicMark } from "../parts/clinic-mark";
import { BookCta, LoginCta } from "../parts/site-ctas";
import { SiteFooter } from "../parts/site-footer";
import { SiteShell } from "../parts/site-shell";
import { SITE_COPY, SEDE_COPY, placeText, sedeChannels } from "../sede-copy";
import { SedeIcon } from "../sede-icons";
import s from "./base.module.css";

/**
 * Logo del consultorio o su monograma. `logoBoxed` (logo JPG, sin transparencia) = recuadro blanco con aire; un PNG va
 * suelto (`bare`). El nombre está al lado en la `h1`: el logo es decorativo (alt vacío).
 */
export function BaseLogo({ site, px }: { site: Pick<ClinicSite, "name" | "logoUrl" | "logoBoxed">; px: number }) {
  if (!site.logoUrl) {
    return (
      <span className={`${s.logo} ${s.tileWrap}`} data-base-logo="mono">
        <ClinicMark site={site} px={px} decorative className={s.tile} />
      </span>
    );
  }
  const boxed = site.logoBoxed;
  return (
    <span className={`${s.logo} ${boxed ? s.logoBox : s.logoBare}`} data-base-logo={boxed ? "boxed" : "bare"}>
      <ClinicMark site={site} px={px} decorative />
    </span>
  );
}

/** «Sacar turno» + «Ingresar» y la ayuda. Turnero cerrado = nada (ni la ayuda). */
export function BaseCtas({ site }: { site: Pick<ClinicSite, "bookingUrl" | "online" | "slug"> }) {
  if (!site.online.bookingOpen) return null;
  return (
    <>
      <div className={s.ctas}>
        <BookCta site={site} className={buttonClassName({ variant: "primary", size: "lg", className: s.btn })}>
          <SedeIcon id="cal" />
          {SEDE_COPY.book}
        </BookCta>
        <LoginCta site={site} className={buttonClassName({ variant: "ghost", size: "lg", className: `${s.btn} ${s.btnGhost}` })} />
      </div>
      <p className={s.help}>{SITE_COPY.loginHelp}</p>
    </>
  );
}

/** Dirección de la sede principal (la primera con calle o ciudad) y el WhatsApp del consultorio (si es un celular). */
function BaseInfo({ site }: { site: Pick<ClinicSite, "locations" | "contact"> }) {
  const primary = site.locations.find((l) => l.address || l.city) ?? null;
  const place = primary ? placeText(primary) : null;
  const chat = sedeChannels(site.contact).find((c) => c.id === "chat") ?? null;
  if (!place && !chat) return null;
  return (
    <p className={s.info} data-base-info="">
      {place && (
        <span>
          <SedeIcon id="pin" />
          {place}
        </span>
      )}
      {chat && (
        <a href={chat.href} target="_blank" rel="noopener noreferrer">
          <SedeIcon id="chat" />
          <span className="k-sr-only">{chat.label}: </span>
          {chat.display}
          <span className="k-sr-only"> {SEDE_COPY.newTab}</span>
        </a>
      )}
    </p>
  );
}

const ARC_RADII = [150, 260, 370, 480];

export function BaseCentered({ site }: SiteDesignProps) {
  return (
    <SiteShell site={site} design="base-centrada" className={s.shell}>
      <main id="main" tabIndex={-1} className={`${s.main} ${s.centered}`}>
        <svg className={s.arcs} viewBox="0 0 1000 1000" aria-hidden="true" focusable="false">
          {ARC_RADII.map((r) => (
            <circle key={r} cx="500" cy="500" r={r} />
          ))}
        </svg>
        <div className={s.centeredIn}>
          <BaseLogo site={site} px={104} />
          <h1 className={s.h1}>{site.name}</h1>
          {site.tagline && <p className={s.tag}>{site.tagline}</p>}
          <BaseCtas site={site} />
          <BaseInfo site={site} />
        </div>
      </main>
      <SiteFooter site={site} className={s.foot} innerClassName={s.footCenter} />
    </SiteShell>
  );
}
