"use client";

/**
 * [PP-UI-CLI] Islas del detalle del turno: «Cancelar turno», «Avisar que no puedo ir» y «Pagar» (hojas del prototipo
 * `sh-cancelar`, `sh-cancelar-b`, `sh-avisar`, `sh-pagar-*`).
 *
 * Contrato (PP-MGA, PP-W2-FIX, B7; literal):
 *  - La variante la decide el SERVER (R4): esta isla recibe `cancel` tal cual vino del DTO (`readPortalCancelDecision`) y
 *    no recalcula nada. Lo que se confirma es `expected = { mode, refundCents }` de ESE DTO (R5: el monto exacto que la
 *    hoja mostró); si la tx decide otra cosa, `stale` y nada se escribe.
 *  - La identidad viaja como `scope` (`{ kind: "patient", slug }` o `{ kind: "guest" }`): ni `tenantId`, ni `patientId`,
 *    ni `now` (los schemas son `strict`: una clave de más rechaza el pedido entero).
 *  - `sheetUuid`: un UUID por apertura de la hoja (idempotencia del server: un doble envío es un replay, no dos cobros
 *    ni dos cancelaciones). Un reintento después de un error genérico reusa el mismo.
 *  - B7: mientras se guarda, la hoja no se cierra (`dismissible={false}`, sin X, sin Escape, sin fondo) y su `onClose`
 *    se ignora: cancelar con reintegro tarda hasta ~8 s.
 *  - El copy llega ARMADO del server (`manageTexts`, `booking-manage-texts.ts`): importar el módulo de copy de K-SELF
 *    acá sumaba ~2,3 kB gz a la isla y dejaba el detalle en 129,8 kB (> 125, `perf:bundle`).
 *  - Toda escritura por `useLightSave` (sin doble clic, sin throw al boundary; prohibidos `useConfirm`/`confirm()` en
 *    el portal).
 *  - BC3 C-AUS4 (tarde, plazo EFECTIVO del profesional): `forfeit` → «Cancelar igual» abre la hoja «¿Cancelar igual?» con
 *    la pérdida que armó el server (`lines`) y confirma `expected = { mode: "forfeit", forfeitCents, feeCents,
 *    feeOwedCents }` TAL CUAL vinieron (R5: si cambió, `stale`); `whatsapp` → SIN botón ni hoja: el mensaje armado con
 *    «Copiar», el WhatsApp del consultorio (el `wa.me` del server, ya con el mensaje) y el teléfono. Los turnos de plan
 *    siguen con «Avisar que no puedo ir» (C-PP-M4).
 *  - `stale` / `windowClosed` / `rescheduledLate` / `limitReached` / `notAllowed`: el turno cambió → se cierra la hoja,
 *    se muestra el error y se recarga el detalle (`router.refresh()`: en un rechazo la action no revalida), que trae
 *    la variante nueva. En un OK no hace falta: la action ya revalida el detalle y su respuesta trae el árbol nuevo
 *    (PF-0d).
 */
import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { PortalSheet } from "@/components/portal/ui/sheet";
import { useLightSave } from "@/hooks/use-light-save";
import { formatARS } from "@/lib/format";
import {
  cancelPortalBookingAction,
  notifyPortalCannotAttendAction,
  startPortalBookingPaymentAction,
} from "@/lib/portal-booking-manage";
import type { PortalManageErrorCode, PortalManageScope } from "@/lib/portal-bookings-internal";
import type { CancelDecision } from "@/lib/portal-self-service-types";
import { sheetUuid } from "./clinic-format";
import { PAY_SHEET_TEXT } from "@/components/portal/payments/pay-sheet-copy";
import { IconChat, IconCheck, IconExternal, IconInfo, IconPhone, IconSend } from "./icons";
import s from "./clinic.module.css";

/** Errores que dicen «el turno ya no es el que viste»: se cierra la hoja y se recarga el detalle. */
const RELOAD_CODES: ReadonlySet<PortalManageErrorCode> = new Set([
  "stale",
  "windowClosed",
  "rescheduledLate",
  "limitReached",
  "notAllowed",
  "changed",
  "closed",
]);

