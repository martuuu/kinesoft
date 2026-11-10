import { describe, it, expect, vi } from "vitest";
import { parseEnv } from "@/lib/env";

const PROD_OK = {
  VERCEL_ENV: "production",
  DATABASE_URL: "postgresql://app:x@pooler.supabase.com:6543/postgres",
  DIRECT_URL: "postgresql://owner:x@pooler.supabase.com:5432/postgres",
  NEXT_PUBLIC_SUPABASE_URL: "https://ref.supabase.co",
  NEXT_PUBLIC_SUPABASE_ANON_KEY: "anon",
  SUPABASE_SERVICE_ROLE_KEY: "service",
  NEXT_PUBLIC_APP_URL: "https://app.kinesoft.com.ar",
  // HD-6: sin mail Production ya no arranca (antes era un aviso; ver el describe de mail).
  RESEND_API_KEY: "re_test",
  EMAIL_FROM: "KineSoft <no-reply@mail.kinesoft.com.ar>",
  // CF4 M4: sin secreto de cron Production ya no arranca.
  CRON_SECRET: "cron-secret",
};

describe("parseEnv — fail-fast solo en Production", () => {
  it("local/CI sin nada: no falla y APP_URL cae al default", () => {
    expect(parseEnv({}).NEXT_PUBLIC_APP_URL).toBe("http://localhost:3000");
  });
  it("build de CI (NODE_ENV=production sin VERCEL_ENV) no falla con placeholders", () => {
    expect(() => parseEnv({ NODE_ENV: "production" })).not.toThrow();
  });
  it("Preview con config incompleta no falla", () => {
    expect(() => parseEnv({ VERCEL_ENV: "preview" })).not.toThrow();
  });
  it("Production completa pasa (y avisa lo recomendado que falta)", () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(() => parseEnv(PROD_OK)).not.toThrow();
    expect(spy.mock.calls[0]?.[0]).toMatch(/DATABASE_URL_SERVICE/);
    spy.mockRestore();
  });
  it("Production sin SUPABASE_SERVICE_ROLE_KEY falla", () => {
    expect(() => parseEnv({ ...PROD_OK, SUPABASE_SERVICE_ROLE_KEY: undefined })).toThrow(/SUPABASE_SERVICE_ROLE_KEY/);
  });
  it("Production con APP_URL en localhost (o sin setear) falla", () => {
    expect(() => parseEnv({ ...PROD_OK, NEXT_PUBLIC_APP_URL: undefined })).toThrow(/NEXT_PUBLIC_APP_URL/);
  });
  it("Production con token de MP pero sin webhook secret falla", () => {
    expect(() => parseEnv({ ...PROD_OK, MP_ACCESS_TOKEN: "tok" })).toThrow(/MP_WEBHOOK_SECRET/);
  });
});

