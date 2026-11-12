/**
 * PP-OTP-PORT (§33 PP-W1) · Links y OTP del GoTrue FALSO del E2E. Lo monta `start-server.mjs` (un solo proceso con
 * `next start`) y lo prueba por HTTP con supabase-js real `tests/unit/pp-otp-e2e-gotrue.test.ts`.
 *
 * Por qué un módulo aparte y no más ramas en `start-server.mjs`: ese script hace `next build` al importarse, así que no
 * se puede testear; esto sí, y lo que tiene que coincidir con GoTrue es el cable (rutas, cuerpo, forma de la respuesta
 * que transforma auth-js y el `error_code`). Antes, `admin/generate_link` y `verify` caían en el `200 {}` genérico: el
 * puerto real respondía «respuesta sin hashed_token» y ningún flujo con link o código se podía ejercitar en el E2E.
 *
 * Mismos supuestos que el fake de unit (`tests/helpers/gotrue-fake.ts`, [S3]-[S8] y [S13]-[S17]), resumidos:
 *   - POST /auth/v1/admin/generate_link {type,email,password?} → usuario + `hashed_token` (sha224(email+otp)) +
 *     `email_otp` de `otpLength` dígitos (6 por defecto; 8 con `E2E_OTP_LENGTH=8`, PP-ZF1/ZA-1) + `verification_type`.
 *     magiclink sin cuenta la crea (en memoria) como `signup`;
 *     recovery sin cuenta → 404; signup/invite sobre confirmada → 422 email_exists; signup sin cuenta ni password → 422.
 *     El token nuevo pisa el anterior de la misma columna (confirmation/recovery) y se re-emite dentro de los 60 s.
 *   - POST /auth/v1/verify {type:"email",email,token} o {type,token_hash} → sesión (la arma `sessionFor` del server,
 *     firmada como las del login); un solo uso; vence a la hora; incorrecto/usado/vencido → 403 `otp_expired`.
 *   - GET /__e2e/otp?email=<email> → `{ code }` del último código emitido para ese email, o 404. Es como el E2E «lee
 *     el mail» (EMAIL_TRANSPORT=log no guarda nada): solo existe en este server de 127.0.0.1, nunca en la app.
 * Los usuarios del archivo (`tests/e2e/.state/users.json`) se tratan como confirmados; los que crea un link o un código
 * viven en memoria (`allUsers()` los suma para el login, el refresh y `GET /user`). Nunca se imprime un código.
 */
import { createHash, randomInt, randomUUID } from "node:crypto";

const json = (res, status, body) => {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
};
// auth-js lee `error_code` cuando la respuesta no trae el header de versión de API (este server no lo manda).
const apiError = (res, status, code, msg) => json(res, status, { code, error_code: code, msg, message: msg });

function readJson(req) {
  return new Promise((ok) => {
    let data = "";
    req.on("data", (c) => (data += c));
    req.on("end", () => {
      try {
        ok(data ? JSON.parse(data) : {});
      } catch {
        ok({});
      }
    });
  });
}

const norm = (e) => String(e ?? "").trim().toLowerCase();

/**
 * @param {{
 *   fileUsers: () => Array<{ id: string; email: string; password?: string | null; fullName?: string | null }>;
 *   toAuthUser: (u: any) => Record<string, unknown>;
 *   sessionFor: (u: any) => Record<string, unknown>;
 *   now?: () => number;
 *   otpExpSeconds?: number;
 *   otpLength?: number;
 * }} deps
 */
