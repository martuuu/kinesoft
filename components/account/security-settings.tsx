"use client";

/**
 * Pantalla de `/cuenta/seguridad` (PL-2a, C-PL6). Tres bloques y la actividad:
 *  - App de autenticación (TOTP de Supabase): QR + código para activarla (el QR es el SVG de Supabase como data URI);
 *  - Código por email: «Mandame un código» + el código para activarla (prueba que la casilla es tuya);
 *  - Códigos de recuperación: cuántos quedan y generar nuevos.
 * Apagar un método y regenerar códigos piden confirmación (`useConfirm`) y step-up (`StepUpProvider`): con la sesión
 * de otra persona abierta en una PC compartida no alcanza para sacarte la 2FA.
 *
 * Los códigos de recuperación se muestran UNA vez (al activar el primer método o al regenerar): el server no los
 * guarda en claro.
 *
 * GA SET-3U1 (C-SET22, D-SET-14): la MISMA pieza monta `/cuenta/seguridad` y la pestaña «Seguridad» de Configuración
 * (`embedded`: cada bloque en una `Card`, sin «Volver»; `AuthShell` lo pone solo la página). Con `account`
 * (`getAccountSecurityOverview`) suma los otros dos bloques de §2.2: **Acceso** (`#acceso`: `EmailCard` y
 * `PasswordCard`) y, en **Sesiones y actividad** (`#sesiones`), `SessionsCard` arriba de la actividad. Sin `account`
 * queda como antes (2FA y actividad). Un solo `StepUpProvider` para todo: cambiar la contraseña o el email con 2FA pide
 * el código con el mismo modal. Después de un cambio, `onChanged` recarga los datos (el panel vuelve a pedir la vista;
 * la página hace `router.refresh()`).
 */
import { useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { useNavigate } from "@/hooks/use-navigate";
import { Button } from "@/components/ui/button";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { useToast } from "@/components/ui/toast";
import { TotpCodeInput } from "@/components/account/totp-code-input";
import { EmailCard } from "@/components/account/email-card";
import { PasswordCard } from "@/components/account/password-card";
import { SessionsCard } from "@/components/account/sessions-card";
import { formatSecurityWhen, SecurityBlock, SecurityError, SecurityRow } from "@/components/account/security-parts";
import { ScopeTag } from "@/components/configuracion/scope-tag";
import { ACCOUNT_EVENT_LABELS, type AccountSecurityOverview } from "@/lib/account-security-types";
import { StepUpProvider, useStepUpAction } from "@/components/account/step-up-modal";
import {
  confirmTotpEnrollment,
  disableMethod,
  enableEmailMethod,
  regenerateRecoveryCodes,
  requestEmailCode,
  startTotpEnrollment,
} from "@/lib/two-factor";
import type { TotpEnrollmentView } from "@/lib/two-factor-types";
import type { TwoFactorOverview } from "@/lib/two-factor-internal";
import { BRAND_NAME } from "@/lib/brand";

const NETWORK = "No se pudo completar. Revisá la conexión y probá de nuevo.";

const EVENT_LABEL: Record<string, string> = {
  "two_factor.totp_enabled": "Activaste la app de autenticación",
  "two_factor.totp_disabled": "Desactivaste la app de autenticación",
  "two_factor.email_enabled": "Activaste la verificación por email",
  "two_factor.email_disabled": "Desactivaste la verificación por email",
  "two_factor.recovery_generated": "Se generaron códigos de recuperación",
  "two_factor.recovery_used": "Se usó un código de recuperación",
  "two_factor.email_code_locked": "Se bloqueó un código por email (demasiados intentos)",
  "two_factor.reset_by_platform": `El equipo de ${BRAND_NAME} restableció tu verificación`,
  // PV (§27, LG-S/LG-U): el evento lo escribe `recordLegalAcceptanceInTx` (alta, onboarding o invitación).
  "legal.accepted": "Aceptaste los Términos y la Política de privacidad",
  // CF3b (CT-L): la matrícula de la persona, en «Mi agenda».
  "license.updated": "Cambiaste tu matrícula",
  "license.cleared": "Borraste tu matrícula",
  // CF3 ZF4a: la foto de la persona (avatar, turnero y sede), en «Mi agenda».
  "photo.updated": "Cambiaste tu foto",
  "photo.removed": "Borraste tu foto",
  // GA SET-3 (C-SET18): contraseña, email de acceso y sesiones (`account.*`, los escribe `lib/account-security-internal`).
  ...ACCOUNT_EVENT_LABELS,
};

/** Títulos de los tres bloques (§2.2 del diseño SET; los `id` son las anclas de `seguridad#…`). */
export const SECURITY_BLOCK_TITLE = {
  acceso: "Acceso",
  "dos-pasos": "Verificación en dos pasos",
  sesiones: "Sesiones y actividad",
} as const;

export type SecuritySettingsProps = {
  overview: TwoFactorOverview;
  emailMasked: string;
  /** «Volver» (solo la página). En `embedded` no se pinta. */
  backHref?: string | null;
  /** Pestaña «Seguridad» de Configuración: cada bloque en una `Card`, sin «Volver». */
  embedded?: boolean;
  /** C-SET22: con esto se pintan «Acceso» y «Otras sesiones». */
  account?: AccountSecurityOverview | null;
  /** Recargar después de un cambio. Sin esto, `router.refresh()` (la página es server). */
  onChanged?: () => void;
};

export function SecuritySettings(props: SecuritySettingsProps) {
  return (
    <StepUpProvider>
      <SecuritySettingsInner {...props} />
    </StepUpProvider>
  );
}

function SecuritySettingsInner({ overview, emailMasked, backHref, embedded = false, account = null, onChanged }: SecuritySettingsProps) {
  const router = useRouter();
  const refresh = () => {
    if (onChanged) onChanged();
    else router.refresh(); // refresh-ok: las actions de 2FA y de la cuenta no revalidan (página fuera de los grupos)
  };
  const confirm = useConfirm();
  const toast = useToast();
  const runStepUp = useStepUpAction();
  const [codes, setCodes] = useState<string[] | null>(null);
  // GA LOAD-SHL: qué acción está en vuelo (antes un `busy` booleano que solo deshabilitaba los tres botones): el que se
  // tocó muestra la órbita (`busy`) y los otros quedan deshabilitados. Al salir a /login queda en vuelo hasta que la
  // página llega (`useNavigate`), así no se vuelve a tocar en el medio.
  const { navigate } = useNavigate();
  const [busy, setBusy] = useState<"totp" | "email" | "regen" | null>(null);
  const { methods } = overview;
  const anyMethod = methods.totp || methods.email;

  const onEnabled = (recoveryCodes: string[] | null, what: string) => {
    toast.success(what);
    if (recoveryCodes) setCodes(recoveryCodes);
    refresh();
  };

  async function onDisable(method: "totp" | "email") {
    const last = (method === "totp" ? !methods.email : !methods.totp);
    const ok = await confirm({
      title: method === "totp" ? "¿Desactivar la app de autenticación?" : "¿Desactivar el código por email?",
      message: last
        ? "Es tu único método: tu cuenta queda sin verificación en dos pasos y se borran tus códigos de recuperación. No vas a poder cambiar el plan, los permisos ni la titularidad hasta activarla de nuevo."
        : "Vas a seguir teniendo el otro método.",
      confirmLabel: "Desactivar",
      tone: "danger",
    });
    if (!ok) return;
    setBusy(method);
    let leaving = false;
    try {
      const r = await runStepUp(() => disableMethod(method));
      if (!r.ok) {
        toast.error("No se pudo desactivar", { description: r.error });
        return;
      }
      if (r.data.signedOut) {
        toast.info("Listo. Por seguridad, volvé a entrar.");
        leaving = true;
        navigate("/login", { replace: true });
        return;
      }
      toast.success("Listo, quedó desactivado");
      refresh();
    } catch {
      toast.error("No se pudo desactivar", { description: NETWORK });
    } finally {
      if (!leaving) setBusy(null);
    }
  }

  async function onRegenerate() {
    const ok = await confirm({
      title: "¿Generar códigos nuevos?",
      message: "Los códigos que tenés dejan de servir.",
      confirmLabel: "Generar",
    });
    if (!ok) return;
    setBusy("regen");
    try {
      const r = await runStepUp(() => regenerateRecoveryCodes());
      if (!r.ok) {
        toast.error("No se pudieron generar", { description: r.error });
        return;
      }
      setCodes(r.data.recoveryCodes);
      refresh();
    } catch {
      toast.error("No se pudieron generar", { description: NETWORK });
    } finally {
      setBusy(null);
    }
  }

  if (codes) return <RecoveryCodesPanel codes={codes} onDone={() => setCodes(null)} />;

  const scope = embedded ? <ScopeTag scope="tuyo" /> : undefined;
  return (
    <div data-security-settings={embedded ? "embedded" : "page"} style={{ display: "grid", gap: embedded ? 16 : 4 }}>
      {account && (
        <SecurityBlock id="acceso" title={SECURITY_BLOCK_TITLE.acceso} embedded={embedded} aside={scope}>
          <EmailCard
            email={account.email}
            canChangeEmail={account.canChangeEmail}
            emailLocked={account.emailLocked}
            oauthProviders={account.oauthProviders}
            pendingEmailChange={account.pendingEmailChange}
            onChanged={refresh}
          />
          <PasswordCard oauthProviders={account.oauthProviders} onChanged={refresh} />
        </SecurityBlock>
      )}

      <SecurityBlock
        id="dos-pasos"
        title={SECURITY_BLOCK_TITLE["dos-pasos"]}
        embedded={embedded}
        aside={account ? undefined : scope}
        data-set-home="dos-pasos"
      >
        <SecurityRow
          title="App de autenticación"
          status={methods.totp}
          hint="Un código de 6 números que cambia cada 30 segundos en tu teléfono (Google Authenticator, 1Password, Authy…)."
        >
          {methods.totp ? (
            <Button variant="ghost" onClick={() => onDisable("totp")} busy={busy === "totp"} disabled={busy !== null}>
              Desactivar
            </Button>
          ) : (
            <TotpSetup onEnabled={(c) => onEnabled(c, "Activaste la app de autenticación")} />
          )}
        </SecurityRow>

        <SecurityRow
          title="Código por email"
          status={methods.email}
          hint={`Te mandamos un código de 6 números${emailMasked ? ` a ${emailMasked}` : ""} cada vez que lo necesites.`}
        >
          {methods.email ? (
            <Button variant="ghost" onClick={() => onDisable("email")} busy={busy === "email"} disabled={busy !== null}>
              Desactivar
            </Button>
          ) : (
            <EmailSetup onEnabled={(c) => onEnabled(c, "Activaste la verificación por email")} />
          )}
        </SecurityRow>

        {anyMethod && (
          <SecurityRow
            title="Códigos de recuperación"
            hint={
              overview.recoveryCodesLeft > 0
                ? `Te ${overview.recoveryCodesLeft === 1 ? "queda 1 código" : `quedan ${overview.recoveryCodesLeft} códigos`}. Sirven si perdés el teléfono o no te llega el mail; cada uno se usa una vez.`
                : "No te quedan códigos. Generá nuevos y guardalos en un lugar seguro."
            }
          >
            <Button variant="ghost" onClick={onRegenerate} busy={busy === "regen"} disabled={busy !== null}>
              Generar códigos nuevos
            </Button>
          </SecurityRow>
        )}
      </SecurityBlock>

      <SecurityBlock id="sesiones" title={SECURITY_BLOCK_TITLE.sesiones} embedded={embedded}>
        {account && <SessionsCard onChanged={refresh} />}
        <section aria-labelledby="sec-activity" style={{ paddingTop: 14, borderTop: "1px solid rgba(15,30,51,0.06)" }}>
          <h3 id="sec-activity" style={{ fontSize: 13.5, fontWeight: 700, color: "var(--navy-900)", margin: "0 0 8px" }}>
            Actividad reciente
          </h3>
          {overview.events.length === 0 ? (
            <p style={{ margin: 0, fontSize: 12.5, color: "var(--navy-500)" }}>Todavía no hay cambios de seguridad en tu cuenta.</p>
          ) : (
            <ul style={{ listStyle: "none", margin: 0, padding: 0, display: "grid", gap: 6 }}>
              {overview.events.map((e) => (
                <li key={e.id} style={{ fontSize: 12.5, color: "var(--navy-700)", display: "flex", gap: 8, justifyContent: "space-between", flexWrap: "wrap" }}>
                  <span>{EVENT_LABEL[e.kind] ?? "Cambio de seguridad"}</span>
                  <time dateTime={e.createdAt} style={{ color: "var(--navy-500)" }}>
                    {formatSecurityWhen(e.createdAt)}
                  </time>
                </li>
              ))}
            </ul>
          )}
        </section>
      </SecurityBlock>

      {!embedded && backHref && (
        <a href={backHref} style={{ marginTop: 18, fontSize: 13, color: "var(--sky-700)", fontWeight: 600, textAlign: "center" }}>
          Volver
        </a>
      )}
    </div>
  );
}

/** El secreto base32 en grupos de 4 para tipearlo sin perderse. */
function groupSecret(secret: string): string {
  return secret.replace(/\s+/g, "").replace(/(.{4})/g, "$1 ").trim();
}

function TotpSetup({ onEnabled }: { onEnabled: (codes: string[] | null) => void }) {
  const [enrollment, setEnrollment] = useState<TotpEnrollmentView | null>(null);
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  // A pedido (botón) y no al montar: un prefetch o un doble render no crea factores sueltos en Supabase.
  const start = async () => {
    if (pending) return;
    setPending(true);
    setError(null);
    try {
      const r = await startTotpEnrollment();
      if (!r.ok) setError(r.error);
      else {
        setEnrollment(r.data);
        setCode("");
      }
    } catch {
      setError(NETWORK);
    } finally {
      setPending(false);
    }
  };

  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (pending || !enrollment) return;
    setPending(true);
    setError(null);
    try {
      const r = await confirmTotpEnrollment(enrollment.factorId, code);
      if (!r.ok) {
        setError(r.error);
        setPending(false);
        return;
      }
      onEnabled(r.data.recoveryCodes);
    } catch {
      setError(NETWORK);
      setPending(false);
    }
  };

  if (!enrollment) {
    return (
      <div style={{ display: "grid", gap: 8 }}>
        {error && <SecurityError>{error}</SecurityError>}
        <Button variant="primary" onClick={start} busy={pending} busyText="Generando…">
          Activar con una app
        </Button>
      </div>
    );
  }

  return (
    <form onSubmit={submit} style={{ display: "grid", gap: 12 }}>
      {enrollment.existing ? (
        <p style={{ margin: 0, fontSize: 13, color: "var(--navy-700)", lineHeight: 1.5 }}>
          Ya tenés {BRAND_NAME} cargado en tu app de autenticación. Escribí el código que muestra para activarla.
        </p>
      ) : (
        <div style={{ display: "grid", justifyItems: "center", gap: 10 }}>
          <p style={{ margin: 0, fontSize: 13, color: "var(--navy-700)", lineHeight: 1.5 }}>
            Escaneá el código QR con tu app de autenticación y escribí el código de 6 números que te muestra.
          </p>
          {enrollment.qrCode && (
            // SVG de Supabase como data URI (CSP: img-src data:). Fondo blanco: las apps no leen el QR sobre vidrio.
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={enrollment.qrCode}
              alt="Código QR para tu app de autenticación"
              width={196}
              height={196}
              style={{ background: "#fff", padding: 10, borderRadius: 16 }}
            />
          )}
          {enrollment.secret && (
            <div style={{ fontSize: 12.5, color: "var(--navy-500)", textAlign: "center" }}>
              ¿No podés escanearlo? Cargá este código a mano:
              <code
                style={{
                  display: "block",
                  marginTop: 6,
                  fontFamily: "'JetBrains Mono', ui-monospace, monospace",
                  fontSize: 13,
                  color: "var(--navy-900)",
                  overflowWrap: "anywhere",
                  userSelect: "all",
                }}
              >
                {groupSecret(enrollment.secret)}
              </code>
            </div>
          )}
        </div>
      )}
      <TotpCodeInput value={code} onChange={setCode} disabled={pending} error={error} autoFocus />
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
        <Button type="submit" variant="primary" busy={pending} busyText="Verificando…">
          Activar
        </Button>
        <Button type="button" variant="ghost" onClick={() => setEnrollment(null)} disabled={pending}>
          Cancelar
        </Button>
      </div>
    </form>
  );
}

