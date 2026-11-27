"use client";

/**
 * [GA-WA2-UM] (W3a, WA2-U-MINE; diseño `wip-20/ga-wa2-design.md` §B «Quién conecta», D-WA2-5, D-WA2-6, D-WA2-13,
 * D-WA2-14) · Pestaña personal «Mi WhatsApp» (`/configuracion?tab=mi-whatsapp`, sección «Mi cuenta»).
 *
 * Quién la ve (`myWhatsAppTabFor`, 0 sentencias): quien tiene profesional propio, nunca una sesión de soporte, con
 * `WHATSAPP_MODE` ≠ off. Es el HOGAR ÚNICO de la cuenta propia (ADR-061, «hogar único»): «Mi agenda» solo enlaza acá y
 * el Titular, desde Configuración › WhatsApp, la ve y la puede desconectar (D-WA2-4), pero no la configura.
 *
 * Qué hace, siempre con `target: "practitioner"` sobre las actions de `lib/whatsapp-actions.ts`:
 *   - conectar el número propio con step-up (D-WA2-5) y, con `coexistenceAvailable`, la opción de seguir usándolo en la
 *     app WhatsApp Business (D-WA2-6). El alta es la MISMA pieza que la del consultorio (`useWhatsAppSignup` +
 *     `WhatsAppConnectBlock` de `whatsapp-connect-block.tsx`, WA2-U-CLINIC) con otro `target`;
 *   - continuar la configuración, volver a conectar y desconectar (con step-up);
 *   - los tres switches, el texto propio de la respuesta automática (el editor del consultorio,
 *     `WhatsAppAutoReplyEditor`, con el `accountId` propio) y la prueba de envío.
 * Si el consultorio tiene número ACTIVE en el modo vigente, se dice que el propio queda de respaldo (D-WA2-1).
 *
 * Los datos NO vienen en el HTML: el loader manda solo el modo y el destino del popup (0 sentencias) y el panel pide
 * `getMyWhatsAppPanel()` al montar. Chunk propio: lo pure se importa de `whatsapp-panel-logic.ts`, nunca del panel del
 * consultorio (que un Profesional sin «Configuración» no tiene por qué bajar).
 *
 * Los flujos de los botones son funciones exportadas con sus dependencias inyectadas: el repo no tiene DOM en los tests
 * y el test llama al mismo código que el click (patrón de `whatsapp-panel.tsx` y `my-mp-panel.tsx`).
 */
import { useCallback, useEffect, useState } from "react";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { EyebrowLabel } from "@/components/ui/eyebrow";
import { Tag } from "@/components/ui/tag";
import { SkelForm } from "@/components/ui/skeleton";
import { PhoneInput } from "@/components/ui/phone-input";
import type { ConfirmOptions } from "@/components/ui/confirm-dialog";
import { StepUpProvider, useStepUpAction, type RunStepUpAction, type StepUpFailure } from "@/components/account/step-up-modal";
import {
  disconnectWhatsApp,
  getMyWhatsAppPanel,
  resumeWhatsAppSetup,
  sendWhatsAppTest,
  updateWhatsAppSettings,
} from "@/lib/whatsapp-actions";
import { formatDateAR } from "@/lib/format";
import {
  WA_ACCOUNT_STATUS_LABEL,
  WA_COEXISTENCE_COPY,
  WA_COPY,
  WA_PRACTITIONER_ACCOUNT_COPY,
  WA_SETUP_STEP_LABEL,
  waErrorLabel,
} from "@/lib/whatsapp/copy";
import type { WaMyPanel, WaSettingsInput, WaSetupOutcome, WaTestResult } from "@/lib/whatsapp/account-types";
import type { WaAccountView } from "@/lib/whatsapp/types";
import type { ConfiguracionMyWhatsAppData } from "@/lib/whatsapp/my-whatsapp-tab";
import type { ActionResult } from "@/lib/validation";
import { useSaveAction } from "@/hooks/use-save-action";
import { ErrorBox, Switch } from "../controls";
import { useTrackedConfirm } from "./use-tracked-confirm";
import {
  disconnectConfirmOptions,
  panelAutoReplyPreview,
  qualityLabel,
  reconnectCoexistence,
  testsLeftCopy,
  waPanelState,
  type WaPanelState,
} from "./whatsapp-panel-logic";
import { WaSignupPendingButtons, WhatsAppConnectBlock, signupPending, useWhatsAppSignup } from "./whatsapp-connect-block";
import { WhatsAppAutoReplyEditor } from "./whatsapp-auto-reply-editor";
import { WhatsAppGuide } from "./whatsapp-guide";

