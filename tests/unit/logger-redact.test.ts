import { describe, it, expect, vi, afterEach } from "vitest";
import { redact, redactString, isSensitiveKey, REDACTED } from "@/lib/redact";

// [A3b-S-obs] Redacción de PII/secretos en logs y eventos de Sentry.

describe("redactString", () => {
  it("emails → [email]", () => {
    expect(redactString("no se pudo invitar a ana.perez+kine@gmail.com (dup)")).toBe(
      "no se pudo invitar a [email] (dup)",
    );
  });
  it("JWT y Bearer", () => {
    const jwt = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTYifQ.abcdefghijk_LMNOP";
    expect(redactString(`sesión ${jwt}`)).toBe("sesión [token]");
    expect(redactString("Authorization: Bearer abc.def-123")).toBe("Authorization: Bearer [token]");
  });
  it("token de Mercado Pago", () => {
    expect(redactString("mp token APP_USR-1234567890123456-092811-abcdef")).toBe("mp token [token]");
  });
  it("parámetros de query sensibles, sin tocar el resto de la URL", () => {
    expect(redactString("https://app.kinesoft.com.ar/invite?token=abc123&next=/agenda")).toBe(
      "https://app.kinesoft.com.ar/invite?token=[redacted]&next=/agenda",
    );
    expect(redactString("/auth/callback?code=xyz&state=1")).toBe("/auth/callback?code=[redacted]&state=1");
  });
  it("[IAM-0b] token_hash de los links de mail (/auth/confirm), sin tocar type ni next", () => {
    expect(redactString("https://app.kinesoft.com.ar/auth/confirm?token_hash=pkce_abc123&type=invite&next=/agenda")).toBe(
      "https://app.kinesoft.com.ar/auth/confirm?token_hash=[redacted]&type=invite&next=/agenda",
    );
    expect(redactString("/auth/confirm?type=recovery&token_hash=xyz")).toBe("/auth/confirm?type=recovery&token_hash=[redacted]");
  });
  it("[F1-ZA4] tokens en el PATH (/e/<code>, /invite/<t>, /pagar/<t>): el beforeSend de Sentry manda request.url", () => {
    // C-EJ6 «nunca se loguea el código»: `scrubTokenPaths` (lib/client-error-report.ts) lo tapaba en el boundary y en
    // `[perf]`, pero `redact()` (logger + beforeSend de Sentry) solo miraba la query. Mismo regex.
    expect(redactString("GET https://app.kinesoft.com.ar/e/V6XVihsW57E9 500")).toBe(
      "GET https://app.kinesoft.com.ar/e/[token] 500",
    );
    expect(redactString("/e/V6XVihsW57E9/opengraph-image?x=1")).toBe("/e/[token]/opengraph-image?x=1");
    expect(redactString("/invite/abcDEF123 y /pagar/tok_987")).toBe("/invite/[token] y /pagar/[token]");
    expect(redact({ request: { url: "https://app.kinesoft.com.ar/e/V6XVihsW57E9" } })).toEqual({
      request: { url: "https://app.kinesoft.com.ar/e/[token]" },
    });
    // No se come rutas que solo EMPIEZAN igual ni el resto de la URL.
    expect(redactString("/ejercicios/abc /pagos/xyz /invites")).toBe("/ejercicios/abc /pagos/xyz /invites");
  });
  it("DNI con puntos o precedido de 'DNI'", () => {
    expect(redactString("paciente 30.123.456 duplicado")).toBe("paciente [dni] duplicado");
    expect(redactString("DNI: 30123456 ya existe")).toBe("DNI [redacted] ya existe");
  });
  it("NO toca ids, montos ni fechas", () => {
    const s = "booking ckx1a2b3c4d5e6f7g8h9 monto 1500000 cents el 2026-09-30T13:00:00.000Z";
    expect(redactString(s)).toBe(s);
  });
});

describe("isSensitiveKey", () => {
  it.each(["password", "newPassword", "access_token", "refreshToken", "Authorization", "cookie", "Set-Cookie", "x-api-key", "documentId", "dni", "phone", "clientSecret"])(
    "%s es sensible",
    (k) => expect(isSensitiveKey(k)).toBe(true),
  );
  it.each(["tenantId", "userId", "idempotencyKey", "email", "amountCents", "kind"])("%s no es sensible", (k) =>
    expect(isSensitiveKey(k)).toBe(false),
  );
});