// SV02 · SV-D11: driver del canal realtime de la Sala de Espera.
describe("parseEnv — REALTIME_DRIVER (SV)", () => {
  const PROD_RT = {
    ...PROD_OK,
    REALTIME_DRIVER: "supabase",
    SUPABASE_JWT_SECRET: "test-secret",
  };
  const quiet = () => vi.spyOn(console, "error").mockImplementation(() => {});

  it("default off (local, CI y Production sin setear)", () => {
    expect(parseEnv({}).REALTIME_DRIVER).toBe("off");
    const spy = quiet();
    expect(parseEnv(PROD_OK).REALTIME_DRIVER).toBe("off");
    spy.mockRestore();
  });
  it("valor fuera del dominio falla en cualquier entorno", () => {
    expect(() => parseEnv({ REALTIME_DRIVER: "pusher" })).toThrow(/REALTIME_DRIVER/);
  });
  it("supabase en Production completo pasa; SUPABASE_JWT_KID es opcional", () => {
    const spy = quiet();
    expect(parseEnv(PROD_RT).REALTIME_DRIVER).toBe("supabase");
    expect(parseEnv(PROD_RT).SUPABASE_JWT_KID).toBeUndefined();
    expect(parseEnv({ ...PROD_RT, SUPABASE_JWT_KID: "kid-1" }).SUPABASE_JWT_KID).toBe("kid-1");
    spy.mockRestore();
  });
  it("supabase en Production sin SUPABASE_JWT_SECRET falla", () => {
    expect(() => parseEnv({ ...PROD_RT, SUPABASE_JWT_SECRET: undefined })).toThrow(/SUPABASE_JWT_SECRET/);
  });
  it("supabase en Production sin service key o sin URL falla", () => {
    expect(() => parseEnv({ ...PROD_RT, SUPABASE_SERVICE_ROLE_KEY: undefined })).toThrow(
      /SUPABASE_SERVICE_ROLE_KEY: obligatoria en Production con REALTIME_DRIVER=supabase/
    );
    expect(() => parseEnv({ ...PROD_RT, NEXT_PUBLIC_SUPABASE_URL: undefined })).toThrow(
      /NEXT_PUBLIC_SUPABASE_URL: obligatoria en Production con REALTIME_DRIVER=supabase/
    );
  });
  it("[FX1b] supabase en Production sin NEXT_PUBLIC_SUPABASE_ANON_KEY falla (el socket del browser la usa de apikey)", () => {
    expect(() => parseEnv({ ...PROD_RT, NEXT_PUBLIC_SUPABASE_ANON_KEY: undefined })).toThrow(
      /NEXT_PUBLIC_SUPABASE_ANON_KEY: obligatoria en Production con REALTIME_DRIVER=supabase/
    );
    expect(() => parseEnv({ ...PROD_RT, NEXT_PUBLIC_SUPABASE_ANON_KEY: "" })).toThrow(/NEXT_PUBLIC_SUPABASE_ANON_KEY/);
  });
  it("local en Production falla", () => {
    expect(() => parseEnv({ ...PROD_OK, REALTIME_DRIVER: "local" })).toThrow(/REALTIME_DRIVER/);
  });
  it("Preview y CI no fallan con supabase sin secreto ni con local", () => {
    for (const base of [{ VERCEL_ENV: "preview" }, { NODE_ENV: "production" }, {}]) {
      expect(() => parseEnv({ ...base, REALTIME_DRIVER: "supabase" })).not.toThrow();
      expect(parseEnv({ ...base, REALTIME_DRIVER: "local" }).REALTIME_DRIVER).toBe("local");
    }
  });
});

// [IAM-0b] Mail (C-IAM1): opcional fuera de Production. [HD-6] En Production RESEND_API_KEY y EMAIL_FROM son
// obligatorias: hasta acá eran un `console.error` y un deploy sin ellas salía verde sin mandar NINGÚN mail
// (invitaciones, reset, portal) porque `lib/email/transport.ts` caía a log. Preview, CI y el build local no cambian.
describe("parseEnv — mail (IAM-0b / HD-6)", () => {
  const quiet = () => vi.spyOn(console, "error").mockImplementation(() => {});

  it("local/CI sin nada: todo undefined, sin fallar", () => {
    const e = parseEnv({});
    expect(e.RESEND_API_KEY).toBeUndefined();
    expect(e.EMAIL_FROM).toBeUndefined();
    expect(e.EMAIL_TRANSPORT).toBeUndefined();
    expect(e.EMAIL_REPLY_TO).toBeUndefined();
    expect(e.MAILPIT_URL).toBeUndefined();
  });
  it("vacíos (como en .env.example) cuentan como no seteados", () => {
    const e = parseEnv({ EMAIL_TRANSPORT: "", MAILPIT_URL: "", EMAIL_REPLY_TO: "", EMAIL_FROM: "", RESEND_API_KEY: "" });
    expect(e.EMAIL_TRANSPORT).toBeUndefined();
    expect(e.MAILPIT_URL).toBeUndefined();
  });
  it("EMAIL_TRANSPORT acepta resend|mailpit|log y rechaza otro valor", () => {
    for (const t of ["resend", "mailpit", "log"] as const) expect(parseEnv({ EMAIL_TRANSPORT: t }).EMAIL_TRANSPORT).toBe(t);
    expect(() => parseEnv({ EMAIL_TRANSPORT: "smtp" })).toThrow(/EMAIL_TRANSPORT/);
  });
  it("MAILPIT_URL tiene que ser una URL", () => {
    expect(parseEnv({ MAILPIT_URL: "http://localhost:8025" }).MAILPIT_URL).toBe("http://localhost:8025");
    expect(() => parseEnv({ MAILPIT_URL: "localhost" })).toThrow(/MAILPIT_URL/);
  });
  it("[HD-6] Production sin RESEND_API_KEY o sin EMAIL_FROM falla", () => {
    expect(() => parseEnv({ ...PROD_OK, RESEND_API_KEY: undefined })).toThrow(/RESEND_API_KEY: obligatoria en Production/);
    expect(() => parseEnv({ ...PROD_OK, EMAIL_FROM: undefined })).toThrow(/EMAIL_FROM: obligatoria en Production/);
    expect(() => parseEnv({ ...PROD_OK, RESEND_API_KEY: undefined, EMAIL_FROM: undefined })).toThrow(
      /RESEND_API_KEY.*EMAIL_FROM/
    );
  });
  it("[HD-6] Production con RESEND_API_KEY o EMAIL_FROM en blanco (solo espacios) falla", () => {
    expect(() => parseEnv({ ...PROD_OK, RESEND_API_KEY: "   " })).toThrow(/RESEND_API_KEY/);
    expect(() => parseEnv({ ...PROD_OK, EMAIL_FROM: " \t" })).toThrow(/EMAIL_FROM/);
  });
  it("[HD-6] Production con mail configurado pasa y no lo menciona en ningún aviso", () => {
    const spy = quiet();
    expect(() => parseEnv(PROD_OK)).not.toThrow();
    const msg = spy.mock.calls.map((c) => String(c[0])).join("\n");
    expect(msg).not.toMatch(/RESEND_API_KEY|EMAIL_FROM/);
    spy.mockRestore();
  });
  it("[HD-6] Preview, CI y el build local sin mail no fallan ni avisan", () => {
    const spy = quiet();
    for (const base of [{ VERCEL_ENV: "preview" }, { NODE_ENV: "production" }, {}]) {
      expect(() => parseEnv(base)).not.toThrow();
    }
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });
});

