"use client";

/**
 * GA WA2 · WA2-U-CLINIC (W3a) · El alta embebida de WhatsApp como pieza reusable: la máquina de estados de la ventana
 * de Meta (`useWhatsAppSignup`) y el bloque «Conectar» con la opción de coexistencia (`WhatsAppConnectBlock`).
 *
 * Por qué aparte del panel: la pestaña personal «Mi WhatsApp» (WA2-U-MINE) conecta el número PROPIO con el mismo flujo
 * (`target: "practitioner"`); antes todo vivía adentro de `WhatsAppPanelView` y no había cómo reusarlo sin copiarlo.
 * Quien lo use tiene que estar dentro de un `StepUpProvider` (lo monta cada panel, como «Cobros online»).
 *
 * El flujo no cambió (ver `whatsapp-panel.tsx`, cabecera): «Conectar» → `startWhatsAppConnect` con step-up → ventana de
 * Meta (o del simulador) → `completeWhatsAppConnect` apenas llegan el `code` y los ids. Lo nuevo:
 *   - `target` y `coexistence` viajan en el start y se REPITEN en el complete (la cookie del alta los guarda y el server
 *     exige que coincidan: `k`/`p`/`f`).
 *   - La casilla «Usar el número que ya tengo en la app WhatsApp Business» aparece solo si el server la habilita
 *     (`coexistenceAvailable` = `WHATSAPP_SIGNUP_FEATURE`), con lo que implica a la vista: el número sigue en la app, la
 *     respuesta automática arranca apagada y no se copia el historial (D-WA2-6).
 */
import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { useToast } from "@/components/ui/toast";
import { useStepUpAction } from "@/components/account/step-up-modal";
import { completeWhatsAppConnect, startWhatsAppConnect } from "@/lib/whatsapp-actions";
import type { WaConnectStart, WaConnectTarget } from "@/lib/whatsapp/account-types";
import type { ActionResult } from "@/lib/validation";
import type { StepUpFailure } from "@/components/account/step-up-modal";
import { WA2_PANEL_COPY, WA_U1_COPY, beginWhatsAppConnect, signupResultNotice } from "./whatsapp-panel-logic";
import {
  WA_SIGNUP_WINDOW,
  WA_SIGNUP_WINDOW_FEATURES,
  fakeDialogHref,
  loadFacebookSdk,
  runFacebookLogin,
  startSignupSession,
  type FbSdk,
  type WaDialogTarget,
  type WaSignupResult,
  type WaSignupSession,
} from "./whatsapp-signup";

export type WaSignupFlow =
  | { kind: "idle" }
  | { kind: "starting" }
  | { kind: "loading_sdk" }
  /** Falta el click que abre la ventana (Meta real siempre; simulador si el navegador bloqueó el popup). */
  | { kind: "ready"; start: WaConnectStart; fb: FbSdk | null; coexistence: boolean }
  | { kind: "waiting" }
  | { kind: "completing" };

const FLOW_STATUS: Partial<Record<WaSignupFlow["kind"], string>> = {
  starting: WA_U1_COPY.starting,
  loading_sdk: WA_U1_COPY.loadingSdk,
  ready: WA_U1_COPY.ready,
  waiting: WA_U1_COPY.waiting,
  completing: WA_U1_COPY.completing,
};

/** Texto de la línea de estado del alta (puro). */
export function signupStatusText(flow: WaSignupFlow, notice: string | null): string {
  return FLOW_STATUS[flow.kind] ?? notice ?? "";
}

export type WaSignup = {
  flow: WaSignupFlow;
  /** Hay un alta en curso (deshabilita el resto de los botones de la cuenta). */
  active: boolean;
  /** Arrancando (start + SDK): el botón «Conectar» muestra el spinner. */
  connecting: boolean;
  error: string | null;
  setError: (e: string | null) => void;
  notice: string | null;
  setNotice: (n: string | null) => void;
  statusText: string;
  connect: (coexistence: boolean) => Promise<void>;
  openReady: () => void;
  cancel: () => void;
};

/**
 * La máquina del alta. `onConnected` corre cuando el complete salió bien (recargar el panel). `copy` deja que «Mi
 * WhatsApp» diga «Conectamos tu número» en vez de «… del consultorio».
 */
