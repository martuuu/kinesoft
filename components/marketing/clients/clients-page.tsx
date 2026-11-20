import "server-only";
import { BRAND_NAME } from "@/lib/brand";
import { PATH_HINTS, pathHintText } from "@/lib/path-hints";
import { normalizeShowcaseQuery, showcaseLabels, type ShowcaseEntry } from "@/lib/clinic-showcase-logic";
import { rv } from "@/components/marketing/motion";
import { CtaButton, Headline, Kicker, PageHero, Section, cx, kit } from "@/components/marketing/segments/kit";
import { Pattern } from "@/components/marketing/kit/patterns";
import { SIGNUP_CTA } from "@/components/marketing/site-header";
import { ClientsFilter } from "./clients-filter";
import s from "./clients.module.css";

/**
 * GA · SIT-WEB (corrida 6, W2b; `wip-20/ga-c6-design.md` §4.10, C-SIT17, C-SIT20, D-SIT-30/31) · Página `/consultorios`:
 * los consultorios que prendieron «Aparecer en la página de consultorios» desde «Sitio web».
 *
 * Diseño aprobado: `brand-kit/prototipos/lab-4-sistema/landing-paginas.html`, vista `/consultorios`
 * (`_fuente/paginas.mjs` `consultorios`): encabezado claro con patrón, buscador y filtro por tipo, filas con iniciales o
 * logo, «Sacar turno» y «Ver sitio», el aviso «No encontramos ese consultorio…» y el cierre Navy «¿Sos profesional?».
 *
 * Diferencias a propósito con el prototipo:
 *   - **Patrón:** la Retícula del prototipo no está en el kit de producción (`components/marketing/kit/patterns.tsx`
 *     tiene Ondas, Trama, Bruma y Cadena). Va Ondas, a la derecha, como en el resto de los encabezados claros.
 *   - **Filtro por tipo:** los botones salen de los «qué atienden» presentes (`showcaseLabels`), no de las dos
 *     verticales fijas: `showcaseLabel` reemplaza al tipo cuando el consultorio lo escribió (D-SIT-30). Con uno solo
 *     no hay botones.
 *   - **Contador:** el prototipo decía «8 consultorios» arriba de la lista; acá aparece solo como resultado del
 *     buscador (D-SIT-31: nunca como cifra de la marca). Lo escribe la isla.
 *   - **Avatares:** sin color propio por consultorio (el DTO no lo trae): un tono del sistema elegido por el slug.
 *   - **Cierre:** sin días de prueba (el CTA es el `SIGNUP_CTA` del encabezado, [GA-4B-ZF-5]).
 *   - **Sin link a `/consultorios/<slug>`** (C6-H10): esa es la ficha del directorio, que depende de `DIRECTORY_MODE`.
 *
 * Sin JS (C-SIT20): la lista entera está en el HTML; la barra lleva `hidden` y la isla (`clients-filter.tsx`) se lo saca.
 * Vacía: sin lista ni buscador, con otro texto en el encabezado.
 */

const TONES = [s.avSky, s.avNavy, s.avDeep, s.avSoft] as const;

/** Tono estable por slug (no cambia entre builds ni con el orden de la lista). */
function toneOf(slug: string): string {
  let h = 0;
  for (let i = 0; i < slug.length; i++) h = (h * 31 + slug.charCodeAt(i)) >>> 0;
  return TONES[h % TONES.length];
}

export const CLIENTS_COPY = {
  kicker: "Consultorios",
  headline: ["Encontrá tu consultorio", "y sacá turno"],
  lead: `Consultorios que trabajan con ${BRAND_NAME}. Buscá el tuyo para reservar o para entrar a su sitio.`,
  leadEmpty: `Estamos sumando los primeros consultorios. Si ya tenés el link del turnero de tu consultorio, sacá turno desde ahí.`,
  searchLabel: "Buscar consultorio",
  searchPlaceholder: "Nombre, especialidad o ciudad",
  filterLabel: "Qué atienden",
  all: "Todos",
  listTitle: "Consultorios en la lista",
  book: "Sacar turno",
  site: "Ver sitio",
  notFound:
    "No encontramos ese consultorio. Puede que todavía no esté en la lista: solo aparecen los que lo autorizaron. Pedile el link de su turnero directamente.",
  joinKicker: "¿Sos profesional?",
  joinTitle: "Tu consultorio también puede estar acá",
  joinLead:
    `Aparecer es una decisión tuya: lo prendés y lo apagás cuando quieras desde ${pathHintText(PATH_HINTS["sitio-web"])}. Solo mostramos el nombre, qué atienden, la ciudad y los accesos a tu sitio y a tu turnero.`,
} as const;

function place(e: ShowcaseEntry): string | null {
  const parts = [e.city, e.province].filter((p): p is string => !!p && p.trim() !== "");
  // «Córdoba, Córdoba» no suma: con la ciudad igual a la provincia va una sola vez.
  if (parts.length === 2 && normalizeShowcaseQuery(parts[0]) === normalizeShowcaseQuery(parts[1])) return parts[0];
  return parts.length > 0 ? parts.join(", ") : null;
}

