import "server-only";
import { Fragment, type CSSProperties } from "react";
import { IconCheck } from "@/components/ui/icons";
import { BOOKING_STATUS_LABEL } from "@/components/ui/status-tag";
import { receptionCardBadge } from "@/lib/agenda-client-state";
import { PAYMENT_HOLD_LABEL, paymentHoldState } from "@/lib/agenda-filters";
import { practitionerInitials } from "@/lib/agenda-layout";
import { formatWallTime, minutesOfDayAR } from "@/lib/availability/day";
import { DEMO_DAY, DEMO_NOW, DEMO_PRACTITIONERS, demoBookingsOn, demoInstant, type DemoBooking } from "@/lib/demo-data";
import { formatDateAR } from "@/lib/format";
import { NAV_ITEMS } from "@/lib/nav";
import s from "./agenda.module.css";

/**
 * GA WEB-0 D (plan «GA» §5.2) · Escena de producto: la agenda del día por profesional, la del hero («la que se va
 * llenando»). Reconstruye `agendaBoard()` de `brand-kit/prototipos/lab-4-sistema/_fuente/scenes.mjs` con los estilos
 * de `kit.css` y el movimiento del hero de `home.mjs`.
 *
 * Es un DIBUJO de la pantalla, no la pantalla: la agenda real es un componente cliente de 180 kB con datos y permisos,
 * y montarla en la landing rompería el presupuesto de JS (C-F6) y el contrato de superficies públicas (C-F7). Lo que
 * la ata al producto, para que no se desincronice como el mock anterior (decía «Atendido» donde la app dice «Hecho»):
 *  - los rótulos de estado salen de `BOOKING_STATUS_LABEL` y `PAYMENT_HOLD_LABEL`, y «En sala 4′» lo calcula
 *    `receptionCardBadge` con la llegada del turno y el «ahora» de la demo: las mismas funciones que usa la grilla;
 *  - «Agenda» es el rótulo del nav (`NAV_ITEMS`); las iniciales, `practitionerInitials`; la hora, `formatWallTime`;
 *  - los turnos son `DemoBooking` (`lib/demo-data.ts`), un recorte del `AgendaBookingRow` real;
 *  - los colores de estado son los tokens `--st-*` / `--rc-*` del `StatusTag` y de Recepción.
 *  Lo único copiado son las pestañas de vista (`VIEW_TABS`): `SEGMENT_LABEL` vive en un archivo `"use client"` y desde
 *  un server component Next lo entrega como referencia, no como valor. La paridad la custodia `[GA-WEB-0D-3]`.
 *
 * Contrato de toda escena (`tests/unit/ga-web0d-scenes.test.ts`): componente de servidor, sin `"use client"`, sin
 * `href`, sin hex, raíz `aria-hidden` e `inert` (no entra al orden de tabulación ni al lector de pantalla: quien la
 * monta le pone al lado el texto que cuenta lo mismo).
 *
 * Tamaño: está dibujada en px del diseño multiplicados por `--sc-u` (1px por defecto, `app/globals.css`). Quien la
 * monta define el ancho y la escala desde su CSS: el hero la muestra entre `1px` y `1.18px` según el ancho de su
 * columna (lo que en el prototipo era `zoom`). Para dejar dos columnas en pantallas angostas, quien la monta saca del
 * flujo las celdas del tercero (`[data-col="3"]`) y la grilla se reacomoda sola. Si la escena tiene entrada
 * (`run="load"` o `"view"`), con `position: absolute; visibility: hidden` y no con `display: none`: prender y apagar
 * el `display` reinicia la animación de esos turnos (GA WEB-Z VIS).
 *
 * Un turno de una hora o más lleva `data-full`: el texto va arriba y el pill tiene su renglón (ver el CSS).
 */

/**
 * `inert` como booleano React 18 lo descarta (recién React 19 lo conoce): va como atributo con valor vacío, que es
 * como lo lee el navegador. Los tipos de React 18.3 ya lo declaran `boolean`, de ahí el cast.
 */
const INERT = { inert: "" } as unknown as { inert: boolean };

/** Copia de `SEGMENT_LABEL` (day, week, month, list) de `components/agenda/agenda-toolbar.tsx`. Ver `[GA-WEB-0D-3]`. */
const VIEW_TABS = ["Día", "Semana", "Mes", "Lista"] as const;

/** La ventana del día que se dibuja: de 08:00 a 13:00, una fila por hora y media fila por turno de 30 minutos. */
const FROM_MIN = 8 * 60;
const HOURS = 5;
const ROW = 54;
const HEAD = 38;
const SLOT_MIN = 30;

/** Entrada escalonada del hero: el primer turno cae a los 750 ms (cuando el tablero ya asentó) y después uno cada 45 ms. */
const FILL_START_MS = 750;
const FILL_STEP_MS = 45;

const u = (px: number) => `calc(${px} * var(--sc-u))`;
const cx = (...parts: Array<string | false | null | undefined>) => parts.filter(Boolean).join(" ");

type Tone = "pending" | "confirmed" | "completed" | "noshow" | "hold" | "insala" | "called" | "attending";

const STATUS_TONE: Partial<Record<DemoBooking["status"], Tone>> = {
  PENDING: "pending",
  CONFIRMED: "confirmed",
  COMPLETED: "completed",
  NO_SHOW: "noshow",
};

