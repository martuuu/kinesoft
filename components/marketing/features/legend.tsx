import { BOOKING_STATUS_LABEL } from "@/components/ui/status-tag";
import { Tag, type TagTone } from "@/components/scenes/kit-b";
import { PAYMENT_HOLD_LABEL } from "@/lib/agenda-filters";
import { RECEPTION_ACTION_LABEL } from "@/lib/reception-state";
import { AGENDA_LEGEND, type FeatureFlags, type LegendKey } from "@/lib/marketing/modulos";
import s from "./features.module.css";

/**
 * GA WEB-2 «Funcionalidades» · leyenda de estados de la agenda (bloque «El color te dice qué pasa»).
 *
 * Los rótulos son los del producto, no copy propio: el mock de la landing anterior decía «Atendido» donde la agenda
 * dice «Hecho». Salen de `BOOKING_STATUS_LABEL` (el `StatusTag` de la agenda), de `PAYMENT_HOLD_LABEL` (reserva online
 * impaga) y de la insignia de recepción de la tarjeta del turno. «En sala» es el literal de `receptionCardBadge`
 * (`lib/agenda-client-state.ts`), que lo arma con los minutos de espera y no lo exporta suelto: `[GA-WEB2-FUN6]` lo
 * busca en ese archivo. La pastilla es la de las escenas (`Tag` de `kit-b`), con los tokens `--st-*` / `--rc-*`.
 *
 * A diferencia de una escena, esto es CONTENIDO: una lista de definiciones que el lector de pantalla lee.
 */
export const LEGEND_EN_SALA = "En sala";

const ROW: Record<LegendKey, { label: string; tone: TagTone; check?: boolean }> = {
  PENDING: { label: BOOKING_STATUS_LABEL.PENDING, tone: "pending" },
  CONFIRMED: { label: BOOKING_STATUS_LABEL.CONFIRMED, tone: "confirmed" },
  "en-sala": { label: LEGEND_EN_SALA, tone: "insala" },
  "en-atencion": { label: RECEPTION_ACTION_LABEL["en-atencion"], tone: "attending" },
  COMPLETED: { label: BOOKING_STATUS_LABEL.COMPLETED, tone: "done", check: true },
  // Ámbar, como en la agenda (`--st-noshow-*` y `--st-hold-*` comparten color).
  NO_SHOW: { label: BOOKING_STATUS_LABEL.NO_SHOW, tone: "hold" },
  hold: { label: PAYMENT_HOLD_LABEL.pendiente, tone: "hold" },
};

/** Rótulo real de cada fila (para los tests). */
export const legendLabel = (key: LegendKey) => ROW[key].label;

export function AgendaLegend({ flags }: { flags: FeatureFlags }) {
  const rows = AGENDA_LEGEND.filter((r) => (!r.when || flags[r.when]) && (!r.unless || !flags[r.unless]));
  return (
    <dl className={s.legend} data-legend="agenda">
      {rows.map((r) => (
        // `<dl>` admite un `<div>` por par; con `display: contents` no rompe la grilla de dos columnas.
        <div key={r.key} style={{ display: "contents" }}>
          <dt>
            <Tag tone={ROW[r.key].tone} check={ROW[r.key].check}>
              {ROW[r.key].label}
            </Tag>
          </dt>
          <dd>{r.text}</dd>
        </div>
      ))}
    </dl>
  );
}