describe("redact (objetos anidados)", () => {
  it("redacta por clave y por valor a cualquier profundidad, sin mutar la entrada", () => {
    const input = {
      tenantId: "t1",
      email: "pro@kine.com",
      request: {
        headers: { authorization: "Bearer x", cookie: "sb-access-token=abc", "user-agent": "UA" },
        url: "/invite?token=secret1",
      },
      list: [{ password: "hunter2" }, "mail a otro@x.com"],
      patient: { documentId: "30123456", firstName: "Ana" },
    };
    const copy = JSON.parse(JSON.stringify(input));
    const out = redact(input);
    expect(out).toEqual({
      tenantId: "t1",
      email: "[email]",
      request: {
        headers: { authorization: REDACTED, cookie: REDACTED, "user-agent": "UA" },
        url: "/invite?token=[redacted]",
      },
      list: [{ password: REDACTED }, "mail a [email]"],
      patient: { documentId: REDACTED, firstName: "Ana" },
    });
    expect(input).toEqual(copy);
  });
  it("aplana Errors y tolera ciclos", () => {
    const a: Record<string, unknown> = { err: new Error("falló para x@y.com") };
    a.self = a;
    const out = redact(a) as { err: { name: string; message: string }; self: unknown };
    expect(out.err.name).toBe("Error");
    expect(out.err.message).toBe("falló para [email]");
    expect(out.self).toBe("[circular]");
  });
  it("deja null/undefined/numbers/booleans y claves sensibles vacías como están", () => {
    expect(redact({ n: 1, b: true, z: null, token: null, password: "" })).toEqual({
      n: 1,
      b: true,
      z: null,
      token: null,
      password: "",
    });
  });
});

describe("logger — cada línea sale redactada", () => {
  afterEach(() => vi.restoreAllMocks());

  it("msg + ctx pasan por redact antes de stdout", async () => {
    const writes: string[] = [];
    vi.spyOn(process.stdout, "write").mockImplementation((chunk: string | Uint8Array) => {
      writes.push(String(chunk));
      return true;
    });
    const { logger } = await import("@/lib/logger");
    logger.error("invite a ana@kine.com falló", {
      token: "abc",
      nested: { headers: { cookie: "sb=1" }, to: "b@c.com" },
    });
    const line = writes.join("");
    expect(line).toContain("invite a [email] falló");
    expect(line).not.toContain("ana@kine.com");
    expect(line).not.toContain("b@c.com");
    expect(line).not.toContain("sb=1");
    expect(line).not.toMatch(/"token":"abc"/);
    expect(line).toContain(`"token":"${REDACTED}"`);
  });
});