const RECEPTION_TONE = { "en-sala": "insala", llamado: "called", "en-atencion": "attending" } as const satisfies Record<string, Tone>;

/**
 * El pill del turno, con la misma precedencia que la card real: reserva online impaga → estado de recepción de hoy →
 * estado del turno.
 */
function tagOf(b: DemoBooking): { tone: Tone; label: string; check: boolean } | null {
  if (paymentHoldState(b, DEMO_NOW) === "pendiente") return { tone: "hold", label: PAYMENT_HOLD_LABEL.pendiente, check: false };
  const reception = receptionCardBadge(b, DEMO_NOW);
  if (reception) return { tone: RECEPTION_TONE[reception.kind], label: reception.label, check: false };
  const tone = STATUS_TONE[b.status];
  return tone ? { tone, label: BOOKING_STATUS_LABEL[b.status], check: b.status === "COMPLETED" } : null;
}

function capitalize(text: string): string {
  return text.charAt(0).toLocaleUpperCase("es") + text.slice(1);
}

export type AgendaSceneProps = {
  /** Clase de quien la monta: ancho, posición, `--sc-u` y, si hace falta, otra sombra. */
  className?: string;
  /**
   * Cuándo se llena:
   *  - `"view"` (default): al entrar en pantalla. Espera en pausa a que la isla `Reveal` marque la raíz, o un
   *    ancestro, con `data-inview`;
   *  - `"load"`: al montar, sin JS. Para el hero, que está en la primera pantalla;
   *  - `"off"`: quieta, con todos los turnos (la sección de roles).
   */
  run?: "view" | "load" | "off";
  /** Sombra baja, para fondos claros. */
  soft?: boolean;
};

export function AgendaScene({ className, run = "view", soft = false }: AgendaSceneProps) {
  const title = NAV_ITEMS.find((item) => item.href === "/agenda")?.label ?? "";
  // «Jue 19 nov». El ICU de Node y el del navegador no coinciden en la coma después del día: se saca.
  const when = capitalize(formatDateAR(demoInstant(DEMO_DAY, "12:00"), "weekdayDayMonth").replace(",", ""));
  const day = demoBookingsOn(DEMO_DAY);
  const nowMin = minutesOfDayAR(DEMO_NOW);

  return (
    <div
      className={cx(s.scene, soft && s.soft, className)}
      aria-hidden="true"
      {...INERT}
      data-scene="agenda"
      data-run={run}
      // La isla solo tiene que mirarla si espera a entrar en pantalla.
      data-play={run === "view" ? "" : undefined}
    >
      <div className={s.top}>
        <b className={s.title}>{title}</b>
        <span className={s.seg}>
          {VIEW_TABS.map((label, i) => (
            <span key={label} data-on={i === 0 ? "" : undefined}>
              {label}
            </span>
          ))}
        </span>
        <span className={s.when}>{when}</span>
      </div>

      {/* Grilla por columnas (`grid-auto-flow: column`): esquina y horas, y después encabezado + columna de cada
          profesional. Así, esconder un profesional es esconder sus dos celdas y la grilla se reacomoda. */}
      <div className={s.grid}>
        <div className={s.corner} />
        <div className={s.hours}>
          {Array.from({ length: HOURS }, (_, h) => (
            <span key={h}>{formatWallTime(FROM_MIN + h * 60)}</span>
          ))}
        </div>

        {DEMO_PRACTITIONERS.map((p, c) => (
          <Fragment key={p.id}>
            <div className={s.head} data-col={c + 1}>
              <span className={s.avatar} style={{ background: p.color }}>
                {practitionerInitials(p.name)}
              </span>
              <span className={s.headName}>{p.name}</span>
            </div>
            <div className={s.col} data-col={c + 1} style={{ height: u(HOURS * ROW) }}>
              {day.map((b, i) => {
                if (b.practitionerId !== p.id) return null;
                const start = (minutesOfDayAR(b.scheduledFor) - FROM_MIN) / SLOT_MIN;
                const span = b.durationMin / SLOT_MIN;
                const tag = tagOf(b);
                // Un turno de media hora solo tiene lugar para el nombre, como en la grilla real.
                const compact = span < 2;
                const style: CSSProperties = {
                  top: u((start * ROW) / 2 + 2),
                  height: u((span * ROW) / 2 - 4),
                  // `i` es el lugar del turno en el día de la demo: el orden en que la agenda se llena.
                  animationDelay: `${FILL_START_MS + i * FILL_STEP_MS}ms`,
                };
                return (
                  <div key={b.id} className={s.ap} data-status={b.status} data-full={compact ? undefined : ""} style={style}>
                    <i className={s.bar} style={{ background: b.serviceColor }} />
                    <b className={s.name}>{b.patientName}</b>
                    {!compact && <span className={s.service}>{b.serviceName}</span>}
                    {!compact && tag && (
                      <span className={s.tag} data-tone={tag.tone}>
                        {tag.check && <IconCheck size={10} stroke={3} className={s.check} />}
                        {tag.label}
                      </span>
                    )}
                  </div>
                );
              })}
            </div>
          </Fragment>
        ))}

        <div className={s.now} style={{ top: u(HEAD + ((nowMin - FROM_MIN) / SLOT_MIN) * (ROW / 2)) }}>
          <span className={s.nowTag}>{formatWallTime(nowMin)}</span>
        </div>
      </div>
    </div>
  );
}
