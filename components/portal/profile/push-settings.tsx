"use client";

/**
 * [PP-UI-PERFIL] Ajustes › Avisos del paciente (plan §33 §5.1, D-PP-17, G2; contrato de PP-PUSH en `lib/portal-push.ts`).
 *
 * - «Avisos en este dispositivo»: activar = permiso (SOLO al tocar: pedirlo sin gesto hace que la gente lo bloquee para
 *   siempre) → `serviceWorker.ready` → `pushManager.subscribe` → `savePortalPushSubscription(sub.toJSON())`; desactivar =
 *   `deletePortalPushSubscription(endpoint)` + `unsubscribe()`. El estado del navegador se lee en un efecto (en el SSR
 *   no hay navegador: «Revisando…» y ningún botón, así el HTML no promete algo que el navegador no tiene).
 * - Sin VAPID en el server (`vapidPublicKey` null) no se ofrece: todo sale por mail.
 * - iPhone en una pestaña: Safari solo da push a la app instalada → «instalala» (la guía está en «App», más abajo).
 * - «Aviso el día del turno» (G2): `setPortalDayReminder`. Solo si algún consultorio de la cuenta lo manda
 *   (`Tenant.patientDayReminderHour`); lo decide la page.
 * - Isla chica (brief W4: push ≤ 3 kB): sin imports de la app salvo las actions, `useLightSave` y el `pushSupportState`
 *   puro; el copy vive acá.
 */
import { useEffect, useState } from "react";
import { useLightSave } from "@/hooks/use-light-save";
import { deletePortalPushSubscription, savePortalPushSubscription, setPortalDayReminder } from "@/lib/portal-push";
import { isStandalone } from "@/lib/pwa-install-core";
import { pushSupportState, type PushSubscriptionInput, type PushSupportState } from "@/lib/web-push-types";
import s from "./profile.module.css";

export const PUSH_COPY = {
  title: "Avisos en este dispositivo",
  sub: "Recordatorio el día antes, cambios en tus turnos, documentos nuevos y pagos acreditados",
  foot: "Los avisos dicen solo el consultorio, el día y la hora. Nunca el motivo, el profesional ni montos.",
  off: "Los avisos de tus turnos te llegan por email.",
  checking: "Revisando este dispositivo…",
  ios: "En iPhone los avisos llegan a la app instalada. Instalala desde «App», más abajo, y activalos ahí.",
  unsupported: "Este navegador no recibe avisos. Te avisamos por email.",
  denied: "Bloqueaste los avisos para este sitio. Para activarlos, permitilos en la configuración del navegador.",
  on: "Activos en este dispositivo.",
  ready: "Tocá «Activar» y aceptá el permiso del navegador.",
  activate: "Activar",
  activating: "Activando…",
  deactivate: "Desactivar",
  deactivating: "Desactivando…",
  dismissed: "No diste el permiso. Tocá «Activar» de nuevo cuando quieras.",
  swTimeout: "No pudimos preparar los avisos en este navegador. Recargá la página y probá de nuevo.",
  failed: "Este navegador no pudo activar los avisos. Probá de nuevo en un momento.",
  dayTitle: "Aviso el día del turno",
  daySub: "A primera hora del mismo día, además del aviso del día antes.",
} as const;

export type PortalPushUi = { message: string; canActivate: boolean; canDeactivate: boolean };

/** Puro (testeado): qué dice y qué ofrece la fila según el navegador y la suscripción. `null` = todavía no se sabe. */
export function portalPushUi(support: PushSupportState | null, subscribed: boolean | null): PortalPushUi {
  const ui = (message: string, canActivate = false, canDeactivate = false) => ({ message, canActivate, canDeactivate });
  if (support === null || (support === "granted" && subscribed === null)) return ui(PUSH_COPY.checking);
  if (support === "needs-install-ios") return ui(PUSH_COPY.ios);
  if (support === "unsupported") return ui(PUSH_COPY.unsupported);
  if (support === "denied") return ui(PUSH_COPY.denied);
  if (subscribed) return ui(PUSH_COPY.on, false, true);
  return ui(PUSH_COPY.ready, true);
}

