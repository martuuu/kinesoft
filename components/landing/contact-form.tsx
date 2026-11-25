"use client";

import { useEffect, useRef, useState } from "react";
import { useFormState, useFormStatus } from "react-dom";
import type { SaasPlan } from "@prisma/client";
import { submitLeadForm } from "@/lib/leads";
import type { ActionResult } from "@/lib/validation";
import type { GaLeadType } from "@/lib/analytics/events";
import { Field } from "@/components/ui/field";
import { PhoneInput } from "@/components/ui/phone-input";
import { Button, ButtonLink } from "@/components/ui/button";
import { IconAlert, IconCheckCircle } from "@/components/ui/icons";
import { ArrowIcon } from "@/components/marketing/kit/parts";
import styles from "./contact-form.module.css";

/**
 * Formulario de contacto de la landing (VX2-c2, C-VX-L) → `submitLeadForm` (lead en la bandeja de /plataforma, C-PL11).
 *
 * - **Funciona sin JS**: `useFormState(submitLeadForm, null)` con la server action directa (no envuelta: envolverla en
 *   una función del cliente rompe el progressive enhancement). Sin JS el POST va igual y la página vuelve con el estado.
 * - **`startedAt` obligatorio** (PL-Z a4#2, `leadBotVerdict`): hidden con el instante del render SSR/ISR, que se
 *   reemplaza por `Date.now()` al montar. Sin JS queda el del render, que siempre tiene más de 3 s de antigüedad, así
 *   que un humano sin JS no cae como bot. Cierra la fila `a4#2 lead-sin-startedAt` de AUDIT.
 * - **Honeypot `website`** fuera de pantalla (no `display:none`, que algunos bots detectan), `tabIndex={-1}`,
 *   `autoComplete="off"` y el contenedor `aria-hidden`: ni el teclado ni el lector de pantalla llegan.
 * - Estados: éxito con `role="status"`, error con `role="alert"`; al cambiar el estado el foco va al mensaje
 *   (`tabIndex={-1}`) para que quien usa teclado o lector no quede abajo del botón sin enterarse.
 * - Sin framer (C-F3: la landing es superficie pública).
 * - PV (§27, TK-U2): lo monta también `/contacto` (sin sesión). Ahí suma `source` oculto (el origen del ticket en
 *   /plataforma: Web · precios, Plan Libre…; `submitLeadForm` ignora uno inválido y cae en LANDING), el plan del link
 *   preseleccionado (`defaultPlan`), un `title` para nombrar el form (allá no está la `h2#contacto-title` de la
 *   landing) y `stacked` (una columna; el éxito deja solo el aviso). Desde GA WEB-PUL, `/contacto` va en el shell del
 *   sitio (`MarketingShell`) y pide el CTA lima del sistema (`submitLook="site"`).
 */

export type PlanOption = { value: SaasPlan; label: string };
export type ContactFormLimits = { name: number; email: number; phone: number; clinicName: number; message: number };

/**
 * GA WA2 LEGC-K: `ticketRef` = número de pedido del ticket (`ticketRef` de `lib/support-ticket-sources.ts`). Opcional:
 * el acuse de un bot descartado no lo trae, y el form tiene que andar igual con la action de antes.
 */
type LeadState = ActionResult<{ received: true; ticketRef?: string }> | null;

/**
 * GA WA2 LEGC-K: copy de un pedido legal («Botón de arrepentimiento», «Darme de baja»; `LEGAL_REQUEST_COPY`). Con él, el
 * form no pregunta el plan, trae el mensaje escrito y el acuse muestra el número de pedido.
 */
export type ContactRequestCopy = {
  messageLabel: string;
  defaultMessage: string;
  submit: string;
  successTitle: string;
  successText: string;
};

/** Puro: frase del número de pedido del acuse, o null si la action no lo trajo. */
export function requestRefText(state: LeadState): string | null {
  if (!state || !state.ok) return null;
  const ref = state.data.ticketRef?.trim();
  return ref ? `Tu número de pedido es ${ref}.` : null;
}

export const CONTACT_SUCCESS_TITLE = "Recibimos tu consulta.";
export const CONTACT_SUCCESS_TEXT = "Te respondemos al email que dejaste.";
export const CONTACT_ERROR_FALLBACK = "No pudimos enviar tu consulta. Probá de nuevo en unos minutos.";

/** Puro: estado de la action → mensaje visible. `null` = todavía no se envió. */
export function contactFeedback(state: LeadState): { kind: "success" | "error"; text: string } | null {
  if (!state) return null;
  if (state.ok) return { kind: "success", text: CONTACT_SUCCESS_TEXT };
  return { kind: "error", text: state.error?.trim() || CONTACT_ERROR_FALLBACK };
}

