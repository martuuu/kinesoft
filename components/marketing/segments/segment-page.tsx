import "server-only";
import { gaAttrs } from "@/lib/analytics/events";
import {
  PRECIOS_PATH,
  marketingRoute,
  modulePath,
  segmentPath,
  type ModuleSlug,
  type SegmentSlug,
} from "@/lib/marketing/routes";
import {
  LADDER_KICKER,
  recommendedPlanOf,
  segmentContent,
  type SegmentBlock,
  type SegmentContent,
  type SegmentFaq,
} from "@/lib/marketing/segmentos";
import { NO_FEATURE_FLAGS, type FeatureFlags } from "@/lib/marketing/modulos";
import { rv } from "@/components/marketing/motion";
import { ArrowIcon, CheckIcon, PlusIcon, nn } from "@/components/marketing/kit/parts";
import { Closing, Fin, Kicker, PageHero, Section, SignupCtas, cx, kit } from "./kit";
import { Pattern } from "@/components/marketing/kit/patterns";
import { SceneSlot, resolveScenes } from "./scene-slot";
import s from "./segment.module.css";

/**
 * GA WEB-2 SEG (plan «GA» §5.2 y §5.7) · Página `/para/<tipo>`: encabezado, cuatro bloques con su escena, el plan
 * recomendado con la escalera de planes, preguntas propias, los otros segmentos y el cierre. Diseño aprobado:
 * `brand-kit/prototipos/lab-4-sistema/landing-paginas.html` (`/para/kinesiologia` y `/para/general`).
 *
 * Qué suma sobre el prototipo, que tenía dos tipos y acá son los cinco del mapa del SEO (§5.7): el plan recomendado
 * arriba de la escalera, los links de cada bloque al detalle de su módulo (el bloque resume, no copia), las preguntas
 * y los otros segmentos. Todo con las piezas del mismo sistema (`.tri`, «Preguntas», «Índice de filas»).
 *
 * Ritmo de fondos: el del encabezado (Sky, Navy o App) → Claro (bloques) → Navy (planes) → App (preguntas) → Claro
 * (otros segmentos) → Sky (cierre) → Navy (pie del shell). Sin bloque lima: el lima es solo acento.
 *
 * Medición (taxonomía cerrada de `lib/analytics/events.ts`): `segment_view` de la página lo manda solo el script al
 * entrar (`location: "pagina"`); acá van el de los links a otro segmento, `feature_view` en los links a un módulo,
 * `cta_click` en los botones y `faq_open` en cada pregunta (`data-ga-faq`, con el id corto y nunca el texto).
 */

// GA WEB-Z (INT-5): los trazos y el contador salen de `components/marketing/kit/parts.tsx`.
const CHECK = <CheckIcon />;
const PLUS = <PlusIcon />;
const ARROW = <ArrowIcon />;
const two = nn;

const MOBILE_CHAIN_Y = 1.0;

/** Patrón del encabezado: las medidas y el foco son los del prototipo para cada uno. */
function HeroPattern({ c }: { c: SegmentContent }) {
  if (c.pattern === "cadena") {
    // [GA WEB-PUL 8] En el celular el cuadro de 1600 × 640 se recorta al centro y el punto lima (quieto con «reducir
    // movimiento», y de paso en cada vuelta) caía sobre la bajada. El formato vertical lleva la cadena más abajo, a la
    // altura de los botones: el punto queda fuera del texto, como en el prototipo.
    return (
      <>
        <Pattern spec={{ kind: "cadena", y: 0.86, k: 1.3, ecos: 8, rot: -6 }} width={1600} height={640} uid="hero" only="desktop" />
        <Pattern spec={{ kind: "cadena", y: MOBILE_CHAIN_Y, k: 1.3, ecos: 8, rot: -6 }} width={800} height={900} uid="hero-m" only="mobile" />
      </>
    );
  }
  return (
    <>
      <Pattern spec={{ kind: "ondas", fx: 0.86, fy: 0.56, k: 1.1 }} width={1600} height={640} uid="hero-d" only="desktop" />
      <Pattern spec={{ kind: "ondas", fx: 1.02, fy: 0.72, k: 1.1 }} width={800} height={900} uid="hero-m" only="mobile" />
    </>
  );
}

/** Links al detalle de cada módulo que el bloque resume. El rótulo sale del registro. */
function ModuleLinks({ modules, block }: { modules: readonly ModuleSlug[]; block: number }) {
  return (
    <ul className={s.mods} aria-label="Ver en detalle">
      <li className={s.modsLabel} aria-hidden="true">
        Ver en detalle
      </li>
      {modules.map((slug) => (
        <li key={slug}>
          <a
            className={kit.tlink}
            href={modulePath(slug)}
            {...gaAttrs("feature_view", { feature: slug, location: `segmento-bloque-${block + 1}` })}
          >
            {marketingRoute(modulePath(slug)).label}
          </a>
        </li>
      ))}
    </ul>
  );
}