// BO5-B: modo mantenimiento.
describe("parseEnv — MAINTENANCE_MODE (BO5-B)", () => {
  it("default off; vacío cuenta como no seteada", () => {
    expect(parseEnv({}).MAINTENANCE_MODE).toBe("off");
    expect(parseEnv({ MAINTENANCE_MODE: "" }).MAINTENANCE_MODE).toBe("off");
  });
  it("on, tolerando mayúsculas y espacios", () => {
    expect(parseEnv({ MAINTENANCE_MODE: " ON " }).MAINTENANCE_MODE).toBe("on");
  });
  it("un typo frena el boot (no queda abierta creyendo que está en mantenimiento)", () => {
    expect(() => parseEnv({ MAINTENANCE_MODE: "true" })).toThrow(/MAINTENANCE_MODE/);
  });
  it("MAINTENANCE_MESSAGE largo no frena el deploy", () => {
    expect(parseEnv({ MAINTENANCE_MESSAGE: "x".repeat(1000) }).MAINTENANCE_MESSAGE).toHaveLength(1000);
  });
});

// Integración BO4/BO5: lib/env.ts lo editaron BO4 (MFA) y BO5-B (mantenimiento) en paralelo; esto fija que las
// variables de Plataforma sigan en el schema Y en el objeto que arma `parseEnv` (si una falta en el schema, zod la
// descarta en silencio y el flag nunca prende).
describe("parseEnv — flags de Plataforma (BO1/BO4/BO5)", () => {
  it("TENANT_ACCESS_ENFORCEMENT: default banner, acepta off|banner|enforce, typo frena", () => {
    expect(parseEnv({}).TENANT_ACCESS_ENFORCEMENT).toBe("banner");
    expect(parseEnv({ TENANT_ACCESS_ENFORCEMENT: "" }).TENANT_ACCESS_ENFORCEMENT).toBe("banner");
    for (const v of ["off", "banner", "enforce"] as const)
      expect(parseEnv({ TENANT_ACCESS_ENFORCEMENT: v }).TENANT_ACCESS_ENFORCEMENT).toBe(v);
    expect(() => parseEnv({ TENANT_ACCESS_ENFORCEMENT: "on" })).toThrow(/TENANT_ACCESS_ENFORCEMENT/);
  });
  it("PLATFORM_MFA_ENFORCEMENT: default off, acepta enforce, typo frena", () => {
    expect(parseEnv({}).PLATFORM_MFA_ENFORCEMENT).toBe("off");
    expect(parseEnv({ PLATFORM_MFA_ENFORCEMENT: "" }).PLATFORM_MFA_ENFORCEMENT).toBe("off");
    expect(parseEnv({ PLATFORM_MFA_ENFORCEMENT: "enforce" }).PLATFORM_MFA_ENFORCEMENT).toBe("enforce");
    expect(() => parseEnv({ PLATFORM_MFA_ENFORCEMENT: "true" })).toThrow(/PLATFORM_MFA_ENFORCEMENT/);
  });
  it("[BO-Z] SIGNUP_MODE: default open, acepta assisted (mayúsculas/espacios tolerados), typo frena", () => {
    expect(parseEnv({}).SIGNUP_MODE).toBe("open");
    expect(parseEnv({ SIGNUP_MODE: "" }).SIGNUP_MODE).toBe("open");
    expect(parseEnv({ SIGNUP_MODE: " Assisted " }).SIGNUP_MODE).toBe("assisted");
    expect(() => parseEnv({ SIGNUP_MODE: "closed" })).toThrow(/SIGNUP_MODE/);
  });
  it("[BO-Z] signupMode() e isVercelProduction() leen process.env en cada llamada", async () => {
    const { signupMode, isVercelProduction } = await import("@/lib/env");
    const prev = { s: process.env.SIGNUP_MODE, v: process.env.VERCEL_ENV };
    try {
      delete process.env.SIGNUP_MODE;
      expect(signupMode()).toBe("open");
      process.env.SIGNUP_MODE = "assisted";
      expect(signupMode()).toBe("assisted");
      process.env.SIGNUP_MODE = "cualquiera";
      expect(signupMode()).toBe("open");
      process.env.VERCEL_ENV = "preview";
      expect(isVercelProduction()).toBe(false);
      process.env.VERCEL_ENV = "production";
      expect(isVercelProduction()).toBe(true);
    } finally {
      if (prev.s === undefined) delete process.env.SIGNUP_MODE;
      else process.env.SIGNUP_MODE = prev.s;
      if (prev.v === undefined) delete process.env.VERCEL_ENV;
      else process.env.VERCEL_ENV = prev.v;
    }
  });
  it("CRON_SECRET: opcional fuera de Production (local, CI, Preview), vacío = no seteada", () => {
    expect(parseEnv({}).CRON_SECRET).toBeUndefined();
    expect(parseEnv({ CRON_SECRET: "" }).CRON_SECRET).toBeUndefined();
    expect(parseEnv({ CRON_SECRET: "s3cr3t" }).CRON_SECRET).toBe("s3cr3t");
    expect(() => parseEnv({ VERCEL_ENV: "preview" })).not.toThrow();
    expect(() => parseEnv({ NODE_ENV: "production" })).not.toThrow();
  });
  it("[CF4-OPS1] Production sin CRON_SECRET (o vacío / solo espacios) falla", () => {
    expect(() => parseEnv({ ...PROD_OK, CRON_SECRET: undefined })).toThrow(/CRON_SECRET: obligatoria en Production/);
    expect(() => parseEnv({ ...PROD_OK, CRON_SECRET: "" })).toThrow(/CRON_SECRET/);
    expect(() => parseEnv({ ...PROD_OK, CRON_SECRET: "  " })).toThrow(/CRON_SECRET/);
  });
  it("[CF4-OPS1] Upstash sigue recomendado (E1): Production sin UPSTASH_* arranca", () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(() => parseEnv({ ...PROD_OK, UPSTASH_REDIS_REST_URL: undefined, UPSTASH_REDIS_REST_TOKEN: undefined })).not.toThrow();
    spy.mockRestore();
  });
});

