/**
 * IAM-0d · Script de CONTRATO del puerto de Auth admin contra Supabase real.
 *
 * Por qué: los tests de identidad corren contra `tests/helpers/gotrue-fake.ts`. Si
 * el fake supone algo que GoTrue no hace (p. ej. que un magic link a un email sin
 * cuenta falla, cuando en realidad la crea), los tests dan verde y prod no. Este
 * script ejercita el puerto REAL (`lib/identity/auth-admin.ts`, el mismo código que
 * corre en la app) y verifica, uno por uno, los supuestos [S1]…[S11] del fake.
 * Si algo da FAIL: se corrige el fake (y el puerto si hace falta), no el test.
 *
 * Qué hace, con un email DESCARTABLE que no tenga cuenta (y dos derivados con
 * `+ks-diag-…`):
 *   crea la cuenta sin confirmar → la intenta crear de nuevo (email_exists) →
 *   findUserByEmail → generateLink signup / magiclink / recovery → recovery y
 *   magiclink sobre emails sin cuenta → updateUserById (clave débil, clave buena +
 *   confirmar, ban y desban) → signup sobre confirmada → deleteUser.
 * Borra SOLO las cuentas que creó (por id), también si algo falla a la mitad. Si el
 * email (o un derivado) ya tiene cuenta al empezar, frena sin tocar nada.
 *
 * Seguridad:
 *  - No imprime secretos: ni la service key, ni tokens, ni contraseñas. Solo el host
 *    del proyecto, el ref, los emails de prueba y códigos.
 *  - Exige `--confirm=<project ref>` igual al ref de NEXT_PUBLIC_SUPABASE_URL: no
 *    corre contra un proyecto «por las dudas». Rechaza localhost (el Docker local no
 *    tiene GoTrue).
 *  - No manda mails: `generateLink` y `createUser` (email_confirm) no envían nada.
 *    Lo único que queda son entradas en el audit log de Auth.
 *
 * `lib/identity/auth-admin.ts` es `server-only`: tsx tiene que correr con la
 * condición `react-server` (molde `scripts/realtime-verify.ts`).
 *
 * PP-OTP-PORT (§33, plan §6) suma los supuestos del código por email del portal, con
 * dos emails derivados más (`+ks-diag-otp`, `+ks-diag-otp2`) y un cliente ANÓNIMO para
 * el canje (`verifyOtp` no es admin: lo hace el navegador/la action con la anon key):
 *   [S13] generateLink trae `email_otp` de 6 a 8 dígitos (si no: «Email OTP Length» 9 o 10, que la app no admite).
 *   [S14] verifyOtp({ type: "email" }) lo acepta para un usuario NUEVO y confirma el email.
 *   [S15] un solo uso.
 *   [S16] un generateLink nuevo invalida el código anterior (cuenta confirmada; también un
 *         magic link nuevo invalida el código: link y código son el mismo token).
 *         [S16n] cuenta NUEVA: el 1.er código sigue vivo después de un 2.º (lo conservador).
 *   [S17] dentro de los 60 s, el generateLink admin re-emite (sin rate limit).
 *   [S18] (PP-W1-FIX, M1) el `email_otp` de un generateLink de RECOVERY (lo que recibe el staff para
 *         recuperar la contraseña) se canjea con verifyOtp({ type: "email" }). Es el RIESGO que cubren
 *         `AND "issued" = true` en el verify y el re-chequeo de C-PP1 después: PASS = GoTrue lo
 *         acepta y el fake lo modela bien. FAIL en real = el fake es más pesimista que GoTrue (la
 *         defensa queda igual; se ajusta el fake).
 *   [S19] (PP-ZF1, ZA-1) informa el «Email OTP Length» configurado (el largo del código de S13) y AVISA si es 6. El
 *         canje directo con la anon key (la de S14: `verifyOtp` sin pasar por la app) funciona, así que el tope de 5
 *         intentos de la app no lo cubre: solo el rate limit por IP de GoTrue. Con 6 dígitos, ~1000 IPs aciertan ~1/3
 *         por hora; con 8, ~0,4 %. PASS con 6 a 8 (la app los admite); el aviso pide pasar a 8 y bajar el rate limit
 *         de «token verifications» en Supabase → Auth → Rate limits. (Es S19 y no S18: S18 ya es el del recovery.)
 * Nunca imprime un código: solo `ok`/`reason` y el LARGO. Con verde, Martin puede pasar
 * `PORTAL_AUTH_MODE=otp` (C-PP2).
 *
 * Modo `--fake`: corre el MISMO script contra `tests/helpers/gotrue-fake.ts` (sin red, sin
 * variables). Sirve para verificar el script y que el fake cumple lo que el script exige;
 * NO prueba nada de Supabase.
 *
 * Uso (lo corre Martin, con Node ≥ 22: supabase-js 2.105 tira al crear el cliente en
 * Node 20, sin WebSocket nativo):
 *   npx dotenv -e <env del proyecto> -- npx tsx --conditions=react-server \
 *     scripts/diagnose-auth.ts --email diag+auth@tu-dominio.com --confirm=<project ref>
 * Variables: NEXT_PUBLIC_SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, NEXT_PUBLIC_SUPABASE_ANON_KEY.
 * Local, contra el fake (`--otp-length 8` simula «Email OTP Length» = 8; default 6):
 *   npx tsx --conditions=react-server scripts/diagnose-auth.ts --fake [--otp-length 8]
 * Sale con código 1 si algún supuesto da FAIL.
 */
