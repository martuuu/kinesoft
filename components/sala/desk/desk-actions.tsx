"use client";

import { createContext, useCallback, useContext, useEffect, useId, useRef, useState, type ComponentType, type ReactNode } from "react";
import { createPortal } from "react-dom";
import Link from "next/link";
import { IconArrow, IconBell, IconCheck } from "@/components/ui/icons";
import { fmtHour, type BookingDTO } from "@/components/agenda/agenda-utils";
import { formatARS } from "@/lib/format";
import { MoneyBadge } from "@/components/agenda/grid/money-badge";
import type { PaymentLinkDrawerProps } from "@/components/payments/payments-ui-types";
import { RECEPTION_STATE_LABEL, type ReceptionAction } from "@/lib/reception-state";
import { stateTagText, undoHint } from "@/lib/reception-view-state";
import {
  canCollectRow,
  deskMenuItems,
  deskOwedCents,
  deskPrimary,
  type DeskEntry,
  type DeskViewer,
} from "@/lib/reception-desk-state";

/**
 * TP-ZF3: el texto del ítem va LITERAL y no como `BOOKING_MONEY_COPY.sendLink`: el import estático de
 * `lib/online-payments-copy.ts` metía todo ese módulo de copy (estados, comprobante, Configuración) en el first load de
 * `/sala`, que tiene que quedar +0 (§25.11). El test `[TP-ZF3]` fija que siga igual a la copy compartida.
 */
export const DESK_SEND_LINK_LABEL = "Enviar link de pago";

/**
 * TP-3f: «Enviar link de pago» abre el `PaymentLinkDrawer` compartido (§25.10). Diferido y del MISMO módulo que importa
 * la sección de plata del drawer del turno (`booking-money-section.tsx`): el bundler arma un solo chunk para los dos, y
 * cada chunk diferido nuevo suma ~20 B al runtime de TODAS las rutas (TP-2i). `/sala` +0 de entrada (§25.11): se precarga
 * al abrir un menú ⋯ que tiene el ítem y se monta al elegirlo.
 *
 * Un `import()` a mano y no `next/dynamic`: el drawer nunca va en el primer pintado (no hay SSR que ganar) y los render
 * tests de las caras resuelven cada `next/dynamic` al importarse; con `dynamic` todos esos tests arrastraban las server
 * actions de links (`lib/payment-links`) sin pedirlas.
 */
const loadPaymentLinkDrawer = () => import("@/components/payments/payment-link-drawer").then((m) => m.PaymentLinkDrawer);

/**
 * Piezas por fila del escritorio de Recepción (RX-1b, brief RX §1.1): el tag de estado, el botón primario y el menú
 * ⋯. Las usan las dos caras (A «Lista y panel», B «Flujo», RX-2) sin recibir callbacks por props: el shell
 * (`ReceptionDesk`) las conecta con `DeskActionsContext` (acción con toast «Deshacer», abrir el cobro). Así C-RX5
 * (`{ live, query, proFilter, onProFilter }`) no crece con cada acción nueva.
 *
 * Qué botón y qué ítems: la lógica es pura y vive en `lib/reception-desk-state.ts` (`deskPrimary`, `deskMenuItems`:
 * rol, «solo hoy», `canOperate`, Cobrar solo a quien cobra esa fila: `canCollectRow`). Acá solo se dibuja.
 *
 * PD-13: se lee nombre, hora, estado y copago. Nunca `title`, `notes`, `description` ni `patientCondition` (el
 * render test pasa filas con esos campos llenos y verifica que no aparecen).
 */

