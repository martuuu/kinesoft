"use client";

/**
 * [GA OFE-UP · diseño `wip-20/ga-c6-design.md` §3.5, C-OFE3/C-OFE7/C-OFE10] Plataforma › Precios, sección «Pago anual
 * y oferta»: la etapa pública, el descuento por pagar el año (con vista previa por plan), la oferta lanzamiento, el
 * precio del Sitio y los días de prueba por plan. Cada renglón muestra lo vigente y el próximo cambio programado, y
 * «Cambiar» abre un Drawer (dirty-guard) con el valor, «Rige desde» y «Nota». Molde: `price-editor.tsx`.
 *
 * - Escritura por `usePlatformSave` (CF5-Y): `updateOffer` es `billing.price` (riesgo alto), así que pasa por la
 *   re-verificación de Plataforma. La confirmación (`useConfirm`) va ANTES de `save.run` (CF5-E2E2: un diálogo adentro
 *   de la transición se cuelga).
 * - Re-render después de guardar: (a) `updateOffer` revalida `/plataforma/precios` y los renglones llegan por props.
 *   El Drawer arma su estado inicial al abrirse, desde esas props.
 * - No hay «cancelar un cambio programado» (D-OFE-9): se programa otro que rija ya.
 * - Lógica pura (estado, validación, payload, textos) en `offer-logic.ts`, con sus tests.
 */
import { useState, type FormEvent } from "react";
import { Drawer } from "@/components/ui/drawer";
import { Button } from "@/components/ui/button";
import { FormField } from "@/components/ui/form-field";
import { MoneyInput } from "@/components/ui/money-input";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { formatARS, formatDateAR } from "@/lib/format";
import { updateOffer } from "@/lib/platform-offer";
import { OFFER_LIMITS, OFFER_PLANS } from "@/lib/saas-offer-logic";
import type { OfferHistoryRow, OfferPendingChange, OfferSettings } from "@/lib/saas-offer-types";
import { usePlatformSave } from "@/components/plataforma/use-platform-save";
import { CheckRow, ErrorBox, Section, WarnBox } from "@/components/plataforma/tenants/detail-ui";
import {
  ANNUAL_PUBLIC_NOTICE,
  LAUNCH_HELP,
  OFFER_KIND_LABEL,
  OFFER_PLAN_LABEL,
  TRIAL_HELP,
  annualPublicText,
  buildOfferPayload,
  confirmMessage,
  dayText,
  discountText,
  formValueText,
  isOfferFormDirty,
  launchText,
  offerFormFor,
  offerTargetTitle,
  offerValueText,
  previewFor,
  sitePriceText,
  trialDaysText,
  validateOfferForm,
  type OfferFormState,
  type OfferTarget,
} from "@/components/plataforma/billing/offer-logic";

const SAVE_KEY = "offer";

const muted = { fontSize: 12.5, color: "var(--navy-500)", lineHeight: 1.45 } as const;
const rowStyle = {
  display: "flex",
  flexWrap: "wrap",
  alignItems: "center",
  gap: "6px 16px",
  padding: "14px 0",
  borderTop: "1px solid rgba(15,30,51,0.06)",
} as const;

