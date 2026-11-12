"use client";

/**
 * [PP-UI-PERFIL] D-PP-12 «switch por consultorio al guardar»: a qué consultorios se manda el pedido de cambio de lo que
 * el paciente cambió en su cuenta (celular, fecha de nacimiento, domicilio principal). El consultorio lo revisa antes de
 * tocar la ficha (S24d: el portal nunca escribe la ficha).
 *
 * Arrancan APAGADOS: el plan dice «pedidos de cambio opt-in por consultorio» y la cuenta es del paciente (sus datos no
 * viajan a un consultorio sin que lo elija). El prototipo mostraba uno prendido como ejemplo de estado (hallazgo).
 * Sin consultorios vinculados no se pinta nada.
 */
import { PROFILE_COPY } from "./profile-copy";
import s from "./profile.module.css";

export function PropagateSwitches({
  clinics,
  selected,
  onChange,
  foot,
  disabled,
}: {
  clinics: readonly { slug: string; name: string }[];
  selected: readonly string[];
  onChange: (next: string[]) => void;
  foot: string;
  disabled?: boolean;
}) {
  if (clinics.length === 0) return null;
  const toggle = (slug: string, on: boolean) =>
    onChange(on ? [...selected.filter((x) => x !== slug), slug] : selected.filter((x) => x !== slug));
  return (
    <section data-propagate="">
      <h2 className={s.boxTitle}>{PROFILE_COPY.propagateTitle}</h2>
      <div className={s.box}>
        {clinics.map((c) => (
          <label key={c.slug} className={s.switchRow}>
            <span className={s.switchMain}>
              <span className={s.switchTitle}>{c.name}</span>
              <span className={s.switchSub}>{PROFILE_COPY.propagateSub}</span>
            </span>
            <input
              type="checkbox"
              className={s.switch}
              checked={selected.includes(c.slug)}
              disabled={disabled}
              onChange={(e) => toggle(c.slug, e.target.checked)}
              aria-label={PROFILE_COPY.propagateAria(c.name)}
            />
          </label>
        ))}
      </div>
      <p className={s.boxFoot}>{foot}</p>
    </section>
  );
}

/** Nota «Guardamos… Le mandamos el cambio de X a <b>Consultorio</b>…» (prototipo «Guardado con pedido de cambio»). */
export function SavedNote({ note }: { note: { lead: string; clinics: string | null; tail: string | null } }) {
  return (
    <p className={`${s.note} ${s.noteOk}`} role="status" data-saved="">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} aria-hidden="true">
        <path d="m5 12.5 4.5 4.5L19 7.5" />
      </svg>
      <span>
        {note.lead}
        {note.clinics ? <b>{note.clinics}</b> : null}
        {note.tail}
      </span>
    </p>
  );
}

/** Error de un campo (zod de ACC trae la ruta del campo en `fieldErrors`). */
export function FieldError({ id, text }: { id: string; text: string | undefined }) {
  return text ? (
    <p id={id} className={s.err}>
      {text}
    </p>
  ) : null;
}

/** `aria-invalid` + `aria-describedby` de un campo con su error. */
export function invalidProps(id: string, text: string | undefined) {
  return text ? { "aria-invalid": true as const, "aria-describedby": `${id}-err` } : {};
}

/** Primer mensaje por campo de un `{ ok:false, fieldErrors }`. */
export function firstErrors(fe: Record<string, string[] | undefined> | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(fe ?? {})) if (v?.[0]) out[k] = v[0];
  return out;
}
