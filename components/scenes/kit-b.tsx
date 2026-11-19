import "server-only";
import type { ReactNode } from "react";
import { play } from "@/components/marketing/motion";
import k from "./kit-b.module.css";

/**
 * GA WEB-1 · Escenas II (plan «GA» §5.2) · piezas comunes de las escenas de cobro, caja, ficha, recepción,
 * importar y reportes. Server components sin estado: cero JS propio.
 *
 * Contrato de una escena, el mismo de `agenda.tsx` (WEB-0 D) y `turnero.tsx` (Escenas I); lo fija
 * `tests/unit/ga-web1-scenes-b.test.ts`:
 * - la raíz va con `aria-hidden` e `inert`: es una ilustración del producto, no contenido; el texto que la explica lo
 *   pone la página que la monta. Por eso no hay `href`, ni botones, ni nada enfocable adentro;
 * - los rótulos salen de las constantes del producto y los montos de `formatARS`: una escena que dice otra cosa que
 *   la app es el bug que este bloque vino a evitar (el mock anterior decía «Atendido» donde el producto dice «Hecho»);
 * - sin hex: tokens de `globals.css`;
 * - tamaño: todo se mide en `--sc-u` (1 px del diseño). Quien la monta la agranda con `--sc-u` y la ancha con
 *   `width`, en su contenedor o en `className` (`zoom: 1.14` del prototipo = `--sc-u: 1.14px`);
 * - movimiento: las piezas son función de `--p` (0 → 1). Quién mueve `--p` lo dice `run`, igual que en `agenda.tsx`
 *   y `turnero.tsx`, y lo resuelve la base de WEB-0 D (`play()` de `components/marketing/motion.ts`):
 *     · `"view"` (default): la raíz lleva `data-play`; la isla `Reveal` la marca al entrar en pantalla y `--p` corre
 *       una vez. Lo oculto existe solo bajo `html[data-motion]` y sin movimiento reducido: sin JS se ve la escena
 *       terminada, y si ya estaba a la vista al cargar no se reinicia;
 *     · `"load"`: corre sola al montar (primera pantalla);
 *     · `"off"`: no mueve nada y obedece al `--p` que herede (1 = terminada). Es la forma de que dos escenas que
 *       cuentan lo mismo (Recepción + TV, cobro + caja) queden en hora: las dos en `"off"` adentro de un contenedor
 *       con `{...play()}`, o atadas al scroll.
 */

/**
 * `inert` va como atributo crudo con valor vacío, que es como lo lee el navegador. Los tipos que referencia Next lo
 * declaran booleano, pero React 18 no conoce el atributo y con `true` lo descarta: la escena quedaría enfocable. El
 * `Record` evita que TypeScript lo compare con ese tipo. Se revisa al pasar a React 19.
 */
const INERT: Record<string, string> = { inert: "" };

export const cx = (...parts: Array<string | false | null | undefined>) => parts.filter(Boolean).join(" ");

export type SceneRun = "view" | "load" | "off";

export type SceneProps = {
  /** Clase de quien la monta: posición, ancho y `--sc-u`. */
  className?: string;
  /** Quién mueve `--p`: al entrar en pantalla (default), al montar, o nadie (hereda). */
  run?: SceneRun;
  /** Sombra baja, para fondos claros (Claro, App). */
  soft?: boolean;
};
/** Props de una escena sin piezas atadas a `--p` (una lámina quieta): no tiene `run`. */
export type StillSceneProps = Omit<SceneProps, "run">;

/** Cuánto dura el recorrido de `--p` cuando la escena corre sola: 2,6 s, 4,2 s o 6 s (ver `kit-b.module.css`). */
type Pace = "base" | "medium" | "long";
const PACE: Record<Pace, string | false> = { base: false, medium: k.paceMedium, long: k.paceLong };

export function Scene({
  name,
  card = true,
  soft = false,
  run = "view",
  still = false,
  pace = "base",
  className,
  children,
}: SceneProps & {
  name: string;
  card?: boolean;
  /** Sin piezas atadas a `--p`: no pide reloj (y la isla no gasta un observador en ella). */
  still?: boolean;
  pace?: Pace;
  children: ReactNode;
}) {
  const mode: SceneRun = still ? "off" : run;
  const cls = cx(k.scene, card && k.card, card && soft && k.soft, mode !== "off" && PACE[pace], className);
  // Un solo objeto esparcido: `inert` no pasa como atributo suelto (ver `INERT`).
  const root = {
    ...(mode === "off" ? { className: cls } : play({ now: mode === "load", className: cls })),
    "aria-hidden": true as const,
    "data-scene": name,
    "data-run": mode,
    ...INERT,
  };
  return <div {...root}>{children}</div>;
}

export type TagTone = "pending" | "confirmed" | "done" | "hold" | "insala" | "called" | "attending" | "paid" | "due";

/** El tilde de «Hecho» / «Pagado»: el trazo de `IconCheck`, que acá escala con la letra. */
export function Check() {
  return (
    <svg className={k.check} viewBox="0 0 24 24" focusable="false">
      <path d="M5 12.5 10 17l9-10" />
    </svg>
  );
}

export function Tag({ tone, check = false, className, children }: { tone: TagTone; check?: boolean; className?: string; children: ReactNode }) {
  return (
    <span className={cx(k.tag, k[tone], className)}>
      {check ? <Check /> : null}
      {children}
    </span>
  );
}

/** `color` es un token entero (`var(--sky-700)`), como los del elenco de `lib/demo-data.ts`; nunca un literal. */
export function Avatar({ initials, color }: { initials: string; color: string }) {
  return (
    <span className={k.avatar} style={{ background: color }}>
      {initials}
    </span>
  );
}

export function Monogram({ initials, className }: { initials: string; className?: string }) {
  return <span className={cx(k.monogram, className)}>{initials}</span>;
}

export function Eyebrow({ children }: { children: ReactNode }) {
  return <span className={k.eyebrow}>{children}</span>;
}

/** Renglón de lista con título, bajada y lo que vaya a la derecha (monto, pastilla). */
export function Row({
  first = false,
  lead,
  title,
  sub,
  className,
  children,
}: {
  first?: boolean;
  lead?: ReactNode;
  title: string;
  sub: string;
  className?: string;
  children?: ReactNode;
}) {
  return (
    <div className={cx(k.row, first && k.rowFirst, className)}>
      {lead}
      <div className={k.rowMain}>
        <b className={k.rowTitle}>{title}</b>
        <em className={k.rowSub}>{sub}</em>
      </div>
      {children}
    </div>
  );
}

export { k as kit };
