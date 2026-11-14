"use client";

import { Fragment, useEffect, useId, useMemo, useRef, useState } from "react";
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
import { ReceptionCard } from "./reception-card";
import { receptionViewEntries, type ReceptionViewFilter } from "./reception-next";
import { useUiTier } from "@/components/layout/ui-prefs-context";
import styles from "./reception.module.css";
import { noteLocalReception } from "@/lib/arrival-local-notes";
import { useAttendedNoteToast } from "./use-attended-note-toast";
import { measureReceptionBottomGap, receptionFitMaxHeight } from "./reception-fit";
import { receptionSections, type ReceptionSectionId } from "./reception-sections";
import { receptionRowOperable } from "./reception-operable";
import { formatARS } from "@/lib/format";
import { porCobrarLabel } from "@/lib/copago-owed";
import {
  receptionCanCollect,
  receptionCollectHandlers,
  receptionOwedCents,
  receptionOwedSummary,
  receptionOwes,
  receptionOwesAny,
  sectionFeeDebtCents,
  type ReceptionCollect,
} from "./reception-collect";
import {
  FeeCollectHost,
  feeDueChipLabel,
  feeDueOf,
  receptionActionWithFee,
  useFeeDues,
  useReceptionFeeAsk,
  type FeeCollectTarget,
} from "./fee-due-chip";
import { feeSuccessText } from "../booking-drawer/fee-prompt-copy";

/**
 * [CF2-RC] El modal «Registrar cobro» del drawer, en su propio chunk (`ssr:false`): el picker y el modal bajan recién
 * cuando alguien toca «Cobrar» (mismo patrón que `billing-rows.tsx`). Con `onStale` (CF2) el aviso de turno viejo
 * lo da Recepción y la lista se refresca, en vez del copy del drawer.
 */
const CollectModal = dynamic(() => import("../booking-drawer/collect-modal").then((m) => m.CollectModal), {
  ssr: false,
});

