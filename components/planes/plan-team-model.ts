/**
 * BC2 W3 · U-PLAN (ADR-046, C-HCR6, D-HCR-3, D-HCR-5) · equipo del plan y «Seguir el plan con…», puro.
 *
 * Contrato (literal, C-HCR6): «La parte clínica la ve el equipo: responsable (o el a cargo si el plan es legacy) ∪
 * grants `PLAN` ∪ custodio. […] Compartir el plan (`PLAN`) hace que los dos lo sigan; con el `AUTHOR` del responsable
 * solo se lee.»
 *
 * Lo que la card sabe de quien mira sale del server (`PlanDTO.clinical`, handoff U-PLAN → R-PLAN / integrador W3):
 *   - `team`: es del equipo → ve y escribe las notas del plan; si no, el campo de notas no se ofrece (el server rechaza
 *     con `PLAN_NOTES_TEAM_ONLY`, HCR-R-PLAN-H4) y `notes: null` no se confunde con «sin notas»;
 *   - `canShare`: es el responsable (o el a cargo si es legacy) o su custodio → «Seguir el plan con…».
 * Mientras el DTO no traiga `clinical`, todo queda en `false`: lado seguro (no se ofrece nada que el server rechace).
 * Solo ids, nombres de profesionales y conteos: nunca contenido clínico.
 */
import type { ClinicalGrantDTO, ClinicalGrantPerson } from "@/lib/clinical-grants-types";

export type PlanClinicalFlags = { team: boolean; canShare: boolean };

/**
 * Lee `clinical` del DTO del plan (estructural: el campo lo suma el server). Cualquier cosa que no sea `true` es
 * `false` (un DTO viejo, un nivel `admin`, una Secretaria).
 */
export function planClinicalOf(plan: { level?: string } & object): PlanClinicalFlags {
  if (plan.level !== undefined && plan.level !== "full") return { team: false, canShare: false };
  const c = (plan as { clinical?: Partial<PlanClinicalFlags> | null }).clinical;
  return { team: c?.team === true, canShare: c?.canShare === true };
}

export const PLAN_TEAM_COPY = {
  title: "Equipo del plan",
  responsible: "Responsable",
  responsibleLegacy: "Profesional a cargo",
  follows: "Sigue el plan",
  /** D-HCR-3 (`source = PLAN_HANDOFF`): era el responsable y conserva el seguimiento. */
  followsHandoff: "Sigue el plan (era el responsable)",
  youFollow: "Seguís este plan: ves y escribís sus notas y las de las sesiones.",
  onlyResponsible: "Por ahora solo lo sigue el responsable.",
  follow: "Seguir el plan con…",
  followTitle: "Seguir el plan con…",
  followHint:
    "Quien sigue el plan ve y escribe sus notas y las de las sesiones, y confirma lo que cargue un suplente. La historia clínica del paciente no se comparte.",
  followLegend: "Profesionales",
  followSubmit: "Compartir el plan",
  followBusy: "Compartiendo…",
  followNoCandidates: "No hay otros profesionales que atiendan en el consultorio para sumar.",
  followPickOne: "Elegí al menos un profesional.",
  stop: "Dejar de compartir",
  stopBusy: "Quitando…",
  stopConfirmLabel: "Dejar de compartir",
  stopMessage: "Deja de ver las notas del plan y de sus sesiones. Lo que ya cargó queda en el plan.",
  stopped: "Ya no sigue el plan",
  loading: "Cargando el equipo…",
  loadError: "No pudimos cargar el equipo del plan. Probá de nuevo.",
  retry: "Reintentar",
  notesTeamOnly: "Las notas del plan las ve y las escribe el equipo del plan.",
} as const;

export function planStopConfirmTitle(name: string): string {
  return `¿Dejar de compartir el plan con ${name}?`;
}

/** Toast de «Compartir el plan» (los que ya lo seguían no son error: doble clic, otra pestaña). */
export function planFollowDoneMessage(r: { created: number; alreadyShared: number }): string {
  if (r.created === 0) return r.alreadyShared === 1 ? "Ya seguía el plan." : "Ya seguían el plan.";
  return r.created === 1 ? "Plan compartido con 1 profesional" : `Plan compartido con ${r.created} profesionales`;
}

export type PlanFollower = {
  grantId: string;
  practitionerId: string;
  name: string;
  /** D-HCR-3: el responsable anterior (re-planificar con otro profesional). */
  handoff: boolean;
};

/** Los que siguen ESTE plan (grants `PLAN` vivos que quien mira maneja), por nombre. */
export function planFollowers(grants: readonly ClinicalGrantDTO[], programId: string): PlanFollower[] {
  return grants
    .filter((g) => g.scope === "PLAN" && g.programId === programId)
    .map((g) => ({
      grantId: g.id,
      practitionerId: g.grantee.practitionerId,
      name: g.grantee.name,
      handoff: g.source === "PLAN_HANDOFF",
    }))
    .sort((a, b) => a.name.localeCompare(b.name, "es"));
}

/** A quién se le puede ofrecer seguir el plan: atiende, no lo sigue ya y no es el responsable. */
export function planFollowCandidates(
  recipients: readonly ClinicalGrantPerson[],
  followers: readonly Pick<PlanFollower, "practitionerId">[],
  responsiblePractitionerId: string | null
): ClinicalGrantPerson[] {
  const taken = new Set(followers.map((f) => f.practitionerId));
  if (responsiblePractitionerId) taken.add(responsiblePractitionerId);
  return recipients.filter((r) => !taken.has(r.practitionerId));
}
