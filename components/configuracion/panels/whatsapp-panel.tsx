"use client";

/**
 * [WA-U1] (T6, C-WA6/C-WA9, brief §26.5 «UI») · Configuración → WhatsApp.
 *
 * Quién ve qué (WA-D25, mismo corte que «Cobros online» de T5):
 *   - La pestaña: `tenant.sensitive` con `WHATSAPP_MODE` ≠ off (lo decide el loader; con off no existe).
 *   - Conectar, continuar la configuración y desconectar: solo el Titular (`account.owner`, nunca soporte), con step-up:
 *     la action tira el error de 2FA y `runStepUp` abre el desafío y la reintenta (el `StepUpProvider` lo monta este
 *     panel, como «Cobros online»).
 *   - Los 3 switches y la prueba: todo el que ve la pestaña.
 *
 * Los datos NO vienen en el HTML de la página: el loader solo manda el modo y el destino del popup (0 sentencias), y el
 * panel pide `getWhatsAppPanel()` al montar. Así `/configuracion` no suma lecturas para quien nunca abre la pestaña
 * (el presupuesto de PF2 sigue igual) y el chunk de este panel + `whatsapp-signup.ts` va diferido (`next/dynamic`).
 *
 * El alta (ver `whatsapp-signup.ts`): «Conectar» → `startWhatsAppConnect` (step-up, cookie `kine_wa_signup` + nonce) →
 * ventana de Meta (o del simulador) → `completeWhatsAppConnect` apenas llegan el `code` y los ids. Con Meta real hay un
 * segundo click («Abrir la ventana de Meta»): `FB.login` abre un popup y, fuera del gesto del usuario (después del
 * await de la action y del desafío de 2FA), el navegador lo bloquea. En el simulador se intenta abrir directo y, si el
 * navegador lo bloquea, aparece el mismo botón.
 *
 * Los flujos de los botones son funciones exportadas con sus dependencias inyectadas: el repo no tiene DOM en los tests
 * y el test llama al mismo código que el click (patrón de `clinic-mp-account-card.tsx`).
 *
 * GA WA2 · WA2-U-CLINIC (W3a; diseño `wip-20/ga-wa2-design.md` §B, D-WA2-4/6/10/13). Lo nuevo, cada cosa en su módulo
 * hermano (los reusa «Mi WhatsApp», WA2-U-MINE):
 *   - el alta (`whatsapp-connect-block.tsx`): `target: "clinic"` y, si el server la habilita (`coexistenceAvailable`),
 *     la casilla «Usar el número que ya tengo en la app WhatsApp Business» con lo que implica a la vista;
 *   - la respuesta automática editable de la cuenta (`whatsapp-auto-reply-editor.tsx`, en Drawer con dirty-guard);
 *   - «Avisos por WhatsApp activados por defecto» (`whatsapp-consent-default-card.tsx`): Titular o co-titular;
 *   - «Números de los profesionales» (`whatsapp-practitioner-accounts.tsx`): solo el Titular, con «Desconectar».
 * Lo puro (copy, estados, flujos) vive en `whatsapp-panel-logic.ts` y se re-exporta acá.
 */
