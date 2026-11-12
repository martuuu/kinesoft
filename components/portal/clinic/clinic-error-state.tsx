/**
 * [PP-ZF2-1] (ZB-3) Error de una pantalla del consultorio (Inicio, Turnos, detalle, «Cambiar día y horario», Pagos,
 * Perfil). Antes solo Tratamiento, Documentos y Ejercicios tenían `error.tsx`: el resto subía al boundary de `(portal)`
 * (`RouteError`), perdía el marco, la paleta y la barra, y mostraba el `Button` del workspace con «No pudimos cargar tu
 * portal». El prototipo trae `consultorio.html#error` DENTRO de la marca: este estado queda dentro del layout del
 * consultorio (falló la page, no el layout) y el paciente puede ir a otra pestaña.
 *
 * Molde de `TreatmentErrorState`, sin hooks (lo monta `c/[slug]/error.tsx`, que es de cliente) y con el copy acá mismo:
 * el boundary viaja en el JS de TODAS las pantallas del consultorio, así que no arrastra `clinic-copy` ni otros módulos
 * (presupuesto del portal ≤ 125 kB). Nunca muestra `error.message` (puede traer texto de la base); sí el `digest`, que es
 * lo que Next deja en el log del server.
 */
import { IconAlert, IconRefresh } from "@/components/portal/treatment/icons";
import s from "./clinic.module.css";

export const CLINIC_ERROR_COPY = {
  title: "No pudimos cargar esta pantalla",
  text: "Es un problema nuestro, no de tu celular. Probá de nuevo en un momento.",
  retry: "Probar de nuevo",
  code: "Código:",
} as const;

export function ClinicErrorState({ onRetry, digest }: { onRetry?: () => void; digest?: string }) {
  return (
    <div className={s.page} data-clinic-error="">
      <div className={s.card} role="alert">
        <div className={s.empty}>
          <span className={s.emptyIco} data-tone="danger" aria-hidden="true">
            <IconAlert />
          </span>
          <h2>{CLINIC_ERROR_COPY.title}</h2>
          <p>{CLINIC_ERROR_COPY.text}</p>
          {onRetry ? (
            <button type="button" className={s.btn} data-variant="primary" onClick={onRetry}>
              <IconRefresh />
              {CLINIC_ERROR_COPY.retry}
            </button>
          ) : null}
          {digest ? (
            <p className={s.tiny}>
              {CLINIC_ERROR_COPY.code} {digest}
            </p>
          ) : null}
        </div>
      </div>
    </div>
  );
}
