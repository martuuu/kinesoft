/**
 * BC2 W3 · U-VIS · lógica PURA y copy de `components/clinical-share/*` (C-HCR5, D-HCR-2, D-HCR-7). Sin React, sin red
 * y sin imports de runtime (solo tipos): entra en cualquier bundle sin costo y se prueba en
 * `tests/unit/clinical-share-logic.test.ts` ([HCR-UVIS1..6]).
 */
import type { ConfirmOptions } from "@/components/ui/confirm-dialog";
import type {
  ClinicalGrantDTO,
  ClinicalGrantPerson,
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
  // ZB-7: concuerda con el registro (una ficha «la ven», un archivo «lo ven») y en plural (pueden ser varios).
  sharedHint: (s: ClinicalShareSubject = "NOTE") =>
    feminine(s)
      ? "Elegí con quién. La ven mientras no dejes de compartirla."
      : "Elegí con quién. Lo ven mientras no dejes de compartirlo.",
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
  // BC4 (D-ARC-5, §H-11): un archivo compartido se puede archivar y sus grants quedan invisibles hasta restaurarlo;
  // el «no se puede borrar» de HCR-U-FILE ya no es cierto.
  fileWarning: "Si después lo archivás, deja de verlo hasta que lo restaures.",
  loadError: "No pudimos cargar con quién está compartido. Probá de nuevo.",
} as const;

/** Chip: «Solo yo» / «Compartida con 2» / «Compartido con 1». */
export function shareChipLabel(count: number, subject: ClinicalShareSubject = "NOTE"): string {
  if (count <= 0) return CLINICAL_SHARE_COPY.private;
  return `${feminine(subject) ? "Compartida" : "Compartido"} con ${count}`;
}

/**
 * ZB-6: «Compartida con Ana López y Beto Ruiz» en texto visible (el número solo no decía con quién y `title` no existe
 * en touch). Con más de 3, los dos primeros y «N más» (la lista entera está en el panel «Quién la ve»).
 */
export function sharedWithNamesLabel(names: readonly string[], subject: ClinicalShareSubject = "NOTE"): string {
  const head = feminine(subject) ? "Compartida con" : "Compartido con";
  if (names.length <= 3) return `${head} ${joinNames(names)}`;
  return `${head} ${names.slice(0, 2).join(", ")} y ${names.length - 2} más`;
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
