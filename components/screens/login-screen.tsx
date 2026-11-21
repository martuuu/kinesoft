import Link from "next/link";
import { AuthShell } from "@/components/auth/auth-shell";
import { SocialButtons } from "@/components/auth/social-buttons";
import { AuthSubmit } from "@/components/auth/auth-submit";
import { Field } from "@/components/ui/field";
import { PasswordInput } from "@/components/ui/password-input";
import { IconAlert, IconClock, IconShield } from "@/components/ui/icons";
import { IDLE_DEFAULT_MINUTES } from "@/lib/idle-logout";
import { BRAND_NAME } from "@/lib/brand";
import type { OAuthProvider } from "@/lib/oauth-start";
import {
  authMethodsSubtitle,
  loginErrorFeedback,
  loginNotice,
  type ConfirmLinkKind,
} from "@/components/screens/auth-feedback";
import { ResendVerification } from "@/components/screens/resend-verification";
import st from "./auth-screens.module.css";

/** Id del aviso de error: los campos lo apuntan con `aria-errormessage` cuando el error es de credenciales. */
export const LOGIN_ALERT_ID = "login-error";

/** Códigos cuyo arreglo está en lo que se tipeó: marcan los dos campos como inválidos (el resto no es culpa del form). */
const FIELD_ERROR_CODES = new Set(["invalid_credentials", "missing_credentials"]);

/**
 * [VX2-a] Login (D-VX1, `design_source/vx0/login-c.html`): AuthShell `product` + card con sociales arriba (D-VX4),
 * «o con tu email» y el form nativo a `/api/auth/sign-in` (funciona sin JS).
 *
 * - El mapa de códigos → mensaje + salidas vive en `auth-feedback.ts` (lógica pura, con su unit test). Acá solo se
 *   pinta: nunca el valor crudo de la query.
 * - Sin «Matrícula» (no existe ese ingreso). «Mantenerme conectado» volvió en la tanda B (§22.13) con efecto real:
 *   destildado, la sesión muere al cerrar el navegador (`lib/supabase/session-mode.ts`).
 * - `providers` lo decide la page con `visibleOAuthProviders()` (D-VX16); la bajada se arma con los mismos.
 * - IN (§27): `reason` (`?reason=idle`, después del cierre por inactividad) pinta un aviso informativo `role="status"`
 *   (mapa cerrado `loginNotice`); con un error en la misma URL manda el error. El hint de «Mantenerme conectado» dice
 *   ahora qué pasa al destildarlo (cierre al cerrar el navegador y a los 15 min sin uso).
 */
