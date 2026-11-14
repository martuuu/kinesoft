/**
 * BC2 W3 · U-VIS · lógica PURA y copy de `components/clinical-share/*` (C-HCR5, D-HCR-2, D-HCR-7). Sin React, sin red
 * y sin imports de runtime (solo tipos): entra en cualquier bundle sin costo y se prueba en
 * `tests/unit/clinical-share-logic.test.ts` ([HCR-UVIS1..6]).
 */
import type { ConfirmOptions } from "@/components/ui/confirm-dialog";
import type { SaveOutcome } from "@/hooks/use-save-action";
import type {
  ClinicalGrantDTO,
  ClinicalGrantPerson,
  ClinicalGrantRevokeAllResult,
  ClinicalShareRecordKind,
  ClinicalShareSubject,
  ClinicalVisibilityValue,
  RecordShareState,
} from "./types";

/** Decisión 8: todo registro nuevo nace «Solo yo». */
export const PRIVATE_VISIBILITY: ClinicalVisibilityValue = Object.freeze({ mode: "private" }) as ClinicalVisibilityValue;

const feminine = (s: ClinicalShareSubject) => s === "NOTE" || s === "HC";

/** «esta ficha» / «este archivo»…: lo que deja de ver alguien. */
function thisRecord(s: ClinicalShareSubject): string {
  if (s === "FILE") return "este archivo";
  if (s === "PLAN") return "las notas de este plan";
  if (s === "HC") return "tu historia clínica de este paciente";
  return "esta ficha";
}

/** Copy visible (voseo, sin jerga: «historia clínica», nunca «HC» ni «permiso»). */
export const CLINICAL_SHARE_COPY = {
  private: "Solo yo",
  sharedWith: (s: ClinicalShareSubject = "NOTE") => (feminine(s) ? "Compartida con…" : "Compartido con…"),
  legend: (s: ClinicalShareSubject = "NOTE") => (feminine(s) ? "Quién la ve" : "Quién lo ve"),
  privateHint: (s: ClinicalShareSubject = "NOTE") =>
    feminine(s)
      ? "Nadie más del consultorio la ve. La podés compartir cuando quieras."
      : "Nadie más del consultorio lo ve. Lo podés compartir cuando quieras.",
  sharedHint: "Elegí con quién. Lo ve mientras no dejes de compartirlo.",
  pickAtLeastOne: "Elegí al menos un profesional.",
  noRecipients: "No hay otros profesionales que atiendan en el consultorio.",
  alreadySees: (s: ClinicalShareSubject = "NOTE") => (feminine(s) ? "Ya la ve" : "Ya lo ve"),
  viaAuthor: "Ve toda tu historia clínica de este paciente",
  planHandoff: "Sigue el plan (era el responsable)",
  empty: (s: ClinicalShareSubject = "NOTE") => (feminine(s) ? "No está compartida con nadie." : "No está compartido con nadie."),
  stopSharing: "Dejar de compartir",
  stopBusy: "Quitando…",
  stopSharingWith: (name: string) => `Dejar de compartir con ${name}`,
  stopConfirm: (name: string, s: ClinicalShareSubject = "NOTE"): ConfirmOptions => ({
    title: `¿Dejar de compartir con ${name}?`,
    message: `${name} deja de ver ${thisRecord(s)}.`,
    confirmLabel: "Dejar de compartir",
    tone: "danger",
  }),
  stopped: (name: string) => `Dejaste de compartir con ${name}`,
  shareOpen: "Compartir con…",
  shareSubmit: "Compartir",
  shareBusy: "Compartiendo…",
  shareCancel: "Cancelar",
  sharedToast: (n: number, s: ClinicalShareSubject = "NOTE") =>
    `${feminine(s) ? "Compartida" : "Compartido"} con ${n === 1 ? "1 profesional" : `${n} profesionales`}`,
  fileWarning: "Una vez compartido, el archivo no se puede borrar: queda en la historia clínica.",
  revokeAll: "Dejar de compartir todo",
  revokeAllAria: (name: string) => `Dejar de compartir toda tu historia clínica con ${name}`,
  revokeAllConfirm: (name: string): ConfirmOptions => ({
    title: `¿Dejar de compartir tu historia clínica con ${name}?`,
    message: `${name} deja de ver lo que cargaste de este paciente y lo que cargues después.`,
    confirmLabel: "Dejar de compartir",
    tone: "danger",
  }),
  revokeAllRecords: (name: string, n: number): ConfirmOptions => ({
    title: n === 1 ? `${name} todavía ve 1 registro que le compartiste aparte` : `${name} todavía ve ${n} registros que le compartiste aparte`,
    message: "Son fichas o archivos que compartiste de a uno. ¿Dejás de compartirlos también?",
    confirmLabel: "Dejar de compartirlos",
    cancelLabel: "Dejarlos así",
    tone: "danger",
  }),
  revokeAllDone: (name: string) => `Dejaste de compartir tu historia clínica con ${name}`,
  revokeAllPartial: (name: string) =>
    `Dejaste de compartir tu historia clínica con ${name}. Lo que le compartiste aparte lo sigue viendo.`,
  loadError: "No pudimos cargar con quién está compartido. Probá de nuevo.",
} as const;

