import "server-only";
import { Scene, cx, type SceneProps } from "./kit-b";
import { siteSceneView } from "./site.data";
import s from "./site.module.css";

/**
 * GA WEB-1c · Escenas III · el sitio del consultorio en el nivel Base: barra del navegador con su dirección, el
 * monograma (sin logo cargado), el nombre, la frase y los dos accesos, «Sacar turno» e «Ingresar». Reconstruye la
 * cabecera de `site()` de `brand-kit/prototipos/lab-4-sistema/_fuente/scenes.mjs`; los profesionales y servicios del
 * diseño son del nivel Sitio, no del Base, y quedan afuera.
 *
 * Los «botones» son dibujos (`span`): la escena no tiene nada que se pueda tocar.
 *
 * Contrato (`kit-b.tsx`): server, `aria-hidden` + `inert`, sin `href`, sin hex, medidas en `--sc-u`, `run` mueve `--p`.
 * Movimiento: entran el nombre y la frase, después los dos accesos.
 */
export function SiteScene({ className, run, soft }: SceneProps) {
  const v = siteSceneView();
  return (
    <Scene name="site" run={run} soft={soft} className={cx(s.root, className)}>
      <div className={s.bar}>
        <i />
        <i />
        <i />
        <span className={s.url}>{v.url}</span>
      </div>
      <div className={s.hero}>
        <span className={s.mono}>{v.monogram}</span>
        <b className={s.name}>{v.name}</b>
        <span className={s.tagline}>{v.tagline}</span>
        <div className={s.actions}>
          <span className={s.primary}>{v.book}</span>
          <span className={s.secondary}>{v.login}</span>
        </div>
      </div>
    </Scene>
  );
}