export const MANAGE_BUSY_COPY = {
  cancelling: "Cancelando…",
  notifying: "Avisando…",
  cancelledRefund: "Cancelaste el turno. Ya pedimos el reintegro.",
  notified: "Listo, le avisamos al consultorio.",
} as const;

type Sheet = "cancel" | "notify" | null;

/** Copy de K-SELF para la isla, armado en el server (`manageTexts` de `booking-manage-texts.ts`). */
export type ManageTexts = {
  cancel: string;
  notify: string;
  cancelTitle: string;
  /** `cancelSheetBody(cancel)`: con `refund`, el monto EXACTO del server (R5). null si no hay hoja de cancelar. */
  cancelBody: string | null;
  cancelConfirm: string;
  cancelDismiss: string;
  notifyTitle: string;
  notifyBody: string;
  notifyConfirm: string;
  notifyDismiss: string;
  cancelledNoMoney: string;
  refundByClinic: string;
  /** BC3 C-AUS4 · hoja de `forfeit` (el botón y las líneas de la pérdida vienen en la decisión). */
  forfeitTitle: string;
  forfeitDismiss: string;
  /** BC3 C-AUS4 · bloque de `whatsapp`. */
  lateContactTitle: string;
  copyMessage: string;
  copied: string;
  whatsapp: string;
  call: string;
  /**
   * ZB-4 (BC3): después de «Cancelar igual», lo que quedó (cargo o seña) y dónde se paga, SIN el «Cancelaste el turno…» que
   * ya dice el bloque del cancelado. null fuera de `forfeit` o si no quedó nada.
   */
  cancelledForfeit: string | null;
  /** ZB-4: «Pagos» del portal cuando quedó un cargo y hay cuenta (el invitado no tiene). */
  paymentsHref: string | null;
  goToPayments: string;
};

/**
 * Lo que confirma la hoja (R5): a tiempo, `{ mode, refundCents }` como en PP; tarde con pérdida (C-AUS4), los 3 números
 * de la decisión TAL CUAL. null = esa variante no cancela desde acá (`whatsapp`, `notify`, `contact`, sin turno).
 */
export function cancelExpectedFor(
  cancel: CancelDecision,
):
  | { mode: "refund" | "cancel"; refundCents: number }
  | { mode: "forfeit"; forfeitCents: number; feeCents: number; feeOwedCents: number }
  | null {
  if (cancel.mode === "refund") return { mode: "refund", refundCents: cancel.refundCents };
  if (cancel.mode === "cancel") return { mode: "cancel", refundCents: 0 };
  if (cancel.mode === "forfeit") {
    return { mode: "forfeit", forfeitCents: cancel.forfeitCents, feeCents: cancel.feeCents, feeOwedCents: cancel.feeOwedCents };
  }
  return null;
}

