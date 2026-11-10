"use client";

/**
 * [TP-3a] Card «Cuenta del consultorio» de Configuración → «Cobros online» (§25.10; decisión 1 de Martin, 19-oct).
 *
 * - El ESTADO lo ve todo el que ve la pestaña (`tenant.sensitive`): el Titular, el Admin o el Profesional con
 *   «Configuración» saben a qué cuenta entra la plata (por el `nickname`) y si hay que reconectarla.
 * - Las ACCIONES (conectar, reconectar, desconectar, autorizar links) solo el Titular (`canManageClinicAccount` =
 *   `account.owner`, nunca soporte). Conectar y desconectar piden la verificación en dos pasos: la action tira el
 *   error de step-up y `runStepUp` abre el desafío y la reintenta una vez (`StepUpProvider` lo monta el panel).
 * - Conectar = server action que firma el state y arma la URL de autorización + `location.assign` (TP-UI-D3: el
 *   cliente solo navega, la CSP no cambia). La vuelta es `?tab=cobros-online&mp=…` y el aviso sale de `mpReturn`.
 * - Badge «Cuenta de prueba» / «Simulador local»: una cuenta que no es de producción nunca se ve como si cobrara de
 *   verdad.
 *
 * Los flujos de los botones son funciones exportadas con sus dependencias inyectadas (`connectClinicAccount`,
 * `disconnectClinicAccount`): el repo no tiene DOM en los tests, así que el test llama al mismo código que el click.
 */
import { useState } from "react";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { EyebrowLabel } from "@/components/ui/eyebrow";
import { Tag } from "@/components/ui/tag";
import type { ConfirmOptions } from "@/components/ui/confirm-dialog";
import { useStepUpAction, type RunStepUpAction, type StepUpFailure } from "@/components/account/step-up-modal";
import { disconnectMpAccount, setMpLinksDelegated, startMpConnect } from "@/lib/mp-connect-actions";
import { formatDateAR } from "@/lib/format";
import { MP_ACCOUNT_STATUS_LABEL, MP_CONNECT_COPY } from "@/lib/online-payments-copy";
import type { MpAccountView, MpConnectReturn } from "@/lib/mp-connect-types";
import type { ActionResult } from "@/lib/validation";
import { useSaveAction } from "@/hooks/use-save-action";
import { ErrorBox, Switch } from "../controls";
import { MP_BUSY_TEXT, mpButtonBusy, type MpBusyKey } from "./my-mp-panel";
import { useTrackedConfirm } from "./use-tracked-confirm";

/** Copy de la card (vocabulario de §25.10: «Mercado Pago» completo, «link de pago», «Secretaría» con tilde). */
export const CLINIC_MP_COPY = {
  ownerOnly: "Solo el titular de la cuenta conecta o desconecta el Mercado Pago del consultorio.",
  connectHint:
    "La plata entra a la cuenta con la que inicies sesión en Mercado Pago. Te vamos a pedir el código de la verificación en dos pasos.",
  none: "El consultorio todavía no conectó una cuenta de Mercado Pago.",
  reauth:
    "El acceso de la app a la cuenta del consultorio venció: hasta que se reconecte, los profesionales que cobran con ella reservan sin cobro online.",
  connect: "Conectar Mercado Pago",
  reconnect: "Reconectar Mercado Pago",
  disconnect: "Desconectar",
  disconnectTitle: "¿Desconectar el Mercado Pago del consultorio?",
  disconnectMessage:
    "Los links de pago activos a esta cuenta se anulan y los profesionales que cobraban con ella reservan sin cobro online hasta que conectes otra.",
  disconnected: (n: number) =>
    n === 0
      ? "Desconectamos el Mercado Pago del consultorio"
      : `Desconectamos el Mercado Pago del consultorio y anulamos ${n} ${n === 1 ? "link de pago activo" : "links de pago activos"}`,
  delegation: "Permitir que la Secretaría y los administradores generen links de pago a la cuenta del consultorio",
  connectedSince: (date: string) => `Conectada desde el ${date}`,
  disconnectedOn: (date: string) => `Desconectada el ${date}`,
} as const;

/**
 * CF5 FR-2: las opciones del diálogo de «Desconectar», en un solo lugar. Las usa la card (que confirma ANTES de
 * `save.run`) y la helper `disconnectClinicAccount` (para quien la llame con su propio `confirm`): el copy no se separa.
 */
export const CLINIC_DISCONNECT_CONFIRM: ConfirmOptions = {
  title: CLINIC_MP_COPY.disconnectTitle,
  message: CLINIC_MP_COPY.disconnectMessage,
  confirmLabel: CLINIC_MP_COPY.disconnect,
  tone: "danger",
};

/**
 * Aviso de la vuelta del callback (`?mp=`, `MP_CONNECT_RETURNS`). `in_use` casi no aplica a la cuenta del consultorio
 * (puede coincidir con la de un profesional, §25.4), pero el callback lo puede devolver y no se deja sin texto.
 */