export type DeskActionsApi = {
  viewer: DeskViewer;
  /** Día AR del reloj (`live.dayKey`): el link «Ver turno en la agenda» abre ese día. */
  dayKey: string;
  /** Reloj único de la pantalla (`live.clock`). */
  now: Date;
  /** Filas con una acción en vuelo: sus botones van deshabilitados. */
  pendingIds: ReadonlySet<string>;
  /** Nombre del profesional para el encabezado del menú (sin email nunca: sale del catálogo de la page). */
  practitionerName: (id: string) => string;
  /** Acción de Recepción con toast «Deshacer» si se guardó. */
  run: (entry: DeskEntry, action: ReceptionAction) => void;
  /** Abre el modal de cobro (solo llega a llamarse con `viewer.canCollect`). */
  collect: (entry: DeskEntry) => void;
};

/**
 * Lo que no cambia con el reloj: rol, día, nombres y los callbacks estables del shell. `getNow()` lee el reloj
 * VIGENTE (un ref) en el momento en que se lo pide, sin que el tick cambie la identidad del objeto.
 */
export type DeskActionsStable = Pick<DeskActionsApi, "viewer" | "dayKey" | "practitionerName" | "run" | "collect"> & {
  getNow: () => Date;
};
/** Lo que ven las piezas por fila: lo estable más las filas en vuelo. */
export type DeskActions = DeskActionsStable & Pick<DeskActionsApi, "pendingIds">;

/**
 * RX-Z #12: antes el contexto era UN objeto con `now: live.clock` y se rehacía con cada tick (30 s): todas las filas
 * memoizadas de las dos caras se re-renderizaban por el contexto aunque nada suyo cambiara. Ahora hay dos contextos:
 * el estable (esta función conserva la identidad mientras sus campos sean los mismos) y `pendingIds`, que solo cambia
 * cuando sale o vuelve una acción. El `now` deja de viajar por contexto: el menú ⋯ lo pide con `getNow()` al abrirse.
 * Pura para el test: `prev` es el valor del render anterior.
 */
export function stableDeskActions(
  prev: DeskActionsStable | null,
  api: Pick<DeskActionsApi, "viewer" | "dayKey" | "practitionerName" | "run" | "collect">,
  getNow: () => Date
): DeskActionsStable {
  if (
    prev &&
    prev.viewer === api.viewer &&
    prev.dayKey === api.dayKey &&
    prev.practitionerName === api.practitionerName &&
    prev.run === api.run &&
    prev.collect === api.collect &&
    prev.getNow === getNow
  ) {
    return prev;
  }
  return { viewer: api.viewer, dayKey: api.dayKey, practitionerName: api.practitionerName, run: api.run, collect: api.collect, getNow };
}

const DeskStableContext = createContext<DeskActionsStable | null>(null);
const DeskPendingContext = createContext<ReadonlySet<string>>(new Set());
/** TP-3f: abre el drawer del link de pago para la fila. Contexto aparte: su identidad no cambia nunca. */
const DeskPaymentLinkContext = createContext<((row: BookingDTO) => void) | null>(null);

/**
 * Lo que el `PaymentLinkDrawer` necesita de una fila de la sala (TP-3f). El turno va con su profesional: «¿Cuánto?»
 * (lo que falta / el total / otro monto) y la cuenta los resuelve el server (`getPaymentLinkSuggestions`), así que la
 * lista de profesionales queda vacía (solo sirve para un link sin turno). Sin paciente no hay link: null. Puro, para el
 * test.
 */
export function paymentLinkTargetOf(
  row: Pick<BookingDTO, "id" | "patientId" | "patientName" | "scheduledFor" | "practitionerId">,
  practitionerName: string
): Pick<PaymentLinkDrawerProps, "surface" | "patient" | "booking" | "practitioners"> | null {
  if (!row.patientId) return null;
  return {
    surface: "sala",
    patient: { id: row.patientId, name: row.patientName },
    booking: { id: row.id, startsAt: row.scheduledFor, practitionerId: row.practitionerId, practitionerName },
    practitioners: [],
  };
}

/**
 * Recibe el `DeskActionsApi` plano (el shell y los tests de las caras lo arman igual que antes) y lo reparte en los
 * dos contextos. El tick cambia `now` y, con él, este `value`; ninguno de los dos contextos cambia por eso.
 */
