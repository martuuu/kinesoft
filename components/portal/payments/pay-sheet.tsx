"use client";

/**
 * [PP-UI-PAY] Disparador + hoja «Pagar» de la pestaña Pagos (prototipo `sh-pagar-sena`, `sh-pagar-resto`,
 * `sh-pagar-sesion`, `sh-pagar-plan`). Es la única isla de la pestaña: todo lo demás es HTML del server.
 *
 * Contrato (C-PP-M1 / C-PP-M5; B7 de PP-W1-FIX; brief de W4):
 *  - La hoja es un `<form method="post">` al route handler de la pestaña, que responde 303 al checkout de Mercado Pago.
 *    Sin server action ni `useLightSave`: no hay respuesta que manejar en el cliente (el navegador sigue el 303) y la isla
 *    queda chica. Lo que `useLightSave` garantiza se cumple igual: el botón pasa a «Abriendo Mercado Pago…» y se
 *    deshabilita al enviar (cero doble clic: un segundo submit se corta en `onSubmit`) y nada tira al boundary.
 *  - `sheetUuid`: uno NUEVO por apertura (idempotencia del server: un doble envío de la misma hoja es un replay, el mismo
 *    cobro). Si el navegador vuelve con «atrás» desde Mercado Pago (bfcache), la hoja se cierra y el botón se rehabilita.
 *  - Los montos y rótulos llegan ARMADOS del server (`choices[].amount` ya con `formatARS`): la isla no calcula ni
 *    formatea plata (y no se lleva `lib/format` al bundle).
 *  - D-PP-18: con más de una opción (modo «Ambos», o seña y resto de un turno) son radios en la MISMA hoja; el valor es
 *    la elección codificada (`encodePayChoice`), que el server vuelve a validar.
 *  - B7: mientras se envía, la hoja no se cierra (`dismissible={false}`) y su `onClose` se ignora.
 */
import { useEffect, useState, type ReactNode } from "react";
import { PortalSheet } from "@/components/portal/ui/sheet";
import { sheetUuid } from "@/components/portal/clinic/clinic-format";
import { IconExternal } from "@/components/portal/clinic/icons";
import c from "@/components/portal/clinic/clinic.module.css";
import { PAY_SHEET_TEXT as T } from "./pay-sheet-copy";
import s from "./payments.module.css";

export type PaySheetChoice = { value: string; title: string; sub?: string; amount: string };

export type PaySheetProps = {
  /** URL del POST (`paymentStartHref(slug)`). */
  action: string;
  triggerLabel: ReactNode;
  triggerVariant?: "primary" | "tinted";
  /** `sm` = botón de fila (44 px); `block` = ancho completo (50 px). */
  triggerSize?: "sm" | "block";
  /** `aria-label` del disparador cuando el rótulo solo no alcanza («Pagar» de una fila). */
  triggerAriaLabel?: string;
  title: string;
  description?: string;
  /** Una o más opciones; con una sola no hay radios. */
  choices: readonly PaySheetChoice[];
  /** Filas de detalle armadas en el server (pactado, pagado, vas a pagar). Con ellas no va el monto grande (ya está en
   *  «Vas a pagar», como el prototipo `sh-pagar-plan` en modo Total). */
  details?: ReactNode;
  /** Aclaración chica arriba de los botones (default: cómo se paga en Mercado Pago). */
  note?: string;
  /** `data-pay-sheet` del disparador (E2E y tests). */
  testId?: string;
};

export function PaySheet({
  action,
  triggerLabel,
  triggerVariant = "tinted",
  triggerSize = "block",
  triggerAriaLabel,
  title,
  description,
  choices,
  details,
  note,
  testId,
}: PaySheetProps) {
  const [open, setOpen] = useState(false);
  const [uuid, setUuid] = useState("");
  const [sending, setSending] = useState(false);

  // Volver con «atrás» desde Mercado Pago restaura la página del bfcache tal cual quedó («Abriendo…», deshabilitado).
  useEffect(() => {
    const onShow = (e: PageTransitionEvent) => {
      if (!e.persisted) return;
      setSending(false);
      setOpen(false);
    };
    window.addEventListener("pageshow", onShow);
    return () => window.removeEventListener("pageshow", onShow);
  }, []);

  if (choices.length === 0) return null;
  const single = choices.length === 1;

  return (
    <>
      <button
        type="button"
        className={`${c.btn} ${triggerSize === "sm" ? c.btnSm : c.block}`}
        data-variant={triggerVariant}
        data-pay-sheet={testId}
        aria-haspopup="dialog"
        aria-label={triggerAriaLabel}
        onClick={() => {
          setUuid(sheetUuid());
          setSending(false);
          setOpen(true);
        }}
      >
        {triggerLabel}
      </button>
      <PortalSheet
        open={open}
        onClose={() => {
          if (!sending) setOpen(false);
        }}
        dismissible={!sending}
        title={title}
        description={description}
      >
        <form
          method="post"
          action={action}
          className={s.sheetForm}
          onSubmit={(e) => {
            if (sending) {
              e.preventDefault();
              return;
            }
            setSending(true);
          }}
        >
          <input type="hidden" name="sheetUuid" value={uuid} />
          {single ? (
            <>
              <input type="hidden" name="choice" value={choices[0]!.value} />
              {details ? null : <p className={c.amount}>{choices[0]!.amount}</p>}
            </>
          ) : (
            <fieldset className={s.choices}>
              <legend className="k-sr-only">{T.pick}</legend>
              {choices.map((o, i) => (
                <label key={o.value} className={s.choice} data-pay-choice={o.value}>
                  <input type="radio" name="choice" value={o.value} defaultChecked={i === 0} />
                  <span className={s.choiceMain}>
                    <span className={s.choiceTitle}>{o.title}</span>
                    {o.sub ? <span className={s.choiceSub}>{o.sub}</span> : null}
                  </span>
                  <b className={s.choiceAmount}>{o.amount}</b>
                </label>
              ))}
            </fieldset>
          )}
          {details}
          <p className={c.tiny}>{note ?? T.how}</p>
          <div className={c.actions}>
            <button type="submit" className={`${c.btn} ${c.block}`} data-variant="primary" disabled={sending || !uuid}>
              {sending ? T.busy : T.go}
              {sending ? null : <IconExternal />}
            </button>
            <button type="button" className={`${c.btn} ${c.block}`} disabled={sending} onClick={() => setOpen(false)}>
              {T.later}
            </button>
          </div>
        </form>
      </PortalSheet>
    </>
  );
}