import { useCallback, useEffect, useId, useState } from "react";
import { Card } from "@/components/ui/card";
import { Button, buttonClassName } from "@/components/ui/button";
import { EyebrowLabel } from "@/components/ui/eyebrow";
import { Tag } from "@/components/ui/tag";
import { SkelForm } from "@/components/ui/skeleton";
import { PhoneInput } from "@/components/ui/phone-input";
import { StepUpProvider, useStepUpAction } from "@/components/account/step-up-modal";
import {
  disconnectWhatsApp,
  getWhatsAppPanel,
  resumeWhatsAppSetup,
  sendWhatsAppTest,
  updateWhatsAppSettings,
} from "@/lib/whatsapp-actions";
import { formatDateAR } from "@/lib/format";
import {
  WA_ACCOUNT_STATUS_LABEL,
  WA_COPY,
  WA_MESSAGE_KIND_LABEL,
  WA_SETUP_STEP_LABEL,
  WA_TEMPLATE_STATUS_LABEL,
  waErrorLabel,
} from "@/lib/whatsapp/copy";
import type { WaPanel, WaSettingsInput } from "@/lib/whatsapp/account-types";
import type { WaAccountMode, WaAccountView, WaTemplateStatus } from "@/lib/whatsapp/types";
import { useSaveAction } from "@/hooks/use-save-action";
import { ErrorBox, Switch } from "../controls";
import { useTrackedConfirm } from "./use-tracked-confirm";
import type { WaDialogTarget } from "./whatsapp-signup";
import {
  WA2_PANEL_COPY,
  WA_U1_COPY,
  disconnectConfirmOptions,
  disconnectWhatsAppFlow,
  messagingLimitLabel,
  panelAutoReplyPreview,
  qualityLabel,
  reconnectCoexistence,
  resumeWhatsAppFlow,
  testResultNotice,
  testsLeftCopy,
  toggleWhatsAppSetting,
  waPanelState,
  type WaAutoReplyPreview,
} from "./whatsapp-panel-logic";
import { WaSignupPendingButtons, WhatsAppConnectBlock, signupPending, useWhatsAppSignup } from "./whatsapp-connect-block";
import { WhatsAppAutoReplyEditor } from "./whatsapp-auto-reply-editor";
import { WhatsAppConsentDefaultCard } from "./whatsapp-consent-default-card";
import { WhatsAppPractitionerAccounts } from "./whatsapp-practitioner-accounts";
import { WhatsAppGuide } from "./whatsapp-guide";

// GA WA2 · WA2-U-CLINIC: lo puro se mudó a `whatsapp-panel-logic.ts` (lo reusa «Mi WhatsApp»); se re-exporta para los
// imports de siempre (tests de WA-U1, ZF3).
export {
  WA2_PANEL_COPY,
  WA_U1_COPY,
  beginWhatsAppConnect,
  disconnectConfirmOptions,
  disconnectWhatsAppFlow,
  messagingLimitLabel,
  qualityLabel,
  resumeWhatsAppFlow,
  signupResultNotice,
  testResultNotice,
  testsLeftCopy,
  toggleWhatsAppSetting,
  waPanelState,
  type WaPanelState,
} from "./whatsapp-panel-logic";

/** Lo que manda el loader de Configuración (`ConfiguracionWhatsAppData`): sin lecturas de base. */
export type WhatsAppTabConfig = {
  mode: WaAccountMode;
  dialog: WaDialogTarget;
  /** Titular y no soporte. La action lo vuelve a exigir. */
  canManage: boolean;
};

/** Link al WhatsApp Manager (medio de pago, plantillas, calidad). Es un link que abre el usuario: no es un fetch. */
export const WA_MANAGER_HREF = "https://business.facebook.com/wa/manage/home/";

const TEMPLATE_TONE: Record<WaTemplateStatus, "lime" | "sky" | "soft"> = {
  APPROVED: "lime",
  PENDING: "sky",
  NOT_SUBMITTED: "soft",
  REJECTED: "soft",
  PAUSED: "soft",
  DISABLED: "soft",
};

// ── Componente ───────────────────────────────────────────────────────────────────────────────────────────────────

export function WhatsAppPanel(props: {
  config: WhatsAppTabConfig;
  /** Solo para los tests (render sin efectos): sin esto el panel pide `getWhatsAppPanel()` al montar. */
  initial?: WaPanel | null;
  support?: boolean;
  /**
   * GA WA2: datos del consultorio para la vista previa de la respuesta automática, si los manda quien monta el panel.
   * Manda el `autoReplyPreview` de `getWhatsAppPanel` cuando exista (handoff a Z); sin ninguno, solo el nombre.
   */
  preview?: WaAutoReplyPreview | null;
}) {
  return (
    <StepUpProvider>
      <WhatsAppPanelBody {...props} />
    </StepUpProvider>
  );
}

