import "server-only";
import { portalSceneView } from "./portal.data";
import { ClinicBar, PHONE, PhoneScreen, type SceneProps, sceneRootProps } from "./turnero";
import s from "./portal.module.css";

/**
 * [GA WEB-1 · Escenas I] El portal del paciente: Inicio de un consultorio, con el próximo turno y los accesos (LAB-4,
 * `portal` de `_fuente/scenes.mjs`). Mismo contrato que `turnero.tsx` (server, `aria-hidden` + `inert`, sin `href`,
 * medidas en `--sc-u`, solo tokens).
 *
 * No monta nada de `components/portal/**`: la página real hace prefetch a rutas con sesión. Se ancla al producto por
 * sus módulos puros (ver `portal.data.ts`).
 *
 * Dos formas, las dos del diseño:
 *  - suelta (default): una tarjeta de ancho fluido, para los módulos (con sombra) y las páginas de funcionalidades
 *    (`shadow={false}`: ahí va plana sobre el fondo App);
 *  - `framed`: adentro del celular, a sangre (el rol «Paciente» de la home).
 * Es estática: ninguna pieza depende de `--p`.
 */
export function PortalScene({ framed = false, shadow = true, ...props }: SceneProps & { framed?: boolean; shadow?: boolean }) {
  const v = portalSceneView();
  const screen = (
    <div className={s.portal} data-framed={framed ? "" : undefined}>
      <ClinicBar name={v.clinic.name} initials={v.clinic.initials} />
      <div className={s.hi}>{v.greeting}</div>
      <div className={s.next}>
        <span className={s.nextK}>{v.next.label}</span>
        <span className={s.nextWhen}>{v.next.when}</span>
        <span className={s.nextMeta}>{v.next.meta}</span>
        <div className={s.actions}>
          <span data-variant="solid">{v.next.primary}</span>
          <span>{v.next.secondary}</span>
        </div>
      </div>
      <div className={s.quick}>
        {v.quick.map((q) => (
          <span key={q}>{q}</span>
        ))}
      </div>
    </div>
  );
  return (
    <div
      {...sceneRootProps(framed ? "portal-phone" : "portal", props, { extra: framed ? PHONE : s.loose, still: true })}
      data-shadow={!framed && shadow ? "" : undefined}
    >
      {framed ? <PhoneScreen bare>{screen}</PhoneScreen> : screen}
    </div>
  );
}