import { randomBytes, randomUUID } from "node:crypto";
import { AuthClient } from "@supabase/supabase-js";
import {
  __setAuthAdminForTests,
  __setAuthAdminOtpForTests,
  authAdmin,
  authAdminOtp,
  type AuthAdminResult,
} from "../lib/identity/auth-admin";
import { createOtpPort, type OtpPort, type OtpVerifyClient } from "../lib/identity/otp-port";
import { BRAND_NAME } from "../lib/brand";

const NAME = "diagnose-auth";

type Check = { id: string; desc: string; pass: boolean; detail: string };
const results: Check[] = [];

function check(id: string, desc: string, pass: boolean, detail: string) {
  results.push({ id, desc, pass, detail });
  console.log(`${pass ? "PASS" : "FAIL"}  ${id.padEnd(5)} ${desc}${detail ? `  (${detail})` : ""}`);
}

/** Resumen de un resultado sin datos sensibles: `ok` o el código. */
function show<T>(r: AuthAdminResult<T>): string {
  return r.ok ? "ok" : `code=${r.code}`;
}

function argValue(name: string): string | undefined {
  const argv = process.argv.slice(2);
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === `--${name}`) return argv[i + 1];
    if (a.startsWith(`--${name}=`)) return a.slice(name.length + 3);
  }
  return undefined;
}

function derive(email: string, tag: string): string {
  const at = email.lastIndexOf("@");
  return `${email.slice(0, at)}+${tag}${email.slice(at)}`;
}

/**
 * Prepara el entorno: `--fake` inyecta el GoTrue falso en los dos puertos admin y canjea con su cliente; si no, valida
 * el proyecto real y arma un cliente ANÓNIMO de Auth para el canje (`AuthClient`, el `.auth` de supabase-js: sin
 * realtime, sin sesión persistida).
 */
/**
 * [S18] El `email_otp` de un generateLink de recovery. El puerto de la app (`authAdmin().generateLink`) lo descarta a
 * propósito (C-PP2: el código sale solo por `generateEmailOtp`), así que el script lo pide por fuera del puerto: con el
 * fake, de lo que «llegó al mail»; en real, con el admin de GoTrue y la service key. `null` = no vino (se informa sin el
 * código).
 */
type RecoveryOtp = (email: string) => Promise<string | null>;

async function setup(): Promise<
  | { ok: true; email: string; label: string; verifyClient: () => OtpVerifyClient; recoveryOtp: RecoveryOtp }
  | { ok: false; exit: number }