/** Vista previa del descuento (§3.5): «Por mes», «Se cobra por año», «Equivale por mes» y «Ahorro». */
export function OfferPreview({ listPrices, discount }: { listPrices: OfferSettings["listPrices"]; discount: string }) {
  const rows = previewFor(listPrices, discount);
  if (rows === null) return <p style={muted}>La vista previa aparece con un porcentaje válido.</p>;
  if (rows.length === 0) return <p style={muted}>Sin precios de lista cargados no hay nada que mostrar.</p>;
  const th = { textAlign: "right", fontWeight: 600, padding: "4px 0 6px 10px", color: "var(--navy-500)" } as const;
  const td = { textAlign: "right", padding: "6px 0 6px 10px", fontVariantNumeric: "tabular-nums" } as const;
  return (
    <div data-offer-preview style={{ overflowX: "auto", minWidth: 0 }}>
      <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 12.5, color: "var(--navy-900)" }}>
        <caption style={{ textAlign: "left", fontSize: 12.5, fontWeight: 700, paddingBottom: 4 }}>Vista previa</caption>
        <thead>
          <tr>
            <th scope="col" style={{ ...th, textAlign: "left", paddingLeft: 0 }}>Plan</th>
            <th scope="col" style={th}>Por mes</th>
            <th scope="col" style={th}>Se cobra por año</th>
            <th scope="col" style={th}>Equivale por mes</th>
            <th scope="col" style={th}>Ahorro</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.plan} data-preview-plan={r.plan} style={{ borderTop: "1px solid rgba(15,30,51,0.06)" }}>
              <th scope="row" style={{ ...td, textAlign: "left", paddingLeft: 0, fontWeight: 600 }}>{r.label}</th>
              <td style={td}>{formatARS(r.monthlyCents)}</td>
              <td style={td}>{formatARS(r.annualTotalCents)}</td>
              <td style={td}>{formatARS(r.monthlyEquivalentCents)}</td>
              <td style={td}>{formatARS(r.savingsCents)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** Cuerpo controlado y sin efectos del Drawer (render test con props). */
export function OfferEditorForm({
  target,
  settings,
  state,
  errors,
  serverError,
  pending,
  dirty,
  onChange,
  onSubmit,
  onCancel,
}: {
  target: OfferTarget;
  settings: OfferSettings;
  state: OfferFormState;
  errors: Record<string, string>;
  serverError: string | null;
  pending: boolean;
  dirty: boolean;
  onChange: <K extends keyof OfferFormState>(k: K, v: OfferFormState[K]) => void;
  onSubmit: (e: FormEvent<HTMLFormElement>) => void;
  onCancel: () => void;
}) {
  return (
    <form onSubmit={onSubmit} style={{ display: "grid", gap: 16 }} noValidate data-offer-form={target.kind}>
      {target.kind === "ANNUAL_PUBLIC" && (
        <>
          <CheckRow
            checked={state.annualPublic}
            onChange={(v) => onChange("annualPublic", v)}
            disabled={pending}
            title="Mostrar pago anual y oferta en el sitio"
            hint={annualPublicText(state.annualPublic)}
          />
          <WarnBox>{ANNUAL_PUBLIC_NOTICE}</WarnBox>
        </>
      )}
      {target.kind === "ANNUAL_DISCOUNT" && (
        <>
          <FormField
            label="Descuento por pagar el año (%)"
            required
            type="number"
            min={0}
            max={OFFER_LIMITS.maxDiscountPct}
            step={1}
            value={state.discountPct}
            onChange={(v) => onChange("discountPct", v.replace(/[^\d]/g, "").slice(0, 2))}
            hint={`Un número entero de 0 a ${OFFER_LIMITS.maxDiscountPct}. Se cobra el año entero; el «equivale por mes» es solo lo que se publica.`}
            error={errors.annualDiscountPct}
            disabled={pending}
          />
          <OfferPreview listPrices={settings.listPrices} discount={state.discountPct} />
        </>
      )}
      {target.kind === "LAUNCH_OFFER" && (
        <>
          <CheckRow
            checked={state.launchEnabled}
            onChange={(v) => onChange("launchEnabled", v)}
            disabled={pending}
            title="Oferta lanzamiento prendida"
            hint={LAUNCH_HELP}
          />
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))", gap: 12 }}>
            <FormField
              type="date"
              label="Desde (opcional)"
              value={state.launchStartsOn}
              onChange={(v) => onChange("launchStartsOn", v)}
              error={errors.launchStartsOn}
              disabled={pending}
            />
            <FormField
              type="date"
              label="Hasta (opcional)"
              value={state.launchEndsOn}
              onChange={(v) => onChange("launchEndsOn", v)}
              error={errors.launchEndsOn}
              disabled={pending}
            />
          </div>
          <fieldset style={{ border: 0, margin: 0, padding: 0, display: "grid", gap: 8, minWidth: 0 }}>
            <legend style={{ fontSize: 13, fontWeight: 600, color: "var(--navy-900)", marginBottom: 6 }}>Planes</legend>
            {OFFER_PLANS.map((p) => (
              <CheckRow
                key={p}
                checked={state.launchPlans.includes(p)}
                onChange={(v) =>
                  onChange("launchPlans", v ? [...state.launchPlans.filter((x) => x !== p), p] : state.launchPlans.filter((x) => x !== p))
                }
                disabled={pending}
                title={OFFER_PLAN_LABEL[p]}
              />
            ))}
            {errors.launchPlans && (
              <p role="alert" className="k-field-error" style={{ margin: 0 }}>
                {errors.launchPlans}
              </p>
            )}
          </fieldset>
        </>
      )}
      {target.kind === "SITE_PRICE" && (
        <MoneyInput
          label="Precio del Sitio, por única vez (ARS)"
          required
          value={state.sitePriceCents}
          onChange={(v) => onChange("sitePriceCents", v)}
          error={errors.sitePriceCents}
          disabled={pending}
        />
      )}
      {target.kind === "TRIAL_DAYS" && (
        <FormField
          label={`Días de prueba de ${OFFER_PLAN_LABEL[target.plan]}`}
          required
          type="number"
          min={0}
          max={OFFER_LIMITS.maxTrialDays}
          step={1}
          value={state.trialDays}
          onChange={(v) => onChange("trialDays", v.replace(/[^\d]/g, "").slice(0, 2))}
          hint={`${TRIAL_HELP} 0 = sin prueba.`}
          error={errors.trialDays}
          disabled={pending}
        />
      )}
      <FormField
        type="date"
        label="Rige desde"
        required
        value={state.effectiveFrom}
        onChange={(v) => onChange("effectiveFrom", v)}
        hint="Hoy o antes: se aplica ya. Una fecha futura la aplica el proceso diario ese día."
        error={errors.effectiveFrom}
        disabled={pending}
      />
      <FormField
        as="textarea"
        label="Nota (opcional)"
        rows={2}
        value={state.note}
        onChange={(v) => onChange("note", v.slice(0, OFFER_LIMITS.maxNote))}
        hint="Queda en el historial. No la ven los consultorios."
        error={errors.note}
        disabled={pending}
      />
      {serverError && <ErrorBox>{serverError}</ErrorBox>}
      <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, flexWrap: "wrap" }}>
        <Button type="button" variant="ghost" onClick={onCancel} disabled={pending}>
          Cancelar
        </Button>
        <Button type="submit" variant="primary" disabled={!dirty || pending} busy={pending}>
          {pending ? "Guardando…" : "Guardar"}
        </Button>
      </div>
    </form>
  );
}