export function DeskActionsProvider({ value, children }: { value: DeskActionsApi; children: ReactNode }) {
  const nowRef = useRef(value.now);
  nowRef.current = value.now;
  const getNow = useCallback(() => nowRef.current, []);
  const stableRef = useRef<DeskActionsStable | null>(null);
  const stable = stableDeskActions(stableRef.current, value, getNow);
  stableRef.current = stable;

  // TP-3f: el drawer del link vive ACÁ y no en la fila. Las filas se remontan cuando cambian de lista o de carril
  // (Flujo) o cuando el realtime las reordena; con el drawer adentro de la fila, un «Llegó» de otra sesión cerraba el
  // link a medio cargar. Se guarda una FOTO de la fila al abrir (paciente, turno, profesional): lo que cambie después
  // no mueve el link que se está armando. `key` nueva por apertura: la idempotencia de `createPaymentLink` es por
  // instancia (TP-3d), y reabrir sobre la misma instancia reusaría la clave del link anterior.
  const practitionerNameRef = useRef(value.practitionerName);
  practitionerNameRef.current = value.practitionerName;
  const seq = useRef(0);
  const [link, setLink] = useState<{ key: number; target: NonNullable<ReturnType<typeof paymentLinkTargetOf>> } | null>(null);
  // El componente cargado se guarda como estado (`() => C`: un componente es una función y `setState(C)` lo llamaría).
  const [PaymentLinkDrawer, setPaymentLinkDrawer] = useState<ComponentType<PaymentLinkDrawerProps> | null>(null);
  const openPaymentLink = useCallback((row: BookingDTO) => {
    const target = paymentLinkTargetOf(row, practitionerNameRef.current(row.practitionerId));
    if (!target) return;
    seq.current += 1;
    setLink({ key: seq.current, target });
    loadPaymentLinkDrawer().then(
      (C) => setPaymentLinkDrawer(() => C),
      // Chunk que no bajó (sin red): se cierra en vez de quedar «abierto» sin nada; el ítem sigue en el menú para
      // reintentar. Sin toast: el provider también se monta en tests y caras sin `ToastProvider`.
      () => setLink(null)
    );
  }, []);
  const closePaymentLink = useCallback(() => setLink(null), []);

  return (
    <DeskStableContext.Provider value={stable}>
      <DeskPendingContext.Provider value={value.pendingIds}>
        <DeskPaymentLinkContext.Provider value={openPaymentLink}>{children}</DeskPaymentLinkContext.Provider>
      </DeskPendingContext.Provider>
      {/* El Drawer hace portal a document.body (OverlayPortal): montarlo dentro de `.desk` no lo ancla al contenedor. */}
      {link && PaymentLinkDrawer && <PaymentLinkDrawer key={link.key} open onClose={closePaymentLink} {...link.target} />}
    </DeskStableContext.Provider>
  );
}

export function useDeskActions(): DeskActions {
  const stable = useContext(DeskStableContext);
  const pendingIds = useContext(DeskPendingContext);
  if (!stable) throw new Error("useDeskActions va adentro de <ReceptionDesk> (DeskActionsProvider)");
  return { ...stable, pendingIds };
}

/** «María G., 10:30»: cómo se nombra una fila en los aria-label (mismo formato que las cards del Tablero). */
export function deskRowLabel(row: Pick<BookingDTO, "patientName" | "scheduledFor">): string {
  return `${row.patientName}, ${fmtHour(new Date(row.scheduledFor))}`;
}

/**
 * Texto del toast después de una acción guardada (prototipo `act()`). `name` ya corto (`shortPatientName`). null =
 * sin toast (Deshacer no ofrece deshacer el deshacer).
 */
export function deskActionToast(action: ReceptionAction, name: string, at: Date): string | null {
  switch (action) {
    case "llego":
      return `Llegó ${name} · ${fmtHour(at)}`;
    case "llamar":
      return `Llamaste a ${name}`;
    case "en-atencion":
      return `${name} pasó a atención`;
    case "atendido":
      return `${name} · atendido`;
    case "ausente":
      return `${name} · ausente`;
    case "deshacer":
      return null;
  }
}

