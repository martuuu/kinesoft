import { Fragment, type ReactNode } from "react";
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
 * GA WEB-2 HOME · WEB-HOME-R · «Un día en tu consultorio»: un turno de punta a punta en cuatro paneles (reserva online
 * → aviso → llegada y sala → cobro y caja), cada uno con su fondo y sus dos escenas. Diseño y comportamiento:
 * `<section class="day">` de `landing-home.html` (estructura `.day-pin` › `.day-track` › `.pn` + `.pn-hold`, y
 * `.day-prog`).
 *
 * - **Escritorio (≥ 1024 × 620, con movimiento):** la sección queda fija y los paneles pasan en una tira horizontal al
 *   scrollear, con la barra de progreso; cada panel entra (texto, escenas y la hora gigante) y sus escenas avanzan con
 *   el scroll. **Celular con alto suficiente:** los paneles se apilan como un mazo (cada uno se fija arriba y el
 *   siguiente lo tapa). Lo mueve la isla `day-scroll.tsx`, cargada diferida por `DayScrollLoader`: pone `day-hz` /
 *   `day-deck` en el `<html>` y el CSS (`home.module.css`, «Un día») hace el resto.
 * - **Sin JS, con movimiento reducido o en una ventana baja:** paneles apilados normales, todo visible; cada par de
 *   escenas corre una vez al entrar en pantalla (`play()`) o se ve terminado.
 * - Es UNA `<section>`: `PageEnter` anima su hijo directo (el marco) en la navegación interna.
 * - Las dos escenas de un panel cuentan lo mismo y comparten reloj: van en `run="off"` adentro de `.pnSc`, que recibe
 *   `--p` (de `play()` o de la isla). `data-e` marca lo que la isla corre al entrar un panel; `data-clock`, las horas
 *   que corren los 3 minutos previos mientras pasa la escena (sin isla quedan en su hora).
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
    <section className={cx(s.sx, s.day)} id="dia" aria-labelledby="dia-titulo" data-day="">
      <div className={s.dayPin}>
        <div className={s.dayTrack} data-day-track="">
          <div className={cx(s.pn, s.pnIntro, tone("navy"))}>
            <div>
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
          </div>

          {panels.map((p) => (
            <Fragment key={p.id}>
              <article
                className={cx(s.pn, tone(TONE[p.id]))}
                data-panel={p.id}
                data-scrub=""
                aria-labelledby={`dia-${p.id}`}
              >
                <span className={s.pnHr} aria-hidden="true" data-e="hr" data-clock={p.time}>
                  {p.time}
                </span>
                <div className={s.pnIn}>
                  <div className={s.pnTxt} data-e="txt">
                    <p className={s.pnK}>
                      <b data-clock={p.time}>{p.time}</b> {p.label}
                    </p>
                    <h3 id={`dia-${p.id}`} className={s.pnTitle}>
                      {p.title}
                      <Fin />
                    </h3>
                    <p className={s.pnText}>{p.text}</p>
                  </div>
                  <div {...play({ className: s.pnSc })} data-pair={p.id} data-e="sc" aria-hidden="true">
                    {scenes(p.id, flags)}
                  </div>
                </div>
              </article>
              <div className={s.pnHold} data-hold="" aria-hidden="true" />
            </Fragment>
          ))}
        </div>
        <div className={s.dayProg} data-day-prog="" aria-hidden="true">
          {panels.map((p) => (
            <i key={p.id}>
              <span />
            </i>
          ))}
        </div>
      </div>
    </section>
  );
}
