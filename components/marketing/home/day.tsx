import type { ReactNode } from "react";
import { CajaScene } from "@/components/scenes/caja";
import { CobroScene } from "@/components/scenes/cobro";
import { MailScene, PushScene } from "@/components/scenes/notification";
import { RecepcionScene, TvScene } from "@/components/scenes/recepcion";
import { StripAgendaScene } from "@/components/scenes/strip-agenda";
import { TurneroScene } from "@/components/scenes/turnero";
import { play, rv } from "@/components/marketing/motion";
import { HOME_DAY, homeDayPanels, type DayPanelId, type HomeFlags } from "./content";
import { Fin, Kicker, Titular, cx, tone, type Tone } from "./parts";
import s from "./home.module.css";

/**
 * GA WEB-2 HOME · «Un día en tu consultorio»: un turno de punta a punta en cuatro paneles (reserva online → aviso →
 * llegada y sala → cobro y caja), cada uno con su fondo y sus dos escenas. Diseño: `<section class="day">` de
 * `landing-home.html`.
 *
 * **Diferencia con el prototipo, a propósito:** allá los paneles eran una tira horizontal en escritorio y un mazo en el
 * celular, movidos por una isla propia de 1,4 kB que además corría el reloj de cada panel. Esta tanda no suma islas
 * (brief de la corrida 5: las únicas son `reveal`, `page-enter`, `mobile-nav` y el form de contacto), así que va la
 * composición que el mismo prototipo muestra sin JS o con movimiento reducido: paneles apilados, la hora quieta y cada
 * par de escenas que corre al entrar en pantalla.
 *
 * - Cada panel es una `<section>` suelta (el componente devuelve un fragmento): `PageEnter` anima el contenido de cada
 *   sección y deja el fondo quieto, y eso exige que las secciones sean sus hijas directas.
 * - Las dos escenas de un panel cuentan lo mismo, así que comparten reloj: van en `run="off"` adentro de un contenedor
 *   con `play()`, que mueve `--p` para las dos (lo que recomienda `components/scenes/kit-b.tsx`).
 * - HD-18: la pantalla de TV y el aviso de la seña solo aparecen con su flag prendido.
 */

const TONE: Record<DayPanelId, Tone> = { reserva: "claro", aviso: "sky", llegada: "app", cobro: "navy" };

function scenes(id: DayPanelId, flags: HomeFlags): ReactNode {
  switch (id) {
    case "reserva":
      return (
        <>
          <TurneroScene run="off" deposit={flags.onlinePayments} className={s.pnPhone} />
          <StripAgendaScene run="off" soft className={s.pnStrip} />
        </>
      );
    case "aviso":
      return (
        <>
          <PushScene run="off" deposit={flags.onlinePayments} className={s.pnLock} />
          <MailScene run="off" deposit={flags.onlinePayments} className={s.pnMail} />
        </>
      );
    case "llegada":
      return (
        <>
          <RecepcionScene run="off" soft className={s.pnRecep} />
          {flags.tvDisplay ? <TvScene run="off" className={s.pnTv} /> : null}
        </>
      );
    case "cobro":
      return (
        <>
          <CobroScene run="off" className={s.pnCobro} />
          <CajaScene run="off" className={s.pnCaja} />
        </>
      );
  }
}

export function Day({ flags }: { flags: HomeFlags }) {
  const c = HOME_DAY;
  const panels = homeDayPanels(flags);
  return (
    <>
      <section className={cx(s.sx, s.dayIntro, tone("navy"))} id="dia" aria-labelledby="dia-titulo">
        <div className={s.w}>
          <Kicker>{c.kicker}</Kicker>
          <Titular id="dia-titulo" lines={c.headline} outline={1} className={s.dayTitle} />
          <div {...rv({ className: s.dayFoot })}>
            <p className={s.lead}>{c.lead}</p>
            <ol className={s.dayTimes} aria-hidden="true">
              {panels.map((p) => (
                <li key={p.id}>{p.time}</li>
              ))}
            </ol>
          </div>
        </div>
      </section>

      {panels.map((p) => (
        <section key={p.id} className={cx(s.sx, s.pn, tone(TONE[p.id]))} data-panel={p.id} aria-labelledby={`dia-${p.id}`}>
          <span className={s.pnHr} aria-hidden="true">
            {p.time}
          </span>
          <div className={cx(s.w, s.pnIn)}>
            <div {...rv({ className: s.pnTxt })}>
              <p className={s.pnK}>
                <b>{p.time}</b> {p.label}
              </p>
              <h3 id={`dia-${p.id}`} className={s.pnTitle}>
                {p.title}
                <Fin />
              </h3>
              <p className={s.pnText}>{p.text}</p>
            </div>
            <div {...play({ className: s.pnSc })} data-pair={p.id} aria-hidden="true">
              {scenes(p.id, flags)}
            </div>
          </div>
        </section>
      ))}
    </>
  );
}
