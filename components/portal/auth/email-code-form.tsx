"use client";

/**
 * PP-UI-AUTH (W4) · la isla del ingreso con email: el código de 6 números (C-PP2, `PORTAL_AUTH_MODE=otp`) o el link
 * mágico de siempre (`link`, el default hasta que S13-S17 den verde contra Supabase real).
 *
 * Presupuesto: ≤ 4 kB gz (§5.1). Por eso sin `Button`/`Field` del workspace ni íconos: clases de `auth.module.css`, el
 * copy de `auth-copy.ts` (sin imports) y las tres actions (en el cliente son solo referencias).
 *
 * Escritura con `useLightSave` (AGENTS §5): un solo envío en vuelo (el doble toque no pide dos códigos ni quema el
 * contador de 3/h), «Enviando…» al instante y ningún throw al error boundary. El canje que sale bien NO vuelve: la
 * action hace `redirect(303)` al `next` ya saneado y `useLightSave` re-tira el NEXT_REDIRECT para que Next navegue.
 *
 * Nada de auth en la URL ni en logs (C-PP6): el email y el código viven en el estado del componente y viajan solo en el
 * cuerpo del POST de la action; el form tiene `noValidate` y una action de cliente (sin JS no manda nada, en vez de un
 * GET con el email en la barra como pasaba antes de VX-Z).
 *
 * Código: UN input con `autocomplete="one-time-code"` (iOS/Android ofrecen el código del mail) sobre 6 celdas visuales
 * (prototipo `entrada.html#codigo`). `maxLength` holgado y filtro a dígitos en `onChange`: con `maxLength=6`, pegar
 * «482 913» se cortaba ANTES del filtro y quedaban 5 dígitos. Con 6 dígitos se canjea solo (el botón queda para
 * reintentar). Reenviar se habilita a los 60 s en el CLIENTE (D-PP-11; un reenvío antes responde igual y no manda nada).
 */
import { useEffect, useRef, useState, type Ref } from "react";
import { useLightSave } from "@/hooks/use-light-save";
import { requestPortalCode, requestPortalLink, verifyPortalCode } from "@/lib/portal-auth";
import { PORTAL_AUTH_COPY as C, PORTAL_RESEND_AFTER_SEC, portalCodeDigits, portalResendLabel } from "./auth-copy";
import s from "./auth.module.css";

export type EmailCodeFormProps = {
  mode: "link" | "otp";
  /** Destino después del canje, YA saneado con `safePortalNext` por la página (el server lo vuelve a sanear). */
  next: string;
  /** Modo link: consultorio y sección a los que vuelve el link (`?c=` / `?n=`, el server los re-valida). */
  slug?: string | null;
  section?: string | null;
  /** Token de `/portal/vincular?t=`: el link vuelve a la invitación (modo link). */
  inviteToken?: string | null;
  /** Hay botones de Google/Facebook en la pantalla (cambia la pista de «¿No te llega?»). */
  social?: boolean;
};

type Step = "email" | "code" | "link";

