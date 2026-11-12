"use client";

/**
 * [PP-UI-CLI] «Cambiar día y horario» (prototipo `consultorio.html#reprogramar` → `#reprogramar-ok` → `#reprogramar-listo`;
 * C-PP-M3, D-PP-5, R3, R9).
 *
 * Tres pasos en la misma URL (estado local, sin JS de router): elegir día y horario → confirmar (Antes / Ahora, la seña
 * sigue con el turno) → listo. La grilla es la MISMA que acepta la escritura (`listPortalRescheduleSlots` de MGA: mismo
 * profesional y servicio, sin el propio turno, con su duración), así lo ofrecido es lo aceptado. La primera ventana
 * (5 días hábiles, TP-1) llega del server con la page; «Siguientes» / «Anteriores» la piden con la action (rate limit
 * `pub:slots:<ip>`, el del turnero).
 *
 * Reusable por la gestión del invitado (UI-RSC): todo entra por props (`scope`, links); nada lee la URL.
 *
 * Errores (copy de K-SELF, `SELF_SERVICE_COPY.errors`): `slotTaken` → vuelve a elegir con la ventana recargada; `stale`
 * → recarga el detalle (el turno cambió); `windowClosed` / `limitReached` / `rescheduledLate` / `notAllowed` → el error y
 * «Volver al turno». Fechas con el `now` del server (`nowIso`): «Hoy» / «Mañana» no cambian al hidratar.
 */
import Link from "next/link";
import { useEffect, useMemo, useRef, useState, type ReactNode, type Ref } from "react";
import { useRouter } from "next/navigation";
import { useLightSave } from "@/hooks/use-light-save";
import { AR_OFFSET } from "@/lib/datetime-ar";
import { listPortalRescheduleSlots, reschedulePortalBookingAction } from "@/lib/portal-booking-manage";
import type { PortalManageScope } from "@/lib/portal-bookings-internal";
import { RESCHEDULE_NOT_ALLOWED_COPY, SELF_SERVICE_COPY, paidTravelsNote, rescheduleDoneLead, rescheduleRemainingHint } from "@/lib/portal-self-service-copy";
import type { PublicSlot, PublicSlotWindow, PublicWindowDay } from "@/lib/public-booking-types";
import { arParts, arTime, bookingDayLabel, bookingFullDay, bookingShortDay, bookingWhenLabel, MONTHS, slotPeriod, WEEKDAYS_SHORT } from "./clinic-format";
import { IconCalendarPlus, IconCheck, IconInfo } from "./icons";
import { ChevronRight } from "@/components/portal/ui/icons";
import s from "./clinic.module.css";

export const RESCHEDULE_UI_COPY = {
  next: "Días siguientes",
  prev: "Días anteriores",
  loading: "Buscando horarios…",
  confirming: "Cambiando…",
  free: (n: number) => (n === 1 ? "1 libre" : `${n} libres`),
  skipped: "Los primeros días no tenían horarios libres: te mostramos los siguientes.",
  backToBooking: "Volver al turno",
  monthOf: (m: number) => MONTHS[m]!.charAt(0).toLocaleUpperCase("es-AR") + MONTHS[m]!.slice(1),
} as const;

export type RescheduleFlowProps = {
  scope: PortalManageScope;
  bookingId: string;
  currentIso: string;
  serviceName: string;
  durationMin: number;
  practitionerName: string;
  /** «Sede Gorriti · Gorriti 4870» o null. */
  placeLabel: string | null;
  paidOnlineCents: number;
  remaining: number;
  initialWindow: PublicSlotWindow;
  /** Reloj del server al pintar (los rótulos «Hoy»/«Mañana» tienen que coincidir con el HTML). */
  nowIso: string;
  /**
   * `listLabel`: rótulo del link `list` en «Listo» (H-RSC-UI-3: el invitado no tiene «Mis turnos», vuelve a SU turno).
   * Llega por props desde la page (server) y no del copy del cliente: así no suma bytes al bundle del portal, que en
   * `turnos/[id]/reprogramar` está en el techo (125 kB).
   */
  links: { detail: string; list: string; calendar: string; listLabel?: string };
  guest?: boolean;
};

