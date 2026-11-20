/**
 * GA SIT-RB (corrida 6, W2b; `wip-20/ga-c6-design.md` §4.5 y §4.6) · Base «Partida»: el lateral con el color profundo
 * de la paleta (o la imagen propia del consultorio, `images.baseSide`, con un velo de ese color) lleva el logo y el
 * nombre; el panel blanco, la frase, «Sacar turno» e «Ingresar». Sin dirección (eso es de «Centrada»).
 * Prototipo: `brand-kit/prototipos/sit-0-sitio/base.html?v=2`.
 *
 * Imagen: `<img>` y no `next/image`, como el logo: la ruta `/<slug>/foto/<file>` ya sirve dos variantes JPEG
 * cacheables (§4.6) y el optimizador las re-procesaría por request. `srcSet` con la chica (la mitad) y la grande,
 * medidas de la grande (CLS 0) y el foco que eligió el consultorio como `object-position`. Es decorativa (el nombre va
 * encima): alt vacío. Es la imagen más grande de la pantalla → `loading` normal (no lazy).
 *
 * Logo: JPG (`logoBoxed`) en recuadro blanco; PNG suelto. Sin logo, el monograma en lima (como el prototipo).
 */
import type { CSSProperties } from "react";
import type { ClinicSiteImage } from "@/lib/clinic-site-types";
import type { SiteDesignProps } from "../site-view";
import { SiteFooter } from "../parts/site-footer";
import { SiteShell } from "../parts/site-shell";
import { BaseCtas, BaseLogo } from "./base-centered";
import s from "./base.module.css";

const SIDE_ARC_RADII = [170, 290, 410, 530];

function SidePhoto({ img }: { img: ClinicSiteImage }) {
  const style: CSSProperties = { objectPosition: `${img.focusX}% ${img.focusY}%` };
  return (
    // eslint-disable-next-line @next/next/no-img-element -- ruta propia cacheable (`/<slug>/foto/…`): next/image la re-optimizaría por request
    <img
      className={s.sidePhoto}
      src={img.url}
      srcSet={`${img.thumbUrl} ${Math.round(img.width / 2)}w, ${img.url} ${img.width}w`}
      sizes="(min-width: 900px) 55vw, 100vw"
      width={img.width}
      height={img.height}
      style={style}
      alt=""
      decoding="async"
      data-base-photo=""
    />
  );
}

export function BaseSplit({ site }: SiteDesignProps) {
  const photo = site.images.baseSide;
  return (
    <SiteShell site={site} design="base-partida" className={`${s.shell} ${s.splitShell}`}>
      <main id="main" tabIndex={-1} className={`${s.main} ${s.split}`}>
        <div className={s.side} data-base-side={photo ? "photo" : "color"}>
          {photo ? (
            <>
              <SidePhoto img={photo} />
              <span className={s.veil} aria-hidden="true" />
            </>
          ) : (
            <svg className={s.sideArcs} viewBox="0 0 1000 1000" aria-hidden="true" focusable="false">
              {SIDE_ARC_RADII.map((r) => (
                <circle key={r} cx="500" cy="500" r={r} />
              ))}
            </svg>
          )}
          <BaseLogo site={site} px={92} />
          <h1 className={s.h1}>{site.name}</h1>
        </div>
        <div className={s.panel}>
          <div className={s.panelIn}>
            {site.tagline && <p className={s.tag}>{site.tagline}</p>}
            <BaseCtas site={site} />
          </div>
        </div>
      </main>
      <SiteFooter site={site} className={`${s.foot} ${s.splitFoot}`} />
    </SiteShell>
  );
}
