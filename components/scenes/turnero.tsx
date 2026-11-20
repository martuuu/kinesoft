import "server-only";
import type { ReactNode } from "react";
import { play } from "@/components/marketing/motion";
import { turneroPickView, turneroSceneView } from "./turnero.data";
import s from "./turnero.module.css";

/**
 * [GA WEB-1 · Escenas I] Escenas del turnero público para la landing (plan «GA» §5.2; diseño aprobado: LAB-4,
 * `brand-kit/prototipos/lab-4-sistema/`, `phoneTurnero` y `turneroPick` de `_fuente/scenes.mjs`).
 *
 * Qué es una escena: un dibujo de una pantalla del producto, con los rótulos reales y datos ficticios. NO monta los
 * componentes del turnero (son cliente: traerían su JS a la landing, que tiene presupuesto cero para esto).
 *
 * Contrato (lo fija `tests/unit/ga-web1-scenes-a.test.ts`):
 *  - Server component (`server-only`): cero JS propio. Sin `href`, sin `"use client"`, sin hex (tokens de globals.css).
 *  - La raíz va `aria-hidden` + `inert`: es una ilustración. El texto que la explica lo pone quien la monta.
 *  - Tamaño: todo se mide en `--sc-u` (1 px del diseño; `app/globals.css`, WEB-0 D). Quien la monta la agranda con
 *    `--sc-u` en su contenedor o en `className` (el `zoom` del prototipo: `zoom: 1.26` = `--sc-u: 1.26px`).
 *  - Movimiento: las piezas son función de `--p` (0 → 1, registrada en globals.css). Quién mueve `--p` lo dice `run`,
 *    como en `agenda.tsx`, y lo resuelve la base de WEB-0 D (`play()` de `components/marketing/motion.ts`):
 *      · `"view"` (default): la raíz lleva `data-play`; la isla `Reveal` la marca al entrar en pantalla y `--p` corre
 *        una vez. El estado oculto solo existe bajo `html[data-motion]` y sin movimiento reducido: sin JS se ve la
 *        escena terminada, y si ya estaba a la vista al cargar (`data-inview="0"`) no se reinicia.
 *      · `"load"`: corre sola al montar (primera pantalla).
 *      · `"off"`: no mueve nada y obedece al `--p` que herede (1 = terminada). Es la forma de que dos escenas
 *        compartan reloj: las dos en `"off"` adentro de un contenedor con `{...play()}` (el celular y la agenda de
 *        «Reserva online»), o de atarla al scroll.
 */

/**
 * `inert` va como atributo crudo con valor vacío. Los tipos (`react/experimental`, que referencia Next) lo declaran
 * booleano, pero ni React 18.3.1 ni el React que Next 14.2 trae adentro conocen el atributo: con `true` lo descartan
 * como «booleano en atributo desconocido» y la escena quedaría enfocable. El `Record` evita que TypeScript lo compare
 * con ese tipo. Se revisa al pasar a React 19 (ahí `""` cuenta como falso); [GA-WEB-1A-4] mira el HTML que sale.
 */
const INERT: Record<string, string> = { inert: "" };

export type SceneProps = {
  /** Clase de quien la monta: posición, ancho y `--sc-u`. */
  className?: string;
  /** Quién mueve `--p`: al entrar en pantalla (default), al montar, o nadie (hereda). */
  run?: "view" | "load" | "off";
};

const cx = (...parts: Array<string | false | null | undefined>) => parts.filter(Boolean).join(" ");

/**
 * Props de la raíz de toda escena de este grupo (turnero, portal, avisos). `still` = la escena no tiene piezas atadas
 * a `--p`: no pide reloj aunque `run` diga otra cosa (y la isla no gasta un observador en ella).
 */
export function sceneRootProps(name: string, p: SceneProps, opts: { extra?: string; still?: boolean } = {}) {
  const run = opts.still ? "off" : (p.run ?? "view");
  const className = cx(s.scene, opts.extra, p.className);
  return {
    ...(run === "off" ? { className } : play({ now: run === "load", className })),
    "aria-hidden": true as const,
    "data-scene": name,
    // Como `agenda.tsx` y `kit-b.tsx` (corrida 4b, API unificada): el modo efectivo queda a la vista en el HTML.
    "data-run": run,
    ...INERT,
  };
}

/** Monograma del consultorio (el turnero y el portal lo muestran cuando no hay logo). */
export function ClinicMark({ initials }: { initials: string }) {
  return <span className={s.mark}>{initials}</span>;
}

/** Marca + nombre del consultorio arriba de la pantalla (turnero y portal). */
export function ClinicBar({ name, initials }: { name: string; initials: string }) {
  return (
    <div className={s.bar}>
      <ClinicMark initials={initials} />
      <span className={s.barName}>{name}</span>
    </div>
  );
}

/**
 * La pantalla del celular. El marco es la raíz de la escena (`PHONE`): una caja menos, y la escena mide lo que mide el
 * celular. `bare`: sin relleno ni degradé (la escena de adentro, el portal, trae los suyos).
 */
export function PhoneScreen({ bare = false, children }: { bare?: boolean; children: ReactNode }) {
  return (
    <div className={s.screen} data-bare={bare ? "" : undefined}>
      {children}
    </div>
  );
}

