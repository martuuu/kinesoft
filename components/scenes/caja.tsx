import "server-only";
import type { CollectedMethod } from "@/lib/caja-types";
import { formatARS } from "@/lib/format";
import { PAYMENT_METHOD_LABEL, PAYMENT_METHOD_UNKNOWN } from "@/lib/payment-method";
import { Scene, cx, kit, type SceneProps } from "./kit-b";
import { cajaSceneView } from "./caja.data";
import s from "./caja.module.css";

/**
 * GA WEB-1 · Escenas II · la Caja del día con el reparto entre profesionales (`components/caja/caja-view.tsx`).
 *
 * Qué muestra: lo cobrado hoy, por medio de pago (las barras crecen al entrar) y por profesional, con lo que cada
 * uno destina y recibe. `methods={false}` es la versión corta del diseño (sin el bloque de medios), para los lugares
 * donde la escena va chica; esa versión no tiene movimiento. Comparte reloj con `CobroScene` (4,2 s).
 *
 * Anclas al producto: los medios son `PAYMENT_METHOD_LABEL` y los montos `formatARS`. Los rótulos de la pantalla
 * («Cobrado hoy», «Por medio de pago», «Cobrado por profesional», las columnas) viven en `CAJA_COPY` y en el JSX de
 * `caja-view.tsx`, que es un componente y no se importa: van copiados acá y el test los compara contra el original.
 */

export const CAJA_SCENE_COPY = {
  title: "Caja",
  day: "Día",
  month: "Mes",
  eyebrow: "Cobrado hoy",
  count: (n: number) => (n === 1 ? "1 cobro" : `${n} cobros`),
  methodsTitle: "Por medio de pago",
  tableCaption: "Cobrado por profesional",
  columns: { practitioner: "Profesional", gross: "Total", given: "Destina", received: "Recibe", net: "Neto" },
  totalRow: "Total",
} as const;

/** Igual que `methodLabel` de `caja-view.tsx`: un cobro viejo sin medio se lee «Sin informar». */
const methodLabel = (m: CollectedMethod) => (m === "UNKNOWN" ? PAYMENT_METHOD_UNKNOWN : PAYMENT_METHOD_LABEL[m]);

/** Un monto en $ 0 se ve, pero apagado: que alguien no destine nada es un dato, no un hueco (como en la caja real). */
function Amount({ cents, className }: { cents: number; className?: string }) {
  return <td className={cx(s.td, cents === 0 && s.zero, className)}>{formatARS(cents)}</td>;
}

export function CajaScene({ methods = true, className, soft, run }: SceneProps & { methods?: boolean }) {
  const v = cajaSceneView();
  const { rows, total } = v;
  const c = CAJA_SCENE_COPY;
  return (
    // Sin el bloque de medios no hay nada atado a `--p`: no hace falta el reloj.
    <Scene name="caja" soft={soft} run={run} still={!methods} pace="medium" className={cx(s.root, className)}>
      <div className={kit.top}>
        <b className={kit.topTitle}>{c.title}</b>
        <span className={kit.seg}>
          <span className={cx(kit.segItem, kit.segOn)}>{c.day}</span>
          <span className={kit.segItem}>{c.month}</span>
        </span>
        <span className={kit.when}>{v.day}</span>
      </div>
      <div className={s.kpi}>
        <span className={s.kpiLabel}>{c.eyebrow}</span>
        <span className={s.kpiValue}>{formatARS(v.totalCents)}</span>
        <span className={s.kpiCount}>{c.count(v.count)}</span>
      </div>
      {methods ? (
        <div className={s.methods}>
          <span className={s.blockTitle}>{c.methodsTitle}</span>
          {v.methods.map((m) => (
            <div key={m.method} className={s.method}>
              <span className={s.methodName}>{methodLabel(m.method)}</span>
              <span className={s.bar}>
                <span className={s.barFill} style={{ width: `${m.share}%` }} />
              </span>
              <span className={s.methodAmount}>{formatARS(m.cents)}</span>
            </div>
          ))}
        </div>
      ) : null}
      <table className={s.table}>
        <caption className={s.caption}>{c.tableCaption}</caption>
        <thead>
          <tr>
            <th className={cx(s.th, s.thFirst)}>{c.columns.practitioner}</th>
            <th className={s.th}>{c.columns.gross}</th>
            <th className={s.th}>{c.columns.given}</th>
            <th className={s.th}>{c.columns.received}</th>
            <th className={cx(s.th, s.last)}>{c.columns.net}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.id}>
              <td className={cx(s.td, s.tdFirst)}>{r.name}</td>
              <Amount cents={r.gross} />
              <Amount cents={r.given} />
              <Amount cents={r.received} />
              <Amount cents={r.net} className={s.last} />
            </tr>
          ))}
          <tr className={s.total}>
            <td className={cx(s.td, s.tdFirst)}>{c.totalRow}</td>
            <Amount cents={total.gross} />
            <Amount cents={total.given} />
            <Amount cents={total.received} />
            <Amount cents={total.net} className={s.last} />
          </tr>
        </tbody>
      </table>
    </Scene>
  );
}
