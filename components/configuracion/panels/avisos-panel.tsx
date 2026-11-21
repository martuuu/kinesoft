"use client";

/**
 * CF4 PNU (plan §31.5, diseño A.6, D-CF4-5/6) — Configuración › «Avisos»: todo lo de avisos de la PERSONA en una
 * pestaña. Antes vivía en «Mi agenda › Avisos» y solo lo veía quien atiende; desde CF4 hay avisos que le llegan al
 * Titular que no atiende («Paciente nuevo»), así que la pestaña es propia (gate del loader: quien atiende, Titular y
 * co-titular; nunca la Secretaria ni el soporte).
 *
 * Tres tarjetas, en este orden:
 *   1. «Dispositivos»: «Este dispositivo» y la lista (`PushDeviceCard`, movida tal cual desde «Mi agenda»): sin un
 *      dispositivo activo no llega ningún aviso, por eso va primero.
 *   2. «Avisos en tus dispositivos»: los eventos que le aplican (`data.events`), uno por switch. Se guardan al tocar
 *      (`updateNotificationPrefs`, una clave por patch) y optimistas con vuelta atrás. Sin VAPID en el server no se
 *      muestran: serían switches sin efecto (misma regla que el push de «Turnos online» en CF2).
 *   3. «Turnos online» (solo quien atiende): mail y notificación del turnero, la MISMA action de CF2
 *      (`setOwnBookingNotifications`, columnas del profesional en este consultorio).
 * Pie (A.6): los avisos no muestran el nombre del paciente (D-CF2-11: se ven en la pantalla bloqueada). Solo con VAPID
 * (ZF2/ZB-2): sin push no llega ningún aviso al dispositivo y el pie no describe nada.
 *
 * Consultorio en modo lectura: se ve todo y los switches quedan deshabilitados (las actions lo rechazan igual con
 * `writableError`). «Este dispositivo» sigue activo: registrar un dispositivo no escribe datos del consultorio.
 *
 * GA SET-1D2 (C-SET3, D-SET-11): la pestaña la gana también quien opera la agenda de todos (Secretaría, Admin) por los
 * avisos de la sala de espera, que monta el cliente al lado (`GeneralPanel view="sala"`). Para ellos el loader manda
 * `events: []` sin leer nada: sin eventos no hay nada que avisar al dispositivo, así que «Dispositivos», «Instalar la
 * app», «Avisos en tus dispositivos» y el pie no se pintan. Quien no atiende los ve solo con push en el server. Hoy
 * `events` nunca llega vacío y quien no atiende entra solo con VAPID: para los que ya veían la pestaña, nada cambia.
 */
import { useCallback, useEffect, useId, useState } from "react";
import { useSaveAction } from "@/hooks/use-save-action";
import { Card } from "@/components/ui/card";
import { EyebrowLabel } from "@/components/ui/eyebrow";
import { Switch } from "@/components/ui/switch";
import { updateNotificationPrefs } from "@/lib/preferences";
import { setOwnBookingNotifications } from "@/lib/practitioner-self-settings";
import type { ConfiguracionAvisosData } from "@/lib/configuracion-page-loader";
import type { NotificationPrefs, PushEventKey } from "@/lib/notification-prefs";
import { PushDeviceCard } from "./push-device-card";
// MB2-CFG (handoff MB2-PWA → CFG, C-MB2-INSTALL): import estático a propósito. Este panel ya es un chunk diferido de
// `/configuracion` (`next/dynamic` en configuracion-client), así que `InstallEntry` no entra al first load (E10).
import { InstallEntry } from "@/components/layout/install-entry";
import { MI_AGENDA_COPY } from "./mi-agenda-logic";
import { AVISOS_COPY as COPY, applyAvisosToggle, avisosEventRows, avisosTogglePatch } from "./avisos-logic";
import { ErrorBox } from "../controls";

