"use client";

/**
 * Diálogo del candado de día (B4.4 AG-lock, plan §11.3).
 *
 * Pasos:
 *   1. «form»: alcance (todo el día / una franja), profesionales (por defecto
 *      los filtrados en la agenda; "Todo el equipo" solo con
 *      `agenda.manageBlocks`), sede (si hay más de una) y motivo con chips.
 *      Si el día ya tiene bloqueos, arriba se pueden quitar (desbloquear).
 *      SR-BU (§17.5 "Bloquear sala"): con salas cargadas y
 *      `agenda.manageBlocks`, el alcance "Una sala" + select de salas. Bloquea
 *      SOLO la sala (no se eligen profesionales); sin salas, todo igual que antes.
 *   2. «affected» (solo si hay turnos debajo): lista hora · profesional ·
 *      paciente y la decisión: Mantenerlos / Cancelarlos / Volver. Con "Una
 *      sala" el server devuelve solo los turnos de ESA sala.
 *   3. «done» / «unlocked»: resultado (cancelados, los que no se pudieron
 *      cancelar por tener cobro, lo que queda bloqueado).
 *
 * CF-LOCK (pedido del cliente «¿está la opción de BLOQUEAR DÍA?»): «Hasta el
 * día» opcional convierte el candado en un rango (vacaciones, hasta 31 días)
 * con el mismo flujo de preview → mantener/cancelar. En la lista de bloqueos
 * del día, un día de un rango se quita solo con «Desbloquear lo marcado»; el
 * rango entero, con «Quitar todo el bloqueo (lun 3 al vie 7)» (el rango sale de
 * `dayLockGroupSpans`: la agenda solo conoce los días que está mirando).
 *
 * Contrato con el server (`lib/time-blocks.ts`): `applyDayLock` recibe los ids
 * que el usuario VIO; si la agenda cambió en el medio devuelve `changed` y acá
 * se re-muestra la lista nueva sin aplicar nada (carrera bloqueo vs alta).
 *
 * Dirty-guard: cerrar con algo cargado (o con la decisión pendiente) pide
 * confirmación con `useConfirm`. Después de aplicar no hay nada que perder.
 * La lógica (estado inicial, validación, copy) vive en `lib/day-lock-form.ts`.
 *
 * CF5-UIB (§32, D-CF5-9 «avisar y anular»): el preview marca las reservas online
 * que se están pagando (`DayLockAffected.paymentHold`) con un chip de texto, y
 * arriba de «Mantener / Cancelar» va el aviso (`dayLockHoldsNote`): `applyDayLock`
 * anula las `cancellable` SIEMPRE, también con «Mantener», así que la decisión
 * del paso «affected» ES la confirmación previa. Las del pago en curso quedan.
 * El resultado lo dice con un toast (`HOLDS_COPY.done`). Todas las escrituras
 * pasan por `useSaveAction` (E3): un throw ya no tira la agenda entera.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Modal } from "@/components/ui/modal";
import sheetStyles from "../booking-modal/booking-modal.module.css";
import { Button } from "@/components/ui/button";
import { FormField } from "@/components/ui/form-field";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { useSaveAction, type SaveOutcome } from "@/hooks/use-save-action";
import { SAVE_COPY } from "@/lib/save-action-core";
import {
  PAYMENT_HOLD_HINT,
  PAYMENT_HOLD_LABEL,
  dayLockHoldsNote,
  holdsDoneToast,
} from "@/lib/payment-holds-confirm";
import { useTenantModules } from "@/components/layout/tenant-modules-context";
import { applyDayLock, dayLockGroupSpans, previewDayLock, removeDayLock } from "@/lib/time-blocks";
import type {
  ApplyDayLockResult,
  DayLockAffected,
  DayLockApplyData,
  DayLockGroupSpan,
  DayLockPreview,
  DayLockPreviewInput,
  DayLockRemainingBlock,
  RemoveDayLockData,
} from "@/lib/time-blocks-schemas";
import type { RoomOption } from "@/lib/rooms-types";
import { addDays, isDayKey } from "@/lib/availability/day";
import { TIME_BLOCK_MAX_DAYS } from "@/lib/time-blocks-window";
import {
  DAY_LOCK_REASONS,
  DAY_LOCK_REASON_MAX,
  DAY_LOCK_STEP_MIN,
  SKIP_REASON_LABEL,
  affectedHeadline,
  affectedLines,
  applySummary,
  buildDayLockScope,
  canLockRoom,
  dayKeyLongLabel,
  dayLockDaysCount,
  dayLockGroupRemovals,
  dayLockRangeSummary,
  dayLockThrownMessage,
  initialDayLockForm,
  isDayLockFormDirty,
  minutesLabel,
  removableBlocks,
  removeDayLockRequests,
  removeGroupRequest,
  removeSummary,
  roomNameOf,
  withRoomScope,
  ROOM_SCOPE_NOTE,
  type DayLockFormErrors,
  type DayLockFormState,
  type ExistingDayBlock,
} from "@/lib/day-lock-form";

type Step = "form" | "affected" | "done" | "unlocked";

/** Título del modal por paso. `room` = el alcance aplicado es "Una sala" (SR-BU). */
export function dayLockTitle(step: Step, room: boolean): string {
  if (step === "affected") return room ? "Hay turnos en esa sala" : "Hay turnos en ese horario";
  if (step === "done") return room ? "Sala bloqueada" : "Día bloqueado";
  if (step === "unlocked") return "Día desbloqueado";
  return "Bloquear el día";
}

/**
 * Aviso L11 (S18b, ES3): cancelar desde el candado un turno que es sesión de
 * un plan NO borra la sesión: queda "sin turno" con su cuota y su fecha
 * planificada (tabla C4, fila CANCELLED · candado), para reprogramarla desde
 * el plan. Solo con el módulo `planes` (en un consultorio General no hay
 * planes). Sin título del plan ni nada clínico: lo ve también la Secretaria
 * (PD-13).
 *
 * P3.Z (F3a + F1 #9): `DayLockAffected.inPlan` (siempre presente) dice qué
 * turno es sesión de un plan: el aviso cuenta esas sesiones y no sale si no
 * hay ninguna (antes era un aviso genérico ante cualquier turno afectado).
 */
