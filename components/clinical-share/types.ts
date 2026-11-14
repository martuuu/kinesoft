/**
 * BC2 W3 · U-VIS (ADR-046; `wip-20/bc-design-hcr.md` C-HCR5, D-HCR-2, D-HCR-7) · contrato PÚBLICO de
 * `components/clinical-share/*`. Lo importan U-FICHA, U-FILE, U-PAT y U-PLAN: no cambiar nombres sin avisar en
 * `wip-20/bc2-handoffs.md` «## U-VIS (W3) → U-FICHA/U-FILE/U-PAT/U-PLAN».
 *
 * Solo tipos (`import type`): este archivo no suma nada al bundle. Los DTO son los de K-GRANT
 * (`lib/clinical-grants-types.ts`): ids y nombres de profesionales, nunca contenido clínico. La lista de destinatarios
 * SIEMPRE sale del server (`listPatientClinicalGrants().recipients`: atienden, activos, distintos de quien mira): estos
 * componentes no la ensanchan, solo sacan al autor y marcan a quien ya lo ve.
 */
import type {
  ClinicalGrantDTO,
  ClinicalGrantPerson,
  ClinicalGrantRevokeAllResult,
  ClinicalGrantShareResult,
  PatientClinicalGrantsView,
} from "@/lib/clinical-grants-types";

export type {
  ClinicalGrantDTO,
  ClinicalGrantPerson,
  ClinicalGrantRevokeAllResult,
  ClinicalGrantShareResult,
  PatientClinicalGrantsView,
};

/** Qué se comparte de a uno desde la UI. `NOTE` = la RAÍZ de la ficha (una enmienda comparte la raíz). */
export type ClinicalShareRecordKind = "NOTE" | "FILE";

/**
 * De qué se habla en el copy (género y sustantivo): «Compartida» (ficha, historia clínica) / «Compartido» (archivo,
 * plan). Solo cambia textos, nunca reglas.
 */
export type ClinicalShareSubject = "NOTE" | "FILE" | "HC" | "PLAN";

/**
 * Valor del selector «Solo yo» / «Compartida con…». `private` es el default de todo registro nuevo (decisión 8).
 * `shared` con la lista vacía se trata como `private` (`visibilityGranteeIds` devuelve `[]`).
 */
export type ClinicalVisibilityValue =
  | { mode: "private" }
  | { mode: "shared"; practitionerIds: string[] };

/** Selector controlado (formularios: alta de ficha, «Más datos» de la ficha rápida, subir archivo). No guarda nada. */
export type ClinicalVisibilitySelectorProps = {
  value: ClinicalVisibilityValue;
  onChange: (next: ClinicalVisibilityValue) => void;
  /** `listPatientClinicalGrants().recipients` tal cual (el selector saca al autor por las dudas). */
  recipients: readonly ClinicalGrantPerson[];
  /** Autor del registro (quien mira, o el autor del que es custodio): nunca aparece como destinatario. */
  authorPractitionerId: string | null;
  /**
   * Quienes YA lo ven (grant del registro o atajo «Compartir mi HC con…»): salen marcados y deshabilitados con «Ya lo
   * ve». Para un registro nuevo, los del atajo del autor (`viaAuthor` de `recordShareState`).
   */
  alreadySeeingIds?: readonly string[];
  subject?: ClinicalShareSubject;
  disabled?: boolean;
  /** Prefijo de ids del DOM (para `label`/`aria-*` cuando hay más de un selector en pantalla). Default `useId()`. */
  idPrefix?: string;
  /** Título del grupo. Default «Quién la ve» / «Quién lo ve» según `subject`. */
  legend?: string;
};

/** Chip compacto de estado: «Solo yo» / «Compartida con 2» (los nombres van en `title` y en el texto para lectores). */
export type ClinicalShareChipProps = {
  /** Quienes lo ven además del autor (grants del registro ∪ atajo), sin repetir. */
  grantees: readonly ClinicalGrantPerson[];
  subject?: ClinicalShareSubject;
  size?: "sm" | "md";
};

