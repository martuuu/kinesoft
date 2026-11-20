"use client";

/**
 * [PP-UI-PERFIL] Alta y edición de un domicilio de la cuenta (prototipo `hub.html#domicilio`, D-PP-13, D-PP-20).
 *
 * - Hasta 5 vivos; con 5, el alta no se ofrece (`ADDRESSES_MAX_NOTE`, «Quitá uno»). El tope real lo vuelve a contar ACC
 *   dentro de la tx.
 * - Principal: el primero siempre lo es; uno principal no se desmarca (hay que elegir otro: `needs_primary` de
 *   `planAddressMutation`), así que con el principal el switch queda prendido y bloqueado.
 * - Lo que ve el consultorio es solo el principal: los switches de «Mandar el cambio…» aparecen cuando lo que se guarda
 *   es (o pasa a ser) el principal.
 * - «Quitar domicilio» ARCHIVA (D-PP-20: nada se borra en forma definitiva) y se confirma en una hoja `PortalSheet`
 *   (el portal no usa `useConfirm`). Si era el principal, ACC promueve el más viejo vivo. BC4 (C-ARC8): queda con
 *   motivo `user` y el paciente lo restaura desde Ajustes («Domicilios quitados»); la hoja lo dice.
 * - Todo por `useLightSave`; al terminar, de vuelta al Perfil (prototipo `data-go-submit="#perfil"`).
 */
import { useState } from "react";
import { useLightSave } from "@/hooks/use-light-save";
import { addAddress, archiveAddress, updateAddress } from "@/lib/patient-user-profile";
import { PortalSheet } from "@/components/portal/ui/sheet";
import { PROFILE_COPY as C } from "./profile-copy";
import { FieldError, PropagateSwitches, firstErrors, invalidProps } from "./propagate-switches";
import s from "./profile.module.css";

export type AddressFormValues = {
  line: string;
  unit: string;
  city: string;
  provinceCode: string;
  postalCode: string;
  label: string;
  notes: string;
};

export type AddressFormProps = {
  /** null = alta. */
  id: string | null;
  initial: AddressFormValues;
  /** El domicilio ya es el principal (o es el primero de la cuenta: va a serlo sí o sí). */
  lockedPrimary: boolean;
  initialPrimary: boolean;
  updatedAt: string | null;
  /** Alta con 5 vivos: se muestra la nota y no se guarda. */
  atMax: boolean;
  maxNote: string;
  primaryHint: string;
  provinces: readonly { code: string; name: string }[];
  clinics: readonly { slug: string; name: string }[];
  propagationFoot: string;
  /** Adónde volver al guardar o quitar (el Perfil). */
  doneHref: string;
};

const blank = (x: string) => (x.trim() === "" ? null : x);