export function dayLockPlanNote(
  planesEnabled: boolean,
  affected: readonly Pick<DayLockAffected, "inPlan">[]
): string | null {
  if (!planesEnabled || affected.length === 0) return null;
  const n = affected.filter((a) => a.inPlan).length;
  if (n === 0) return null;
  return n === 1
    ? "1 de estos turnos es una sesión de un plan. Si lo cancelás, la sesión no se pierde: queda sin turno en el plan, para reprogramarla desde el perfil del paciente."
    : `${n} de estos turnos son sesiones de un plan. Si los cancelás, las sesiones no se pierden: quedan sin turno en el plan, para reprogramarlas desde el perfil del paciente.`;
}

/**
 * TP-3k (§25.10, «aviso de reintegro al cancelar … y candado»): el candado NO cancela un turno con cobro, y una seña
 * de Mercado Pago cobrada cuenta como cobro (`hasPayment` incluye `onlineDepositCents > 0`, `lib/time-blocks.ts`, y
 * la escritura usa el mismo criterio, `bookingHasMoney`). Así que el candado nunca deja una seña colgada: el aviso dice
 * que esos turnos quedan y que, si después se cancelan, el reintegro se hace desde Mercado Pago (decisión 2 del
 * 19-oct: la app no devuelve plata). Antes decía «devuelvas el pago», que sugería que la app lo hacía. El preview no
 * trae el monto (solo el booleano, PD-13): el monto lo da el drawer al cancelar uno por uno. `null` = sin cobros.
 */
export function dayLockPaymentNote(affected: readonly Pick<DayLockAffected, "hasPayment">[]): string | null {
  const n = affected.filter((a) => a.hasPayment).length;
  if (n === 0) return null;
  return n === 1
    ? "1 turno tiene un cobro registrado (por ejemplo, una seña de Mercado Pago): no se cancela y queda en la agenda para que lo reprogrames. Si después lo cancelás, reintegrá la seña desde Mercado Pago."
    : `${n} turnos tienen un cobro registrado (por ejemplo, una seña de Mercado Pago): no se cancelan y quedan en la agenda para que los reprogrames. Si después cancelás alguno, reintegrá la seña desde Mercado Pago.`;
}

/**
 * Lista del paso «affected»: hora · profesional · paciente, "Con cobro" y, con
 * el módulo `planes`, un chip "Plan" (canal no cromático, AGENTS §5) en los
 * turnos que son sesión de un plan. Nunca el título del plan (PD-13).
 */
export function DayLockAffectedList({
  affected,
  practitioners,
  planesEnabled,
  showDay = false,
}: {
  affected: readonly DayLockAffected[];
  practitioners: readonly { id: string; name: string }[];
  planesEnabled: boolean;
  /** CF-LOCK: en un rango, cada fila lleva su día («lun 3 · 10:00»); sin eso dos turnos de las 10 no se distinguen. */
  showDay?: boolean;
}) {
  const inPlan = new Set(planesEnabled ? affected.filter((a) => a.inPlan).map((a) => a.id) : []);
  const holdOf = new Map(affected.filter((a) => a.paymentHold).map((a) => [a.id, a.paymentHold!]));
  return (
    <ul style={listStyle} aria-label="Turnos en ese horario">
      {affectedLines(affected, practitioners).map((l) => (
        <li key={l.id} style={rowStyle}>
          {showDay && <span style={{ color: "var(--navy-500)", minWidth: 48, whiteSpace: "nowrap" }}>{l.day}</span>}
          <span style={{ fontVariantNumeric: "tabular-nums", fontWeight: 600, minWidth: 44 }}>{l.time}</span>
          <span style={{ color: "var(--navy-500)", minWidth: 0, flex: "0 1 34%" }}>{l.practitioner}</span>
          <span style={{ color: "var(--navy-900)", flex: 1 }}>{l.patient}</span>
          {inPlan.has(l.id) && (
            <span
              data-testid="day-lock-plan-chip"
              className="k-tag k-tag-soft"
              title="Es una sesión de un plan: si lo cancelás, la sesión queda sin turno."
              style={{ fontSize: 11 }}
            >
              Plan
            </span>
          )}
          {l.hasPayment && (
            <span
              className="k-tag k-tag-soft"
              title="Tiene un cobro registrado: no se cancela desde acá."
              style={{ fontSize: 11 }}
            >
              Con cobro
            </span>
          )}
          {holdOf.get(l.id) && <PaymentHoldChip kind={holdOf.get(l.id)!} />}
        </li>
      ))}
    </ul>
  );
}

/**
 * CF5-UIB: chip de una reserva online en pasarela (canal no cromático, AGENTS §5: el estado va en el texto). Lo usa la
 * lista del preview y la de «Cancelados» del resultado.
 */
export function PaymentHoldChip({ kind }: { kind: NonNullable<DayLockAffected["paymentHold"]> }) {
  return (
    <span
      data-testid="day-lock-hold-chip"
      data-hold-kind={kind}
      className="k-tag k-tag-soft"
      title={PAYMENT_HOLD_HINT[kind]}
      style={{ fontSize: 11 }}
    >
      {PAYMENT_HOLD_LABEL[kind]}
    </span>
  );
}

const labelStyle: React.CSSProperties = {
  fontSize: 12,
  fontWeight: 600,
  color: "var(--navy-500)",
  marginBottom: 6,
};
const errorStyle: React.CSSProperties = { fontSize: 11, color: "var(--danger-fg)", marginTop: 4 };
const selectStyle: React.CSSProperties = {
  padding: "8px 6px",
  borderRadius: 10,
  border: "1px solid rgba(15,30,51,0.1)",
  background: "#fff",
  fontSize: 13,
  color: "var(--navy-900)",
};
const noteStyle: React.CSSProperties = {
  fontSize: 12,
  color: "var(--navy-700)",
  padding: "8px 10px",
  borderRadius: 10,
  background: "rgba(31,79,190,0.06)",
  border: "1px solid rgba(31,79,190,0.15)",
};
const warnStyle: React.CSSProperties = {
  ...noteStyle,
  background: "var(--warn-bg)",
  border: "1px solid var(--warn-border)",
};
const listStyle: React.CSSProperties = {
  listStyle: "none",
  margin: 0,
  padding: 0,
  display: "grid",
  gap: 4,
  maxHeight: 240,
  overflowY: "auto",
};
const rowStyle: React.CSSProperties = {
  display: "flex",
  gap: 10,
  alignItems: "baseline",
  fontSize: 13,
  padding: "6px 10px",
  borderRadius: 10,
  background: "rgba(15,30,51,0.03)",
};

