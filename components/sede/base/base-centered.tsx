/**
 * PLACEHOLDER de GA SIT-R0 — lo reemplaza SIT-RB (W2b), dueño de `components/sede/base/*`.
 * Contrato (`SiteDesignProps` de `components/sede/site-view.tsx`): `export function BaseCentered({ site }: SiteDesignProps)`,
 * server component, sin JS. Prototipo: `brand-kit/prototipos/sit-0-sitio/base.html?v=1`.
 */
import { buttonClassName } from "@/components/ui/button";
import type { SiteDesignProps } from "../site-view";
import { ClinicMark } from "../parts/clinic-mark";
import { BookCta, LoginCta } from "../parts/site-ctas";
import { SiteFooter } from "../parts/site-footer";
import { SiteShell } from "../parts/site-shell";
import { placeText } from "../sede-copy";

export function BaseCentered({ site }: SiteDesignProps) {
  const primary = site.locations.find((l) => l.address || l.city) ?? null;
  const place = primary ? placeText(primary) : null;
  return (
    <SiteShell site={site} design="base-centrada">
      <main id="main" tabIndex={-1} className="k-container">
        <span style={{ display: "block", width: 72, height: 72 }}>
          <ClinicMark site={site} px={72} decorative />
        </span>
        <h1>{site.name}</h1>
        {site.tagline && <p>{site.tagline}</p>}
        <BookCta site={site} className={buttonClassName({ variant: "primary", size: "lg" })} />
        <LoginCta site={site} className={buttonClassName({ variant: "ghost", size: "lg" })} />
        {place && <p>{place}</p>}
      </main>
      <SiteFooter site={site} className="k-container" />
    </SiteShell>
  );
}