> {
  if (process.argv.includes("--fake")) {
    const { GotrueFake } = await import("../tests/helpers/gotrue-fake");
    const len = Number(argValue("otp-length") ?? 6);
    const fake = new GotrueFake({ otpLength: len === 7 || len === 8 ? len : 6 });
    __setAuthAdminForTests(fake);
    __setAuthAdminOtpForTests(fake);
    const email = argValue("email")?.trim().toLowerCase() || "diag@ks-fake.test";
    const recoveryOtp: RecoveryOtp = async (e) => {
      const r = await fake.generateLink({ type: "recovery", email: e });
      return r.ok ? fake.lastOtp(e) : null;
    };
    return {
      ok: true,
      email,
      label: "GoTrue FALSO (tests/helpers/gotrue-fake.ts)",
      verifyClient: () => fake.authClient(),
      recoveryOtp,
    };
  }

  const email = argValue("email")?.trim().toLowerCase();
  const confirm = argValue("confirm");
  if (!email || !/^[^\s@+]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    console.error(`[${NAME}] Falta --email <descartable> (sin «+»: el script deriva +ks-diag-…).`);
    return { ok: false, exit: 2 };
  }
  const rawUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!rawUrl || !process.env.SUPABASE_SERVICE_ROLE_KEY || !anonKey) {
    console.error(
      `[${NAME}] Faltan NEXT_PUBLIC_SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY o NEXT_PUBLIC_SUPABASE_ANON_KEY en el entorno.`
    );
    return { ok: false, exit: 2 };
  }
  // supabase-js 2.105 (realtime-js) TIRA al crear el cliente admin si no hay WebSocket nativo (Node < 22): todo daría
  // `code=error` y parecería que GoTrue falla.
  if (typeof (globalThis as { WebSocket?: unknown }).WebSocket === "undefined") {
    console.error(`[${NAME}] Node ${process.version} sin WebSocket nativo: corrélo con Node ≥ 22 (supabase-js lo exige).`);
    return { ok: false, exit: 2 };
  }
  let host: string;
  try {
    host = new URL(rawUrl).host;
  } catch {
    console.error(`[${NAME}] NEXT_PUBLIC_SUPABASE_URL no es una URL.`);
    return { ok: false, exit: 2 };
  }
  if (/localhost|127\.0\.0\.1/.test(host)) {
    console.error(
      `[${NAME}] ${host} es local: el Docker local no tiene GoTrue. Corrélo contra el proyecto Supabase (o con --fake).`
    );
    return { ok: false, exit: 2 };
  }
  const ref = host.split(".")[0];
  if (!confirm || confirm !== ref) {
    console.error(`[${NAME}] Pasá --confirm=${ref} para confirmar que querés correr contra ${host}.`);
    return { ok: false, exit: 2 };
  }
  const authUrl = `${rawUrl.replace(/\/+$/, "")}/auth/v1`;
  const verifyClient = () =>
    ({
      auth: new AuthClient({
        url: authUrl,
        headers: { apikey: anonKey, Authorization: `Bearer ${anonKey}` },
        persistSession: false,
        autoRefreshToken: false,
        detectSessionInUrl: false,
      }),
    }) as OtpVerifyClient;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const recoveryOtp: RecoveryOtp = async (e) => {
    const admin = new AuthClient({
      url: authUrl,
      headers: { apikey: serviceKey, Authorization: `Bearer ${serviceKey}` },
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    }).admin;
    const { data, error } = await admin.generateLink({ type: "recovery", email: e });
    if (error) return null;
    const otp: unknown = data?.properties?.email_otp;
    return typeof otp === "string" ? otp : null;
  };
  return { ok: true, email, label: `proyecto ${host}`, verifyClient, recoveryOtp };
}