/** Puro: primer error de un campo (los nombres son las claves de `submitLead`). */
export function contactFieldError(state: LeadState, field: string): string | undefined {
  if (!state || state.ok) return undefined;
  return state.fieldErrors?.[field]?.[0];
}

function SubmitButton({ look, label = "Enviar consulta" }: { look: "app" | "site"; label?: string }) {
  const { pending } = useFormStatus();
  // aria-disabled y no `disabled`: el botón no pierde el foco mientras envía; el doble click se corta acá.
  const guard = (e: { preventDefault: () => void }) => {
    if (pending) e.preventDefault();
  };
  if (look === "site") {
    // [GA WEB-PUL 3] En `/contacto` (shell del sitio) el botón es el CTA lima del sistema, con la flecha en su círculo:
    // el mismo `.btn` de las páginas de la marca. Mientras envía, el spinner ocupa el lugar de la flecha.
    return (
      <button type="submit" className={styles.cta} aria-disabled={pending || undefined} aria-busy={pending || undefined} onClick={guard}>
        {pending ? "Enviando…" : label}
        <span className={styles.ctaIcon} aria-hidden="true">
          {pending ? <span className="k-spinner" /> : <ArrowIcon />}
        </span>
      </button>
    );
  }
  return (
    <Button type="submit" size="lg" aria-disabled={pending || undefined} onClick={guard}>
      {pending ? (
        <>
          <span className="k-spinner" aria-hidden="true" />
          Enviando…
        </>
      ) : (
        label
      )}
    </Button>
  );
}