export const MY_WA_COPY = {
  connect: "Conectar mi WhatsApp",
  connectHint:
    "Necesitás una cuenta de WhatsApp Business con tu número: en la ventana de Meta elegís la cuenta y el número. Te vamos a pedir el código de la verificación en dos pasos.",
  connectFakeHint: "Simulador local: la ventana es un Meta falso y no se conecta ningún número real.",
  setupTitle: "Configuración en curso",
  setupBody: "La conexión con Meta quedó a mitad de camino. Retomala desde donde quedó: no hace falta volver a elegir el número.",
  resume: "Continuar configuración",
  reauthBody: "Meta dejó de aceptar el acceso a tu número: hasta que lo vuelvas a conectar no sale ningún aviso desde él.",
  connected: "Conectamos tu WhatsApp.",
  connectedPartial: "Tu número quedó conectado, pero falta terminar la configuración.",
  loadError: "No pudimos cargar tu WhatsApp. Probá de nuevo en unos minutos.",
  retry: "Reintentar",
  off: "Los avisos por WhatsApp todavía no están habilitados.",
  readOnly: "Desde una sesión de soporte o con el consultorio en modo lectura no se conecta ni se cambia tu número.",
  badgeFake: "Simulador",
  badgeSandbox: "Prueba",
  number: "Número",
  verifiedName: "Nombre verificado",
  quality: "Calidad",
  connectedSince: (date: string) => `Conectado desde el ${date}`,
  disconnect: "Desconectar mi WhatsApp",
  disconnectTitle: "¿Desconectar tu WhatsApp?",
  disconnectBody:
    "Se dejan de mandar avisos desde tu número y se cancelan sus mensajes en cola. El número sigue registrado en Meta y lo podés volver a conectar.",
  disconnected: (n: number) =>
    n === 0 ? "Desconectamos tu WhatsApp" : `Desconectamos tu WhatsApp y cancelamos ${n} ${n === 1 ? "mensaje en cola" : "mensajes en cola"}`,
  settingsTitle: "Avisos automáticos desde tu número",
  bookingNotice: "Aviso de turno agendado",
  bookingNoticeHint: "Cuando se agenda o se reprograma un turno tuyo confirmado.",
  reminder: "Recordatorio del día anterior",
  reminderHint: "A las 18 h del día anterior, con los botones «Confirmo» y «No puedo ir».",
  autoReply: "Respuesta automática",
  autoReplyHint: "Si un paciente le escribe a tu número, le contestamos con el contacto del consultorio (una vez por día).",
  testTitle: "Enviar un mensaje de prueba",
  testLabel: "Celular",
  testHint: "Te mandamos el mensaje de prueba de Meta a ese número desde el tuyo.",
  testSend: "Enviar prueba",
  testSent: (left: number) => `Mandamos el mensaje de prueba. ${testsLeftCopy(left)}`,
} as const;

/** Copy del aviso de respaldo (D-WA2-1), con el punto final de la frase. Literal del diseño en `lib/whatsapp/copy.ts`. */
export const MY_WA_CLINIC_ACTIVE_TEXT = `${WA_PRACTITIONER_ACCOUNT_COPY.clinicHasActive}.`;

