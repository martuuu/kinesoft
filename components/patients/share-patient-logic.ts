/**
 * BC2 W3 · U-PAT (ADR-046, decisión 8 de Martin; C-HCR5, C-HCR10, D-HCR-2) · lógica PURA de «Compartir mi historia
 * clínica con…» (el atajo AUTHOR: lo cargado y lo que venga del que comparte sobre ESE paciente).
 *
 * Sin `react`, sin actions y sin valores de `lib/clinical-grants-types` (que trae zod): la importa el botón del hero, que
 * entra ESTÁTICO al first load de `/pacientes/[id]` (≈179 de 180 kB). Solo tipos de ese archivo (se borran al compilar).
 */
import type { ClinicalGrantPerson, PatientClinicalGrantsView } from "@/lib/clinical-grants-types";

/** Copy (voseo; «historia clínica» completa en lo visible, el brief dice «Compartir mi HC con…»). */
export const SHARE_MY_HC_COPY = {
  trigger: "Compartir mi historia clínica con…",
  title: "Compartir mi historia clínica con…",
  intro:
    "Ven lo que cargaste de este paciente y lo que cargues después: fichas, archivos, diagnóstico y notas. Lo que cargaron otros profesionales no se comparte desde acá.",
  sharedWith: "La compartís con",
  onlyMe: "Solo yo: por ahora no la compartís con nadie.",
  wholeHc: "Toda tu historia clínica",
  addLegend: "Compartir con",
  noneLeft: "Ya la compartís con todos los profesionales que atienden en el consultorio.",
  share: "Compartir",
  close: "Cerrar",
  loading: "Cargando…",
  done: "Listo: ya la pueden ver.",
  revoke: "Dejar de compartir",
  loadFailed: "No pudimos cargar con quién la compartís. Cerrá y probá de nuevo.",
} as const;

/** «3 fichas o archivos sueltos» (lo compartido uno por uno, «Compartida con…»). */
export function recordsLabel(n: number): string {
  return n === 1 ? "1 ficha o archivo suelto" : `${n} fichas o archivos sueltos`;
}

/**
 * Quién ve el botón: un rol que lee HC (`clinical.read`) y atiende (tiene profesional: sin profesional no hay HC propia,
 * IAM-4a). La Secretaria, Facturación, el Titular sin agenda y el soporte no lo ven (C-HCR10): además el hero de ellos
 * es el administrativo. Es solo la puerta de la UI: `shareAuthorClinicalRecord` lo vuelve a exigir con datos `full`.
 */
export function canShareMyHc(capabilities: readonly string[], viewerPractitionerId: string | null): boolean {
  return !!viewerPractitionerId && capabilities.includes("clinical.read");
}

/** Sin otro profesional en el consultorio no hay con quién compartir: el botón no se pinta (0 sentencias). */
export function hasOtherPractitioners(practitioners: readonly { id: string }[], viewerPractitionerId: string | null): boolean {
  return practitioners.some((p) => p.id !== viewerPractitionerId);
}

/** Una persona con la que quien mira comparte algo SUYO de este paciente. */
export type MyShareRow = {
  practitionerId: string;
  name: string;
  /** Tiene el atajo AUTHOR vivo (lo cargado y lo que venga). */
  author: boolean;
  /** NOTE/FILE vivos de quien mira hacia esa persona («Compartida con…»). */
  records: number;
};

/**
 * Filas de «La compartís con»: SOLO lo que quien mira compartió como autor (`authorPractitionerId === me`). Lo que
 * maneja como custodio de otro autor, o como responsable de un plan (`PLAN`), no va acá: «Compartir MI historia
 * clínica» habla de lo suyo (C-HCR5), y seguir un plan se corta desde el plan. Orden: primero el atajo, después por
 * nombre (estable para el test).
 */
export function myShareRows(view: PatientClinicalGrantsView, me: string): MyShareRow[] {
  const by = new Map<string, MyShareRow>();
  for (const g of view.grants) {
    if (g.authorPractitionerId !== me) continue;
    if (g.scope !== "AUTHOR" && g.scope !== "NOTE" && g.scope !== "FILE") continue;
    const id = g.grantee.practitionerId;
    const row = by.get(id) ?? { practitionerId: id, name: g.grantee.name, author: false, records: 0 };
    if (g.scope === "AUTHOR") row.author = true;
    else row.records += 1;
    by.set(id, row);
  }
  return [...by.values()].sort((a, b) => Number(b.author) - Number(a.author) || a.name.localeCompare(b.name, "es"));
}

/** A quién se le puede sumar el atajo: los destinatarios válidos (atienden, activos, no uno mismo) que no lo tienen. */
export function addableRecipients(view: PatientClinicalGrantsView, me: string): ClinicalGrantPerson[] {
  const withAuthor = new Set(myShareRows(view, me).filter((r) => r.author).map((r) => r.practitionerId));
  return view.recipients.filter((p) => p.practitionerId !== me && !withAuthor.has(p.practitionerId));
}

type ConfirmCopy = { title: string; message: string; confirmLabel: string; cancelLabel?: string; tone?: "danger" };

/** Primer diálogo de «Dejar de compartir» (D-HCR-2). Solo copy: el `useConfirm` va antes de `save.run`. */
export function revokeConfirmCopy(row: MyShareRow): ConfirmCopy {
  if (!row.author) {
    return {
      title: `¿Dejar de compartir con ${row.name}?`,
      message: `Deja de ver ${row.records === 1 ? "la ficha o el archivo" : `las ${row.records} fichas o archivos`} que le compartiste uno por uno.`,
      confirmLabel: SHARE_MY_HC_COPY.revoke,
      tone: "danger",
    };
  }
  return {
    title: `¿Dejar de compartir tu historia clínica con ${row.name}?`,
    message:
      "Deja de ver lo que cargaste de este paciente y lo que cargues después. Los datos del paciente los sigue viendo si lo atiende.",
    confirmLabel: SHARE_MY_HC_COPY.revoke,
    tone: "danger",
  };
}

/**
 * Segundo diálogo (D-HCR-2: «Revocar todo» corta el atajo y OFRECE revocar también los compartidos por registro). Solo
 * cuando corta el atajo y quedan NOTE/FILE vivos hacia esa persona; `null` = no se pregunta.
 */
export function revokeRecordsConfirmCopy(row: MyShareRow): ConfirmCopy | null {
  if (!row.author || row.records === 0) return null;
  return {
    title: "¿También lo que le compartiste uno por uno?",
    // ZB-14: concuerda en número («1 ficha… lo», «3 fichas… los»).
    message: `Además le compartiste ${recordsLabel(row.records)}. ${
      row.records === 1 ? "Si no lo incluís, lo va a seguir viendo." : "Si no los incluís, los va a seguir viendo."
    }`,
    confirmLabel: "Sí, también eso",
    cancelLabel: "No, dejarlos",
  };
}

/**
 * `includeRecords` del pedido de revocar: una fila sin atajo solo tiene registros sueltos (es lo único que se puede
 * cortar); con atajo, lo que se respondió en el segundo diálogo.
 */
export function revokeIncludesRecords(row: MyShareRow, alsoRecords: boolean): boolean {
  return row.author ? row.records > 0 && alsoRecords : true;
}
