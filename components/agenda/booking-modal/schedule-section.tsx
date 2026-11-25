"use client";

/**
 * Fecha/hora + duración del turno nuevo, el slot picker (B5.2) y el aviso en
 * vivo del instante elegido.
 *
 * La entrada manual de fecha/hora SE QUEDA aunque haya picker: el staff carga
 * fuera de grilla (sobreturno, retroactivo, un hueco de 10' entre franjas) y
 * `createBooking` decide con sus `allowOutOfHours`/`allowBlocked`.
 *
 * El formulario sigue leyendo `scheduledFor` de FormData ("YYYY-MM-DDTHH:mm"
 * de pared AR; `submit` lo pasa por `localToARIso`): ahora el control es
 * controlado acá adentro y el valor viaja en un `<input type="hidden">`.
 * La duración es controlada por `index.tsx` (elegir un servicio copia su
 * `durationMin`).
 *
 * Props (B5.2, para que B5.1 las cablee en `index.tsx`; todas opcionales,
 * sin ellas se comporta como antes):
 *   • `slotPicker?: React.ReactNode` — el `<SlotPicker …/>` ya armado; se
 *     muestra arriba de la entrada manual.
 *   • `value?: string | null` — ISO elegido afuera (el `onChange` del
 *     SlotPicker, o "Usar próximo libre"). Cuando cambia, la entrada manual
 *     se mueve a ese instante. null/undefined = no la toca.
 *   • `onInstantChange?: (iso: string | null) => void` — el staff editó la
 *     fecha/hora a mano: ISO con offset AR, o null si quedó incompleta. Sirve
 *     para pasarle `value` al SlotPicker y mover su `dayKey`.
 *   • `classify?: { practitionerId, serviceId, patientId?, locationId?,
 *     excludeBookingId? }` — con profesional y servicio, la sección calcula
 *     ADENTRO el estado en vivo con `classifyBookingInstant` (debounce +
 *     secuencia) y lo muestra con el copy de `INSTANT_CLASS_LABEL`: Libre /
 *     Sobreturno 2/1 / Fuera de horario / Bloqueado: motivo / Paciente
 *     superpuesto / Duplicado. Sin `classify` (o con "any" sin resolver) no
 *     muestra nada. Se eligió calcularlo adentro (y no recibir un
 *     `instantStatus`) para que index no repita debounce/secuencia.
 *     SR-U5c: `classify.roomId` = la sala del select (undefined = según el
 *     horario: el server chequea la de la franja y la devuelve en
 *     `defaultRoomId`; null = "Sin sala": no se chequea). Si la sala está
 *     ocupada o bloqueada (`roomBusy`) se suma una línea al aviso.
 *   • CF-U2 (§28 decisión 3, «la carga manual de la hora exacta ya existe y
 *     hay que hacerla más visible»): con selector, un botón «¿Otro horario?
 *     Cargalo a mano» lleva el foco a la HORA de la entrada manual (la fecha
 *     casi siempre ya es la del día que se mira) y la resalta con un rótulo
 *     «Fecha y hora exacta» + ayuda. Estado puro en `manualEntryReducer`.
 *   • GA WA2 · BK-U1 (diseño `wip-20/ga-wa2-design.md` §C, D-BK-1): `gate` (`scheduleGate`) ordena el bloque como
 *     pidió Martin el 24-nov («lo de abajo depende de lo de arriba»). `needService` = plegado «Fecha y hora · Se
 *     habilita al elegir el servicio», sin Duración ni aviso en vivo (desde una celda, «Horario de la celda: …. Elegí
 *     el servicio para confirmarlo»). Con servicio: días → horas (el `slotPicker`) → Duración, y la hora manual PLEGADA
 *     detrás de «¿Otro horario? Cargalo a mano» (`manualEntryView.collapsed`): antes estaba siempre a la vista,
 *     `required` y precargada antes del servicio, así que el formulario pedía la hora primero. Plegada muestra
 *     «Elegido: lun 05/10 · 09:00» y el aviso en vivo. Sin `gate` = `slots` (el comportamiento de antes).
 *     El `<input type="hidden" name="scheduledFor">` sale SIEMPRE: el submit y el dirty-guard lo leen.
 *   • `onInstantStatus?: (c: InstantCheck | null) => void` — el último
 *     resultado, por si index quiere usarlo (p. ej. preparar el prompt de
 *     bloqueado/fuera de horario). Es un aviso: la decisión final es del
 *     server al crear.
 */