// ── Flujos (exportados para el test: el botón llama exactamente esto) ───────────────────────────────────────────

/** «Continuar configuración» del número propio, con step-up. */
export function resumeMyWhatsAppFlow(deps: {
  runStepUp: RunStepUpAction;
  resume: typeof resumeWhatsAppSetup;
}): Promise<ActionResult<WaSetupOutcome> | StepUpFailure> {
  return deps.runStepUp(() => deps.resume({ target: "practitioner" }));
}

/** Confirmación de «Desconectar mi WhatsApp»; con coexistencia suma cómo cortarlo también en la app. */
export function myWhatsAppDisconnectConfirm(coexistence: boolean): ConfirmOptions {
  return disconnectConfirmOptions({
    title: MY_WA_COPY.disconnectTitle,
    message: MY_WA_COPY.disconnectBody,
    coexistence,
    confirmLabel: MY_WA_COPY.disconnect,
  });
}

/** Desconectar el número propio (la confirmación va ANTES, fuera de `save.run`: CF5-E2E2), con step-up. */
export function disconnectMyWhatsAppFlow(deps: {
  runStepUp: RunStepUpAction;
  disconnect: typeof disconnectWhatsApp;
}): Promise<ActionResult<{ cancelledMessages: number }> | StepUpFailure> {
  return deps.runStepUp(() => deps.disconnect({ target: "practitioner" }));
}

/** Un switch del número propio: SOLO la clave tocada (la action rechaza un patch vacío). */
export function toggleMyWhatsAppSetting(
  update: typeof updateWhatsAppSettings,
  key: keyof WaSettingsInput,
  next: boolean
): Promise<ActionResult> {
  return update({ [key]: next, target: "practitioner" });
}

/** Prueba de envío desde el número propio. */
export function sendMyWhatsAppTest(send: typeof sendWhatsAppTest, phone: string): Promise<ActionResult<WaTestResult>> {
  return send({ phone, target: "practitioner" });
}

/** Resultado de la prueba → texto y tono. */
export function myTestResultNotice(r: ActionResult<WaTestResult>): { tone: "ok" | "error"; text: string } {
  if (!r.ok) return { tone: "error", text: r.error };
  if (r.data.status === "SENT") return { tone: "ok", text: MY_WA_COPY.testSent(r.data.testsLeftToday) };
  return { tone: "error", text: `${waErrorLabel(r.data.errorCode) ?? "No se pudo enviar."} ${testsLeftCopy(r.data.testsLeftToday)}` };
}

/** Lo que dice la ventana del alta al terminar (la pieza compartida lo recibe por `copy`). */
export const MY_WA_SIGNUP_COPY = { connected: MY_WA_COPY.connected, connectedPartial: MY_WA_COPY.connectedPartial } as const;

// ── Componente ───────────────────────────────────────────────────────────────────────────────────────────────────

const muted: React.CSSProperties = { margin: 0, fontSize: 12.5, color: "var(--navy-500)", lineHeight: 1.5 };
const body: React.CSSProperties = { margin: 0, fontSize: 13, color: "var(--navy-700)", lineHeight: 1.5 };

export function MyWhatsAppPanel(props: {
  /** Del loader (`myWhatsAppTabFor`): modo y destino del popup del alta. */
  config: ConfiguracionMyWhatsAppData;
  /** Solo para los tests (render sin efectos): sin esto el panel pide `getMyWhatsAppPanel()` al montar. */
  initial?: WaMyPanel | null;
  /** Consultorio en modo lectura: se ve todo, no se escribe (las actions lo rechazan igual). */
  readOnly?: boolean;
}) {
  return (
    <StepUpProvider>
      <MyWhatsAppPanelBody {...props} />
    </StepUpProvider>
  );
}

