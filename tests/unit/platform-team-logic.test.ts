import { describe, it, expect } from "vitest";
import {
  ARCHIVED_RESTORE_UNAVAILABLE,
  ASSIGNABLE_ROLES,
  OWNER_LOCKED_REASON,
  archivedMemberLine,
  archivedRestoreState,
  archivedRoleLabel,
  restoreMemberConfirm,
  restoreMemberInput,
  emailStatusLabel,
  formatARDate,
  formatARDateTime,
  invitationStatusLabel,
  memberActions,
  memberDisplayName,
  seatsSummary,
  shouldOfferCopyLink,
  transferConfirmMatches,
} from "@/components/plataforma/team/team-logic";

/** [BO3-C] Lógica pura del panel de equipo de Plataforma: espejo de las reglas de `lib/team-internal.ts`. */
const joined = new Date("2026-09-01T12:00:00Z");

describe("[BO3-C] memberActions", () => {
  it("el OWNER no cambia de rol, no se suspende ni se quita: apagado con el porqué", () => {
    const a = memberActions({ role: "OWNER", disabledAt: null, joinedAt: joined });
    expect(a.changeRole).toEqual({ enabled: false, reason: OWNER_LOCKED_REASON });
    expect(a.suspend).toEqual({ enabled: false, reason: OWNER_LOCKED_REASON });
    expect(a.remove).toEqual({ enabled: false, reason: OWNER_LOCKED_REASON });
    expect(a.transfer).toBeNull();
    expect(a.reactivate).toBeNull();
    expect(a.passwordReset).toEqual({ enabled: true });
  });

  it("un miembro activo que aceptó: todo habilitado salvo reactivar (no se muestra)", () => {
    const a = memberActions({ role: "ASSISTANT", disabledAt: null, joinedAt: joined });
    expect(a.changeRole?.enabled).toBe(true);
    expect(a.transfer?.enabled).toBe(true);
    expect(a.suspend?.enabled).toBe(true);
    expect(a.remove?.enabled).toBe(true);
    expect(a.passwordReset?.enabled).toBe(true);
    expect(a.reactivate).toBeNull();
  });

  it("suspendido: reactivar sí; suspender no se muestra; ni transferir ni link de contraseña", () => {
    const a = memberActions({ role: "PRACTITIONER", disabledAt: joined, joinedAt: joined });
    expect(a.reactivate).toEqual({ enabled: true });
    expect(a.suspend).toBeNull();
    expect(a.transfer?.enabled).toBe(false);
    expect(a.transfer?.reason).toMatch(/suspendido/);
    expect(a.passwordReset?.enabled).toBe(false);
    expect(a.remove?.enabled).toBe(true);
  });

  it("membresía sin aceptar: no se le transfiere la titularidad", () => {
    const a = memberActions({ role: "ADMIN", disabledAt: null, joinedAt: null });
    expect(a.transfer?.enabled).toBe(false);
    expect(a.transfer?.reason).toMatch(/no aceptó/);
  });

  it("el selector de rol nunca ofrece OWNER", () => {
    expect(ASSIGNABLE_ROLES).toEqual(["ADMIN", "PRACTITIONER", "ASSISTANT", "BILLING"]);
  });
});

describe("[BO3-C] transferConfirmMatches", () => {
  it("hay que tipear el email exacto (sin distinguir mayúsculas ni espacios de los bordes)", () => {
    expect(transferConfirmMatches("", "ana@x.test")).toBe(false);
    expect(transferConfirmMatches("ana@x.tes", "ana@x.test")).toBe(false);
    expect(transferConfirmMatches("otra@x.test", "ana@x.test")).toBe(false);
    expect(transferConfirmMatches("  ANA@x.test ", "ana@x.test")).toBe(true);
  });
});

describe("[PL-1c] seatsSummary (cupos por tipo)", () => {
  const c = (used: number, limit: number | null) => ({
    used,
    limit,
    remaining: limit === null ? null : Math.max(0, limit - used),
    full: limit !== null && used >= limit,
  });
  it("con topes: los tres contadores, sin aviso de lleno", () => {
    const s = seatsSummary({ total: c(2, 5), professional: c(2, 4), staff: c(0, 1) });
    expect(s.text).toBe("Profesionales 2 de 4 · Secretaría/administración 0 de 1 · Total 2 de 5");
    expect(s.full).toBe(false);
    expect(s.hint).toMatch(/cada uno en su tipo/);
    expect(s.hint).not.toMatch(/Cupo lleno/);
  });
  it("lleno por total: avisa", () => {
    const s = seatsSummary({ total: c(5, 5), professional: c(5, null), staff: c(0, null) });
    expect(s.full).toBe(true);
    expect(s.hint).toMatch(/^Cupo lleno/);
  });
  it("lleno por tipo: avisa aunque sobre total", () => {
    expect(seatsSummary({ total: c(2, 5), professional: c(1, 4), staff: c(1, 1) }).full).toBe(true);
  });
  it("sin tope", () => {
    expect(seatsSummary({ total: c(5, null), professional: c(4, null), staff: c(1, null) }).text).toBe(
      "Profesionales 4 (sin tope) · Secretaría/administración 1 (sin tope) · Total 5 (sin tope)"
    );
  });
});