/** Clase del marco de celular, para la raíz de una escena (`sceneRootProps(..., { extra: PHONE })`). */
export const PHONE: string = s.phone;

/** Avatar de iniciales. El color es un token (`var(--sky-700)`), como viene en `lib/demo-data.ts`: nunca un hex. */
function Avatar({ color, children }: { color: string; children: ReactNode }) {
  return (
    <span className={s.avatar} style={{ background: color }}>
      {children}
    </span>
  );
}

function Slots({ slots, cols, animated = false }: { slots: { time: string; picked: boolean }[]; cols: 3 | 4; animated?: boolean }) {
  return (
    <div className={s.slots} data-cols={cols}>
      {slots.map((x) =>
        x.picked && animated ? (
          // El horario elegido: el botón de base y, encima, el estado elegido que aparece con `--p`.
          <span key={x.time} className={cx(s.slot, s.slotPick)} data-t={x.time}>
            {x.time}
          </span>
        ) : (
          <span key={x.time} className={s.slot} data-on={x.picked ? "" : undefined}>
            {x.time}
          </span>
        ),
      )}
    </div>
  );
}

const Check = () => (
  <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <path d="M3.5 8.4 6.6 11.5 12.5 4.9" />
  </svg>
);

const LinkIcon = () => (
  <svg viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round">
    <path d="M6 8a2.6 2.6 0 0 0 3.7 0l2-2A2.6 2.6 0 0 0 8 2.3l-.7.7M8 6a2.6 2.6 0 0 0-3.7 0l-2 2A2.6 2.6 0 0 0 6 11.7l.7-.7" />
  </svg>
);

/**
 * El turnero en el celular del paciente: elige el horario (0,10), se completa el resumen (0,20), se enciende el botón
 * (0,28) y sube la confirmación con la seña pagada (0,42 → 0,62). Los tiempos son los de LAB-4, en fracción de `--p`.
 * `deposit={false}`: sin cobro online (botón «Confirmar turno» y confirmación sin seña), para el deploy con los cobros
 * apagados.
 */
export function TurneroScene({ deposit = true, ...props }: SceneProps & { deposit?: boolean }) {
  const v = turneroSceneView({ deposit });
  return (
    <div {...sceneRootProps("turnero", props, { extra: PHONE })}>
      <PhoneScreen>
        <ClinicBar name={v.clinic.name} initials={v.clinic.initials} />
        <div className={s.steps}>
          {v.steps.map((st, i) => (
            <span key={i} data-s={st} />
          ))}
        </div>
        <div className={s.title}>{v.title}</div>
        <div className={s.sub}>{v.sub}</div>
        <div className={s.days}>
          {v.days.map((d) => (
            <span key={d.label} data-on={d.on ? "" : undefined}>
              {d.label}
            </span>
          ))}
        </div>
        <Slots slots={v.slots} cols={3} animated />
        <div className={s.sum}>
          <div className={s.sumK}>{v.summary.title}</div>
          <div className={s.sumRow}>
            <span>{v.summary.practitioner.label}</span>
            <span className={s.sumV}>{v.summary.practitioner.value}</span>
          </div>
          <div className={s.sumRow}>
            <span>{v.summary.when.label}</span>
            <span className={cx(s.sumV, s.sumWhen)}>{v.summary.when.value}</span>
          </div>
        </div>
        <div className={s.cta}>{v.cta}</div>
        <div className={s.ok}>
          <span className={s.check}>
            <Check />
          </span>
          <div className={s.okTitle}>{v.result.title}</div>
          <div className={s.okLead}>{v.result.lead}</div>
          <div className={s.okRows}>
            {v.result.rows.map((r) => (
              <div key={r.label} className={s.okRow}>
                <span>{r.label}</span>
                <span className={s.okV}>{r.value}</span>
              </div>
            ))}
          </div>
        </div>
      </PhoneScreen>
    </div>
  );
}

/**
 * La tarjeta del módulo «Turnero online»: el link propio, con quién atenderse y una fila de horarios. Estática (no
 * tiene piezas atadas a `--p`). `soft` = sombra baja, para fondos claros (Claro, App), como en las otras escenas.
 */
export function TurneroPickScene({ soft = false, ...props }: SceneProps & { soft?: boolean }) {
  const v = turneroPickView();
  return (
    <div {...sceneRootProps("turnero-pick", props, { extra: s.card, still: true })} data-soft={soft ? "" : undefined}>
      <div className={s.link}>
        <LinkIcon />
        <span>{v.link}</span>
      </div>
      <div className={s.eyebrow}>{v.title}</div>
      {v.options.map((o, i) => (
        <div key={o.name} className={s.row} data-first={i === 0 ? "" : undefined}>
          <Avatar color={o.color}>{o.avatar}</Avatar>
          <div className={s.rowMain}>
            <span className={s.rowName}>{o.name}</span>
            <span className={s.rowSub}>{o.sub}</span>
          </div>
          {o.chosen ? <span className={s.tag}>{v.chosenLabel}</span> : null}
        </div>
      ))}
      <Slots slots={v.slots} cols={4} />
    </div>
  );
}
