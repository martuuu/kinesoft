/**
 * CF6c · ZF1 (fixer de server del cierre Z): copy y plantillas de `lib/` que marcaron ZA y ZB, con los símbolos reales.
 *
 *   [CF6-SUP-ZF1-7]  ZA-3 (2): la constancia a Plataforma lleva cómo se verificó la identidad, cuándo se confirmó y cuándo se
 *                    ejecutó (hora AR), y nombra la sección del RUNBOOK; sigue sin email ni datos del titular.
 *   [CF6-SUP-ZF1-8]  ZB-16: el mail de confirmación no promete «lo que tiene que conservar por ley» (con el flag apagado se
 *                    conserva todo) y el link inválido manda al formulario de privacidad.
 *   [CF6-SUP-ZF1-9]  ZB-10: `ERASURE_REASON_LABEL` con el vocabulario de la tarjeta («ficha» = el paciente; la HC son «fichas
 *                    clínicas»; los «Documentos» del portal).
 *   [CF6-SUP-ZF1-10] ZB-20: `PRIVACY_COPY.noAccount` nombra la plantilla con su rótulo completo.
 *   [CF6-LEG-ZF1-2]  ZB-18 (LEG-NOTICE-H4): el aviso de legales al EQUIPO suma cómo dar de baja una cuenta del equipo (no
 *                    tiene «Eliminar mi cuenta»); el del paciente no. El literal de C-LEG3 queda intacto en los dos.
 */
import { describe, expect, it } from "vitest";
import { privacyErasureConfirmEmail, privacyErasurePlatformEmail } from "@/lib/email/templates-privacy";
import { LEGAL_NOTICE_ACCEPT_COPY, LEGAL_NOTICE_TEAM_ACCOUNT_COPY, legalUpdateNoticeEmail } from "@/lib/email/templates-legal";
import { ERASURE_CONFIRM_PUBLIC_COPY } from "@/lib/patient-erasure-confirm-internal";
import { ERASURE_REASONS, ERASURE_REASON_LABEL } from "@/lib/patient-erasure-types";
import { PRIVACY_COPY } from "@/lib/platform-privacy-types";

// mié 18/11/2026 10:30 AR = 13:30 UTC; lun 16/11/2026 23:30 AR = mar 17/11 02:30 UTC (borde de día en un host UTC).
const EXECUTED = new Date("2026-11-18T13:30:00.000Z");
const CONFIRMED = new Date("2026-11-17T02:30:00.000Z");

