/**
 * GA SIT-RP (corrida 6, W2b; `wip-20/ga-c6-design.md` §4.5, SIT-D §4.1) · el Sitio estilo B, «Precisa»: blanco,
 * filetes y tipografía grande; Onest para decir, mono para los datos (horarios, matrículas, valores). NO usa fotos
 * (ni portada ni galería: el DTO ya las trae vacías para este estilo). Prototipo aprobado:
 * `brand-kit/prototipos/sit-0-sitio/sitio-b.html` (y `?c=salvatierra&bare=1`, el consultorio de pocos datos).
 *
 * Contrato de SIT-R0 (`components/sede/site-view.tsx`): server component, recibe SOLO `{ site }` (el DTO ya recortado
 * por nivel e interruptores, C-SIT3: acá no se vuelve a filtrar), `<SiteShell design="precisa">`, un solo `<h1>`,
 * `<main id="main" tabIndex={-1}>`, el contenedor de botones del encabezado con `data-site-hero-ctas`, el «Sacar turno»
 * fijo del celular en `<SiteDock>` y la isla `<SitioLive />` una vez (marca «hoy» en `[data-site-dow]` y esconde el
 * dock mientras los botones del encabezado se ven).
 *
 * Regla de cada sección: vacía no se pinta (`[GA-SIT-RP1]`). Por eso «Obras sociales» SIN obras sociales no dice
 * «Atendemos de forma particular» como el prototipo: con `showCoverages` apagado el DTO también llega vacío y la frase
 * sería falsa (el consultorio puede atender por OS y no querer listarlas). Lo mismo «Coberturas» en la ficha del
 * encabezado. Lo que el prototipo calculaba con JS («Ahora: …») no está: la página es ISR y la isla no crece (≤ 1 kB).
 *
 * Sin framer, toast, modal ni drawer (`public-surface-imports`); sin hex (los colores salen de los tokens que reasigna
 * `[data-palette]`); el movimiento es solo CSS y con `prefers-reduced-motion: reduce` el estado final se ve entero.
 */
import type { ReactNode } from "react";
import type { SiteDesignProps } from "../../site-view";
import type { ClinicSite, ClinicSiteLocation } from "@/lib/clinic-site-types";
import { siteInstagramUrl } from "@/lib/clinic-site-logic";
import { ClinicMark } from "../../parts/clinic-mark";
import { BookCta, BookWithCta, LoginCta } from "../../parts/site-ctas";
import { SiteFooter } from "../../parts/site-footer";
import { SiteDock, SiteShell } from "../../parts/site-shell";
import { SEDE_COPY, SITE_COPY, licenseText, placeText, sedeChannels, servicePriceLabel, siteServiceList, type SiteServiceItem } from "../../sede-copy";
import { SitioLive } from "../sitio-live";
import { PRECISA_COPY as C, heroPlace, heroTeam, hm, personInitials, precisaWeek, proSchedule, type PrecisaWeek } from "./precisa-copy";
import s from "./precisa.module.css";

function Arrow() {
  return (
    <svg className={s.ic} viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <path d="M5 12h14M13 6l6 6-6 6" />
    </svg>
  );
}
function Out() {
  return (
    <svg className={s.ic} viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <path d="M8 16 16 8M9 8h7v7" />
    </svg>
  );
}
function Chat() {
  return (
    <svg className={s.ic} viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <path d="M20.5 11.5a8.5 8.5 0 0 1-12.6 7.4L3.5 20.5l1.6-4.3A8.5 8.5 0 1 1 20.5 11.5z" />
    </svg>
  );
}

/** Una sección numerada (el número lo pone un contador de CSS: se renumera solo si falta una). */
function Section({ id, label, title, lead, children }: { id: string; label: string; title: string; lead?: string | null; children?: ReactNode }) {
  return (
    <section className={s.sec} id={id} aria-labelledby={`t-${id}`}>
      <div className={`${s.wrap} ${s.secGrid}`}>
        <p className={`${s.secId} ${s.m}`}>{label}</p>
        <div>
          <h2 id={`t-${id}`} className={s.h2}>
            {title}
          </h2>
          {lead && <p className={s.secLead}>{lead}</p>}
          {children}
        </div>
      </div>
    </section>
  );
}

