"use client";

/**
 * [PP-UI-PERFIL] «Pedir un cambio» en el Perfil del consultorio (prototipo `consultorio.html#perfil-cambio`, S24d,
 * D-PP-12/13). Va en una hoja (`PortalSheet`) y no en una pantalla aparte: es un formulario corto y así el paciente no
 * pierde de vista sus datos.
 *
 * - Solo se manda lo que CAMBIÓ respecto de la ficha (celular, email, obra social) y, si eligió uno, el domicilio de su
 *   cuenta: `accountAddressId` (el server lo lee con `userId`; el cliente nunca arma el domicilio). El nombre y el DNI
 *   no: los cambia el consultorio.
 * - GA WA2 · TEL-U-PUB (C-TEL-3, fila 10): el celular va con `PhoneInput` (`any`; el pedido lo valida con
 *   `phonePatchField` y lo guarda en E.164). Sin tocarlo queda igual al de la ficha y no viaja (`changesFrom`).
 * - `requestPortalProfileChange` (ACC): ficha vinculada, consultorio no suspendido, zod, 3 pedidos por hora, pedido
 *   PENDING (nunca la ficha) y aviso al equipo sin valores. Errores por grupo debajo de su campo.
 * - La action revalida `clinicProfile(slug)`: la respuesta trae la nota «Pediste cambiar…» sin `router.refresh()`.
 * - Sin «Anular pedido» (hallazgo 63: no hay estado para eso; otro pedido pisa campo por campo).
 */
import { useState } from "react";
import { useLightSave } from "@/hooks/use-light-save";
import { PhoneInput } from "@/components/ui/phone-input";
import { requestPortalProfileChange } from "@/lib/portal-profile";
import { PortalSheet } from "@/components/portal/ui/sheet";
import { CLINIC_PROFILE_COPY as C } from "./profile-copy";
import { FieldError, firstErrors, invalidProps } from "./propagate-switches";
import { IconEdit, IconInfo } from "./icons";
import s from "./profile.module.css";

export type ClinicChangeValues = { phone: string; email: string; insurerName: string; planName: string; memberId: string };

/** Puro (testeado): de lo tipeado a `changes`, solo lo que cambió (vacío = «no lo cambio»). */
export function changesFrom(v: ClinicChangeValues, current: ClinicChangeValues): Record<string, unknown> {
  const t = (x: string) => x.trim();
  const out: Record<string, unknown> = {};
  if (t(v.phone) && t(v.phone) !== t(current.phone)) out.phone = t(v.phone);
  if (t(v.email) && t(v.email).toLowerCase() !== t(current.email).toLowerCase()) out.email = t(v.email).toLowerCase();
  const cov = [v.insurerName, v.planName, v.memberId].map(t);
  const was = [current.insurerName, current.planName, current.memberId].map(t);
  if (cov.some(Boolean) && cov.join("|") !== was.join("|")) {
    out.coverage = { insurerName: cov[0], planName: cov[1] || null, memberId: cov[2] || null };
  }
  return out;
}

export function ClinicChangeRequest({
  slug,
  clinicName,
  current,
  addresses,
  addressesHref,
}: {
  slug: string;
  clinicName: string;
  current: ClinicChangeValues;
  addresses: readonly { id: string; text: string; label: string | null; isPrimary: boolean }[];
  addressesHref: string;
}) {
  const save = useLightSave();
  const [open, setOpen] = useState(false);
  const [v, setV] = useState(current);
  const [addressId, setAddressId] = useState("");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState(false);
  const set = (k: keyof ClinicChangeValues, value: string) => setV((x) => ({ ...x, [k]: value }));

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    save.run("send", async () => {
      setError(null);
      const r = await requestPortalProfileChange({
        tenantSlug: slug,
        changes: changesFrom(v, current),
        accountAddressId: addressId || null,
      });
      if (!r.ok) {
        const fe = firstErrors(r.fieldErrors);
        setErrors(fe);
        setError(Object.keys(fe).length > 0 ? null : r.error);
        return;
      }
      setErrors({});
      setSent(true);
      setOpen(false);
    });
  };

  const busy = save.isBusy("send");
  const err = error ?? save.thrown;
  return (
    <>
      {sent ? (
        <p className={`${s.note} ${s.noteOk}`} role="status" data-request-sent="">
          {C.sent}
        </p>
      ) : null}
      <button type="button" className={`${s.btn} ${s.tinted}`} aria-haspopup="dialog" onClick={() => setOpen(true)}>
        <IconEdit />
        {C.request}
      </button>
      <PortalSheet open={open} onClose={() => setOpen(false)} title={C.request} description={C.requestLead(clinicName)} dismissible={!busy}>
        <form className={s.form} onSubmit={submit} noValidate data-change-form="">
          <div className={s.field}>
            <label htmlFor="cc-phone">{C.phone}</label>
            {/* Lo que no sirve viaja tipeado (el server devuelve su error); el error lo pinta `PhoneInput`. */}
            <PhoneInput
              id="cc-phone"
              value={v.phone}
              onChange={(e164, meta) => set("phone", e164 ?? (meta.empty ? "" : meta.raw))}
              error={errors.phone}
            />
          </div>
          <div className={s.field}>
            <label htmlFor="cc-email">{C.email}</label>
            <input id="cc-email" className={s.input} type="email" autoComplete="email" value={v.email} onChange={(e) => set("email", e.target.value)} {...invalidProps("cc-email", errors.email)} />
            <FieldError id="cc-email-err" text={errors.email} />
          </div>
          <div className={s.field}>
            <label htmlFor="cc-ins">{C.insurer}</label>
            <input id="cc-ins" className={s.input} value={v.insurerName} onChange={(e) => set("insurerName", e.target.value)} {...invalidProps("cc-ins", errors.coverage)} />
          </div>
          <div className={s.row2}>
            <div className={s.field}>
              <label htmlFor="cc-plan">{C.plan}</label>
              <input id="cc-plan" className={s.input} value={v.planName} onChange={(e) => set("planName", e.target.value)} />
            </div>
            <div className={s.field}>
              <label htmlFor="cc-member">{C.memberId}</label>
              <input id="cc-member" className={s.input} value={v.memberId} onChange={(e) => set("memberId", e.target.value)} />
            </div>
          </div>
          <FieldError id="cc-ins-err" text={errors.coverage} />
          <div className={s.field}>
            <label htmlFor="cc-addr">{C.address}</label>
            {addresses.length > 0 ? (
              <select id="cc-addr" className={s.input} value={addressId} onChange={(e) => setAddressId(e.target.value)} {...invalidProps("cc-addr", errors.address)}>
                <option value="">{C.addressKeep}</option>
                {addresses.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.text}
                    {a.isPrimary ? " (principal)" : a.label ? ` (${a.label})` : ""}
                  </option>
                ))}
              </select>
            ) : null}
            <p className={s.hint}>
              {addresses.length > 0 ? C.addressHint : C.addressNone}{" "}
              <a className={s.link} href={addressesHref}>
                {C.addressLink}
              </a>
              .
            </p>
            <FieldError id="cc-addr-err" text={errors.address} />
          </div>
          <p className={`${s.note} ${s.noteNeutral}`}>
            <IconInfo />
            <span>{C.requestNote}</span>
          </p>
          {err ? (
            <p className={`${s.note} ${s.noteDanger}`} role="alert">
              {err}
            </p>
          ) : null}
          <button type="submit" className={`${s.btn} ${s.primary}`} disabled={save.busy} aria-busy={busy || undefined}>
            {busy ? C.sending : C.send}
          </button>
        </form>
      </PortalSheet>
    </>
  );
}
