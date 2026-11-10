"use client";

import { useEffect, useId, useMemo, useRef, useState } from "react";
import Link from "next/link";
import dynamic from "next/dynamic";
import { Card } from "@/components/ui/card";
import { IconChevD } from "@/components/ui/icons";
import { useToast } from "@/components/ui/toast";
import { markReceptionAction } from "@/lib/bookings";
import { dayKeyOf } from "@/lib/availability/day";
import { RECEPTION_ACTION_LABEL, sortForReception, type ReceptionAction } from "@/lib/reception-state";
import {
  RECEPTION_FILTERS,
  beginReceptionAction,
  bookingsOfDay,
  commitReceptionAction,
  filterEntries,
  isStaleError,
  mergeReceptionOverrides,
  receptionCounters,
  receptionEntriesForDay,
  rollbackReceptionAction,
  stateTagText,
  visibleActions,
  type ReceptionFilter,
  type ReceptionOverrides,
} from "@/lib/reception-view-state";
import { roomNameOf, type BookingDTO } from "../agenda-utils";
import { ReceptionRow } from "./reception-row";
import { noteLocalReception } from "@/lib/arrival-local-notes";
import { useAttendedNoteToast } from "./use-attended-note-toast";
import { RECEPTION_FIT_MQ, measureReceptionBottomGap, receptionScrollMaxHeight } from "./reception-fit";
import { receptionSections, type ReceptionSectionId } from "./reception-sections";
import { receptionRowOperable } from "./reception-operable";
import { formatARS } from "@/lib/format";
import { porCobrarLabel } from "@/lib/copago-owed";
import { receptionCanCollect, receptionCollectHandlers, receptionOwedCents, receptionOwedSummary, receptionOwes, type ReceptionCollect } from "./reception-collect";

/**
 * [CF2-RC] El modal «Registrar cobro» del drawer, en su propio chunk (`ssr:false`): el picker y el modal bajan recién
 * cuando alguien toca «Cobrar» (mismo patrón que `billing-rows.tsx`). Con `onStale` (CF2) el aviso de turno viejo
 * lo da Recepción y la lista se refresca, en vez del copy del drawer.
 */
const CollectModal = dynamic(() => import("../booking-drawer/collect-modal").then((m) => m.CollectModal), {
  ssr: false,
});

/** Filtro de la vista: los de `RECEPTION_FILTERS` más el chip «Por cobrar» (CF2-RC, solo con `collect`). */
type ViewFilter = ReceptionFilter | "por-cobrar";