/**
 * Lista «Compartida con» con «Dejar de compartir» por destinatario (`revokeClinicalGrant`, `useConfirm` ANTES del
 * await). Los que lo ven por el atajo salen sin botón (se cortan con «Dejar de compartir todo» desde el paciente).
 */
export type ClinicalShareListProps = {
  /** Grants que quien mira puede revocar (de `listPatientClinicalGrants().grants`, ya filtrados por registro). */
  grants: readonly ClinicalGrantDTO[];
  /** Quienes lo ven por el atajo AUTHOR del autor (solo lectura). */
  viaAuthor?: readonly ClinicalGrantPerson[];
  subject?: ClinicalShareSubject;
  /** Sin escritura (consultorio en solo lectura, quien mira no es autor ni custodio): sin botones. */
  readOnly?: boolean;
  /** Después de revocar: el caller recarga (`usePatientClinicalGrants().reload`) o parchea. */
  onChanged?: () => void;
};

/**
 * Panel de un registro YA guardado (ficha raíz o archivo): chip + lista + «Compartir con…» (`shareClinicalRecord`).
 * Pensado para ir lazy (`LazyClinicalRecordSharePanel` de `./lazy`).
 */
export type ClinicalRecordSharePanelProps = {
  kind: ClinicalShareRecordKind;
  /** Id de la RAÍZ (ficha) o del archivo. */
  recordId: string;
  /** Autor del registro (`authorPractitionerId` de la raíz / del archivo). */
  authorPractitionerId: string | null;
  /** `listPatientClinicalGrants()` del paciente (el panel filtra los de este registro y el atajo de su autor). */
  view: PatientClinicalGrantsView;
  /**
   * ¿Quien mira puede compartir? (autor o custodio, con escritura). Ficha: autor = yo o custodia; archivo:
   * `PatientFileRow.canDelete` (handoff INT-W2). Sin esto el panel solo muestra con quién está compartido.
   */
  canShare: boolean;
  /**
   * W3-REV-8 (a11y): nombre del registro para la región («Quién lo ve: estudio.pdf»). Con varias filas (Archivos), sin
   * esto el lector de pantalla oye N regiones «Quién lo ve» iguales. Es lo que la fila ya muestra (nada nuevo).
   */
  recordLabel?: string;
  /** Después de compartir o revocar (recargar `view`). */
  onChanged?: () => void;
};

/** «Dejar de compartir todo» con UN profesional sobre UN paciente (D-HCR-2: atajo y, si acepta, los de a uno). */
export type RevokeAllClinicalGrantsButtonProps = {
  patientId: string;
  grantee: ClinicalGrantPerson;
  /** Solo un custodio, por la HC del profesional que se fue. Sin él, el autor es quien mira. */
  authorPractitionerId?: string;
  disabled?: boolean;
  /** Texto del botón. Default «Dejar de compartir todo». */
  label?: string;
  onDone?: (result: ClinicalGrantRevokeAllResult) => void;
};

/** Estado de `usePatientClinicalGrants(patientId)` (lee con `listPatientClinicalGrants`, sin PHI). */
export type PatientClinicalGrantsState =
  | { status: "loading"; view: null; error: null; reload: () => void }
  | { status: "ready"; view: PatientClinicalGrantsView; error: null; reload: () => void }
  | { status: "error"; view: null; error: string; reload: () => void };

/** Lo que resulta de cruzar los grants del paciente con UN registro (`recordShareState`, puro). */
export type RecordShareState = {
  /** Grants NOTE/FILE vivos de este registro (revocables uno por uno). */
  recordGrants: ClinicalGrantDTO[];
  /** Destinatarios del atajo AUTHOR del autor del registro (lo ven todo de ese autor). */
  viaAuthor: ClinicalGrantPerson[];
  /** Todos los que lo ven además del autor, sin repetir (para el chip). */
  grantees: ClinicalGrantPerson[];
};