function Avatar({ e }: { e: ShowcaseEntry }) {
  if (e.logoUrl) {
    return (
      <span className={cx(s.av, s.avLogo)} aria-hidden="true">
        {/* eslint-disable-next-line @next/next/no-img-element -- ruta propia cacheable (`/<slug>/logo`): next/image la re-optimizaría por request */}
        <img src={e.logoUrl} alt="" width={64} height={64} loading="lazy" decoding="async" />
      </span>
    );
  }
  return (
    <span className={cx(s.av, toneOf(e.slug))} aria-hidden="true">
      {e.initials}
    </span>
  );
}

function Row({ e, host }: { e: ShowcaseEntry; host: string | null }) {
  const where = place(e);
  return (
    <li className={s.row} data-l={e.label} data-q={normalizeShowcaseQuery([e.name, e.label, e.city ?? "", e.province ?? ""].join(" "))}>
      <Avatar e={e} />
      <div className={s.body}>
        <h3 className={s.name}>{e.name}</h3>
        <p className={s.meta}>{where ? `${e.label} · ${where}` : e.label}</p>
        {e.siteUrl && host ? <span className={s.url}>{`${host}${e.siteUrl}`}</span> : null}
      </div>
      <div className={s.actions}>
        {e.bookingUrl ? (
          <a className={s.btn} href={e.bookingUrl} aria-label={`${CLIENTS_COPY.book} en ${e.name}`}>
            {CLIENTS_COPY.book}
          </a>
        ) : null}
        {e.siteUrl ? (
          <a className={s.btnGhost} href={e.siteUrl} aria-label={`${CLIENTS_COPY.site} de ${e.name}`}>
            {CLIENTS_COPY.site}
          </a>
        ) : null}
      </div>
    </li>
  );
}

function SearchBar({ labels }: { labels: readonly string[] }) {
  return (
    <div id="cs-bar" className={s.bar} hidden>
      <label className={s.search}>
        <span className="k-sr-only">{CLIENTS_COPY.searchLabel}</span>
        <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true" focusable="false">
          <circle cx="9" cy="9" r="6" />
          <path d="m14 14 4 4" />
        </svg>
        <input id="cs-q" type="search" placeholder={CLIENTS_COPY.searchPlaceholder} autoComplete="off" />
      </label>
      {labels.length > 1 ? (
        <div className={s.chips} role="group" aria-label={CLIENTS_COPY.filterLabel}>
          <button type="button" data-cs-f="" aria-pressed="true">
            {CLIENTS_COPY.all}
          </button>
          {labels.map((l) => (
            <button key={l} type="button" data-cs-f={l} aria-pressed="false">
              {l}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

/**
 * `host`: el dominio que se muestra debajo de cada nombre (`consultorio-online.com/<slug>`), solo con sitio publicado.
 * Lo pasa la página (sale de `siteOrigin()`); `null` lo esconde.
 */
export function ClientsPage({ entries, host }: { entries: readonly ShowcaseEntry[]; host: string | null }) {
  const has = entries.length > 0;
  return (
    <>
      <PageHero
        tone="app"
        kicker={CLIENTS_COPY.kicker}
        headline={CLIENTS_COPY.headline}
        lead={has ? CLIENTS_COPY.lead : CLIENTS_COPY.leadEmpty}
        pattern={
          <>
            <Pattern spec={{ kind: "ondas", fx: 0.86, fy: 0.42 }} width={1600} height={700} uid="cs-d" only="desktop" />
            <Pattern spec={{ kind: "ondas", fx: 1, fy: 0.95 }} width={800} height={900} uid="cs-m" only="mobile" />
          </>
        }
      >
        {has ? <SearchBar labels={showcaseLabels(entries)} /> : null}
      </PageHero>

      {has ? (
        <Section tone="claro" tight labelledBy="cs-title">
          <h2 id="cs-title" className="k-sr-only">
            {CLIENTS_COPY.listTitle}
          </h2>
          <p id="cs-n" className={cx(kit.mono, s.count)} aria-live="polite" />
          <ul id="cs-list" className={s.rows}>
            {entries.map((e) => (
              <Row key={e.slug} e={e} host={host} />
            ))}
          </ul>
          <p id="cs-empty" className={s.empty} hidden>
            {CLIENTS_COPY.notFound}
          </p>
          <ClientsFilter />
        </Section>
      ) : null}

      <Section tone="navy" labelledBy="cs-join">
        <div className={s.join}>
          <Kicker>{CLIENTS_COPY.joinKicker}</Kicker>
          <Headline as="h2" id="cs-join" lines={[CLIENTS_COPY.joinTitle]} className={kit.d3} />
          <p {...rv({ className: cx(kit.lead, s.joinLead) })}>{CLIENTS_COPY.joinLead}</p>
          <div {...rv({ i: 1 })}>
            <CtaButton href={SIGNUP_CTA.href} cta="probar_gratis" location="cierre">
              {SIGNUP_CTA.label}
            </CtaButton>
          </div>
        </div>
      </Section>
    </>
  );
}