export function EmailCodeForm({ mode, next, slug, section, inviteToken, social }: EmailCodeFormProps) {
  const save = useLightSave();
  const [step, setStep] = useState<Step>("email");
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [msg, setMsg] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [resent, setResent] = useState(false);
  const [until, setUntil] = useState(0);
  const [now, setNow] = useState(0);
  const title = useRef<HTMLHeadingElement>(null);

  const left = Math.max(0, Math.ceil((until - now) / 1000));
  useEffect(() => {
    if (step === "email" || left <= 0) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [step, left]);
  // El título de la espera recibe el foco al aparecer (el botón que se tocó desaparece; VX-Z).
  useEffect(() => {
    if (step !== "email") title.current?.focus();
  }, [step]);

  const shown = error ?? save.thrown;

  function started(m: string, after: number, to: Step, again: boolean) {
    const t = Date.now();
    setMsg(m);
    setStep(to);
    setNow(t);
    setUntil(t + after * 1000);
    setResent(again);
    setCode("");
    setError(null);
  }

  const askCode = (again: boolean) =>
    save.run(again ? "resend" : "send", async () => {
      const fd = new FormData();
      fd.set("email", email);
      const r = await requestPortalCode(fd);
      if (!r.ok) return setError(r.fieldErrors?.email?.[0] ?? r.error);
      started(r.data.message, r.data.resendAfterSec || PORTAL_RESEND_AFTER_SEC, "code", again);
    });

  const askLink = (again: boolean) =>
    save.run(again ? "resend" : "link", async () => {
      const fd = new FormData();
      fd.set("email", email);
      if (slug) fd.set("slug", slug);
      if (slug && section) fd.set("n", section);
      if (inviteToken) fd.set("t", inviteToken);
      const r = await requestPortalLink(fd);
      if (!r.ok) return setError(r.fieldErrors?.email?.[0] ?? r.error);
      started(r.data.message, PORTAL_RESEND_AFTER_SEC, "link", again);
    });

  const verify = (value: string) =>
    save.run("verify", async () => {
      const fd = new FormData();
      fd.set("email", email);
      fd.set("code", value);
      fd.set("next", next);
      const r = await verifyPortalCode(fd);
      if (!r.ok) setError(r.error);
    });

  if (step === "email") {
    return (
      <EmailStep
        mode={mode}
        email={email}
        error={shown}
        busyKey={save.busy ? (save.isBusy("send") ? "send" : save.isBusy("link") ? "link" : "other") : null}
        onEmail={(v) => {
          setEmail(v);
          setError(null);
        }}
        onCode={() => askCode(false)}
        onLink={() => askLink(false)}
      />
    );
  }

  return (
    <WaitStep
      kind={step}
      titleRef={title}
      email={email}
      message={msg}
      code={code}
      error={shown}
      resent={resent}
      secondsLeft={left}
      busyKey={save.busy ? (save.isBusy("verify") ? "verify" : save.isBusy("resend") ? "resend" : "other") : null}
      social={!!social}
      onChangeEmail={() => setStep("email")}
      onCode={(raw) => {
        const d = portalCodeDigits(raw);
        setCode(d);
        setError(null);
        // Se canjea solo al completar 6 dígitos DISTINTOS de los que ya estaban (después de un error, pegar o
        // autocompletar el código nuevo reemplaza los 6 de una: `code.length < 6` no alcanzaba).
        if (d.length === 6 && d !== code) verify(d);
      }}
      onVerify={() => {
        if (code.length === 6) verify(code);
      }}
      onResend={() => {
        if (left <= 0) (step === "code" ? askCode : askLink)(true);
      }}
    />
  );
}

/** Paso 1: el email. Presentacional (lo pinta el render test sin estado). */
export function EmailStep({
  mode,
  email,
  error,
  busyKey,
  onEmail,
  onCode,
  onLink,
}: {
  mode: "link" | "otp";
  email: string;
  error: string | null;
  /** Qué envío está en vuelo (`send` | `link` | otro) o null. */
  busyKey: string | null;
  onEmail: (v: string) => void;
  onCode: () => void;
  onLink: () => void;
}) {
  const otp = mode === "otp";
  const busy = busyKey !== null || undefined;
  return (
    <form className={s.stack} noValidate action={() => (otp ? onCode() : onLink())}>
      <div className={s.field}>
        <label htmlFor="portal-email">{C.emailLabel}</label>
        <input
          id="portal-email"
          className={s.input}
          name="email"
          type="email"
          inputMode="email"
          autoComplete="email"
          autoCapitalize="none"
          spellCheck={false}
          placeholder={C.emailPlaceholder}
          value={email}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? "portal-email-err" : undefined}
          onChange={(e) => onEmail(e.target.value)}
        />
        {error && (
          <p id="portal-email-err" className={s.err} role="alert">
            {error}
          </p>
        )}
      </div>
      <button type="submit" className={`${s.btn} ${s.primary}`} aria-disabled={busy}>
        {busyKey === (otp ? "send" : "link") ? (
          C.sending
        ) : (
          <>
            <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
              <rect x="3" y="5" width="18" height="14" rx="3" />
              <path d="M4 7l8 6 8-6" />
            </svg>
            {otp ? C.codeCta : C.linkCta}
          </>
        )}
      </button>
      <p className={`${s.hint} ${s.center}`}>{otp ? C.codeLead : C.linkLead}</p>
      {otp && (
        // H-OTP «Prefiero un link»: el link mágico sigue disponible con el código prendido (mismo email).
        <button type="button" className={`${s.btn} ${s.ghost}`} onClick={onLink} aria-disabled={busy}>
          {busyKey === "link" ? C.sending : C.preferLink}
        </button>
      )}
    </form>
  );
}

