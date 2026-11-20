"use client";

/**
 * GA SIT-UE (SIT-D §6.1, §7.2; diseño de la corrida 6 §4.8): «Mejorá tu sitio» (Base y Pedido enviado), la tarjeta del
 * Sitio guardado (Caído) y el Drawer «Pedir el Sitio».
 *
 * - El precio sale de la oferta vigente (`editor.sitePriceCents`, de `getPublicOffer`), nunca de una constante.
 * - «Pedir el Sitio» no cobra: abre un ticket (`requestSiteUpgrade`, idempotente). Drawer con dirty-guard y
 *   `useSaveAction` (busy desde el clic, sin doble envío).
 * - Sin claims inventados: la lista de lo que suma el Sitio es la del prototipo aprobado, recortada a lo que se
 *   construye hoy (un solo estilo, sin galería ni portada).
 * - Sitio PRO: a presupuesto, por el formulario de contacto con el tema `SITE_PRO` (`/contacto?motivo=sitio-pro`, el
 *   mismo link de la página de precios; acá se escribe literal para no traer el módulo de marketing a Configuración).
 */
import { useState } from "react";
import { Card } from "@/components/ui/card";
import { Button, ButtonLink } from "@/components/ui/button";
import { ACCESS_WALL_PLANS_HREF } from "@/components/ui/access-wall";
import { Drawer } from "@/components/ui/drawer";
import { FormField } from "@/components/ui/form-field";
import { Tag } from "@/components/ui/tag";
import { useSaveAction } from "@/hooks/use-save-action";
import { requestSiteUpgrade } from "@/lib/clinic-site-request";
import {
  SITE_REQUEST_MESSAGE_MAX,
  SITE_REQUEST_PAYMENT_LABEL,
  planLabelsList,
  type SiteAnnualBonus,
  type SiteEditor,
} from "@/lib/clinic-site-settings-schemas";
import type { SiteRequestPayment } from "@/lib/clinic-site-types";
import { siteSavedSummary, sitePriceLine } from "./site-panel-logic";
import styles from "../site-panel.module.css";

export const SITE_PRO_CONTACT_HREF = "/contacto?motivo=sitio-pro";

export const SITE_UPGRADE_COPY = {
  title: "Mejorá tu sitio",
  lead: "Tu página hoy tiene lo básico. Con el Sitio pasa a ser la presentación completa del consultorio, armada con lo que ya cargaste en la app.",
  baseName: "Base",
  baseNow: "Lo tenés hoy",
  baseIncluded: "Incluido en todos los planes",
  baseItems: ["Logo, nombre y frase", "Botón «Sacar turno»", "«Ingresar» para tus pacientes", "Los colores del consultorio"],
  siteName: "Sitio",
  siteItems: [
    "Todo lo de Base, y además:",
    // C6-ZA-3: «Precisa» no pinta fotos (C-SIT3: tampoco viajan); no se promete lo que el estilo no muestra.
    "Profesionales con especialidad y «Sacar turno con…»",
    "Servicios con duración y, si querés, el valor",
    "Horarios, sedes con cómo llegar y obras sociales",
    "Contacto con WhatsApp e Instagram",
    "Lo dejamos listo nosotros: la puesta a punto inicial va incluida",
  ],
  // C6-ZA-4: los planes salen de la oferta vigente (`editor.annualBonus`), nunca escritos fijos.
  annual: (plans: string) => `Bonificado si pagás el año: en los planes ${plans}, pagando el año entero el Sitio no se cobra.`,
  request: "Pedir el Sitio",
  requested: "Pedido enviado",
  proName: "Sitio PRO",
  proLine: "Tu dominio propio, tu marca en el portal del paciente y desarrollo a medida. A presupuesto.",
  proCta: "Consultanos",
  fallenTitle: "Tu Sitio está guardado",
  recover: "Recuperar mi Sitio",
  drawerTitle: "Pedir el Sitio",
  drawerLead: "No se cobra nada ahora. Te escribimos al mail del consultorio para coordinar el pago y la puesta a punto.",
  oneTimeHint: "Seguís con tu plan como hasta ahora.",
  annualHint: (plans: string) => `En ${plans}, pagando el año entero, el Sitio no se cobra. Te mandamos el detalle antes de cambiar nada.`,
  message: "¿Algo que quieras contarnos?",
  messageHint: "Opcional.",
  send: "Enviar pedido",
  sending: "Enviando…",
  cancel: "Cancelar",
  sent: "Recibimos tu pedido del Sitio",
  dirty: "Si cerrás ahora, el pedido no se envía.",
} as const;