// ── Tag de estado ────────────────────────────────────────────────────────────

/**
 * Tag de estado con minutos donde importan («Demorado 12'», «En sala 8'»): el estado va escrito, el color nunca es
 * el único canal. El label largo va en `title`.
 */
export function DeskStateTag({ entry }: { entry: Pick<DeskEntry, "state" | "waitingMinutes" | "lateMinutes" | "calledMinutes"> }) {
  return (
    <span className="desk-tag" data-state={entry.state} title={RECEPTION_STATE_LABEL[entry.state]}>
      {stateTagText(entry)}
    </span>
  );
}

/**
 * [CF2-SD] Tag de cobro de la fila (plan §29 D-CF2-3, brief CF2 A.2): el mismo `MoneyBadge` de la agenda, al lado del
 * tag de estado en la Lista y en el Flujo. «Pagado · {medio}» / «Por cobrar» / «Retenido» (`copagoTag`) solo para
 * quien puede cobrar ESA fila (`canCollectRow`, la regla T3 del server: la Secretaria todo, el profesional lo suyo);
 * la plata online («Seña» / «Pagado MP») la ve cualquiera, como en la agenda.
 *
 * Antes de CF2 el cobro solo se veía en los atendidos (en el lugar de la primaria): el que había pagado por
 * adelantado o el que estaba en sala debiendo no decían nada hasta terminar. Lee `viewer` del contexto estable, así
 * que la fila memoizada no necesita el rol en su firma; los campos de plata sí van en `deskRowSig`/`flowRowSig`.
 */
export function DeskCopagoTag({ row }: { row: BookingDTO }) {
  const { viewer } = useDeskActions();
  return <MoneyBadge b={row} copago={canCollectRow(viewer, row)} />;
}

// ── Botón primario ───────────────────────────────────────────────────────────

const KIND: Partial<Record<ReceptionAction, "arrive" | "call" | "attend" | "done">> = {
  llego: "arrive",
  llamar: "call",
  "en-atencion": "attend",
  atendido: "done",
};

function ActionIcon({ kind }: { kind: "arrive" | "call" | "attend" | "done" | "pay" }) {
  const icon =
    kind === "arrive" || kind === "done" ? <IconCheck size={16} /> : kind === "call" ? <IconBell size={16} /> : kind === "attend" ? <IconArrow size={16} /> : null;
  if (!icon) return null;
  return (
    <span className="desk-act-ico" aria-hidden="true">
      {icon}
    </span>
  );
}

/**
 * Botón primario de la fila: Llegó / Llamar / En atención / Atendido, o Cobrar para un atendido que debe (solo a
 * quien cobra). Sin primaria, nada: el menú ⋯ tiene el resto. «Cobrar» nombra lo que FALTA (copago − seña online).
 *
 * [CF2-SD] Hasta CF2 un atendido ya cobrado mostraba acá «Pagado · {medio}» (T3-Z M1) o «Pagado por Mercado Pago»
 * (TP-3f). Eso pasó a `DeskCopagoTag`, junto al estado y en TODA fila: así el que pagó por adelantado o el que llegó y
 * debe se ven sin esperar a que termine el turno, y el atendido no lo dice dos veces.
 */
