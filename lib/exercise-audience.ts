/**
 * CF6a · EJP-K (ADR-053, contratos C-EJP1 / C-EJP3 / C-EJP14 de `wip-20/cf6-design-a.md` §A.4): piezas PURAS de la
 * audiencia de un ejercicio propio. Sin `server-only` a propósito: las importan la UI (chips, `AudienceField`, el
 * motivo de solo lectura) y el server con la MISMA regla.
 *
 * Decisión de Martin del 15-nov (ARC-K-H3 de BC4): al crear un ejercicio propio se elige «Solo yo» (`AUTHOR`) o «Todo el
 * consultorio» (`TENANT`). El autor es `Exercise.createdById` (lo escribe `createExercise` desde mayo; M37 no hace
 * backfill: un NULL queda «del consultorio»). El Titular principal y el Co-titular ven todo, y lo ajeno en solo lectura
 * (D-CF6-A24: tampoco editan un «Todo el consultorio» ajeno); si el autor ya no administra, lo administran ellos.
 *
 * Dónde vive cada parte:
 *   - el fragmento `where` por viewer (C-EJP2) es `resolveCapabilities` de `lib/plan-gating.ts`, para que la visibilidad
 *     siga en un solo punto (`gate.visibility` / `assignableExerciseWhere`); `canSeeExercise` es su espejo en memoria;
 *   - los lectores que tocan la base (autor vigente, bloqueos de privados ajenos) son `lib/exercise-audience-internal.ts`.
 */

/** Valores de `Exercise.audience` = CHECK `Exercise_audience_check` de M37. */
export const EXERCISE_AUDIENCES = ["AUTHOR", "TENANT"] as const;
export type ExerciseAudience = (typeof EXERCISE_AUDIENCES)[number];

export function isExerciseAudience(v: unknown): v is ExerciseAudience {
  return typeof v === "string" && (EXERCISE_AUDIENCES as readonly string[]).includes(v);
}

/** C-EJP13: los dos radios de «¿Quién lo ve?» y la base de los chips. Un solo texto para la UI y los mensajes. */
export const EXERCISE_AUDIENCE_LABEL: Readonly<Record<ExerciseAudience, string>> = Object.freeze({
  TENANT: "Todo el consultorio",
  AUTHOR: "Solo yo",
});

/**
 * C-EJP1: quién mira la biblioteca. `seesAll` = Titular principal o Co-titular (D-CF6-A11); `userId` = el usuario que
 * puede ser AUTOR (`null` si no crea ejercicios: Secretaria, Facturación, ADMIN, soporte, actor demo). Lo arma
 * `exerciseViewerOf` (`lib/plan-gating.ts`); nunca a mano en un write-path.
 */
export type ExerciseViewer = { readonly userId: string | null; readonly seesAll: boolean };

/**
 * Default CERRADO (§A.0 ítem 8): sin viewer solo se ve lo «Todo el consultorio». Congelado: es el default de
 * `resolveCapabilities` y un `viewer.seesAll = true` mutado acá abriría los privados de todos los callers.
 */
export const NO_VIEWER: ExerciseViewer = Object.freeze({ userId: null, seesAll: false });

/** Lo que la regla necesita de la fila. `audience` como `string`: la fila cruda de Prisma la tipa así (columna TEXT). */
export type ExerciseAudienceRow = { tenantId: string | null; audience: string; createdById: string | null };

/**
 * ¿El viewer ve esta fila? Espejo en memoria de `own(viewer)` (C-EJP2) para filas YA filtradas por consultorio; NO
 * mira el `catalogScope` (eso es `gate.visibility`). Un global (`tenantId` NULL) no tiene audiencia: M37 lo prohíbe
 * en `AUTHOR`. Igual que el SQL (`audience = 'TENANT'`), un valor fuera del CHECK se trata como privado: falla cerrado.
 * `userId` vacío no es un usuario (`createdById = ''` no tiene que abrir nada).
 */
export function canSeeExercise(viewer: ExerciseViewer, row: ExerciseAudienceRow): boolean {
  if (row.tenantId === null) return true;
  if (row.audience === "TENANT") return true;
  if (viewer.seesAll) return true;
  return !!viewer.userId && row.createdById === viewer.userId;
}

/**
 * Estado del AUTOR de un ejercicio (C-EJP4, `exerciseAuthorStatesInTx`): `manages` = membresía viva en el consultorio
 * con un rol que crea ejercicios (OWNER o PRACTITIONER). Suspendido sigue siendo autor (D-CF6-A12). `null` = sin
 * autor, o un id sin membresía en el consultorio: «del consultorio».
 */
export type ExerciseAuthorState = { name: string; manages: boolean };

export type ExerciseManageVerdict = { ok: true } | { ok: false; reason: "notAuthor" };

/**
 * C-EJP3 (con D-CF6-A24): ¿el viewer puede EDITAR, ARCHIVAR o RESTAURAR este ejercicio propio (y sus imágenes)?
 *   - el autor, siempre;
 *   - el Titular principal o el Co-titular, solo si el autor ya no lo administra (sin autor, id huérfano, quitado del
 *     equipo o con un rol que no crea);
 *   - nadie más (un Profesional no administra lo ajeno, aunque sea «del consultorio»).
 * No reemplaza al gate de rol/módulo (`ownExerciseGateError`): se suma después, en la tx que escribe. El que no VE el
 * ejercicio tiene que recibir `notFound` antes de llegar acá (no confirmar que existe).
 * `viewer.userId` null nunca es autor: `null === null` no es «es mío».
 */
export function exerciseManageVerdict(
  viewer: ExerciseViewer,
  row: { createdById: string | null },
  author: ExerciseAuthorState | null | undefined
): ExerciseManageVerdict {
  if (viewer.userId && row.createdById === viewer.userId) return { ok: true };
  if (viewer.seesAll && !author?.manages) return { ok: true };
  return { ok: false, reason: "notAuthor" };
}

/** C-EJP14 (literal). */
export const EXERCISE_AUDIENCE_COPY = {
  notAuthor: "Solo quien creó este ejercicio puede editarlo, archivarlo o restaurarlo.",
  clinicOwned: "Quien lo creó ya no está en el consultorio. Lo administran el Titular y el Co-titular.",
  privateOf: (n: string) =>
    `Ese ejercicio es privado de ${n}. Pedile que lo pase a «Todo el consultorio» para poder usarlo.`,
  privateOrphan:
    "Ese ejercicio era privado de alguien que ya no está. Pedile al Titular que lo pase a «Todo el consultorio».",
  noAuthor: "Este ejercicio no tiene autor, así que queda para todo el consultorio.",
  confirmToAuthor:
    "¿Dejarlo solo para vos? Tus colegas dejan de verlo en la biblioteca y no lo van a poder agregar. Donde ya está (planes, plantillas o ejercicios compartidos) se sigue viendo.",
} as const;