describe("[CF6-SUP-ZF1] copy y plantillas de server del cierre Z", () => {
  it("[CF6-SUP-ZF1-7] constancia: identidad, confirmación y ejecución en hora AR, la sección del RUNBOOK y sin PHI", () => {
    const m = privacyErasurePlatformEmail({
      requestId: "req_abc123",
      userId: "6f1c2d3e-0000-4000-8000-000000000001",
      at: EXECUTED,
      identityVia: "EMAIL_LINK",
      confirmedAt: CONFIRMED,
      url: null,
    });
    expect(m.text).toContain("Identidad: link al email de la cuenta");
    expect(m.text).toContain("Confirmado: 16 de noviembre de 2026, 23:30 (hora de Argentina).");
    expect(m.text).toContain("Ejecutado: 18 de noviembre de 2026, 10:30 (hora de Argentina).");
    expect(m.text).toContain("«Repetir supresiones después de un restore»");
    const portal = privacyErasurePlatformEmail({
      requestId: "r",
      userId: "u",
      at: EXECUTED,
      identityVia: "PORTAL_SESSION",
      confirmedAt: CONFIRMED,
    });
    expect(portal.text).toContain("Identidad: sesión del portal («Eliminar mi cuenta»)");
    // Sin los datos de la confirmación (una constancia vieja): no inventa nada.
    const bare = privacyErasurePlatformEmail({ requestId: "r", userId: "u", at: EXECUTED });
    expect(bare.text).not.toContain("Identidad:");
    expect(bare.text).not.toContain("Confirmado:");
    expect(bare.text).toContain("Ejecutado: 18 de noviembre de 2026, 10:30");
  });

  it("[CF6-SUP-ZF1-8] ZB-16: confirmación sin «por ley» y el link inválido manda al formulario de privacidad", () => {
    const m = privacyErasureConfirmEmail({ url: "https://app.example.test/privacidad/confirmar?r=a&t=b", expiresAt: EXECUTED });
    expect(m.text).toContain(
      "Cuando lo confirmes, nuestro equipo revisa el pedido y hace la supresión. Te avisamos por mail cuando esté hecha, con lo que se borró y lo que conserva cada consultorio."
    );
    expect(m.text).not.toContain("tiene que conservar por ley");
    expect(ERASURE_CONFIRM_PUBLIC_COPY.invalid).toBe(
      "Este link no sirve: puede haber vencido o ya se usó. Si todavía querés suprimir tu cuenta, escribinos de nuevo desde el formulario de privacidad."
    );
  });

  it("[CF6-SUP-ZF1-9] ZB-10: etiquetas de motivo con el vocabulario de la tarjeta", () => {
    expect(ERASURE_REASON_LABEL.CLINICAL_NOTE).toBe("Tiene fichas clínicas");
    expect(ERASURE_REASON_LABEL.DOCUMENT).toBe("Tiene documentos compartidos con el paciente");
    expect(ERASURE_REASON_LABEL.LEGACY_TEXT).toBe("Tiene notas o diagnóstico en los datos del paciente");
    expect(ERASURE_REASON_LABEL.TERMS_PENDING).toBe(
      "No tiene historia clínica ni cobros, pero el borrado de fichas todavía no está habilitado"
    );
    expect(ERASURE_REASON_LABEL.SUMMARY).toBe("Tiene un diagnóstico cargado");
    for (const r of ERASURE_REASONS) expect(ERASURE_REASON_LABEL[r], r).not.toContain("en la ficha");
  });

  it("[CF6-SUP-ZF1-10] ZB-20: «Sin cuenta» con el rótulo completo de la plantilla", () => {
    expect(PRIVACY_COPY.noAccount).toContain("respondele con la plantilla «Sin cuenta: escribile a tu consultorio».");
  });
});

describe("[CF6-LEG-ZF1] aviso de legales", () => {
  const urls = { termsUrl: "https://app.example.test/terminos/proxima", privacyUrl: "https://app.example.test/privacidad/proxima" };

  it("[CF6-LEG-ZF1-2] ZB-18: solo el aviso al equipo dice cómo dar de baja una cuenta del equipo", () => {
    expect(LEGAL_NOTICE_TEAM_ACCOUNT_COPY).toBe(
      // GA C7 SET-1 (Anexo C): la pestaña «Soporte» se llama «Mensajes con soporte»; el texto sale de `PATH_HINTS`.
      "Si sos del equipo de un consultorio, para dar de baja tu cuenta pedíselo al Titular o escribinos desde Mensajes con soporte, en Configuración."
    );
    const team = legalUpdateNoticeEmail({ version: "2026-12-31", audience: "team", ...urls });
    const patient = legalUpdateNoticeEmail({ version: "2026-12-31", audience: "patient", ...urls });
    for (const m of [team, patient]) expect(m.text).toContain(LEGAL_NOTICE_ACCEPT_COPY);
    expect(team.text).toContain(LEGAL_NOTICE_TEAM_ACCOUNT_COPY);
    // Va justo después del literal de C-LEG3.
    expect(team.text.indexOf(LEGAL_NOTICE_TEAM_ACCOUNT_COPY)).toBeGreaterThan(team.text.indexOf(LEGAL_NOTICE_ACCEPT_COPY));
    // GA C7 SET-1 (Anexo C): la pestaña se llama «Mensajes con soporte».
    expect(team.html).toContain("Mensajes con soporte, en Configuración");
    expect(patient.text).not.toContain(LEGAL_NOTICE_TEAM_ACCOUNT_COPY);
    expect(patient.html).not.toContain("Mensajes con soporte, en Configuración");
  });
});
