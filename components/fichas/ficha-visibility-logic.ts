/**
 * BC2 W3 · U-FICHA (ADR-046; `wip-20/bc-design-hcr.md` C-HCR2, C-HCR4, C-HCR5, C-HCR6) · lógica PURA de «quién ve
 * esta ficha» en el formulario y en la línea de tiempo. Sin React ni DOM (`tests/unit/hcr-u-ficha-logic.test.ts`).
 *
 * Por qué aparte de `fichas-copy.ts`: ese archivo viaja en el first load de `/pacientes/[id]` (lo importa el shell del
 * perfil) y el brief de W3 no deja sumar nada ahí. Todo lo de acá lo leen módulos diferidos (`ficha-form.tsx`,
 * `ficha-timeline-parts.tsx`, ambos en el chunk `hc-ssr-parts`).
 *
 * La barrera es siempre el server: las lecturas ya llegan filtradas por el resolver (C-HCR3) y las actions responden
 * su copy. Acá solo se decide qué se OFRECE y cómo se dice, con lo que ya viene en el DTO (sin ensancharlo).
 */
import type { ClinicalNoteDTO, PatientClinicalHome, TimelineSessionDTO } from "@/lib/clinical-notes-types";
import type { ClinicalGrantPerson, ClinicalVisibilityValue } from "@/components/clinical-share/types";
import { visibilityGranteeIds } from "@/components/clinical-share/logic";

export const FICHA_VISIBILITY_COPY = {
  /** Literales del brief de BC2 (los busca el QA «HCR»). */
  onlyMe: "Solo yo",
  sharedWith: "Compartida con…",
  pending: "Pendiente de confirmar",
  legend: "Quién la ve",
  change: "Cambiar",
  hide: "Listo",
  /**
   * Línea de una ficha de otro profesional que me compartieron. ZB-17: la tarjeta ya muestra el autor; «Compartida por
   * <autor>» lo repetía. Mismo patrón que «Compartido con vos» de Archivos.
   */
  sharedBy: "Compartida con vos",
  /** Custodia (C-HCR7): la historia clínica de quien se fue quedó a cargo de quien mira. */
  custodyOf: (name: string) => `De ${name} · a tu cargo`,
  sharedWithNames: (names: readonly string[]) =>
    names.length <= 2 ? `Compartida con ${names.join(" y ")}` : `Compartida con ${names[0]} y ${names.length - 1} más`,
  /** Atajo AUTHOR («Compartir mi HC con…»): lo nuevo también lo ven, sin elegirlo acá. */
  // ZB-7: «Sara también la ve: le compartiste…» (antes «Además la ve Sara: tiene tu historia clínica… compartida»).
  viaAuthorHint: (names: readonly string[]) =>
    names.length === 1
      ? `${names[0]} también la ve: le compartiste toda tu historia clínica de este paciente.`
      : `${names.slice(0, -1).join(", ")} y ${names[names.length - 1]} también la ven: les compartiste toda tu historia clínica de este paciente.`,
  amendInherits: "La enmienda la ve la misma gente que la ficha original.",
  manage: "Quién la ve",
  manageTitle: "Quién ve esta ficha",
  loading: "Cargando…",
  loadFailed: "No pudimos cargar con quién está compartida. Probá de nuevo.",
  retry: "Reintentar",
  close: "Cerrar",
  /** La ficha se guardó pero el compartir falló: queda «Solo yo» y se dice por qué. */
  shareAfterSaveFailedTitle: "La ficha se guardó, pero quedó «Solo yo»",
  sharedAfterSave: (n: number) => (n === 1 ? "Ficha guardada y compartida" : `Ficha guardada y compartida con ${n} profesionales`),
  /**
   * C-HCR4: hay historia de otros profesionales que quien mira no ve. Sin contar cuántas ni de quién: solo que existe
   * y qué hacer (pedirla).
   */
  hiddenEmpty: "Todavía no tenés fichas de este paciente.",
  // CZ-HCU (W3-REV-6, decisión de Martin del 15-nov: «texto con acción»). Literal del brief de CZ §35.4 (d). Sigue sin
  // decir cuántas ni de quién (C-HCR4): el server manda solo `hasHiddenHistory: boolean` (CZ-HC).
  hiddenNotice: "Este paciente tiene historia clínica con otros profesionales.",
  hiddenHint: "Si la necesitás, pediles que te la compartan.",
  /** Ficha ajena en el turno del drawer (C-HCR4, HCR-R-HC-H4): genérico, sin autor. */
  bookingTakenByOther: "Este turno ya tiene una ficha.",
} as const;

export type FichaOwnership = "mine" | "custody" | "shared";

/**
 * De quién es la ficha para quien mira:
 * - `mine`: la escribió quien mira.
 * - `custody`: es de otro profesional y el server le deja enmendarla o anularla. Con PA-4 / EV2-D15 enmendados eso es
 *   SOLO el custodio (C-HCR7): un grant de registro o el atajo dan lectura, nunca `canAmend`/`canVoid`.
 * - `shared`: de otro profesional, la ve por un grant (registro, atajo o equipo del plan).
 * Sin profesional (no debería ver HC) cae en `shared`: nunca se ofrece compartir lo que no es suyo.
 */
