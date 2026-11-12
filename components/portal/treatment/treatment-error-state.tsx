/**
 * [PP-UI-TRT] Error de una pantalla de «Tratamiento» (como «Error (hub)» del prototipo PP0). Queda DENTRO del marco del
 * consultorio (marca y barra siguen: falló la page, no el layout), así el paciente puede ir a otra pestaña. Módulo sin
 * hooks: lo montan los `error.tsx` (cliente) de tratamiento, ejercicios y documentos. Nunca muestra `error.message`
 * (puede traer texto de la base); sí el `digest`, que es lo que Next deja en el log del server.
 */
import { IconAlert, IconRefresh } from "./icons";
import { TREATMENT_COPY as COPY } from "./treatment-copy";
import clinic from "@/components/portal/clinic/clinic.module.css";
import s from "./treatment.module.css";

export function TreatmentErrorState({ onRetry, digest }: { onRetry?: () => void; digest?: string }) {
  return (
    <div className={clinic.card} role="alert">
      <div className={s.empty}>
        <span className={s.emptyIco} data-tone="danger" aria-hidden="true">
          <IconAlert />
        </span>
        <h2>{COPY.error.title}</h2>
        <p>{COPY.error.text}</p>
        {onRetry ? (
          <button type="button" className={clinic.btn} data-variant="primary" onClick={onRetry}>
            <IconRefresh />
            {COPY.error.retry}
          </button>
        ) : null}
        {digest ? (
          <p style={{ fontSize: 12 }}>
            {COPY.error.code} {digest}
          </p>
        ) : null}
      </div>
    </div>
  );
}