function PendingNote({ target, pending }: { target: OfferTarget; pending: OfferPendingChange | null }) {
  if (!pending) return null;
  return (
    <span data-offer-pending={target.kind} style={{ fontSize: 12.5, color: "var(--sky-700)", fontWeight: 600 }}>
      Programado: {offerValueText(target.kind, pending.value as unknown as Record<string, unknown>)} desde el {dayText(pending.effectiveFrom)}
    </span>
  );
}

function OfferRow({
  target,
  settings,
  title,
  value,
  pending,
}: {
  target: OfferTarget;
  settings: OfferSettings;
  title: string;
  value: string;
  pending: OfferPendingChange | null;
}) {
  const confirm = useConfirm();
  const save = usePlatformSave({ errorTo: "inline" });
  const busy = save.isBusy(SAVE_KEY);
  const [open, setOpen] = useState(false);
  const [baseline, setBaseline] = useState<OfferFormState>(() => offerFormFor(target, settings, new Date()));
  const [state, setState] = useState<OfferFormState>(baseline);
  const [errors, setErrors] = useState<Record<string, string>>({});

  const dirty = isOfferFormDirty(target, state, baseline);
  const serverErrors = Object.fromEntries(Object.entries(save.fieldErrors ?? {}).map(([k, m]) => [k, m[0]]));

  const openDrawer = () => {
    const b = offerFormFor(target, settings, new Date());
    setBaseline(b);
    setState(b);
    setErrors({});
    save.clearError();
    setOpen(true);
  };

  const onSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (save.busy || !dirty) return;
    const v = validateOfferForm(target, state);
    setErrors(v);
    if (Object.keys(v).length > 0) return;
    const payload = buildOfferPayload(target, state);
    const yes = await confirm({
      title: `¿Cambiar «${offerTargetTitle(target)}»?`,
      message: confirmMessage(target, offerValueText(target.kind, offerFormValues(target, baseline)), formValueText(target, state), state.effectiveFrom, new Date()),
      confirmLabel: "Cambiar",
      cancelLabel: "Volver",
    });
    if (!yes) return;
    const out = await save.run(() => updateOffer(payload), {
      key: SAVE_KEY,
      success: (d) => (d.appliedNow ? "Cambio aplicado" : "Cambio programado"),
    });
    if (out.kind === "ok") setOpen(false);
  };

  return (
    <li data-offer-row={target.kind === "TRIAL_DAYS" ? `TRIAL_DAYS:${target.plan}` : target.kind} style={rowStyle}>
      <span style={{ fontWeight: 700, color: "var(--navy-900)", minWidth: 180 }}>{title}</span>
      <span style={{ fontVariantNumeric: "tabular-nums", fontSize: 14, color: "var(--navy-900)", minWidth: 0, overflowWrap: "anywhere" }}>
        {value}
      </span>
      <PendingNote target={target} pending={pending} />
      <span style={{ marginLeft: "auto" }}>
        <Button type="button" variant="ghost" onClick={openDrawer}>
          Cambiar
        </Button>
      </span>
      <Drawer open={open} onClose={() => setOpen(false)} title={offerTargetTitle(target)} dirty={dirty} width={480}>
        <OfferEditorForm
          target={target}
          settings={settings}
          state={state}
          errors={{ ...serverErrors, ...errors }}
          serverError={save.error}
          pending={busy}
          dirty={dirty}
          onChange={(k, val) => setState((s) => ({ ...s, [k]: val }))}
          onSubmit={(e) => void onSubmit(e)}
          onCancel={() => setOpen(false)}
        />
      </Drawer>
    </li>
  );
}