/** Filtro de la vista: los de `RECEPTION_FILTERS`, «Por cobrar» (CF2-RC, solo con `collect`) y «Demorados» (MB2-REC). */
type ViewFilter = ReceptionViewFilter;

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
 * - [MB2-REC] (C-MB2-T, C-MB2-D, D-MB2-10, R-MB-01/07): en escritorio, tabla con el botón del próximo estado + «⋯»
 *   (`ReceptionRow`); en tablet (768-1023 y el modo tablet forzado) y en el celular, cards por sección con lo mismo
 *   (`ReceptionCard`) y los chips de filtro como franja de KPIs (+ «Demorados» y «Atendidos n/N»). Las dos copias se
 *   dibujan siempre y el CSS de tier (`reception.module.css`, plugin `postcss-ui-tier`) elige una; `useUiTier()` solo
 *   decide el comportamiento: el ajuste de alto de la tabla corre con tier desktop.
 * - BC3 · AUS-U2 (C-AUS9, C-AUS3): con `collect`, chip «Debe $X» (cargos por ausencia pendientes del paciente,
 *   `useFeeDues` → `getPatientFeeDues`) en la columna «Cobro»; tocarlo abre el cobro del cargo en un chunk diferido
 *   (`FeeCollectHost`). «Ausente» pasa por la pregunta del cargo (`receptionActionWithFee`, hook de AUS-U1): si el server
 *   devuelve `feePrompt` (0 filas) se pregunta DESPUÉS de que la llamada volvió y se reenvía con `{ fee }`.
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
  deskLink = true,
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
  /**
   * [MB2-ZF1] (ZB-M5, hallazgos 22 y 50) Dibujar acá «Abrir escritorio de Recepción». La agenda pasa `false`: el link va
   * en su barra (2.ª fila, ≥ 768), fuera de la fila de chips, donde le sacaba lugar a «Por cobrar · n · $ …»; bajo 768
   * no va (la barra inferior ya tiene «Sala»).
   */
  deskLink?: boolean;
}) {
  const toast = useToast();
  const offerNote = useAttendedNoteToast(clinicalNoteViewer);
  const [filter, setFilter] = useState<ViewFilter>("todos");
  // [CF2-RC] fila con el modal de cobro abierto (null = cerrado; el modal queda montado para la animación de salida).
  const [collecting, setCollecting] = useState<BookingDTO | null>(null);
  // BC3 · AUS-U2: paciente con el cobro del cargo abierto (null = cerrado).
  const [feeTarget, setFeeTarget] = useState<FeeCollectTarget | null>(null);
  const askFee = useReceptionFeeAsk();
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
  // BC3 · AUS-U2: «Debe $X» por paciente. Las filas del padre (no las optimistas): un re-listado vuelve a pedir.
  const { dues: feeDues, refresh: refreshFeeDues } = useFeeDues(dayBookings, collect != null);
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
  const baseFilter: ReceptionFilter = filter === "por-cobrar" || filter === "demorados" ? "todos" : filter;
  const viewFilter: ReceptionViewFilter = filter === "por-cobrar" && !owedOnly ? "todos" : filter;
  const shown = useMemo(
    // ZB-5: «Por cobrar» también trae a quien debe un cargo por ausencia (el chip «Debe $X»).
    () => receptionViewEntries(entries, viewFilter, collect ? (e) => receptionOwesAny(collect, e.row, feeDues) : null),
    [entries, viewFilter, collect, feeDues]
  );
  // «Por cobrar» y «Demorados» abren todas las secciones de las cards, como cualquier filtro que no es «Todos»
  // («en-sala» es solo eso: un valor ≠ «todos» para `receptionSections`).
  const sections = useMemo(
    () => receptionSections(shown, viewFilter === baseFilter ? baseFilter : "en-sala", toggled),
    [shown, viewFilter, baseFilter, toggled]
  );
  const owed = useMemo(() => (collect ? receptionOwedSummary(collect, entries.map((e) => e.row), feeDues) : null), [collect, entries, feeDues]);
  const byPractitioner = useMemo(() => new Map(practitioners.map((p) => [p.id, p])), [practitioners]);
  const isToday = dayKey === dayKeyOf(clock);
  const showRoom = roomById != null && Object.keys(roomById).length > 0;

  // [MB-1b · C-MB4] Escritorio chico: la tabla scrollea adentro y el documento no (ver `reception-fit.ts`). Se
  // re-mide al cambiar el tamaño de la ventana o de la vista (filtros que pasan a dos renglones, un aviso nuevo);
  // fijar el alto achica la sección, el ResizeObserver vuelve a disparar y da el mismo valor: no hay bucle.
  // [MB2-REC · C-MB2-TIER] El ancho lo decide `useUiTier()` (mismo corte que el CSS, con el modo tablet forzado): en
  // tablet y celular la tabla está oculta y el documento scrollea; antes un `matchMedia` de ancho la medía igual.
  const tier = useUiTier();
  const scrollRef = useRef<HTMLDivElement>(null);
  const sectionRef = useRef<HTMLElement>(null);
  const hasRows = shown.length > 0;
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const apply = () => {
      // MB-Z-F2: lo de abajo se mide (leyenda de la agenda, padding de `main` según Apariencia), no se adivina.
      const section = sectionRef.current;
      const max =
        tier === "desktop"
          ? receptionFitMaxHeight(tier, window.innerHeight, el.getBoundingClientRect().top + window.scrollY, section ? measureReceptionBottomGap(el, section) : undefined)
          : null;
      const next = max == null ? "" : `${max}px`;
      if (el.style.maxHeight !== next) el.style.maxHeight = next;
    };
    apply();
    if (tier !== "desktop") return;
    window.addEventListener("resize", apply);
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(apply) : null;
    if (sectionRef.current) ro?.observe(sectionRef.current);
    // La leyenda o el chrome (Apariencia → Barra superior) cambian de alto sin que cambie la sección.
    const main = sectionRef.current?.closest("main");
    if (main) ro?.observe(main);
    return () => {
      window.removeEventListener("resize", apply);
      ro?.disconnect();
    };
  }, [hasRows, tier]);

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

    // BC3 (C-AUS3): «Ausente» con multa vuelve con `feePrompt` sin escribir; se pregunta acá, con la fila todavía en
    // vuelo (botones deshabilitados), y se reenvía con la respuesta. Las otras acciones nunca preguntan.
    let res: Awaited<ReturnType<typeof markReceptionAction>> | { ok: false; error: string };
    let fee: Parameters<typeof feeSuccessText>[0] = null;
    try {
      const out = await receptionActionWithFee((extra) => markReceptionAction(b.id, action, b.updatedAt, extra), askFee);
      res = out.res;
      fee = out.fee ? { decision: out.fee } : null;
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
      const charged = feeSuccessText(fee);
      if (charged) toast.success(`${b.patientName} · ausente`, { description: charged });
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

  function rowProps(e: (typeof shown)[number]) {
    return {
      entry: e,
      actions: visibleActions(e.actions, isToday),
      practitioner: byPractitioner.get(e.row.practitionerId) ?? null,
      now: clock,
      canOperate,
      operable: receptionRowOperable(e.row, viewerPractitionerId),
      pending: !!overrides[e.row.id]?.pending,
      onAction: handleAction,
      onOpen: onOpenBooking,
      room: showRoom ? roomOf(roomById, e.row) : undefined,
      collect: collect
        ? {
            copago: receptionCanCollect(collect, e.row),
            owedCents: receptionOwes(collect, e.row) ? receptionOwedCents(e.row) : null,
            onCollect: setCollecting,
          }
        : undefined,
    };
  }

  // BC3 · AUS-U2: el chip solo para quien cobra (las deudas ya vienen recortadas por rol); abre el cobro del cargo.
  function feeDueProps(row: BookingDTO) {
    const due = collect ? feeDueOf(feeDues, row.patientId) : null;
    if (!due || !row.patientId) return null;
    const patientId = row.patientId;
    return { due, onOpen: () => setFeeTarget({ patientId, patientName: row.patientName }) };
  }

  function renderRow(e: (typeof shown)[number]) {
    return (
      <ReceptionRow
        key={e.row.id}
        {...rowProps(e)}
        feeDue={feeDueProps(e.row)}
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
    <section ref={sectionRef} className={`rcp ${styles.root}`} aria-labelledby="rcp-title">
      <style>{RECEPTION_CSS}</style>

      <h2 id="rcp-title" className="rcp-sr">
        Recepción · {dayLabel}
      </h2>

      {/* [RX-1f] Puente al escritorio de Recepción (/sala). Mismo gate que la
          página: módulo `salaEspera` + `agenda.reception`. Es exactamente
          `canOperate` (agenda-client: `canReception = caps.has("agenda.reception")
          && waitingRoomOn`), y sin el módulo esta vista ni se monta. */}
      {canOperate && deskLink && (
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
          <Fragment key={f.id}>
            <button type="button" className="rcp-chip" aria-pressed={filter === f.id} onClick={() => setFilter(f.id)}>
              {f.label} <span className="rcp-chip-n">{counters.byFilter[f.id]}</span>
              {/* MB2-REC: en tablet y celular los contadores se van y este chip es el KPI «Atendidos n/N» (el «/N» solo
                  se ve ahí; en escritorio ya está el contador). */}
              {f.id === "atendidos" && <span className="rcp-chip-of">/{counters.total}</span>}
            </button>
            {/* MB2-REC: «Demorados» como chip (después de «Por llegar», que los incluye): el KPI que filtra. Siempre
                visible y deshabilitado en 0, como «Por cobrar» (la fila de chips no salta, CF2-ZF1). */}
            {f.id === "por-llegar" && (
              <button
                type="button"
                className="rcp-chip"
                data-chip="demorados"
                aria-pressed={filter === "demorados"}
                data-warn={counters.demorados > 0 || undefined}
                disabled={counters.demorados === 0 && filter !== "demorados"}
                onClick={() => setFilter(filter === "demorados" ? "todos" : "demorados")}
              >
                Demorados <span className="rcp-chip-n">{counters.demorados}</span>
              </button>
            )}
          </Fragment>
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
              Turnos del {dayLabel},{" "}
              {owedOnly ? "por cobrar" : filter === "demorados" ? "demorados" : RECEPTION_FILTERS.find((f) => f.id === baseFilter)?.label.toLowerCase()}
            </caption>
            <ReceptionHead showRoom={showRoom} canOperate={canOperate} collect={collect != null} />
            <tbody>
              {shown.map(renderRow)}
            </tbody>
          </table>
          </div>
        </Card>

        {/* AS-0d (mbz-recepcion-plegable-390): secciones por estado plegables (patrón acordeón: botón dentro del
            heading, `aria-expanded` + `aria-controls`, cuerpo con `hidden`). MB2-REC: con cards (`ReceptionCard`) y en
            todo lo que no es escritorio (≤ 1023 y el tablet forzado; antes solo bajo 640, con la fila de la tabla
            re-maquetada). Se dibujan siempre y el CSS elige tabla o secciones: decidirlo con `matchMedia` reordenaba la
            lista al hidratar (CLS a 390). Las dos copias no se ven a la vez: la oculta tiene `display: none` y queda
            fuera del árbol de accesibilidad. */}
        <div className="rcp-m">
          {sections.map((s) => {
            const head = `${uid}-h-${s.id}`;
            const body = `${uid}-b-${s.id}`;
            // ZB-20: plegada, la cabecera avisa que alguien debe un cargo (sin abrirla no se veía el chip).
            const sectionDebt = !s.open && collect ? sectionFeeDebtCents(s.entries.map((e) => e.row), feeDues) : 0;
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
                    <span className="rcp-sec-label">
                      {s.label}
                      {sectionDebt > 0 && (
                        <span className="rcp-sec-debt" data-section-fee-due="">
                          {" "}
                          · {feeDueChipLabel(sectionDebt)}
                        </span>
                      )}
                    </span>
                    {/* El número visible es decorativo; el lector oye «Por llegar, 10 turnos» (sin «Por llegar10»). */}
                    <span className="rcp-sr">, {s.entries.length} {s.entries.length === 1 ? "turno" : "turnos"}</span>
                    <span className="rcp-sec-n k-mono" aria-hidden="true">
                      {s.entries.length}
                    </span>
                    <IconChevD size={18} />
                  </button>
                </h3>
                <div id={body} className="rcp-sec-body" hidden={!s.open}>
                  <div className="rcp-grid">
                    {s.entries.map((e) => (
                      <ReceptionCard key={e.row.id} {...rowProps(e)} feeDue={feeDueProps(e.row)} />
                    ))}
                  </div>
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
      {collect && <FeeCollectHost target={feeTarget} onClose={() => setFeeTarget(null)} onCollected={refreshFeeDues} />}
    </section>
  );
}

function ReceptionHead({ showRoom, canOperate, collect }: { showRoom: boolean; canOperate: boolean; collect: boolean }) {
  return (
    <thead>
      <tr>
        <th scope="col">Hora</th>
        <th scope="col">Paciente</th>
        {/* MB2-REC: bajo 1280 estas tres salen (CSS) y servicio · profesional van debajo del nombre. */}
        <th scope="col" className="rcp-c-svc">
          Servicio
        </th>
        <th scope="col" className="rcp-c-pro">
          Profesional
        </th>
        {showRoom && <th scope="col">Sala</th>}
        <th scope="col">Estado</th>
        <th scope="col" className="rcp-c-wait">
          Espera
        </th>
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

// CSS local de la vista (mismo patrón que `payers-editor.tsx`). Tokens del design system, sin colores nuevos.
// MB2-REC: lo que depende del tier (cards en tablet y celular, KPIs como chips, el ajuste del escritorio chico) vive en
// `reception.module.css`: el plugin de tier no ve este string (E7). Acá queda lo de escritorio y el teléfono por ancho.
const RECEPTION_CSS = `
.rcp { display: grid; gap: 12px; }
.rcp-sr { position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; border: 0; }
.rcp-head { display: flex; justify-content: flex-end; }
.rcp-desk-link { display: inline-flex; align-items: center; gap: 6px; min-height: 32px; padding: 6px 12px; border-radius: 999px; font-size: 12.5px; font-weight: 600; color: var(--sky-700); border: 1px solid rgba(15,30,51,0.12); background: var(--card-bg); text-decoration: none; white-space: nowrap; }
.rcp-desk-link:hover { border-color: var(--sky-700); }
.rcp-desk-link:focus-visible { outline: 2px solid var(--sky-700); outline-offset: 2px; }
.rcp-counters { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 10px; }
.rcp-counter { background: var(--card-bg); border: 1px solid rgba(15,30,51,0.06); border-radius: var(--r-md); padding: 10px 14px; }
.rcp-counter[data-warn] { border-color: var(--warn-border); background: var(--warn-bg); }
.rcp-counter-label { font-size: 10px; font-weight: 700; letter-spacing: 0.06em; text-transform: uppercase; color: var(--navy-300); }
.rcp-counter-value { font-size: 22px; font-weight: 700; color: var(--navy-900); line-height: 1.2; }
.rcp-counter-hint { font-size: 11px; color: var(--navy-500); }
.rcp-filters { display: flex; flex-wrap: wrap; gap: 6px; min-width: 0; }
.rcp-chip { display: inline-flex; align-items: center; gap: 6px; padding: 6px 12px; border-radius: 999px; font-size: 12.5px; font-weight: 600; border: 1px solid rgba(15,30,51,0.12); background: #fff; color: var(--navy-700); cursor: pointer; white-space: nowrap; }
.rcp-chip[aria-pressed="true"] { background: var(--navy-900); border-color: var(--navy-900); color: #fff; }
.rcp-chip[data-warn][aria-pressed="false"] { border-color: var(--warn-border); background: var(--warn-bg); }
.rcp-chip-n { font-family: "JetBrains Mono", ui-monospace, monospace; font-size: 11px; opacity: 0.75; }
.rcp-chip-of { display: none; font-family: "JetBrains Mono", ui-monospace, monospace; font-size: 11px; margin-left: -6px; }
.rcp-note { margin: 0; font-size: 12.5px; color: var(--navy-500); }
.rcp-table { width: 100%; border-collapse: collapse; font-size: 13px; }
.rcp-table thead th { padding: 12px 14px; text-align: left; font-size: 10px; font-weight: 700; color: var(--navy-300); letter-spacing: 0.06em; text-transform: uppercase; border-bottom: 1px solid rgba(15,30,51,0.06); white-space: nowrap; }
.rcp-row > td, .rcp-row > th { padding: 10px 14px; border-bottom: 1px solid rgba(15,30,51,0.04); vertical-align: middle; text-align: left; font-weight: inherit; }
.rcp-row[data-highlight] { background: var(--warn-bg); box-shadow: inset 3px 0 0 var(--warn-fg); }
.rcp-time { font-weight: 700; color: var(--navy-700); white-space: nowrap; }
.rcp-patient { min-width: 140px; }
.rcp-pline { display: flex; align-items: center; min-width: 0; }
.rcp-link { display: inline-flex; align-items: center; max-width: 100%; min-width: 0; background: none; border: none; padding: 0; font: inherit; font-weight: 600; color: var(--navy-900); cursor: pointer; text-align: left; }
.rcp-link-t { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.rcp-link:hover .rcp-link-t { text-decoration: underline; }
.rcp-sub { display: none; }
.rcp-guest { flex-shrink: 0; margin-left: 6px; font-size: 10px; font-weight: 700; color: var(--navy-500); border: 1px solid rgba(15,30,51,0.15); border-radius: 999px; padding: 1px 6px; white-space: nowrap; }
.rcp-service { display: inline-flex; align-items: center; gap: 8px; min-width: 0; max-width: 220px; color: var(--navy-700); }
.rcp-dot { width: 10px; height: 10px; border-radius: 999px; flex-shrink: 0; }
.rcp-ellipsis { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.rcp-tag { display: inline-flex; align-items: center; gap: 4px; font-size: 11px; font-weight: 700; padding: 3px 9px; border-radius: 999px; white-space: nowrap; }
.rcp-wait { font-size: 12px; color: var(--navy-700); white-space: nowrap; }
.rcp-cobro-in { display: inline-flex; align-items: center; gap: 8px; white-space: nowrap; color: var(--navy-700); }
.rcp-cobro-in:empty::before { content: "—"; color: var(--navy-300); }
.rcp-chip-owed[aria-pressed="false"] { border-style: dashed; }
/* BC3 · AUS-U2: «Debe $X» (cargo por ausencia): borde punteado ámbar + texto, nunca solo color. */
.rcp-fee { display: inline-flex; align-items: center; min-height: 28px; padding: 3px 10px; border-radius: 999px; font: inherit; font-size: 11px; font-weight: 700; white-space: nowrap; border: 1px dashed var(--warn-border); background: var(--warn-bg); color: var(--warn-fg); }
button.rcp-fee { cursor: pointer; }
button.rcp-fee:focus-visible { outline: 2px solid var(--sky-700); outline-offset: 2px; }
.rcp-chip:disabled { cursor: default; color: var(--navy-500); }
.rcp-actions { display: flex; flex-wrap: nowrap; align-items: center; justify-content: flex-end; gap: 6px; }
.rcp-btn { display: inline-flex; align-items: center; justify-content: center; padding: 6px 11px; min-height: 32px; border-radius: 999px; font: inherit; font-size: 12px; font-weight: 600; border: 1px solid rgba(15,30,51,0.14); background: #fff; color: var(--navy-900); cursor: pointer; white-space: nowrap; }
.rcp-btn-primary { background: var(--sky-700); border-color: var(--sky-700); color: #fff; }
.rcp-more { width: 32px; padding: 0; background: transparent; color: var(--navy-500); }
.rcp-more[aria-expanded="true"] { background: var(--bg-panel); color: var(--navy-900); }
.rcp-btn:disabled { opacity: 0.5; cursor: not-allowed; } .rcp-row[aria-busy=true] .rcp-btn, .rcp-card[aria-busy=true] .rcp-btn { cursor: progress; }
.rcp-btn:focus-visible, .rcp-chip:focus-visible, .rcp-link:focus-visible, .rcp-sec-btn:focus-visible { outline: 2px solid var(--sky-700); outline-offset: 2px; }
/* AS-0d: secciones plegables de las cards (tablet y celular; las muestra reception.module.css). */
.rcp-m { display: none; }
.rcp-sec { background: var(--card-bg); border-radius: var(--r-lg); box-shadow: var(--shadow-card); overflow: hidden; }
.rcp-sec-h { margin: 0; font: inherit; }
.rcp-sec-btn { display: flex; align-items: center; gap: 8px; width: 100%; min-height: 44px; padding: 0 12px 0 14px; border: none; background: transparent; font: inherit; font-size: 13px; font-weight: 700; color: var(--navy-900); text-align: left; cursor: pointer; }
.rcp-sec-label { flex: 1 1 auto; min-width: 0; }
.rcp-sec-debt { font-size: 12px; font-weight: 700; color: var(--warn-fg); }
.rcp-sec-n { font-size: 11px; font-weight: 700; min-width: 22px; text-align: center; padding: 1px 7px; border-radius: 999px; background: rgba(15,30,51,0.06); color: var(--navy-700); }
.rcp-sec-btn svg { flex-shrink: 0; color: var(--navy-500); }
.rcp-sec-btn[aria-expanded="false"] svg { transform: rotate(-90deg); }
.rcp-sec-body { border-top: 1px solid rgba(15,30,51,0.06); }
.rcp-sec-body[hidden] { display: none !important; }

/* [MB2-REC · C-MB2-D] Escritorio bajo 1280 (1024 y 1280 con sidebar): Servicio, Profesional y Espera salen de la tabla
   (servicio · profesional pasan a la línea de abajo del nombre; los minutos ya están en el tag del estado) y el nombre
   toma lo que queda con «…» y su title. A 1024 la tabla medía 1038 px en 918 y Acciones quedaba afuera (R-MB-01). La
   tabla solo se ve en escritorio (en tablet y celular van las cards), así que este corte por ancho no choca con el tier. */
@media (max-width: 1279px) {
  .rcp-c-svc, .rcp-c-pro, .rcp-c-wait { display: none; }
  .rcp-patient { width: 40%; max-width: 0; min-width: 0; }
  /* Dos renglones (17 + 15) dentro de la fila de ~43 px que ya impone el botón de 32: medido, con alto libre la fila
     medía 50 y a 1024×695 entraban 7 filas en vez de 8. */
  .rcp-pline { line-height: 17px; }
  .rcp-sub { display: flex; align-items: center; gap: 6px; min-width: 0; margin-top: 1px; line-height: 15px; font-size: 12px; font-weight: 400; color: var(--navy-500); }
  .rcp-sub .rcp-dot { width: 8px; height: 8px; }
  .rcp-table thead th, .rcp-row > td, .rcp-row > th { padding-left: 10px; padding-right: 10px; }
}

/* [MB-1b] Táctil: 44 px mínimos bajo 768 (AGENTS §5). El nombre llega a 44 con su área tocable (reception.module.css). */
@media (max-width: 767px) {
  .rcp-btn, .rcp-chip, .rcp-desk-link { min-height: 44px; }
  .rcp-btn { padding: 8px 14px; }
}
`;