function EmailSetup({ onEnabled }: { onEnabled: (codes: string[] | null) => void }) {
  const [sentTo, setSentTo] = useState<string | null>(null);
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  // GA LOAD-SHL: `sending` distingue el envío del código de la verificación: con un solo `pending`, «Mandame otro
  // código» ponía «Verificando…» en «Activar» y él mismo no daba señal.
  const [sending, setSending] = useState(false);

  const send = async () => {
    if (pending) return;
    setPending(true);
    setSending(true);
    setError(null);
    try {
      const r = await requestEmailCode("enroll_email");
      if (!r.ok) setError(r.error);
      else setSentTo(r.data.sentTo);
    } catch {
      setError(NETWORK);
    } finally {
      setPending(false);
      setSending(false);
    }
  };

  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (pending) return;
    setPending(true);
    setError(null);
    try {
      const r = await enableEmailMethod(code);
      if (!r.ok) {
        setError(r.error);
        setPending(false);
        return;
      }
      onEnabled(r.data.recoveryCodes);
    } catch {
      setError(NETWORK);
      setPending(false);
    }
  };

  if (!sentTo) {
    return (
      <div style={{ display: "grid", gap: 8 }}>
        {error && <SecurityError>{error}</SecurityError>}
        <Button variant="primary" onClick={send} busy={pending} busyText="Mandando…">
          Activar por email
        </Button>
      </div>
    );
  }
  return (
    <form onSubmit={submit} style={{ display: "grid", gap: 12 }}>
      <p role="status" style={{ margin: 0, fontSize: 13, color: "var(--navy-700)" }}>
        Te mandamos un código a {sentTo}. Vence en 10 minutos.
      </p>
      <TotpCodeInput value={code} onChange={setCode} disabled={pending} error={error} autoFocus label="Código del email" />
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
        <Button type="submit" variant="primary" busy={pending && !sending} disabled={pending} busyText="Verificando…">
          Activar
        </Button>
        <Button type="button" variant="ghost" onClick={send} busy={sending} busyText="Mandando…" disabled={pending}>
          Mandame otro código
        </Button>
      </div>
    </form>
  );
}

