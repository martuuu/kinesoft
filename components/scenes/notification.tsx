import "server-only";
import { type PushNoticeView, mailSceneView, pushSceneView } from "./notification.data";
import { ClinicMark, type SceneProps, sceneRootProps } from "./turnero";
import s from "./notification.module.css";

/**
 * [GA WEB-1 · Escenas I] Los avisos de una reserva online (LAB-4: `lockPush`, `push` y `mailTurno` de
 * `_fuente/scenes.mjs`). Mismo contrato que `turnero.tsx` (server, `aria-hidden` + `inert`, sin `href`, medidas en
 * `--sc-u`, solo tokens, piezas en función de `--p`).
 *
 *  - `PushScene`: el celular bloqueado del profesional, con el aviso de la reserva y el de la seña.
 *  - `PushToast`: un aviso suelto, sólido, para flotar sobre otra escena (el hero).
 *  - `MailScene`: el mail de confirmación que recibe el paciente.
 */

/** El Sello C de la plataforma, como ícono de la notificación. Dibujado acá (no `KineLogo`): tiene que escalar con `--sc-u`. */
function AppIcon() {
  return (
    <span className={s.icon}>
      <svg viewBox="0 0 60 60" fill="none">
        <g transform="translate(29.4 30)">
          <path className={s.iconC} d="M6.88 -9.83A12 12 0 1 0 6.88 9.83" />
          <circle className={s.iconDot} cx="12" cy="0" r="4.4" />
        </g>
      </svg>
    </span>
  );
}

function Notice({ app, ago, notice, order, solid = false }: { app: string; ago: string; notice: PushNoticeView; order?: 0 | 1; solid?: boolean }) {
  return (
    <div className={s.notice} data-order={order} data-solid={solid ? "" : undefined}>
      <AppIcon />
      <div className={s.noticeMain}>
        <div className={s.noticeHead}>
          <span>{app}</span>
          <span>{ago}</span>
        </div>
        <div className={s.noticeTitle}>{notice.title}</div>
        <div className={s.noticeBody}>{notice.body}</div>
      </div>
    </div>
  );
}

/**
 * Pantalla bloqueada del profesional: entra el aviso de la reserva (0,12 → 0,34) y después el de la seña
 * (0,50 → 0,72). `deposit={false}` deja solo el push de la reserva (ver la nota en `notification.data.ts`).
 */
export function PushScene({ deposit = true, ...props }: SceneProps & { deposit?: boolean }) {
  const v = pushSceneView();
  const notices = deposit ? v.notices : v.notices.filter((n) => n.key !== "deposit");
  return (
    <div {...sceneRootProps("push", props, { extra: s.lock })}>
      <div className={s.clock}>{v.clock}</div>
      <div className={s.date}>{v.date}</div>
      {notices.map((n, i) => (
        <Notice key={n.key} app={v.app} ago={v.ago} notice={n} order={i === 0 ? 0 : 1} />
      ))}
    </div>
  );
}

/** El aviso de la reserva solo, sobre fondo sólido. Estático: la entrada (si la hay) la pone quien lo monta. */
export function PushToast(props: SceneProps) {
  const v = pushSceneView();
  return (
    <div {...sceneRootProps("push-toast", props, { still: true })}>
      <Notice app={v.app} ago={v.ago} notice={v.notices[0]} solid />
    </div>
  );
}

/**
 * El mail al paciente, como se ve en su casilla: quién lo manda, el turno y el botón para cambiarlo o cancelarlo.
 * Entra entero (0,30 → 0,56). `soft` = sombra baja, para fondos claros (Claro, App), como en las otras escenas.
 * `deposit={false}`: la tarjeta del turno sin la seña (deploy con los cobros online apagados).
 */
export function MailScene({ soft = false, deposit = true, ...props }: SceneProps & { soft?: boolean; deposit?: boolean }) {
  const v = mailSceneView({ deposit });
  return (
    <div {...sceneRootProps("mail", props, { extra: s.mailRoot })}>
      <div className={s.mail} data-soft={soft ? "" : undefined}>
        <div className={s.mailHead}>
          <ClinicMark initials={v.clinic.initials} />
          <div className={s.mailFrom}>
            <span className={s.mailName}>{v.clinic.name}</span>
            <span className={s.mailTo}>{v.to}</span>
          </div>
          <span className={s.mailTime}>{v.time}</span>
        </div>
        <div className={s.mailTitle}>{v.title}</div>
        <div className={s.mailBox}>
          <span className={s.mailBoxMain}>{v.box.main}</span>
          <span>{v.box.sub}</span>
        </div>
        <div className={s.mailText}>{v.policy}</div>
        <div className={s.mailActions}>
          <span className={s.mailCta}>{v.cta}</span>
        </div>
      </div>
    </div>
  );
}