export function BookingCancelAction({
  scope,
  bookingId,
  scheduledForIso,
  summary,
  texts,
  cancel,
  closed = false,
}: {
  scope: PortalManageScope;
  bookingId: string;
  scheduledForIso: string;
  /** «Jueves 12 de noviembre, 10:30 · Consulta con Lic. X» (lo arma la page). */
  summary: string;
  /** Copy de K-SELF ya armado en el server (`manageTexts`). */
  texts: ManageTexts;
  cancel: CancelDecision;
  /** ZB-4: el turno ya está cancelado (la page monta la isla igual): sin acciones, solo el resultado que queda a la vista. */
  closed?: boolean;
}) {
  const router = useRouter();
  const save = useLightSave();
  const [sheet, setSheet] = useState<Sheet>(null);
  const [sheetError, setSheetError] = useState<string | null>(null);
  // `persist`: el resultado de «Cancelar igual» con lo que quedó (ZB-4) sigue a la vista después de que la page se re-renderiza
  // como cancelado (la page monta la isla en el mismo lugar con o sin cancelar); el resto se va como antes.
  const [outcome, setOutcome] = useState<{ tone: "ok" | "danger"; text: string; href?: string | null; persist?: boolean } | null>(null);
  const uuid = useRef<string>("");

  const forfeit = !closed && cancel.mode === "forfeit" ? cancel : null;
  const canCancel = !closed && (cancel.mode === "refund" || cancel.mode === "cancel" || forfeit !== null);
  const canNotify = !closed && cancel.mode === "notify" && !cancel.alreadyNotified;
  const lateContact = !closed && cancel.mode === "whatsapp" ? cancel : null;
  const shown = outcome && (outcome.persist || canCancel || canNotify || lateContact) ? outcome : null;
  if (!canCancel && !canNotify && !lateContact && !shown) return null;

  const open = (which: Exclude<Sheet, null>) => {
    uuid.current = sheetUuid();
    setSheetError(null);
    setOutcome(null);
    setSheet(which);
  };
  const close = () => {
    // B7: con la action en vuelo la hoja no se cierra por ninguna vía.
    if (save.busy) return;
    setSheet(null);
  };
  const failed = (r: { error: string; code: PortalManageErrorCode }) => {
    if (RELOAD_CODES.has(r.code)) {
      setSheet(null);
      setOutcome({ tone: "danger", text: r.error });
      // refresh-ok: en un rechazo la action NO revalida (no escribió nada) y el DTO que pintó la hoja quedó viejo.
      router.refresh();
    } else {
      setSheetError(r.error);
    }
  };

  const confirmCancel = () =>
    save.run("cancel", async () => {
      const expected = cancelExpectedFor(cancel);
      if (!expected) return;
      const r = await cancelPortalBookingAction({
        scope,
        bookingId,
        expectedScheduledFor: scheduledForIso,
        expected,
        sheetUuid: uuid.current,
      });
      if (!r.ok) return failed(r);
      setSheet(null);
      // ZB-4 (BC3): con «Cancelar igual», lo que quedó (cargo o seña) y dónde se paga. «Cancelaste el turno…» lo dice el
      // bloque del cancelado de la page; acá va lo que sigue, y queda a la vista cuando la page se re-renderiza.
      if (expected.mode === "forfeit" && texts.cancelledForfeit) {
        setOutcome({ tone: "ok", text: texts.cancelledForfeit, href: texts.paymentsHref, persist: true });
        return;
      }
      const pending = r.data.refund?.status === "pending";
      setOutcome({
        tone: "ok",
        text: r.data.refund
          ? pending
            ? texts.refundByClinic
            : MANAGE_BUSY_COPY.cancelledRefund
          : texts.cancelledNoMoney,
      });
    });

  const confirmNotify = () =>
    save.run("notify", async () => {
      const r = await notifyPortalCannotAttendAction({ scope, bookingId, expectedScheduledFor: scheduledForIso });
      if (!r.ok) return failed(r);
      setSheet(null);
      setOutcome({ tone: "ok", text: MANAGE_BUSY_COPY.notified });
    });

  const body = texts.cancelBody;
  const thrown = save.thrown;

  return (
    <>
      {shown ? (
        <p className={s.note} data-tone={shown.tone} role={shown.tone === "ok" ? "status" : "alert"} data-cancel-outcome="">
          {shown.tone === "ok" ? <IconCheck /> : <IconInfo />}
          <span>
            {shown.text}
            {shown.href ? (
              <>
                {" "}
                <a href={shown.href} data-cancelled-pay="">
                  {texts.goToPayments}
                </a>
              </>
            ) : null}
          </span>
        </p>
      ) : null}
      {lateContact ? <LateContact c={lateContact} texts={texts} /> : null}
      {canCancel ? (
        <button
          type="button"
          className={`${s.btn} ${s.block}`}
          data-variant="dangerText"
          onClick={() => open("cancel")}
          aria-haspopup="dialog"
          data-cancel-forfeit={forfeit ? "" : undefined}
        >
          {forfeit ? forfeit.confirmLabel : texts.cancel}
        </button>
      ) : null}
      {canNotify ? (
        <button type="button" className={`${s.btn} ${s.block}`} data-variant="outline" onClick={() => open("notify")} aria-haspopup="dialog">
          {texts.notify}
        </button>
      ) : null}

      {canCancel ? (
        <PortalSheet
          open={sheet === "cancel"}
          onClose={close}
          dismissible={!save.busy}
          title={forfeit ? texts.forfeitTitle : texts.cancelTitle}
          description={summary}
          footer={
            <div className={s.actions}>
              {sheetError || thrown ? (
                <p className={s.error} role="alert">
                  {sheetError ?? thrown}
                </p>
              ) : null}
              {/* GA LOAD-PUB: la A4 de `.k-busy` con `aria-busy` en el botón que trabaja (antes solo cambiaba el texto). */}
              <button
                type="button"
                className={`${s.btn} ${s.block} k-busy`}
                data-variant="danger"
                onClick={confirmCancel}
                disabled={save.busy}
                aria-busy={save.isBusy("cancel") || undefined}
                data-confirm-cancel=""
              >
                {save.isBusy("cancel") ? MANAGE_BUSY_COPY.cancelling : forfeit ? forfeit.confirmLabel : texts.cancelConfirm}
              </button>
              <button type="button" className={`${s.btn} ${s.block}`} onClick={close} disabled={save.busy}>
                {forfeit ? texts.forfeitDismiss : texts.cancelDismiss}
              </button>
            </div>
          }
        >
          {body ? (
            <p className={s.note} data-tone={cancel.mode === "refund" ? "ok" : forfeit ? "warn" : undefined}>
              {cancel.mode === "refund" ? <IconCheck /> : <IconInfo />}
              <span>{body}</span>
            </p>
          ) : null}
        </PortalSheet>
      ) : null}

      {canNotify ? (
        <PortalSheet
          open={sheet === "notify"}
          onClose={close}
          dismissible={!save.busy}
          title={texts.notifyTitle}
          description={texts.notifyBody}
          footer={
            <div className={s.actions}>
              {sheetError || thrown ? (
                <p className={s.error} role="alert">
                  {sheetError ?? thrown}
                </p>
              ) : null}
              <button
                type="button"
                className={`${s.btn} ${s.block} k-busy`}
                data-variant="primary"
                onClick={confirmNotify}
                disabled={save.busy}
                aria-busy={save.isBusy("notify") || undefined}
                data-confirm-notify=""
              >
                {/* GA LOAD-PUB: mientras avisa, la A4 ocupa el lugar del ícono (no los dos). */}
                {save.isBusy("notify") ? null : <IconSend />}
                {save.isBusy("notify") ? MANAGE_BUSY_COPY.notifying : texts.notifyConfirm}
              </button>
              <button type="button" className={`${s.btn} ${s.block}`} onClick={close} disabled={save.busy}>
                {texts.notifyDismiss}
              </button>
            </div>
          }
        />
      ) : null}
    </>
  );
}