/** Lo vigente del estado inicial, con las claves del tipo (para el «antes» de la confirmación). */
function offerFormValues(target: OfferTarget, s: OfferFormState): Record<string, unknown> {
  return buildOfferPayload(target, s);
}

/** [GA-OFE-UP1] Los cinco renglones (los días de prueba, uno por plan) con lo vigente y el próximo cambio. */
export function OfferSection({ settings }: { settings: OfferSettings }) {
  const c = settings.current;
  return (
    <Section
      title="Pago anual y oferta"
      description="Lo que publica el sitio sobre el pago del año, la oferta lanzamiento, el Sitio y la prueba gratis. Cada cambio rige desde el día que elijas y queda en el historial."
    >
      <ul aria-label="Pago anual y oferta" style={{ listStyle: "none", margin: 0, padding: 0 }}>
        <OfferRow
          target={{ kind: "ANNUAL_PUBLIC" }}
          settings={settings}
          title={OFFER_KIND_LABEL.ANNUAL_PUBLIC}
          value={annualPublicText(c.annualPublic)}
          pending={settings.pending.ANNUAL_PUBLIC}
        />
        <OfferRow
          target={{ kind: "ANNUAL_DISCOUNT" }}
          settings={settings}
          title={OFFER_KIND_LABEL.ANNUAL_DISCOUNT}
          value={discountText(c.annualDiscountPct)}
          pending={settings.pending.ANNUAL_DISCOUNT}
        />
        <OfferRow
          target={{ kind: "LAUNCH_OFFER" }}
          settings={settings}
          title={OFFER_KIND_LABEL.LAUNCH_OFFER}
          value={launchText(c.launch)}
          pending={settings.pending.LAUNCH_OFFER}
        />
        <OfferRow
          target={{ kind: "SITE_PRICE" }}
          settings={settings}
          title={OFFER_KIND_LABEL.SITE_PRICE}
          value={sitePriceText(c.sitePriceCents)}
          pending={settings.pending.SITE_PRICE}
        />
        {settings.trialDays.map((t) => (
          <OfferRow
            key={t.plan}
            target={{ kind: "TRIAL_DAYS", plan: t.plan }}
            settings={settings}
            title={`${OFFER_KIND_LABEL.TRIAL_DAYS} · ${t.label}`}
            value={trialDaysText(t.trialDays)}
            pending={t.pending}
          />
        ))}
      </ul>
      <p style={{ ...muted, margin: "10px 0 0" }}>{TRIAL_HELP}</p>
    </Section>
  );
}

/** «Historial de la oferta»: qué cambió, de cuánto a cuánto, desde cuándo, si ya se aplicó, quién y la nota. */
export function OfferHistoryList({ rows }: { rows: readonly OfferHistoryRow[] }) {
  return (
    <Section title="Historial de la oferta" description="Cada cambio queda registrado, también los programados. El más nuevo primero.">
      {rows.length === 0 ? (
        <p style={{ margin: 0, fontSize: 13, color: "var(--navy-500)" }}>Todavía no se cambió nada de la oferta.</p>
      ) : (
        <ul aria-label="Historial de la oferta" style={{ listStyle: "none", margin: 0, padding: 0 }}>
          {rows.map((r) => (
            <li
              key={r.id}
              data-offer-history={r.id}
              style={{
                display: "flex",
                flexWrap: "wrap",
                gap: "4px 14px",
                padding: "10px 0",
                borderTop: "1px solid rgba(15,30,51,0.06)",
                fontSize: 13,
                color: "var(--navy-700)",
              }}
            >
              <span style={{ fontWeight: 700, color: "var(--navy-900)" }}>
                {OFFER_KIND_LABEL[r.kind]}
                {r.plan ? ` · ${OFFER_PLAN_LABEL[r.plan]}` : ""}
              </span>
              <span style={{ fontVariantNumeric: "tabular-nums", minWidth: 0, overflowWrap: "anywhere" }}>
                {offerValueText(r.kind, r.previous)} → {offerValueText(r.kind, r.value as unknown as Record<string, unknown> | null)}
              </span>
              <span>Desde el {dayText(r.effectiveFrom)}</span>
              <span style={{ color: r.appliedAt ? "var(--navy-500)" : "var(--sky-700)", fontWeight: r.appliedAt ? 400 : 600 }}>
                {r.appliedAt ? `Aplicado el ${formatDateAR(r.appliedAt, "short")}` : "Pendiente"}
              </span>
              {r.note && <span style={{ color: "var(--navy-500)", overflowWrap: "anywhere", minWidth: 0 }}>«{r.note}»</span>}
              {/* Decisión 19: el email va rotulado, nunca como nombre. */}
              {r.createdByEmail && (
                <span style={{ fontSize: 12, color: "var(--navy-300)", overflowWrap: "anywhere", minWidth: 0 }}>
                  Email de quien lo cargó: {r.createdByEmail}
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}