describe("[BO3-C] rótulos", () => {
  it("estado de invitación y del mail", () => {
    expect(invitationStatusLabel({ status: "pending" })).toBe("Pendiente");
    expect(invitationStatusLabel({ status: "expired" })).toBe("Vencida");
    expect(emailStatusLabel("sent")).toEqual({ text: "Mail enviado", tone: "ok" });
    expect(emailStatusLabel("failed").tone).toBe("error");
    expect(emailStatusLabel("skipped").tone).toBe("warn");
    expect(emailStatusLabel(null).text).toBe("Sin registro de mail");
  });
  it("[DIR-0] nombre a mostrar: sin nombre es «Usuario sin nombre», nunca el email", () => {
    // DIR-0: sin nombre nunca cae al email.
    expect(memberDisplayName({ fullName: "  ", email: "a@x.test" })).toBe("Usuario sin nombre");
    expect(memberDisplayName({ fullName: "Ana", email: "a@x.test" })).toBe("Ana");
  });
  it("link copiable solo si el mail no salió y hay URL", () => {
    expect(shouldOfferCopyLink({ emailSent: false, url: "https://x/invite/t" })).toBe(true);
    expect(shouldOfferCopyLink({ emailSent: true, url: "https://x/invite/t" })).toBe(false);
    expect(shouldOfferCopyLink({ emailSent: false, url: null })).toBe(false);
  });
  it("fechas en hora argentina aunque el host esté en UTC", () => {
    // 01:30 UTC del 15 = 22:30 del 14 en AR.
    const d = new Date("2026-10-15T01:30:00Z");
    expect(formatARDate(d)).toBe("14/10/2026");
    expect(formatARDateTime(d)).toBe("14/10/2026 22:30");
  });
});

/** [CF6-RM-U] CF6a W2 · piezas puras del card «Archivados» (C-RM5). */
describe("[CF6-RM-U] card Archivados del equipo", () => {
  it("[CF6-RM-U1] «Archivado el … por …» en hora AR (23:30 del 10 en AR = 02:30 UTC del 11), sin «por» si no hay nombre", () => {
    const archivedAt = new Date("2026-11-11T02:30:00.000Z");
    expect(archivedMemberLine({ archivedAt, archivedByName: "Ana Dueña" })).toBe("Archivado el 10/11/2026 por Ana Dueña");
    expect(archivedMemberLine({ archivedAt, archivedByName: null })).toBe("Archivado el 10/11/2026");
    expect(archivedMemberLine({ archivedAt, archivedByName: "   " })).toBe("Archivado el 10/11/2026");
    // Por el RSC la fecha puede llegar serializada: mismo resultado.
    expect(archivedMemberLine({ archivedAt: archivedAt.toISOString() as unknown as Date, archivedByName: "Ana" })).toBe(
      "Archivado el 10/11/2026 por Ana"
    );
  });

  it("[CF6-RM-U2] botón si se puede; si no, el motivo del server tal cual (y un fallback si no vino)", () => {
    expect(archivedRestoreState({ canRestore: true, blockedReason: null })).toEqual({ kind: "restore" });
    expect(archivedRestoreState({ canRestore: false, blockedReason: "Cupo lleno de profesionales." })).toEqual({
      kind: "blocked",
      reason: "Cupo lleno de profesionales.",
    });
    expect(archivedRestoreState({ canRestore: false, blockedReason: null })).toEqual({ kind: "blocked", reason: ARCHIVED_RESTORE_UNAVAILABLE });
  });

  it("[CF6-RM-U3] confirmación literal de C-RM5 con el rol con el que vuelve", () => {
    const role = archivedRoleLabel({ role: "ASSISTANT", clinical: false }, "KINESIOLOGY");
    expect(role).toBe("Secretario/a");
    expect(restoreMemberConfirm("Sole", role)).toEqual({
      title: "¿Restaurar a Sole?",
      message: "Vuelve a entrar al consultorio como Secretario/a, sin permisos delegados. Si tenía una invitación pendiente, se anula.",
      confirmLabel: "Restaurar",
    });
  });

  it("[CF6-RM-U4] el input de la action lleva el `archivedAt` de la fila como CAS, en ISO con milisegundos", () => {
    const archivedAt = new Date("2026-11-11T02:30:00.123Z");
    expect(restoreMemberInput("t1", { membershipId: "m9", archivedAt })).toEqual({
      tenantId: "t1",
      membershipId: "m9",
      expectedArchivedAt: "2026-11-11T02:30:00.123Z",
    });
    expect(restoreMemberInput("t1", { membershipId: "m9", archivedAt: archivedAt.toISOString() as unknown as Date }).expectedArchivedAt).toBe(
      "2026-11-11T02:30:00.123Z"
    );
  });
});