describe("[PL-1a] SAAS_BILLING_MODE y PLATFORM_INBOX_EMAIL", () => {
  it("SAAS_BILLING_MODE: default off, acepta manual/mp (mayúsculas/espacios tolerados), typo frena", () => {
    expect(parseEnv({}).SAAS_BILLING_MODE).toBe("off");
    expect(parseEnv({ SAAS_BILLING_MODE: "" }).SAAS_BILLING_MODE).toBe("off");
    expect(parseEnv({ SAAS_BILLING_MODE: " Manual " }).SAAS_BILLING_MODE).toBe("manual");
    expect(parseEnv({ SAAS_BILLING_MODE: "mp" }).SAAS_BILLING_MODE).toBe("mp");
    expect(() => parseEnv({ SAAS_BILLING_MODE: "on" })).toThrow(/SAAS_BILLING_MODE/);
  });
  it("PLATFORM_INBOX_EMAIL: opcional; vacío = no seteado; un no-email frena", () => {
    expect(parseEnv({}).PLATFORM_INBOX_EMAIL).toBeUndefined();
    expect(parseEnv({ PLATFORM_INBOX_EMAIL: "" }).PLATFORM_INBOX_EMAIL).toBeUndefined();
    expect(parseEnv({ PLATFORM_INBOX_EMAIL: "equipo@kinesoft.app" }).PLATFORM_INBOX_EMAIL).toBe("equipo@kinesoft.app");
    expect(() => parseEnv({ PLATFORM_INBOX_EMAIL: "equipo" })).toThrow(/PLATFORM_INBOX_EMAIL/);
  });
  it("saasBillingMode() y platformInboxEmail() leen process.env en cada llamada (inválido → off)", async () => {
    const { saasBillingMode, platformInboxEmail } = await import("@/lib/env");
    const prev = { m: process.env.SAAS_BILLING_MODE, i: process.env.PLATFORM_INBOX_EMAIL };
    try {
      delete process.env.SAAS_BILLING_MODE;
      expect(saasBillingMode()).toBe("off");
      process.env.SAAS_BILLING_MODE = "MP";
      expect(saasBillingMode()).toBe("mp");
      process.env.SAAS_BILLING_MODE = "manual";
      expect(saasBillingMode()).toBe("manual");
      process.env.SAAS_BILLING_MODE = "cobrar";
      expect(saasBillingMode()).toBe("off");
      process.env.PLATFORM_INBOX_EMAIL = "  ";
      expect(platformInboxEmail()).toBeNull();
      process.env.PLATFORM_INBOX_EMAIL = "equipo@kinesoft.app";
      expect(platformInboxEmail()).toBe("equipo@kinesoft.app");
    } finally {
      if (prev.m === undefined) delete process.env.SAAS_BILLING_MODE;
      else process.env.SAAS_BILLING_MODE = prev.m;
      if (prev.i === undefined) delete process.env.PLATFORM_INBOX_EMAIL;
      else process.env.PLATFORM_INBOX_EMAIL = prev.i;
    }
  });
});