const intro: React.CSSProperties = { fontSize: 13, color: "var(--navy-500)", margin: "6px 0 0", lineHeight: 1.45, maxWidth: 640 };
const hintStyle: React.CSSProperties = { fontSize: 11.5, color: "var(--navy-500)", lineHeight: 1.4 };
const rowLabel: React.CSSProperties = { fontSize: 13, fontWeight: 600, color: "var(--navy-900)" };
/** ZB-11 (como en «Mi agenda»): el `<label>` envuelve el switch y el texto, así un clic en el texto lo cambia. */
const switchRow = (disabled: boolean): React.CSSProperties => ({
  display: "flex",
  alignItems: "center",
  gap: 10,
  cursor: disabled ? "default" : "pointer",
});

function Section({ id, title, introText, children }: { id: string; title: string; introText?: string; children: React.ReactNode }) {
  return (
    <Card style={{ padding: 20, display: "grid", gap: 14, minWidth: 0 }} data-avisos-section={id}>
      <div>
        <EyebrowLabel as="h2">{title}</EyebrowLabel>
        {introText && <p style={intro}>{introText}</p>}
      </div>
      {children}
    </Card>
  );
}

function SwitchRow({
  label,
  hint,
  on,
  disabled,
  onToggle,
  eventKey,
}: {
  label: string;
  hint: string;
  on: boolean;
  disabled: boolean;
  onToggle: () => void;
  eventKey?: string;
}) {
  const hintId = useId();
  return (
    <div style={{ display: "grid", gap: 4 }} data-avisos-event={eventKey}>
      <label style={switchRow(disabled)}>
        <Switch on={on} onChange={onToggle} disabled={disabled} aria-label={label} aria-describedby={hintId} />
        <span style={rowLabel}>{label}</span>
      </label>
      <div id={hintId} style={hintStyle}>
        {hint}
      </div>
    </div>
  );
}

/** GA SET-1D2: ¿hay avisos al dispositivo para esta persona? (eventos que le aplican y, si no atiende, push en el server). */
export function avisosShowsPush(data: Pick<ConfiguracionAvisosData, "events" | "onlineBooking" | "pushConfigured">): boolean {
  const attends = data.onlineBooking !== null;
  return data.events.length > 0 && (attends || data.pushConfigured);
}

export function AvisosPanel({ data, readOnly = false }: { data: ConfiguracionAvisosData; readOnly?: boolean }) {
  const online = useOnlineBookingPrefs(data.onlineBooking, readOnly);
  const showsPush = avisosShowsPush(data);
  return (
    <div style={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr)", gap: 14 }} data-avisos-push={showsPush ? "on" : "off"}>
      {showsPush && (
      <Section id="dispositivos" title={COPY.devicesSection} introText={COPY.intro}>
        <PushDeviceCard
          vapidPublicKey={data.vapidPublicKey}
          // CF2: activar un dispositivo con la notificación de turnos online apagada no avisaría nunca: se prende sola
          // (un toque, no dos). Los 4 eventos arrancan prendidos (NULL = todo prendido, D-CF4-1).
          onActivated={online.ensurePushOn}
        />
      </Section>
      )}

      {/* MB2-CFG: «Instalar la app» (C-MB2-INSTALL). Pegada a «Dispositivos»: en iPhone los avisos llegan solo con la
          app instalada, y el toast de «Ahora no» de la guía (≥ 768) manda acá («la guía está en «Avisos» de
          Configuración»). Trae su propia tarjeta (`.k-sheet-group`) y no pinta nada en la app ya instalada. */}
      {showsPush && <InstallEntry variant="settings" />}

      {showsPush && data.pushConfigured && (
        <Section id="eventos" title={COPY.eventsTitle} introText={COPY.eventsIntro}>
          <EventSwitches data={data} readOnly={readOnly} />
        </Section>
      )}

      {data.onlineBooking && online.prefs && (
        <Section id="turnos-online" title={COPY.onlineTitle} introText={COPY.onlineIntro}>
          <SwitchRow
            label={MI_AGENDA_COPY.emailLabel}
            hint={MI_AGENDA_COPY.emailHint}
            on={online.prefs.email}
            disabled={readOnly || online.pending}
            onToggle={() => online.prefs && online.write({ ...online.prefs, email: !online.prefs.email })}
          />
          {data.pushConfigured && (
            <SwitchRow
              label={MI_AGENDA_COPY.pushLabel}
              hint={COPY.onlinePushHint}
              on={online.prefs.push}
              disabled={readOnly || online.pending}
              onToggle={() => online.prefs && online.write({ ...online.prefs, push: !online.prefs.push })}
            />
          )}
          {online.error && <ErrorBox>{online.error}</ErrorBox>}
        </Section>
      )}

      {showsPush && data.pushConfigured && (
        <p data-avisos-footer="" style={{ ...hintStyle, fontSize: 12.5, margin: "0 4px" }}>
          {COPY.footer}
        </p>
      )}
    </div>
  );
}