/**
 * BC3 C-AUS4 · modo `whatsapp` (tarde, sin seña ni multa): sin botón de cancelar. El mensaje armado en el server (solo
 * día y hora, sin servicio ni profesional) con «Copiar», el WhatsApp del consultorio (el `wa.me` del server, que ya
 * lleva el mensaje) y el teléfono; cualquiera de los dos puede faltar (solo el mensaje). Nada se escribe.
 */
function LateContact({ c, texts }: { c: Extract<CancelDecision, { mode: "whatsapp" }>; texts: ManageTexts }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(c.message);
      setCopied(true);
    } catch {
      // Sin permiso de portapapeles (http, iframe, navegador viejo): el mensaje queda a la vista para copiarlo a mano.
    }
  };
  return (
    <section className={`${s.card} ${s.cardPad}`} aria-labelledby="late-contact-h" data-late-contact="">
      <h2 className={s.cardH} id="late-contact-h">
        {texts.lateContactTitle}
      </h2>
      <p className={s.note} style={{ userSelect: "all" }}>
        <IconChat />
        <span>{c.message}</span>
      </p>
      <div className={s.actions}>
        <button type="button" className={`${s.btn} ${s.block}`} data-variant="tinted" onClick={copy} aria-live="polite">
          {copied ? (
            <>
              <IconCheck />
              {texts.copied}
            </>
          ) : (
            texts.copyMessage
          )}
        </button>
        {c.whatsappHref ? (
          <a
            className={`${s.btn} ${s.block}`}
            data-variant="primary"
            href={c.whatsappHref}
            target="_blank"
            rel="noopener noreferrer"
            data-late-contact-chat=""
          >
            <IconChat />
            {texts.whatsapp}
            {c.whatsappLabel ? ` · ${c.whatsappLabel}` : ""}
            <span className="k-sr-only"> (se abre en otra pestaña)</span>
          </a>
        ) : null}
        {c.phoneHref ? (
          <a className={`${s.btn} ${s.block}`} data-variant="outline" href={c.phoneHref} data-late-contact-phone="">
            <IconPhone />
            {texts.call}
            {c.phoneLabel ? ` · ${c.phoneLabel}` : ""}
          </a>
        ) : null}
      </div>
    </section>
  );
}