function WhatsAppPanelBody({
  config,
  initial,
  support = false,
  preview = null,
}: {
  config: WhatsAppTabConfig;
  initial?: WaPanel | null;
  support?: boolean;
  preview?: WaAutoReplyPreview | null;
}) {
  const [panel, setPanel] = useState<WaPanel | null | undefined>(initial === undefined ? undefined : initial);
  const [loadFailed, setLoadFailed] = useState(false);
  // GA SET-2L (A4): «Reintentar» con spinner mientras vuelve a pedir el panel (antes el botón no mostraba nada).
  const [reloading, setReloading] = useState(false);

  const reload = useCallback(async () => {
    setReloading(true);
    try {
      const p = await getWhatsAppPanel();
      setPanel(p);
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
        <ErrorBox>{WA_U1_COPY.loadError}</ErrorBox>
        <div>
          <Button type="button" size="sm" variant="ghost" onClick={() => void reload()} busy={reloading} disabled={reloading}>
            {WA_U1_COPY.retry}
          </Button>
        </div>
      </Card>
    );
  }
  if (panel === undefined) {
    return (
      <div aria-busy="true" aria-label="Cargando WhatsApp" style={{ minHeight: 420 }}>
        <SkelForm fields={4} />
      </div>
    );
  }
  // null = la action dice que no ve la pestaña (perdió `tenant.sensitive` entre la página y el click).
  if (!panel) return null;
  return (
    <WhatsAppPanelView
      config={config}
      panel={panel}
      support={support}
      onReload={reload}
      preview={panelAutoReplyPreview(panel) ?? preview}
    />
  );
}

function WhatsAppPanelView({
  config,
  panel,
  support,
  onReload,
  preview,
}: {
  config: WhatsAppTabConfig;
  panel: WaPanel;
  support: boolean;
  onReload: () => Promise<void>;
  preview: WaAutoReplyPreview | null;
}) {
  const [confirm, confirming] = useTrackedConfirm();
  const runStepUp = useStepUpAction();
  // CF5-U: «Seguir con la configuración» y «Desconectar» pasan por `useSaveAction` con su `key` (cada botón dice lo
  // suyo desde el clic; un throw de red no traba nada). El step-up lo siguen haciendo los flujos exportados
  // (`resumeWhatsAppFlow`, `disconnectWhatsAppFlow`) con `runStepUp`, así que el `run` va sin `stepUp`. Conectar es la
  // máquina de estados de la ventana de Meta (`useWhatsAppSignup`, GA WA2: compartida con «Mi WhatsApp»), que ya atrapa
  // todo; su botón dice «Conectando…» mientras arranca.
  const save = useSaveAction({ errorTo: "none" });
  const state = waPanelState(panel);
  const account = panel.account;
  // El panel manda (lo recalcula la action); el loader es el respaldo si la action todavía no volvió.
  const manage = panel.canManage && config.canManage && !support;
  const configure = panel.canConfigure && !support;
  const coexistenceAvailable = panel.coexistenceAvailable === true;
  const live = account !== null && account.status !== "DISCONNECTED";

  const signup = useWhatsAppSignup({ dialog: config.dialog, target: "clinic", onConnected: onReload });
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionNotice, setActionNotice] = useState<string | null>(null);
  const busy = save.busy || signup.active;
  const error = signup.error ?? actionError;

  function clearMessages() {
    signup.setError(null);
    signup.setNotice(null);
    setActionError(null);
    setActionNotice(null);
  }

  async function onResume() {
    clearMessages();
    // La recarga va adentro del `run`: el botón sigue en «Guardando…» hasta que llega el estado nuevo.
    const o = await save.run(
      async () => {
        const r = await resumeWhatsAppFlow({ runStepUp, resume: resumeWhatsAppSetup });
        if (r.ok) await onReload();
        return r;
      },
      { key: "resume", success: (d) => (d.done ? WA_U1_COPY.connected : null) }
    );
    if (o.kind === "rejected" || o.kind === "thrown") return setActionError(o.error);
    if (o.kind !== "ok") return;
    setActionNotice(o.data.done ? WA_U1_COPY.connected : WA_U1_COPY.connectedPartial);
    if (!o.data.done && o.data.errorCode) setActionError(waErrorLabel(o.data.errorCode));
  }

  async function onDisconnect() {
    clearMessages();
    // CF5-E2E2 (H-E2E2-2): la confirmación va ANTES de `save.run`, fuera de su transition. Adentro, el `setState` que
    // abre el diálogo quedaba retenido por la transition async (que a su vez esperaba la respuesta del diálogo): el
    // botón se quedaba en «Desconectando…» sin diálogo, para siempre. GA WA2: con coexistencia, el aviso suma cómo
    // cortarlo también en la app.
    const coexistence = account?.coexistence === true;
    const ok = await confirm(
      disconnectConfirmOptions({ title: WA_U1_COPY.disconnectTitle, message: WA_COPY.disconnectConfirm, coexistence })
    );
    if (!ok) return;
    const o = await save.run(
      async () => {
        const r = await disconnectWhatsAppFlow({ confirm: async () => true, runStepUp, disconnect: disconnectWhatsApp, coexistence });
        if (r?.ok) await onReload();
        return r;
      },
      { key: "disconnect", success: (d) => WA_U1_COPY.disconnected(d.cancelledMessages) }
    );
    if (o.kind === "rejected" || o.kind === "thrown") setActionError(o.error);
  }

  const disconnectBusy = save.isBusy("disconnect") && !confirming;
  const statusText = signup.statusText || actionNotice || "";

  if (state === "off") {
    return (
      <Card style={{ padding: 18 }}>
        <p style={{ margin: 0, fontSize: 13, color: "var(--navy-700)" }}>{WA_U1_COPY.off}</p>
      </Card>
    );
  }

  const pending = manage && signupPending(signup) ? <WaSignupPendingButtons signup={signup} dialogMode={config.dialog.mode} /> : null;

  return (
    <div style={{ display: "grid", gap: 16 }} data-wa-state={state}>
      {/* GO-A5: instructivo (abierto sin cuenta conectada, plegado con «Conectado»). Con off el panel ya cortó arriba. */}
      <WhatsAppGuide variant="clinic" connected={state === "connected"} coexistence={coexistenceAvailable || account?.coexistence === true} />
      <Card style={{ padding: 18, display: "grid", gap: 12 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
          <EyebrowLabel>{WA_COPY.sectionTitle}</EyebrowLabel>
          {live && account && (
            <Tag tone={account.status === "ACTIVE" ? "lime" : account.status === "SETUP" ? "sky" : "soft"}>
              {WA_ACCOUNT_STATUS_LABEL[account.status]}
            </Tag>
          )}
          {live && account?.coexistence && (
            <Tag tone="sky" variant="outline">
              {WA2_PANEL_COPY.coexistenceBadge}
            </Tag>
          )}
          <ModeBadge mode={live && account ? account.mode : config.mode} />
        </div>

        {state === "connect" && (
          <>
            <h2 style={{ margin: 0, fontSize: 17, fontWeight: 800, color: "var(--navy-900)" }}>{WA_U1_COPY.connectTitle}</h2>
            <p style={{ margin: 0, fontSize: 13, color: "var(--navy-700)", lineHeight: 1.5 }}>{WA_U1_COPY.connectBody}</p>
            {manage ? (
              <WhatsAppConnectBlock
                signup={signup}
                dialogMode={config.dialog.mode}
                coexistenceAvailable={coexistenceAvailable}
                hint={config.mode === "fake" ? WA_U1_COPY.connectFakeHint : WA_U1_COPY.connectHint}
                disabled={save.busy}
              />
            ) : (
              <p style={{ margin: 0, fontSize: 12.5, color: "var(--navy-500)" }}>{WA_U1_COPY.ownerOnly}</p>
            )}
          </>
        )}

        {state === "setup" && account && (
          <>
            <h2 style={{ margin: 0, fontSize: 17, fontWeight: 800, color: "var(--navy-900)" }}>{WA_U1_COPY.setupTitle}</h2>
            <p style={{ margin: 0, fontSize: 13, color: "var(--navy-700)", lineHeight: 1.5 }}>
              {WA_U1_COPY.setupBody} Paso actual: {WA_SETUP_STEP_LABEL[account.setupStep]}.
            </p>
            {account.lastErrorCode && <ErrorBox>{waErrorLabel(account.lastErrorCode)}</ErrorBox>}
            {manage ? (
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                <Button type="button" size="sm" disabled={busy} busy={save.isBusy("resume")} busyText="Guardando…" onClick={() => void onResume()}>
                  {WA_U1_COPY.resume}
                </Button>
                <Button type="button" size="sm" variant="ghost" disabled={busy} busy={disconnectBusy} busyText="Desconectando…" onClick={() => void onDisconnect()}>
                  {WA_COPY.disconnect}
                </Button>
              </div>
            ) : (
              <p style={{ margin: 0, fontSize: 12.5, color: "var(--navy-500)" }}>{WA_U1_COPY.ownerOnly}</p>
            )}
          </>
        )}

        {(state === "connected" || state === "reauth") && account && (
          <>
            <AccountFacts account={account} />
            {state === "reauth" && <ErrorBox>{WA_U1_COPY.reauthBody}</ErrorBox>}
            {manage ? (
              pending ?? (
                <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                  {state === "reauth" && (
                    <Button
                      type="button"
                      size="sm"
                      disabled={busy}
                      busy={signup.connecting}
                      busyText="Conectando…"
                      onClick={() => {
                        clearMessages();
                        void signup.connect(reconnectCoexistence(account, coexistenceAvailable));
                      }}
                    >
                      {WA_COPY.reconnect}
                    </Button>
                  )}
                  <Button type="button" size="sm" variant="ghost" disabled={busy} busy={disconnectBusy} busyText="Desconectando…" onClick={() => void onDisconnect()}>
                    {WA_COPY.disconnect}
                  </Button>
                </div>
              )
            ) : (
              <p style={{ margin: 0, fontSize: 12.5, color: "var(--navy-500)" }}>{WA_U1_COPY.ownerOnly}</p>
            )}
          </>
        )}

        {/* Estado del alta para el lector de pantalla: siempre montado (un `aria-live` que aparece no se anuncia). */}
        <p role="status" aria-live="polite" style={{ margin: 0, fontSize: 13, color: "var(--navy-700)", minHeight: 0 }}>
          {statusText}
        </p>
        {error && <ErrorBox>{error}</ErrorBox>}
      </Card>

      {live && account && account.templates.length > 0 && <TemplatesCard account={account} />}
      {live && account && <PaymentCard account={account} />}
      {live && account && (
        <SettingsCard account={account} disabled={!configure} key={`${account.id}:${account.autoBookingNotice}:${account.autoReminder}:${account.autoReplyText}`} />
      )}
      {live && account && (
        <WhatsAppAutoReplyEditor
          key={`${account.id}:${account.autoReplyMessage ?? ""}`}
          account={account}
          preview={preview}
          disabled={!configure}
        />
      )}
      {state === "connected" && account && <TestCard disabled={!configure} initialLeft={panel.testsLeftToday} />}
      {/* D-WA2-10: solo Titular/co-titular (`account.manage`), con el modo ≠ off (con off el panel ya cortó arriba). */}
      {panel.consentDefault?.canManage && !support && <WhatsAppConsentDefaultCard initial={panel.consentDefault} />}
      {/* D-WA2-4: solo el Titular (`account.owner`): la action manda la lista solo a él. */}
      {manage && <WhatsAppPractitionerAccounts rows={panel.practitionerAccounts ?? []} onChanged={onReload} />}
    </div>
  );
}

function ModeBadge({ mode }: { mode: WaAccountMode }) {
  if (mode === "live") return null;
  return (
    <Tag tone="soft" variant="outline">
      {mode === "fake" ? WA_U1_COPY.badgeFake : WA_U1_COPY.badgeSandbox}
    </Tag>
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
  const limit = messagingLimitLabel(account.messagingLimit);
  return (
    <div style={{ display: "grid", gap: 8 }}>
      <dl style={{ margin: 0, display: "grid", gap: 10, gridTemplateColumns: "repeat(auto-fit, minmax(160px, 1fr))" }}>
        <Fact label={WA_U1_COPY.number} value={account.displayPhone ?? "—"} />
        <Fact label={WA_U1_COPY.verifiedName} value={account.verifiedName ?? "—"} />
        <Fact label={WA_U1_COPY.quality} value={qualityLabel(account.qualityRating)} />
        {limit && <Fact label={WA_U1_COPY.limit} value={limit} />}
      </dl>
      <div style={{ fontSize: 12.5, color: "var(--navy-500)" }}>
        {WA_U1_COPY.connectedSince(formatDateAR(account.connectedAt, "short"))}
      </div>
      {account.coexistence && (
        <div data-wa-coexistence="" style={{ fontSize: 12.5, color: "var(--navy-500)", lineHeight: 1.45 }}>
          {WA2_PANEL_COPY.coexistenceHint}
        </div>
      )}
    </div>
  );
}

function TemplatesCard({ account }: { account: WaAccountView }) {
  return (
    <Card style={{ padding: 18, display: "grid", gap: 10 }}>
      <EyebrowLabel>{WA_U1_COPY.templatesTitle}</EyebrowLabel>
      <p style={{ margin: 0, fontSize: 12.5, color: "var(--navy-500)" }}>{WA_U1_COPY.templatesHint}</p>
      <ul style={{ listStyle: "none", margin: 0, padding: 0, display: "grid", gap: 8 }}>
        {account.templates.map((t) => (
          <li key={t.key} data-wa-template={t.key} style={{ display: "grid", gap: 2 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
              <span style={{ fontSize: 13.5, fontWeight: 700, color: "var(--navy-900)" }}>{WA_MESSAGE_KIND_LABEL[t.key]}</span>
              <Tag tone={TEMPLATE_TONE[t.status]} variant={t.status === "REJECTED" ? "outline" : "fill"}>
                {WA_TEMPLATE_STATUS_LABEL[t.status]}
              </Tag>
            </div>
            {t.status === "REJECTED" && t.rejectedReason && (
              <span style={{ fontSize: 12.5, color: "var(--danger-fg)" }}>{WA_U1_COPY.rejectedReason(t.rejectedReason)}</span>
            )}
          </li>
        ))}
      </ul>
    </Card>
  );
}

function PaymentCard({ account }: { account: WaAccountView }) {
  const issue = account.paymentIssueAt;
  return (
    <Card style={{ padding: 18, display: "grid", gap: 10 }} data-wa-payment={issue ? "issue" : "ok"}>
      <EyebrowLabel>{WA_U1_COPY.paymentTitle}</EyebrowLabel>
      <p style={{ margin: 0, fontSize: 13, color: "var(--navy-700)", lineHeight: 1.5 }}>{WA_COPY.paymentChecklist}</p>
      {issue ? (
        <ErrorBox>{WA_U1_COPY.paymentIssue(formatDateAR(issue, "short"))}</ErrorBox>
      ) : (
        <p style={{ margin: 0, fontSize: 12.5, color: "var(--navy-500)" }}>{WA_U1_COPY.paymentOk}</p>
      )}
      <div>
        <a className={buttonClassName({ variant: "ghost", size: "sm" })} href={WA_MANAGER_HREF} target="_blank" rel="noopener noreferrer">
          {WA_U1_COPY.openManager}
        </a>
      </div>
    </Card>
  );
}

const SETTINGS: readonly { key: keyof WaSettingsInput; label: string; hint: string }[] = [
  { key: "autoBookingNotice", label: WA_U1_COPY.bookingNotice, hint: WA_U1_COPY.bookingNoticeHint },
  { key: "autoReminder", label: WA_U1_COPY.reminder, hint: WA_U1_COPY.reminderHint },
  { key: "autoReplyText", label: WA_U1_COPY.autoReply, hint: WA_U1_COPY.autoReplyHint },
];

function SettingsCard({ account, disabled }: { account: WaAccountView; disabled: boolean }) {
  const [values, setValues] = useState<Record<keyof WaSettingsInput, boolean>>({
    autoBookingNotice: account.autoBookingNotice,
    autoReminder: account.autoReminder,
    autoReplyText: account.autoReplyText,
  });
  // CF5-U: switches optimistas (§1d): sin toast; con error vuelven atrás y el error queda en la card.
  const save = useSaveAction({ errorTo: "inline" });
  const error = save.error;

  async function onToggle(key: keyof WaSettingsInput) {
    if (save.busy) return;
    const next = !values[key];
    setValues((v) => ({ ...v, [key]: next }));
    const o = await save.run(() => toggleWhatsAppSetting(updateWhatsAppSettings, key, next), { key });
    if (o.kind !== "ok") setValues((v) => ({ ...v, [key]: !next }));
  }

  return (
    <Card style={{ padding: 18, display: "grid", gap: 12 }}>
      <EyebrowLabel>{WA_U1_COPY.settingsTitle}</EyebrowLabel>
      {SETTINGS.map((s) => (
        <div key={s.key} style={{ display: "flex", alignItems: "center", gap: 12 }}>
          <Switch
            on={values[s.key]}
            onChange={() => void onToggle(s.key)}
            disabled={disabled || save.busy}
            aria-label={s.label}
          />
          <div style={{ minWidth: 0 }}>
            <div style={{ fontSize: 13.5, fontWeight: 700, color: "var(--navy-900)" }}>{s.label}</div>
            <div style={{ fontSize: 12.5, color: "var(--navy-500)" }}>{s.hint}</div>
          </div>
        </div>
      ))}
      {error && <ErrorBox>{error}</ErrorBox>}
    </Card>
  );
}

/**
 * La prueba. GA WA2 (TEL, adopción #21 del diseño): el celular se carga con `PhoneInput` en modo `mobile` (un fijo no
 * sirve para WhatsApp) y viaja en E.164; antes era un input de teléfono suelto que mandaba lo tipeado.
 */
function TestCard({ disabled, initialLeft }: { disabled: boolean; initialLeft: number }) {
  const id = useId();
  const [phone, setPhone] = useState<string | null>(null);
  const [invalid, setInvalid] = useState(false);
  const [left, setLeft] = useState(initialLeft);
  // CF5-U: el envío de prueba pasa por `useSaveAction` («Enviando…» desde el clic). El resultado (salió / por qué no)
  // sigue en la línea de estado de la card, no en un toast: es la respuesta a la prueba.
  const save = useSaveAction({ errorTo: "none" });
  const sending = save.busy;
  const [result, setResult] = useState<{ tone: "ok" | "error"; text: string } | null>(null);

  async function onSend() {
    if (!phone || invalid || sending) return;
    setResult(null);
    const to = phone;
    const o = await save.run(async () => {
      const r = await sendWhatsAppTest({ phone: to });
      if (r.ok) setLeft(r.data.testsLeftToday);
      setResult(testResultNotice(r));
      // El rechazo ya quedó en `result` (con su copy de `testResultNotice`): para el hook es un ok.
      return { ok: true as const, data: null };
    }, { key: "test" });
    if (o.kind === "thrown") setResult({ tone: "error", text: o.error });
  }

  const off = disabled || left <= 0;
  return (
    <Card style={{ padding: 18, display: "grid", gap: 10 }}>
      <EyebrowLabel>{WA_U1_COPY.testTitle}</EyebrowLabel>
      <form
        style={{ display: "grid", gap: 8 }}
        onSubmit={(e) => {
          e.preventDefault();
          void onSend();
        }}
      >
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "flex-start" }}>
          <div style={{ flex: "1 1 220px", minWidth: 0 }}>
            <PhoneInput
              id={`${id}-phone`}
              label={WA_U1_COPY.testLabel}
              mode="mobile"
              value={phone}
              onChange={(e164) => setPhone(e164)}
              onInvalidChange={setInvalid}
              showSavedAs={false}
              disabled={off || sending}
            />
          </div>
          <div style={{ paddingTop: 26 }}>
            <Button type="submit" size="sm" disabled={off || sending || !phone || invalid} busy={sending} busyText="Enviando…">
              {WA_U1_COPY.testSend}
            </Button>
          </div>
        </div>
        <span id={`${id}-hint`} className="k-hint">
          {WA_U1_COPY.testHint} {testsLeftCopy(left)}
        </span>
      </form>
      <p role="status" aria-live="polite" style={{ margin: 0, fontSize: 13, color: result?.tone === "error" ? "var(--danger-fg)" : "var(--success-fg)" }}>
        {result?.text ?? ""}
      </p>
    </Card>
  );
}