/**
 * Modo Recepción de la agenda (B4.5, plan §11.3 punto 4): la lista del día de
 * TODOS los profesionales visibles, pensada para la Secretaria con la sala de
 * espera llena. Orden de `sortForReception` (en atención arriba, después
 * cronológico, cancelados al final), filtros rápidos, contadores y las
 * acciones de `allowedTransitions` con `markReceptionAction` (B4.1).
 *
 * Contrato con el padre (B4.3, `agenda-client.tsx`):
 * - `bookings`: los del día (si vienen más días se filtran por `dayKey`), ya
 *   filtrados por profesional/sede. Proyección liviana (`listAgendaBookings`):
 *   sin `arrivedAt`/`attendingAt` todo se ve "por llegar".
 * - `now`: el reloj del padre (que lo refresca cada minuto). Igual la vista
 *   tiene su propio tic de 60 s para que los minutos de espera avancen aunque
 *   el padre no re-renderice.
 * - `onChanged(b)`: se llama con la fila NUEVA después de cada acción OK (el
 *   padre la reemplaza en su estado), y con la fila VIEJA cuando la action
 *   devuelve "El turno cambió en otra sesión" (`opts.stale`): en ese caso el
 *   padre tiene que traer la versión vigente, porque esa respuesta NO revalida.
 *   En el OK no hace falta re-listar: la action hace `revalidatePath` y su
 *   respuesta ya trae el árbol RSC nuevo (PF-0d, sin `router.refresh()`).
 *   Recomendado: en los dos casos reemplazar la fila y re-listar en segundo
 *   plano; el override local se descarta solo cuando llega una versión igual
 *   o más nueva (`mergeReceptionOverrides`).
 * - `canOperate=false` (sin `agenda.reception`): solo lectura, sin columna de
 *   acciones. El server lo hace cumplir igual. Con `canOperate`, cada fila
 *   además respeta el `canOperate` del DTO (SV10b): el profesional opera (y
 *   llama) las suyas; la Secretaria/OWNER/ADMIN, todas.
 * - SV10b: «Llamar» en las filas en sala; `onChanged` recibe la fila con el
 *   `calledAt` que devolvió el server (`commitReceptionAction`).
 * - `roomById` (SR): catálogo de salas del consultorio. La columna "Sala"
 *   aparece solo si tiene entradas; sin salas la tabla es la de siempre. A
 *   diferencia de las tarjetas no depende de `showRoomOnCards`: en la tabla
 *   una columna no agrega ruido y la Secretaria la usa para mandar al
 *   paciente al consultorio.
 * - RX-1f: fuera de hoy (día AR) no hay «demorado» ni minutos que corran
 *   (`receptionEntriesForDay`, hallazgo G1), y con `canOperate` arriba va el
 *   link «Abrir escritorio de Recepción» → /sala.
 * - EV2-3c: `clinicalNoteViewer` ({ practitionerId, canReadClinical =
 *   `caps.has("clinical.read")` }): al marcar «Atendido» en un turno propio el
 *   profesional ve el toast «Cargar evolución» (`useAttendedNoteToast`). Sin
 *   la prop (o la Secretaria, sin `clinical.read`) no hay toast.
 * - AS-0d: `clinicalNoteViewer.practitionerId` es también el profesional del actor para `receptionRowOperable`
 *   (turno propio con paciente basic = operable, como en el server). Bajo 640 px la lista va en secciones
 *   plegables por estado (`reception-sections.ts`); la tabla de escritorio no cambia.
 * - [CF2-RC] `collect` (D-CF2-3): viewer del cobro (`ReceptionCollect`, lo arma `agenda-client` con
 *   `billing.collect`/`billing.collectOwn`). Sin la prop (o null) el markup es el de antes de CF2. Con ella: columna
 *   «Cobro» (`MoneyBadge`; el tag del copago solo en las filas que el viewer cobra, la plata online para todos),
 *   «Cobrar» en las que llegaron o fueron atendidas y deben → `CollectModal` lazy; al guardar `onChanged` con la fila
 *   pagada (`withCopagoPaid`: el cobro no revalida /agenda) y con stale el toast de siempre + `{ stale: true }`. El chip
 *   «Por cobrar · N · $X» (rótulo y comportamiento del header de /sala, [CF2-ZF1]) filtra las que deben.
 */
