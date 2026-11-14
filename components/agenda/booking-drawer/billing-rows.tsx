"use client";

import { useState } from "react";
import dynamic from "next/dynamic";
import { SERVICE_COLOR_FALLBACK } from "@/lib/service-colors";
import { formatARS } from "@/lib/format";
import { useTenantModules } from "@/components/layout/tenant-modules-context";
import { useToast } from "@/components/ui/toast";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { Button } from "@/components/ui/button";
import { setBookingCopagoPaid } from "@/lib/bookings";
import { canConfirmInsurer, type Capability } from "@/lib/capabilities";
import type { PaymentStatus } from "@prisma/client";
import { COPAGO_PAYER_COPY, canSetCopagoPayer, withCopagoPayer } from "@/lib/booking-insurer-defer-logic";
import type { CopagoPayerOk } from "@/lib/booking-insurer-defer-types";
import type { InsurerPaidOk } from "@/lib/booking-insurer-paid-logic";
import { copagoPayerUiFor, insurerConfirmOfferedOnRow, insurerCoversRow, payerFactsFromAgendaRow, type AgendaPayerRow } from "./copago-payer";
import { COLLECT_COPY, UNDO_COLLECT_CONFIRM, copagoCollectView } from "@/lib/booking-collect";
import type { PaymentMethod } from "@/lib/payment-method";
import { isStaleError } from "@/lib/reception-view-state";
import { miniGhostBtn } from "./styles";
import type { CollectResult } from "./collect-modal";
import type { DrawerBooking } from "./types";

// T3d-1r: el modal (y el picker de medios) es un chunk aparte. El drawer ya es diferido, pero sin esto el picker
// viajaba con el drawer a cada apertura de turno aunque nadie cobre; /agenda estaba en 172,2 de 180 kB.
const CollectModal = dynamic(() => import("./collect-modal").then((m) => m.CollectModal), { ssr: false });
// F2-U: «Cobrar al paciente $X» vive en el mismo chunk diferido que el modal de cobro (baja al primer toque).
const CopagoPatientModal = dynamic(() => import("./collect-modal").then((m) => m.CopagoPatientModal), { ssr: false });
// BC3 · 4B: «Confirmar pago de la obra social» con monto, chunk propio (MoneyInput + actions de 4B) al primer toque.
const InsurerConfirmModal = dynamic(() => import("@/components/billing/insurer-confirm-modal").then((m) => m.InsurerConfirmModal), {
  ssr: false,
});

const NO_CAPS: ReadonlySet<Capability> = new Set();

/** Obra social name to show, or "" when particular (never prints the
 *  literal "Particular" / "Obra social" words). */
function osLabel(obraSocial: string): string {
  return obraSocial && obraSocial.toLowerCase() !== "particular" ? obraSocial : "";
}

/**
 * C13 "Copago (plan)" (S19d): el turno lo estampó el motor con la cuota de su
 * sesión (`pricedByPlan`, C5: `Session.priceCents` es la fuente y
 * `Booking.copagoCents` su espejo). Ese monto no se edita en el turno: el
 * drawer no tiene editor de copago (`updateBooking` no acepta `copagoCents`) y
 * el precio cambia desde el plan (reprecio, `plans.manage`). Sin C9
 * (`pricedByPlan` ausente) es "Copago" como siempre: no se adivina.
 */
export function copagoLabel(booking: Pick<DrawerBooking, "pricedByPlan">): string {
  return booking.pricedByPlan === true ? "Copago (plan)" : "Copago";
}

/**
 * BC3 · 4B: el botón de la fila Copago. Literal acá y no `INSURER_PAID_COPY.title` (`lib/booking-insurer-paid-logic.ts`
 * trae zod y viaja en el chunk diferido del modal, no en el del drawer); `[AUS-4BU6]` fija que digan lo mismo.
 */
export const INSURER_CONFIRM_LABEL = "Confirmar pago de la obra social";

export const COPAGO_PLAN_HINT = "Es la cuota de la sesión del plan: se cambia desde el precio del plan.";

/**
 * Filas de detalle del turno: Cuándo, Duración, Servicio, Obra social, Copago,
 * Diagnóstico, Descripción y Notas. Fragmento: el contenedor (y lo que va
 * debajo, como el aviso de acceso básico) lo pone `index.tsx`.
 *
 * El estado y la acción del cobro (`copagoCollectView`) viven en `lib/booking-collect.ts` desde T3-Z (A3): los
 * comparte Facturación, que antes decía otra cosa sobre el mismo cobro.
 */