/** El plano decorativo de una sede (no es un mapa: el link «Ver en el mapa» lleva a Google Maps). */
function Plan({ i }: { i: number }) {
  return (
    <svg className={s.plan} viewBox="0 0 320 140" preserveAspectRatio="xMidYMid slice" aria-hidden="true" focusable="false">
      <g transform={`rotate(${i % 2 ? 9 : -7} 160 70)`} className={s.planStreets}>
        <path d="M-40 34h400M-40 70h400M-40 106h400M40 -40v220M120 -40v220M200 -40v220M280 -40v220" />
      </g>
      <g transform={`rotate(${i % 2 ? 9 : -7} 160 70)`} className={s.planAve}>
        <path d="M-40 70h400M120 -40v220" />
      </g>
      <g className={s.planPin}>
        <circle cx="160" cy="70" r="16" className={s.planRing} />
        <path className={s.planX} d="M152 62l16 16M168 62l-16 16" />
      </g>
    </svg>
  );
}

function WeekTable({ site, week }: { site: ClinicSite; week: PrecisaWeek }) {
  const solo = site.practitioners.length === 1;
  return (
    <>
      <div className={s.ttScroll}>
        <table className={s.tt} data-solo={solo ? "" : undefined} style={{ minWidth: `${72 + site.practitioners.length * 64}px` }}>
          <caption className="k-sr-only">{solo ? C.hoursCaption : C.hoursCaptionPros}</caption>
          <thead>
            <tr>
              <td />
              {site.practitioners.map((p) => (
                <th key={p.id} scope="col" className={s.m}>
                  <span aria-hidden="true">
                    {solo ? (
                      p.name
                    ) : (
                      <>
                        {personInitials(p.name)}
                        <em> · {p.name}</em>
                      </>
                    )}
                  </span>
                  <span className="k-sr-only">{p.name}</span>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {week.rows.map((r, ri) => (
              <tr key={r.dow} data-site-dow={r.dow}>
                <th scope="row">
                  {solo ? (
                    r.day
                  ) : (
                    <>
                      <span aria-hidden="true">{r.short}</span>
                      <span className="k-sr-only">{r.day}</span>
                    </>
                  )}
                  <small>{r.span ?? C.closed}</small>
                </th>
                {r.cells.map((c, ci) => (
                  <td key={site.practitioners[ci].id} className={c.ranges.length ? undefined : s.off}>
                    <span className={s.track} aria-hidden="true">
                      {c.ranges.map((x) => (
                        <i key={x.startMin} style={{ left: `${x.left}%`, width: `${x.width}%`, transitionDelay: `${ri * 70 + 150}ms` }} />
                      ))}
                    </span>
                    <span className={s.t}>{c.ranges.length ? c.label : "—"}</span>
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className={`${s.scale} ${s.m}`} aria-hidden="true">
        <span>{hm(week.from)} h</span>
        <span>{C.hoursScale(hm(week.from), hm(week.to))}</span>
        <span>{hm(week.to)} h</span>
      </p>
    </>
  );
}

function ServiceRow({ site, svc, i, solo, anyPrice }: { site: ClinicSite; svc: SiteServiceItem; i: number; solo: boolean; anyPrice: boolean }) {
  const price = servicePriceLabel(svc);
  const who = solo ? null : site.practitioners.filter((p) => svc.practitionerIds.includes(p.id)).map((p) => personInitials(p.name)).join(" ");
  const body = (
    <>
      <span className={s.sN}>{String(i + 1).padStart(2, "0")}</span>
      <div>
        <h3 className={s.h3}>{svc.name}</h3>
        {svc.description && <p className={s.sDesc}>{svc.description}</p>}
      </div>
      <span className={s.sData}>
        <span>{SITE_COPY.durationMin(svc.durationMin)}</span>
        {anyPrice && (
          <span>
            <b>{price ?? ""}</b>
          </span>
        )}
        {!solo && <span className={s.sWho}>{who}</span>}
      </span>
    </>
  );
  // Con el turnero abierto el renglón entero lleva al turnero (el servicio se elige ahí; el turnero no recibe `?svc=`).
  if (!site.online.bookingOpen) return <div className={s.svc} data-static="">{body}</div>;
  return (
    <a className={s.svc} href={site.bookingUrl} aria-label={`${C.bookService(svc.name)}, ${svc.durationMin} minutos${price ? `, ${price}` : ""}`}>
      {body}
      <span className={s.sGo}>
        <Arrow />
      </span>
    </a>
  );
}

function LocationItem({ l, i, n }: { l: ClinicSiteLocation; i: number; n: number }) {
  // Varias sedes: el título es el nombre («Echesortu») y abajo la dirección. Una sola: el título es la calle y abajo la
  // ciudad (sin dirección cargada, el nombre y la ciudad).
  const solo = n === 1;
  const title = solo ? l.address ?? l.name : l.name.replace(/^Sede\s+/i, "") || l.name;
  const sub = solo ? heroPlace({ locations: [l] }) : placeText(l);
  return (
    <article className={s.loc}>
      <Plan i={i} />
      <div className={s.locT}>
        <span className={s.m}>{solo ? C.locationLabel : C.locationN(i)}</span>
        <h3 className={s.locH}>{title}</h3>
        {sub && <p className={s.locN}>{sub}</p>}
        {l.arrivalNote && <p className={s.locNote}>{l.arrivalNote}</p>}
        {l.mapsUrl && (
          <a className={s.lk} href={l.mapsUrl} target="_blank" rel="noopener noreferrer">
            {SEDE_COPY.map}
            <span className="k-sr-only"> {SEDE_COPY.newTab}</span>
            <Out />
          </a>
        )}
      </div>
    </article>
  );
}

export function PrecisaSite({ site }: SiteDesignProps) {
  const pros = site.practitioners;
  const solo = pros.length === 1;
  const services = siteServiceList(site);
  const anyPrice = services.some((x) => x.priceCents != null);
  const week = precisaWeek(site);
  const channels = sedeChannels(site.contact);
  const chat = channels.find((c) => c.id === "chat") ?? null;
  const loc0 = site.locations[0] ?? null;
  const place = heroPlace(site);
  const team = heroTeam(site);
  const open = site.online.bookingOpen;
  const hasContact = channels.length > 0 || !!site.instagram;

  type NavItem = { id: string; label: string };
  const nav = ([
    pros.length > 0 && { id: "profesionales", label: solo ? C.prosSolo : C.pros },
    services.length > 0 && { id: "servicios", label: C.services },
    week && { id: "horarios", label: C.hours },
    site.locations.length > 0 && { id: "visita", label: C.visit },
    site.coverages.length > 0 && { id: "coberturas", label: C.coverages },
    hasContact && { id: "contacto", label: C.contact },
  ] as (NavItem | false | null)[]).filter((x): x is NavItem => !!x);
  const navNumber = (id: string) => String(nav.findIndex((x) => x.id === id) + 1).padStart(2, "0");

  const sheet: { k: string; v: ReactNode }[] = [];
  if (loc0) {
    const addr = placeText(loc0) ?? loc0.name;
    sheet.push({
      k: C.sheetAddress,
      v: (
        <>
          {addr}
          {site.locations.length > 1 && (
            <>
              {" "}
              <a href="#visita">{C.moreLocations(site.locations.length - 1)}</a>
            </>
          )}
        </>
      ),
    });
  }
  if (site.openingSummary) sheet.push({ k: C.sheetHours, v: site.openingSummary });
  if (site.coverages.length > 0) sheet.push({ k: C.sheetCoverages, v: <a href="#coberturas">{C.coveragesCount(site.coverages.length)}</a> });
  if (open) sheet.push({ k: C.sheetBooking, v: C.sheetBookingValue });

  const words = site.name.trim().split(/\s+/);

  return (
    <SiteShell site={site} design="precisa" className={s.root}>
      <header className={s.top}>
        <div className={`${s.wrap} ${s.topIn}`}>
          <a className={s.brand} href="#main" aria-label={C.homeLabel(site.name)}>
            <span className={s.logo}>
              <ClinicMark site={site} px={36} decorative />
            </span>
            <b>{site.name}</b>
          </a>
          {nav.length > 0 && (
            <nav className={s.nav} aria-label={SEDE_COPY.navLabel}>
              {nav
                .filter((x) => x.id !== "coberturas")
                .map((x) => (
                  <a key={x.id} href={`#${x.id}`}>
                    <i aria-hidden="true">{navNumber(x.id)}</i>
                    {x.label}
                  </a>
                ))}
            </nav>
          )}
          {open && (
            <div className={s.topAct}>
              <LoginCta site={site} className={s.login} />
              <BookCta site={site} className={`${s.btn} ${s.btnP} ${s.btnSm} ${s.topBook}`}>
                {SEDE_COPY.book}
                <Arrow />
              </BookCta>
            </div>
          )}
        </div>
        <div className={s.ruler} aria-hidden="true" />
      </header>

      <main id="main" tabIndex={-1} className={s.main}>
        <section className={s.hero} aria-labelledby="h1">
          <div className={s.wrap}>
            {(place || team) && (
              <p className={`${s.heroMeta} ${s.m}`}>
                {place && <span>{place}</span>}
                {team && <span>{team}</span>}
              </p>
            )}
            <h1 id="h1" className={s.h1}>
              {words.map((w, i) => (
                <span key={i}>
                  <b>{w}</b>
                  {i < words.length - 1 ? " " : null}
                </span>
              ))}
            </h1>
            <div className={s.heroGrid}>
              <div>
                {site.tagline && <p className={s.tag}>{site.tagline}</p>}
                {site.description && <p className={s.lead}>{site.description}</p>}
                {(open || chat) && (
                  <div className={s.ctas} data-site-hero-ctas="">
                    <BookCta site={site} className={`${s.btn} ${s.btnP}`}>
                      {SEDE_COPY.book}
                      <Arrow />
                    </BookCta>
                    {chat && (
                      <a className={`${s.btn} ${s.btnO}`} href={chat.href} target="_blank" rel="noopener noreferrer">
                        {chat.label}
                        <span className="k-sr-only"> {SEDE_COPY.newTab}</span>
                        <Chat />
                      </a>
                    )}
                  </div>
                )}
              </div>
              {sheet.length > 0 && (
                <dl className={s.sheet}>
                  {sheet.map((row) => (
                    <div key={row.k}>
                      <dt className={s.m}>{row.k}</dt>
                      <dd>{row.v}</dd>
                    </div>
                  ))}
                </dl>
              )}
            </div>
          </div>
        </section>

        {pros.length > 0 && (
          <Section id="profesionales" label={solo ? C.prosSolo : C.pros} title={solo ? C.prosTitleSolo : C.prosTitle}>
            {/* [HF-WEB3] Prod, 29-nov (Martin): tarjeta por profesional con el tercio de arriba para la foto (o las
                iniciales) y la info abajo, como en el clásico. Antes eran renglones con un cuadrado de iniciales al
                costado. La foto llega solo si el DTO la trae (hoy «Precisa» no la recibe: handoff de HF-WEB a
                `lib/clinic-site-logic.ts`); sin ella, las iniciales en mono sobre el tono claro. */}
            <ul className={`${s.secBody} ${s.pros}`} data-solo={solo ? "" : undefined} role="list">
              {pros.map((p) => {
                const lic = licenseText(p.license);
                const sched = proSchedule(p);
                return (
                  <li key={p.id}>
                    <article className={s.pcard} aria-labelledby={`pro-${p.id}`}>
                      <div className={s.pMedia} aria-hidden="true">
                        {p.photoUrl ? (
                          // eslint-disable-next-line @next/next/no-img-element -- server component sin JS; la ruta pública sirve la foto.
                          <img className={s.pImg} src={p.photoUrl} alt="" loading="lazy" decoding="async" />
                        ) : (
                          <span className={s.ini}>{personInitials(p.name)}</span>
                        )}
                      </div>
                      <div className={s.pBody}>
                        <div>
                          <h3 id={`pro-${p.id}`} className={s.h3}>
                            {p.name}
                          </h3>
                          {p.specialty && <p className={s.pSpec}>{p.specialty}</p>}
                          {p.bio && <p className={s.pBio}>{p.bio}</p>}
                        </div>
                        {(lic || sched.length > 0) && (
                          <div className={s.pMeta}>
                            {lic && (
                              <p className={s.m}>
                                <b>{lic}</b>
                              </p>
                            )}
                            {sched.map((x) => (
                              <p key={x.days} className={s.m}>
                                <span>{x.days}</span> <b>{x.label}</b>
                              </p>
                            ))}
                          </div>
                        )}
                        <BookWithCta practitioner={p} className={`${s.btn} ${s.btnO} ${s.btnSm} ${s.proBook}`}>
                          <Arrow />
                        </BookWithCta>
                      </div>
                    </article>
                  </li>
                );
              })}
            </ul>
          </Section>
        )}

        {services.length > 0 && (
          <Section id="servicios" label={C.services} title={C.servicesTitle} lead={open ? C.servicesLead : C.servicesLeadNoBooking}>
            <div className={s.secBody}>
              <div className={`${s.svcHead} ${s.m}`} aria-hidden="true">
                <span>{C.colNumber}</span>
                <span>{C.colService}</span>
                <span>{C.colDuration}</span>
                <span>{anyPrice ? C.colPrice : ""}</span>
                <span>{solo ? "" : C.colWho}</span>
                <span />
              </div>
              <ul className={s.svcs} role="list">
                {services.map((svc, i) => (
                  <li key={svc.id}>
                    <ServiceRow site={site} svc={svc} i={i} solo={solo} anyPrice={anyPrice} />
                  </li>
                ))}
              </ul>
              {(anyPrice || open) && <p className={s.note}>{anyPrice ? C.pricesNote : C.noPricesNote}</p>}
            </div>
          </Section>
        )}

        {week && (
          <Section id="horarios" label={C.hours} title={solo ? C.hoursTitleSolo : C.hoursTitle}>
            <div className={s.secBody}>
              <WeekTable site={site} week={week} />
              <p className={s.note}>{C.hoursNote}</p>
            </div>
          </Section>
        )}

        {site.locations.length > 0 && (
          <Section id="visita" label={C.visit} title={C.visitTitle}>
            <div className={`${s.secBody} ${s.locs}`} data-n={Math.min(site.locations.length, 2)}>
              {site.locations.map((l, i) => (
                <LocationItem key={`${l.name}-${i}`} l={l} i={i} n={site.locations.length} />
              ))}
            </div>
          </Section>
        )}

        {site.coverages.length > 0 && (
          <Section id="coberturas" label={C.coverages} title={C.coveragesTitle}>
            <div className={s.secBody}>
              <ul className={s.cov} role="list" aria-label={SEDE_COPY.coveragesLabel}>
                {site.coverages.map((c) => (
                  <li key={c}>{c}</li>
                ))}
              </ul>
              <p className={s.note}>{SEDE_COPY.coveragesNote}</p>
            </div>
          </Section>
        )}

        {hasContact && (
          <Section id="contacto" label={C.contact} title={C.contactTitle} lead={open ? SEDE_COPY.contactLead : SEDE_COPY.contactLeadNoBooking}>
            <ul className={`${s.secBody} ${s.bigs}`} role="list">
              {channels.map((ch) => (
                <li key={ch.id}>
                  <a className={s.big} href={ch.href} {...(ch.external ? { target: "_blank", rel: "noopener noreferrer" } : {})}>
                    <span className={s.m}>{ch.label}</span>
                    <strong>{ch.display}</strong>
                    {ch.external && <span className="k-sr-only"> {SEDE_COPY.newTab}</span>}
                    <Out />
                  </a>
                </li>
              ))}
              {site.instagram && (
                <li>
                  <a className={s.big} href={siteInstagramUrl(site.instagram)} target="_blank" rel="noopener noreferrer">
                    <span className={s.m}>{SITE_COPY.instagram}</span>
                    <strong className={s.bigSm}>{C.instagramHandle(site.instagram)}</strong>
                    <span className="k-sr-only"> {SEDE_COPY.newTab}</span>
                    <Out />
                  </a>
                </li>
              )}
            </ul>
          </Section>
        )}
      </main>

      <SiteFooter site={site} className={s.foot} innerClassName={`${s.wrap} ${s.footIn}`}>
        {open && (
          <>
            <BookCta site={site} className={s.footLink} />
            <LoginCta site={site} className={s.footLink} />
          </>
        )}
      </SiteFooter>

      {open && (
        <SiteDock className={s.dock}>
          <BookCta site={site} className={s.dockBook}>
            {SEDE_COPY.book}
            <Arrow />
          </BookCta>
          {chat && (
            <a className={s.dockChat} href={chat.href} target="_blank" rel="noopener noreferrer" aria-label={`${chat.label} ${SEDE_COPY.newTab}`}>
              <Chat />
            </a>
          )}
        </SiteDock>
      )}
      <SitioLive />
    </SiteShell>
  );
}