/** Paso 2: la espera (código de 6 números o «revisá tu email» del link). Presentacional. */
export function WaitStep({
  kind,
  titleRef,
  email,
  message,
  code,
  error,
  resent,
  secondsLeft,
  busyKey,
  social,
  onChangeEmail,
  onCode,
  onVerify,
  onResend,
}: {
  kind: "code" | "link";
  titleRef?: Ref<HTMLHeadingElement>;
  email: string;
  /** La respuesta ÚNICA del server (no dice «te mandamos»: C-PP2). */
  message: string;
  code: string;
  error: string | null;
  resent: boolean;
  secondsLeft: number;
  busyKey: string | null;
  social: boolean;
  onChangeEmail: () => void;
  onCode: (raw: string) => void;
  onVerify: () => void;
  onResend: () => void;
}) {
  const isCode = kind === "code";
  return (
    // `data-step="wait"`: el CSS esconde el título grande y los botones sociales mientras se espera (prototipo «Código»).
    <div className={s.stack} data-step="wait">
      <div className={s.waitHead}>
        <h2 ref={titleRef} tabIndex={-1} className={s.waitTitle}>
          {C.waitTitle}
        </h2>
        <p className={s.lead}>{message}</p>
      </div>
      <div className={s.lockrow}>
        <span className={s.lockEmail}>{email}</span>
        <button type="button" className={s.linkBtn} onClick={onChangeEmail}>
          {C.changeEmail}
        </button>
      </div>
      {isCode && (
        <form className={s.stack} noValidate action={onVerify}>
          <div className={s.field}>
            <label htmlFor="portal-code">{C.codeLabel}</label>
            <div className={s.otp} data-error={error ? "" : undefined}>
              <input
                id="portal-code"
                name="code"
                type="text"
                inputMode="numeric"
                autoComplete="one-time-code"
                pattern="[0-9]*"
                maxLength={20}
                autoFocus
                value={code}
                aria-invalid={error ? true : undefined}
                aria-describedby={`portal-code-help${error ? " portal-code-err" : ""}`}
                onChange={(e) => onCode(e.target.value)}
              />
              {[0, 1, 2, 3, 4, 5].map((i) => (
                <span key={i} className={s.cell} data-cur={i === code.length ? "" : undefined} aria-hidden="true">
                  {code[i] ?? ""}
                </span>
              ))}
            </div>
            {error && (
              <p id="portal-code-err" className={s.err} role="alert">
                {error}
              </p>
            )}
          </div>
          <button
            type="submit"
            className={`${s.btn} ${s.primary}`}
            aria-disabled={code.length < 6 || busyKey !== null || undefined}
          >
            {busyKey === "verify" ? C.verifying : C.verify}
          </button>
        </form>
      )}
      {resent && (
        <p className={s.ok} role="status">
          {isCode ? C.resent : C.linkResent}
        </p>
      )}
      <button
        type="button"
        className={`${s.btn} ${s.ghost}`}
        aria-disabled={secondsLeft > 0 || busyKey !== null || undefined}
        onClick={onResend}
      >
        {busyKey === "resend" ? C.sending : portalResendLabel(secondsLeft, isCode ? C.resend : C.resendLink)}
      </button>
      <p id="portal-code-help" className={s.hint}>
        {social ? C.spamSocial : C.spam} {C.staffHint}
      </p>
    </div>
  );
}