/** Formas de pago del Drawer: ANNUAL solo si la bonificación rige hoy para el plan del consultorio (C6-ZA-4). */
export function sitePaymentOptions(bonus: SiteAnnualBonus | null): SiteRequestPayment[] {
  return bonus ? ["ONE_TIME", "ANNUAL"] : ["ONE_TIME"];
}

export function SiteUpgradeCard({
  editor,
  hasSideImage,
  disabled,
  onRequested,
}: {
  editor: Pick<SiteEditor, "panel" | "sitePriceCents" | "content" | "tier" | "annualBonus">;
  hasSideImage: boolean;
  disabled?: boolean;
  onRequested: (requestedAt: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const requested = editor.panel === "requested";
  const price = sitePriceLine(editor.sitePriceCents);
  const bonus = editor.annualBonus;
  // C6-ZA-9: si volvió al Base porque la bonificación está en pausa (pago, baja, plan), lo que la recupera es la
  // suscripción, no comprar el Sitio: «Recuperar» lleva a «Plan y uso».
  const pausedBonus = editor.tier.paused !== null;

  return (
    <>
      {editor.panel === "fallen" ? (
        <Card className={styles.card} data-testid="site-fallen">
          <h3 className={styles.sectionTitle}>{SITE_UPGRADE_COPY.fallenTitle}</h3>
          <p className={styles.lead}>{siteSavedSummary(editor.content, hasSideImage)}</p>
          <div>
            {pausedBonus ? (
              <ButtonLink href={ACCESS_WALL_PLANS_HREF} variant="primary">
                {SITE_UPGRADE_COPY.recover}
              </ButtonLink>
            ) : (
              <Button type="button" variant="primary" onClick={() => setOpen(true)} disabled={disabled}>
                {SITE_UPGRADE_COPY.recover}
              </Button>
            )}
          </div>
        </Card>
      ) : (
        <Card className={styles.card} data-testid="site-upgrade">
          <div>
            <h3 className={styles.sectionTitle}>{SITE_UPGRADE_COPY.title}</h3>
            <p className={styles.lead}>{SITE_UPGRADE_COPY.lead}</p>
          </div>
          <div className={styles.tiers}>
            <div className={styles.tier}>
              <div className={styles.tierTop}>
                <span className={styles.tierName}>{SITE_UPGRADE_COPY.baseName}</span>
                <Tag tone="soft">{SITE_UPGRADE_COPY.baseNow}</Tag>
              </div>
              <div className={styles.tierPrice}>{SITE_UPGRADE_COPY.baseIncluded}</div>
              <ul className={styles.tierList}>
                {SITE_UPGRADE_COPY.baseItems.map((i) => (
                  <li key={i}>{i}</li>
                ))}
              </ul>
            </div>
            <div className={`${styles.tier} ${styles.tierHi}`}>
              <div className={styles.tierTop}>
                <span className={styles.tierName}>{SITE_UPGRADE_COPY.siteName}</span>
              </div>
              <div className={styles.tierPrice} data-testid="site-price">
                {price}
              </div>
              <ul className={styles.tierList}>
                {SITE_UPGRADE_COPY.siteItems.map((i) => (
                  <li key={i}>{i}</li>
                ))}
              </ul>
              {bonus && <p className={styles.toggleHint}>{SITE_UPGRADE_COPY.annual(planLabelsList(bonus.planLabels))}</p>}
              <Button
                type="button"
                variant="primary"
                onClick={() => setOpen(true)}
                disabled={disabled || requested}
              >
                {requested ? SITE_UPGRADE_COPY.requested : SITE_UPGRADE_COPY.request}
              </Button>
            </div>
          </div>
          <p className={styles.state}>
            <strong>{SITE_UPGRADE_COPY.proName}.</strong> {SITE_UPGRADE_COPY.proLine}{" "}
            <a href={SITE_PRO_CONTACT_HREF}>{SITE_UPGRADE_COPY.proCta}</a>
          </p>
        </Card>
      )}
      <RequestSiteDrawer
        open={open}
        priceLine={price}
        annualBonus={bonus}
        onClose={() => setOpen(false)}
        onSent={(at) => {
          setOpen(false);
          onRequested(at);
        }}
      />
    </>
  );
}

export function RequestSiteDrawer({
  open,
  priceLine,
  annualBonus,
  onClose,
  onSent,
}: {
  open: boolean;
  priceLine: string;
  annualBonus: SiteAnnualBonus | null;
  onClose: () => void;
  onSent: (requestedAt: string) => void;
}) {
  const [payment, setPayment] = useState<SiteRequestPayment>("ONE_TIME");
  const [message, setMessage] = useState("");
  const save = useSaveAction({ errorTo: "inline" });
  const dirty = payment !== "ONE_TIME" || message.trim() !== "";
  const over = [...message.trim()].length > SITE_REQUEST_MESSAGE_MAX;

  const send = async () => {
    const out = await save.run(() => requestSiteUpgrade({ payment, message }), { key: "request", success: SITE_UPGRADE_COPY.sent });
    if (out.kind === "ok") {
      setMessage("");
      setPayment("ONE_TIME");
      onSent(out.data.requestedAt);
    }
  };

  return (
    <Drawer open={open} onClose={onClose} title={SITE_UPGRADE_COPY.drawerTitle} dirty={dirty && !save.busy} dirtyMessage={SITE_UPGRADE_COPY.dirty}>
      <div className={styles.drawerBody} data-testid="site-request-drawer">
        <p className={styles.lead}>{SITE_UPGRADE_COPY.drawerLead}</p>
        <fieldset className={styles.paletteField}>
          <legend className={styles.paletteLegend}>¿Cómo lo querés pagar?</legend>
          {sitePaymentOptions(annualBonus).map((p) => (
            <label key={p} className={`${styles.radioRow} ${payment === p ? styles.radioRowOn : ""}`}>
              <input type="radio" name="site-payment" value={p} checked={payment === p} onChange={() => setPayment(p)} disabled={save.busy} />
              <span>
                <span className={styles.toggleLabel}>{p === "ONE_TIME" ? `Pagar ${priceLine.split(" · ")[0]}` : SITE_REQUEST_PAYMENT_LABEL.ANNUAL}</span>
                <span className={styles.toggleHint}>{p === "ONE_TIME" || !annualBonus ? SITE_UPGRADE_COPY.oneTimeHint : SITE_UPGRADE_COPY.annualHint(planLabelsList(annualBonus.planLabels))}</span>
              </span>
            </label>
          ))}
        </fieldset>
        <FormField
          as="textarea"
          rows={4}
          label={SITE_UPGRADE_COPY.message}
          value={message}
          onChange={setMessage}
          hint={`${SITE_UPGRADE_COPY.messageHint} Hasta ${SITE_REQUEST_MESSAGE_MAX} caracteres.`}
          error={save.fieldErrors?.message?.[0] ?? (over ? `El mensaje puede tener hasta ${SITE_REQUEST_MESSAGE_MAX} caracteres.` : undefined)}
          disabled={save.busy}
        />
        {save.error && !save.fieldErrors?.message && (
          <div role="alert" className={`${styles.note} ${styles.noteDanger}`}>
            <span>{save.error}</span>
          </div>
        )}
        <div className={styles.footerActions}>
          <Button type="button" variant="ghost" onClick={onClose} disabled={save.busy}>
            {SITE_UPGRADE_COPY.cancel}
          </Button>
          <Button type="button" variant="primary" onClick={() => void send()} disabled={over} busy={save.isBusy("request")} busyText={SITE_UPGRADE_COPY.sending}>
            {SITE_UPGRADE_COPY.send}
          </Button>
        </div>
      </div>
    </Drawer>
  );
}
