import "server-only";
import { REPORTS_COPY, seriesTick } from "@/components/reportes/report-view-logic";
import { formatARS } from "@/lib/format";
import { REPORT_BLOCK_TITLES } from "@/lib/reports/report-types";
import { Eyebrow, Scene, cx, kit, type SceneProps } from "./kit-b";
import { reportesSceneView } from "./reportes.data";
import s from "./reportes.module.css";

/**
 * GA WEB-1 · Escenas II · Reportes: los ingresos de los últimos meses y la descarga a Excel.
 *
 * Qué muestra: el total del período y una barra por mes, que crecen de izquierda a derecha al entrar (reloj de
 * 2,6 s); el último mes va en el azul fuerte. No lleva comparaciones ni variaciones: una escena no promete mejoras.
 *
 * Anclas al producto (`report-view-logic.ts` es lógica y copy, no un componente): el bloque es
 * `REPORT_BLOCK_TITLES.money`, el botón `REPORTS_COPY.download` y el rótulo de cada barra `seriesTick`, el mismo de
 * los gráficos de /reportes. El diseño decía «Ingresos»: el bloque real se llama «Ingresos y caja».
 */
export function ReportesScene({ className, soft, run }: SceneProps) {
  const v = reportesSceneView();
  return (
    <Scene name="reportes" soft={soft} run={run} className={cx(kit.pad, s.root, className)}>
      <div className={s.head}>
        <div>
          <div className={s.kicker}>
            <Eyebrow>
              {REPORT_BLOCK_TITLES.money} · últimos {v.bars.length} meses
            </Eyebrow>
          </div>
          <span className={s.total}>{formatARS(v.totalCents)}</span>
        </div>
        <span className={s.download}>{REPORTS_COPY.download}</span>
      </div>
      <div className={s.bars}>
        {v.bars.map((b) => (
          <span key={b.key} className={s.bar} style={{ height: `${b.height}%` }} />
        ))}
      </div>
      <div className={s.axis}>
        {v.bars.map((b) => (
          <span key={b.key}>{seriesTick(b.key, "month")}</span>
        ))}
      </div>
    </Scene>
  );
}
