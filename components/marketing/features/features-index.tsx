import Link from "next/link";
import { gaAttrs } from "@/lib/analytics/events";
import { isModuleSlug, marketingRoute, type MarketingPath, type ModuleSlug } from "@/lib/marketing/routes";
import {
  FEATURES_INDEX_COPY,
  KINE_ONLY_LABEL,
  KINE_SEGMENT_PATH,
  featureGroups,
  moduloViews,
  type FeatureFlags,
  type FeatureGroupView,
  type ModuloView,
} from "@/lib/marketing/modulos";
import { Reveal } from "../reveal";
import { rv } from "../motion";
import { FeaturesClosing } from "./closing";
import { ArrowIcon, Badge, Titular, cx, nn } from "./parts";
import { Ondas } from "./patterns";
import { SceneSlot } from "./scene-slot";
import s from "./features.module.css";

/**
 * GA WEB-2 «Funcionalidades» · `/funcionalidades` (plan «GA» §5.2). Diseño aprobado: `funcionalidades()` de
 * `brand-kit/prototipos/lab-4-sistema/_fuente/paginas.mjs` (encabezado Sky con Ondas + índice por grupos sobre Claro).
 *
 * Lo que suma respecto del prototipo: antes del índice por grupos van **los ocho módulos con su escena**, cada uno
 * enlazado a su página (el prototipo solo tenía hecha la de Agenda y las filas no llevaban a ningún lado). El índice
 * por grupos queda como en el diseño, ahora con cada fila apuntando a la página que la cuenta.
 *
 * Server component sin estado. Los links a un módulo llevan `feature_view` (GA4, `location` = dónde está el link); la
 * vista de la página del módulo la manda sola el script (`location: "pagina"`).
 */

/** Módulo al que lleva un link del índice (para `feature_view`), o `null` si va a otra página. */
function moduleOf(href: MarketingPath): ModuleSlug | null {
  const slug = href.split("/").pop() ?? "";
  return marketingRoute(href).kind === "modulo" && isModuleSlug(slug) ? slug : null;
}

function ModuleCard({ m, i, flags }: { m: ModuloView; i: number; flags: FeatureFlags }) {
  return (
    <li {...rv({ i: i % 2, className: s.mod })}>
      <div className={s.modSc} data-scene={m.card.scene}>
        <SceneSlot id={m.card.scene} flags={flags} where="card" />
      </div>
      <div className={s.modT}>
        <span className={s.ixN}>{nn(i)}</span>
        <h3 className={cx(s.ixName, s.modName)}>
          <Link href={m.path} className={s.modLink} {...gaAttrs("feature_view", { feature: m.slug, location: "modulos" })}>
            {m.name}
          </Link>
          {m.kineOnly ? <Badge kine>{KINE_ONLY_LABEL}</Badge> : null}
        </h3>
        <span className={s.go} aria-hidden="true">
          <ArrowIcon />
        </span>
        <p className={s.ixText}>{m.card.text}</p>
      </div>
    </li>
  );
}

function GroupRow({ row, i }: { row: FeatureGroupView["rows"][number]; i: number }) {
  const inner = (
    <>
      <span className={s.ixN}>{nn(i)}</span>
      <h3 className={s.ixName}>
        {row.name}
        {row.badge ? <Badge>{row.badge}</Badge> : null}
      </h3>
      <p className={s.ixText}>{row.text}</p>
      {row.href ? (
        <span className={s.go} aria-hidden="true">
          <ArrowIcon />
        </span>
      ) : null}
    </>
  );
  if (!row.href) {
    // Función sin página propia todavía: fila sin link (ni flecha ni relleno al pasar el mouse).
    return (
      <li className={s.row}>
        <div className={s.ixRow}>{inner}</div>
      </li>
    );
  }
  const feature = moduleOf(row.href);
  return (
    <li className={cx(s.row, s.hov)}>
      <Link
        href={row.href}
        className={s.ixRow}
        {...(feature ? gaAttrs("feature_view", { feature, location: "indice" }) : {})}
      >
        {inner}
      </Link>
    </li>
  );
}

function Group({ g, n }: { g: FeatureGroupView; n: number }) {
  const count = g.rows.length;
  return (
    <div className={s.grp}>
      <div className={s.grpH}>
        <p className={s.mono}>
          {nn(n)} · {count} {count === 1 ? "función" : "funciones"}
        </p>
        <h2 className={s.d3}>{g.title}</h2>
        <p className={s.grpSub}>{g.sub}</p>
        {g.kineOnly ? (
          <>
            <Badge kine>Solo en este tipo de consultorio</Badge>
            <Link href={KINE_SEGMENT_PATH} className={cx(s.tlink, s.grpLink)}>
              Ver la página de kinesiología
            </Link>
          </>
        ) : null}
      </div>
      <ul className={s.rows}>
        {g.rows.map((row, i) => (
          <GroupRow key={row.name} row={row} i={i} />
        ))}
      </ul>
    </div>
  );
}

export function FeaturesIndex({ flags }: { flags: FeatureFlags }) {
  const c = FEATURES_INDEX_COPY;
  const modules = moduloViews(flags);
  const groups = featureGroups(flags);
  return (
    <div className={s.page}>
      <Reveal />
      <section className={cx(s.sh, s.sky)} aria-labelledby="funcionalidades-titulo">
        <Ondas />
        <div className={cx(s.shIn, s.w)}>
          <p className={cx(s.mono, s.kick)}>{c.kicker}</p>
          <Titular as="h1" id="funcionalidades-titulo" lines={c.headline} className={s.d1} />
          <p {...rv({ className: s.lead })}>{c.lead}</p>
        </div>
      </section>

      <section className={cx(s.sec, s.claro)} aria-labelledby="modulos-titulo">
        <div className={s.w}>
          <div className={s.secHd}>
            <p {...rv({ fade: true, className: cx(s.mono, s.kick) })}>{c.modulesKicker}</p>
            <Titular id="modulos-titulo" lines={c.modulesTitle} className={s.d2} />
            <p {...rv({ className: s.lead })}>{c.modulesLead}</p>
          </div>
          <ul className={s.mods}>
            {modules.map((m, i) => (
              <ModuleCard key={m.slug} m={m} i={i} flags={flags} />
            ))}
          </ul>
        </div>
      </section>

      <section className={cx(s.sec, s.claro, s.secJoin)} aria-labelledby="detalle-titulo">
        <div className={s.w}>
          <div className={cx(s.secHd, s.secHdGap)}>
            <p {...rv({ fade: true, className: cx(s.mono, s.kick) })}>{c.groupsKicker}</p>
            <Titular id="detalle-titulo" lines={c.groupsTitle} className={s.d2} />
          </div>
          {groups.map((g, n) => (
            <Group key={g.id} g={g} n={n} />
          ))}
        </div>
      </section>

      <FeaturesClosing />
    </div>
  );
}