function chipStyle(active: boolean): React.CSSProperties {
  return {
    display: "inline-flex",
    alignItems: "center",
    height: 30,
    padding: "0 12px",
    borderRadius: 999,
    fontSize: 12.5,
    fontWeight: 600,
    border: `1px solid ${active ? "var(--navy-900)" : "rgba(15,30,51,0.12)"}`,
    background: active ? "var(--navy-900)" : "rgba(255,255,255,0.7)",
    color: active ? "#fff" : "var(--navy-700)",
    cursor: "pointer",
    whiteSpace: "nowrap",
  };
}

/** Opciones de hora en pasos de 15' ("24:00" solo para el "hasta"). */
const TIME_OPTIONS = Array.from({ length: 1440 / DAY_LOCK_STEP_MIN + 1 }, (_, i) => i * DAY_LOCK_STEP_MIN);

function TimeSelect({
  id,
  label,
  value,
  onChange,
  allowDayEnd,
  disabled,
  error,
}: {
  id: string;
  label: string;
  value: number;
  onChange: (min: number) => void;
  allowDayEnd?: boolean;
  disabled?: boolean;
  error?: string;
}) {
  const opts = allowDayEnd ? TIME_OPTIONS.slice(1) : TIME_OPTIONS.slice(0, -1);
  return (
    <div>
      <label htmlFor={id} style={{ ...labelStyle, display: "block" }}>
        {label}
      </label>
      <select
        id={id}
        value={value}
        disabled={disabled}
        onChange={(e) => onChange(Number(e.target.value))}
        style={selectStyle}
        aria-invalid={error ? true : undefined}
      >
        {opts.map((m) => (
          <option key={m} value={m}>
            {minutesLabel(m)}
          </option>
        ))}
      </select>
      {error && <div style={errorStyle}>{error}</div>}
    </div>
  );
}

/**
 * Select de "Una sala" (SR-BU): las salas activas del catálogo de la agenda.
 * Con salas de más de una sede, agrupadas por sede (`optgroup`): la sede la
 * define la sala, por eso en este alcance no se muestra el select de Sede.
 */
export function DayLockRoomPicker({
  rooms,
  locations,
  value,
  onChange,
  error,
  disabled,
}: {
  rooms: readonly RoomOption[];
  locations?: readonly { id: string; name: string }[];
  value: string | null;
  onChange: (roomId: string | null) => void;
  error?: string;
  disabled?: boolean;
}) {
  const locIds = [...new Set(rooms.map((r) => r.locationId))];
  const grouped = locIds.length > 1;
  const locName = (id: string) => locations?.find((l) => l.id === id)?.name ?? "Sede";
  const option = (r: RoomOption) => (
    <option key={r.id} value={r.id}>
      {r.name}
    </option>
  );
  return (
    <div style={{ marginTop: 10 }}>
      <label htmlFor="day-lock-room" style={{ ...labelStyle, display: "block" }}>
        Sala
      </label>
      <select
        id="day-lock-room"
        value={value ?? ""}
        onChange={(e) => onChange(e.target.value || null)}
        disabled={disabled}
        style={{ ...selectStyle, minWidth: 200, maxWidth: "100%" }}
        aria-invalid={error ? true : undefined}
        // B7 (revisión b de SR): el error se anuncia con el select, no solo se ve.
        aria-describedby={error ? "day-lock-room-error day-lock-room-note" : "day-lock-room-note"}
      >
        <option value="" disabled>
          Elegí la sala
        </option>
        {grouped
          ? locIds.map((lid) => (
              <optgroup key={lid} label={locName(lid)}>
                {rooms.filter((r) => r.locationId === lid).map(option)}
              </optgroup>
            ))
          : rooms.map(option)}
      </select>
      {error && (
        <div id="day-lock-room-error" style={errorStyle}>
          {error}
        </div>
      )}
      <div id="day-lock-room-note" style={{ fontSize: 11, color: "var(--navy-500)", marginTop: 6 }}>
        {ROOM_SCOPE_NOTE}
      </div>
    </div>
  );
}