/** Los eventos de push: optimista por toque, con vuelta atrás SOLO de la clave que falló. */
function EventSwitches({ data, readOnly }: { data: ConfiguracionAvisosData; readOnly: boolean }) {
  const [prefs, setPrefs] = useState<NotificationPrefs>(data.prefs);
  // CF5-V (§32, §1d): toggles optimistas → sin toast de éxito; solo el error (inline) y la vuelta atrás de la clave
  // que falló. Pasa por `useSaveAction` (un throw no llega al error boundary; un segundo toque en vuelo no sale).
  // Re-render: (d) lo que devuelve el server reemplaza las prefs; (b) árbol nuevo del server (otra pestaña, refresh).
  const save = useSaveAction({ errorTo: "inline" });
  const pending = save.busy;
  const error = save.error;
  useEffect(() => setPrefs(data.prefs), [data.prefs]);

  const toggle = async (key: PushEventKey) => {
    if (save.busy) return;
    const next = !prefs.push[key];
    setPrefs((p) => applyAvisosToggle(p, key, next));
    const out = await save.run(() => updateNotificationPrefs(avisosTogglePatch(key, next)), { key: `event:${key}` });
    if (out.kind === "ok") setPrefs(out.data);
    else if (out.kind === "rejected" || out.kind === "thrown") setPrefs((p) => applyAvisosToggle(p, key, !next));
  };

  return (
    <div style={{ display: "grid", gap: 14 }}>
      {avisosEventRows(data, prefs).map((row) => (
        <SwitchRow
          key={row.key}
          eventKey={row.key}
          label={row.label}
          hint={row.hint}
          on={row.on}
          disabled={readOnly || pending}
          onToggle={() => void toggle(row.key)}
        />
      ))}
      {error && <ErrorBox>{error}</ErrorBox>}
    </div>
  );
}

type OnlinePrefs = { email: boolean; push: boolean };

/** Mail y push de «Turnos online» (CF2, `setOwnBookingNotifications`). Movido desde «Mi agenda» sin cambios de regla. */
function useOnlineBookingPrefs(initial: OnlinePrefs | null, readOnly: boolean) {
  const [prefs, setPrefs] = useState<OnlinePrefs | null>(initial);
  // CF5-V: mismo trato que los eventos (toggle optimista: solo error inline + vuelta atrás).
  const save = useSaveAction({ errorTo: "inline" });
  const { run } = save;
  const pending = save.busy;
  const error = save.error;
  const email = initial?.email;
  const push = initial?.push;
  useEffect(() => {
    setPrefs(email === undefined || push === undefined ? null : { email, push });
  }, [email, push]);

  const write = useCallback(
    async (next: OnlinePrefs) => {
      const prev = prefs;
      setPrefs(next);
      const out = await run(() => setOwnBookingNotifications(next), { key: "online" });
      if (out.kind === "rejected" || out.kind === "thrown" || out.kind === "skipped") setPrefs(prev);
    },
    [prefs, run]
  );

  const ensurePushOn = useCallback(() => {
    if (prefs && !prefs.push && !readOnly) void write({ ...prefs, push: true });
  }, [prefs, readOnly, write]);

  return { prefs, error, pending, write, ensurePushOn };
}
