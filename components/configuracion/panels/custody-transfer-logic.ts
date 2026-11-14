/**
 * BC2 W3 · U-CFG (C-HCR7, ADR-046) · «Transferir historia clínica» de Configuración → Usuarios: lógica pura y copy
 * (testeable sin DOM; el repo no tiene DOM en los tests de render).
 *
 * Contrato (literal, manda): «El Titular (`account.manage`, 2FA, audit) transfiere la HC de un profesional que se fue a
 * otro: un `CUSTODY` por paciente. El Titular ve solo conteos, nunca contenido.» Por eso todo lo de acá trabaja con
 * `CustodyCandidatesView` (ids, nombres de profesionales y conteos) y no hay ningún link a un paciente ni a una ficha.
 */
import type { ClinicalGrantPerson, CustodyCandidateDTO, CustodyTransferResult } from "@/lib/clinical-grants-types";

const patientsLabel = (n: number) => (n === 1 ? "1 paciente" : `${n} pacientes`);

export const CUSTODY_COPY = {
  eyebrow: "Historia clínica de quien ya no atiende",
  intro:
    "La historia clínica es de quien la escribe. Si un profesional deja de atender, la suya queda guardada en el consultorio, pero en la app nadie la ve. Transferila a otro profesional para que siga con esos pacientes.",
  countsOnly: "Acá ves solo cuántos pacientes son, nunca el contenido. El export completo la incluye siempre.",
  loadFailed: "No pudimos cargar la historia clínica de quien ya no atiende. Probá de nuevo.",
  retry: "Reintentar",
  noCustodian: "Nadie la tiene a cargo todavía.",
  recipientLabel: "Pasa a",
  recipientPlaceholder: "Elegí un profesional",
  noRecipients: "No hay otro profesional que atienda para recibirla.",
  transfer: "Transferir historia clínica",
  transferring: "Transfiriendo…",
  confirmLabel: "Transferir",
  cancelLabel: "Cancelar",
  patients: patientsLabel,
} as const;

/** Quién ve la tarjeta: el Titular principal o el co-titular (`account.manage`; el server lo exige igual). */
export function canTransferCustody(viewer: { principal: boolean; coOwner: boolean }): boolean {
  return viewer.principal || viewer.coOwner;
}

/**
 * Destinatarios del selector. Espejo de `transferClinicalCustody` (INT-W1-H1, W1-REV-1, default seguro): quien
 * transfiere NO se elige a sí mismo salvo que sea el único que atiende (si no, el server responde `custodySelf`). El
 * profesional que se fue nunca está (`recipients` son los que atienden y están activos), pero se filtra igual.
 */
export function custodyRecipientOptions(
  recipients: readonly ClinicalGrantPerson[],
  fromPractitionerId: string,
  selfPractitionerId: string | null
): ClinicalGrantPerson[] {
  const others = recipients.filter((r) => r.practitionerId !== fromPractitionerId);
  const withoutSelf = others.filter((r) => r.practitionerId !== selfPractitionerId);
  return withoutSelf.length > 0 ? withoutSelf : others;
}

/** «La tiene a cargo: Ana (3 pacientes), Juan (1 paciente).» o «Nadie la tiene a cargo todavía.» */
export function custodiansLine(candidate: Pick<CustodyCandidateDTO, "custodians">): string {
  if (candidate.custodians.length === 0) return CUSTODY_COPY.noCustodian;
  const who = candidate.custodians.map((c) => `${c.name} (${patientsLabel(c.patients)})`).join(", ");
  return `La tiene a cargo: ${who}.`;
}

export function candidateSummary(candidate: Pick<CustodyCandidateDTO, "patients">): string {
  return `${patientsLabel(candidate.patients)} con historia clínica`;
}

/**
 * Texto del `useConfirm` (va ANTES del `save.run`, regla `cf5-confirm-before-await`). Dice qué gana el destino y, si ya
 * había custodia hacia otra persona, que esa persona la pierde (`SUPERSEDED`). Solo nombres y conteos.
 */
export function custodyConfirmCopy(
  candidate: Pick<CustodyCandidateDTO, "practitionerId" | "name" | "patients" | "custodians">,
  to: ClinicalGrantPerson
): { title: string; message: string; confirmLabel: string; cancelLabel: string } {
  const others = candidate.custodians.filter((c) => c.practitionerId !== to.practitionerId);
  const loses =
    others.length > 0
      ? ` ${others.map((c) => c.name).join(", ")} ${others.length === 1 ? "deja" : "dejan"} de tenerla a cargo.`
      : "";
  return {
    title: `¿Transferir la historia clínica de ${candidate.name} a ${to.name}?`,
    message:
      `${to.name} va a ver la historia clínica que escribió ${candidate.name} (${patientsLabel(candidate.patients)}) y la ` +
      `va a poder enmendar, anular y compartir.${loses} Queda registrado y te vamos a pedir tu código de verificación.`,
    confirmLabel: CUSTODY_COPY.confirmLabel,
    cancelLabel: CUSTODY_COPY.cancelLabel,
  };
}

export function custodySuccessCopy(result: CustodyTransferResult, fromName: string, toName: string): string {
  return `Listo: ${toName} tiene a cargo la historia clínica de ${fromName} (${patientsLabel(result.patients)}).`;
}
