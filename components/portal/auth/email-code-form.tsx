"use client";

/**
 * PP-UI-AUTH (W4) · la isla del ingreso con email: el código de 6 a 8 números (C-PP2, `PORTAL_AUTH_MODE=otp`) o el link
 * mágico de siempre (`link`, el default hasta que S13-S17 den verde contra Supabase real).
 *
 * Presupuesto: ≤ 4 kB gz (§5.1). Por eso sin `Button`/`Field` del workspace ni íconos: clases de `auth.module.css`, el
 * copy de `auth-copy.ts` (sin imports) y las tres actions (en el cliente son solo referencias).
 *
 * Escritura con `useLightSave` (AGENTS §5): un solo envío en vuelo (el doble toque no pide dos códigos ni quema el
 * contador de 3/h), «Enviando…» al instante y ningún throw al error boundary. El canje que sale bien hace
 * `redirect(303)` al `next` ya saneado.
 *
 * CF6d QF-PORT (C-QF-PORT): el comentario de antes decía que `useLightSave` re-tiraba el NEXT_REDIRECT; no: en Next 14 la
 * action que redirige RESUELVE `undefined` en el cliente y la navegación llega después. Leer `r.ok` tiraba un TypeError
 * y se veía «Algo falló al guardar» hasta que entraba. `undefined` = «navegando» (`redirectResultView`): sin mensaje,
 * «Ingresando…» y el botón apagado hasta que cambie la página; el autocompletado del código no vuelve a canjear.
 *
 * Nada de auth en la URL ni en logs (C-PP6): el email y el código viven en el estado del componente y viajan solo en el
 * cuerpo del POST de la action; el form tiene `noValidate` y una action de cliente (sin JS no manda nada, en vez de un
 * GET con el email en la barra como pasaba antes de VX-Z).
 *
 * Código: UN input con `autocomplete="one-time-code"` (iOS/Android ofrecen el código del mail) sobre 6 celdas visuales
 * que crecen hasta 8 (prototipo `entrada.html#codigo`; PP-ZF1/ZA-1: el largo es el «Email OTP Length» de Supabase, de 6
 * a 8). `maxLength` holgado y filtro a dígitos en `onChange`: con `maxLength=6`, pegar «482 913» se cortaba ANTES del
 * filtro y quedaban 5 dígitos. Se canjea solo al pegar/autocompletar o al llegar a 8 (`portalCodeShouldSubmit`); con 6
 * o 7 tipeados, «Ingresar». Reenviar se habilita a los 60 s en el CLIENTE (D-PP-11; un reenvío antes responde igual y no
 * manda nada).
 *
 * Foco (PP-ZF1, ZB-2): en la espera del CÓDIGO va al input, no al título. Con el título, el `autoFocus` del input
 * quedaba pisado: en el celular no se abría el teclado ni aparecía la sugerencia del código hasta tocar la celda. El
 * lector de pantalla igual anuncia el paso: el input lleva en `aria-describedby` la respuesta del server y la ayuda. En
 * la espera del LINK no hay input y el foco sigue yendo al título.
 */
import { useEffect, useRef, useState, type Ref } from "react";
import { useLightSave } from "@/hooks/use-light-save";
import { requestPortalCode, requestPortalLink, verifyPortalCode } from "@/lib/portal-auth";
import { redirectResultView } from "./redirect-result";
import {
  PORTAL_AUTH_COPY as C,
  PORTAL_CODE_MIN,
  PORTAL_RESEND_AFTER_SEC,
  portalCodeDigits,
  portalCodeShouldSubmit,
  portalResendLabel,
} from "./auth-copy";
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
  /**
   * La pantalla ya muestra la pista R8 («Si trabajás en un consultorio…») en su pie (`PortalSignInFoot` de `/portal`):
   * la espera no la repite (PP-ZF1, ZB-16). `/portal/vincular` no tiene ese pie y la deja en la espera.
   */
  staffHintInFoot?: boolean;
};

type Step = "email" | "code" | "link";

/** A dónde va el foco al cambiar de paso (PP-ZF1, ZB-2): el input del código, el título del link o nada (email). */
export function portalWaitFocus(step: Step): "code" | "title" | null {
  return step === "code" ? "code" : step === "link" ? "title" : null;
}

