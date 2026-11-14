/**
 * [FC-3i] Radio «¿Quién ve los datos de cada paciente?» de General (antes «…la historia clínica…»; BC2 U-CFG): lógica pura y copy (testeable sin DOM:
 * el repo no tiene entorno de DOM en los tests de render, así que lo que decide un click vive acá).
 *
 * Archivo aparte de `mis-fichas-logic.ts` a propósito: lo que importan los DOS chunks (General y «Mis fichas») lo
 * junta webpack en un chunk compartido nuevo si pasa su `minSize`, y cada chunk nuevo suma ~20 B al runtime de TODAS
 * las rutas (/agenda no tiene margen, handoff de FC-3i1). General importa solo esto.
 */
/** Valor del radio: `own` = cada profesional ve los datos de lo suyo (default), `all` = `Tenant.sharedPatientView` (datos, nunca HC). */
export type HcVisibility = "own" | "all";

export const hcVisibilityOf = (sharedPatientView: boolean): HcVisibility => (sharedPatientView ? "all" : "own");

/**
 * Qué hace el cambio del radio. Ampliar a «Todo el consultorio» abre los DATOS de cada paciente a todo el equipo clínico
 * (desde BC2 no abre historia clínica): pide confirmación (`useConfirm`). Achicar a «Cada profesional» es la opción segura y se aplica directo. Lo mismo = nada.
 */
export function hcVisibilityChange(current: HcVisibility, next: HcVisibility): "noop" | "confirm" | "apply" {
  if (current === next) return "noop";
  return next === "all" ? "confirm" : "apply";
}

/**
 * Copy del radio (hallazgo 13 de §24.2; BC2 U-CFG, ADR-046). Desde BC2 (C-HCR1/C-HCR2) `sharedPatientView` abre los
 * DATOS de los pacientes (contacto, cobertura, nacimiento, domicilio y turnos) a quien atiende, y NO la historia
 * clínica: esa es siempre de quien la escribe y se comparte a mano («Compartir mi HC con…», por ficha o por plan). Ni
 * el rol ni esta opción suman historia clínica: el Titular que atiende ve la suya y la que le compartieron (decisión 7).
 * El copy viejo («¿Quién ve la historia clínica…?», «El Titular… ve la de todos») quedó falso. `visibilityAllHint` es
 * la frase LITERAL del brief de W3. Vive con su lógica y no en `fichas-settings-copy.ts`: General importa solo esto.
 */
export const HC_VISIBILITY_COPY = {
  visibilityQuestion: "¿Quién ve los datos de cada paciente?",
  visibilityOwn: "Cada profesional, los de sus pacientes",
  visibilityOwnHint:
    "Cada profesional ve el contacto, la cobertura y los turnos de los pacientes que tiene a cargo, de los que atiende y de los que le compartieron. Recomendado.",
  visibilityAll: "Todo el consultorio",
  visibilityAllHint: "Todo el consultorio ve los datos de los pacientes. La historia clínica es siempre de quien la escribe.",
  visibilityRoles:
    // ZB-18: «…también el Titular» al final se leía ambiguo.
    "La historia clínica no depende de esta opción: cada profesional ve la que escribió y la que le compartieron. Vale también para el Titular. La Secretaria y Facturación nunca ven la historia clínica.",
  visibilityAllWarning:
    "Con esta opción todos los profesionales ven los datos de cada paciente, pero no su historia clínica: esa se sigue compartiendo desde el paciente.",
  widenTitle: "¿Mostrar los datos de todos los pacientes a todos los profesionales?",
  widenMessage:
    "Todos los profesionales que atienden en el consultorio van a ver el contacto, la cobertura, el domicilio y los turnos de cada paciente, también de los que no atienden ellos. La historia clínica sigue siendo de quien la escribe. Podés volver a «Cada profesional» cuando quieras.",
  widenConfirm: "Mostrar a todos",
  widenCancel: "Dejar como está",
  supportNote: "Como soporte no podés cambiar quién ve los datos de los pacientes: lo decide el consultorio.",
} as const;
