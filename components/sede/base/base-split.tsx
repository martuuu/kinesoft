/**
 * PLACEHOLDER de GA SIT-R0 — lo reemplaza SIT-RB (W2b), dueño de `components/sede/base/*`.
 * Contrato (`SiteDesignProps` de `components/sede/site-view.tsx`): `export function BaseSplit({ site }: SiteDesignProps)`,
 * server component, sin JS. Prototipo: `brand-kit/prototipos/sit-0-sitio/base.html?v=2`. Imagen: `site.images.baseSide`.
 */
import { buttonClassName } from "@/components/ui/button";
import type { SiteDesignProps } from "../site-view";
import { ClinicMark } from "../parts/clinic-mark";
import { BookCta, LoginCta } from "../parts/site-ctas";
import { SiteFooter } from "../parts/site-footer";
import { SiteShell } from "../parts/site-shell";

export function BaseSplit({ site }: SiteDesignProps) {
  return (
    <SiteShell site={site} design="base-partida">
      <main id="main" tabIndex={-1} className="k-container">
        <span style={{ display: "block", width: 72, height: 72 }}>
          <ClinicMark site={site} px={72} decorative />
        </span>
        <h1>{site.name}</h1>
        {site.tagline && <p>{site.tagline}</p>}
        <BookCta site={site} className={buttonClassName({ variant: "primary", size: "lg" })} />
        <LoginCta site={site} className={buttonClassName({ variant: "ghost", size: "lg" })} />
      </main>
      <SiteFooter site={site} className="k-container" />
    </SiteShell>
  );
}