export const CLINIC_MP_RETURN_NOTICE: Readonly<Record<MpConnectReturn, { tone: "ok" | "error"; text: string }>> = {
  ok: { tone: "ok", text: "Listo: conectamos el Mercado Pago del consultorio." },
  denied: { tone: "error", text: "Cancelaste la conexión en Mercado Pago: no se cambió nada." },
  expired: { tone: "error", text: "La conexión se venció antes de terminar. Probá de nuevo." },
  in_use: { tone: "error", text: "Esa cuenta de Mercado Pago ya está conectada como cuenta de un profesional del consultorio." },
  error: { tone: "error", text: "No pudimos conectar Mercado Pago. Probá de nuevo en unos minutos." },
};

/**
 * Click en «Conectar / Reconectar»: la action corre dentro de `runStepUp` (pide 2FA) y, si devuelve la URL, se navega
 * con `assign` (`window.location.assign`). Devuelve el error a mostrar, o null si navegó.
 */
export async function connectClinicAccount(deps: {
  runStepUp: RunStepUpAction;
  start: typeof startMpConnect;
  assign: (url: string) => void;
}): Promise<string | null> {
  const res = await deps.runStepUp(() => deps.start({ target: "clinic" }));
  if (res.ok) {
    deps.assign(res.data.url);
    return null;
  }
  return res.error;
}

/**
 * Click en «Desconectar»: confirma con `useConfirm` (AGENTS §5) y la action corre dentro de `runStepUp`. `null` =
 * canceló la confirmación (no se llamó a nada). OJO (CF5 FR-2): si corre adentro de `save.run`, el caller confirma
 * ANTES y pasa `confirm: async () => true` (un diálogo abierto adentro de la transition async no se pinta nunca).
 */
export async function disconnectClinicAccount(deps: {
  confirm: (o: ConfirmOptions) => Promise<boolean>;
  runStepUp: RunStepUpAction;
  disconnect: typeof disconnectMpAccount;
}): Promise<ActionResult<{ cancelledLinks: number }> | StepUpFailure | null> {
  const ok = await deps.confirm(CLINIC_DISCONNECT_CONFIRM);
  if (!ok) return null;
  return deps.runStepUp(() => deps.disconnect({ target: "clinic" }));
}

/** Texto de estado de la cuenta (puro, para el test). Fechas en AR (`formatDateAR`). */
export function clinicAccountStatusLine(a: MpAccountView): string {
  if (a.status === "NONE") return CLINIC_MP_COPY.none;
  if (a.status === "REAUTH_REQUIRED") return CLINIC_MP_COPY.reauth;
  if (a.status === "DISCONNECTED") {
    return a.disconnectedAt ? CLINIC_MP_COPY.disconnectedOn(formatDateAR(a.disconnectedAt, "short")) : MP_ACCOUNT_STATUS_LABEL.DISCONNECTED;
  }
  return a.connectedAt ? CLINIC_MP_COPY.connectedSince(formatDateAR(a.connectedAt, "short")) : MP_ACCOUNT_STATUS_LABEL.ACTIVE;
}

export function MpAccountBadge({ badge }: { badge: MpAccountView["badge"] }) {
  if (!badge) return null;
  return (
    <Tag tone="soft" variant="outline">
      {badge === "fake" ? MP_CONNECT_COPY.badgeFake : MP_CONNECT_COPY.badgeSandbox}
    </Tag>
  );
}

const STATUS_TONE: Record<MpAccountView["status"], "lime" | "sky" | "soft"> = {
  ACTIVE: "lime",
  REAUTH_REQUIRED: "sky",
  DISCONNECTED: "soft",
  NONE: "soft",
};