export function useWhatsAppSignup(o: {
  dialog: WaDialogTarget;
  target: WaConnectTarget;
  onConnected: () => Promise<void> | void;
  copy?: { connected: string; connectedPartial: string };
}): WaSignup {
  const { dialog, target, onConnected, copy } = o;
  const toast = useToast();
  const runStepUp = useStepUpAction();
  const [flow, setFlow] = useState<WaSignupFlow>({ kind: "idle" });
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const session = useRef<WaSignupSession | null>(null);

  useEffect(() => () => session.current?.dispose(), []);

  const onSignupResult = useCallback(
    (r: WaSignupResult) => {
      session.current = null;
      const n = signupResultNotice(r, copy);
      setFlow({ kind: "idle" });
      if (n.tone === "ok") {
        toast.success(n.text);
        setNotice(n.text);
        void onConnected();
      } else {
        setError(n.text);
      }
    },
    [toast, onConnected, copy]
  );

  /** Arranca la escucha de la ventana. `complete` corre en cuanto llegan code + ids (el code vive 30 s). */
  const listenSignup = useCallback(
    (start: WaConnectStart, coexistence: boolean) => {
      session.current?.dispose();
      session.current = startSignupSession({
        start,
        target: dialog,
        connect: { target, coexistence },
        listen: (fn) => {
          const h = (e: MessageEvent) => fn({ origin: e.origin, data: e.data });
          window.addEventListener("message", h);
          return () => window.removeEventListener("message", h);
        },
        complete: (input) => {
          setFlow({ kind: "completing" });
          return runStepUp(() => completeWhatsAppConnect(input));
        },
        onResult: onSignupResult,
        networkError: WA_U1_COPY.network,
      });
      return session.current;
    },
    [dialog, target, runStepUp, onSignupResult]
  );

  /** Abre la ventana. Tiene que correr dentro del click (si no, el navegador bloquea el popup). */
  function openDialog(start: WaConnectStart, fb: FbSdk | null, coexistence: boolean): boolean {
    if (dialog.mode === "fake") {
      const href = fakeDialogHref(start);
      if (!href) return false;
      const w = window.open(href, WA_SIGNUP_WINDOW, WA_SIGNUP_WINDOW_FEATURES);
      if (!w) return false;
      listenSignup(start, coexistence);
      setFlow({ kind: "waiting" });
      return true;
    }
    if (!fb) return false;
    const s = listenSignup(start, coexistence);
    setFlow({ kind: "waiting" });
    runFacebookLogin(fb, start, s);
    return true;
  }

  async function connect(coexistence: boolean) {
    setError(null);
    setNotice(null);
    setFlow({ kind: "starting" });
    let res: ActionResult<WaConnectStart> | StepUpFailure;
    try {
      res = await beginWhatsAppConnect({ runStepUp, start: startWhatsAppConnect, input: { target, coexistence } });
    } catch {
      res = { ok: false, error: WA_U1_COPY.network };
    }
    if (!res.ok) {
      setFlow({ kind: "idle" });
      setError(res.error);
      return;
    }
    const start = res.data;
    if (dialog.mode === "fake") {
      // Simulador: se intenta abrir directo (mismo origen); bloqueado → botón «Abrir el simulador».
      if (!openDialog(start, null, coexistence)) setFlow({ kind: "ready", start, fb: null, coexistence });
      return;
    }
    setFlow({ kind: "loading_sdk" });
    try {
      const fb = await loadFacebookSdk(start, { win: window as never, doc: document as never });
      setFlow({ kind: "ready", start, fb, coexistence });
    } catch {
      setFlow({ kind: "idle" });
      setError(WA_U1_COPY.sdkError);
    }
  }

  function openReady() {
    if (flow.kind !== "ready") return;
    if (!openDialog(flow.start, flow.fb, flow.coexistence)) {
      setFlow({ kind: "idle" });
      setError(WA_U1_COPY.sdkError);
    }
  }

  function cancel() {
    if (session.current) session.current.cancel();
    else setFlow({ kind: "idle" });
  }

  return {
    flow,
    active: flow.kind !== "idle",
    connecting: flow.kind === "starting" || flow.kind === "loading_sdk",
    error,
    setError,
    notice,
    setNotice,
    statusText: signupStatusText(flow, notice),
    connect,
    openReady,
    cancel,
  };
}