export function createGotrueLinkFake({ fileUsers, toAuthUser, sessionFor, now = () => Date.now(), otpExpSeconds = 3600, otpLength = 6 }) {
  // PP-ZF1 (ZA-1): «Email OTP Length» de Supabase, de 6 (default) a 8 (recomendado). Fuera de eso, 6.
  const digits = otpLength >= 6 && otpLength <= 8 ? Math.floor(otpLength) : 6;
  /** Usuarios creados por un link o un código: id → { id, email, password, fullName, emailConfirmedAt }. */
  const mem = new Map();
  /** Tokens vivos: userId → { confirmation?, recovery? } con { otp, hashedToken, sentAt }. */
  const tokens = new Map();
  /** Último código por email (para /__e2e/otp). */
  const lastByEmail = new Map();

  const allUsers = () => [...fileUsers(), ...mem.values()];
  const byEmail = (email) => allUsers().find((u) => norm(u.email) === norm(email));
  // Los del archivo no tienen `emailConfirmedAt`: el login del E2E los trata como confirmados (authUserOf del server).
  const isConfirmed = (u) => u.emailConfirmedAt !== null;

  function createMem(email, password = null) {
    const u = { id: randomUUID(), email: norm(email), password, fullName: null, emailConfirmedAt: null };
    mem.set(u.id, u);
    return u;
  }

  async function generateLink(req, res) {
    const body = await readJson(req);
    const type = body.type;
    const email = norm(body.email);
    if (!email || !["magiclink", "recovery", "signup", "invite"].includes(type)) {
      return apiError(res, 422, "validation_failed", "Invalid generate link params");
    }
    let u = byEmail(email);
    let verificationType = type;
    if (type === "recovery") {
      if (!u) return apiError(res, 404, "user_not_found", "User with this email not found");
    } else if (type === "magiclink") {
      if (!u) {
        u = createMem(email);
        verificationType = "signup";
      }
    } else {
      if (u && isConfirmed(u)) return apiError(res, 422, "email_exists", "A user with this email address has already been registered");
      if (!u) {
        if (type === "signup" && !body.password) return apiError(res, 422, "validation_failed", "Signup requires a valid password");
        if (type === "signup" && String(body.password).length < 6) {
          return json(res, 422, { code: "weak_password", error_code: "weak_password", msg: "Password should be at least 6 characters", weak_password: { reasons: ["length"] } });
        }
        u = createMem(email, type === "signup" ? String(body.password) : null);
      }
    }
    const slot = verificationType === "magiclink" || verificationType === "recovery" ? "recovery" : "confirmation";
    const otp = String(randomInt(0, 10 ** digits)).padStart(digits, "0");
    const hashedToken = createHash("sha224").update(norm(u.email) + otp).digest("hex");
    const live = tokens.get(u.id) ?? {};
    live[slot] = { otp, hashedToken, sentAt: now() };
    tokens.set(u.id, live);
    lastByEmail.set(norm(u.email), otp);
    return json(res, 200, {
      ...toAuthUser(u),
      action_link: `http://127.0.0.1/auth/v1/verify?token=${hashedToken}&type=${verificationType}`,
      email_otp: otp,
      hashed_token: hashedToken,
      redirect_to: body.redirect_to ?? "",
      verification_type: verificationType,
    });
  }

  async function verify(req, res) {
    const body = await readJson(req);
    let hit = null;
    if (typeof body.token_hash === "string" && body.token_hash) {
      for (const [userId, live] of tokens) {
        for (const slot of ["confirmation", "recovery"]) {
          if (live[slot]?.hashedToken === body.token_hash) {
            const u = allUsers().find((x) => x.id === userId);
            if (u) hit = { u, slot, tok: live[slot] };
          }
        }
      }
    } else if (body.type === "email" && typeof body.token === "string") {
      const u = byEmail(body.email);
      const live = u ? tokens.get(u.id) : undefined;
      if (u && live) {
        for (const slot of ["confirmation", "recovery"]) if (live[slot]?.otp === body.token) hit = { u, slot, tok: live[slot] };
      }
    }
    if (!hit || now() - hit.tok.sentAt > otpExpSeconds * 1000) {
      return apiError(res, 403, "otp_expired", "Token has expired or is invalid");
    }
    delete tokens.get(hit.u.id)[hit.slot];
    if (mem.has(hit.u.id) && hit.u.emailConfirmedAt === null) hit.u.emailConfirmedAt = new Date(now()).toISOString();
    return json(res, 200, sessionFor(hit.u));
  }

  return {
    allUsers,
    lastOtp: (email) => lastByEmail.get(norm(email)) ?? null,
    /** Atiende las rutas de links/OTP; devuelve false si la request no es suya (el server sigue con lo demás). */
    async handle(req, res, url) {
      if (req.method === "POST" && url.pathname === "/auth/v1/admin/generate_link") return (await generateLink(req, res), true);
      if (req.method === "POST" && url.pathname === "/auth/v1/verify") return (await verify(req, res), true);
      if (req.method === "GET" && url.pathname === "/__e2e/otp") {
        const code = lastByEmail.get(norm(url.searchParams.get("email")));
        if (code) json(res, 200, { code });
        else json(res, 404, { error: "sin código para ese email" });
        return true;
      }
      return false;
    },
  };
}