async function main(): Promise<number> {
  const env = await setup();
  if (!env.ok) return env.exit;
  const { email } = env;

  const emailMl = derive(email, "ks-diag-ml"); // magiclink sobre email sin cuenta [S4]
  const emailNone = derive(email, "ks-diag-none"); // recovery sobre email sin cuenta [S3]
  const emailOtp = derive(email, "ks-diag-otp"); // código a un email sin cuenta [S13-S17]
  const emailOtp2 = derive(email, "ks-diag-otp2"); // cuenta nueva con dos códigos [S16n]
  console.log(`[${NAME}] ${env.label} · emails ${email}, ${emailMl}, ${emailNone}, ${emailOtp}, ${emailOtp2}`);

  const a = authAdmin();
  const created = new Set<string>();

  // Precondición: ninguno tiene cuenta. Si alguno la tiene, NO se toca.
  for (const e of [email, emailMl, emailNone, emailOtp, emailOtp2]) {
    const r = await a.findUserByEmail(e);
    if (!r.ok) {
      console.error(`[${NAME}] findUserByEmail(${e}) falló (${show(r)}): reviso config/red antes de seguir.`);
      return 1;
    }
    if (r.data) {
      console.error(`[${NAME}] ${e} YA tiene cuenta (${r.data.id}). Usá otro email descartable: no toco cuentas ajenas.`);
      return 2;
    }
  }

  try {
    // S1/S2 · alta sin confirmar + duplicado
    const c = await a.createUser({ email, emailConfirm: false, fullName: `Diagnóstico ${BRAND_NAME}` });
    if (!c.ok) {
      check("S1a", "createUser sin confirmar", false, show(c));
      return 1;
    }
    created.add(c.data.id);
    const id = c.data.id;
    check("S1a", "createUser sin confirmar → ok, emailConfirmedAt null", c.data.emailConfirmedAt === null, show(c));
    check("S2", "GoTrue guarda el email en minúsculas", c.data.email === email, `email=${c.data.email}`);

    const dup = await a.createUser({ email: email.toUpperCase(), emailConfirm: true });
    if (dup.ok) created.add(dup.data.id);
    check("S1b", "createUser repetido (en MAYÚSCULAS) → email_exists", !dup.ok && dup.code === "email_exists", show(dup));

    const f = await a.findUserByEmail(`  ${email.toUpperCase()} `);
    check("S2b", "findUserByEmail normalizado encuentra la cuenta", f.ok && f.data?.id === id, show(f));

    // S9 · ids inexistentes
    const ghost = randomUUID();
    const g = await a.getUser(ghost);
    check("S9a", "getUser de un id inexistente → not_found", !g.ok && g.code === "not_found", show(g));
    const gu = await a.updateUserById(ghost, { fullName: "x" });
    check("S9b", "updateUserById de un id inexistente → not_found", !gu.ok && gu.code === "not_found", show(gu));
    const gd = await a.deleteUser(ghost);
    check("S9c", "deleteUser de un id inexistente → not_found", !gd.ok && gd.code === "not_found", show(gd));

    // S6/S5 · links sobre la cuenta sin confirmar
    const su = await a.generateLink({ type: "signup", email });
    check(
      "S6a",
      "signup sin password sobre cuenta SIN confirmar → re-emite (verificationType signup, mismo userId)",
      su.ok && su.data.verificationType === "signup" && su.data.userId === id && su.data.hashedToken.length > 0,
      su.ok ? `type=${su.data.verificationType}` : show(su)
    );
    const ml = await a.generateLink({ type: "magiclink", email });
    check(
      "S5a",
      "magiclink sobre cuenta existente → verificationType magiclink",
      ml.ok && ml.data.verificationType === "magiclink" && ml.data.userId === id,
      ml.ok ? `type=${ml.data.verificationType}` : show(ml)
    );
    const rc = await a.generateLink({ type: "recovery", email });
    check(
      "S5b",
      "recovery sobre cuenta existente → verificationType recovery",
      rc.ok && rc.data.verificationType === "recovery" && rc.data.userId === id,
      rc.ok ? `type=${rc.data.verificationType}` : show(rc)
    );

    // S3 · recovery sobre email sin cuenta
    const rn = await a.generateLink({ type: "recovery", email: emailNone });
    if (rn.ok && rn.data.userId) created.add(rn.data.userId);
    check("S3a", "recovery sobre email SIN cuenta → not_found", !rn.ok && rn.code === "not_found", show(rn));
    const rnf = await a.findUserByEmail(emailNone);
    if (rnf.ok && rnf.data) created.add(rnf.data.id);
    check("S3b", "…y no crea la cuenta", rnf.ok && rnf.data === null, show(rnf));

    // S4 · magiclink sobre email sin cuenta
    const mn = await a.generateLink({ type: "magiclink", email: emailMl });
    if (mn.ok && mn.data.userId) created.add(mn.data.userId);
    check(
      "S4a",
      "magiclink sobre email SIN cuenta → ok con verificationType signup",
      mn.ok && mn.data.verificationType === "signup",
      mn.ok ? `type=${mn.data.verificationType}` : show(mn)
    );
    const mnf = await a.findUserByEmail(emailMl);
    if (mnf.ok && mnf.data) created.add(mnf.data.id);
    check(
      "S4b",
      "…y la cuenta quedó CREADA sin confirmar",
      mnf.ok && !!mnf.data && mnf.data.emailConfirmedAt === null,
      mnf.ok ? (mnf.data ? `confirmada=${mnf.data.emailConfirmedAt !== null}` : "no existe") : show(mnf)
    );

    // S8 · clave débil; después clave buena + confirmar
    const weak = await a.updateUserById(id, { password: "123" });
    check("S8", "updateUserById con clave de 3 caracteres → weak_password", !weak.ok && weak.code === "weak_password", show(weak));
    const pw = `Kd-${randomBytes(18).toString("base64url")}`;
    const up = await a.updateUserById(id, { password: pw, emailConfirm: true });
    check("S11a", "updateUserById con clave buena + emailConfirm → confirmada", up.ok && up.data.emailConfirmedAt !== null, show(up));
    const un = await a.updateUserById(id, { emailConfirm: false });
    check(
      "S11b",
      "emailConfirm:false NO des-confirma",
      un.ok && un.data.emailConfirmedAt !== null,
      un.ok ? `confirmada=${un.data.emailConfirmedAt !== null}` : show(un)
    );

    // S6 · signup sobre cuenta confirmada
    const sc = await a.generateLink({ type: "signup", email });
    check("S6b", "signup sobre cuenta CONFIRMADA → email_exists", !sc.ok && sc.code === "email_exists", show(sc));
    // S7 · invite sobre cuenta confirmada
    const ic = await a.generateLink({ type: "invite", email });
    check("S7", "invite sobre cuenta CONFIRMADA → email_exists", !ic.ok && ic.code === "email_exists", show(ic));
    // S6 · signup sobre email sin cuenta y sin password
    const snp = await a.generateLink({ type: "signup", email: emailNone });
    if (snp.ok && snp.data.userId) created.add(snp.data.userId);
    check(
      "S6c",
      "signup sobre email SIN cuenta y sin password → error de validación (no crea)",
      !snp.ok && snp.code === "error",
      show(snp)
    );

    // S10 · ban y desban
    const ban = await a.updateUserById(id, { banDuration: "1h" });
    const inAnHour = Date.now() + 3_600_000;
    check(
      "S10a",
      "banDuration 1h → bannedUntil ≈ ahora + 1h",
      ban.ok && !!ban.data.bannedUntil && Math.abs(new Date(ban.data.bannedUntil).getTime() - inAnHour) < 5 * 60_000,
      ban.ok ? `bannedUntil=${ban.data.bannedUntil}` : show(ban)
    );
    const unban = await a.updateUserById(id, { banDuration: "none" });
    check(
      "S10b",
      "banDuration none → bannedUntil null",
      unban.ok && unban.data.bannedUntil === null,
      unban.ok ? `bannedUntil=${unban.data.bannedUntil}` : show(unban)
    );

    // S13-S17 · código por email del portal (PP-OTP-PORT). El canje va por el puerto REAL de la app (`createOtpPort`)
    // con un cliente anónimo; los resultados se muestran como `ok` / `reason=…`, nunca el código.
    await otpChecks({ emailOtp, emailOtp2, created, verifyClient: env.verifyClient, recoveryOtp: env.recoveryOtp });

    // Baja
    const del = await a.deleteUser(id);
    if (del.ok) created.delete(id);
    check("DEL", "deleteUser → ok", del.ok, show(del));
    const after = await a.getUser(id);
    check("DEL2", "…y getUser después → not_found", !after.ok && after.code === "not_found", show(after));
    const delAgain = await a.deleteUser(id);
    check("DEL3", "deleteUser de nuevo → not_found", !delAgain.ok && delAgain.code === "not_found", show(delAgain));
  } finally {
    for (const uid of created) {
      const d = await a.deleteUser(uid);
      console.log(`[${NAME}] limpieza: deleteUser(${uid}) → ${show(d)}`);
    }
  }

  const failed = results.filter((r) => !r.pass);
  console.log(`\n[${NAME}] ${results.length - failed.length}/${results.length} PASS`);
  if (failed.length) {
    console.log(`[${NAME}] FAIL: ${failed.map((r) => r.id).join(", ")} → corregir tests/helpers/gotrue-fake.ts (y el puerto si hace falta).`);
    return 1;
  }
  return 0;
}