// OPS-1c (OPS-D1, plan §21.3): un Preview que apunta a la base o al Supabase de PRODUCCIÓN no puede buildear. Vercel
// copia las variables entre scopes con un clic y, hasta OPS-0, Preview compartía la base de prod (AUDIT H6): un
// branch empujado escribía datos reales. El ref del proyecto no es secreto (está en la URL pública de Supabase).
describe("[OPS-1c] guard de Preview contra el proyecto de prod", () => {
  const REF = "abcdefghijklmnopqrst";
  const STAGING = "zyxwvutsrqponmlkjihg";
  const PREVIEW_STAGING = {
    VERCEL_ENV: "preview",
    PROD_SUPABASE_REF: REF,
    DATABASE_URL: `postgresql://postgres.${STAGING}:x@aws-0-sa-east-1.pooler.supabase.com:6543/postgres?pgbouncer=true`,
    DIRECT_URL: `postgresql://postgres.${STAGING}:x@aws-0-sa-east-1.pooler.supabase.com:5432/postgres`,
    NEXT_PUBLIC_SUPABASE_URL: `https://${STAGING}.supabase.co`,
  };
  const quietWarn = () => vi.spyOn(console, "warn").mockImplementation(() => {});

  it("Preview apuntando a staging pasa sin avisos", () => {
    const spy = quietWarn();
    expect(() => parseEnv(PREVIEW_STAGING)).not.toThrow();
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });
  it("Preview con DATABASE_URL del pooler de prod (el ref va en el usuario, no en el host) falla", () => {
    expect(() =>
      parseEnv({
        ...PREVIEW_STAGING,
        DATABASE_URL: `postgresql://postgres.${REF}:x@aws-0-sa-east-1.pooler.supabase.com:6543/postgres?pgbouncer=true`,
      })
    ).toThrow(/DATABASE_URL: .*PRODUCCIÓN.*Preview/);
  });
  it("Preview con DIRECT_URL directa a prod (db.<ref>.supabase.co) falla", () => {
    expect(() =>
      parseEnv({ ...PREVIEW_STAGING, DIRECT_URL: `postgresql://postgres:x@db.${REF}.supabase.co:5432/postgres` })
    ).toThrow(/DIRECT_URL: .*PRODUCCIÓN/);
  });
  it("Preview con DATABASE_URL_SERVICE de prod falla", () => {
    expect(() =>
      parseEnv({
        ...PREVIEW_STAGING,
        DATABASE_URL_SERVICE: `postgresql://kinesoft_service.${REF}:x@aws-0-sa-east-1.pooler.supabase.com:6543/postgres`,
      })
    ).toThrow(/DATABASE_URL_SERVICE: .*PRODUCCIÓN/);
  });
  it("Preview con NEXT_PUBLIC_SUPABASE_URL de prod falla (mayúsculas y espacios del ref tolerados)", () => {
    expect(() =>
      parseEnv({
        ...PREVIEW_STAGING,
        PROD_SUPABASE_REF: ` ${REF.toUpperCase()} `,
        NEXT_PUBLIC_SUPABASE_URL: `https://${REF}.supabase.co`,
      })
    ).toThrow(/NEXT_PUBLIC_SUPABASE_URL: .*PRODUCCIÓN/);
  });
  it("el mensaje nunca incluye la URL ni la contraseña", () => {
    let msg = "";
    try {
      parseEnv({ ...PREVIEW_STAGING, DATABASE_URL: `postgresql://postgres.${REF}:s3cr3t@db.host.example:6543/postgres` });
    } catch (e) {
      msg = (e as Error).message;
    }
    expect(msg).toMatch(/DATABASE_URL/);
    expect(msg).not.toMatch(/s3cr3t|postgresql:\/\/|db\.host\.example/);
  });
  it("Preview con un ref con forma inválida falla (un ref roto apagaría el guard en silencio)", () => {
    expect(() => parseEnv({ ...PREVIEW_STAGING, PROD_SUPABASE_REF: "abc" })).toThrow(/PROD_SUPABASE_REF/);
  });
  it("Preview sin PROD_SUPABASE_REF: no falla, solo avisa por console.warn", () => {
    const spy = quietWarn();
    expect(() => parseEnv({ ...PREVIEW_STAGING, PROD_SUPABASE_REF: undefined })).not.toThrow();
    expect(() => parseEnv({ ...PREVIEW_STAGING, PROD_SUPABASE_REF: "" })).not.toThrow();
    expect(spy).toHaveBeenCalledTimes(2);
    expect(spy.mock.calls[0]?.[0]).toMatch(/PROD_SUPABASE_REF/);
    spy.mockRestore();
  });
  it("Production apuntando a prod (lo normal) no hace nada, ni con un ref inválido", () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    const warn = quietWarn();
    const prodToProd = {
      ...PROD_OK,
      PROD_SUPABASE_REF: REF,
      DATABASE_URL: `postgresql://postgres.${REF}:x@aws-0-sa-east-1.pooler.supabase.com:6543/postgres?pgbouncer=true`,
      NEXT_PUBLIC_SUPABASE_URL: `https://${REF}.supabase.co`,
    };
    expect(() => parseEnv(prodToProd)).not.toThrow();
    expect(() => parseEnv({ ...prodToProd, PROD_SUPABASE_REF: "abc" })).not.toThrow();
    expect(warn).not.toHaveBeenCalled();
    err.mockRestore();
    warn.mockRestore();
  });
  it("local/CI (sin VERCEL_ENV) y Development de Vercel no hacen nada aunque apunten a prod", () => {
    const warn = quietWarn();
    const toProd = {
      PROD_SUPABASE_REF: REF,
      DATABASE_URL: `postgresql://postgres:x@db.${REF}.supabase.co:5432/postgres`,
      NEXT_PUBLIC_SUPABASE_URL: `https://${REF}.supabase.co`,
    };
    expect(() => parseEnv(toProd)).not.toThrow();
    expect(() => parseEnv({ ...toProd, VERCEL_ENV: "development" })).not.toThrow();
    expect(() => parseEnv({ VERCEL_ENV: "development" })).not.toThrow();
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });
});
