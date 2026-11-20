import { Fragment } from "react";
import Link from "next/link";
import { gaAttrs } from "@/lib/analytics/events";
import { moduloViews } from "@/lib/marketing/modulos";
import { FUNCIONALIDADES_PATH } from "@/lib/marketing/routes";
import { ArrowIcon } from "@/components/marketing/kit/parts";
import { SceneSlot } from "@/components/marketing/features/scene-slot";
import { rv } from "@/components/marketing/motion";
import { HOME_MODULES, homeModules, type HomeFlags } from "./content";
import { Badge, Kicker, Titular, cx, nn, tone } from "./parts";
import s from "./home.module.css";

/**
 * GA WEB-2 HOME · «Módulos»: los ocho, con su escena, cada uno enlazado a su página (`/funcionalidades/<modulo>`).
 * Diseño: `<section id="modulos">` de `landing-home.html` (índice a la izquierda y lámina fija a la derecha; en el
 * celular, acordeón).
 *
 * - **El nombre y el link salen del registro de rutas** (`moduloViews` → `lib/marketing/routes.ts`): la home dice
 *   «Turnos online» igual que el menú y la página. El resumen y la escena son propios de la home (`content.ts`).
 * - **La escena la monta `SceneSlot` de `features/`**, el único lugar del sitio que sabe qué componente es cada escena.
 * - **Sin JavaScript:** ocho radios nativos y CSS. La fila entera es la etiqueta del radio (un `<label>` que la cubre) y
 *   elige qué lámina se ve; en escritorio, pasar el mouse por una fila la muestra sin elegirla (`:hover`). El prototipo
 *   elegía al pasar el mouse con cuatro líneas de su isla; acá esa parte es CSS.
 * - **Diferencia con el prototipo:** allá la fila no llevaba a ningún lado. Acá cada una suma su link «Ver …», que es
 *   lo que GA4 mide como `feature_view` (`location: "home_modulos"`); va por encima de la etiqueta, así que el clic en
 *   el link navega y el clic en el resto de la fila elige la lámina.
 */
export function Modules({ flags }: { flags: HomeFlags }) {
  const c = HOME_MODULES;
  const views = new Map(moduloViews(flags).map((m) => [m.slug, m]));
  const mods = homeModules(flags);
  return (
    <section className={cx(s.sx, s.sec, tone("navy"))} id="modulos" aria-labelledby="modulos-titulo">
      <div className={s.w}>
        <div className={s.secHd}>
          <Kicker>{c.kicker}</Kicker>
          <Titular id="modulos-titulo" lines={c.headline} className={s.d2} />
          <p {...rv({ className: s.lead })}>{c.lead}</p>
        </div>
        <div className={s.mods}>
          {mods.map((m, i) => {
            const v = views.get(m.slug);
            if (!v) throw new Error(`[home/modules] módulo sin ruta: ${m.slug}`);
            const id = `mod-${m.slug}`;
            return (
              <Fragment key={m.slug}>
                {/* El radio va adentro de la fila (GA WEB-HOME-R3): como hermano quedaba posicionado arriba de la
                    grilla y, al tocar una fila, el navegador scrolleaba hasta él. */}
                <div className={s.mdRow}>
                  <input className={cx("k-sr-only", s.mdInput)} type="radio" name="home-modulo" id={id} defaultChecked={i === 0} />
                  <label className={s.mdPick} htmlFor={id}>
                    <span className="k-sr-only">Mostrar {v.name}</span>
                  </label>
                  <span className={s.mdN} aria-hidden="true">
                    {nn(i)}
                  </span>
                  <h3 className={s.mdName}>{v.name}</h3>
                  <p className={s.mdText}>{m.text}</p>
                  {m.badges.length > 0 ? (
                    <span className={s.mdBadges}>
                      {m.badges.map((b) => (
                        <Badge key={b.text} kine={b.kine}>
                          {b.text}
                        </Badge>
                      ))}
                    </span>
                  ) : null}
                  <Link href={v.path} className={s.mdGo} {...gaAttrs("feature_view", { feature: m.slug, location: "home_modulos" })}>
                    Ver {v.name}
                    <ArrowIcon />
                  </Link>
                </div>
                <div className={s.mf} data-scene={m.scene}>
                  <SceneSlot id={m.scene} flags={flags} where="card" />
                  <p className={cx(s.mono, s.mfCap)}>{m.caption}</p>
                </div>
              </Fragment>
            );
          })}
        </div>
        <p {...rv({ className: s.modsAll })}>
          <Link className={s.tlink} href={FUNCIONALIDADES_PATH}>
            {c.all}
          </Link>
        </p>
      </div>
    </section>
  );
}
