"use client";

/**
 * [PP-UI-PERFIL] «Datos de facturación» (prototipo `hub.html#facturacion`, D-PP-14, R6).
 *
 * Los tres juntos (`BillingDataInput` de ACC): nombre o razón social, CUIT o DNI (segmentado con radios nativos) y la
 * condición frente al IVA. La validación de fondo es del server (CUIT con verificador, DNI solo con Consumidor final:
 * hallazgo 45); acá solo se muestran sus mensajes debajo de cada campo. La leyenda R6 y la de privacidad llegan del
 * contrato por props. No se guardan tarjetas (D-PP-14): lo dice el Perfil.
 */
import { useState } from "react";
import { useLightSave } from "@/hooks/use-light-save";
import { updateBillingData } from "@/lib/patient-user-profile";
import type { BillingTaxCondition, BillingTaxIdKind } from "@/lib/patient-user-profile-types";
import { PROFILE_COPY as C } from "./profile-copy";
import { FieldError, firstErrors, invalidProps } from "./propagate-switches";
import s from "./profile.module.css";

export type BillingFormValues = {
  billingName: string;
  billingTaxIdKind: BillingTaxIdKind;
  billingTaxId: string;
  billingTaxCondition: BillingTaxCondition | "";
};

export function BillingForm({
  initial,
  kinds,
  conditions,
  doneHref,
}: {
  initial: BillingFormValues;
  kinds: readonly { value: BillingTaxIdKind; label: string }[];
  conditions: readonly { value: BillingTaxCondition; label: string }[];
  doneHref: string;
}) {
  const save = useLightSave();
  const [v, setV] = useState(initial);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const set = <K extends keyof BillingFormValues>(k: K, value: BillingFormValues[K]) => setV((x) => ({ ...x, [k]: value }));

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    // GA LOAD-PUB: `navigateTo` de `useLightSave` (no `router.push` después): «Guardando…» sigue hasta que llega el perfil.
    save.run("save", async (navigateTo) => {
      setError(null);
      const r = await updateBillingData({
        billingName: v.billingName,
        billingTaxIdKind: v.billingTaxIdKind,
        billingTaxId: v.billingTaxId,
        // "" no es una condición: zod responde «Elegí la condición frente al IVA.» debajo del select.
        billingTaxCondition: v.billingTaxCondition as BillingTaxCondition,
      });
      if (!r.ok) {
        const fe = firstErrors(r.fieldErrors);
        setErrors(fe);
        setError(Object.keys(fe).length > 0 ? null : r.error);
        return;
      }
      navigateTo(doneHref);
    });
  };

  const busy = save.isBusy("save");
  const err = error ?? save.thrown;
  return (
    <form className={s.form} onSubmit={submit} noValidate data-billing-form="">
      <div className={s.field}>
        <label htmlFor="bf-name">{C.billingName}</label>
        <input id="bf-name" className={s.input} autoComplete="name" value={v.billingName} onChange={(e) => set("billingName", e.target.value)} {...invalidProps("bf-name", errors.billingName)} />
        <FieldError id="bf-name-err" text={errors.billingName} />
      </div>
      <div className={s.field}>
        <span className={s.label} id="bf-kind-l">
          {C.billingKind}
        </span>
        <div className={s.seg} role="radiogroup" aria-labelledby="bf-kind-l" {...invalidProps("bf-kind", errors.billingTaxIdKind)}>
          {kinds.map((k) => (
            <label key={k.value}>
              <input type="radio" name="bf-kind" value={k.value} checked={v.billingTaxIdKind === k.value} onChange={() => set("billingTaxIdKind", k.value)} />
              {k.label}
            </label>
          ))}
        </div>
        <FieldError id="bf-kind-err" text={errors.billingTaxIdKind} />
      </div>
      <div className={s.field}>
        <label htmlFor="bf-number">{C.billingNumber}</label>
        <input id="bf-number" className={s.input} inputMode="numeric" autoComplete="off" value={v.billingTaxId} onChange={(e) => set("billingTaxId", e.target.value)} {...invalidProps("bf-number", errors.billingTaxId)} />
        <FieldError id="bf-number-err" text={errors.billingTaxId} />
      </div>
      <div className={s.field}>
        <label htmlFor="bf-cond">{C.billingCondition}</label>
        <select id="bf-cond" className={s.input} value={v.billingTaxCondition} onChange={(e) => set("billingTaxCondition", e.target.value as BillingTaxCondition)} {...invalidProps("bf-cond", errors.billingTaxCondition)}>
          <option value="" disabled>
            {C.choose}
          </option>
          {conditions.map((c) => (
            <option key={c.value} value={c.value}>
              {c.label}
            </option>
          ))}
        </select>
        <FieldError id="bf-cond-err" text={errors.billingTaxCondition} />
      </div>
      {err ? (
        <p className={`${s.note} ${s.noteDanger}`} role="alert">
          {err}
        </p>
      ) : null}
      <button type="submit" className={`${s.btn} ${s.primary} k-busy`} disabled={save.busy} aria-busy={busy || undefined}>
        {busy ? C.saving : C.save}
      </button>
    </form>
  );
}