/** Los códigos en claro, una sola vez. Exportado para el render test. */
export function RecoveryCodesPanel({ codes, onDone }: { codes: string[]; onDone: () => void }) {
  const toast = useToast();
  const text = codes.join("\n");
  return (
    <div role="region" aria-label="Códigos de recuperación" style={{ display: "grid", gap: 14 }}>
      <h2 className="k-display" style={{ fontSize: 22, margin: 0, lineHeight: 1.2 }}>
        Guardá tus códigos de recuperación
      </h2>
      <p style={{ margin: 0, fontSize: 13.5, color: "var(--navy-700)", lineHeight: 1.55 }}>
        Si perdés el teléfono o no te llega el mail, entrás con uno de estos códigos. Cada uno sirve una sola vez. No
        los vas a volver a ver: guardalos en tu gestor de contraseñas o imprimilos.
      </p>
      <ol
        style={{
          margin: 0,
          padding: "12px 16px 12px 36px",
          background: "#fff",
          borderRadius: 12,
          border: "1px solid rgba(15,30,51,0.08)",
          display: "grid",
          gridTemplateColumns: "repeat(auto-fill, minmax(130px, 1fr))",
          gap: "6px 18px",
          fontFamily: "'JetBrains Mono', ui-monospace, monospace",
          fontSize: 14,
          color: "var(--navy-900)",
        }}
      >
        {codes.map((c) => (
          <li key={c}>{c}</li>
        ))}
      </ol>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
        <Button
          type="button"
          variant="ghost"
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(text);
              toast.success("Códigos copiados");
            } catch {
              toast.error("No se pudieron copiar", { description: "Seleccionalos y copialos a mano." });
            }
          }}
        >
          Copiar
        </Button>
        <Button type="button" variant="primary" onClick={onDone}>
          Listo, los guardé
        </Button>
      </div>
    </div>
  );
}