export function DeskPrimaryAction({ entry, block = false, cash = false }: { entry: DeskEntry; block?: boolean; cash?: boolean }) {
  const api = useDeskActions();
  const p = deskPrimary(entry, api.viewer, { cash });
  const b = entry.row;
  const pending = api.pendingIds.has(b.id);
  if (!p) return null;
  if (p.kind === "collect") {
    return (
      <button
        type="button"
        className="desk-act"
        data-kind="pay"
        data-block={block || undefined}
        aria-label={`Cobrar a ${b.patientName}, ${formatARS(deskOwedCents(b))}`}
        disabled={pending}
        // CF4 ZF2 (ZB-4/BTN-3): mientras manda, «cargando» (`cursor: progress` de desk-css), no «no se puede».
        aria-busy={pending || undefined}
        onClick={() => api.collect(entry)}
      >
        {p.label}
      </button>
    );
  }
  const kind = KIND[p.action] ?? "attend";
  return (
    <button
      type="button"
      className="desk-act"
      data-kind={kind}
      data-primary="true"
      data-block={block || undefined}
      aria-label={`${p.label}: ${deskRowLabel(b)}`}
      disabled={pending}
      aria-busy={pending || undefined}
      onClick={() => api.run(entry, p.action)}
    >
      <ActionIcon kind={kind} />
      {p.label}
    </button>
  );
}

// ── Menú ⋯ ───────────────────────────────────────────────────────────────────

function DotsIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <circle cx="5" cy="12" r="1.8" />
      <circle cx="12" cy="12" r="1.8" />
      <circle cx="19" cy="12" r="1.8" />
    </svg>
  );
}

/**
 * Menú ⋯ de la fila (prototipo `openMenu()`): saltear pasos (En atención o Atendido desde la sala), Ausente,
 * Deshacer, «Cobrar ahora» (quien cobra, antes de terminar), «Enviar link de pago» (TP-3f: abre el drawer del link en
 * el provider) y «Ver turno en la agenda».
 *
 * Va en un portal al body: `.desk` es contenedor de container queries, y la contención de layout ancla un `fixed`
 * al contenedor y lo recorta con su overflow. Se posiciona contra el botón (abajo, o arriba si no entra), se cierra
 * con Esc (devuelve el foco al ⋯), con un clic afuera, al elegir, al hacer scroll o al cambiar el tamaño. Flechas
 * arriba/abajo recorren los ítems.
 */