import { useEffect, useId, useReducer, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { FormField } from "@/components/ui/form-field";
import styles from "./booking-modal.module.css";
import { classifyBookingInstant } from "@/lib/availability-actions";
import type { InstantCheck } from "@/lib/availability-actions-types";
import { isoToARLocalInput, localToARIso } from "@/lib/datetime-ar";
import { cellPendingLine, pickedLine, roomBusyLiveLine, SCHEDULE_NEEDS_SERVICE_COPY, type ScheduleGate } from "@/lib/booking-modal-state";
import {
  MANUAL_ENTRY_INITIAL,
  SLOT_QUERY_DEBOUNCE_MS,
  createSequencer,
  instantStatusView,
  intervalCapLiveNotice,
  manualEntryReducer,
  manualEntryView,
  sanitizeDuration,
  type InstantTone,
} from "@/lib/slot-picker-state";

export type ScheduleClassifyContext = {
  practitionerId: string | null;
  serviceId: string | null;
  patientId?: string | null;
  locationId?: string | null;
  /** Edición: el turno que se mueve no cuenta contra sí mismo. */
  excludeBookingId?: string | null;
  /**
   * SR: sala a chequear. undefined = según el horario (NO viaja: el server usa
   * la de la franja); null = "Sin sala" (no chequea ocupación); un id = esa.
   */
  roomId?: string | null;
  /**
   * T3e-2u1 (C-AS3): nombre del profesional para el aviso informativo del 2.º
   * turno del intervalo («Ya hay 1 turno de Ana a las 10:00.»). Solo copy: no
   * entra en la clave de la consulta. Sin nombre no se muestra el aviso (el
   * server igual lo manda en el toast al crear).
   */
  practitionerName?: string | null;
};

const LOCAL_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/;

/** "YYYY-MM-DDTHH:mm" completo → ISO con offset AR; si no, null. */
function localToIsoOrNull(local: string): string | null {
  if (!LOCAL_RE.test(local)) return null;
  const iso = localToARIso(local);
  return Number.isNaN(Date.parse(iso)) ? null : iso;
}

type LiveState =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "ok"; check: InstantCheck }
  | { status: "error" };