export function EmailCodeForm({ mode, next, slug, section, inviteToken, social, staffHintInFoot }: EmailCodeFormProps) {
  const save = useLightSave();
  const [step, setStep] = useState<Step>("email");
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [msg, setMsg] = useState("");
  const [error, setError] = useState<string | null>(null);
  // El canje salió bien y la action redirigió: Next está navegando (QF-PORT).
  const [navigating, setNavigating] = useState(false);
  const [resent, setResent] = useState(false);
  const [until, setUntil] = useState(0);
  const [now, setNow] = useState(0);
  const title = useRef<HTMLHeadingElement>(null);
  const codeInput = useRef<HTMLInputElement>(null);

  const left = Math.max(0, Math.ceil((until - now) / 1000));
  useEffect(() => {
    if (step === "email" || left <= 0) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [step, left]);
  // Al aparecer la espera, el foco deja el botón que se tocó (desaparece; VX-Z): al input del código o al título del link.
  useEffect(() => {
    const to = portalWaitFocus(step);
    (to === "code" ? codeInput.current : to === "title" ? title.current : null)?.focus();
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

  const verify = (value: string) => {
    if (navigating) return;
    save.run("verify", async () => {
      const fd = new FormData();
      fd.set("email", email);
      fd.set("code", value);
      fd.set("next", next);
      const view = redirectResultView(await verifyPortalCode(fd), []);
      if (view.navigating) return setNavigating(true);
      if (view.general) setError(view.general);
    });
  };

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
      codeRef={codeInput}
      email={email}
      message={msg}
      code={code}
      error={shown}
      resent={resent}
      secondsLeft={left}
      busyKey={
        navigating ? "verify" : save.busy ? (save.isBusy("verify") ? "verify" : save.isBusy("resend") ? "resend" : "other") : null
      }
      social={!!social}
      staffHint={!staffHintInFoot}
      onChangeEmail={() => setStep("email")}
      onCode={(raw) => {
        const d = portalCodeDigits(raw);
        setCode(d);
        setError(null);
        if (portalCodeShouldSubmit(code, d)) verify(d);
      }}
      onVerify={() => {
        if (code.length >= PORTAL_CODE_MIN) verify(code);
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
      {/* GA LOAD-PUB: `aria-busy` + `.k-busy` = la A4 en el botón que trabaja (antes solo el texto «Enviando…»). */}
      <button
        type="submit"
        className={`${s.btn} ${s.primary} k-busy`}
        aria-disabled={busy}
        aria-busy={busyKey === (otp ? "send" : "link") || undefined}
      >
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
        <button
          type="button"
          className={`${s.btn} ${s.ghost} k-busy`}
          onClick={onLink}
          aria-disabled={busy}
          aria-busy={(otp && busyKey === "link") || undefined}
        >
          {busyKey === "link" ? C.sending : C.preferLink}
        </button>
      )}
    </form>
  );
}

/** Paso 2: la espera (código de 6 a 8 números o «revisá tu email» del link). Presentacional. */
export function WaitStep({
  kind,
  titleRef,
  codeRef,
  email,
  message,
  code,
  error,
  resent,
  secondsLeft,
  busyKey,
  social,
  staffHint = true,
  onChangeEmail,
  onCode,
  onVerify,
  onResend,
}: {
  kind: "code" | "link";
  titleRef?: Ref<HTMLHeadingElement>;
  codeRef?: Ref<HTMLInputElement>;
  email: string;
  /** La respuesta ÚNICA del server (no dice «te mandamos»: C-PP2). */
  message: string;
  code: string;
  error: string | null;
  resent: boolean;
  secondsLeft: number;
  busyKey: string | null;
  social: boolean;
  /** R8 en la espera; `false` si el pie de la pantalla ya la muestra (ZB-16). */
  staffHint?: boolean;
  onChangeEmail: () => void;
  onCode: (raw: string) => void;
  onVerify: () => void;
  onResend: () => void;
}) {
  const isCode = kind === "code";
  // 6 celdas (el largo mínimo, el default de Supabase) que crecen hasta 8 a medida que llegan dígitos (ZA-1).
  const cells = Math.max(PORTAL_CODE_MIN, code.length);
  return (
    // `data-step="wait"`: el CSS esconde el título grande y los botones sociales mientras se espera (prototipo «Código»).
    <div className={s.stack} data-step="wait">
      <div className={s.waitHead}>
        <h2 ref={titleRef} tabIndex={-1} className={s.waitTitle}>
          {C.waitTitle}
        </h2>
        <p id="portal-code-lead" className={s.lead}>
          {message}
        </p>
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
                ref={codeRef}
                id="portal-code"
                name="code"
                type="text"
                inputMode="numeric"
                autoComplete="one-time-code"
                pattern="[0-9]*"
                maxLength={20}
                value={code}
                aria-invalid={error ? true : undefined}
                aria-describedby={`portal-code-lead portal-code-help${error ? " portal-code-err" : ""}`}
                onChange={(e) => onCode(e.target.value)}
              />
              {Array.from({ length: cells }, (_, i) => (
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
            className={`${s.btn} ${s.primary} k-busy`}
            aria-disabled={code.length < PORTAL_CODE_MIN || busyKey !== null || undefined}
            aria-busy={busyKey === "verify" || undefined}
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
        className={`${s.btn} ${s.ghost} k-busy`}
        aria-disabled={secondsLeft > 0 || busyKey !== null || undefined}
        aria-busy={busyKey === "resend" || undefined}
        onClick={onResend}
      >
        {busyKey === "resend" ? C.sending : portalResendLabel(secondsLeft, isCode ? C.resend : C.resendLink)}
      </button>
      <p id="portal-code-help" className={s.hint}>
        {social ? C.spamSocial : C.spam}
        {staffHint ? ` ${C.staffHint}` : null}
      </p>
    </div>
  );
}