function Block({
  block,
  index,
  scene,
  deposit,
}: {
  block: SegmentBlock;
  index: number;
  scene: Parameters<typeof SceneSlot>[0]["scene"];
  deposit: boolean;
}) {
  return (
    <div className={s.blk}>
      <div {...rv({ className: s.blkText })}>
        <span className={s.blkN} aria-hidden="true">
          {two(index)}
        </span>
        <h2 className={kit.d3}>
          {block.title}
          <Fin />
        </h2>
        <p className={kit.lead}>{block.text}</p>
        {block.checks ? (
          <ul className={s.checks}>
            {block.checks.map((item) => (
              <li key={item}>
                {CHECK}
                <span>{item}</span>
              </li>
            ))}
          </ul>
        ) : null}
        <ModuleLinks modules={block.modules} block={index} />
      </div>
      <SceneSlot scene={scene} deposit={deposit} />
    </div>
  );
}

function Faq({ items }: { items: readonly SegmentFaq[] }) {
  return (
    <div className={s.faq}>
      {items.map((f, i) => (
        // La primera va abierta, como en el diseño: se ve que las filas se abren. [GA-5-ZF B1] Esa no lleva
        // `data-ga-faq`: un `<details open>` dispara `toggle` al montarse y cada visita contaría una apertura que nadie
        // hizo (como `home/faq.tsx` y `pricing/blocks.tsx`). Las demás se miden al abrirlas.
        <details
          key={f.id}
          open={i === 0}
          {...(i === 0 ? {} : { "data-ga-faq": f.id, "data-ga-location": "segmento" })}
        >
          <summary>
            {f.q}
            <span className={s.faqIcon} aria-hidden="true">
              {PLUS}
            </span>
          </summary>
          <p>{f.a}</p>
        </details>
      ))}
    </div>
  );
}

function Related({ slugs }: { slugs: readonly SegmentSlug[] }) {
  return (
    <ul className={s.rel}>
      {slugs.map((slug, i) => {
        const other = segmentContent(slug);
        return (
          <li key={slug} {...rv({ i })}>
            <a
              className={s.relRow}
              href={segmentPath(slug)}
              {...gaAttrs("segment_view", { segment: slug, location: "relacionados" })}
            >
              <span className={s.relN} aria-hidden="true">
                {two(i)}
              </span>
              <h3>{marketingRoute(segmentPath(slug)).label}</h3>
              <p>{other.headline.join(" ")}.</p>
              <span className={s.relGo} aria-hidden="true">
                {ARROW}
              </span>
            </a>
          </li>
        );
      })}
    </ul>
  );
}

/** `flags`: los del deploy (la página los lee del env al generar el estático); sin ellos, todo apagado. */
export function SegmentPage({ slug, flags = NO_FEATURE_FLAGS }: { slug: SegmentSlug; flags?: FeatureFlags }) {
  const c = segmentContent(slug, flags);
  const recommended = recommendedPlanOf(slug);
  const scenes = resolveScenes(c.blocks);
  return (
    <>
      <PageHero tone={c.tone} pattern={<HeroPattern c={c} />} kicker={c.kicker} headline={c.headline} long lead={c.lead}>
        <SignupCtas location="hero" now i={4} />
      </PageHero>

      <Section tone="claro">
        <div>
          {c.blocks.map((block, i) => (
            <Block key={block.title} block={block} index={i} scene={scenes[i]} deposit={flags.onlinePayments} />
          ))}
        </div>
      </Section>

      <Section tone="navy" labelledBy="planes-titulo">
        <div className={s.planHead}>
          <div className={kit.sectionHead}>
            <Kicker>{recommended ? "Plan recomendado" : "Planes"}</Kicker>
            <h2 id="planes-titulo" className={kit.d3}>
              {c.planTitle}
            </h2>
          </div>
          <div {...rv({ className: s.planText })}>
            <p className={kit.lead}>{c.planText}</p>
            <a className={kit.tlink} href={PRECIOS_PATH} {...gaAttrs("cta_click", { cta: "ver_precios", location: "planes" })}>
              Ver precios y qué incluye cada plan
            </a>
          </div>
        </div>
        <ul className={s.ladder}>
          {c.ladder.map((step, i) => {
            const on = step.plan === recommended;
            return (
              <li key={step.plan} {...rv({ i, className: cx(s.step, on && s.stepOn) })}>
                <p className={cx(kit.mono, s.stepKick)}>
                  <span>{LADDER_KICKER[step.plan]}</span>
                  {on ? <span className={s.stepTag}>Recomendado</span> : null}
                </p>
                <h3>{step.title}</h3>
                <p className={s.stepText}>{step.text}</p>
              </li>
            );
          })}
        </ul>
        <div className={s.note}>
          <p className={kit.body}>
            {c.note}
            {c.noteLink ? (
              <>
                {" "}
                <a className={kit.tlink} href={c.noteLink.path}>
                  {c.noteLink.label}
                </a>
              </>
            ) : null}
          </p>
        </div>
      </Section>

      <Section tone="app" labelledBy="preguntas-titulo">
        <div className={kit.sectionHead}>
          <Kicker>Preguntas</Kicker>
          <h2 id="preguntas-titulo" className={kit.d3}>
            Preguntas frecuentes
          </h2>
        </div>
        <Faq items={c.faqs} />
      </Section>

      <Section tone="claro" labelledBy="otros-titulo">
        <div className={kit.sectionHead}>
          <Kicker>También</Kicker>
          <h2 id="otros-titulo" className={kit.d3}>
            Otras formas de trabajar
          </h2>
        </div>
        <Related slugs={c.related} />
      </Section>

      <Closing />
    </>
  );
}
