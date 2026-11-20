import "server-only";
import { Fragment, type ReactNode } from "react";
import { gaAttrs, type GaCta } from "@/lib/analytics/events";
import { PRECIOS_PATH } from "@/lib/marketing/routes";
import { RISE_DOT, rise, riseLine, rv } from "@/components/marketing/motion";
import { SIGNUP_CTA } from "@/components/marketing/site-header";
import { HEADER_ON_CLARO } from "@/components/marketing/shell";
import { ArrowIcon, cx } from "@/components/marketing/kit/parts";
import { Pattern, PatternClip } from "@/components/marketing/kit/patterns";
import s from "./kit.module.css";

/**
 * GA WEB-2 SEG (plan «GA» §5.2) · Piezas comunes de `/para/<tipo>` y `/seguridad`: sección con su fondo, titular por
 * renglones, botones con su medición, encabezado de página y cierre. Diseño aprobado: `brand-kit/prototipos/
 * lab-4-sistema/landing-paginas.html` («Encabezado de página» y «Cierre común»).
 *
 * Superficie pública (C-F3 / C-F7): componentes de servidor, sin estado, sin `next/link` (anclas planas, como el resto
 * del contenido del grupo) y sin JS propio. El movimiento son las props de `components/marketing/motion.ts`; la
 * medición, atributos `data-ga-*` de la taxonomía cerrada (`lib/analytics/events.ts`).
 *
 * CTA (brief de la corrida 5): el principal es «Creá tu cuenta» → `/signup`, sin prometer días de prueba hasta BIL
 * (`SIGNUP_CTA` del encabezado, [GA-4B-ZF-5]); el secundario, «Ver precios» → `/precios`.
 */

// GA WEB-Z (INT-5): `cx` vive en `components/marketing/kit/parts.tsx`; se reexporta para las páginas de segmentos y
// de seguridad.
export { cx };

/** Los cuatro fondos de marca que usan estas páginas (el lima queda para el bloque de la oferta, en la home y precios). */
export type Tone = "sky" | "navy" | "claro" | "app";

/** Clases de texto del kit, para los módulos de cada página. */
export const kit = s;

/**
 * Una banda de la página, de lado a lado, con su fondo y la columna de 1440. Con `labelledBy` es una región con nombre
 * (`<section>`); sin él, un `<div>`: una sección sin nombre no le sirve al lector de pantalla. `tight` = va pegada a un
 * encabezado del mismo fondo. No recibe `className`: una clase de otro módulo que pise su relleno dependería del orden
 * en que el bundler emite los CSS ([GA-WEB-1A-12]).
 */
export function Section({
  tone,
  tight = false,
  children,
  labelledBy,
}: {
  tone: Tone;
  tight?: boolean;
  labelledBy?: string;
  children: ReactNode;
}) {
  const Tag = labelledBy ? "section" : "div";
  return (
    <Tag className={cx(s.section, s[tone], tight && s.tight)} aria-labelledby={labelledBy}>
      <div className={s.wrap}>{children}</div>
    </Tag>
  );
}

/** Rótulo chico en mono con el punto del logo adelante. */
export function Kicker({ children, className }: { children: ReactNode; className?: string }) {
  return <p className={cx(s.mono, s.kick, className)}>{children}</p>;
}

/** El punto del logo como punto final de un titular (decorativo: el lector no lo anuncia). */
export function Fin({ className }: { className?: string }) {
  return <i className={cx(s.fin, className)} aria-hidden="true" />;
}

/**
 * Titular por renglones: suben por máscara de a uno y el último lleva el punto. `now` = primera pantalla (entra al
 * montar, sin esperar a la isla). El espacio entre renglones es real, así el texto accesible y el que se copia leen la
 * frase entera.
 */
export function Headline({
  as: Tag,
  lines,
  className,
  id,
  now = false,
}: {
  as: "h1" | "h2";
  lines: readonly string[];
  className?: string;
  id?: string;
  now?: boolean;
}) {
  return (
    <Tag id={id} {...rise({ now, className })}>
      {lines.map((line, i) => (
        <Fragment key={line}>
          <span {...riseLine(i)}>
            <span>
              {line}
              {i === lines.length - 1 ? <Fin className={RISE_DOT} /> : null}
            </span>
          </span>
          {i < lines.length - 1 ? " " : null}
        </Fragment>
      ))}
    </Tag>
  );
}


/** Botón principal: píldora con la flecha. `location` es el token de GA4 que dice dónde está (`hero`, `cierre`…). */
export function CtaButton({ href, cta, location, children }: { href: string; cta: GaCta; location: string; children: ReactNode }) {
  return (
    <a className={s.btn} href={href} {...gaAttrs("cta_click", { cta, location })}>
      {children}
      <span className={s.btnArrow}>
        <ArrowIcon />
      </span>
    </a>
  );
}

