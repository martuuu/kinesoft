import Link from "next/link";
import { SIGNUP_CTA } from "@/components/marketing/site-header";
import { gaAttrs } from "@/lib/analytics/events";
import { FUNCIONALIDADES_PATH, PRECIOS_PATH, marketingRoute, modulePath } from "@/lib/marketing/routes";
import {
  KINE_ONLY_LABEL,
  MODULE_PAGE_COPY,
  MODULE_SECTION_TITLES,
  type FeatureFlags,
  type ModuloView,
} from "@/lib/marketing/modulos";
import { HEADER_ON_CLARO } from "../shell";
import { Reveal } from "../reveal";
import { rv } from "../motion";
import { FeaturesClosing } from "./closing";
import { ArrowIcon, Badge, CheckIcon, Cta, Fin, GhostCta, PlusIcon, Titular, cx, nn } from "./parts";
import { SceneSlot } from "./scene-slot";
import s from "./features.module.css";

/**
 * GA WEB-2 «Funcionalidades» · `/funcionalidades/<modulo>` (plan «GA» §5.2 y §5.7). Diseño aprobado: `agenda()` de
 * `brand-kit/prototipos/lab-4-sistema/_fuente/paginas.mjs`, la única página de módulo del prototipo; las otras siete
 * siguen su misma estructura:
 *   hero sobre App (migas, titular, bajada, CTA y la escena protagonista colgando) → bloques texto + escena →
 *   «¿Qué plan lo incluye?» sobre Navy → «Trabaja junto con» y preguntas → cierre.
 *
 * Lo que suma: arriba de los bloques va la descripción larga del módulo con sus puntos clave (`about` y `points`), que
 * es el texto que el SEO pide que viva solo en esta URL (§5.7). Usa la misma grilla de dos columnas del índice (`.grp`).
 *
 * El hero abre sobre fondo claro: lo avisa con `HEADER_ON_CLARO` para que el encabezado del shell pinte en oscuro.
 * Server component sin estado: las preguntas son `<details>` nativos (`data-ga-faq` → `faq_open`), sin JS.
 */
export function ModulePage({ m, flags }: { m: ModuloView; flags: FeatureFlags }) {
  const c = MODULE_PAGE_COPY;
  const titles = MODULE_SECTION_TITLES[m.slug];
  return (
    <div className={s.page}>
      <Reveal />
      <section className={cx(s.sh, s.half, s.app)} aria-labelledby="modulo-titulo" {...HEADER_ON_CLARO}>
        <div className={s.shIn}>
          <nav className={s.crumb} aria-label="Migas">
            <ol>
              <li>
                <Link href={FUNCIONALIDADES_PATH}>{c.crumbRoot}</Link>
                <span aria-hidden="true">/</span>
              </li>
              <li aria-current="page">{m.name}</li>
            </ol>
          </nav>
          <Titular as="h1" id="modulo-titulo" lines={m.headline} className={s.d1} />
          <p {...rv({ className: s.lead })}>{m.lead}</p>
          {m.kineOnly ? (
            <p {...rv({ fade: true })}>
              <Badge kine>{KINE_ONLY_LABEL}</Badge>
            </p>
          ) : null}
          <div {...rv({ className: s.ctas })}>
            <Cta href={SIGNUP_CTA.href} ink cta="probar_gratis" location="hero">
              {SIGNUP_CTA.label}
            </Cta>
            <GhostCta href={PRECIOS_PATH} cta="ver_precios" location="hero">
              {c.pricing}
            </GhostCta>
          </div>
        </div>
        <div {...rv({ className: s.shSc })} data-scene={m.hero}>
          <SceneSlot id={m.hero} flags={flags} where="hero" />
        </div>
      </section>

      <section className={cx(s.sec, s.claro, s.afterHero)}>
        <div className={s.w}>
          <div className={cx(s.grp, s.grpFlat, s.aboutGrp)}>
            <div className={s.grpH}>
              <p className={s.mono}>{c.aboutKicker}</p>
              <h2 className={s.d3}>{titles.about}</h2>
            </div>
            <div className={s.grpBody}>
              {m.about.map((p) => (
                <p key={p} className={s.body}>
                  {p}
                </p>
              ))}
              <ul className={s.checks}>
                {m.points.map((p) => (
                  <li key={p}>
                    <CheckIcon />
                    <span>{p}</span>
                  </li>
                ))}
              </ul>
            </div>
          </div>

          {m.blocks.map((b, i) => (
            <div key={b.title} className={cx(s.blk, i % 2 === 1 && s.blkAlt)}>
              <div {...rv({ className: s.blkT })}>
                <span className={s.blkN}>{nn(i)}</span>
                <h2 className={s.d3}>
                  {b.title}
                  <Fin />
                </h2>
                <p className={s.lead}>{b.text}</p>
                {b.checks ? (
                  <ul className={s.checks}>
                    {b.checks.map((t) => (
                      <li key={t}>
                        <CheckIcon />
                        <span>{t}</span>
                      </li>
                    ))}
                  </ul>
                ) : null}
              </div>
              <div {...rv({ fade: true, className: s.blkSc })} data-scene={b.scene}>
                <SceneSlot id={b.scene} flags={flags} where="block" />
              </div>
            </div>
          ))}
        </div>
      </section>

      <section className={cx(s.sec, s.navy)} aria-labelledby="planes-titulo">
        <div className={s.w}>
          <div className={s.secHd}>
            <p className={cx(s.mono, s.kick)}>{c.plansKicker}</p>
            <h2 id="planes-titulo" className={s.d3}>
              {c.plansTitle}
            </h2>
          </div>
          <ul className={s.tri}>
            {m.plans.map((p) => (
              <li key={p.title}>
                <p className={s.mono}>{p.scope.label}</p>
                <h3 className={s.triTitle}>{p.title}</h3>
                <p className={s.triText}>{p.text}</p>
              </li>
            ))}
          </ul>
        </div>
      </section>

      <section className={cx(s.sec, s.claro)}>
        <div className={s.w}>
          <div className={cx(s.grp, s.grpFlat)}>
            <div className={s.grpH}>
              <p className={s.mono}>{c.relatedKicker}</p>
              <h2 className={s.d3}>{titles.related}</h2>
            </div>
            <ul className={s.rows}>
              {m.related.map((r, i) => (
                <li key={r.slug} className={cx(s.row, s.hov)}>
                  <Link
                    href={modulePath(r.slug)}
                    className={s.ixRow}
                    {...gaAttrs("feature_view", { feature: r.slug, location: "relacionados" })}
                  >
                    <span className={s.ixN}>{nn(i)}</span>
                    <h3 className={s.ixName}>{marketingRoute(modulePath(r.slug)).label}</h3>
                    <p className={s.ixText}>{r.text}</p>
                    <span className={s.go} aria-hidden="true">
                      <ArrowIcon />
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          </div>
          <div className={s.grp}>
            <div className={s.grpH}>
              <p className={s.mono}>{c.faqKicker}</p>
              <h2 className={s.d3}>{titles.faq}</h2>
            </div>
            <div className={cx(s.rows, s.faq)}>
              {m.faqs.map((q) => (
                <details key={q.id} className={s.row} data-ga-faq={q.id} data-ga-location="modulo">
                  <summary>
                    {q.q}
                    <span className={s.faqIcon} aria-hidden="true">
                      <PlusIcon />
                    </span>
                  </summary>
                  <p className={s.faqA}>{q.a}</p>
                </details>
              ))}
            </div>
          </div>
        </div>
      </section>

      <FeaturesClosing />
    </div>
  );
}
