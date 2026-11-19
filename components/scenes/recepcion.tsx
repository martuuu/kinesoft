import "server-only";
import { practitionerInitials } from "@/lib/agenda-layout";
import { RECEPTION_ACTION_LABEL, allowedTransitions, type ReceptionAction, type ReceptionState } from "@/lib/reception-state";
import { RECEPTION_FILTERS, receptionCounters, stateTagText } from "@/lib/reception-view-state";
import { Avatar, Scene, Tag, cx, kit, type SceneProps, type TagTone } from "./kit-b";
import {
  RECEPCION_ROWS,
  recepcionPatient,
  recepcionPractitioner,
  recepcionService,
  tvSceneData,
  type RecepcionRow,
} from "./recepcion.data";
import s from "./recepcion.module.css";

/**
 * GA WEB-1 · Escenas II · «Llega, espera y pasa»: la vista Recepción de la agenda y la pantalla de TV de la sala.
 *
 * Qué cuenta: una paciente pasa de «Por llegar» a «En sala 3'» con «Llegó», la llaman («Llamado») y en ese momento
 * la tele de la sala deja la bienvenida y muestra su nombre. Las dos escenas corren el mismo reloj (6 s): para que
 * queden en hora van las dos con `run="off"` adentro de un contenedor con `{...play()}` (y `--t-escena: 6s`).
 *
 * Anclas al producto (sin montar `ReceptionView`, que es cliente):
 * - el texto de cada pastilla es `stateTagText` y el de cada botón `RECEPTION_ACTION_LABEL`, con la acción que da
 *   `allowedTransitions` para ese estado (la misma tabla que valida el server);
 * - los chips son `RECEPTION_FILTERS` con los números de `receptionCounters` sobre las filas de la escena;
 * - los colores son los `--st-*` / `--rc-*` de `reception-row.tsx`.
 * El diseño traía tres chips con números puestos a mano («Todos 6» con cinco filas): acá salen de las filas.
 */

const TONE: Record<ReceptionState, TagTone> = {
  "por-llegar": "confirmed",
  demorado: "hold",
  "en-sala": "insala",
  llamado: "called",
  "en-atencion": "attending",
  atendido: "done",
  ausente: "hold",
  cancelado: "pending",
};

const tagText = (state: ReceptionState, waitingMinutes: number | null = null) =>
  stateTagText({ state, waitingMinutes, lateMinutes: null });

/** El paso que avanza el turno desde `state` (por llegar → «Llegó», en sala → «Llamar», llamado → «En atención»). */
function nextAction(state: ReceptionState): ReceptionAction | null {
  return allowedTransitions(state).find((a) => a !== "deshacer" && a !== "ausente") ?? null;
}

function StateTag({ state, waitingMinutes, className }: { state: ReceptionState; waitingMinutes?: number; className?: string }) {
  return (
    <Tag tone={TONE[state]} check={state === "atendido"} className={className}>
      {tagText(state, waitingMinutes ?? null)}
    </Tag>
  );
}

function ActionButton({ action, primary = false, className }: { action: ReceptionAction; primary?: boolean; className?: string }) {
  return <span className={cx(s.btn, primary && s.btnPrimary, className)}>{RECEPTION_ACTION_LABEL[action]}</span>;
}

function RowCells({ row }: { row: RecepcionRow }) {
  if (row.story) {
    // Tres momentos apilados en la misma celda: el primero y el del medio terminan ocultos, el último queda.
    const steps: ReceptionState[] = ["por-llegar", "en-sala", row.state];
    const cls = [s.stepFirst, s.stepMid, s.stepLast];
    return (
      <>
        <span className={s.swap}>
          {steps.map((st, i) => (
            <StateTag key={st} state={st} waitingMinutes={st === "en-sala" ? row.story?.waitingMinutes : undefined} className={cls[i]} />
          ))}
        </span>
        <span className={cx(s.swap, s.btnCell)}>
          {steps.map((st, i) => {
            const action = nextAction(st);
            return action ? <ActionButton key={st} action={action} primary={i < 2} className={cls[i]} /> : null;
          })}
        </span>
      </>
    );
  }
  const action = row.state === "por-llegar" ? nextAction(row.state) : null;
  return (
    <>
      <StateTag state={row.state} />
      <span className={s.btnCell}>
        {action ? (
          <ActionButton action={action} />
        ) : (
          // Sin paso a la vista: el hueco conserva el ancho de la columna (el botón más corto), como en el diseño.
          <ActionButton action="llamar" className={s.btnGhost} />
        )}
      </span>
    </>
  );
}

export function RecepcionScene({ className, soft, run }: SceneProps) {
  const counters = receptionCounters(RECEPCION_ROWS);
  return (
    <Scene name="recepcion" soft={soft} run={run} pace="long" className={cx(s.root, className)}>
      <div className={kit.top}>
        <b className={kit.topTitle}>Recepción</b>
        <span className={s.chips}>
          {RECEPTION_FILTERS.map((f, i) => (
            <span key={f.id} className={cx(s.chip, i === 0 && s.chipOn)}>
              {f.label} {counters.byFilter[f.id]}
            </span>
          ))}
        </span>
        <span className={kit.when}>Hoy</span>
      </div>
      {RECEPCION_ROWS.map((row) => {
        const patient = recepcionPatient(row.patient);
        const pro = recepcionPractitioner(row.practitioner);
        return (
          <div key={row.patient} className={cx(s.row, row.story && s.hot)}>
            <span className={s.time}>{row.time}</span>
            <Avatar initials={practitionerInitials(pro.name)} color={pro.color} />
            <div className={s.who}>
              <b className={s.name}>
                {patient.firstName} {patient.lastName}
              </b>
              <em className={s.sub}>
                {recepcionService(row.service).name} · {pro.name}
              </em>
            </div>
            <RowCells row={row} />
          </div>
        );
      })}
    </Scene>
  );
}

/** La tele de la sala: el llamado de la fila de la historia, y debajo quiénes siguen esperando. */
export function TvScene({ className, run }: Omit<SceneProps, "soft">) {
  const { clinic, call, waiting } = tvSceneData();
  return (
    <Scene name="tv" card={false} run={run} pace="long" className={cx(s.tv, className)}>
      <div className={s.tvTop}>
        <span className={s.tvPlace}>{clinic} · Sala de espera</span>
        <span className={s.tvLive}>En vivo</span>
      </div>
      <div className={s.tvCall}>
        <span className={s.tvKicker}>{tagText("llamado")}</span>
        <b className={s.tvName}>{call.name}</b>
        <span className={s.tvDest}>
          {call.room} · {call.practitioner}
        </span>
        <div className={s.tvIdle}>
          <b className={s.tvIdleTitle}>Te damos la bienvenida.</b>
          <span className={s.tvIdleSub}>Sala de espera</span>
        </div>
      </div>
      <div className={s.tvList}>
        {waiting.map((w) => (
          <div key={w.name} className={s.tvItem}>
            <span>{w.name}</span>
            <span>{w.time}</span>
          </div>
        ))}
      </div>
    </Scene>
  );
}
