/**
 * [HF-HIDE-U1..6] La X «No mostrar» de un turno cancelado en la agenda (hotfix del 29-nov, pedido de Martin).
 *
 * La X la dibujan la card (Día, Por profesional, Por sala), la línea y el modal de la Semana, la Semana del celular y la
 * Lista, SOLO con el contexto de `AgendaClient` (`AgendaHideContext`) y solo en un turno CANCELADO que el viewer opera
 * (`canOperate` del server). Sin contexto, o en cualquier otro turno, el markup es byte a byte el de siempre (los
 * goldens de la agenda no cambian). El entorno de los render tests es `node` (sin DOM): el click se prueba llamando el
 * `onClick` del elemento que devuelve `HideCancelledHost`.
 */
import { describe, it, expect, vi } from "vitest";

// El chunk de la X (`hide-cancelled-run.tsx`) usa `useSaveAction`, que arrastra el step-up diferido (`lib/two-factor`,
// "use server" → `lib/session`, React `cache`): acá solo se lee su copy.
vi.mock("@/lib/two-factor", () => ({ getStepUpOptions: async () => null }));
import { isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { BookingCard, type BookingCardSizing } from "@/components/agenda/grid/booking-card";
import { AgendaHideContext, HIDE_COPY, HideCancelledHost, hideFor } from "@/components/agenda/grid/hide-cancelled";
import { ListView } from "@/components/agenda/views/list-view";
import { WeekDayList } from "@/components/agenda/views/week-day-list";
import { HIDE_RUN_COPY } from "@/components/agenda/grid/hide-cancelled-run";
import type { BookingDTO } from "@/components/agenda/agenda-utils";

const DAY = "2026-10-05";
const iso = (h: string) => new Date(`${DAY}T${h}:00-03:00`).toISOString();
const NOW = new Date(`${DAY}T08:00:00-03:00`);
const SIZING: BookingCardSizing = { flexBasis: 200, minWidth: 120 };
const noop = () => {};

const B: BookingDTO = {
  id: "b1",
  scheduledFor: iso("10:00"),
  durationMin: 45,
  status: "CANCELLED",
  serviceId: "s-kine",
  serviceName: "Kinesiología",
  serviceColor: "#3d74b5",
  practitionerId: "p1",
  patientId: "pat",
  patientName: "Juana Gómez",
  patientCondition: null,
  obraSocial: "Particular",
  copagoCents: 0,
  updatedAt: iso("07:00"),
  notes: null,
  title: null,
  description: null,
  patientAccess: "full",
  isOverbooked: false,
  canOperate: true,
};

const card = (b: BookingDTO) => <BookingCard b={b} onEdit={noop} highlight={null} compact sizing={SIZING} now={NOW} className="day" />;
const withHide = (node: ReactNode, hide: (b: BookingDTO) => void = noop) =>
  renderToStaticMarkup(<AgendaHideContext.Provider value={hide}>{node}</AgendaHideContext.Provider>);

describe("[HF-HIDE-U] la X «No mostrar» de un cancelado", () => {
  it("[HF-HIDE-U1] sin el contexto de la agenda: la card de un cancelado queda byte a byte como antes (sin X)", () => {
    const html = renderToStaticMarkup(card(B));
    expect(html).not.toContain("data-hide-host");
    expect(html).not.toContain(HIDE_COPY.aria);
    // El contexto en null es lo mismo que no tenerlo.
    expect(renderToStaticMarkup(<AgendaHideContext.Provider value={null}>{card(B)}</AgendaHideContext.Provider>)).toBe(html);
  });

  it("[HF-HIDE-U2] con el contexto: X con nombre y tooltip, hermana de la card (no adentro del botón)", () => {
    const html = withHide(card(B));
    expect(html).toMatch(/^<div class="[^"]*host[^"]* day" style="flex-basis:200px;min-width:120px" data-hide-host="true">/);
    expect(html).toContain(`aria-label="${HIDE_COPY.aria}" title="${HIDE_COPY.tooltip}"`);
    // La card cierra ANTES de la X: dos botones hermanos, nunca uno adentro del otro.
    const cardEnd = html.indexOf("</button>");
    expect(html.indexOf(`aria-label="${HIDE_COPY.aria}"`)).toBeGreaterThan(cardEnd);
    // La card deja lugar a la derecha para la X y ya no lleva el `sizing` (lo tomó el contenedor).
    expect(html).toContain("padding:6px 24px 6px 9px");
    expect(html.slice(0, cardEnd)).not.toContain("flex-basis:200px;min-width:120px;border-radius");
  });

  it("[HF-HIDE-U3] solo un CANCELADO que el viewer opera: vivo, sin `canOperate` o con `canOperate: false` → sin X", () => {
    for (const b of [
      { ...B, status: "CONFIRMED" as const },
      { ...B, status: "NO_SHOW" as const },
      { ...B, canOperate: undefined },
      { ...B, canOperate: false },
    ]) {
      const html = withHide(card(b));
      expect(html, `${b.status} ${String(b.canOperate)}`).not.toContain("data-hide-host");
      expect(html).toBe(renderToStaticMarkup(card(b)));
    }
    expect(hideFor(noop, B)).toBe(noop);
    expect(hideFor(null, B)).toBeNull();
  });

  it("[HF-HIDE-U4] tocar la X llama al handler con el turno y NO abre el drawer (stopPropagation)", () => {
    const hide = vi.fn();
    const el = HideCancelledHost({ b: B, hide, children: <button type="button">card</button> }) as ReactElement<{ children: ReactNode[] }>;
    const kids = (Array.isArray(el.props.children) ? el.props.children : [el.props.children]).filter(isValidElement) as ReactElement<{
      onClick?: (e: { stopPropagation(): void }) => void;
      "aria-label"?: string;
    }>[];
    const x = kids.find((k) => k.props["aria-label"] === HIDE_COPY.aria)!;
    const stop = vi.fn();
    x.props.onClick!({ stopPropagation: stop });
    expect(stop).toHaveBeenCalledTimes(1);
    expect(hide).toHaveBeenCalledWith(B);
  });

  it("[HF-HIDE-U5] la Lista y la Semana del celular: X en la fila del cancelado y en ninguna otra", () => {
    const live = { ...B, id: "b2", status: "CONFIRMED" as const, scheduledFor: iso("11:00") };
    const list = withHide(<ListView bookings={[B, live]} onEdit={noop} highlight={null} now={NOW} />);
    expect(list.match(/data-hide-host/g)).toHaveLength(1);
    expect(list.match(new RegExp(`aria-label="${HIDE_COPY.aria}"`, "g"))).toHaveLength(1);
    // El estado se corre lo que ocupa la X (`data-hide-pad`): la columna no cambia.
    expect(list.match(/data-hide-pad=""/g)).toHaveLength(1);
    const week = withHide(
      <WeekDayList
        weekDays={[DAY]}
        showSaturday={false}
        showSunday={false}
        bookings={[B, live]}
        onEdit={noop}
        highlight={null}
        practitionerById={null}
        roomById={null}
        dayLocks={{}}
        anchorDayKey={DAY}
        now={NOW}
      />
    );
    expect(week.match(new RegExp(`aria-label="${HIDE_COPY.aria}"`, "g"))).toHaveLength(1);
    // Sin el contexto, las dos vistas quedan como siempre.
    expect(renderToStaticMarkup(<ListView bookings={[B, live]} onEdit={noop} highlight={null} now={NOW} />)).not.toContain("data-hide");
  });

  it("[HF-HIDE-U6] copy: voseo, sin «›», y la confirmación dice que sigue en la ficha", () => {
    expect(HIDE_RUN_COPY.confirmMessage).toBe("¿Ocultar este turno cancelado de la agenda? Lo seguís viendo en la ficha del paciente.");
    expect(HIDE_RUN_COPY.done).toBe("Listo, ya no aparece en la agenda.");
    expect(HIDE_COPY.aria).toBe("No mostrar en la agenda");
    expect(HIDE_COPY.tooltip).toBe("No mostrar");
    for (const v of [...Object.values(HIDE_COPY), ...Object.values(HIDE_RUN_COPY)]) expect(v).not.toContain("›");
  });
});