export function ReceptionView({
  dayKey,
  bookings,
  practitioners,
  now,
  canOperate,
  onOpenBooking,
  onChanged,
  roomById = null,
  clinicalNoteViewer = null,
  collect = null,
}: {
  dayKey: string;
  bookings: BookingDTO[];
  practitioners: { id: string; name: string; initials: string }[];
  now: Date;
  canOperate: boolean;
  onOpenBooking: (b: BookingDTO) => void;
  onChanged: (b: BookingDTO, opts?: { stale?: boolean }) => void;
  roomById?: Readonly<Record<string, { name: string }>> | null;
  clinicalNoteViewer?: { practitionerId: string | null; canReadClinical: boolean } | null;
  collect?: ReceptionCollect | null;
}) {
  const toast = useToast();
  const offerNote = useAttendedNoteToast(clinicalNoteViewer);
  const [filter, setFilter] = useState<ViewFilter>("todos");
  // [CF2-RC] fila con el modal de cobro abierto (null = cerrado; el modal queda montado para la animación de salida).
  const [collecting, setCollecting] = useState<BookingDTO | null>(null);
  const [announce, setAnnounce] = useState("");
  // AS-0d: secciones que el usuario plegó/desplegó en el celular (el resto, con el default de `receptionSections`).
  const [toggled, setToggled] = useState<Partial<Record<ReceptionSectionId, boolean>>>({});
  const viewerPractitionerId = clinicalNoteViewer?.practitionerId ?? null;
  const uid = useId();

  // Reloj: el `now` del padre, más un tic propio cada 60 s (ver cabecera).
  const nowMs = now.getTime();
  const [clock, setClock] = useState(() => new Date(nowMs));
  useEffect(() => setClock(new Date(nowMs)), [nowMs]);
  useEffect(() => {
    const id = window.setInterval(() => setClock(new Date()), 60_000);
    return () => window.clearInterval(id);
  }, []);

  // Overrides optimistas. El ref es la copia sincrónica: el doble click entre
  // dos renders tiene que ver la action en vuelo.
  const [overrides, setOverridesState] = useState<ReceptionOverrides>({});
  const overridesRef = useRef<ReceptionOverrides>(overrides);
  const setOverrides = (next: ReceptionOverrides) => {
    overridesRef.current = next;
    setOverridesState(next);
  };

  const dayBookings = useMemo(() => bookingsOfDay(bookings, dayKey), [bookings, dayKey]);
  const merged = useMemo(() => mergeReceptionOverrides(dayBookings, overrides), [dayBookings, overrides]);
  // Poda: el padre ya trajo la versión nueva de una fila confirmada.
  useEffect(() => {
    if (merged.overrides !== overrides) setOverrides(merged.overrides);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [merged.overrides]);

  // [RX-1f] G1: fuera de hoy no hay demora (ni minutos de sala que corran).
  const entries = useMemo(() => receptionEntriesForDay(merged.rows, clock, dayKey), [merged.rows, clock, dayKey]);
  const counters = useMemo(() => receptionCounters(entries), [entries]);
  // Con «Por cobrar» sin `collect` (no debería pasar: el chip no se dibuja) cae en «Todos».
  const owedOnly = filter === "por-cobrar" && collect != null;
  const baseFilter: ReceptionFilter = filter === "por-cobrar" ? "todos" : filter;
  const shown = useMemo(
    () => (owedOnly ? entries.filter((e) => receptionOwes(collect, e.row)) : filterEntries(entries, baseFilter)),
    [entries, owedOnly, baseFilter, collect]
  );
  // «Por cobrar» abre todas las secciones del celular, como cualquier filtro que no es «Todos» («en-sala» es solo
  // eso: un valor ≠ «todos» para `receptionSections`).
  const sections = useMemo(() => receptionSections(shown, owedOnly ? "en-sala" : baseFilter, toggled), [shown, owedOnly, baseFilter, toggled]);
  const owed = useMemo(() => (collect ? receptionOwedSummary(collect, entries.map((e) => e.row)) : null), [collect, entries]);
  const byPractitioner = useMemo(() => new Map(practitioners.map((p) => [p.id, p])), [practitioners]);
  const isToday = dayKey === dayKeyOf(clock);
  const showRoom = roomById != null && Object.keys(roomById).length > 0;

  // [MB-1b · C-MB4] Escritorio chico: la tabla scrollea adentro y el documento no (ver `reception-fit.ts`). Se
  // re-mide al cambiar el tamaño de la ventana o de la vista (filtros que pasan a dos renglones, un aviso nuevo);
  // fijar el alto achica la sección, el ResizeObserver vuelve a disparar y da el mismo valor: no hay bucle.
  const scrollRef = useRef<HTMLDivElement>(null);
  const sectionRef = useRef<HTMLElement>(null);
  const hasRows = shown.length > 0;
  useEffect(() => {
    const el = scrollRef.current;
    if (!el || typeof window.matchMedia !== "function") return;
    const mq = window.matchMedia(RECEPTION_FIT_MQ);
    const apply = () => {
      // MB-Z-F2: lo de abajo se mide (leyenda de la agenda, padding de `main` según Apariencia), no se adivina.
      const section = sectionRef.current;
      const max = mq.matches
        ? receptionScrollMaxHeight(
            window.innerHeight,
            el.getBoundingClientRect().top + window.scrollY,
            section ? measureReceptionBottomGap(el, section) : undefined
          )
        : null;
      const next = max == null ? "" : `${max}px`;
      if (el.style.maxHeight !== next) el.style.maxHeight = next;
    };
    apply();
    window.addEventListener("resize", apply);
    mq.addEventListener?.("change", apply);
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(apply) : null;
    if (sectionRef.current) ro?.observe(sectionRef.current);
    // La leyenda o el chrome (Apariencia → Barra superior) cambian de alto sin que cambie la sección.
    const main = sectionRef.current?.closest("main");
    if (main) ro?.observe(main);
    return () => {
      window.removeEventListener("resize", apply);
      mq.removeEventListener?.("change", apply);
      ro?.disconnect();
    };
  }, [hasRows]);

  async function handleAction(b: BookingDTO, action: ReceptionAction) {
    // SV10b: misma regla que la fila (no muestra botones si `canOperate` del
    // DTO es false); el server lo vuelve a chequear.
    if (!canOperate || !receptionRowOperable(b, viewerPractitionerId)) return;
    const begun = beginReceptionAction(overridesRef.current, b, action, new Date());
    if (!begun.ok) {
      toast.error(begun.error);
      return;
    }
    setOverrides(begun.overrides);
    const after = sortForReception([begun.optimistic], new Date())[0];
    setAnnounce(`${b.patientName}: ${after ? stateTagText(after) : RECEPTION_ACTION_LABEL[action]}`);

    let res: Awaited<ReturnType<typeof markReceptionAction>>;
    try {
      res = await markReceptionAction(b.id, action, b.updatedAt);
    } catch {
      res = { ok: false, error: "No pudimos guardar el cambio. Revisá la conexión y reintentá." };
    }

    if (res.ok) {
      // SV11b: esta pestaña hizo la acción; los avisos no se la repiten.
      noteLocalReception(b.id, res.data);
      const done = commitReceptionAction(overridesRef.current, b.id, res.data);
      setOverrides(done.overrides);
      if (done.booking) {
        onChanged(done.booking);
        offerNote(action, done.booking);
      }
      return;
    }
    const back = rollbackReceptionAction(overridesRef.current, b.id);
    setOverrides(back.overrides);
    setAnnounce(`${b.patientName}: no se guardó el cambio.`);
    if (isStaleError(res.error)) {
      toast.warning("El turno cambió en otra sesión", {
        description: `Actualizamos la lista con lo último de ${b.patientName}. Revisalo y reintentá.`,
      });
      onChanged(back.previous ?? b, { stale: true });
    } else {
      toast.error(res.error);
    }
  }

  function renderRow(e: (typeof shown)[number]) {
    return (
      <ReceptionRow
        key={e.row.id}
        entry={e}
        actions={visibleActions(e.actions, isToday)}
        practitioner={byPractitioner.get(e.row.practitionerId) ?? null}
        now={clock}
        canOperate={canOperate}
        operable={receptionRowOperable(e.row, viewerPractitionerId)}
        pending={!!overrides[e.row.id]?.pending}
        onAction={handleAction}
        onOpen={onOpenBooking}
        room={showRoom ? roomOf(roomById, e.row) : undefined}
        collect={
          collect
            ? {
                copago: receptionCanCollect(collect, e.row),
                owedCents: receptionOwes(collect, e.row) ? receptionOwedCents(e.row) : null,
                onCollect: setCollecting,
              }
            : undefined
        }
      />
    );
  }

  const dayLabel = new Date(`${dayKey}T12:00:00-03:00`).toLocaleDateString("es-AR", {
    weekday: "long",
    day: "numeric",
    month: "long",
    timeZone: "America/Argentina/Buenos_Aires",
  });

  return (
    <section ref={sectionRef} className="rcp" aria-labelledby="rcp-title">
      <style>{RECEPTION_CSS}</style>

      <h2 id="rcp-title" className="rcp-sr">
        Recepción · {dayLabel}
      </h2>

      {/* [RX-1f] Puente al escritorio de Recepción (/sala). Mismo gate que la
          página: módulo `salaEspera` + `agenda.reception`. Es exactamente
          `canOperate` (agenda-client: `canReception = caps.has("agenda.reception")
          && waitingRoomOn`), y sin el módulo esta vista ni se monta. */}
      {canOperate && (
        <div className="rcp-head">
          <Link href="/sala" className="rcp-desk-link">
            Abrir escritorio de Recepción <span aria-hidden>→</span>
          </Link>
        </div>
      )}

      <div className="rcp-counters" role="group" aria-label="Resumen del día">
        <Counter label="En sala ahora" value={String(counters.enSala)} hint={counters.enAtencion ? `${counters.enAtencion} en atención` : undefined} />
        {/* SV10b: subconjunto de "En sala ahora" (siguen en la sala de espera
            hasta que pasan al box), por eso no se resta de ese número. */}
        <Counter label="Llamados" value={String(counters.llamados)} />
        <Counter label="Demorados" value={String(counters.demorados)} warn={counters.demorados > 0} />
        <Counter label="Atendidos" value={`${counters.atendidos}/${counters.total}`} />
      </div>

      <div className="rcp-filters" role="group" aria-label="Filtrar turnos">
        {RECEPTION_FILTERS.map((f) => (
          <button
            key={f.id}
            type="button"
            className="rcp-chip"
            aria-pressed={filter === f.id}
            onClick={() => setFilter(f.id)}
          >
            {f.label} <span className="rcp-chip-n">{counters.byFilter[f.id]}</span>
          </button>
        ))}
        {/* [CF2-RC] Borde punteado como el tag «Por cobrar»: falta algo. [CF2-ZF1] (ZB-7) Mismo rótulo y mismo
            comportamiento que el botón del header de /sala (`porCobrarLabel`): SIEMPRE visible para quien cobra y
            deshabilitado en 0. Antes se ocultaba en 0 y la fila de chips saltaba cada vez que alguien pagaba; activo
            con 0 sigue habilitado para poder soltarlo. */}
        {owed && (
          <button
            type="button"
            className="rcp-chip rcp-chip-owed"
            data-chip="por-cobrar"
            aria-pressed={owedOnly}
            disabled={owed.count === 0 && !owedOnly}
            aria-label={`Por cobrar: ${owed.count} ${owed.count === 1 ? "turno" : "turnos"}, ${formatARS(owed.cents)}`}
            onClick={() => setFilter(owedOnly ? "todos" : "por-cobrar")}
          >
            {porCobrarLabel(owed.count, owed.cents)}
          </button>
        )}
      </div>

      {!canOperate && (
        <p className="rcp-note" role="note">
          Solo lectura: tu usuario no puede marcar llegadas ni atenciones.
        </p>
      )}
      {canOperate && !isToday && (
        <p className="rcp-note" role="note">
          Este día no es hoy: «Llegó», «Llamar» y «En atención» solo se marcan en los turnos del día.
        </p>
      )}

      <div aria-live="polite" className="rcp-sr">
        {announce}
      </div>

      {shown.length === 0 ? (
        <Card style={{ padding: 28, textAlign: "center", color: "var(--navy-500)" }}>
          {entries.length === 0 ? "No hay turnos para este día." : "No hay turnos con este filtro."}
        </Card>
      ) : (
        <>
        <Card className="rcp-d" style={{ padding: 0, overflow: "hidden" }}>
          <div className="rcp-scroll" ref={scrollRef}>
          <table className="rcp-table">
            <caption className="rcp-sr">
              Turnos del {dayLabel}, {owedOnly ? "por cobrar" : RECEPTION_FILTERS.find((f) => f.id === baseFilter)?.label.toLowerCase()}
            </caption>
            <ReceptionHead showRoom={showRoom} canOperate={canOperate} collect={collect != null} />
            <tbody>
              {shown.map(renderRow)}
            </tbody>
          </table>
          </div>
        </Card>

        {/* AS-0d (mbz-recepcion-plegable-390): bajo 640 px, secciones por estado plegables (patrón acordeón: botón
            dentro del heading, `aria-expanded` + `aria-controls`, cuerpo con `hidden`). Se dibujan siempre y el CSS
            elige tabla o secciones: decidirlo con `matchMedia` reordenaba la lista al hidratar (CLS a 390). Las dos
            copias no se ven a la vez: la oculta tiene `display: none` y queda fuera del árbol de accesibilidad. */}
        <div className="rcp-m">
          {sections.map((s) => {
            const head = `${uid}-h-${s.id}`;
            const body = `${uid}-b-${s.id}`;
            return (
              <section key={s.id} className="rcp-sec" data-section={s.id} aria-labelledby={head}>
                <h3 className="rcp-sec-h" id={head}>
                  <button
                    type="button"
                    className="rcp-sec-btn"
                    aria-expanded={s.open}
                    aria-controls={body}
                    onClick={() => setToggled((t) => ({ ...t, [s.id]: !s.open }))}
                  >
                    <span className="rcp-sec-label">{s.label}</span>
                    {/* El número visible es decorativo; el lector oye «Por llegar, 10 turnos» (sin «Por llegar10»). */}
                    <span className="rcp-sr">, {s.entries.length} {s.entries.length === 1 ? "turno" : "turnos"}</span>
                    <span className="rcp-sec-n k-mono" aria-hidden="true">
                      {s.entries.length}
                    </span>
                    <IconChevD size={18} />
                  </button>
                </h3>
                <div id={body} className="rcp-sec-body" hidden={!s.open}>
                  <table className="rcp-table">
                    <caption className="rcp-sr">
                      {s.label}, {dayLabel}
                    </caption>
                    <ReceptionHead showRoom={showRoom} canOperate={canOperate} collect={collect != null} />
                    <tbody>{s.entries.map(renderRow)}</tbody>
                  </table>
                </div>
              </section>
            );
          })}
        </div>
        </>
      )}

      {collect && (
        <CollectModal
          booking={collecting}
          practitionerName={collecting ? (byPractitioner.get(collecting.practitionerId)?.name ?? null) : null}
          onClose={() => setCollecting(null)}
          {...(collecting ? receptionCollectHandlers(collecting, onChanged, toast.warning) : { onSaved: () => {}, onStale: () => {} })}
        />
      )}
    </section>
  );
}

function ReceptionHead({ showRoom, canOperate, collect }: { showRoom: boolean; canOperate: boolean; collect: boolean }) {
  return (
    <thead>
      <tr>
        <th scope="col">Hora</th>
        <th scope="col">Paciente</th>
        <th scope="col">Servicio</th>
        <th scope="col">Profesional</th>
        {showRoom && <th scope="col">Sala</th>}
        <th scope="col">Estado</th>
        <th scope="col">Espera</th>
        {collect && <th scope="col">Cobro</th>}
        {canOperate && (
          <th scope="col" style={{ textAlign: "right" }}>
            Acciones
          </th>
        )}
      </tr>
    </thead>
  );
}

function roomOf(roomById: Readonly<Record<string, { name: string }>> | null, b: BookingDTO): { name: string } | null {
  const name = roomNameOf(roomById, b);
  return name ? { name } : null;
}

function Counter({ label, value, hint, warn = false }: { label: string; value: string; hint?: string; warn?: boolean }) {
  return (
    <div className="rcp-counter" data-warn={warn || undefined}>
      <div className="rcp-counter-label">{label}</div>
      <div className="rcp-counter-value k-mono">{value}</div>
      {hint && <div className="rcp-counter-hint">{hint}</div>}
    </div>
  );
}

// CSS local de la vista (mismo patrón que `payers-editor.tsx`): la tabla pasa
// a cards debajo de 640 px. Tokens del design system, sin colores nuevos.
const RECEPTION_CSS = `
.rcp { display: grid; gap: 12px; }
.rcp-sr { position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; border: 0; }
.rcp-head { display: flex; justify-content: flex-end; }
.rcp-desk-link { display: inline-flex; align-items: center; gap: 6px; min-height: 32px; padding: 6px 12px; border-radius: 999px; font-size: 12.5px; font-weight: 600; color: var(--sky-700); border: 1px solid rgba(15,30,51,0.12); background: var(--card-bg); text-decoration: none; }
.rcp-desk-link:hover { border-color: var(--sky-700); }
.rcp-desk-link:focus-visible { outline: 2px solid var(--sky-700); outline-offset: 2px; }
.rcp-counters { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 10px; }
.rcp-counter { background: var(--card-bg); border: 1px solid rgba(15,30,51,0.06); border-radius: var(--r-md); padding: 10px 14px; }
.rcp-counter[data-warn] { border-color: var(--warn-border); background: var(--warn-bg); }
.rcp-counter-label { font-size: 10px; font-weight: 700; letter-spacing: 0.06em; text-transform: uppercase; color: var(--navy-300); }
.rcp-counter-value { font-size: 22px; font-weight: 700; color: var(--navy-900); line-height: 1.2; }
.rcp-counter-hint { font-size: 11px; color: var(--navy-500); }
.rcp-filters { display: flex; flex-wrap: wrap; gap: 6px; }
.rcp-chip { display: inline-flex; align-items: center; gap: 6px; padding: 6px 12px; border-radius: 999px; font-size: 12.5px; font-weight: 600; border: 1px solid rgba(15,30,51,0.12); background: #fff; color: var(--navy-700); cursor: pointer; }
.rcp-chip[aria-pressed="true"] { background: var(--navy-900); border-color: var(--navy-900); color: #fff; }
.rcp-chip-n { font-family: "JetBrains Mono", ui-monospace, monospace; font-size: 11px; opacity: 0.75; }
.rcp-note { margin: 0; font-size: 12.5px; color: var(--navy-500); }
.rcp-table { width: 100%; border-collapse: collapse; font-size: 13px; }
.rcp-table thead th { padding: 12px 14px; text-align: left; font-size: 10px; font-weight: 700; color: var(--navy-300); letter-spacing: 0.06em; text-transform: uppercase; border-bottom: 1px solid rgba(15,30,51,0.06); }
.rcp-row > td, .rcp-row > th { padding: 10px 14px; border-bottom: 1px solid rgba(15,30,51,0.04); vertical-align: middle; text-align: left; font-weight: inherit; }
.rcp-row[data-highlight] { background: var(--warn-bg); box-shadow: inset 3px 0 0 var(--warn-fg); }
.rcp-time { font-weight: 700; color: var(--navy-700); white-space: nowrap; }
.rcp-patient { min-width: 140px; }
.rcp-link { background: none; border: none; padding: 0; font: inherit; font-weight: 600; color: var(--navy-900); cursor: pointer; text-align: left; }
.rcp-link:hover { text-decoration: underline; }
.rcp-guest { margin-left: 6px; font-size: 10px; font-weight: 700; color: var(--navy-500); border: 1px solid rgba(15,30,51,0.15); border-radius: 999px; padding: 1px 6px; white-space: nowrap; }
.rcp-service { display: inline-flex; align-items: center; gap: 8px; min-width: 0; max-width: 220px; color: var(--navy-700); }
.rcp-dot { width: 10px; height: 10px; border-radius: 999px; flex-shrink: 0; }
.rcp-ellipsis { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.rcp-tag { display: inline-flex; align-items: center; gap: 4px; font-size: 11px; font-weight: 700; padding: 3px 9px; border-radius: 999px; white-space: nowrap; }
.rcp-wait { font-size: 12px; color: var(--navy-700); white-space: nowrap; }
.rcp-cobro-in { display: inline-flex; align-items: center; gap: 8px; white-space: nowrap; color: var(--navy-700); }
.rcp-cobro-in:empty::before { content: "—"; color: var(--navy-300); }
.rcp-chip-owed[aria-pressed="false"] { border-style: dashed; }
.rcp-chip-owed:disabled { cursor: default; color: var(--navy-500); }
.rcp-actions { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 6px; }
.rcp-btn { display: inline-flex; align-items: center; padding: 6px 11px; min-height: 32px; border-radius: 999px; font-size: 12px; font-weight: 600; border: 1px solid rgba(15,30,51,0.14); background: #fff; color: var(--navy-900); cursor: pointer; white-space: nowrap; }
.rcp-btn-primary { background: var(--sky-700); border-color: var(--sky-700); color: #fff; }
.rcp-btn-ghost { background: transparent; color: var(--navy-700); }
.rcp-btn:disabled { opacity: 0.5; cursor: not-allowed; } .rcp-row[aria-busy=true] .rcp-btn { cursor: progress; }
.rcp-btn:focus-visible, .rcp-chip:focus-visible, .rcp-link:focus-visible, .rcp-sec-btn:focus-visible { outline: 2px solid var(--sky-700); outline-offset: 2px; }
/* AS-0d: secciones plegables, solo bajo 640 (ver la regla de abajo). */
.rcp-m { display: none; }
.rcp-sec { background: var(--card-bg); border-radius: var(--r-lg); box-shadow: var(--shadow-card); overflow: hidden; }
.rcp-sec-h { margin: 0; font: inherit; }
.rcp-sec-btn { display: flex; align-items: center; gap: 8px; width: 100%; min-height: 44px; padding: 0 12px 0 14px; border: none; background: transparent; font: inherit; font-size: 13px; font-weight: 700; color: var(--navy-900); text-align: left; cursor: pointer; }
.rcp-sec-label { flex: 1 1 auto; min-width: 0; }
.rcp-sec-n { font-size: 11px; font-weight: 700; min-width: 22px; text-align: center; padding: 1px 7px; border-radius: 999px; background: rgba(15,30,51,0.06); color: var(--navy-700); }
.rcp-sec-btn svg { flex-shrink: 0; color: var(--navy-500); }
.rcp-sec-btn[aria-expanded="false"] svg { transform: rotate(-90deg); }
.rcp-sec-body { border-top: 1px solid rgba(15,30,51,0.06); }
.rcp-sec-body[hidden] { display: none !important; }
.rcp-sec .rcp-row:last-child { border-bottom: none; }

/* [MB-1b · C-MB4] Escritorio chico (1366/1024 × 625 en el navegador, 695 en la PWA). KPIs en una línea (franja de
   ~38 px; antes ~75), el link al escritorio de Recepción a la derecha de los filtros (antes un renglón propio) y
   filas de ~42 px: con la toolbar de la agenda arriba entran ≥ 6 filas a 625 y ≥ 8 a 695. La tabla scrollea adentro
   con el encabezado sticky (el alto lo fija reception-fit.ts). Monitores altos y celular: como siempre. */
@media (min-width: 1024px) and (max-height: 820px) {
  .rcp { grid-template-columns: minmax(0, 1fr) auto; gap: 10px 12px; }
  .rcp > * { grid-column: 1 / -1; }
  .rcp-counters { grid-row: 1; }
  .rcp-filters { grid-row: 2; grid-column: 1; }
  .rcp-head { grid-row: 2; grid-column: 2; align-self: center; }
  .rcp-counter { display: flex; align-items: baseline; gap: 8px; min-width: 0; padding: 6px 12px; }
  .rcp-counter-label, .rcp-counter-hint { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; min-width: 0; }
  .rcp-counter-value { font-size: 18px; flex-shrink: 0; }
  .rcp-table thead th { padding-top: 8px; padding-bottom: 8px; }
  .rcp-row > td, .rcp-row > th { padding-top: 5px; padding-bottom: 5px; }
  .rcp-scroll { overflow: auto; overscroll-behavior: contain; }
  .rcp-scroll thead th { position: sticky; top: 0; z-index: 1; background: var(--card-bg); }
}

/* [MB-1b] Táctil: 44 px mínimos bajo 768 (AGENTS §5). Entre 640 y 767 sigue la tabla, con filas más altas. */
@media (max-width: 767px) {
  .rcp-btn, .rcp-chip, .rcp-desk-link { min-height: 44px; }
  .rcp-btn { padding: 8px 14px; }
  /* inline-block (no flex) para que el nombre largo siga cortando con «…»; el title lo muestra entero. */
  .rcp-link { display: inline-block; vertical-align: middle; line-height: 44px; max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
}

@media (max-width: 639px) {
  /* MB-Z-F2: a 390 los KPIs 2×2 (~130 px) + los filtros en dos renglones bajaban la 1.ª fila a y≈680, debajo del
     pliegue. Ahora los KPIs son una franja de una línea («rótulo valor») y los filtros una fila; las dos scrollean de
     costado si no entran (los chips son botones: el foco los trae a la vista). */
  .rcp { gap: 8px; }
  .rcp-d { display: none; }
  .rcp-m { display: grid; gap: 8px; }
  .rcp-counters { display: flex; gap: 6px; overflow-x: auto; overscroll-behavior-x: contain; scrollbar-width: none; }
  .rcp-counter { flex: 0 0 auto; display: flex; align-items: baseline; gap: 6px; padding: 6px 10px; }
  .rcp-counter-label, .rcp-counter-hint { white-space: nowrap; }
  .rcp-counter-value { font-size: 16px; }
  .rcp-filters { flex-wrap: nowrap; overflow-x: auto; overscroll-behavior-x: contain; scrollbar-width: none; }
  .rcp-chip { flex-shrink: 0; }
  .rcp-table, .rcp-table tbody { display: block; }
  .rcp-table thead { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); }
  /* G8 (VX0-b): card de 2 líneas, «hora + paciente» arriba y «servicio · profesional · estado · espera» abajo, con
     las acciones a la derecha. Antes cada celda era una línea con su rótulo en mayúsculas (~140 px por turno: 10
     turnos = 1.500 px). Flex con «order»: el «::before» de la fila (ancho 100 %, alto 0) fuerza el corte de línea
     entre las dos; las celdas siguen siendo «td»/«th» de la misma fila (la tabla no cambia para el lector). */
  .rcp-row { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 8px; padding: 10px 12px; border-bottom: 1px solid rgba(15,30,51,0.06); }
  .rcp-row::before { content: ""; order: 2; flex-basis: 100%; height: 0; }
  .rcp-row > td, .rcp-row > th { display: block; padding: 0; border: none; min-width: 0; }
  .rcp-row > .rcp-time { order: 0; font-size: 15px; }
  .rcp-row > .rcp-patient { order: 0; flex: 1 1 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .rcp-row > .rcp-actions-cell { order: 1; margin-left: auto; max-width: 60%; }
  .rcp-row > td:not(.rcp-time):not(.rcp-actions-cell) { order: 3; font-size: 12px; color: var(--navy-500); max-width: 100%; }
  .rcp-row > td:not(.rcp-time):not(.rcp-actions-cell) + td:not(.rcp-actions-cell)::before { content: "· "; color: var(--navy-300); }
  .rcp-row .rcp-service { max-width: 160px; vertical-align: middle; }
  .rcp-actions { justify-content: flex-end; }
}
`;
