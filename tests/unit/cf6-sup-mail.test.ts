/**
 * [CF6-TOK-M1..M8] · CF6c W1 (SUP-TOK): las tres plantillas de la supresión (`lib/email/templates-privacy.ts`, P0C-14).
 * Puras: correr con TZ=UTC y con TZ=America/Argentina/Buenos_Aires (las fechas salen en hora AR).
 *
 * Contratos (literal):
 *  - C-SUP2: «manda el link a `UserProfile.email`, nunca a `leadEmail`. Vence a las 72 h» (el link es una credencial: va
 *    solo en el cuerpo, nunca en el asunto ni en el preheader, que se ven con el teléfono bloqueado).
 *  - C-SUP7: «Mail al paciente (`privacy_erasure_done`): qué se suprimió de la cuenta, en cuántos consultorios se borró la
 *    ficha y en cuáles se conserva, por nombre del consultorio, con el motivo genérico (Ley 26.529, registros de cobro) y
 *    cómo pedirle copia a ese consultorio.»
 *  - C-SUP12: «Con `false` las fichas borrables salen `RETAINED / TERMS_PENDING` y el mail dice «le avisamos a tu
 *    consultorio; pedíselo a él».» ENMENDADO por ZB-2 (decisión de Martin del 18-nov, plan §37.2, CF6d QF-SUP): el
 *    consultorio no puede borrar una ficha (solo archivarla, ADR-050), así que el texto pasa a «En estos consultorios tu
 *    ficha no tiene historia clínica ni registros de cobro, pero todavía no la podemos borrar: se conserva hasta que
 *    habilitemos el borrado y le avisamos a tu consultorio.»
 *  - C-SUP6.6: «Mail a `PLATFORM_INBOX_EMAIL` «Supresión ejecutada» con `requestId`, `userId` y fecha.»
 *  - Sin PHI más allá del email del destinatario (que ni siquiera va en el cuerpo): las firmas no aceptan nombre, DNI ni
 *    contacto del paciente. Se les pasan campos trampa por un cast (como haría un caller que pasa la fila entera) y no
 *    tienen que aparecer en ningún texto.
 */
import { describe, expect, it } from "vitest";
import {
  privacyErasureConfirmEmail,
  privacyErasureDoneEmail,
  privacyErasureDoneSummary,
  privacyErasurePlatformEmail,
  PRIVACY_ERASURE_TERMS_PENDING_COPY,
  type PrivacyErasureDoneRecord,
} from "@/lib/email/templates-privacy";
import { BRAND_NAME } from "@/lib/brand";
import type { RenderedEmail } from "@/lib/email/types";

// mié 18/11/2026 10:30 AR = 13:30 UTC.
const AT = new Date("2026-11-18T13:30:00.000Z");
// sáb 21/11/2026 23:30 AR = dom 22/11 02:30 UTC (borde de día en un host UTC).
const LATE = new Date("2026-11-22T02:30:00.000Z");

const TOKEN = "Zk9xR2s3bVp0cUQ4eUw1aEN2Tm1KcFd3VGFCc0ZkR2g";
const URL = `https://app.example.test/privacidad/confirmar?r=req_123&t=${TOKEN}`;

/** Campos trampa: si una plantilla los imprime, filtra PHI. */
const TRAPS = {
  patientName: "Ramona Trampa",
  firstName: "Ramona",
  lastName: "Trampa",
  dni: "30111222",
  email: "ramona.trampa@example.test",
  phone: "+5491144445555",
  diagnosis: "Lumbalgia trampa",
} as const;

const all = (m: RenderedEmail) => `${m.subject}\n${m.html}\n${m.text}`;
function expectNoTraps(m: RenderedEmail) {
  const s = all(m);
  for (const v of Object.values(TRAPS)) expect(s).not.toContain(v);
}

function rec(p: Partial<PrivacyErasureDoneRecord> & Pick<PrivacyErasureDoneRecord, "tenantId" | "tenantName" | "outcome">) {
  return { reasons: [], ...p, ...TRAPS } as unknown as PrivacyErasureDoneRecord;
}