export function DeskMenu({ entry }: { entry: DeskEntry }) {
  const api = useDeskActions();
  const openPaymentLink = useContext(DeskPaymentLinkContext);
  const b = entry.row;
  const items = deskMenuItems(entry, api.viewer, api.dayKey);
  const [open, setOpen] = useState(false);
  // El reloj al abrir el menú (para «Deshacer (quedan N')»): el menú vive segundos, no hace falta seguir el tick.
  const [openedAt, setOpenedAt] = useState<Date | null>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  const btnRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const menuId = useId();

  const close = useCallback((refocus: boolean) => {
    setOpen(false);
    setPos(null);
    if (refocus) btnRef.current?.focus();
  }, []);

  useEffect(() => {
    if (!open) return;
    const btn = btnRef.current;
    const menu = menuRef.current;
    if (!btn || !menu) return;
    const r = btn.getBoundingClientRect();
    const w = menu.offsetWidth;
    const h = menu.offsetHeight;
    const left = Math.max(8, Math.min(window.innerWidth - w - 8, r.right - w));
    const top = r.bottom + h + 8 > window.innerHeight ? Math.max(8, r.top - h - 6) : r.bottom + 6;
    setPos({ left, top });

    const onDown = (e: PointerEvent) => {
      const t = e.target as Node | null;
      if (t && (menu.contains(t) || btn.contains(t))) return;
      close(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        close(true);
        return;
      }
      if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
      const list = Array.from(menu.querySelectorAll<HTMLElement>(".desk-menu-item:not(:disabled)"));
      if (list.length === 0) return;
      e.preventDefault();
      const i = list.indexOf(document.activeElement as HTMLElement);
      const next = e.key === "ArrowDown" ? (i + 1) % list.length : (i - 1 + list.length) % list.length;
      list[next]?.focus();
    };
    // Scroll de una lista interna o resize: el menú quedaría flotando lejos de su fila.
    const onMove = () => close(false);
    document.addEventListener("pointerdown", onDown, true);
    document.addEventListener("keydown", onKey, true);
    window.addEventListener("resize", onMove);
    window.addEventListener("scroll", onMove, true);
    return () => {
      document.removeEventListener("pointerdown", onDown, true);
      document.removeEventListener("keydown", onKey, true);
      window.removeEventListener("resize", onMove);
      window.removeEventListener("scroll", onMove, true);
    };
  }, [open, close]);

  // [MB2-W2 revisor M1] El foco va al primer ítem recién cuando el menú ya está ubicado: en el efecto de arriba todavía
  // tiene `visibility:hidden` (sin `pos`) y un elemento invisible no toma foco; quedaba en el botón «⋯» y las flechas
  // no entraban al menú. Mismo arreglo que `reception-actions.tsx` (REC). Los ítems deshabilitados no reciben foco.
  const placed = pos != null;
  useEffect(() => {
    if (open && placed) menuRef.current?.querySelector<HTMLElement>(".desk-menu-item:not(:disabled)")?.focus();
  }, [open, placed]);

  const time = fmtHour(new Date(b.scheduledFor));
  const hint = open && openedAt ? undoHint(b, openedAt) : null;
  const actionItems = items.filter((i) => i.kind !== "agenda");

  const menu = (
    <div
      ref={menuRef}
      id={menuId}
      className="desk-menu"
      role="menu"
      aria-label={`Acciones de ${b.patientName}`}
      style={pos ? { left: pos.left, top: pos.top } : { left: 0, top: 0, visibility: "hidden" }}
    >
      <div className="desk-menu-h" aria-hidden="true">
        {b.patientName} · {time} · {api.practitionerName(b.practitionerId)}
      </div>
      {items.map((it, i) => {
        const sep = it.kind === "agenda" && actionItems.length > 0 ? <hr key={`sep-${i}`} className="desk-menu-sep" /> : null;
        if (it.kind === "agenda") {
          return [
            sep,
            <Link key="agenda" href={it.href} role="menuitem" className="desk-menu-item" onClick={() => close(false)}>
              {it.label}
            </Link>,
          ];
        }
        if (it.kind === "collect") {
          return (
            <button
              key="collect"
              type="button"
              role="menuitem"
              className="desk-menu-item"
              onClick={() => {
                close(false);
                api.collect(entry);
              }}
            >
              {it.label}
            </button>
          );
        }
        if (it.kind === "payment-link") {
          if (!openPaymentLink) return null;
          return (
            <button
              key="payment-link"
              type="button"
              role="menuitem"
              className="desk-menu-item"
              onClick={() => {
                close(false);
                openPaymentLink(b);
              }}
            >
              {DESK_SEND_LINK_LABEL}
            </button>
          );
        }
        const label = it.action === "deshacer" && hint ? `${it.label} (${hint})` : it.label;
        return (
          <button
            key={it.action}
            type="button"
            role="menuitem"
            className="desk-menu-item"
            disabled={api.pendingIds.has(b.id)}
            // GA · LOAD-MISC: como los botones de la fila (CF4 ZF2): si se reabre el menú mientras la fila manda,
            // «cargando» y no «no se puede».
            aria-busy={api.pendingIds.has(b.id) || undefined}
            onClick={() => {
              close(true);
              api.run(entry, it.action);
            }}
          >
            {label}
          </button>
        );
      })}
    </div>
  );

  return (
    <>
      <button
        ref={btnRef}
        type="button"
        className="desk-act"
        data-kind="more"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        aria-label={`Más acciones: ${deskRowLabel(b)}`}
        onClick={() => {
          if (open) {
            close(true);
            return;
          }
          setOpenedAt(api.getNow());
          setOpen(true);
          // TP-3f: si el menú ofrece el link, el chunk del drawer baja mientras la Secretaría lee el menú.
          if (items.some((i) => i.kind === "payment-link")) void loadPaymentLinkDrawer().catch(() => {});
        }}
      >
        <DotsIcon />
      </button>
      {open && typeof document !== "undefined" ? createPortal(menu, document.body) : null}
    </>
  );
}