/**
 * Lo que devolvió el server tras cobrar/deshacer (o pasar el cobro a la OS y volverlo, F2-U), hasta que la agenda
 * traiga una fila más nueva. `paymentStatus` es el de la fila: F2 no lo cambia (un FAILED sigue FAILED). `copagoCents`
 * solo viene en un cambio de F2.
 */
type CopagoOverride = {
  id: string;
  paymentStatus: PaymentStatus | undefined;
  copagoPaymentMethod: PaymentMethod | null;
  updatedAt: string;
  copagoCents?: number;
};

/** Cambio de cobro ya confirmado por el server, para que el drawer lo propague (ver `onCopagoChanged`). */
export type CopagoChange = CopagoOverride;

export function BillingRows({
  booking: bookingProp,
  caps = NO_CAPS,
  viewerPractitionerId = null,
  practitionerName = null,
  onCopagoChanged,
  money = null,
}: {
  booking: DrawerBooking;
  /** Capabilities del actor (las del drawer). Sin ellas, solo el estado del cobro. */
  caps?: ReadonlySet<Capability>;
  /** Profesional del actor (`viewer.practitionerId`): sin él, `billing.collectOwn` no cobra nada. */
  viewerPractitionerId?: string | null;
  /** Nombre público del profesional del turno para «Se imputa a …» del modal de cobro (T3-Y). */
  practitionerName?: string | null;
  /**
   * El cobro cambió en el server (nuevo `updatedAt`). La fila se actualiza sola con la respuesta; esto es para que el
   * drawer la propague a sus otras acciones (si no, salen con la versión vieja y rebotan por stale).
   */
  onCopagoChanged?: (c: CopagoChange) => void;
  /**
   * [TP-3c] La sección de plata online (seña, comprobante, link de pago), justo debajo de la fila Copago: es la misma
   * plata y separada de ella se leía como otro cobro. La arma `index.tsx` (diferida por `import()`); esta fila no la
   * importa para que el chunk del drawer no arrastre nada de T5 (§25.11).
   */
  money?: React.ReactNode;
}) {
  // EV1-C1: en Clínica general el título del turno es el motivo de consulta.
  const diagnostico = useTenantModules().has("diagnostico");
  const toast = useToast();
  const confirm = useConfirm();
  const [collecting, setCollecting] = useState(false);
  const [modalMounted, setModalMounted] = useState(false);
  const openCollect = () => {
    setModalMounted(true);
    setCollecting(true);
  };
  // F2-U: «Cobrar al paciente» (reverso de «Lo paga la obra social»), montado al primer toque como el de cobro.
  const [toPatient, setToPatient] = useState(false);
  const [patientMounted, setPatientMounted] = useState(false);
  const openToPatient = () => {
    setPatientMounted(true);
    setToPatient(true);
  };
  // BC3 · 4B: «Confirmar pago de la obra social» (`billing.manage`), montado al primer toque.
  const [insurerOpen, setInsurerOpen] = useState(false);
  const [insurerMounted, setInsurerMounted] = useState(false);
  const openInsurer = () => {
    setInsurerMounted(true);
    setInsurerOpen(true);
  };
  const [busy, setBusy] = useState(false);
  // La agenda le pasa al drawer la fila viva pero con el `updatedAt` que se vio al abrir (SV09, agenda-client): sin
  // esto, después de cobrar la fila seguiría diciendo «Por cobrar» y «Deshacer» saldría con la versión vieja (stale).
  // Mismo criterio que el `receptionResult` del drawer: se descarta cuando la fila del padre es igual o más nueva.
  const [override, setOverride] = useState<CopagoOverride | null>(null);
  // `<=` y no `<` (F2-U): el drawer adopta el `updatedAt` del cambio (`onCopagoChanged`) pero no el `copagoCents`, así
  // que con `<` la fila volvía al copago viejo apenas el drawer propagaba la versión. Con la misma versión, lo que dijo
  // el server en esa versión es la verdad; una fila MÁS nueva del padre sigue ganando.
  const booking: DrawerBooking =
    override && override.id === bookingProp.id && new Date(bookingProp.updatedAt).getTime() <= new Date(override.updatedAt).getTime()
      ? { ...bookingProp, ...stripUndefined(override) }
      : bookingProp;
  // [TP-3c] «Pagado por Mercado Pago» sin «Deshacer cobro» (C-TP10): el webhook marca PAID con medio MERCADO_PAGO y
  // SIN quién cobró, pero el cable de la agenda no trae `copagoCollectedById` (sumarlo costaba bytes en cada fila). Lo
  // que sí trae es `po` (`paidOnline`: hay un cobro FULL PAID del turno), que es exactamente ese caso → `null`
  // explícito. Sin `po` queda `undefined` («no sé»): un «Mercado Pago» registrado A MANO sigue deshaciéndose (T3).
  const view = copagoCollectView(
    { ...booking, copagoCollectedById: booking.paidOnline ? null : undefined },
    caps,
    viewerPractitionerId
  );

  const applyChange = (c: CopagoOverride) => {
    setOverride(c);
    onCopagoChanged?.(c);
  };

  // F2-U: «Lo paga la obra social» / «Cobrar al paciente». La agenda pasa el `BookingDTO` entero (con `insurerKey`). El
  // gate es el del server (`canSetCopagoPayer`, P1).
  const payerFacts = payerFactsFromAgendaRow(booking as DrawerBooking & AgendaPayerRow);
  const canPayer = canSetCopagoPayer(caps, viewerPractitionerId, booking.practitionerId);
  const covers = insurerCoversRow(payerFacts);
  const payerUi = copagoPayerUiFor(payerFacts, canPayer);
  const onPayerChanged = (r: CopagoPayerOk) => {
    const next = withCopagoPayer(booking, r);
    applyChange({
      id: booking.id,
      paymentStatus: booking.paymentStatus,
      copagoPaymentMethod: booking.copagoPaymentMethod ?? null,
      updatedAt: next.updatedAt,
      copagoCents: next.copagoCents,
    });
  };

  // BC3 · 4B: con la diferencia tildada el copago pasa a D y la fila vuelve a «Por cobrar» con ese monto; sin ella
  // el copago queda como estaba (`copagoCents` null = sigue la escalera: no se pisa el de la fila).
  const showInsurerConfirm = insurerConfirmOfferedOnRow(covers, canConfirmInsurer(caps));
  const onInsurerPaid = (r: InsurerPaidOk) =>
    applyChange({
      id: booking.id,
      paymentStatus: booking.paymentStatus,
      copagoPaymentMethod: booking.copagoPaymentMethod ?? null,
      updatedAt: new Date(r.updatedAt).toISOString(),
      copagoCents: r.differenceCents > 0 && r.copagoCents != null ? r.copagoCents : undefined,
    });

  const onCollected = (r: CollectResult) =>
    applyChange({ id: booking.id, paymentStatus: "PAID", copagoPaymentMethod: r.method, updatedAt: r.updatedAt });

  async function undo() {
    if (busy) return;
    const ok = await confirm(UNDO_COLLECT_CONFIRM(formatARS(booking.copagoCents)));
    if (!ok) return;
    setBusy(true);
    let res: Awaited<ReturnType<typeof setBookingCopagoPaid>>;
    try {
      res = await setBookingCopagoPaid(booking.id, { paid: false }, booking.updatedAt);
    } catch {
      res = { ok: false, error: "Revisá la conexión y reintentá." };
    }
    setBusy(false);
    if (res.ok) {
      applyChange({ id: booking.id, paymentStatus: "UNPAID", copagoPaymentMethod: null, updatedAt: res.data.updatedAt });
      toast.success("Cobro deshecho", res.data.notice ? { description: res.data.notice } : undefined);
      return;
    }
    if (isStaleError(res.error)) {
      toast.warning("El turno cambió en otra sesión", { description: "Cerrá el turno y abrilo de nuevo para ver lo último." });
      return;
    }
    toast.error(COLLECT_COPY.undoFailed, { description: res.error });
  }

  return (
    <>
      <Row label="Cuándo">
        {new Date(booking.scheduledFor).toLocaleString("es-AR", {
          weekday: "long",
          day: "2-digit",
          month: "long",
          hour: "2-digit",
          minute: "2-digit",
          hourCycle: "h23",
          timeZone: "America/Argentina/Buenos_Aires",
        })}
      </Row>
      <Row label="Duración">{booking.durationMin} min</Row>
      <Row label="Servicio">
        <span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
          <span
            style={{
              width: 10,
              height: 10,
              borderRadius: 999,
              background: booking.serviceColor ?? SERVICE_COLOR_FALLBACK,
              flexShrink: 0,
            }}
          />
          {booking.serviceName}
        </span>
      </Row>
      {osLabel(booking.obraSocial) && (
        <Row label="Obra social">{osLabel(booking.obraSocial)}</Row>
      )}
      {/* `formatARS` (P0-S04b): el drawer tenía su propio `fmtMoney` con
          `toLocaleString`; ahora es el mismo formateo que Lista y semana. */}
      <Row label={copagoLabel(booking)}>
        <span style={{ fontWeight: 700, color: "var(--navy-900)" }}>
          {formatARS(booking.copagoCents)}
        </span>
        {booking.pricedByPlan === true && (
          <span style={{ display: "block", fontSize: 11.5, fontWeight: 500, color: "var(--navy-500)" }}>
            {COPAGO_PLAN_HINT}
          </span>
        )}
        {!view.label && covers && (
          // F2-U: copago $ 0 con OS real y sin cobrar (pasado a la OS o copago 0 por convenio: 3A no los distingue). La
          // parte de la OS queda pendiente en Facturación; «Cobrar al paciente» lo vuelve a «Por cobrar» con un monto.
          <span data-testid="copago-insurer" style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 8, marginTop: 6 }}>
            <span style={{ fontSize: 12, fontWeight: 600, color: "var(--navy-500)" }}>{COPAGO_PAYER_COPY.insurerCovers}</span>
            {payerUi?.kind === "patient" && (
              <button type="button" onClick={openToPatient} className="k-tap-m" style={miniGhostBtn}>
                {COPAGO_PAYER_COPY.patientOption}
              </button>
            )}
            {showInsurerConfirm && (
              <button type="button" onClick={openInsurer} className="k-tap-m" style={miniGhostBtn} data-testid="copago-insurer-confirm">
                {INSURER_CONFIRM_LABEL}
              </button>
            )}
          </span>
        )}
        {view.label && (
          <span
            data-testid="copago-collect"
            style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 8, marginTop: 6 }}
          >
            <span style={{ fontSize: 12, fontWeight: 600, color: view.label === "Por cobrar" ? "var(--navy-500)" : "var(--lime-700)" }}>
              {view.label}
            </span>
            {view.action === "collect" && (
              <Button type="button" size="sm" variant="primary" onClick={openCollect}>
                Cobrar
              </Button>
            )}
            {view.action === "undo" && (
              <button type="button" onClick={() => void undo()} disabled={busy} aria-busy={busy || undefined} style={miniGhostBtn}>
                Deshacer cobro
              </button>
            )}
          </span>
        )}
      </Row>
      {money}
      {/* Se monta al primer «Cobrar» (recién ahí baja el chunk) y queda montado para la animación de salida. */}
      {modalMounted && (
        <CollectModal
          booking={collecting ? booking : null}
          practitionerName={practitionerName}
          onClose={() => setCollecting(false)}
          onSaved={onCollected}
          canSetPayer={canPayer}
          onPayerSaved={onPayerChanged}
        />
      )}
      {patientMounted && (
        <CopagoPatientModal
          target={toPatient ? booking : null}
          description={booking.patientName}
          onClose={() => setToPatient(false)}
          onSaved={onPayerChanged}
        />
      )}
      {insurerMounted && (
        <InsurerConfirmModal
          target={insurerOpen ? booking : null}
          description={booking.patientName}
          onClose={() => setInsurerOpen(false)}
          onSaved={onInsurerPaid}
        />
      )}
      {booking.title && <Row label={diagnostico ? "Diagnóstico" : "Motivo"}>{booking.title}</Row>}
      {booking.description && <Row label="Descripción">{booking.description}</Row>}
      {booking.notes && <Row label="Notas">{booking.notes}</Row>}
    </>
  );
}

/** El override sin claves `undefined` (un cambio de cobro no trae `copagoCents` y no tiene que pisar el de la fila). */
function stripUndefined<T extends object>(o: T): Partial<T> {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as Partial<T>;
}

export function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div style={{ display: "flex", gap: 10 }}>
      <div
        style={{
          width: 80,
          fontSize: 10.5,
          color: "var(--navy-300)",
          fontWeight: 700,
          textTransform: "uppercase",
          letterSpacing: "0.06em",
          paddingTop: 2,
        }}
      >
        {label}
      </div>
      <div style={{ flex: 1, color: "var(--navy-900)", fontWeight: 500 }}>{children}</div>
    </div>
  );
}