describe("[CF6-TOK-M] plantillas de la supresión (SUP-TOK)", () => {
  // ── privacy_erasure_confirm ──────────────────────────────────────────────────────────────────────────────────────

  it("[CF6-TOK-M1] confirmación: el link va solo en el cuerpo (html y texto), nunca en el asunto ni el preheader", () => {
    const m = privacyErasureConfirmEmail({ url: URL, expiresAt: LATE });
    expect(m.subject).not.toContain(TOKEN);
    expect(m.subject).not.toContain("http");
    expect(m.subject).toContain(BRAND_NAME);
    // El preheader es el primer <div> oculto del html.
    const pre = /<div style="display:none[^>]*>([^<]*)<\/div>/.exec(m.html)?.[1] ?? "";
    expect(pre.length).toBeGreaterThan(0);
    expect(pre).not.toContain(TOKEN);
    expect(m.text).toContain(URL);
    // En el html, el & del link va escapado en el href.
    expect(m.html).toContain(URL.replace("&", "&amp;"));
  });

  it("[CF6-TOK-M2] confirmación: dice el vencimiento en hora AR, que sirve una vez y que sin confirmar no se borra nada", () => {
    const m = privacyErasureConfirmEmail({ url: URL, expiresAt: LATE });
    // 02:30 UTC del 22 = 23:30 del 21 en Argentina.
    expect(m.text).toContain("21 de noviembre de 2026, 23:30");
    expect(m.text).toContain("hora de Argentina");
    expect(m.text).toContain("sirve una sola vez");
    expect(m.text).toContain("sin tu confirmación no se borra nada");
    expect(m.text).toContain("Confirmá que querés suprimir tu cuenta");
    expectNoTraps(privacyErasureConfirmEmail({ url: URL, expiresAt: LATE, ...TRAPS } as never));
  });

  // ── privacy_erasure_done ─────────────────────────────────────────────────────────────────────────────────────────

  it("[CF6-TOK-M3] resultado: resumen por consultorio (borradas, conservadas con su motivo, pendientes del flag)", () => {
    const s = privacyErasureDoneSummary([
      rec({ tenantId: "t_a", tenantName: "Kine Sur", outcome: "ERASED" }),
      rec({ tenantId: "t_b", tenantName: "Osteo Norte", outcome: "RETAINED", reasons: ["CLINICAL_NOTE", "PROGRAM"] }),
      rec({ tenantId: "t_c", tenantName: "Centro Oeste", outcome: "RETAINED", reasons: ["CHARGE"] }),
      rec({ tenantId: "t_d", tenantName: "Ana Estudio", outcome: "RETAINED", reasons: ["ATTENDED", "BOOKING_PAID"] }),
      rec({ tenantId: "t_e", tenantName: "Belgrano Kine", outcome: "RETAINED", reasons: ["TERMS_PENDING"] }),
      // Dos fichas en el mismo consultorio (una vinculada y un rastro): cuenta una vez y manda la conservada.
      rec({ tenantId: "t_a", tenantName: "Kine Sur", outcome: "ERASED" }),
      rec({ tenantId: "t_f", tenantName: "Doble", outcome: "ERASED" }),
      rec({ tenantId: "t_f", tenantName: "Doble", outcome: "RETAINED", reasons: ["FEE"] }),
    ]);
    expect(s.erasedTenants).toBe(2); // t_a y t_f
    expect(s.retained).toEqual([
      { tenantName: "Ana Estudio", motive: "HC_MONEY" },
      { tenantName: "Centro Oeste", motive: "MONEY" },
      { tenantName: "Doble", motive: "MONEY" },
      { tenantName: "Osteo Norte", motive: "HC" },
    ]);
    expect(s.pending).toEqual([{ tenantName: "Belgrano Kine" }]);
  });

  it("[CF6-TOK-M4] resultado: nombra los consultorios que conservan, con Ley 26.529 / registros de cobro y cómo pedir copia", () => {
    const m = privacyErasureDoneEmail({
      at: AT,
      eraseRecords: true,
      privacyUrl: "https://app.example.test/privacidad",
      records: [
        rec({ tenantId: "t_a", tenantName: "Kine Sur", outcome: "ERASED" }),
        rec({ tenantId: "t_b", tenantName: "Osteo Norte", outcome: "RETAINED", reasons: ["CLINICAL_NOTE"] }),
        rec({ tenantId: "t_c", tenantName: "Centro Oeste", outcome: "RETAINED", reasons: ["CHARGE"] }),
      ],
    });
    expect(m.subject).toContain(BRAND_NAME);
    expect(m.text).toContain("Borramos tu ficha en 1 consultorio");
    expect(m.text).toContain("Osteo Norte");
    expect(m.text).toContain("ley 26.529");
    expect(m.text).toContain("Centro Oeste");
    expect(m.text).toContain("registros de cobro");
    expect(m.text).toContain("pedísela directamente a ese consultorio");
    // Lo que se suprimió de la cuenta y que no se puede volver a entrar con ella.
    expect(m.text).toContain("Borramos tu cuenta del portal de pacientes");
    expect(m.text).toContain("Ya no podés ingresar con esa cuenta");
    expect(m.text).toContain("18 de noviembre de 2026, 10:30");
    // El consultorio que borró NO se nombra (no hace falta y es un dato más de la persona).
    expect(m.text).not.toContain("Kine Sur");
    expect(m.text).not.toContain(PRIVACY_ERASURE_TERMS_PENDING_COPY);
    expectNoTraps(m);
  });

  it("[CF6-TOK-M5] resultado con `eraseRecords: false` (C-SUP12 con ZB-2): «se conserva hasta que habilitemos el borrado»", () => {
    // ZB-2 (literal del §37.2): el consultorio no puede borrar, así que el mail no le pide al titular que se lo pida a él.
    expect(PRIVACY_ERASURE_TERMS_PENDING_COPY).toBe(
      "En estos consultorios tu ficha no tiene historia clínica ni registros de cobro, pero todavía no la podemos borrar: se conserva hasta que habilitemos el borrado y le avisamos a tu consultorio."
    );
    const m = privacyErasureDoneEmail({
      at: AT,
      eraseRecords: false,
      privacyUrl: "https://app.example.test/privacidad",
      records: [
        rec({ tenantId: "t_e", tenantName: "Belgrano Kine", outcome: "RETAINED", reasons: ["TERMS_PENDING"] }),
        rec({ tenantId: "t_b", tenantName: "Osteo Norte", outcome: "RETAINED", reasons: ["DOCUMENT"] }),
      ],
    });
    expect(m.text).toContain(PRIVACY_ERASURE_TERMS_PENDING_COPY);
    expect(m.html).toContain("se conserva hasta que habilitemos el borrado y le avisamos a tu consultorio.");
    expect(m.text).not.toContain("pedíselo a él");
    expect(m.text).toContain("Belgrano Kine");
    expect(m.text).toContain("Osteo Norte");
    expect(m.text).not.toContain("Borramos tu ficha en");
    expectNoTraps(m);
  });

  it("[CF6-TOK-M6] resultado sin fichas vinculadas: lo dice; el nombre del consultorio va escapado en el html", () => {
    const none = privacyErasureDoneEmail({ at: AT, eraseRecords: true, privacyUrl: "https://app.example.test/privacidad", records: [] });
    expect(none.text).toContain("No tenías fichas vinculadas a tu cuenta en ningún consultorio");
    const evil = privacyErasureDoneEmail({
      at: AT,
      eraseRecords: true,
      privacyUrl: "https://app.example.test/privacidad",
      records: [rec({ tenantId: "t_x", tenantName: `<img src=x onerror="a">Kine & Co`, outcome: "RETAINED", reasons: ["EVA"] })],
    });
    expect(evil.html).not.toContain("<img src=x");
    expect(evil.html).toContain("&lt;img src=x");
    expect(evil.html).toContain("Kine &amp; Co");
    // Varias borradas: plural.
    const many = privacyErasureDoneEmail({
      at: AT,
      eraseRecords: true,
      privacyUrl: "https://app.example.test/privacidad",
      records: [
        rec({ tenantId: "t_1", tenantName: "Uno", outcome: "ERASED" }),
        rec({ tenantId: "t_2", tenantName: "Dos", outcome: "ERASED" }),
      ],
    });
    expect(many.text).toContain("Borramos tu ficha en 2 consultorios");
  });

  // ── privacy_erasure_platform ─────────────────────────────────────────────────────────────────────────────────────

  it("[CF6-TOK-M7] constancia a Plataforma: requestId, userId y fecha; sin email ni datos del titular", () => {
    const m = privacyErasurePlatformEmail({
      requestId: "req_abc123",
      userId: "6f1c2d3e-0000-4000-8000-000000000001",
      at: AT,
      url: "https://app.example.test/plataforma/mensajes/th_1",
      ...TRAPS,
    } as never);
    expect(m.subject).toContain("Supresión ejecutada");
    expect(m.subject).toContain("req_abc123");
    expect(m.text).toContain("req_abc123");
    expect(m.text).toContain("6f1c2d3e-0000-4000-8000-000000000001");
    expect(m.text).toContain("18 de noviembre de 2026, 10:30");
    expect(m.text).toContain("Ley 25.326");
    // Para qué sirve: repetir la supresión si se restaura un backup anterior.
    expect(m.text).toContain("backup");
    expect(m.text).toContain("https://app.example.test/plataforma/mensajes/th_1");
    expectNoTraps(m);
    const noUrl = privacyErasurePlatformEmail({ requestId: "req_abc123", userId: "u_1", at: AT });
    expect(noUrl.text).not.toContain("http");
  });

  it("[CF6-TOK-M8] las tres plantillas son puras: sin `server-only`, sin env, sin red", async () => {
    const { readFileSync } = await import("node:fs");
    const { join } = await import("node:path");
    const src = readFileSync(join(process.cwd(), "lib/email/templates-privacy.ts"), "utf8");
    expect(src).not.toMatch(/import\s+["']server-only["']/);
    expect(src).not.toMatch(/process\.env|@\/lib\/env|@\/lib\/db|fetch\(/);
    // Fechas: solo por `formatExpiryAR` (hora AR fija), nunca un `toLocale*` sin zona.
    expect(src).not.toMatch(/toLocale(?:Date|Time)?String\(/);
  });
});