// ── [CF6D-ZF1-1] ZA-1 de CF6d: el DETAIL de Postgres que arrastra la fila entera ─────────────────────────────────────────
//
// Los errores de Prisma sobre `Patient` traen en `message` (y en `meta.message` del raw) el DETAIL de Postgres. En un 23514
// / 23502 es «Failing row contains (…)», con la fila ENTERA: nombre, teléfono, DNI sin puntos, la HC congelada (`notes`) y,
// desde M40, la «Nota del consultorio» (C-QF-NOTE4: «los logs tampoco»). En un 23505 / 23503 es «Key (cols)=(vals)», con
// el DNI pelado del único `Patient_tenantId_documentIdNorm_key`. Mensajes copiados de la base local (Docker, 18-nov) con los
// valores reemplazados por centinelas. El raw trae saltos de línea REALES dentro de la fila (un texto con `\n`): una regla
// que corte en el fin de línea dejaba pasar el resto de la nota.
describe("[CF6D-ZF1-1] redactString tapa la fila y la clave del DETAIL de Postgres (ZA-1)", () => {
  const ROW =
    "cmwmoedvo000b14gmpt4v8nzo, cmwmoeduf000014gm0yxqcabo, null, SofiaZF1, LinaresZF1, null, +5493415550000, null, 33245117, " +
    "HC linea1\nlinea2 HCZF1, 2026-11-18 22:11:22.692, 2026-11-18 22:11:22.711, null, cmwmoedv9000314gmnd8v14n6, null, {}, {}, " +
    "f, null, NOTA\nCENTINELA-ZF1, 2026-11-18 22:11:22.704, test-user-mwmoedr8-1";
  const PII = ["SofiaZF1", "LinaresZF1", "5493415550000", "33245117", "HCZF1", "CENTINELA-ZF1", "linea2"];
  const clean = (s: string) => {
    for (const p of PII) expect(s, p).not.toContain(p);
  };

  it("23514 tipado (PrismaClientUnknownRequestError, `detail: Some(…)` con escapes de Rust): conserva código y constraint", () => {
    const debugRow = ROW.replace(/\n/g, "\\n");
    const msg =
      "\nInvalid `db.patient.update()` invocation in\n/app/lib/patients.ts:780:24\n\n→ 780   await tx.patient.update(\n" +
      "Error occurred during query execution:\nConnectorError(ConnectorError { user_facing_error: None, kind: QueryError(PostgresError " +
      '{ code: "23514", message: "new row for relation \\"Patient\\" violates check constraint \\"Patient_other_contacts_check\\"", ' +
      `severity: "ERROR", detail: Some("Failing row contains (${debugRow})."), column: None, hint: None }), transient: false })`;
    const out = redactString(msg);
    clean(out);
    expect(out).toContain('code: "23514"');
    expect(out).toContain("Patient_other_contacts_check");
    expect(out).toContain("Failing row contains ([redacted])");
  });

  it("23514 raw (P2010, `meta.message` con saltos de línea reales en la fila)", () => {
    const meta =
      'ERROR: new row for relation "Patient" violates check constraint "Patient_other_contacts_check"\n' + `DETAIL: Failing row contains (${ROW}).`;
    const msg = "\nInvalid `prisma.$executeRawUnsafe()` invocation:\n\n\nRaw query failed. Code: `23514`. Message: `" + meta + "`";
    for (const s of [msg, meta]) {
      const out = redactString(s);
      clean(out);
      expect(out).toContain("Patient_other_contacts_check");
      expect(out).toContain("Failing row contains ([redacted])");
    }
    expect(redactString(msg)).toContain("Code: `23514`");
    // `redact` sobre el error y su `meta` (lo que hacen el logger y el `beforeSend` de Sentry).
    const e = Object.assign(new Error(msg), { code: "P2010", meta: { code: "23514", message: meta } });
    const flat = JSON.stringify(redact({ e, meta: e.meta }));
    clean(flat);
    expect(flat).toContain('"code":"23514"');
  });

  it("23505 raw: «Key (cols)=(vals)» con paréntesis anidados en las columnas (índice de expresión) → sin el DNI", () => {
    const meta = 'Key ("tenantId", patient_dni_norm("documentId"))=(cmwmoeduf000014gm0yxqcabo, 33245117) already exists.';
    const out = redactString("Raw query failed. Code: `23505`. Message: `" + meta + "`");
    clean(out);
    expect(out).toContain('Key ("tenantId", patient_dni_norm("documentId"))=([redacted]) already exists.');
    expect(out).toContain("Code: `23505`");
    // 23503 y 23P01 (las otras formas del DETAIL de Postgres con valores).
    expect(redactString('Key ("patientId")=(SofiaZF1) is not present in table "Patient".')).toBe(
      'Key ("patientId")=([redacted]) is not present in table "Patient".'
    );
    expect(redactString('Key (id)=(SofiaZF1) is still referenced from table "Booking".')).toBe(
      'Key (id)=([redacted]) is still referenced from table "Booking".'
    );
    expect(redactString("Key (a, b)=(SofiaZF1, 1) conflicts with existing key (a, b)=(LinaresZF1, 2).")).toBe(
      "Key (a, b)=([redacted]) conflicts with existing key (a, b)=([redacted])."
    );
  });

  it("no toca mensajes sin DETAIL (control)", () => {
    const s = 'Unique constraint failed on the fields: (`tenantId`,`patient_dni_norm(documentId)`) · code "P2002"';
    expect(redactString(s)).toBe(s);
  });
});