export function fichaOwnership(
  note: Pick<ClinicalNoteDTO, "author" | "permissions">,
  viewerPractitionerId: string | null | undefined
): FichaOwnership {
  if (viewerPractitionerId && note.author.practitionerId === viewerPractitionerId) return "mine";
  if (viewerPractitionerId && (note.permissions.canAmend || note.permissions.canVoid)) return "custody";
  return "shared";
}

/** ¿Quien mira puede cambiar con quién se comparte? Autor o custodio (C-HCR5), raíz viva (una anulada no se comparte). */
export function canManageFichaShare(
  note: Pick<ClinicalNoteDTO, "author" | "permissions" | "amendsNoteId" | "voided">,
  viewerPractitionerId: string | null | undefined
): boolean {
  if (note.amendsNoteId || note.voided) return false;
  return fichaOwnership(note, viewerPractitionerId) !== "shared";
}

/**
 * Texto de la línea de visibilidad de una ficha que NO es de quien mira (la propia lleva el chip de U-VIS con los
 * destinatarios). null para la propia.
 */
export function foreignFichaLabel(
  note: Pick<ClinicalNoteDTO, "author" | "permissions">,
  viewerPractitionerId: string | null | undefined
): string | null {
  const o = fichaOwnership(note, viewerPractitionerId);
  if (o === "mine") return null;
  return o === "custody" ? FICHA_VISIBILITY_COPY.custodyOf(note.author.name) : FICHA_VISIBILITY_COPY.sharedBy;
}

/**
 * «Pendiente de confirmar» de la sesión del suplente (C-HCR6). Lo calcula el server (INT-W3: `TimelineSessionDTO.
 * pendingConfirmation`, mismo criterio que `getSessionDetail`); la UI no lo infiere. `=== true`: un DTO viejo sin el
 * campo no muestra nada (nunca se inventa un estado).
 */
export function sessionPendingConfirmation(s: TimelineSessionDTO): boolean {
  return s.pendingConfirmation === true;
}

/**
 * ¿Hay historia clínica de otros autores que quien mira no ve? (C-HCR4: el server cuenta TODO y responde un booleano,
 * sin cuántas ni de quién). El campo `hasHiddenHistory` del resumen lo agrega CZ-HC (W1 de CZ, `EXISTS` en la misma
 * sentencia del resumen). Se lee tolerante a propósito: un DTO sin el campo (caché vieja, lector que no lo trae) da
 * `false` y nunca se inventa un aviso.
 */
export function hasHiddenHistory(summary: PatientClinicalHome["summary"] | null | undefined): boolean {
  return !!summary && (summary as { hasHiddenHistory?: unknown }).hasHiddenHistory === true;
}

/** Resumen del valor del selector para la línea plegada del formulario («Solo yo» / «Compartida con Ana y 2 más»). */
export function visibilitySummary(value: ClinicalVisibilityValue, recipients: readonly ClinicalGrantPerson[]): string {
  if (value.mode !== "shared" || value.practitionerIds.length === 0) return FICHA_VISIBILITY_COPY.onlyMe;
  const byId = new Map(recipients.map((r) => [r.practitionerId, r.name]));
  const names = value.practitionerIds.map((id) => byId.get(id)).filter((n): n is string => !!n);
  // Ids que ya no están entre los destinatarios (se dio de baja mientras tanto): se cuentan igual, sin nombre.
  if (names.length === 0) return FICHA_VISIBILITY_COPY.sharedWith;
  return FICHA_VISIBILITY_COPY.sharedWithNames(names);
}

/**
 * CZ-HCU (W3-REV-5): «Compartida con…» elegido y nadie tildado. Antes el alta guardaba igual y quedaba «Solo yo» sin
 * avisar (quien eligió compartir creía que la ficha o el archivo se veía). Ahora el formulario frena el guardado con
 * `CLINICAL_SHARE_COPY.pickAtLeastOne` («Elegí al menos un profesional.», que el selector ya pinta en `aria-live`) y
 * lleva el foco a la primera casilla. Vale para fichas (`ficha-form.tsx`) y archivos (`archivos-view.tsx`). Cuenta igual
 * que lo que se manda al server (`visibilityGranteeIds`): si eso queda vacío, no hay a quién compartir.
 */
export function sharedWithoutRecipients(value: ClinicalVisibilityValue): boolean {
  return value.mode === "shared" && visibilityGranteeIds(value).length === 0;
}

/**
 * Primera casilla habilitada del selector de destinatarios (`RecipientChecklist`: ids `${idPrefix}-r-<profesional>`;
 * los que ya la ven por el atajo AUTHOR vienen deshabilitados). Recibe la raíz por parámetro: el módulo sigue sin
 * tocar globals del DOM y entra en cualquier bundle.
 */
export function firstRecipientBox(root: ParentNode | null | undefined, idPrefix: string): HTMLInputElement | null {
  if (!root) return null;
  return root.querySelector<HTMLInputElement>(`input[type="checkbox"][id^="${idPrefix}-r-"]:not(:disabled)`);
}
