/**
 * PLACEHOLDER de GA SIT-R0 — lo reemplaza SIT-RP (W2b), dueño de `components/sede/sitio/precisa/*`.
 * Contrato (`SiteDesignProps` de `components/sede/site-view.tsx`): `export function PrecisaSite({ site }: SiteDesignProps)`,
 * server component; la única isla es `SitioLive` (`components/sede/sitio/sitio-live.tsx`). Prototipo:
 * `brand-kit/prototipos/sit-0-sitio/sitio-b.html` (y `?c=salvatierra&bare=1`, el de pocos datos).
 */
import { buttonClassName } from "@/components/ui/button";
import type { SiteDesignProps } from "../../site-view";
import { ContactChannels } from "../../parts/contact-channels";
import { CoverageList } from "../../parts/coverage-list";
import { HoursTable } from "../../parts/hours-table";
import { LocationList } from "../../parts/location-list";
import { BookCta, BookWithCta, LoginCta } from "../../parts/site-ctas";
import { SiteFooter } from "../../parts/site-footer";
import { SiteDock, SiteShell } from "../../parts/site-shell";
import { servicePriceLabel, siteServiceList } from "../../sede-copy";
import { SitioLive } from "../sitio-live";

export function PrecisaSite({ site }: SiteDesignProps) {
  const services = siteServiceList(site);
  return (
    <SiteShell site={site} design="precisa">
      <header className="k-container">
        <strong>{site.name}</strong> <LoginCta site={site} />
      </header>
      <main id="main" tabIndex={-1} className="k-container">
        <h1>{site.name}</h1>
        {site.tagline && <p>{site.tagline}</p>}
        <div data-site-hero-ctas="">
          <BookCta site={site} className={buttonClassName({ variant: "primary", size: "lg" })} />
        </div>
        {site.practitioners.length > 0 && (
          <ul>
            {site.practitioners.map((p) => (
              <li key={p.id}>
                {p.name} <BookWithCta practitioner={p} />
              </li>
            ))}
          </ul>
        )}
        {services.length > 0 && (
          <ul>
            {services.map((svc) => (
              <li key={svc.id}>
                {svc.name} · {svc.durationMin} min {servicePriceLabel(svc)}
              </li>
            ))}
          </ul>
        )}
        <HoursTable site={site} />
        <LocationList site={site} />
        <CoverageList site={site} />
        <ContactChannels site={site} />
      </main>
      <SiteFooter site={site} className="k-container" />
      {site.online.bookingOpen && (
        <SiteDock>
          <BookCta site={site} className={buttonClassName({ variant: "primary", size: "lg" })} />
        </SiteDock>
      )}
      <SitioLive />
    </SiteShell>
  );
}