/** Chip: «Solo yo» / «Compartida con 2» / «Compartido con 1». */
export function shareChipLabel(count: number, subject: ClinicalShareSubject = "NOTE"): string {
  if (count <= 0) return CLINICAL_SHARE_COPY.private;
  return `${feminine(subject) ? "Compartida" : "Compartido"} con ${count}`;
}

/** «Ana López y Beto Ruiz» / «Ana, Beto y Caro» (para `aria-label` y `title`). */
export function joinNames(names: readonly string[]): string {
  if (names.length <= 1) return names[0] ?? "";
  return `${names.slice(0, -1).join(", ")} y ${names[names.length - 1]}`;
}

/** Ids a mandar a `shareClinicalRecord` después de crear el registro. `[]` = «Solo yo»: no llamar. */
export function visibilityGranteeIds(value: ClinicalVisibilityValue): string[] {
  if (value.mode !== "shared") return [];
  const out: string[] = [];
  for (const raw of value.practitionerIds) {
    const id = raw.trim();
    if (id && !out.includes(id)) out.push(id);
  }
  return out;
}

/**
 * Destinatarios que se ofrecen: los del server (ya filtrados: clínicos, activos, del consultorio), sin el autor
 * (C-HCR5: «distinto del autor»; un custodio ve la lista sin sí mismo, pero el autor que se fue podría colarse), sin
 * repetir y por nombre.
 */
export function selectableRecipients(
  recipients: readonly ClinicalGrantPerson[],
  authorPractitionerId: string | null
): ClinicalGrantPerson[] {
  const seen = new Set<string>();
  const out: ClinicalGrantPerson[] = [];
  for (const r of recipients) {
    if (r.practitionerId === authorPractitionerId || seen.has(r.practitionerId)) continue;
    seen.add(r.practitionerId);
    out.push(r);
  }
  return out.sort((a, b) => a.name.localeCompare(b.name, "es"));
}

/**
 * Cruza los permisos del paciente con UN registro: los de ese registro (revocables de a uno) y los del atajo «Compartir
 * mi historia clínica con…» de SU autor (lo ven igual: el chip los cuenta, la lista los muestra sin botón).
 */
export function recordShareState(
  grants: readonly ClinicalGrantDTO[],
  kind: ClinicalShareRecordKind,
  recordId: string,
  authorPractitionerId: string | null
): RecordShareState {
  const recordGrants = grants.filter(
    (g) => g.scope === kind && (kind === "NOTE" ? g.noteId : g.fileId) === recordId
  );
  const viaAuthor = authorPractitionerId
    ? uniquePeople(grants.filter((g) => g.scope === "AUTHOR" && g.authorPractitionerId === authorPractitionerId).map((g) => g.grantee))
    : [];
  return { recordGrants, viaAuthor, grantees: uniquePeople([...recordGrants.map((g) => g.grantee), ...viaAuthor]) };
}

function uniquePeople(people: readonly ClinicalGrantPerson[]): ClinicalGrantPerson[] {
  const seen = new Set<string>();
  return people.filter((p) => (seen.has(p.practitionerId) ? false : (seen.add(p.practitionerId), true)));
}

/**
 * D-HCR-2: «Dejar de compartir todo». Confirma ANTES de llamar (regla cf5-confirm-before-await: el `confirm` nunca va
 * adentro de `save.run`), corta el atajo y, si quedan compartidos de a uno, PREGUNTA de nuevo antes de revocarlos.
 * `revoke(includeRecords)` es un `save.run` del caller. Devuelve el resultado sumado, o `null` si no se hizo nada.
 */
export async function revokeAllFlow(deps: {
  name: string;
  confirm: (opts: ConfirmOptions) => Promise<boolean>;
  revoke: (includeRecords: boolean) => Promise<SaveOutcome<ClinicalGrantRevokeAllResult>>;
}): Promise<ClinicalGrantRevokeAllResult | null> {
  if (!(await deps.confirm(CLINICAL_SHARE_COPY.revokeAllConfirm(deps.name)))) return null;
  const first = await deps.revoke(false);
  if (first.kind !== "ok") return null;
  const remaining = first.data.remainingRecords;
  if (remaining <= 0) return first.data;
  if (!(await deps.confirm(CLINICAL_SHARE_COPY.revokeAllRecords(deps.name, remaining)))) return first.data;
  const second = await deps.revoke(true);
  if (second.kind !== "ok") return first.data;
  return {
    revokedAuthor: first.data.revokedAuthor + second.data.revokedAuthor,
    revokedRecords: first.data.revokedRecords + second.data.revokedRecords,
    remainingRecords: second.data.remainingRecords,
  };
}
