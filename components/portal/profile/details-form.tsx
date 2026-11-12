"use client";

/**
 * [PP-UI-PERFIL] «Datos personales» de la cuenta (prototipo `hub.html#perfil-datos`, plan §33 §5.1, D-PP-12).
 *
 * - Reemplazo completo: el form manda todo (`MyProfileInput` de ACC) con el CAS `expectedUpdatedAt` que vio la página
 *   (otra pestaña que guardó antes → «Cambiaste estos datos en otra pestaña…»).
 * - Al guardar, los switches por consultorio deciden a cuáles se manda el pedido de cambio (solo celular y fecha de
 *   nacimiento; nombre y DNI nunca: `PROPAGATION_FOOT`). La nota dice a cuáles se mandó (`PropagationResult.sentTo`).
 * - `useLightSave`: «Guardando…» al instante, sin doble envío, ningún throw al boundary.
 *   La action revalida `/portal/perfil/datos` (`revalidateAccount`): su respuesta ya trae el árbol nuevo con el
 *   `updatedAt` nuevo del CAS, sin `router.refresh()` (PF-0d: sería un segundo render).
 */
import { useState } from "react";
import { useLightSave } from "@/hooks/use-light-save";
import { updateMyProfile } from "@/lib/patient-user-profile";
import { PROFILE_COPY as C } from "./profile-copy";
import { propagationNote } from "./profile-format";
import { FieldError, PropagateSwitches, SavedNote, firstErrors, invalidProps } from "./propagate-switches";
import s from "./profile.module.css";

export type DetailsFormValues = {
  firstName: string;
  lastName: string;
  documentId: string;
  dateOfBirth: string;
  phone: string;
};

export function DetailsForm({
  initial,
  updatedAt,
  clinics,
  propagationFoot,
  maxDate,
}: {
  initial: DetailsFormValues;
  updatedAt: string | null;
  clinics: readonly { slug: string; name: string }[];
  propagationFoot: string;
  /** Hoy en AR («YYYY-MM-DD»): tope del selector de fecha (la base y zod rechazan futuras igual). */
  maxDate: string;
}) {
  const save = useLightSave();
  const [v, setV] = useState(initial);
  const [slugs, setSlugs] = useState<string[]>([]);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<ReturnType<typeof propagationNote> | null>(null);
  const set = (k: keyof DetailsFormValues, value: string) => setV((p) => ({ ...p, [k]: value }));

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    save.run("save", async () => {
      setError(null);
      setNote(null);
      const r = await updateMyProfile({
        ...v,
        dateOfBirth: v.dateOfBirth || null,
        propagateToSlugs: slugs,
        ...(updatedAt ? { expectedUpdatedAt: updatedAt } : {}),
      });
      if (!r.ok) {
        const fe = firstErrors(r.fieldErrors);
        setErrors(fe);
        // Con error de campo, el mensaje va debajo del campo; el general solo si no hay ninguno.
        setError(Object.keys(fe).length > 0 ? null : r.error);
        return;
      }
      setErrors({});
      setSlugs([]);
      setNote(propagationNote(C.saved, r.data));
    });
  };

  const busy = save.isBusy("save");
  const err = error ?? save.thrown;
  return (
    <form className={s.form} onSubmit={submit} noValidate data-details-form="">
      {note ? <SavedNote note={note} /> : null}
      <div className={s.row2}>
        <div className={s.field}>
          <label htmlFor="pf-first">{C.firstName}</label>
          <input id="pf-first" className={s.input} autoComplete="given-name" value={v.firstName} onChange={(e) => set("firstName", e.target.value)} {...invalidProps("pf-first", errors.firstName)} />
          <FieldError id="pf-first-err" text={errors.firstName} />
        </div>
        <div className={s.field}>
          <label htmlFor="pf-last">{C.lastName}</label>
          <input id="pf-last" className={s.input} autoComplete="family-name" value={v.lastName} onChange={(e) => set("lastName", e.target.value)} {...invalidProps("pf-last", errors.lastName)} />
          <FieldError id="pf-last-err" text={errors.lastName} />
        </div>
      </div>
      <div className={s.field}>
        <label htmlFor="pf-doc">{C.documentId}</label>
        <input id="pf-doc" className={s.input} inputMode="numeric" autoComplete="off" value={v.documentId} onChange={(e) => set("documentId", e.target.value)} {...invalidProps("pf-doc", errors.documentId)} />
        <FieldError id="pf-doc-err" text={errors.documentId} />
      </div>
      <div className={s.field}>
        <label htmlFor="pf-dob">
          {C.dateOfBirth} <span className={s.opt}>{C.optional}</span>
        </label>
        {/* `type="date"`: excepción de AGENTS §4 (fecha de calendario, sin zona). */}
        <input id="pf-dob" className={s.input} type="date" min="1900-01-01" max={maxDate} value={v.dateOfBirth} onChange={(e) => set("dateOfBirth", e.target.value)} {...invalidProps("pf-dob", errors.dateOfBirth)} />
        <FieldError id="pf-dob-err" text={errors.dateOfBirth} />
      </div>
      <div className={s.field}>
        <label htmlFor="pf-phone">{C.phone}</label>
        <div className={s.group}>
          <span className={s.pre} aria-hidden="true">
            +54
          </span>
          <input id="pf-phone" className={s.input} type="tel" inputMode="tel" autoComplete="tel-national" value={v.phone} onChange={(e) => set("phone", e.target.value)} {...invalidProps("pf-phone", errors.phone)} />
        </div>
        <FieldError id="pf-phone-err" text={errors.phone} />
      </div>
      <PropagateSwitches clinics={clinics} selected={slugs} onChange={setSlugs} foot={propagationFoot} disabled={busy} />
      {err ? (
        <p className={`${s.note} ${s.noteDanger}`} role="alert">
          {err}
        </p>
      ) : null}
      <button type="submit" className={`${s.btn} ${s.primary}`} disabled={save.busy} aria-busy={busy || undefined}>
        {busy ? C.saving : C.save}
      </button>
    </form>
  );
}