export function ScheduleSection({
  defaultISO,
  durationMin,
  onDurationMinChange,
  slotPicker,
  value,
  onInstantChange,
  classify,
  onInstantStatus,
  gate = "slots",
}: {
  /** Instante inicial (ISO) que viene de la celda clickeada en la agenda. */
  defaultISO?: string;
  durationMin: number;
  /** Recibe el valor ya acotado a 15–240 (45 si el input queda vacío). */
  onDurationMinChange: (min: number) => void;
  slotPicker?: React.ReactNode;
  value?: string | null;
  onInstantChange?: (iso: string | null) => void;
  classify?: ScheduleClassifyContext | null;
  onInstantStatus?: (c: InstantCheck | null) => void;
  /** GA WA2 (BK-U1): qué muestra el bloque (`scheduleGate`). Sin él, `slots`. */
  gate?: ScheduleGate;
}) {
  const [local, setLocal] = useState(() => (defaultISO ? isoToARLocalInput(defaultISO) : ""));
  const localRef = useRef(local);
  localRef.current = local;
  const [manual, dispatchManual] = useReducer(manualEntryReducer, MANUAL_ENTRY_INITIAL);
  // GA WA2 · ZF2 (ZB-7): con el par inválido y el selector «cualquiera» no se invita a cargar a mano (no se puede guardar).
  const manualView = manualEntryView(manual, !!slotPicker, { allowManual: gate !== "notOffered" });
  const manualId = useId();
  const manualRef = useRef<HTMLDivElement>(null);

  // Elegido afuera (picker) → mover la entrada manual. Si ya apunta al mismo
  // instante no se toca (evita pisar segundos/minutos fuera de la grilla de 5').
  // CF-U2: solo un cambio que vino de AFUERA (un chip, «Usar») apaga el modo
  // manual; el eco del propio `onInstantChange` llega con el mismo instante y no.
  useEffect(() => {
    if (!value) return;
    const t = Date.parse(value);
    if (Number.isNaN(t)) return;
    const curIso = localToIsoOrNull(localRef.current);
    if (curIso && Date.parse(curIso) === t) return;
    setLocal(isoToARLocalInput(value));
    dispatchManual({ type: "picked" });
  }, [value]);

  // CF-U2: foco en la hora (select «Hora» del `DateTime24Picker`); si no está
  // (otro control), el primer campo. `FormField` no expone un ref del picker,
  // por eso se busca dentro del contenedor.
  useEffect(() => {
    if (manual.focusNonce === 0) return;
    const root = manualRef.current;
    const el =
      root?.querySelector<HTMLElement>('select[aria-label="Hora"]') ?? root?.querySelector<HTMLElement>("input, select");
    el?.focus();
    root?.scrollIntoView?.({ block: "nearest" });
  }, [manual.focusNonce]);

  const onManual = (v: string) => {
    setLocal(v);
    dispatchManual({ type: "edit" });
    onInstantChange?.(localToIsoOrNull(v));
  };

  // ── Aviso en vivo ──────────────────────────────────────────────────────────
  const iso = localToIsoOrNull(local);
  const pid = classify?.practitionerId && classify.practitionerId !== "any" ? classify.practitionerId : null;
  const sid = classify?.serviceId ?? null;
  const dur = sanitizeDuration(durationMin);
  // Sala en la clave: "" = según el horario (no viaja), "-" = Sin sala, o el id.
  const roomId = classify?.roomId;
  const roomKey = roomId === undefined ? "" : roomId === null ? "-" : roomId;
  const key = pid && sid && iso
    ? [pid, sid, iso, dur ?? "", classify?.patientId ?? "", classify?.locationId ?? "", classify?.excludeBookingId ?? "", roomKey].join("|")
    : null;

  const [live, setLive] = useState<LiveState>({ status: "idle" });
  const seq = useRef(createSequencer());
  const reqRef = useRef<Parameters<typeof classifyBookingInstant>[0] | null>(null);
  reqRef.current =
    pid && sid && iso
      ? {
          practitionerId: pid,
          serviceId: sid,
          scheduledFor: iso,
          durationMin: dur,
          patientId: classify?.patientId ?? null,
          locationId: classify?.locationId ?? null,
          excludeBookingId: classify?.excludeBookingId ?? null,
          // Ausente = según el horario (contrato `ClassifyInstantQuery.roomId`).
          ...(roomId !== undefined ? { roomId } : {}),
        }
      : null;
  const statusCb = useRef(onInstantStatus);
  statusCb.current = onInstantStatus;

  useEffect(() => {
    const req = reqRef.current;
    if (!key || !req) {
      seq.current.cancel();
      setLive({ status: "idle" });
      statusCb.current?.(null);
      return;
    }
    const s = seq.current;
    const n = s.next();
    setLive({ status: "loading" });
    const t = setTimeout(() => {
      classifyBookingInstant(req)
        .then((res) => {
          if (!s.isCurrent(n)) return;
          if (res.ok) {
            setLive({ status: "ok", check: res.data });
            statusCb.current?.(res.data);
          } else {
            setLive({ status: "error" });
            statusCb.current?.(null);
          }
        })
        .catch(() => {
          if (!s.isCurrent(n)) return;
          setLive({ status: "error" });
          statusCb.current?.(null);
        });
    }, SLOT_QUERY_DEBOUNCE_MS);
    return () => {
      clearTimeout(t);
      s.cancel();
    };
  }, [key]);

  // El hidden viaja siempre (submit y dirty-guard), aunque el bloque esté plegado.
  const hidden = <input type="hidden" name="scheduledFor" value={local} />;

  if (gate === "needService") {
    return (
      <div data-schedule-gate="needService" style={{ display: "grid", gap: 4 }}>
        <div style={{ fontSize: 12 }}>
          <span style={{ fontWeight: 600, color: "var(--navy-500)" }}>{SCHEDULE_NEEDS_SERVICE_COPY.title}</span>
          <span style={{ color: "var(--navy-400)" }}> · {SCHEDULE_NEEDS_SERVICE_COPY.hint}</span>
        </div>
        {iso && <div style={{ fontSize: 12, color: "var(--navy-500)" }}>{cellPendingLine(iso)}</div>}
        {hidden}
      </div>
    );
  }
  // Par inválido sin nadie que atienda el servicio: no hay horarios que ofrecer (la tarjeta de arriba lo explica y el
  // guardado lo frena con `scheduleSubmitError`); no se invita a cargar una hora que igual no se puede guardar.
  if (gate === "notOffered" && !slotPicker) return <div data-schedule-gate="notOffered">{hidden}</div>;

  const duration = (
    <FormField
      label="Duración"
      tooltip="En minutos"
      name="durationMin"
      type="number"
      min={15}
      max={240}
      value={durationMin}
      onChange={(v) => onDurationMinChange(Math.max(15, Math.min(240, Number(v) || 45)))}
    />
  );

  return (
    <div data-schedule-gate={gate} style={{ display: "grid", gap: 8 }}>
      {slotPicker}
      <div
        className={styles.scheduleRow}
        id={manualId}
        ref={manualRef}
        data-manual={manualView.highlighted || undefined}
        style={
          manualView.highlighted
            ? { outline: "2px solid var(--sky-300)", outlineOffset: 4, borderRadius: "var(--r-sm)" }
            : undefined
        }
      >
        {manualView.collapsed ? (
          // D-BK-1: plegada, el horario elegido en la lista (o el de la celda) se lee en una línea.
          // GA WA2 · ZF3 (ZG-3): «¿Otro horario? Cargalo a mano» va en ESTA celda, a la par de la Duración. Antes iba en
          // su propio renglón arriba y, sin horario elegido, la celda quedaba vacía: «Duración ?» flotaba sola a la
          // derecha, un renglón más abajo que el botón, como un rótulo sin su campo.
          // Orden de D-BK-1 (GA-BK-U4): el botón, «Elegido: …» y la Duración.
          <div data-manual-collapsed="" style={{ alignSelf: "end", display: "grid", gap: 4, justifyItems: "start", minWidth: 0, paddingBottom: 10 }}>
            {manualView.cta ? (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                aria-controls={manualId}
                aria-expanded={!manualView.collapsed}
                data-manual-cta=""
                onClick={() => dispatchManual({ type: "open" })}
              >
                {manualView.cta}
              </Button>
            ) : null}
            {iso ? (
              <div style={{ fontSize: 13, fontWeight: 600, color: "var(--navy-900)" }}>{pickedLine(iso)}</div>
            ) : null}
          </div>
        ) : (
          /* Controlado: FormField no emite el hidden en ese modo, va abajo. */
          <FormField
            label={manualView.label}
            hint={manualView.hint ?? undefined}
            type="datetime-local"
            required
            value={local}
            onChange={onManual}
          />
        )}
        {hidden}
        {duration}
      </div>
      {classify && <InstantStatusLine live={live} iso={iso} practitionerName={classify.practitionerName ?? null} />}
    </div>
  );
}