function MyWhatsAppPanelBody({
  config,
  initial,
  readOnly = false,
}: {
  config: ConfiguracionMyWhatsAppData;
  initial?: WaMyPanel | null;
  readOnly?: boolean;
}) {
  const [panel, setPanel] = useState<WaMyPanel | null | undefined>(initial === undefined ? undefined : initial);
  const [loadFailed, setLoadFailed] = useState(false);
  const [reloading, setReloading] = useState(false);

  const reload = useCallback(async () => {
    setReloading(true);
    try {
      setPanel(await getMyWhatsAppPanel());
      setLoadFailed(false);
    } catch {
      setLoadFailed(true);
    } finally {
      setReloading(false);
    }
  }, []);

  useEffect(() => {
    if (initial === undefined) void reload();
  }, [initial, reload]);

  if (loadFailed && panel === undefined) {
    return (
      <Card style={{ padding: 18, display: "grid", gap: 12 }}>
        <ErrorBox>{MY_WA_COPY.loadError}</ErrorBox>
        <div>
          <Button type="button" size="sm" variant="ghost" onClick={() => void reload()} busy={reloading} disabled={reloading}>
            {MY_WA_COPY.retry}
          </Button>
        </div>
      </Card>
    );
  }
  if (panel === undefined) {
    return (
      <div aria-busy="true" aria-label="Cargando tu WhatsApp" style={{ minHeight: 420 }}>
        <SkelForm fields={4} />
      </div>
    );
  }
  // null = la action dice que no hay profesional propio (perdió la ficha entre la página y el click).
  if (!panel) return null;
  return <MyWhatsAppView config={config} panel={panel} readOnly={readOnly} onReload={reload} />;
}