/** Botón secundario: contorno. */
export function GhostButton({ href, cta, location, children }: { href: string; cta: GaCta; location: string; children: ReactNode }) {
  return (
    <a className={s.btnGhost} href={href} {...gaAttrs("cta_click", { cta, location })}>
      {children}
    </a>
  );
}

/** El par de siempre: «Creá tu cuenta» y «Ver precios». `now` = primera pantalla (entra al montar). */
export function SignupCtas({ location, now = false, i }: { location: string; now?: boolean; i?: number }) {
  return (
    <div {...rv({ now, i, className: s.ctas })}>
      <CtaButton href={SIGNUP_CTA.href} cta="probar_gratis" location={location}>
        {SIGNUP_CTA.label}
      </CtaButton>
      <GhostButton href={PRECIOS_PATH} cta="ver_precios" location={location}>
        Ver precios
      </GhostButton>
    </div>
  );
}

/**
 * Encabezado de página: fondo, patrón, rótulo, `<h1>` y bajada. Va en la primera pantalla, así que todo entra al
 * montar (`now`). Sobre el fondo App avisa al shell que el encabezado del sitio va en tinta oscura.
 */
export function PageHero({
  tone,
  pattern,
  kicker,
  headline,
  long = false,
  lead,
  children,
}: {
  tone: Exclude<Tone, "claro">;
  pattern: ReactNode;
  kicker: string;
  headline: readonly string[];
  /** Titular de tres renglones largos: baja un punto el cuerpo. */
  long?: boolean;
  lead: string;
  children?: ReactNode;
}) {
  return (
    <div className={cx(s.hero, s[tone])} {...(tone === "app" ? HEADER_ON_CLARO : {})}>
      <PatternClip tone={tone}>{pattern}</PatternClip>
      <div className={s.heroIn}>
        <Kicker>{kicker}</Kicker>
        <Headline as="h1" lines={headline} now className={cx(s.d1, long && s.d1Long)} />
        <p {...rv({ now: true, i: 3, className: s.lead })}>{lead}</p>
        {children}
      </div>
    </div>
  );
}

/**
 * Sello C con la baldosa en degradé, a tamaño de cierre. `KineLogo` (`components/ui/kine-logo.tsx`) pinta lo mismo con
 * estilos en línea y tamaño fijo en píxeles; acá el tamaño es fluido (`clamp`) y por eso va dibujado, con su geometría.
 */
function ClosingLogo({ uid }: { uid: string }) {
  return (
    <svg className={s.endLogo} viewBox="0 0 60 60" aria-hidden="true" focusable="false">
      <defs>
        <linearGradient id={`lg${uid}`} x1="0" y1="0" x2="1" y2="1">
          <stop className={s.endLogoFrom} offset="0" />
          <stop className={s.endLogoTo} offset="1" />
        </linearGradient>
      </defs>
      <rect width="60" height="60" rx="17.5" fill={`url(#lg${uid})`} />
      <g transform="translate(29.4 30)">
        <path className={s.endLogoC} d="M6.88 -9.83A12 12 0 1 0 6.88 9.83" />
        <circle className={s.endLogoDot} cx="12" cy="0" r="4.4" />
      </g>
    </svg>
  );
}

/**
 * Cierre común de las páginas: Sky con Bruma y grano, el Sello C y el llamado a crear la cuenta.
 *
 * Diferencias con el prototipo: el titular no promete días de prueba (decía «Probalo 14 días gratis»; el brief lo
 * frena hasta BIL, así que invita a probarlo sin número ni «gratis») y el logo entra quieto. La
 * animación A1 («el logo que se dibuja») necesita registrar una variable con `@property` en `globals.css`, que en esta
 * ola no se toca: queda como handoff.
 */
export function Closing({
  title = "Probalo en tu consultorio",
  lead = "La cuenta se crea sin tarjeta.",
}: {
  title?: string;
  lead?: string;
}) {
  return (
    <section className={cx(s.end, s.sky)} aria-labelledby="cierre-titulo">
      <PatternClip tone="sky" grain>
        <Pattern spec={{ kind: "bruma", fx: 0.76, fy: 0.5 }} width={1600} height={700} uid="end-d" only="desktop" />
        <Pattern spec={{ kind: "bruma", fx: 0.7, fy: 0.16 }} width={800} height={1000} uid="end-m" only="mobile" />
      </PatternClip>
      <div className={s.endIn}>
        <div {...rv({ fade: true })}>
          <ClosingLogo uid="end" />
        </div>
        <Headline as="h2" id="cierre-titulo" lines={[title]} className={s.d2} />
        <div {...rv({ className: s.endRow })}>
          <p className={s.lead}>{lead}</p>
          <CtaButton href={SIGNUP_CTA.href} cta="probar_gratis" location="cierre">
            {SIGNUP_CTA.label}
          </CtaButton>
          <GhostButton href={PRECIOS_PATH} cta="ver_precios" location="cierre">
            Ver precios
          </GhostButton>
        </div>
      </div>
    </section>
  );
}