/** Mediodía AR de un día `YYYY-MM-DD`: un instante seguro para sacarle el día de la semana (AR no tiene horario de verano). */
const noonOf = (date: string) => new Date(`${date}T12:00:00${AR_OFFSET}`);

type Step = { kind: "pick" } | { kind: "confirm"; slot: PublicSlot } | { kind: "done"; iso: string };

export function RescheduleFlow(p: RescheduleFlowProps) {
  const router = useRouter();
  const save = useLightSave();
  const now = useMemo(() => new Date(p.nowIso), [p.nowIso]);
  const [windows, setWindows] = useState<{ from: string | null; w: PublicSlotWindow }[]>([{ from: null, w: p.initialWindow }]);
  const win = windows[windows.length - 1]!.w;
  const firstOpen = (w: PublicSlotWindow) => w.days.find((d) => d.status === "open")?.date ?? null;
  const [day, setDay] = useState<string | null>(() => firstOpen(p.initialWindow));
  const [slotIso, setSlotIso] = useState<string | null>(null);
  const [step, setStep] = useState<Step>({ kind: "pick" });
  const [error, setError] = useState<{ text: string; terminal: boolean } | null>(null);
  const [remaining, setRemaining] = useState(p.remaining);
  const heading = useRef<HTMLHeadingElement>(null);

  // Cambio de paso: el foco va al título del paso (el lector de pantalla anuncia dónde está).
  useEffect(() => {
    if (step.kind !== "pick") heading.current?.focus();
  }, [step.kind]);

  const selectedDay: PublicWindowDay | null = win.days.find((d) => d.date === day) ?? null;
  const slot = selectedDay?.slots.find((x) => x.iso === slotIso) ?? null;

  const loadWindow = (from: string | null, push: boolean) =>
    save.run("window", async () => {
      const r = await listPortalRescheduleSlots({ scope: p.scope, bookingId: p.bookingId, ...(from ? { from } : {}) });
      if (!r.ok) return setError({ text: r.error, terminal: r.code === "notAllowed" });
      if (r.data.kind !== "window") return setError({ text: RESCHEDULE_NOT_ALLOWED_COPY, terminal: true });
      const w = r.data.window;
      setRemaining(r.data.remaining);
      setWindows((ws) => (push ? [...ws, { from, w }] : [...ws.slice(0, -1), { from, w }]));
      setDay(firstOpen(w));
      setSlotIso(null);
    });

  const back = () => {
    if (windows.length <= 1) return;
    const ws = windows.slice(0, -1);
    setWindows(ws);
    setDay(firstOpen(ws[ws.length - 1]!.w));
    setSlotIso(null);
  };

  const confirm = (chosen: PublicSlot) =>
    save.run("confirm", async () => {
      setError(null);
      const r = await reschedulePortalBookingAction({
        scope: p.scope,
        bookingId: p.bookingId,
        expectedScheduledFor: p.currentIso,
        toScheduledFor: chosen.iso,
      });
      if (r.ok) {
        setStep({ kind: "done", iso: r.data.scheduledForIso });
        return;
      }
      if (r.code === "slotTaken") {
        // Otro paciente lo tomó: a elegir de nuevo, con la ventana recargada (sin ese horario).
        setStep({ kind: "pick" });
        setError({ text: r.error, terminal: false });
        loadAfter(windows[windows.length - 1]!.from);
        return;
      }
      // refresh-ok: en un rechazo la action NO revalida (no escribió nada) y el turno cambió mientras se elegía.
      if (r.code === "stale") router.refresh();
      setError({ text: r.error, terminal: r.code !== "generic" && r.code !== "invalid" && r.code !== "rateLimited" });
    });
  // `run` no deja dos en vuelo: la recarga de la ventana va después de que termine el confirm.
  const pendingReload = useRef<string | null | undefined>(undefined);
  const loadAfter = (from: string | null) => {
    pendingReload.current = from;
  };
  useEffect(() => {
    if (!save.busy && pendingReload.current !== undefined) {
      const from = pendingReload.current;
      pendingReload.current = undefined;
      loadWindow(from, false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- solo cuando termina lo que estaba en vuelo
  }, [save.busy]);

  const errorBox =
    error || save.thrown ? (
      <div className={s.actions}>
        <p className={s.note} data-tone="danger" role="alert">
          <IconInfo />
          <span>{error?.text ?? save.thrown}</span>
        </p>
        {error?.terminal ? (
          <Link className={`${s.btn} ${s.block}`} data-variant="outline" href={p.links.detail}>
            {RESCHEDULE_UI_COPY.backToBooking}
          </Link>
        ) : null}
      </div>
    ) : null;

  if (step.kind === "done") {
    return <RescheduleDone iso={step.iso} now={now} practitionerName={p.practitionerName} guest={p.guest} links={p.links} headingRef={heading} />;
  }

  if (step.kind === "confirm") {
    return (
      <RescheduleConfirm
        currentIso={p.currentIso}
        toIso={step.slot.iso}
        serviceName={p.serviceName}
        durationMin={p.durationMin}
        practitionerName={p.practitionerName}
        placeLabel={p.placeLabel}
        paidOnlineCents={p.paidOnlineCents}
        busy={save.busy}
        confirming={save.isBusy("confirm")}
        canConfirm={!error?.terminal}
        errorBox={errorBox}
        headingRef={heading}
        onConfirm={() => confirm(step.slot)}
        onBack={() => {
          setError(null);
          setStep({ kind: "pick" });
        }}
      />
    );
  }

  // ── Elegir día y horario ──
  const monthLabel = selectedDay ? RESCHEDULE_UI_COPY.monthOf(arParts(noonOf(selectedDay.date)).m) : null;
  const morning = selectedDay?.slots.filter((x) => slotPeriod(x.time) === "morning") ?? [];
  const afternoon = selectedDay?.slots.filter((x) => slotPeriod(x.time) === "afternoon") ?? [];
  const slotButton = (x: PublicSlot) => (
    <button
      key={x.iso}
      type="button"
      className={s.slot}
      aria-pressed={x.iso === slotIso}
      onClick={() => {
        setSlotIso(x.iso);
        setError(null);
      }}
    >
      {arTime(x.iso)}
    </button>
  );
  return (
    <div className={`${s.page} ${s.wide}`} data-reschedule-step="pick" aria-busy={save.isBusy("window") || undefined}>
      <h1 className={s.title}>{SELF_SERVICE_COPY.reschedule.title}</h1>
      <div className={`${s.card} ${s.cardPad}`}>
        <span className={s.pickK}>{SELF_SERVICE_COPY.reschedule.current}</span>
        <span className={s.pickV}>{bookingWhenLabel(p.currentIso, now)}</span>
        <span className={s.apptSub}>
          {p.serviceName} · {p.practitionerName}
        </span>
      </div>

      <div className={s.titleRow}>
        <h2 className={s.cardH}>{SELF_SERVICE_COPY.reschedule.pickDay}</h2>
        {monthLabel ? <span className={s.tiny}>{monthLabel}</span> : null}
      </div>
      {win.skippedFrom ? <p className={s.tiny}>{RESCHEDULE_UI_COPY.skipped}</p> : null}

      {win.days.length === 0 ? (
        <p className={s.note}>
          <IconInfo />
          <span>{SELF_SERVICE_COPY.reschedule.noSlots}</span>
        </p>
      ) : (
        <div className={s.days} role="group" aria-label="Días">
          {win.days.map((d) => {
            const at = noonOf(d.date);
            const parts = arParts(at);
            const open = d.status === "open" && d.slots.length > 0;
            return (
              <button
                key={d.date}
                type="button"
                className={s.day}
                aria-pressed={d.date === day}
                disabled={!open || save.busy}
                aria-label={`${bookingDayLabel(at.toISOString(), now)}${open ? `, ${RESCHEDULE_UI_COPY.free(d.slots.length)}` : `, ${SELF_SERVICE_COPY.reschedule.dayFull}`}`}
                onClick={() => {
                  setDay(d.date);
                  setSlotIso(null);
                }}
              >
                <span className={s.dayW}>{WEEKDAYS_SHORT[parts.dow]}</span>
                <span className={s.dayD}>{parts.d}</span>
                <span className={s.dayN}>{open ? RESCHEDULE_UI_COPY.free(d.slots.length) : SELF_SERVICE_COPY.reschedule.dayFull}</span>
              </button>
            );
          })}
        </div>
      )}

      <div className={s.actions2}>
        <button type="button" className={`${s.btn} ${s.btnSm}`} onClick={back} disabled={windows.length <= 1 || save.busy}>
          {RESCHEDULE_UI_COPY.prev}
        </button>
        <button
          type="button"
          className={`${s.btn} ${s.btnSm}`}
          onClick={() => win.nextFrom && loadWindow(win.nextFrom, true)}
          disabled={!win.nextFrom || save.busy}
        >
          {save.isBusy("window") ? RESCHEDULE_UI_COPY.loading : RESCHEDULE_UI_COPY.next}
        </button>
      </div>

      {selectedDay ? (
        <section className={s.stack} aria-labelledby="slots-h">
          <h2 className={s.cardH} id="slots-h">
            {bookingFullDay(noonOf(selectedDay.date).toISOString(), now)}
          </h2>
          <div className={s.slots} role="group" aria-label={SELF_SERVICE_COPY.reschedule.pickSlot}>
            {morning.length ? <p className={s.slotsLabel}>{SELF_SERVICE_COPY.reschedule.morning}</p> : null}
            {morning.map(slotButton)}
            {afternoon.length ? <p className={s.slotsLabel}>{SELF_SERVICE_COPY.reschedule.afternoon}</p> : null}
            {afternoon.map(slotButton)}
          </div>
        </section>
      ) : null}

      <p className={s.tiny}>{rescheduleRemainingHint(remaining)}</p>
      {errorBox}

      {/* PP-ZF2-5 (ZB-9): sticky encima de la barra (en el invitado, `data-guest`: no hay barra, va pegado al fondo). */}
      <div className={`${s.card} ${s.pickBar}`} data-pick-bar="" data-guest={p.scope.kind === "guest" ? "" : undefined}>
        <div>
          <div className={s.pickK}>{SELF_SERVICE_COPY.reschedule.newSlot}</div>
          <div className={s.pickV} aria-live="polite">
            {slot ? bookingWhenLabel(slot.iso, now) : SELF_SERVICE_COPY.reschedule.pickSlot}
          </div>
        </div>
        <button
          type="button"
          className={s.btn}
          data-variant="primary"
          disabled={!slot || save.busy}
          onClick={() => {
            if (!slot) return;
            setError(null);
            setStep({ kind: "confirm", slot });
          }}
        >
          {SELF_SERVICE_COPY.reschedule.continue}
        </button>
      </div>
    </div>
  );
}

/** Paso 2 · «Confirmá el cambio» (presentación pura: la lógica vive en `RescheduleFlow`). */
export function RescheduleConfirm(p: {
  currentIso: string;
  toIso: string;
  serviceName: string;
  durationMin: number;
  practitionerName: string;
  placeLabel: string | null;
  paidOnlineCents: number;
  busy: boolean;
  confirming: boolean;
  /** false después de un error terminal (plazo vencido, cambios agotados): solo queda volver. */
  canConfirm: boolean;
  errorBox?: ReactNode;
  headingRef?: Ref<HTMLHeadingElement>;
  onConfirm: () => void;
  onBack: () => void;
}) {
  const travels = paidTravelsNote(p.paidOnlineCents);
  return (
    <div className={`${s.page} ${s.narrow}`} data-reschedule-step="confirm">
      <h1 className={s.title} ref={p.headingRef} tabIndex={-1}>
        {SELF_SERVICE_COPY.reschedule.confirmTitle}
      </h1>
      <div className={s.move}>
        <div className={s.moveBox}>
          <div className={s.moveK}>{SELF_SERVICE_COPY.reschedule.before}</div>
          <div className={s.moveV}>
            {bookingShortDay(p.currentIso)}
            <br />
            {arTime(p.currentIso)}
          </div>
        </div>
        <ChevronRight />
        <div className={s.moveBox} data-new="">
          <div className={s.moveK}>{SELF_SERVICE_COPY.reschedule.after}</div>
          <div className={s.moveV}>
            {bookingShortDay(p.toIso)}
            <br />
            {arTime(p.toIso)}
          </div>
        </div>
      </div>
      <ul className={`${s.card} ${s.cardPad}`} style={{ listStyle: "none", margin: 0 }}>
        <li className={s.payRow}>
          <span>Servicio</span>
          <b>
            {p.serviceName} · {p.durationMin} min
          </b>
        </li>
        <li className={s.payRow}>
          <span>Profesional</span>
          <b>{p.practitionerName}</b>
        </li>
        {p.placeLabel ? (
          <li className={s.payRow}>
            <span>Lugar</span>
            <b style={{ whiteSpace: "normal", textAlign: "right" }}>{p.placeLabel}</b>
          </li>
        ) : null}
      </ul>
      {travels ? (
        <p className={s.note} data-tone="ok">
          <IconCheck />
          <span>{travels}</span>
        </p>
      ) : null}
      {p.errorBox}
      <div className={s.actions}>
        {p.canConfirm ? (
          <button type="button" className={`${s.btn} ${s.block}`} data-variant="primary" onClick={p.onConfirm} disabled={p.busy} data-confirm-reschedule="">
            {p.confirming ? RESCHEDULE_UI_COPY.confirming : SELF_SERVICE_COPY.reschedule.confirm}
          </button>
        ) : null}
        <button type="button" className={`${s.btn} ${s.block}`} onClick={p.onBack} disabled={p.busy}>
          {SELF_SERVICE_COPY.reschedule.pickOther}
        </button>
      </div>
    </div>
  );
}

/** Paso 3 · «Listo, cambiamos tu turno» (R9: el calendario viejo no se actualiza solo con Google). */
export function RescheduleDone(p: {
  iso: string;
  now: Date;
  practitionerName: string;
  guest?: boolean;
  links: { list: string; calendar: string; listLabel?: string };
  headingRef?: Ref<HTMLHeadingElement>;
}) {
  return (
    <div className={`${s.page} ${s.narrow}`} data-reschedule-step="done">
      <div className={s.center}>
        <span className={s.success} aria-hidden="true">
          <IconCheck />
        </span>
        <h1 className={s.title} ref={p.headingRef} tabIndex={-1}>
          {SELF_SERVICE_COPY.reschedule.doneTitle}
        </h1>
        <p className={s.lead} role="status">
          {rescheduleDoneLead({ whenLabel: bookingWhenLabel(p.iso, p.now), practitionerName: p.practitionerName, guest: p.guest })}
        </p>
      </div>
      <p className={s.note} data-tone="info">
        <IconCalendarPlus />
        <span>{SELF_SERVICE_COPY.reschedule.calendarNote}</span>
      </p>
      <div className={s.actions}>
        <Link className={`${s.btn} ${s.block}`} data-variant="primary" href={p.links.calendar}>
          {SELF_SERVICE_COPY.actions.calendar}
        </Link>
        <Link className={`${s.btn} ${s.block}`} href={p.links.list}>
          {p.links.listLabel ?? SELF_SERVICE_COPY.actions.myBookings}
        </Link>
      </div>
    </div>
  );
}
