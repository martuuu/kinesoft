import "server-only";
import { IMPORT_BADGES } from "@/lib/patient-import/badges";
import { IMPORT_COPY, IMPORT_FIELD_LABELS, IMPORT_TABS, type ImportTabKey } from "@/lib/patient-import/copy";
import { Avatar, Eyebrow, Row, Scene, Tag, cx, kit, type SceneProps, type StillSceneProps } from "./kit-b";
import { IMPORTAR_MAPPING, IMPORTAR_SUMMARY, PLANILLA, PLANILLA_ROW_COUNT, importarRows } from "./importar.data";
import s from "./importar.module.css";

/**
 * GA WEB-1 · Escenas II · «Importá tus pacientes y seguí trabajando»: la planilla que trae el consultorio
 * (`PlanillaScene`) y la revisión antes de importar (`ImportarScene`).
 *
 * Qué cuenta: cada columna del archivo se asigna a un dato, y antes de guardar se ve qué paciente es nuevo, a cuál
 * le falta el DNI y cuál ya estaba importado. Las piezas de la revisión aparecen de a una (reloj de 2,6 s, el
 * `--t-escena` del diseño). La entrada de las dos tarjetas (la planilla desde la derecha, la revisión desde abajo)
 * es de la composición de la página, no de la escena: en el diseño vive en el CSS de la home, atada al mismo `--p`.
 *
 * Anclas al producto (`lib/patient-import/copy.ts`, el copy único de Importar): el título es `IMPORT_COPY`, los
 * datos del paciente `IMPORT_FIELD_LABELS`, «Falta DNI» es `IMPORT_BADGES` y los grupos son las pestañas reales
 * (`IMPORT_TABS`: «Nuevos», «Ya importados»). El diseño decía «Revisá antes de confirmar».
 */

const tabLabel = (key: ImportTabKey) => IMPORT_TABS.find((t) => t.key === key)?.label ?? "";
/**
 * La pastilla de una fila nombra su pestaña en singular («Nuevos» → «Nuevo», «Ya importados» → «Ya importado»). Sale
 * de la etiqueta real para que un renombre de la pestaña llegue acá; el test fija que el recorte da esos dos textos.
 */
export const rowTagLabel = (key: ImportTabKey) => tabLabel(key).replace(/s$/, "");

/** Una pieza por paso de la aparición: 4 columnas, 3 pacientes y el resumen. */
const STEP = [s.step1, s.step2, s.step3, s.step4, s.step5, s.step6, s.step7, s.step8];

function Arrow() {
  return (
    <svg className={s.arrow} viewBox="0 0 14 14" focusable="false">
      <path d="M2 7h9M8 3.5 11.5 7 8 10.5" />
    </svg>
  );
}

/** La planilla tal cual llega. Lámina quieta. */
export function PlanillaScene({ className, soft }: StillSceneProps) {
  return (
    <Scene name="planilla" soft={soft} still className={cx(s.sheet, className)}>
      <div className={s.sheetHead}>
        <span className={s.sheetFile}>{PLANILLA.file}</span>
        <span className={s.sheetCount}>{PLANILLA_ROW_COUNT} filas</span>
      </div>
      <table className={s.sheetTable}>
        <thead>
          <tr>
            {PLANILLA.columns.map((c) => (
              <th key={c} className={cx(s.cell, s.cellHead)}>
                {c}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {PLANILLA.rows.map((row, i) => (
            <tr key={i}>
              {row.map((cell, j) => (
                <td key={j} className={cx(s.cell, cell.flag && s.cellFlag)}>
                  {cell.v}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </Scene>
  );
}

export function ImportarScene({ className, soft, run }: SceneProps) {
  const n = IMPORTAR_MAPPING.length;
  const rows = importarRows();
  return (
    <Scene name="importar" soft={soft} run={run} className={cx(kit.pad, s.review, className)}>
      <Eyebrow>
        {IMPORT_COPY.pageTitle} · {IMPORT_COPY.previewTitle}
      </Eyebrow>
      <div className={s.map}>
        {IMPORTAR_MAPPING.map((m, i) => (
          <div key={m.column} className={cx(s.mapRow, STEP[i])}>
            <span className={s.mapFrom}>{m.column}</span>
            <Arrow />
            <b className={s.mapTo}>{m.fields.map((f) => IMPORT_FIELD_LABELS[f]).join(" · ")}</b>
          </div>
        ))}
      </div>
      {rows.map((row, i) => (
        <Row
          key={row.name}
          className={STEP[n + i]}
          lead={<Avatar initials={row.initials} color={row.color} />}
          title={row.name}
          sub={row.dni ? `${IMPORT_FIELD_LABELS.documentId} ${row.dni} · ${row.coverage}` : row.coverage}
        >
          {row.dni === null ? (
            <Tag tone="hold">{IMPORT_BADGES.missingDni}</Tag>
          ) : (
            <Tag tone={row.tab === "new" ? "done" : "pending"}>{rowTagLabel(row.tab)}</Tag>
          )}
        </Row>
      ))}
      <div className={cx(s.summary, STEP[n + rows.length])}>
        <Tag tone="done">
          {IMPORTAR_SUMMARY.new} {tabLabel("new").toLowerCase()}
        </Tag>
        <Tag tone="hold">{IMPORTAR_SUMMARY.review} para revisar</Tag>
        <Tag tone="pending">
          {IMPORTAR_SUMMARY.imported} {tabLabel("imported").toLowerCase()}
        </Tag>
      </div>
    </Scene>
  );
}