export type PayOption = { purpose: "DEPOSIT" | "REST"; amountCents: number; label: string };

/**
 * «Pagar» desde el detalle (C-PP-M1): las opciones y los montos son los que el server aceptaría AHORA
 * (`getPortalBookingPayOptions`); la action vuelve a decidir bajo `Booking FOR UPDATE` con sus montos, nunca los del
 * cliente. OK → a Mercado Pago (`checkoutUrl`). La pantalla Pagos (estado de cuenta, «Pagar el plan») es de UI-PAY.
 */
export function BookingPayAction({
  scope,
  bookingId,
  summary,
  options,
}: {
  scope: PortalManageScope;
  bookingId: string;
  summary: string;
  options: readonly PayOption[];
}) {
  const router = useRouter();
  const save = useLightSave();
  const [picked, setPicked] = useState<PayOption | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [leaving, setLeaving] = useState(false);
  const uuid = useRef<string>("");
  if (options.length === 0) return null;

  const open = (o: PayOption) => {
    uuid.current = sheetUuid();
    setError(null);
    setPicked(o);
  };
  const busy = save.busy || leaving;
  const close = () => {
    if (busy) return;
    setPicked(null);
  };
  const go = () =>
    save.run("pay", async () => {
      if (!picked) return;
      const r = await startPortalBookingPaymentAction({ scope, bookingId, purpose: picked.purpose, sheetUuid: uuid.current });
      if (!r.ok) {
        setError(r.error);
        // refresh-ok: en un rechazo la action NO revalida (no escribió nada); las opciones de pago cambiaron.
        if (RELOAD_CODES.has(r.code)) router.refresh();
        return;
      }
      // Se queda «Abriendo Mercado Pago…» hasta que el navegador se va (sin volver a habilitar el botón).
      setLeaving(true);
      window.location.assign(r.data.checkoutUrl);
    });

  return (
    <>
      {options.map((o, i) => (
        <button
          key={o.purpose}
          type="button"
          className={`${s.btn} ${s.block}`}
          data-variant={i === 0 ? "primary" : "tinted"}
          onClick={() => open(o)}
          aria-haspopup="dialog"
          data-pay={o.purpose}
        >
          {o.label} · {formatARS(o.amountCents)}
        </button>
      ))}
      <PortalSheet
        open={picked !== null}
        onClose={close}
        dismissible={!busy}
        title={picked?.label ?? ""}
        description={summary}
        footer={
          <div className={s.actions}>
            {error || save.thrown ? (
              <p className={s.error} role="alert">
                {error ?? save.thrown}
              </p>
            ) : null}
            {/* GA LOAD-PUB: la A4 de `.k-busy` mientras pide el link y hasta que el navegador se va a Mercado Pago. */}
            <button type="button" className={`${s.btn} ${s.block} k-busy`} data-variant="primary" onClick={go} disabled={busy} aria-busy={busy || undefined}>
              {busy ? PAY_SHEET_TEXT.busy : PAY_SHEET_TEXT.go}
              {busy ? null : <IconExternal />}
            </button>
            <button type="button" className={`${s.btn} ${s.block}`} onClick={close} disabled={busy}>
              {PAY_SHEET_TEXT.later}
            </button>
          </div>
        }
      >
        {picked ? (
          <>
            <p className={s.amount}>{formatARS(picked.amountCents)}</p>
            <p className={s.tiny}>{PAY_SHEET_TEXT.how}</p>
          </>
        ) : null}
      </PortalSheet>
    </>
  );
}