const TONE_STYLE: Record<InstantTone, React.CSSProperties> = {
  // C-PF5.2: tokens de estado (AA) en vez del lima/rojo sueltos.
  ok: { background: "var(--success-bg)", color: "var(--success-fg)" },
  warn: { background: "var(--warn-bg)", color: "var(--warn-fg)" },
  danger: { background: "var(--danger-bg)", color: "var(--danger-fg)" },
};

function InstantStatusLine({
  live,
  iso,
  practitionerName,
}: {
  live: LiveState;
  iso: string | null;
  practitionerName: string | null;
}) {
  return (
    <div role="status" aria-live="polite" style={{ minHeight: 0 }}>
      {live.status === "loading" && (
        <span style={{ fontSize: 12, color: "var(--navy-300)" }}>Comprobando el horario…</span>
      )}
      {live.status === "error" && (
        <span style={{ fontSize: 12, color: "var(--navy-300)" }}>
          No pudimos comprobar el horario. Igual podés guardar: se valida al crear.
        </span>
      )}
      {live.status === "ok" && <InstantStatusBox check={live.check} iso={iso} practitionerName={practitionerName} />}
    </div>
  );
}

export function InstantStatusBox({
  check,
  iso,
  practitionerName,
}: {
  check: InstantCheck;
  iso?: string | null;
  practitionerName?: string | null;
}) {
  const view = instantStatusView(check, { practitionerName });
  // T3 (decisión 6, «el 2.º avisa»): informativo, NO cambia el tono (un
  // «Libre» sigue verde: no hay nada que confirmar).
  const capNotice = iso && practitionerName ? intervalCapLiveNotice(check, iso, practitionerName) : null;
  // SR-U5c: sala llena o bloqueada. Solo aviso (se puede agendar igual), así
  // que un "Libre" del profesional pasa a tono de aviso; nunca a "danger".
  const roomLine = roomBusyLiveLine(check.roomBusy);
  const tone: InstantTone = roomLine && view.tone === "ok" ? "warn" : view.tone;
  return (
    <div style={{ ...TONE_STYLE[tone], borderRadius: 8, padding: "6px 8px", fontSize: 12, lineHeight: 1.4 }}>
      <div style={{ fontWeight: 700 }}>{view.title}</div>
      {view.details.map((d) => (
        <div key={d}>{d}</div>
      ))}
      {roomLine && <div>{roomLine}</div>}
      {capNotice && <div>{capNotice}</div>}
    </div>
  );
}