function showV(r: Awaited<ReturnType<OtpPort["verifyEmailOtp"]>>): string {
  return r.ok ? "ok" : `reason=${r.reason}`;
}

async function otpChecks(p: {
  emailOtp: string;
  emailOtp2: string;
  created: Set<string>;
  verifyClient: () => OtpVerifyClient;
  recoveryOtp: RecoveryOtp;
}): Promise<void> {
  const a = authAdmin();
  const otp = authAdminOtp();
  const port = createOtpPort({ client: p.verifyClient });

  // S13 · código para un email SIN cuenta
  const o1 = await otp.generateEmailOtp(p.emailOtp);
  if (o1.ok) p.created.add(o1.data.userId);
  check(
    "S13a",
    "generateLink trae email_otp de 6 a 8 dígitos (email sin cuenta → newUser)",
    o1.ok && /^[0-9]{6,8}$/.test(o1.data.otp) && o1.data.newUser,
    o1.ok ? `newUser=${o1.data.newUser}` : `${show(o1)}${o1.code === "config" ? " → «Email OTP Length» fuera de 6 a 8" : ""}`
  );
  if (!o1.ok) return;
  // S19 · (PP-ZF1, ZA-1) el largo configurado. Solo el largo: nunca el código.
  const otpLength = o1.data.otp.length;
  check("S19", "«Email OTP Length» de 6 a 8 (la app los admite)", otpLength >= 6 && otpLength <= 8, `largo=${otpLength}`);
  if (otpLength === 6) {
    console.log(
      `WARN  S19   «Email OTP Length» = 6: el canje directo con la anon key (S14) saltea los 5 intentos de la app. ` +
        `Pasalo a 8 en Supabase → Auth → Providers → Email y bajá «token verifications» en Auth → Rate limits ` +
        `(EXTERNAL-CONFIG).`
    );
  }
  const f1 = await a.findUserByEmail(p.emailOtp);
  check(
    "S13b",
    "…y la cuenta quedó creada SIN confirmar",
    f1.ok && f1.data?.id === o1.data.userId && f1.data.emailConfirmedAt === null,
    f1.ok ? (f1.data ? `confirmada=${f1.data.emailConfirmedAt !== null}` : "no existe") : show(f1)
  );

  // S14 · canje de un usuario nuevo
  const v1 = await port.verifyEmailOtp(p.emailOtp, o1.data.otp);
  check(
    "S14a",
    "verifyOtp type email acepta el código de un usuario nuevo y abre sesión",
    v1.ok && v1.user.id === o1.data.userId,
    showV(v1)
  );
  const g1 = await a.getUser(o1.data.userId);
  check(
    "S14b",
    "…y confirma el email",
    g1.ok && g1.data.emailConfirmedAt !== null,
    g1.ok ? `confirmada=${g1.data.emailConfirmedAt !== null}` : show(g1)
  );

  // S15 · un solo uso
  const v1b = await port.verifyEmailOtp(p.emailOtp, o1.data.otp);
  check("S15", "el mismo código otra vez → invalid", !v1b.ok && v1b.reason === "invalid", showV(v1b));

  // S17 + S16 · dos códigos seguidos sobre la cuenta (ya confirmada)
  const t0 = Date.now();
  const c1 = await otp.generateEmailOtp(p.emailOtp);
  const c2 = await otp.generateEmailOtp(p.emailOtp);
  const ms = Date.now() - t0;
  check(
    "S17",
    "dentro de los 60 s, un 2.º generateLink admin re-emite (sin rate limit)",
    c1.ok && c2.ok && ms < 60_000,
    `${show(c1)}, ${show(c2)} en ${ms} ms`
  );
  if (c1.ok && c2.ok) {
    const same = c1.data.otp === c2.data.otp;
    const vOld = await port.verifyEmailOtp(p.emailOtp, c1.data.otp);
    check(
      "S16a",
      "el código anterior quedó invalidado por el nuevo",
      !same && !vOld.ok && vOld.reason === "invalid",
      same ? "re-emitió el MISMO código" : showV(vOld)
    );
    const vNew = await port.verifyEmailOtp(p.emailOtp, c2.data.otp);
    check("S16b", "…y el nuevo vale", vNew.ok, showV(vNew));
  }

  // S16 · un magic link nuevo invalida el código pendiente (mismo token de GoTrue)
  const c3 = await otp.generateEmailOtp(p.emailOtp);
  const ml = await a.generateLink({ type: "magiclink", email: p.emailOtp });
  if (c3.ok && ml.ok) {
    const v3 = await port.verifyEmailOtp(p.emailOtp, c3.data.otp);
    check("S16c", "un magic link pedido después invalida el código", !v3.ok && v3.reason === "invalid", showV(v3));
  } else {
    check("S16c", "un magic link pedido después invalida el código", false, `${show(c3)}, ${show(ml)}`);
  }

  // S16 · cuenta NUEVA con dos códigos: el 1.º (signup) sigue vivo después del 2.º (magiclink)
  const n1 = await otp.generateEmailOtp(p.emailOtp2);
  if (n1.ok) p.created.add(n1.data.userId);
  const n2 = await otp.generateEmailOtp(p.emailOtp2);
  if (n1.ok && n2.ok) {
    const vn = await port.verifyEmailOtp(p.emailOtp2, n1.data.otp);
    check(
      "S16n",
      "cuenta nueva: el 1.er código sigue vivo tras un 2.º (supuesto conservador del fake)",
      vn.ok,
      `newUser=${n1.data.newUser}/${n2.data.newUser}, ${showV(vn)}`
    );
  } else {
    check("S16n", "cuenta nueva: dos códigos seguidos", false, `${show(n1)}, ${show(n2)}`);
  }

  // S18 · (PP-W1-FIX, M1) el código de un link de RECOVERY (el que recibe el staff) entra por el canje del portal.
  // La cuenta `+ks-diag-otp` ya existe y está confirmada (S14), como la de un profesional. Nunca se imprime el código.
  const rc = await p.recoveryOtp(p.emailOtp);
  if (rc && /^[0-9]{6,8}$/.test(rc)) {
    const vr = await port.verifyEmailOtp(p.emailOtp, rc);
    check(
      "S18",
      "el email_otp de un generateLink recovery se canjea con type email (riesgo de M1: issued=true + C-PP1 después)",
      vr.ok,
      `${showV(vr)}${vr.ok ? "" : " → GoTrue no lo acepta: el fake es más pesimista; ajustar el fake (la defensa queda)"}`
    );
  } else {
    check("S18", "generateLink recovery trae email_otp de 6 a 8 dígitos", false, rc ? "no son 6 a 8 dígitos" : "sin email_otp");
  }
}

main()
  .then((code) => process.exit(code))
  .catch((e) => {
    // El puerto nunca tira; si algo llega acá es del script. Sin stack con datos.
    console.error(`[${NAME}] error inesperado: ${e instanceof Error ? e.message : String(e)}`);
    process.exit(1);
  });