export function DayLockDialog({
  open,
  dayKey,
  practitioners,
  initialPractitionerIds,
  locations,
  canBlockAll,
  ownPractitionerId,
  existingBlocks,
  rooms,
  onClose,
  onDone,
}: {
  open: boolean;
  dayKey: string;
  practitioners: { id: string; name: string }[];
  initialPractitionerIds: string[] | null /*null = todos*/;
  locations?: { id: string; name: string }[];
  canBlockAll: boolean;
  ownPractitionerId?: string | null;
  existingBlocks?: ExistingDayBlock[];
  /**
   * SR-BU: salas activas (`AgendaBootstrapProps.rooms`). Opcional: sin salas
   * el diálogo queda idéntico al de antes (no hay alcance "Una sala").
   */
  rooms?: RoomOption[];
  onClose: () => void;
  onDone: () => void;
}) {
  const confirm = useConfirm();
  const planesEnabled = useTenantModules().has("planes");
  const ctx = useMemo(
    () => ({ practitioners, canBlockAll, ownPractitionerId: ownPractitionerId ?? null, rooms: rooms ?? [] }),
    [practitioners, canBlockAll, ownPractitionerId, rooms]
  );
  // Inicial por apertura: los ids filtrados se comparan por valor (un array
  // nuevo del padre en cada render no debe resetear lo que se está cargando).
  const initialKey = initialPractitionerIds === null ? "*" : [...initialPractitionerIds].sort().join(",");
  const initial = useMemo(
    () => initialDayLockForm(initialPractitionerIds, ctx),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [initialKey, ctx, dayKey]
  );

  const [step, setStep] = useState<Step>("form");
  const [form, setForm] = useState<DayLockFormState>(initial);
  const [errors, setErrors] = useState<DayLockFormErrors>({});
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<DayLockPreview | null>(null);
  const [scope, setScope] = useState<{ input: DayLockPreviewInput; reason: string | null } | null>(null);
  const [changedNotice, setChangedNotice] = useState<string | null>(null);
  const [applied, setApplied] = useState<DayLockApplyData | null>(null);
  const [removed, setRemoved] = useState<RemoveDayLockData | null>(null);
  const [toRemove, setToRemove] = useState<Set<string>>(new Set());
  // Un solo hook: una escritura a la vez (la compuerta evita el doble clic entre «Mantener» y «Cancelar»); la `key`
  // dice qué botón muestra «…» mientras tanto.
  const save = useSaveAction();
  const pending = save.busy;
  // Algo se escribió (bloqueo o desbloqueo): al cerrar se avisa al padre para refrescar.
  const wrote = useRef(false);

  // CF-LOCK: cuántos días tiene cada bloqueo de rango del día (para «Quitar todo el bloqueo (lun 3 al vie 7)»). Si la lectura
  // falla (p. ej. sin `agenda.viewAll`) no se ofrece el botón: desbloquear el día suelto sigue andando.
  const [groupSpans, setGroupSpans] = useState<DayLockGroupSpan[]>([]);
  const groupKey = [...new Set((existingBlocks ?? []).map((b) => b.groupId).filter((g): g is string => !!g))]
    .sort()
    .join(",");
  useEffect(() => {
    setGroupSpans([]);
    if (!open || !groupKey) return;
    let alive = true;
    dayLockGroupSpans({ groupIds: groupKey.split(",") })
      .then((r) => {
        if (alive && r.ok) setGroupSpans(r.data);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [open, groupKey]);

  const blocks = useMemo(
    () => removableBlocks(existingBlocks ?? [], dayKey, ctx, groupSpans),
    [existingBlocks, dayKey, ctx, groupSpans]
  );

  // Reset en cada apertura / cambio de día. Depende de `initialFormKey` (el form inicial POR VALOR) y no de la identidad
  // de `initial`: el padre pasaba `practitioners` como array nuevo en cada render → `ctx` e `initial` nuevos → tras el
  // `revalidatePath` de «Bloquear N días» el efecto volvía a `step="form"` y el «Listo» no se veía nunca (E2E
  // cf-day-lock, bug previo a CF). Así no depende de que el padre memoice.
  const initialFormKey = `${dayKey}|${JSON.stringify(initial)}`;
  useEffect(() => {
    if (!open) return;
    setStep("form");
    setForm(initial);
    setErrors({});
    setError(null);
    setPreview(null);
    setScope(null);
    setChangedNotice(null);
    setApplied(null);
    setRemoved(null);
    setToRemove(new Set(blocks.filter((b) => b.removable).map((b) => b.block.id)));
    wrote.current = false;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, initialFormKey]);

  const dirty = (step === "form" && isDayLockFormDirty(initial, form)) || step === "affected";

  const finish = useCallback(() => {
    if (wrote.current) onDone();
    else onClose();
  }, [onClose, onDone]);

  const requestClose = useCallback(async () => {
    // En «done» la escritura ya terminó: `pending` (`save.busy`, que incluye la transition) sigue en true mientras llega el árbol del
    // `revalidatePath`, y Esc / la X no hacían nada durante ese rato (el «Listo» sí cerraba, llama a `finish`).
    if (pending && step !== "done") return;
    if (dirty) {
      const ok = await confirm({
        title: "¿Descartar el bloqueo?",
        message:
          step === "affected"
            ? "Todavía no se bloqueó el día. Si cerrás, no se aplica nada."
            : "Tenés cambios sin guardar. Si cerrás, se pierden.",
        confirmLabel: "Descartar",
        tone: "danger",
      });
      if (!ok) return;
    }
    finish();
  }, [pending, dirty, confirm, step, finish]);

  const set = <K extends keyof DayLockFormState>(k: K, v: DayLockFormState[K]) => {
    setForm((f) => ({ ...f, [k]: v }));
    setErrors((e) => (k in e ? { ...e, [k]: undefined } : e));
    setError(null);
  };

  const togglePractitioner = (id: string) => {
    setForm((f) => {
      // Desde "Una sala" se arranca de cero: los ids que quedaron en el form
      // no se veían marcados y sumarlos sería una sorpresa.
      const base = f.who === "room" ? [] : f.practitionerIds;
      const has = base.includes(id);
      return {
        ...f,
        who: "some",
        practitionerIds: has ? base.filter((x) => x !== id) : [...base, id],
      };
    });
    setErrors((e) => ({ ...e, practitionerIds: undefined, roomId: undefined }));
    setError(null);
  };

  const chooseRoomScope = () => {
    setForm((f) => (f.who === "room" ? { ...f, who: "some" } : withRoomScope(f, ctx.rooms)));
    setErrors((e) => ({ ...e, practitionerIds: undefined, roomId: undefined }));
    setError(null);
  };

  /**
   * Error de una escritura del diálogo (inline, como siempre: el diálogo sigue abierto). Un throw redactado (authz en
   * prod) dice lo de siempre de este diálogo («Revisá que tengas permiso…»), que es más útil que el genérico.
   */
  const showFailure = (o: SaveOutcome<unknown>) => {
    if (o.kind === "rejected") setError(o.error);
    else if (o.kind === "thrown") setError(o.error === SAVE_COPY.digest ? dayLockThrownMessage(null) : o.error);
  };

  /** Lo que devolvió `applyDayLock` → paso siguiente. `changed`: la agenda cambió entre el preview y el apply. */
  const afterApply = (r: ApplyDayLockResult): boolean => {
    if (r.ok) {
      wrote.current = true;
      setApplied(r.data);
      setStep("done");
      return true;
    }
    if ("changed" in r && r.changed) {
      // Nada se aplicó: se re-muestra la lista nueva (con sus reservas en pasarela marcadas).
      setPreview(r.affected);
      setChangedNotice(r.error);
      setStep("affected");
      return true;
    }
    return false;
  };

  const apply = (
    s: { input: DayLockPreviewInput; reason: string | null },
    decision: "keep" | "cancel",
    expected: string[]
  ) => {
    // En un objeto y no en un `let`: TS angosta un `let` asignado adentro de un callback a su valor inicial (null).
    const got: { r: ApplyDayLockResult | null } = { r: null };
    void save
      .run<DayLockApplyData>(
        async () =>
          (got.r = await applyDayLock({
            ...s.input,
            reason: s.reason,
            bookingsDecision: decision,
            expectedAffectedIds: expected,
          })),
        { key: `apply-${decision}`, errorTo: "none" } // CF5b INT: sin toast; el diálogo queda abierto y su resumen ya nombra las reservas anuladas (§1d)
      )
      .then((o) => {
        if (got.r && afterApply(got.r)) return;
        showFailure(o);
      });
  };

  const submitForm = () => {
    const built = buildDayLockScope(dayKey, form, ctx);
    if (!built.ok) {
      setErrors(built.errors);
      setError("Revisá los datos marcados.");
      return;
    }
    const s = { input: built.scope, reason: built.reason };
    setScope(s);
    setError(null);
    // Preview y, si no hay turnos debajo, el apply directo: un solo `run` (una sola compuerta para los dos pasos).
    const got: { applied: ApplyDayLockResult | null; previewed: DayLockPreview | null } = { applied: null, previewed: null };
    void save
      .run<unknown>(
        async () => {
          const p = await previewDayLock(s.input);
          if (!p.ok) return p;
          if (p.data.affected.length > 0) {
            got.previewed = p.data;
            return { ok: true as const, data: null };
          }
          // Sin turnos debajo (tampoco reservas en pasarela: van en `affected`): nada que decidir, se aplica directo.
          got.applied = await applyDayLock({
            ...s.input,
            reason: s.reason,
            bookingsDecision: "keep",
            expectedAffectedIds: [],
          });
          return got.applied;
        },
        { key: "preview", errorTo: "none" }
      )
      .then((o) => {
        if (got.previewed) {
          setPreview(got.previewed);
          setChangedNotice(null);
          setStep("affected");
          return;
        }
        if (got.applied && afterApply(got.applied)) return;
        showFailure(o);
      });
  };

  const decide = async (decision: "keep" | "cancel") => {
    if (!scope || !preview) return;
    const ids = preview.affected.map((a) => a.id);
    if (decision === "cancel") {
      // CF5-UIB: una reserva con el pago en curso tampoco se cancela (queda y se vence su link de pago).
      const cancellable = preview.affected.filter((a) => !a.hasPayment && a.paymentHold !== "in-flight").length;
      const ok = await confirm({
        title: cancellable === 1 ? "¿Cancelar 1 turno?" : `¿Cancelar ${cancellable} turnos?`,
        // TP-3k: con cobros en la lista, la confirmación repite que esos no se cancelan (y el reintegro va por MP).
        message: [
          `${(preview.days ?? 1) > 1 ? "Se bloquean los días" : "Se bloquea el día"} y se cancelan los turnos de la lista. El paciente no recibe aviso: avisale vos.`,
          dayLockPaymentNote(preview.affected),
          dayLockHoldsNote(preview.affected),
        ]
          .filter(Boolean)
          .join(" "),
        confirmLabel: "Cancelar turnos y bloquear",
        cancelLabel: "Volver",
        tone: "danger",
      });
      if (!ok) return;
    }
    setError(null);
    apply(scope, decision, ids);
  };

  const submitRemove = () => {
    const selected = blocks.filter((b) => b.removable && toRemove.has(b.block.id)).map((b) => b.block);
    if (selected.length === 0) {
      setError("Elegí qué bloqueo querés quitar.");
      return;
    }
    setError(null);
    // SR-BU: el server desbloquea por alcance (sin sala no toca las salas; con
    // `roomId` solo esa sala) → una llamada por alcance, en serie. Si una
    // falla después de otra que ya quitó algo, se avisa y al cerrar se refresca.
    const requests = removeDayLockRequests(dayKey, selected, ctx);
    void save
      .run<RemoveDayLockData>(
        async () => {
          let deleted = 0;
          const remaining = new Map<string, DayLockRemainingBlock>();
          for (const req of requests) {
            const r = await removeDayLock(req);
            if (!r.ok) return r;
            wrote.current = true;
            deleted += r.data.deleted;
            for (const b of r.data.remaining) remaining.set(b.id, b);
          }
          return { ok: true as const, data: { deleted, remaining: [...remaining.values()] } };
        },
        { key: "remove", errorTo: "none" }
      )
      .then((o) => {
        if (o.kind === "ok") {
          setRemoved(o.data);
          setStep("unlocked");
        } else showFailure(o);
      });
  };

  /** CF-LOCK: «Quitar todo el bloqueo (…)»: todas las filas del rango, de todos sus días. */
  const submitRemoveGroup = async (g: { groupId: string; days: number; block: ExistingDayBlock }) => {
    const ok = await confirm({
      title: `¿Quitar los ${g.days} días del bloqueo?`,
      message: "Se desbloquean todos los días de ese bloqueo, no solo este. Los turnos no cambian.",
      confirmLabel: "Quitar todo el bloqueo",
      cancelLabel: "Volver",
    });
    if (!ok) return;
    setError(null);
    void save
      .run<RemoveDayLockData>(() => removeDayLock(removeGroupRequest(dayKey, g.block, ctx)), {
        key: `remove-group-${g.groupId}`,
        errorTo: "none",
      })
      .then((o) => {
        if (o.kind === "ok") {
          wrote.current = true;
          setRemoved(o.data);
          setStep("unlocked");
        } else showFailure(o);
      });
  };

  const dayLabel = dayKeyLongLabel(dayKey);
  const groupRemovals = dayLockGroupRemovals(blocks);
  const formDays = dayLockDaysCount(dayKey, form.endDayKey && form.endDayKey > dayKey ? form.endDayKey : null);
  const rangeSummary = dayLockRangeSummary(dayKey, form.endDayKey);
  const scopeDays = scope ? dayLockDaysCount(scope.input.dayKey, scope.input.endDayKey ?? null) : 1;
  const practitionerLine = (ids: string[] | null) =>
    ids === null
      ? "Todo el equipo"
      : ids.map((id) => practitioners.find((p) => p.id === id)?.name ?? "Profesional").join(", ");
  const multiLocation = (locations?.length ?? 0) > 1;
  const removable = blocks.filter((b) => b.removable);
  const roomOffered = canLockRoom(ctx);
  const roomMode = roomOffered && form.who === "room";
  // Alcance YA enviado (preview/apply): manda sobre el form para el copy.
  const scopeRoomId = scope?.input.roomId ?? null;
  const scopeRoomName = scopeRoomId ? roomNameOf(scopeRoomId, ctx.rooms) : null;

  const title = dayLockTitle(step, scopeRoomId !== null && step !== "form");

  return (
    <Modal open={open} onClose={() => void requestClose()} title={title} description={dayLabel} width={560}>
      {/* MB-1b: misma hoja táctil que «Nuevo turno» (chips de 30 px y botones de texto → 44 px y campos a 16 px bajo
          768; desde 768 la clase no tiene reglas). El chunk de este diálogo ya es diferido: el CSS no entra al
          first-load de /agenda. */}
      <div className={sheetStyles.sheet}>
      {step === "form" && (
        <div style={{ display: "grid", gap: 16 }}>
          {blocks.length > 0 && (
            <section aria-labelledby="day-lock-existing" style={{ display: "grid", gap: 8 }}>
              <div id="day-lock-existing" style={labelStyle}>
                Bloqueos de este día
              </div>
              <ul style={listStyle}>
                {blocks.map((b) => (
                  <li key={b.block.id} style={rowStyle}>
                    <label
                      style={{
                        display: "flex",
                        gap: 8,
                        alignItems: "center",
                        cursor: b.removable ? "pointer" : "default",
                        flex: 1,
                      }}
                    >
                      <input
                        type="checkbox"
                        checked={b.removable && toRemove.has(b.block.id)}
                        disabled={!b.removable || pending}
                        onChange={(e) =>
                          setToRemove((s) => {
                            const n = new Set(s);
                            if (e.target.checked) n.add(b.block.id);
                            else n.delete(b.block.id);
                            return n;
                          })
                        }
                      />
                      <span style={{ color: "var(--navy-900)" }}>{b.label}</span>
                    </label>
                    {b.why && <span style={{ fontSize: 11, color: "var(--navy-500)" }}>{b.why}</span>}
                  </li>
                ))}
              </ul>
              {removable.length > 0 && (
                <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, flexWrap: "wrap" }}>
                  {groupRemovals.map((g) => (
                    <Button
                      key={g.groupId}
                      type="button"
                      variant="ghost"
                      onClick={() => void submitRemoveGroup(g)}
                      disabled={pending}
                      busy={save.isBusy(`remove-group-${g.groupId}`)}
                      busyText="Desbloqueando…"
                    >
                      {g.label}
                    </Button>
                  ))}
                  <Button
                    type="button"
                    variant="ghost"
                    onClick={submitRemove}
                    disabled={pending}
                    busy={save.isBusy("remove")}
                    busyText="Desbloqueando…"
                  >
                    Desbloquear lo marcado
                  </Button>
                </div>
              )}
              {groupRemovals.length > 0 && (
                <div style={{ fontSize: 11, color: "var(--navy-500)" }}>
                  «Desbloquear lo marcado» quita solo este día del bloqueo.
                </div>
              )}
              <hr style={{ border: 0, borderTop: "1px solid rgba(15,30,51,0.08)", margin: "4px 0 0" }} />
              <div style={{ ...labelStyle, marginBottom: 0 }}>Sumar otro bloqueo</div>
            </section>
          )}

          {/* Alcance */}
          <div role="group" aria-labelledby="day-lock-span">
            <div id="day-lock-span" style={labelStyle}>
              Qué se bloquea
            </div>
            <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
              <button
                type="button"
                aria-pressed={form.span === "allDay"}
                style={chipStyle(form.span === "allDay")}
                onClick={() => set("span", "allDay")}
                disabled={pending}
              >
                Todo el día
              </button>
              <button
                type="button"
                aria-pressed={form.span === "range"}
                style={chipStyle(form.span === "range")}
                onClick={() => set("span", "range")}
                disabled={pending}
              >
                Una franja
              </button>
            </div>
            {form.span === "range" && (
              <div style={{ display: "flex", gap: 12, flexWrap: "wrap", marginTop: 10 }}>
                <TimeSelect
                  id="day-lock-from"
                  label="Desde"
                  value={form.startMin}
                  onChange={(v) => set("startMin", v)}
                  error={errors.startMin}
                  disabled={pending}
                />
                <TimeSelect
                  id="day-lock-to"
                  label="Hasta"
                  value={form.endMin}
                  onChange={(v) => set("endMin", v)}
                  allowDayEnd
                  error={errors.endMin}
                  disabled={pending}
                />
              </div>
            )}
          </div>

          {/* CF-LOCK: rango de días. `<input type="date">` (excepción de AGENTS §4: es un día de calendario, no un instante). */}
          <div>
            <label htmlFor="day-lock-end-day" style={{ ...labelStyle, display: "block" }}>
              Hasta el día (opcional)
            </label>
            <input
              id="day-lock-end-day"
              type="date"
              value={form.endDayKey ?? ""}
              min={dayKey}
              max={isDayKey(dayKey) ? addDays(dayKey, TIME_BLOCK_MAX_DAYS - 1) : undefined}
              onChange={(e) => set("endDayKey", e.target.value || null)}
              disabled={pending}
              style={{ ...selectStyle, minWidth: 180 }}
              aria-invalid={errors.endDayKey ? true : undefined}
              aria-describedby={errors.endDayKey ? "day-lock-end-day-error" : "day-lock-end-day-hint"}
            />
            {errors.endDayKey ? (
              <div id="day-lock-end-day-error" style={errorStyle}>
                {errors.endDayKey}
              </div>
            ) : (
              <div id="day-lock-end-day-hint" style={{ fontSize: 11, color: "var(--navy-500)", marginTop: 6 }}>
                {rangeSummary ?? `Para vacaciones o licencias: hasta ${TIME_BLOCK_MAX_DAYS} días. Vacío = solo este día.`}
              </div>
            )}
          </div>

          {/* Profesionales */}
          <div role="group" aria-labelledby="day-lock-who">
            <div id="day-lock-who" style={labelStyle}>
              A quién aplica
            </div>
            {canBlockAll ? (
              <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                <button
                  type="button"
                  aria-pressed={form.who === "all"}
                  style={chipStyle(form.who === "all")}
                  onClick={() => set("who", form.who === "all" ? "some" : "all")}
                  disabled={pending}
                >
                  Todo el equipo
                </button>
                {roomOffered && (
                  <button
                    type="button"
                    aria-pressed={form.who === "room"}
                    style={chipStyle(form.who === "room")}
                    onClick={chooseRoomScope}
                    disabled={pending}
                  >
                    Una sala
                  </button>
                )}
                {practitioners.map((p) => {
                  const on = form.who === "some" && form.practitionerIds.includes(p.id);
                  return (
                    <button
                      key={p.id}
                      type="button"
                      aria-pressed={on}
                      style={chipStyle(on)}
                      onClick={() => togglePractitioner(p.id)}
                      disabled={pending}
                    >
                      {p.name}
                    </button>
                  );
                })}
              </div>
            ) : (
              <div style={{ fontSize: 13, color: "var(--navy-900)" }}>
                Tu agenda ({practitionerLine(form.practitionerIds)})
              </div>
            )}
            {form.who === "all" && (
              <div style={{ fontSize: 11, color: "var(--navy-500)", marginTop: 6 }}>
                Alcanza también a los profesionales que se sumen después.
              </div>
            )}
            {errors.practitionerIds && <div style={errorStyle}>{errors.practitionerIds}</div>}
            {roomMode && (
              <DayLockRoomPicker
                rooms={ctx.rooms}
                locations={locations}
                value={form.roomId}
                onChange={(v) => set("roomId", v)}
                error={errors.roomId}
                disabled={pending}
              />
            )}
          </div>

          {/* Sede (con "Una sala" la define la sala) */}
          {multiLocation && !roomMode && (
            <div>
              <label htmlFor="day-lock-location" style={{ ...labelStyle, display: "block" }}>
                Sede
              </label>
              <select
                id="day-lock-location"
                value={form.locationId ?? ""}
                onChange={(e) => set("locationId", e.target.value || null)}
                disabled={pending}
                style={{ ...selectStyle, minWidth: 200 }}
              >
                <option value="">Todas las sedes</option>
                {locations!.map((l) => (
                  <option key={l.id} value={l.id}>
                    {l.name}
                  </option>
                ))}
              </select>
            </div>
          )}

          {/* Motivo */}
          <div>
            <div style={labelStyle} id="day-lock-reason-chips">
              Motivo (opcional)
            </div>
            <div
              role="group"
              aria-labelledby="day-lock-reason-chips"
              style={{ display: "flex", gap: 6, flexWrap: "wrap", marginBottom: 8 }}
            >
              {DAY_LOCK_REASONS.map((r) => (
                <button
                  key={r}
                  type="button"
                  aria-pressed={form.reason.trim() === r}
                  style={chipStyle(form.reason.trim() === r)}
                  onClick={() => set("reason", form.reason.trim() === r ? "" : r)}
                  disabled={pending}
                >
                  {r}
                </button>
              ))}
            </div>
            <FormField
              label="Otro motivo"
              name="dayLockReason"
              value={form.reason}
              onChange={(v) => set("reason", v.slice(0, DAY_LOCK_REASON_MAX))}
              placeholder="Ej.: jornada de capacitación, mudanza"
              error={errors.reason}
              disabled={pending}
            />
          </div>

          <div style={{ fontSize: 11, color: "var(--navy-500)" }}>
            Antes de bloquear te mostramos los turnos que haya en ese horario para que decidas qué hacer.
          </div>

          {error && (
            <div role="alert" style={{ fontSize: 12, color: "var(--danger-fg)" }}>
              {error}
            </div>
          )}

          <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, flexWrap: "wrap" }}>
            <Button type="button" variant="ghost" onClick={() => void requestClose()} disabled={pending}>
              Cancelar
            </Button>
            <Button type="button" onClick={submitForm} disabled={pending} busy={save.isBusy("preview")} busyText="Revisando…">
              {roomMode
                  ? "Bloquear la sala"
                  : formDays > 1
                    ? // ZB B21: con franja, «Bloquear N días» sonaba a días enteros; dice que es la franja de esos días.
                      form.span === "range"
                      ? `Bloquear la franja (${formDays} días)`
                      : `Bloquear ${formDays} días`
                    : form.span === "allDay"
                      ? "Bloquear el día"
                      : "Bloquear la franja"}
            </Button>
          </div>
        </div>
      )}

      {step === "affected" && preview && scope && (
        <div style={{ display: "grid", gap: 12 }}>
          {changedNotice && (
            <div role="alert" style={warnStyle}>
              {changedNotice}
            </div>
          )}
          <div style={{ fontSize: 14, fontWeight: 700, color: "var(--navy-900)" }}>
            {affectedHeadline(preview.affected.length, preview.allDay, scopeRoomName, preview.days ?? 1)}
          </div>
          <div style={{ fontSize: 12, color: "var(--navy-500)" }}>
            {scopeRoomName ?? practitionerLine(scope.input.practitionerIds)}
            {(preview.days ?? 1) > 1 && ` · ${dayLockRangeSummary(preview.dayKey, preview.endDayKey)?.replace(/\.$/, "")}`}
            {preview.allDay
              ? " · todo el día"
              : ` · de ${minutesLabel(scope.input.startMin ?? 0)} a ${minutesLabel(scope.input.endMin ?? 0)}`}
          </div>
          {preview.affected.length > 0 && (
            <DayLockAffectedList
              affected={preview.affected}
              practitioners={practitioners}
              planesEnabled={planesEnabled}
              showDay={(preview.days ?? 1) > 1}
            />
          )}
          {preview.affected.length > 0 && (
            <div style={noteStyle}>
              {/* PL-F1c: sin «todavía… llega más adelante»: no se promete una función que no está planificada. */}
              Si los cancelás, <strong>el paciente no recibe aviso</strong>: avisale vos.
              {(() => {
                const paymentNote = dayLockPaymentNote(preview.affected);
                return paymentNote ? <span data-testid="day-lock-payment-note"> {paymentNote}</span> : null;
              })()}
              {(() => {
                const planNote = dayLockPlanNote(planesEnabled, preview.affected);
                return planNote ? <span data-testid="day-lock-plan-note"> {planNote}</span> : null;
              })()}
            </div>
          )}
          {(() => {
            // CF5-UIB: aviso PREVIO (decisión de Martin): estas se anulan con cualquiera de los dos botones.
            const holdsNote = dayLockHoldsNote(preview.affected);
            return holdsNote ? (
              <div role="note" data-testid="day-lock-holds-note" style={warnStyle}>
                {holdsNote}
              </div>
            ) : null;
          })()}

          {error && (
            <div role="alert" style={{ fontSize: 12, color: "var(--danger-fg)" }}>
              {error}
            </div>
          )}

          <div style={{ display: "flex", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
            <Button
              type="button"
              variant="ghost"
              onClick={() => {
                setStep("form");
                setChangedNotice(null);
                setError(null);
              }}
              disabled={pending}
            >
              Volver
            </Button>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              <Button
                type="button"
                variant="ghost"
                onClick={() => void decide("keep")}
                disabled={pending}
                busy={save.isBusy("apply-keep")}
                busyText="Aplicando…"
              >
                {preview.affected.length === 0 ? "Bloquear" : "Mantenerlos y bloquear"}
              </Button>
              {preview.affected.length > 0 && (
                <Button
                  type="button"
                  onClick={() => void decide("cancel")}
                  disabled={pending}
                  busy={save.isBusy("apply-cancel")}
                  busyText="Aplicando…"
                >
                  Cancelarlos y bloquear
                </Button>
              )}
            </div>
          </div>
        </div>
      )}

      {step === "done" && applied && (
        <div style={{ display: "grid", gap: 12 }} role="status">
          {(() => {
            const s = applySummary(applied, { room: scopeRoomId !== null, days: scopeDays });
            return (
              <>
                <div style={{ fontSize: 14, fontWeight: 700, color: "var(--navy-900)" }}>{s.headline}</div>
                {/* CF5-M (hallazgo 35): las reservas online anuladas van en `detail` (`applySummary`); antes eran una
                    línea aparte que con «Cancelar» repetía lo que el conteo de cancelados ya incluía. */}
                {s.detail && <div style={{ fontSize: 13, color: "var(--navy-700)" }}>{s.detail}</div>}
              </>
            );
          })()}
          {applied.cancelled.length > 0 && (
            <div>
              <div style={labelStyle}>Cancelados</div>
              <ul style={listStyle}>
                {affectedLines(applied.cancelled, practitioners).map((l) => (
                  <li key={l.id} style={rowStyle}>
                    {scopeDays > 1 && (
                      <span style={{ color: "var(--navy-500)", minWidth: 48, whiteSpace: "nowrap" }}>{l.day}</span>
                    )}
                    <span style={{ fontVariantNumeric: "tabular-nums", fontWeight: 600, minWidth: 44 }}>{l.time}</span>
                    <span style={{ color: "var(--navy-500)" }}>{l.practitioner}</span>
                    <span style={{ color: "var(--navy-900)", flex: 1 }}>{l.patient}</span>
                    {(() => {
                      const kind = applied.cancelled.find((c) => c.id === l.id)?.paymentHold;
                      return kind ? <PaymentHoldChip kind={kind} /> : null;
                    })()}
                  </li>
                ))}
              </ul>
            </div>
          )}
          {applied.skipped.length > 0 && (
            <div>
              <div style={labelStyle}>No se pudieron cancelar</div>
              <ul style={listStyle}>
                {applied.skipped.map((s) => {
                  const [l] = affectedLines([s.booking], practitioners);
                  return (
                    <li key={l.id} style={{ ...rowStyle, flexWrap: "wrap" }}>
                      <span style={{ fontVariantNumeric: "tabular-nums", fontWeight: 600, minWidth: 44 }}>
                        {scopeDays > 1 ? `${l.day} · ${l.time}` : l.time}
                      </span>
                      <span style={{ color: "var(--navy-900)" }}>{l.patient}</span>
                      <span style={{ fontSize: 12, color: "var(--warn-fg)", flexBasis: "100%" }}>
                        {SKIP_REASON_LABEL[s.reason]}
                      </span>
                    </li>
                  );
                })}
              </ul>
            </div>
          )}
          <div style={{ display: "flex", justifyContent: "flex-end" }}>
            <Button type="button" onClick={finish}>
              Listo
            </Button>
          </div>
        </div>
      )}

      {step === "unlocked" && removed && (
        <div style={{ display: "grid", gap: 12 }} role="status">
          {(() => {
            const s = removeSummary(removed.deleted, removed.remaining);
            return (
              <>
                <div style={{ fontSize: 14, fontWeight: 700, color: "var(--navy-900)" }}>{s.headline}</div>
                {s.detail && <div style={warnStyle}>{s.detail}</div>}
              </>
            );
          })()}
          <div style={{ display: "flex", justifyContent: "flex-end" }}>
            <Button type="button" onClick={finish}>
              Listo
            </Button>
          </div>
        </div>
      )}
      </div>
    </Modal>
  );
}