/** La clave pública VAPID (base64url sin relleno) como bytes, para `applicationServerKey`. */
export function vapidKeyBytes(b64url: string): Uint8Array<ArrayBuffer> {
  const bin = atob((b64url + "=".repeat((4 - (b64url.length % 4)) % 4)).replace(/-/g, "+").replace(/_/g, "/"));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function readSupport(): PushSupportState {
  const nav = navigator;
  const N = typeof Notification === "undefined" ? null : Notification;
  return pushSupportState({
    userAgent: nav.userAgent,
    maxTouchPoints: nav.maxTouchPoints ?? 0,
    // La misma regla de «instalada» que la guía de MB2 (`isStandalone`): iOS da push solo a la app instalada.
    standalone: isStandalone(window),
    hasServiceWorker: "serviceWorker" in nav,
    hasPushManager: typeof PushManager !== "undefined",
    hasNotification: N !== null,
    permission: N ? N.permission : null,
  });
}

async function currentSubscription(): Promise<PushSubscription | null> {
  const reg = await navigator.serviceWorker?.getRegistration();
  return (await reg?.pushManager?.getSubscription()) ?? null;
}

/** `serviceWorker.ready` nunca resuelve si el SW no se registró: tope de 3 s. */
function ready(ms = 3000): Promise<ServiceWorkerRegistration> {
  return Promise.race([
    navigator.serviceWorker.ready,
    new Promise<never>((_, rej) => setTimeout(() => rej(new Error("timeout")), ms)),
  ]);
}

export function PushSettings({
  vapidPublicKey,
  dayReminder,
  showDayReminder,
}: {
  vapidPublicKey: string | null;
  dayReminder: boolean;
  showDayReminder: boolean;
}) {
  const save = useLightSave();
  const [support, setSupport] = useState<PushSupportState | null>(null);
  const [subscribed, setSubscribed] = useState<boolean | null>(null);
  const [day, setDay] = useState(dayReminder);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!vapidPublicKey) return;
    setSupport(readSupport());
    currentSubscription().then(
      (sub) => setSubscribed(sub !== null),
      () => setSubscribed(false)
    );
  }, [vapidPublicKey]);

  const activate = (key: string) =>
    save.run("push", async () => {
      setError(null);
      const perm = await Notification.requestPermission().catch(() => "default" as const);
      setSupport(readSupport());
      if (perm !== "granted") return setError(perm === "denied" ? null : PUSH_COPY.dismissed);
      let reg: ServiceWorkerRegistration;
      try {
        reg = await ready();
      } catch {
        return setError(PUSH_COPY.swTimeout);
      }
      let sub: PushSubscription;
      try {
        sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: vapidKeyBytes(key) });
      } catch {
        return setError(PUSH_COPY.failed);
      }
      const r = await savePortalPushSubscription(sub.toJSON() as PushSubscriptionInput);
      if (!r.ok) {
        await sub.unsubscribe().catch(() => false);
        return setError(r.error);
      }
      setSubscribed(true);
    });

  const deactivate = () =>
    save.run("push", async () => {
      setError(null);
      const sub = await currentSubscription();
      if (sub) {
        const r = await deletePortalPushSubscription(sub.endpoint);
        if (!r.ok) return setError(r.error);
        await sub.unsubscribe().catch(() => false);
      }
      setSubscribed(false);
    });

  const toggleDay = (enabled: boolean) =>
    save.run("day", async () => {
      setError(null);
      const r = await setPortalDayReminder({ enabled });
      if (r.ok) setDay(r.data.dayReminder);
      else setError(r.error);
    });

  const ui = vapidPublicKey ? portalPushUi(support, subscribed) : null;
  const pushBusy = save.isBusy("push");
  const err = error ?? save.thrown;
  return (
    <section data-push-settings="">
      <h2 className={s.boxTitle}>Avisos</h2>
      <div className={s.box}>
        <div className={s.switchRow} data-push-state={ui ? (ui.canDeactivate ? "on" : ui.canActivate ? "ready" : "info") : "off"}>
          <span className={s.switchMain}>
            <span className={s.switchTitle}>{PUSH_COPY.title}</span>
            <span className={s.switchSub}>{ui ? ui.message : PUSH_COPY.off}</span>
          </span>
          {ui?.canActivate && vapidPublicKey ? (
            <button type="button" className={`${s.btn} ${s.btnSm} ${s.tinted}`} disabled={save.busy} aria-busy={pushBusy || undefined} onClick={() => activate(vapidPublicKey)}>
              {pushBusy ? PUSH_COPY.activating : PUSH_COPY.activate}
            </button>
          ) : null}
          {ui?.canDeactivate ? (
            <button type="button" className={`${s.btn} ${s.btnSm} ${s.outline}`} disabled={save.busy} aria-busy={pushBusy || undefined} onClick={deactivate}>
              {pushBusy ? PUSH_COPY.deactivating : PUSH_COPY.deactivate}
            </button>
          ) : null}
        </div>
        {showDayReminder ? (
          <label className={s.switchRow}>
            <span className={s.switchMain}>
              <span className={s.switchTitle}>{PUSH_COPY.dayTitle}</span>
              <span className={s.switchSub}>{PUSH_COPY.daySub}</span>
            </span>
            <input type="checkbox" className={s.switch} checked={day} disabled={save.busy} onChange={(e) => toggleDay(e.target.checked)} aria-label={PUSH_COPY.dayTitle} data-day-reminder="" />
          </label>
        ) : null}
      </div>
      {err ? (
        <p className={s.errFoot} role="alert">
          {err}
        </p>
      ) : null}
      <p className={s.boxFoot}>{PUSH_COPY.sub}. {PUSH_COPY.foot}</p>
    </section>
  );
}