function MyWhatsAppView({
  config,
  panel,
  readOnly,
  onReload,
}: {
  config: ConfiguracionMyWhatsAppData;
  panel: WaMyPanel;
  readOnly: boolean;
  onReload: () => Promise<void>;
}) {
  const [confirm, confirming] = useTrackedConfirm();
  const runStepUp = useStepUpAction();
  const save = useSaveAction({ errorTo: "none" });
  const signup = useWhatsAppSignup({ dialog: config.dialog, target: "practitioner", onConnected: onReload, copy: MY_WA_SIGNUP_COPY });
  const state: WaPanelState = waPanelState(panel);
  const account = panel.account;
  const live = account && account.status !== "DISCONNECTED" ? account : null;
  const manage = panel.canManage && !readOnly;
  const busy = save.busy || signup.active;
  const disconnectBusy = save.isBusy("disconnect") && !confirming;
  const error = signup.error;
  const setError = signup.setError;

  async function onResume() {
    setError(null);
    signup.setNotice(null);
    const o = await save.run(
      async () => {
        const r = await resumeMyWhatsAppFlow({ runStepUp, resume: resumeWhatsAppSetup });
        if (r.ok) await onReload();
        return r;
      },
      { key: "resume", success: (d) => (d.done ? MY_WA_COPY.connected : null) }
    );
    if (o.kind === "rejected" || o.kind === "thrown") return setError(o.error);
    if (o.kind !== "ok") return;
    signup.setNotice(o.data.done ? MY_WA_COPY.connected : MY_WA_COPY.connectedPartial);
    if (!o.data.done && o.data.errorCode) setError(waErrorLabel(o.data.errorCode));
  }

  async function onDisconnect() {
    setError(null);
    signup.setNotice(null);
    // CF5-E2E2 (H-E2E2-2): la confirmación va ANTES de `save.run`, fuera de su transition.
    if (!(await confirm(myWhatsAppDisconnectConfirm(live?.coexistence === true)))) return;
    const o = await save.run(
      async () => {
        const r = await disconnectMyWhatsAppFlow({ runStepUp, disconnect: disconnectWhatsApp });
        if (r.ok) await onReload();
        return r;
      },
      { key: "disconnect", success: (d) => MY_WA_COPY.disconnected(d.cancelledMessages) }
    );
    if (o.kind === "rejected" || o.kind === "thrown") setError(o.error);
  }

  if (state === "off") {
    return (
      <Card style={{ padding: 18 }}>
        <p style={body}>{MY_WA_COPY.off}</p>
      </Card>
    );
  }

  const accountMode = live ? live.mode : config.mode;
  const pending = signupPending(signup);

  return (
    <div style={{ display: "grid", gap: 16 }} data-my-wa-panel data-wa-state={state}>
      {/* GO-A5: instructivo (abierto sin cuenta conectada, plegado con «Conectado»). Con off el panel ya cortó arriba. */}
      <WhatsAppGuide variant="own" connected={state === "connected"} coexistence={panel.coexistenceAvailable || live?.coexistence === true} />
      <Card style={{ padding: 18, display: "grid", gap: 12 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
          <EyebrowLabel>{WA_PRACTITIONER_ACCOUNT_COPY.tabLabel}</EyebrowLabel>
          {live && (
            <Tag tone={live.status === "ACTIVE" ? "lime" : live.status === "SETUP" ? "sky" : "soft"}>
              {WA_ACCOUNT_STATUS_LABEL[live.status]}
            </Tag>
          )}
          {live?.coexistence && (
            <Tag tone="soft" variant="outline">
              {WA_COEXISTENCE_COPY.badge}
            </Tag>
          )}
          {accountMode !== "live" && (
            <Tag tone="soft" variant="outline">
              {accountMode === "fake" ? MY_WA_COPY.badgeFake : MY_WA_COPY.badgeSandbox}
            </Tag>
          )}
        </div>
        <h2 style={{ margin: 0, fontSize: 17, fontWeight: 800, color: "var(--navy-900)" }}>{WA_PRACTITIONER_ACCOUNT_COPY.title}</h2>
        <p style={body}>{WA_PRACTITIONER_ACCOUNT_COPY.body}</p>
        {panel.clinicHasActive && (
          <p
            role="note"
            data-my-wa-clinic-active
            style={{ ...body, padding: "10px 12px", borderRadius: "var(--r-md)", background: "var(--sky-50)" }}
          >
            {MY_WA_CLINIC_ACTIVE_TEXT}
          </p>
        )}

        {state === "connect" &&
          (manage ? (
            <WhatsAppConnectBlock
              signup={signup}
              dialogMode={config.dialog.mode}
              coexistenceAvailable={panel.coexistenceAvailable}
              hint={config.mode === "fake" ? MY_WA_COPY.connectFakeHint : MY_WA_COPY.connectHint}
              connectLabel={MY_WA_COPY.connect}
              disabled={save.busy}
            />
          ) : (
            <p style={muted}>{MY_WA_COPY.readOnly}</p>
          ))}

        {state === "setup" && live && (
          <>
            <h3 style={{ margin: 0, fontSize: 15, fontWeight: 800, color: "var(--navy-900)" }}>{MY_WA_COPY.setupTitle}</h3>
            <p style={body}>
              {MY_WA_COPY.setupBody} Paso actual: {WA_SETUP_STEP_LABEL[live.setupStep]}.
            </p>
            {live.lastErrorCode && <ErrorBox>{waErrorLabel(live.lastErrorCode)}</ErrorBox>}
            {manage ? (
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                <Button type="button" size="sm" disabled={busy} busy={save.isBusy("resume")} busyText="Guardando…" onClick={() => void onResume()}>
                  {MY_WA_COPY.resume}
                </Button>
                <Button type="button" size="sm" variant="ghost" disabled={busy} busy={disconnectBusy} busyText="Desconectando…" onClick={() => void onDisconnect()}>
                  {MY_WA_COPY.disconnect}
                </Button>
              </div>
            ) : (
              <p style={muted}>{MY_WA_COPY.readOnly}</p>
            )}
          </>
        )}

        {(state === "connected" || state === "reauth") && live && (
          <>
            <AccountFacts account={live} />
            {state === "reauth" && <ErrorBox>{MY_WA_COPY.reauthBody}</ErrorBox>}
            {live.coexistence && <p style={muted}>{WA_COEXISTENCE_COPY.disconnectNote}</p>}
            {manage ? (
              pending ? (
                <WaSignupPendingButtons signup={signup} dialogMode={config.dialog.mode} />
              ) : (
                <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                  {state === "reauth" && (
                    <Button
                      type="button"
                      size="sm"
                      disabled={busy}
                      busy={signup.connecting}
                      busyText="Conectando…"
                      // Volver a conectar repite la modalidad: si estaba en coexistencia, sigue en la app.
                      onClick={() => void signup.connect(reconnectCoexistence(live, panel.coexistenceAvailable))}
                    >
                      {WA_COPY.reconnect}
                    </Button>
                  )}
                  <Button type="button" size="sm" variant="ghost" disabled={busy} busy={disconnectBusy} busyText="Desconectando…" onClick={() => void onDisconnect()}>
                    {MY_WA_COPY.disconnect}
                  </Button>
                </div>
              )
            ) : (
              <p style={muted}>{MY_WA_COPY.readOnly}</p>
            )}
          </>
        )}

        {/* Estado del alta para el lector de pantalla: siempre montado (un `aria-live` que aparece no se anuncia). */}
        <p role="status" aria-live="polite" style={{ ...body, minHeight: 0 }}>
          {signup.statusText}
        </p>
        {error && <ErrorBox>{error}</ErrorBox>}
      </Card>

      {live && (
        <SettingsCard
          account={live}
          disabled={!manage}
          key={`${live.id}:${live.autoBookingNotice}:${live.autoReminder}:${live.autoReplyText}`}
        />
      )}
      {live && (
        <WhatsAppAutoReplyEditor
          key={`${live.id}:${live.autoReplyMessage ?? ""}`}
          account={live}
          accountId={live.id}
          preview={panelAutoReplyPreview(panel)}
          disabled={!manage}
        />
      )}
      {state === "connected" && live && <TestCard disabled={!manage} initialLeft={panel.testsLeftToday} />}
    </div>
  );
}

function Fact({ label, value }: { label: string; value: string }) {
  return (
    <div style={{ minWidth: 0 }}>
      <dt style={{ fontSize: 11.5, color: "var(--navy-500)", fontWeight: 600 }}>{label}</dt>
      <dd style={{ margin: 0, fontSize: 13.5, color: "var(--navy-900)", fontWeight: 700, overflowWrap: "anywhere" }}>{value}</dd>
    </div>
  );
}

function AccountFacts({ account }: { account: WaAccountView }) {
  return (
    <div style={{ display: "grid", gap: 8 }}>
      <dl style={{ margin: 0, display: "grid", gap: 10, gridTemplateColumns: "repeat(auto-fit, minmax(160px, 1fr))" }}>
        <Fact label={MY_WA_COPY.number} value={account.displayPhone ?? "—"} />
        <Fact label={MY_WA_COPY.verifiedName} value={account.verifiedName ?? "—"} />
        <Fact label={MY_WA_COPY.quality} value={qualityLabel(account.qualityRating)} />
      </dl>
      <div style={muted}>{MY_WA_COPY.connectedSince(formatDateAR(account.connectedAt, "short"))}</div>
    </div>
  );
}

const SETTINGS: readonly { key: keyof WaSettingsInput; label: string; hint: string }[] = [
  { key: "autoBookingNotice", label: MY_WA_COPY.bookingNotice, hint: MY_WA_COPY.bookingNoticeHint },
  { key: "autoReminder", label: MY_WA_COPY.reminder, hint: MY_WA_COPY.reminderHint },
  { key: "autoReplyText", label: MY_WA_COPY.autoReply, hint: MY_WA_COPY.autoReplyHint },
];

function SettingsCard({ account, disabled }: { account: WaAccountView; disabled: boolean }) {
  const [values, setValues] = useState<Record<keyof WaSettingsInput, boolean>>({
    autoBookingNotice: account.autoBookingNotice,
    autoReminder: account.autoReminder,
    autoReplyText: account.autoReplyText,
  });
  // Switches optimistas (§1d): sin toast; con error vuelven atrás y el error queda en la card.
  const save = useSaveAction({ errorTo: "inline" });

  async function onToggle(key: keyof WaSettingsInput) {
    if (save.busy) return;
    const next = !values[key];
    setValues((v) => ({ ...v, [key]: next }));
    const o = await save.run(() => toggleMyWhatsAppSetting(updateWhatsAppSettings, key, next), { key });
    if (o.kind !== "ok") setValues((v) => ({ ...v, [key]: !next }));
  }

  return (
    <Card style={{ padding: 18, display: "grid", gap: 12 }}>
      <EyebrowLabel>{MY_WA_COPY.settingsTitle}</EyebrowLabel>
      {SETTINGS.map((s) => (
        <div key={s.key} style={{ display: "flex", alignItems: "center", gap: 12 }}>
          <Switch on={values[s.key]} onChange={() => void onToggle(s.key)} disabled={disabled || save.busy} aria-label={s.label} />
          <div style={{ minWidth: 0 }}>
            <div style={{ fontSize: 13.5, fontWeight: 700, color: "var(--navy-900)" }}>{s.label}</div>
            <div style={{ fontSize: 12.5, color: "var(--navy-500)" }}>{s.hint}</div>
          </div>
        </div>
      ))}
      {save.error && <ErrorBox>{save.error}</ErrorBox>}
    </Card>
  );
}

function TestCard({ disabled, initialLeft }: { disabled: boolean; initialLeft: number }) {
  const [phone, setPhone] = useState<string | null>(null);
  const [left, setLeft] = useState(initialLeft);
  const save = useSaveAction({ errorTo: "none" });
  const sending = save.busy;
  const [result, setResult] = useState<{ tone: "ok" | "error"; text: string } | null>(null);

  async function onSend() {
    if (!phone || sending) return;
    setResult(null);
    const o = await save.run(
      async () => {
        const r = await sendMyWhatsAppTest(sendWhatsAppTest, phone);
        if (r.ok) setLeft(r.data.testsLeftToday);
        setResult(myTestResultNotice(r));
        // El rechazo ya quedó en `result` (con su copy): para el hook es un ok.
        return { ok: true as const, data: null };
      },
      { key: "test" }
    );
    if (o.kind === "thrown") setResult({ tone: "error", text: o.error });
  }

  const off = disabled || left <= 0;
  return (
    <Card style={{ padding: 18, display: "grid", gap: 10 }}>
      <EyebrowLabel>{MY_WA_COPY.testTitle}</EyebrowLabel>
      <form
        style={{ display: "grid", gap: 8 }}
        onSubmit={(e) => {
          e.preventDefault();
          void onSend();
        }}
      >
        <PhoneInput
          value={phone}
          onChange={(e164) => setPhone(e164)}
          mode="mobile"
          label={MY_WA_COPY.testLabel}
          hint={`${MY_WA_COPY.testHint} ${testsLeftCopy(left)}`}
          showSavedAs={false}
          disabled={off || sending}
        />
        <div>
          <Button type="submit" size="sm" disabled={off || sending || !phone} busy={sending} busyText="Enviando…">
            {MY_WA_COPY.testSend}
          </Button>
        </div>
      </form>
      <p
        role="status"
        aria-live="polite"
        style={{ margin: 0, fontSize: 13, color: result?.tone === "error" ? "var(--danger-fg)" : "var(--success-fg)" }}
      >
        {result?.text ?? ""}
      </p>
    </Card>
  );
}
