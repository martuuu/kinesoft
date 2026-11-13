/**
 * [HCR-GL] BC2 W1 · K-GRANT · lógica pura de `lib/clinical-grants-types.ts` (archivo nuevo de K-GRANT: HCR-K-GRANT-H2).
 *
 * El mapeo de errores se prueba con los textos LITERALES del trigger de M32 (handoff de HCR-MIG: «el texto es
 * contrato») porque en la integración la app valida antes y casi nunca llega un P0001: si M32 o el mapeo cambian, esto
 * lo ve. Un P0001 nunca se muestra crudo (trae ids).
 */
import { describe, it, expect } from "vitest";
import {
  CLINICAL_GRANT_COPY as C,
  canActAsAuthor,
  clinicalGrantDbErrorCopy,
  planResponsibleOf,
} from "@/lib/clinical-grants-types";

describe("[HCR-GL] lógica pura de los permisos de HC", () => {
  it("[HCR-GL1] canActAsAuthor: el autor o su custodio; nunca null === null", () => {
    const none = new Set<string>();
    expect(canActAsAuthor({ practitionerId: "a" }, "a", none)).toBe(true);
    expect(canActAsAuthor({ practitionerId: "c" }, "a", new Set(["a"]))).toBe(true);
    expect(canActAsAuthor({ practitionerId: "b" }, "a", none)).toBe(false);
    expect(canActAsAuthor({ practitionerId: null }, null, none)).toBe(false);
    expect(canActAsAuthor({ practitionerId: null }, "a", new Set(["a"]))).toBe(false);
    expect(canActAsAuthor({ practitionerId: "a" }, null, none)).toBe(false);
  });

  it("[HCR-GL2] planResponsibleOf: el del plan; si es legacy, el a cargo; si no, nadie", () => {
    expect(planResponsibleOf({ programPractitionerId: "r", patientAssignedPractitionerId: "x" })).toBe("r");
    expect(planResponsibleOf({ programPractitionerId: null, patientAssignedPractitionerId: "x" })).toBe("x");
    expect(planResponsibleOf({ programPractitionerId: null, patientAssignedPractitionerId: null })).toBeNull();
  });

  it("[HCR-GL3] los P0001 del trigger (texto literal de M32) se mapean a copy, primero que el SQLSTATE", () => {
    const p = (message: string) => clinicalGrantDbErrorCopy({ code: "P0001", message });
    expect(p("ClinicalAccessGrant g1: el destinatario pr1 no atiende en este consultorio; INSERT rechazado")).toBe(C.recipientInvalid);
    expect(p("ClinicalAccessGrant g1: la ficha n1 no es una raíz vigente de ese autor; INSERT rechazado")).toBe(C.noteNotShareable);
    expect(p("ClinicalAccessGrant g1: el archivo f1 no es de ese autor; INSERT rechazado")).toBe(C.fileNotShareable);
    expect(p("ClinicalAccessGrant g1: revocado = congelado; UPDATE rechazado")).toBe(C.alreadyRevoked);
    expect(p("ClinicalAccessGrant g1: nace vivo; INSERT rechazado")).toBe(C.generic);
    expect(p("ClinicalAccessGrant g1: solo se puede revocar; UPDATE rechazado")).toBe(C.generic);
    expect(p("ClinicalAccessGrant g1: identidad inmutable; UPDATE rechazado")).toBe(C.generic);
    expect(p("ClinicalAccessGrant no se borra nunca (se revoca): DELETE rechazado")).toBe(C.generic);
    expect(p("Session s1: quien confirma no es profesional del consultorio del plan; rechazado")).toBe(C.sessionConfirmForbidden);
    expect(p("Session s1: el autor clínico no es profesional del consultorio del plan; rechazado")).toBe(C.sessionConfirmForbidden);
  });

  it("[HCR-GL4] 23505 / P2002 = ya compartido; 23514 = genérico (salvo el CHECK de confirmación); 23503 = no existe", () => {
    expect(clinicalGrantDbErrorCopy({ code: "23505", message: "" })).toBe(C.alreadyShared);
    expect(clinicalGrantDbErrorCopy({ code: "P2002", message: "" })).toBe(C.alreadyShared);
    expect(clinicalGrantDbErrorCopy({ code: null, message: 'duplicate key value violates unique constraint "ClinicalAccessGrant_note_live_key"' })).toBe(C.alreadyShared);
    expect(clinicalGrantDbErrorCopy({ code: "23514", message: 'violates check constraint "Session_clinical_confirm_check"' })).toBe(C.sessionSelfConfirm);
    expect(clinicalGrantDbErrorCopy({ code: "23514", message: 'violates check constraint "ClinicalAccessGrant_revoke_check"' })).toBe(C.generic);
    expect(clinicalGrantDbErrorCopy({ code: "23503", message: "" })).toBe(C.recordNotFound);
    expect(clinicalGrantDbErrorCopy({ code: "40001", message: "serialization" })).toBeNull();
  });
});
