import type { ReactNode } from "react";
import { AgendaScene } from "@/components/scenes/agenda";
import { CajaScene } from "@/components/scenes/caja";
import { FichaScene } from "@/components/scenes/ficha";
import { MiAgendaScene } from "@/components/scenes/mi-agenda";
import { MailScene } from "@/components/scenes/notification";
import { PortalScene } from "@/components/scenes/portal";
import { ReportesScene } from "@/components/scenes/reportes";
import { CheckIcon } from "@/components/marketing/kit/parts";
import { rv } from "@/components/marketing/motion";
import { HOME_ROLES, homeRoles, type HomeFlags, type RoleId } from "./content";
import { Kicker, Titular, cx, nn, tone } from "./parts";
import s from "./home.module.css";

/**
 * GA WEB-2 HOME · «Para cada rol»: Profesional, Secretaría, Titular y Paciente, cada uno con lo que ve. Diseño:
 * `<section id="roles">` de `landing-home.html` (acordeón horizontal en escritorio, vertical en el celular).
 *
 * Sin JavaScript: son cuatro radios nativos y CSS (`.rlP:has(> .rlInput:checked)`). Con teclado se recorren con las
 * flechas, como cualquier grupo de radios; el foco se dibuja en el panel. El contenido de un rol cerrado queda fuera del
 * árbol accesible (`visibility: hidden`) y está a un radio de distancia, sin JS.
 *
 * GA WEB-HOME-R3 (pedido de Martin, 20-nov):
 *  - **El radio va DENTRO de su panel.** Antes era hermano y quedaba posicionado arriba del acordeón: al tocar un rol,
 *    el navegador enfocaba el radio y scrolleaba hasta ahí (en el celular, al principio de la lista).
 *  - **Se cierra tan prolijo como se abre.** El rótulo tiene dos caras que se funden (`.rlV` vertical, cerrado; `.rlH`
 *    horizontal, abierto), el fondo azul es una capa que se funde (`::before`) y el contenido del que se cierra se va
 *    antes de que el panel se achique.
 *
 * Las escenas van quietas (`run="off"`): tres de los cuatro paneles nacen cerrados y una escena que corre sin que se
 * la vea no cuenta nada.
 */

function scenes(id: RoleId, flags: HomeFlags): ReactNode {
  switch (id) {
    case "profesional":
      return (
        <>
          <MiAgendaScene run="off" className={s.rlMiAgenda} />
          <FichaScene className={s.rlFicha} />
        </>
      );
    case "secretaria":
      return <AgendaScene run="off" className={s.rlAgenda} />;
    case "titular":
      return (
        <>
          <CajaScene methods={false} className={s.rlCaja} />
          <ReportesScene run="off" className={s.rlReportes} />
        </>
      );
    case "paciente":
      return (
        <>
          <PortalScene run="off" framed className={s.rlPortal} />
          <MailScene run="off" deposit={flags.onlinePayments} className={s.rlMail} />
        </>
      );
  }
}

export function Roles({ flags }: { flags: HomeFlags }) {
  const c = HOME_ROLES;
  return (
    <section className={cx(s.sx, s.sec, tone("claro"))} id="roles" aria-labelledby="roles-titulo">
      <div className={s.w}>
        <div className={s.secHd}>
          <Kicker>{c.kicker}</Kicker>
          <Titular id="roles-titulo" lines={c.headline} className={s.d2} />
          <p {...rv({ className: s.lead })}>{c.lead}</p>
        </div>
        <div {...rv({ className: s.rl })} role="radiogroup" aria-labelledby="roles-titulo">
          {homeRoles(flags).map((r, i) => (
            // El radio va adentro del panel (primer hijo): el CSS lo abre con `.rlP:has(> .rlInput:checked)`.
            <article key={r.id} className={s.rlP} data-role={r.id}>
              <input className={cx("k-sr-only", s.rlInput)} type="radio" name="home-rol" id={`rol-${r.id}`} defaultChecked={i === 0} />
              <label className={s.rlTab} htmlFor={`rol-${r.id}`}>
                <span className={s.rlV}>
                  <span className={s.rlN} aria-hidden="true">
                    {nn(i)}
                  </span>
                  <b>{r.name}</b>
                </span>
                {/* La cara abierta repite el nombre en horizontal: para el lector de pantalla basta con una. */}
                <span className={s.rlH} aria-hidden="true">
                  <span className={s.rlN}>{nn(i)}</span>
                  <b>{r.name}</b>
                </span>
              </label>
              <div className={s.rlBody}>
                <div className={s.rlTxt}>
                  <h3>{r.title}</h3>
                  <ul>
                    {r.items.map((it) => (
                      <li key={it}>
                        <CheckIcon />
                        <span>{it}</span>
                      </li>
                    ))}
                  </ul>
                </div>
                <div className={s.rlSc} aria-hidden="true">
                  {scenes(r.id, flags)}
                </div>
              </div>
            </article>
          ))}
        </div>
      </div>
    </section>
  );
}
