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
 */
import { useCallback, useEffect, useId, useState, useTransition } from "react";
import { Card } from "@/components/ui/card";
import { EyebrowLabel } from "@/components/ui/eyebrow";
import { Switch } from "@/components/ui/switch";
import { updateNotificationPrefs } from "@/lib/preferences";
import { setOwnBookingNotifications } from "@/lib/practitioner-self-settings";
import type { ConfiguracionAvisosData } from "@/lib/configuracion-page-loader";
import type { NotificationPrefs, PushEventKey } from "@/lib/notification-prefs";
import { PushDeviceCard } from "./push-device-card";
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

export function AvisosPanel({ data, readOnly = false }: { data: ConfiguracionAvisosData; readOnly?: boolean }) {
  const online = useOnlineBookingPrefs(data.onlineBooking, readOnly);
  return (
    <div style={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr)", gap: 14 }}>
      <Section id="dispositivos" title={COPY.devicesSection} introText={COPY.intro}>
        <PushDeviceCard
          vapidPublicKey={data.vapidPublicKey}
          // CF2: activar un dispositivo con la notificación de turnos online apagada no avisaría nunca: se prende sola
          // (un toque, no dos). Los 4 eventos arrancan prendidos (NULL = todo prendido, D-CF4-1).
          onActivated={online.ensurePushOn}
        />
      </Section>

      {data.pushConfigured && data.events.length > 0 && (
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

      {data.pushConfigured && (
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
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  // Árbol nuevo del server (otra pestaña, refresh): manda el server.
  useEffect(() => setPrefs(data.prefs), [data.prefs]);

  const toggle = (key: PushEventKey) => {
    const next = !prefs.push[key];
    setPrefs((p) => applyAvisosToggle(p, key, next));
    setError(null);
    start(async () => {
      try {
        const r = await updateNotificationPrefs(avisosTogglePatch(key, next));
        if (!r.ok) {
          setPrefs((p) => applyAvisosToggle(p, key, !next));
          setError(r.error);
          return;
        }
        setPrefs(r.data);
      } catch {
        setPrefs((p) => applyAvisosToggle(p, key, !next));
        setError(COPY.network);
      }
    });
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
          onToggle={() => toggle(row.key)}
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
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const email = initial?.email;
  const push = initial?.push;
  useEffect(() => {
    setPrefs(email === undefined || push === undefined ? null : { email, push });
  }, [email, push]);

  const write = useCallback(
    (next: OnlinePrefs) => {
      const prev = prefs;
      setPrefs(next);
      setError(null);
      start(async () => {
        try {
          const r = await setOwnBookingNotifications(next);
          if (!r.ok) {
            setPrefs(prev);
            setError(r.error);
          }
        } catch {
          setPrefs(prev);
          setError(COPY.network);
        }
      });
    },
    [prefs]
  );

  const ensurePushOn = useCallback(() => {
    if (prefs && !prefs.push && !readOnly) write({ ...prefs, push: true });
  }, [prefs, readOnly, write]);

  return { prefs, error, pending, write, ensurePushOn };
}