export function LoginScreen({
  error,
  next,
  email,
  linkKind,
  providers = [],
  reason,
}: {
  /** IN: motivo informativo (`?reason=`), p. ej. `idle`. */
  reason?: string;
  error?: string;
  next?: string;
  email?: string;
  linkKind?: ConfirmLinkKind;
  providers?: readonly OAuthProvider[];
} = {}) {
  const feedback = loginErrorFeedback(error, linkKind);
  const notice = feedback ? null : loginNotice(reason);
  const fieldsInvalid = Boolean(error && FIELD_ERROR_CODES.has(error));
  // `next` ya viene validado por la page (safeNext); acá solo se propaga.
  const q = next ? `?next=${encodeURIComponent(next)}` : "";
  // Field no recibe `error` (el mensaje está en el aviso, no se repite debajo de cada campo): el input lleva el
  // aria-invalid/aria-errormessage que apunta al aviso. Ver el handoff de field.tsx en el reporte de VX2-a.
  // VX-Z: además `aria-describedby` al aviso: `aria-errormessage` casi no lo leen los lectores de hoy (NVDA/VoiceOver),
  // y sin describedby el campo inválido se anunciaba sin decir por qué. Field lo suma a los suyos.
  const invalidProps = fieldsInvalid
    ? { "aria-invalid": true, "aria-errormessage": LOGIN_ALERT_ID, "aria-describedby": LOGIN_ALERT_ID }
    : {};

  return (
    <AuthShell variant="product" footerLinks={[{ label: `Conocé ${BRAND_NAME}`, href: "/" }]}>
      <div className={st.stack} data-screen-label="Login">
        <div className={st.head}>
          <h1 className={st.title}>Ingresá a tu consultorio</h1>
          <p className={st.sub}>{authMethodsSubtitle(providers)}</p>
        </div>

        {/* PV ZF2 (B11): el aviso de inactividad iba dentro del form, debajo de los botones sociales: quien volvía
            después del cierre lo leía recién a mitad de la card. Es lo primero que tiene que ver, así que va antes de
            las opciones de ingreso. No necesita estar en el form (no lee el email, a diferencia del de error). */}
        {notice && (
          // Informativo (no es un error del form): tonos neutros sobre la base de `.k-alert`.
          <div
            className="k-alert"
            role="status"
            data-testid="login-notice"
            style={{ background: "var(--sky-50)", color: "var(--navy-700)", borderColor: "var(--sky-100)" }}
          >
            {/* GA SET-3: el reloj es de la inactividad; los motivos de la seguridad de la cuenta llevan el escudo. */}
            {reason === "idle" ? <IconClock size={18} /> : <IconShield size={18} />}
            <div className={st.alertBody}>
              <span>{notice}</span>
            </div>
          </div>
        )}

        {providers.length > 0 && (
          <>
            <SocialButtons providers={providers} next={next} className={st.social} />
            <div className="k-divider">o con tu email</div>
          </>
        )}

        <form action={`/api/auth/sign-in${q}`} method="post" className={st.fields}>
          {/* El aviso de error va DENTRO del form: «Reenviar email de confirmación» lee el email que la persona
              tipeó en este form (IAM-2d), sin pedírselo de nuevo. */}
          {feedback && (
            <div className="k-alert" role="alert" id={LOGIN_ALERT_ID}>
              <IconAlert size={18} />
              <div className={st.alertBody}>
                <span>{feedback.message}</span>
                {feedback.ctas.includes("forgot") && (
                  <Link href="/forgot">Pedir un link para crear una contraseña nueva</Link>
                )}
                {feedback.ctas.includes("resend_verification") && (
                  <ResendVerification label="Reenviar email de confirmación" />
                )}
              </div>
            </div>
          )}

          <Field id="login-email" label="Email">
            <input
              className="k-input k-input-lg"
              type="email"
              name="email"
              autoComplete="email"
              inputMode="email"
              required
              defaultValue={email ?? ""}
              placeholder="nombre@ejemplo.com"
              {...invalidProps}
            />
          </Field>

          {/* VX-Z: «¿Olvidaste tu contraseña?» va DESPUÉS del input en el DOM (antes, `labelAside` lo ponía entre el
              email y la contraseña: con Tab, quien tipeaba el email caía en el link en vez de en la contraseña). Se ve
              igual: arriba a la derecha, a la altura del label (mismo font-size y line-height que `.k-label`). */}
          <div style={{ position: "relative" }}>
            <Field id="login-password" label="Contraseña">
              <PasswordInput name="password" autoComplete="current-password" required large {...invalidProps} />
            </Field>
            <Link href="/forgot" className={`k-link ${st.small}`} style={{ position: "absolute", top: 0, right: 0 }}>
              ¿Olvidaste tu contraseña?
            </Link>
          </div>

          {/* «Mantenerme conectado» (tanda B, §22.13; vuelve después del «fuera por ahora» de VX2-a, ahora con efecto
              real: ver lib/supabase/session-mode.ts). El hidden `0` va ANTES del checkbox: destildado = llega solo el
              `0`; tildado = `0` y `1` (gana el `1`); un POST sin el campo (login cacheado de antes) = persistente. */}
          <input type="hidden" name="remember" value="0" />
          <div style={{ display: "grid", gap: 2 }}>
            <label
              htmlFor="login-remember"
              style={{ display: "inline-flex", alignItems: "center", gap: 8, fontSize: 15, color: "var(--navy-700)", cursor: "pointer" }}
            >
              <input
                id="login-remember"
                type="checkbox"
                name="remember"
                value="1"
                defaultChecked
                aria-describedby="login-remember-help"
                style={{ width: 18, height: 18, margin: 0, accentColor: "var(--sky-700)" }}
              />
              Mantenerme conectado
            </label>
            <span id="login-remember-help" className={st.small} style={{ color: "var(--navy-500)", paddingLeft: 26 }}>
              Destildalo en una compu compartida: la sesión se cierra al cerrar el navegador o después de{" "}
              {IDLE_DEFAULT_MINUTES} minutos sin uso.
            </span>
          </div>

          <AuthSubmit label="Ingresar" busyLabel="Ingresando…" />
        </form>

        <p className={st.foot}>
          ¿Todavía no tenés cuenta?{" "}
          <Link href="/signup" className="k-link">
            Creá tu consultorio
          </Link>
        </p>
      </div>
    </AuthShell>
  );
}