/** «Abrir la ventana de Meta» / «Cancelar» mientras el alta espera un click o la ventana. null = no hay alta pendiente. */
export function WaSignupPendingButtons({ signup, dialogMode }: { signup: WaSignup; dialogMode: WaDialogTarget["mode"] }) {
  const f = signup.flow;
  if (f.kind === "ready") {
    return (
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
        <Button type="button" size="sm" onClick={signup.openReady}>
          {dialogMode === "fake" ? WA_U1_COPY.openFake : WA_U1_COPY.openMeta}
        </Button>
        <Button type="button" size="sm" variant="ghost" onClick={signup.cancel}>
          {WA_U1_COPY.cancelSignup}
        </Button>
      </div>
    );
  }
  if (f.kind === "waiting") {
    return (
      <div>
        <Button type="button" size="sm" variant="ghost" onClick={signup.cancel}>
          {WA_U1_COPY.cancelSignup}
        </Button>
      </div>
    );
  }
  return null;
}

/** ¿El alta espera un click o la ventana? (para mostrar `WaSignupPendingButtons` en lugar de los botones de la cuenta). */
export function signupPending(signup: Pick<WaSignup, "flow">): boolean {
  return signup.flow.kind === "ready" || signup.flow.kind === "waiting";
}

/** La casilla de coexistencia con su explicación a la vista (nunca plegada: cambia cómo queda el número). */
export function WaCoexistenceOption({
  checked,
  onChange,
  disabled,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  disabled?: boolean;
}) {
  const id = useId();
  return (
    <div data-wa-coexistence-option={checked ? "on" : "off"} style={{ display: "grid", gap: 4 }}>
      <label htmlFor={id} style={{ display: "flex", gap: 8, alignItems: "flex-start", cursor: disabled ? "default" : "pointer" }}>
        <input
          id={id}
          type="checkbox"
          checked={checked}
          onChange={(e) => onChange(e.target.checked)}
          disabled={disabled}
          aria-describedby={`${id}-hint`}
          style={{ width: 18, height: 18, marginTop: 1, accentColor: "var(--sky-700)", flexShrink: 0 }}
        />
        <span style={{ fontSize: 13.5, fontWeight: 700, color: "var(--navy-900)" }}>{WA2_PANEL_COPY.coexistenceOption}</span>
      </label>
      <div id={`${id}-hint`} style={{ display: "grid", gap: 2, paddingLeft: 26, fontSize: 12.5, color: "var(--navy-500)", lineHeight: 1.45 }}>
        <span>{WA2_PANEL_COPY.coexistenceHint}</span>
        <span>{WA2_PANEL_COPY.coexistenceDetails}</span>
      </div>
    </div>
  );
}

/**
 * El bloque «Conectar» de una cuenta sin número: la casilla de coexistencia (si el server la habilita), el aviso de cómo
 * sigue y el botón. Con un alta en curso que espera un click, los botones de la ventana.
 */
export function WhatsAppConnectBlock({
  signup,
  dialogMode,
  coexistenceAvailable,
  hint,
  connectLabel = WA_U1_COPY.connect,
  disabled = false,
  extra,
}: {
  signup: WaSignup;
  dialogMode: WaDialogTarget["mode"];
  coexistenceAvailable: boolean;
  /** Ayuda arriba del botón (la del simulador o la de Meta). */
  hint: string;
  connectLabel?: string;
  /** Otra acción del panel en vuelo. */
  disabled?: boolean;
  extra?: ReactNode;
}) {
  const [coexistence, setCoexistence] = useState(false);
  const offer = coexistenceAvailable;
  if (signupPending(signup)) return <WaSignupPendingButtons signup={signup} dialogMode={dialogMode} />;
  return (
    <div style={{ display: "grid", gap: 10 }} data-wa-connect-block="">
      <p style={{ margin: 0, fontSize: 12.5, color: "var(--navy-500)" }}>{hint}</p>
      {offer && <WaCoexistenceOption checked={coexistence} onChange={setCoexistence} disabled={signup.active || disabled} />}
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
        <Button
          type="button"
          size="sm"
          disabled={signup.active || disabled}
          busy={signup.connecting}
          busyText="Conectando…"
          onClick={() => void signup.connect(offer && coexistence)}
        >
          {connectLabel}
        </Button>
        {extra}
      </div>
    </div>
  );
}
