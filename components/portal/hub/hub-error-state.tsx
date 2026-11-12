/**
 * [PP-UI-HUB] «No pudimos cargar tus turnos» (prototipo «Error (hub)»). Módulo aparte y sin hooks: lo monta el
 * `error.tsx` del hub (cliente) y así su isla no arrastra los demás estados del hub.
 */
import { IconAlert, IconRefresh } from "./icons";
import s from "./hub.module.css";

export function HubErrorState({ onRetry, digest }: { onRetry?: () => void; digest?: string }) {
  return (
    <div className={s.center} role="alert">
      <div className={s.empty}>
        <div className={`${s.emptyIco} ${s.emptyIcoDanger}`}>
          <IconAlert />
        </div>
        <h2>No pudimos cargar tus turnos</h2>
        <p>Es un problema nuestro, no de tu celular. Probá de nuevo en un momento.</p>
        {onRetry ? (
          <button type="button" className={`${s.btn} ${s.btnPrimary}`} onClick={onRetry}>
            <IconRefresh />
            Probar de nuevo
          </button>
        ) : null}
        {/* El código que Next deja en el log del server: con esto se encuentra el error (nunca el mensaje). */}
        {digest ? <p style={{ fontSize: 12 }}>Código: {digest}</p> : null}
      </div>
    </div>
  );
}