export function ContactForm({
  startedAt,
  planOptions,
  limits,
  source,
  topic,
  defaultPlan,
  title,
  stacked = false,
  gaLeadType = "contacto",
  gaLocation,
  submitLook = "app",
  request,
}: {
  startedAt: number;
  planOptions: PlanOption[];
  limits: ContactFormLimits;
  /** Origen LEAD del ticket (`LEAD_TICKET_SOURCES`); sin él, el server usa LANDING. */
  source?: string;
  /** GA SIT (C-SIT18): tema del ticket (hoy solo `SITE_PRO`, desde `/contacto?motivo=sitio-pro`); el server lo valida. */
  topic?: string;
  defaultPlan?: SaasPlan;
  /** Nombre accesible del form cuando no está en la landing (allá lo nombra `#contacto-title`). */
  title?: string;
  stacked?: boolean;
  /**
   * [GA-5-ZF M4] `generate_lead` de GA4 al enviar (`data-ga-submit`, lo manda el script en línea): `sitio_pro` si se
   * llegó por `motivo=sitio-pro`, si no `contacto`. Los atributos van escritos a mano (y no con `gaSubmitAttrs`) para no
   * sumar la tabla de eventos ni el registro de rutas al chunk de esta isla: de `events.ts` solo se importa el tipo.
   */
  gaLeadType?: GaLeadType;
  /** `location` del evento (un token). Default: `contacto` en `/contacto` (`stacked`), `home_contacto` en la home. */
  gaLocation?: string;
  /** [GA WEB-PUL 3] `site` = el CTA lima del sitio de la marca (`/contacto`, dentro de `MarketingShell`). */
  submitLook?: "app" | "site";
  /** GA WA2 LEGC-K: pedido legal (arrepentimiento o baja). */
  request?: ContactRequestCopy;
}) {
  const [state, formAction] = useFormState(submitLeadForm, null);
  const [shownAt, setShownAt] = useState(startedAt);
  const formRef = useRef<HTMLFormElement>(null);
  // GA WA2 TEL-U-SHOW: `PhoneInput` guarda el texto en su estado (no lo vacía `form.reset()`): se remonta con otra key.
  const [phoneResetKey, setPhoneResetKey] = useState(0);
  const messageRef = useRef<HTMLDivElement>(null);

  // Con JS, el reloj arranca cuando el form de verdad se mostró (el valor SSR puede ser de hace una hora por el ISR).
  useEffect(() => {
    setShownAt(Date.now());
  }, []);

  useEffect(() => {
    if (!state) return;
    messageRef.current?.focus();
    // Éxito: se vacían los campos para que no quede un segundo envío a un click.
    if (state.ok) {
      formRef.current?.reset();
      setPhoneResetKey((k) => k + 1);
    }
  }, [state]);

  const feedback = contactFeedback(state);
  const err = (f: string) => contactFieldError(state, f);
  const refText = request ? requestRefText(state) : null;
  const successTitle = request ? request.successTitle : CONTACT_SUCCESS_TITLE;
  const successText = request ? request.successText : feedback?.text;

  // PV ZF2 (M5): en /contacto (`stacked`) el éxito dejaba el form vacío debajo del aviso, y un segundo «Enviar consulta»
  // abría otro ticket igual en /plataforma. Ahí la página es solo el form: con éxito queda el aviso y la salida. En la
  // landing (no `stacked`) el form sigue, porque está en medio de la página y el aviso alcanza.
  if (stacked && feedback?.kind === "success") {
    return (
      <div className={`${styles.form} ${styles.stacked}`}>
        <div ref={messageRef} tabIndex={-1} role="status" className={`k-alert k-alert-success ${styles.message}`}>
          <IconCheckCircle />
          <span>
            <strong>{successTitle}</strong> {successText}
            {refText ? (
              <>
                {" "}
                <strong data-ticket-ref>{refText}</strong>
              </>
            ) : null}
          </span>
        </div>
        <div>
          <ButtonLink href="/" variant="ghost" size="md">
            Volver al inicio
          </ButtonLink>
        </div>
      </div>
    );
  }

  return (
    <form
      ref={formRef}
      action={formAction}
      className={stacked ? `${styles.form} ${styles.stacked}` : styles.form}
      {...(title ? { "aria-label": title } : { "aria-labelledby": "contacto-title" })}
      data-ga-submit="generate_lead"
      data-ga-lead-type={gaLeadType}
      data-ga-location={gaLocation ?? (stacked ? "contacto" : "home_contacto")}
    >
      {feedback?.kind === "success" && (
        <div ref={messageRef} tabIndex={-1} role="status" className={`k-alert k-alert-success ${styles.message}`}>
          <IconCheckCircle />
          <span>
            <strong>{successTitle}</strong> {successText}
            {refText ? (
              <>
                {" "}
                <strong data-ticket-ref>{refText}</strong>
              </>
            ) : null}
          </span>
        </div>
      )}
      {feedback?.kind === "error" && (
        <div ref={messageRef} tabIndex={-1} role="alert" className={`k-alert ${styles.message}`}>
          <IconAlert />
          <span>{feedback.text}</span>
        </div>
      )}

      <div className={styles.two}>
        <Field id="contact-name" label="Nombre" error={err("name")}>
          <input className="k-input k-input-lg" name="name" type="text" autoComplete="name" required maxLength={limits.name} />
        </Field>
        <Field id="contact-email" label="Email" error={err("email")}>
          <input
            className="k-input k-input-lg"
            name="email"
            type="email"
            inputMode="email"
            autoComplete="email"
            required
            maxLength={limits.email}
          />
        </Field>
      </div>

      <div className={styles.two}>
        {/* GA WA2 TEL-U-SHOW (adopción #19): `PhoneInput` opcional, cualquier tipo; manda el E.164 en el hidden `phone`
            (`lib/leads.ts` lo valida con `phoneField({ optional: true })`). El error del server va al control (no al
            `Field`) para no repetirlo debajo del que el control ya pinta. */}
        <Field id="contact-phone" label="Teléfono" optional>
          <PhoneInput key={phoneResetKey}
            id="contact-phone"
            name="phone"
            mode="any"
            optional
            error={err("phone")}
            inputClassName="k-input k-input-lg"
          />
        </Field>
        <Field id="contact-clinic" label="Consultorio" optional error={err("clinicName")}>
          <input
            className="k-input k-input-lg"
            name="clinicName"
            type="text"
            autoComplete="organization"
            maxLength={limits.clinicName}
          />
        </Field>
      </div>

      {request ? null : (
        <Field id="contact-plan" label="Plan que te interesa" optional error={err("planInterest")}>
          <select className="k-input k-input-lg" name="planInterest" defaultValue={defaultPlan ?? ""}>
            <option value="">Todavía no sé</option>
            {planOptions.map((p) => (
              <option key={p.value} value={p.value}>
                {p.label}
              </option>
            ))}
          </select>
        </Field>
      )}

      <Field id="contact-message" label={request?.messageLabel ?? "Mensaje"} hint="No incluyas datos de pacientes." error={err("message")}>
        <textarea
          className="k-input"
          name="message"
          rows={5}
          required
          maxLength={limits.message}
          defaultValue={request?.defaultMessage}
        />
      </Field>

      <div className={styles.hp} aria-hidden="true">
        <label htmlFor="contact-website">No completar</label>
        <input id="contact-website" name="website" type="text" tabIndex={-1} autoComplete="off" defaultValue="" />
      </div>
      <input type="hidden" name="startedAt" value={String(shownAt)} />
      {source && <input type="hidden" name="source" value={source} />}
      {topic && <input type="hidden" name="topic" value={topic} />}

      <div>
        <SubmitButton look={submitLook} label={request?.submit} />
      </div>
    </form>
  );
}