export function AddressForm(p: AddressFormProps) {
  const save = useLightSave();
  const [v, setV] = useState(p.initial);
  const [primary, setPrimary] = useState(p.initialPrimary || p.lockedPrimary);
  const [slugs, setSlugs] = useState<string[]>([]);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const set = (k: keyof AddressFormValues, value: string) => setV((x) => ({ ...x, [k]: value }));

  const fail = (r: { error: string; fieldErrors?: Record<string, string[]> }) => {
    const fe = firstErrors(r.fieldErrors);
    setErrors(fe);
    setError(Object.keys(fe).length > 0 ? null : r.error);
  };

  const fields = () => ({
    line: v.line,
    unit: blank(v.unit),
    city: v.city,
    provinceCode: v.provinceCode,
    postalCode: blank(v.postalCode),
    label: blank(v.label),
    notes: blank(v.notes),
  });
  const propagate = primary ? slugs : [];

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (p.atMax && !p.id) return;
    // GA LOAD-PUB: `navigateTo` de `useLightSave` (no `router.push` después): «Guardando…» sigue hasta que llega la lista.
    save.run("save", async (navigateTo) => {
      setError(null);
      const r = p.id
        ? await updateAddress({
            id: p.id,
            ...fields(),
            isPrimary: primary,
            propagateToSlugs: propagate,
            ...(p.updatedAt ? { expectedUpdatedAt: p.updatedAt } : {}),
          })
        : await addAddress({ ...fields(), isPrimary: primary, propagateToSlugs: propagate });
      if (!r.ok) return fail(r);
      navigateTo(p.doneHref);
    });
  };

  const remove = () => {
    if (!p.id) return;
    const id = p.id;
    save.run("remove", async (navigateTo) => {
      setError(null);
      const r = await archiveAddress({ id, propagateToSlugs: propagate });
      if (!r.ok) {
        setConfirmOpen(false);
        return fail(r);
      }
      navigateTo(p.doneHref);
    });
  };

  const saving = save.isBusy("save");
  const removing = save.isBusy("remove");
  const err = error ?? save.thrown;
  const blocked = p.atMax && !p.id;

  return (
    <form className={s.form} onSubmit={submit} noValidate data-address-form={p.id ? "edit" : "new"}>
      {blocked ? (
        <p className={`${s.note} ${s.noteWarn}`} role="status">
          {p.maxNote}
        </p>
      ) : null}
      <fieldset disabled={blocked} style={{ display: "contents" }}>
        <div className={s.field}>
          <label htmlFor="ad-line">{C.line}</label>
          <input id="ad-line" className={s.input} autoComplete="address-line1" value={v.line} onChange={(e) => set("line", e.target.value)} {...invalidProps("ad-line", errors.line)} />
          <FieldError id="ad-line-err" text={errors.line} />
        </div>
        <div className={s.row2}>
          <div className={s.field}>
            <label htmlFor="ad-unit">
              {C.unit} <span className={s.opt}>{C.optional}</span>
            </label>
            <input id="ad-unit" className={s.input} autoComplete="address-line2" value={v.unit} onChange={(e) => set("unit", e.target.value)} {...invalidProps("ad-unit", errors.unit)} />
            <FieldError id="ad-unit-err" text={errors.unit} />
          </div>
          <div className={s.field}>
            <label htmlFor="ad-cp">
              {C.postalCode} <span className={s.opt}>{C.optional}</span>
            </label>
            <input id="ad-cp" className={s.input} autoComplete="postal-code" value={v.postalCode} onChange={(e) => set("postalCode", e.target.value)} {...invalidProps("ad-cp", errors.postalCode)} />
            <FieldError id="ad-cp-err" text={errors.postalCode} />
          </div>
        </div>
        <div className={s.field}>
          <label htmlFor="ad-city">{C.city}</label>
          <input id="ad-city" className={s.input} autoComplete="address-level2" value={v.city} onChange={(e) => set("city", e.target.value)} {...invalidProps("ad-city", errors.city)} />
          <FieldError id="ad-city-err" text={errors.city} />
        </div>
        <div className={s.field}>
          <label htmlFor="ad-prov">{C.province}</label>
          <select id="ad-prov" className={s.input} value={v.provinceCode} onChange={(e) => set("provinceCode", e.target.value)} {...invalidProps("ad-prov", errors.provinceCode)}>
            <option value="">{C.provincePlaceholder}</option>
            {p.provinces.map((x) => (
              <option key={x.code} value={x.code}>
                {x.name}
              </option>
            ))}
          </select>
          <FieldError id="ad-prov-err" text={errors.provinceCode} />
        </div>
        <div className={s.field}>
          <label htmlFor="ad-label">
            {C.label} <span className={s.opt}>{C.optional}</span>
          </label>
          <input id="ad-label" className={s.input} placeholder={C.labelPlaceholder} value={v.label} onChange={(e) => set("label", e.target.value)} {...invalidProps("ad-label", errors.label)} />
          <FieldError id="ad-label-err" text={errors.label} />
        </div>
        <div className={s.field}>
          <label htmlFor="ad-notes">
            {C.notes} <span className={s.opt}>{C.optional}</span>
          </label>
          <input id="ad-notes" className={s.input} placeholder={C.notesPlaceholder} value={v.notes} onChange={(e) => set("notes", e.target.value)} {...invalidProps("ad-notes", errors.notes)} />
          <FieldError id="ad-notes-err" text={errors.notes} />
        </div>
        <div className={s.box}>
          <label className={s.switchRow}>
            <span className={s.switchMain}>
              <span className={s.switchTitle}>{C.primarySwitch}</span>
              <span className={s.switchSub}>{p.primaryHint}</span>
            </span>
            <input
              type="checkbox"
              className={s.switch}
              checked={primary}
              disabled={p.lockedPrimary}
              onChange={(e) => setPrimary(e.target.checked)}
              aria-label={C.primarySwitch}
            />
          </label>
        </div>
        {primary ? (
          <PropagateSwitches clinics={p.clinics} selected={slugs} onChange={setSlugs} foot={p.propagationFoot} disabled={save.busy} />
        ) : null}
      </fieldset>
      {err ? (
        <p className={`${s.note} ${s.noteDanger}`} role="alert">
          {err}
        </p>
      ) : null}
      <div className={s.actions}>
        <button type="submit" className={`${s.btn} ${s.primary} k-busy`} disabled={save.busy || blocked} aria-busy={saving || undefined}>
          {saving ? C.saving : C.saveAddress}
        </button>
        {p.id ? (
          <button type="button" className={`${s.btn} ${s.dangerText}`} disabled={save.busy} onClick={() => setConfirmOpen(true)}>
            {C.remove}
          </button>
        ) : null}
      </div>
      {p.id ? (
        <PortalSheet
          open={confirmOpen}
          onClose={() => setConfirmOpen(false)}
          title={C.removeTitle}
          description={C.removeText}
          dismissible={!removing}
          footer={
            <div className={s.actions}>
              <button type="button" className={`${s.btn} ${s.danger} k-busy`} disabled={save.busy} aria-busy={removing || undefined} onClick={remove}>
                {removing ? C.removing : C.removeConfirm}
              </button>
              <button type="button" className={`${s.btn} ${s.ghost}`} disabled={removing} onClick={() => setConfirmOpen(false)}>
                {C.cancel}
              </button>
            </div>
          }
        />
      ) : null}
    </form>
  );
}
