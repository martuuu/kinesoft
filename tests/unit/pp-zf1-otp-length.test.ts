/**
 * PP-ZF1 (cierre de PP, ZA-1) · el código del portal admite de 6 a 8 dígitos.
 *
 * Por qué: la anon key de Supabase es pública, así que `POST /auth/v1/verify {type:"email"}` se puede llamar sin pasar
 * por `verifyPortalCodeCore` y sus 5 intentos. Contra eso solo queda el rate limit por IP de GoTrue; con 6 dígitos que
 * viven 1 h en GoTrue, ~1000 IPs aciertan ~1/3 por hora. La defensa es de configuración («Email OTP Length» = 8 en
 * Supabase, tarea de Martin) y la app tiene que aceptar ese largo en TODO el camino: el puerto admin que lo recibe, el
 * mail, el canje y el form. 6 sigue valiendo (es el default de Supabase y lo que hay hoy en prod).
 *
 * Se corre el código REAL; lo único inyectado es GoTrue (`GotrueFake`, parametrizable a 6 u 8) y el reloj.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/logger", () => {
  const nop = () => {};
  return { logger: { debug: nop, info: nop, warn: nop, error: nop } };
});

import { __setAuthAdminOtpForTests } from "@/lib/identity/auth-admin";
import { createOtpPort, PORTAL_OTP_MAX_LENGTH, PORTAL_OTP_MIN_LENGTH } from "@/lib/identity/otp-port";
import { buildPortalCodeMail } from "@/lib/booking-patient-notify-internal";
import { PORTAL_CODE_MAX, PORTAL_CODE_MIN, portalCodeDigits, portalCodeShouldSubmit } from "@/components/portal/auth/auth-copy";
import { GotrueFake } from "../helpers/gotrue-fake";

let fake: GotrueFake;
const verifyCalls = () => fake.calls.filter((c) => c.method === "verifyOtp").length;

afterEach(() => {
  __setAuthAdminOtpForTests(null);
});

describe("[PP-ZF1-1] ZA-1 · códigos de 6 a 8 dígitos", () => {
  beforeEach(() => {
    fake = new GotrueFake();
  });

  it("[PP-ZF1-1a] el GoTrue falso emite 6 dígitos por defecto y 8 con otpLength: 8 (como «Email OTP Length»)", async () => {
    const six = await fake.generateEmailOtp("seis@kine.test");
    expect(six.ok && six.data.otp).toMatch(/^[0-9]{6}$/);
    fake = new GotrueFake({ otpLength: 8 });
    const eight = await fake.generateEmailOtp("ocho@kine.test");
    expect(eight.ok && eight.data.otp).toMatch(/^[0-9]{8}$/);
  });

  it("[PP-ZF1-1b] el puerto real canjea un código de 6 y uno de 8 dígitos", async () => {
    for (const otpLength of [6, 8] as const) {
      fake = new GotrueFake({ otpLength });
      __setAuthAdminOtpForTests(fake);
      const port = createOtpPort({ client: () => fake.authClient() });
      const email = `largo${otpLength}@kine.test`;
      const issued = await port.issueEmailOtp(email);
      expect(issued.issued).toBe(true);
      if (!issued.issued) return;
      expect(issued.code).toHaveLength(otpLength);
      const v = await port.verifyEmailOtp(email, issued.code);
      expect(v.ok).toBe(true);
      expect(verifyCalls()).toBe(1);
    }
  });

  it("[PP-ZF1-1c] 5 y 9 dígitos se rechazan sin llamar a GoTrue (no gastan su rate limit por IP)", async () => {
    fake = new GotrueFake({ otpLength: 8 });
    __setAuthAdminOtpForTests(fake);
    const port = createOtpPort({ client: () => fake.authClient() });
    await port.issueEmailOtp("ana@kine.test");
    for (const bad of ["12345", "123456789", "1234 56789"]) {
      expect(await port.verifyEmailOtp("ana@kine.test", bad)).toEqual({ ok: false, reason: "invalid" });
    }
    expect(verifyCalls()).toBe(0);
    expect([PORTAL_OTP_MIN_LENGTH, PORTAL_OTP_MAX_LENGTH]).toEqual([6, 8]);
  });

  it("[PP-ZF1-1d] el mail del código sale con 6, 7 u 8 dígitos y no con 5 ni 9", () => {
    for (const code of ["482913", "4829137", "48291375"]) {
      expect(buildPortalCodeMail({ to: "lucia@example.com", code })).not.toBeNull();
    }
    for (const code of ["48291", "482913750", "4829 13"]) {
      expect(buildPortalCodeMail({ to: "lucia@example.com", code })).toBeNull();
    }
  });

  // Handoff `PP-ZF1 → ZG` (wip-20/pp-handoffs.md): `portalCodeEmail` de `lib/email/templates.ts` (no es de esta sesión)
  // cortaba el código a 6 (`.slice(0, 6)`). Con «Email OTP Length» = 8, el mail mostraba 6 de los 8 dígitos y el
  // paciente nunca podía entrar. PP-ZG aplicó el handoff (`.slice(0, 8)`) y dio vuelta este test.
  it("[PP-ZF1-1e] el mail muestra los 8 dígitos completos (cuerpo de texto y HTML)", () => {
    const m = buildPortalCodeMail({ to: "lucia@example.com", code: "48291375" })!;
    expect(m.text).toContain("48291375");
    expect(m.html).toContain("48291375");
    expect(m.subject).not.toContain("48291375");
  });

  it("[PP-ZF1-1f] el form: deja tipear hasta 8 dígitos y canjea solo al pegar/autocompletar o al llegar a 8", () => {
    expect([PORTAL_CODE_MIN, PORTAL_CODE_MAX]).toEqual([6, 8]);
    expect(portalCodeDigits("4829 1375 9")).toBe("48291375");
    expect(portalCodeDigits("482-913")).toBe("482913");
    // Tipeando de a uno: con 6 todavía puede faltar (código de 8) → no se canjea solo; con 8 sí.
    expect(portalCodeShouldSubmit("48291", "482913")).toBe(false);
    expect(portalCodeShouldSubmit("482913", "4829137")).toBe(false);
    expect(portalCodeShouldSubmit("4829137", "48291375")).toBe(true);
    // Pegado o autocompletado (iOS/Android desde el mail): llega entero, sea de 6 o de 8.
    expect(portalCodeShouldSubmit("", "482913")).toBe(true);
    expect(portalCodeShouldSubmit("", "48291375")).toBe(true);
    // Después de un error, pegar el código nuevo encima del viejo también canjea.
    expect(portalCodeShouldSubmit("111111", "482913")).toBe(true);
    // Borrar de 7 a 6 no canjea; lo mismo no se vuelve a mandar; menos de 6 nunca.
    expect(portalCodeShouldSubmit("4829137", "482913")).toBe(false);
    expect(portalCodeShouldSubmit("482913", "482913")).toBe(false);
    expect(portalCodeShouldSubmit("", "48291")).toBe(false);
  });
});