export function ClinicMpAccountCard({
  account,
  canManage,
  mpReturn,
  support = false,
}: {
  account: MpAccountView;
  /** `canManageClinicAccount` (Titular, nunca soporte). */
  canManage: boolean;
  /** `?mp=` de la vuelta del callback (la cuenta del consultorio vuelve a esta pestaña). */
  mpReturn: MpConnectReturn | null;
  support?: boolean;
}) {
  const [confirm, confirming] = useTrackedConfirm();
  // CF5-U: conectar, desconectar y la delegación pasan por `useSaveAction` con su `key` ([CF5-U2]: busy separado).
  // El step-up lo sigue haciendo `runStepUp` ADENTRO de los flujos exportados (el test los llama tal cual), así que el
  // `run` va sin `stepUp`. Un throw de red ya no traba los botones: el hook lo clasifica y lo pinta acá (`inline`).
  const runStepUp = useStepUpAction();
  const save = useSaveAction({ errorTo: "inline" });
  const [navigating, setNavigating] = useState(false);
  const pending = save.busy || navigating;
  const error = save.error;
  const busyOf = (key: MpBusyKey) => mpButtonBusy(key, { isBusy: save.isBusy, confirming, navigating });
  const [delegated, setDelegated] = useState(account.linksDelegated);
  const [syncedFrom, setSyncedFrom] = useState(account);
  // El árbol nuevo (revalidatePath) manda sobre el switch optimista.
  if (syncedFrom !== account) {
    setSyncedFrom(account);
    setDelegated(account.linksDelegated);
  }

  // TP-ZF3: sin rama «modo apagado» (`connectMode`): con `MP_CONNECT_MODE=off` la pestaña que monta esta card no existe.
  const actions = canManage && !support;
  const live = account.status === "ACTIVE" || account.status === "REAUTH_REQUIRED";
  const notice = mpReturn ? CLINIC_MP_RETURN_NOTICE[mpReturn] : null;

  async function onConnect() {
    // Si navegó, la página se va: el botón queda en «Conectando…» a propósito (`navigating`, sin doble clic).
    const assign = (url: string) => {
      setNavigating(true);
      window.location.assign(url);
    };
    await save.run(
      async () => {
        const err = await connectClinicAccount({ runStepUp, start: startMpConnect, assign });
        return err ? { ok: false as const, error: err } : { ok: true as const, data: null };
      },
      { key: "connect" }
    );
  }

  async function onDisconnect() {
    // CF5 FR-2 (= H-E2E2-2): confirmar ANTES de `save.run`, fuera de su transition. Adentro (la helper hace
    // `await deps.confirm` en su primera línea), el `setState` que abre el diálogo quedaba retenido por la transition
    // async, que a su vez esperaba la respuesta del diálogo: «Desconectando…» para siempre, sin diálogo.
    // Cancelar = sin feedback. Desconectar → toast (§1d); el estado nuevo llega por props.
    if (!(await confirm(CLINIC_DISCONNECT_CONFIRM))) return;
    await save.run(() => disconnectClinicAccount({ confirm: async () => true, runStepUp, disconnect: disconnectMpAccount }), {
      key: "disconnect",
      success: (d) => CLINIC_MP_COPY.disconnected(d.cancelledLinks),
    });
  }

  async function onToggleDelegation() {
    // Switch optimista (§1d): sin toast; con error vuelve atrás y se muestra.
    if (save.busy) return;
    const next = !delegated;
    setDelegated(next);
    const o = await save.run(() => setMpLinksDelegated({ target: "clinic", delegated: next }), { key: "delegation" });
    if (o.kind !== "ok") setDelegated(!next);
  }

  return (
    <Card style={{ padding: 18, display: "grid", gap: 12 }} data-clinic-mp-card="">
      <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
        <EyebrowLabel>{MP_CONNECT_COPY.clinicAccountCard}</EyebrowLabel>
        <Tag tone={STATUS_TONE[account.status]}>{MP_ACCOUNT_STATUS_LABEL[account.status]}</Tag>
        <MpAccountBadge badge={account.badge} />
      </div>

      {notice &&
        (notice.tone === "error" ? (
          <ErrorBox>{notice.text}</ErrorBox>
        ) : (
          <p role="status" style={{ margin: 0, fontSize: 13, color: "var(--success-fg)", fontWeight: 600 }}>
            {notice.text}
          </p>
        ))}

      <div style={{ fontSize: 13, color: "var(--navy-700)", lineHeight: 1.5, minWidth: 0, overflowWrap: "anywhere" }}>
        {account.nickname && live && (
          <div style={{ fontWeight: 700, color: "var(--navy-900)" }}>{account.nickname}</div>
        )}
        <div>{clinicAccountStatusLine(account)}</div>
      </div>

      {actions ? (
        <>
          {!live && <p style={{ margin: 0, fontSize: 12.5, color: "var(--navy-500)" }}>{CLINIC_MP_COPY.connectHint}</p>}
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            {account.status !== "ACTIVE" && (
              <Button
                type="button"
                size="sm"
                disabled={pending}
                busy={busyOf("connect")}
                busyText={MP_BUSY_TEXT.connect}
                onClick={() => void onConnect()}
              >
                {account.status === "REAUTH_REQUIRED" ? CLINIC_MP_COPY.reconnect : CLINIC_MP_COPY.connect}
              </Button>
            )}
            {live && (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                disabled={pending}
                busy={busyOf("disconnect")}
                busyText={MP_BUSY_TEXT.disconnect}
                onClick={() => void onDisconnect()}
              >
                {CLINIC_MP_COPY.disconnect}
              </Button>
            )}
          </div>
          {account.status === "ACTIVE" && (
            <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
              <Switch
                on={delegated}
                onChange={() => void onToggleDelegation()}
                disabled={pending}
                aria-label={CLINIC_MP_COPY.delegation}
              />
              <span style={{ fontSize: 13, color: "var(--navy-900)" }}>{CLINIC_MP_COPY.delegation}</span>
            </div>
          )}
        </>
      ) : (
        <p style={{ margin: 0, fontSize: 12.5, color: "var(--navy-500)" }}>{CLINIC_MP_COPY.ownerOnly}</p>
      )}

      {error && <ErrorBox>{error}</ErrorBox>}
    </Card>
  );
}
