"use client";

import type { FormEvent, FormHTMLAttributes, ReactNode } from "react";
import { useNavigate } from "@/hooks/use-navigate";

/**
 * [GA · LOAD-SUB] Form de FILTROS que navega dentro de la app en vez de recargar el documento (relevamiento LOAD-0
 * §2.d y §4.5). Generaliza la isla de Reportes (`report-filter-form.tsx`, BC1 REP-U). Lo adoptan en W2 los 10 GET
 * nativos (caja, ocupación, filtros de pacientes, listas de Plataforma, directorio): hoy cada «Filtrar» recarga el
 * shell entero, sin señal (ratchet `nativeGetForm`).
 *
 * - Con JS: el submit se frena y se navega a `action?<campos>` con `useNavigate` (LOAD-NAV: prende la barra global y
 *   `pending` dura hasta que se pinta la página nueva); mientras dura, el form lleva
 *   `aria-busy`/`data-pending` (la pantalla atenúa lo suyo con `[data-pending]`) y la región de estado dice
 *   «Actualizando…».
 * - Los `<select data-autosubmit>` se aplican al cambiar, sin tocar el botón.
 * - Sin JS (antes de hidratar o si falla): el form es un GET normal a `action` con los mismos nombres de campo. Sin
 *   `method`: el default del HTML ya es GET, y así el ratchet no lo confunde con un GET nativo (tiene `onSubmit`).
 *
 * La región `role="status"` está SIEMPRE montada y solo cambia su texto (una región que se monta junto con su texto no
 * se anuncia: `save-button.tsx`). La clase de la pastilla va solo con el texto: vacía no se ve.
 *
 * El `router.push` que tenía `report-filter-form.tsx` se fue con esto: uno menos en el ratchet `rawRouterNav`.
 */
export type NavFormProps = Omit<FormHTMLAttributes<HTMLFormElement>, "action" | "method" | "onSubmit" | "onChange"> & {
  /** Ruta de la lista (sin query). Los campos del form son los parámetros de la URL. */
  action: string;
  /** Pares que NO van a la URL aunque tengan valor (p. ej. el período por default), para que sea la misma URL que arma
   *  el server con sus `href`. Los vacíos se sacan siempre. */
  omit?: (name: string, value: string) => boolean;
  /** Clase de la pastilla «Actualizando…» (solo mientras navega). */
  pendingClassName?: string;
  pendingText?: string;
  children: ReactNode;
};

export function NavForm({ action, omit, pendingClassName, pendingText = "Actualizando…", children, ...rest }: NavFormProps) {
  const { navigate: go, pending } = useNavigate();
  const submit = navFormSubmitHandler(action, go, omit);

  return (
    <form
      {...rest}
      action={action}
      aria-busy={pending || undefined}
      data-pending={pending ? "" : undefined}
      onSubmit={submit}
      onChange={(e) => {
        const t = e.target as HTMLElement;
        if (t.tagName === "SELECT" && t.hasAttribute("data-autosubmit")) go(navFormHref(action, formEntries(e.currentTarget), omit));
      }}
    >
      {children}
      <span className={pending ? pendingClassName : undefined} role="status">
        {pending ? pendingText : null}
      </span>
    </form>
  );
}

type Entries = Iterable<[string, FormDataEntryValue]>;

function formEntries(form: HTMLFormElement): Entries {
  return new FormData(form);
}

/**
 * `action` + los campos con valor (recortado), en el orden del form. `append` y no `set`: un filtro con varios
 * valores del mismo nombre (casillas) los conserva todos. Los archivos (`File`) no son de un filtro: fuera.
 */
export function navFormHref(action: string, entries: Entries, omit?: (name: string, value: string) => boolean): string {
  const q = new URLSearchParams();
  for (const [k, v] of entries) {
    const s = typeof v === "string" ? v.trim() : "";
    if (!s || omit?.(k, s)) continue;
    q.append(k, s);
  }
  const qs = q.toString();
  if (!qs) return action;
  return `${action}${action.includes("?") ? "&" : "?"}${qs}`;
}

/**
 * El `onSubmit`: frena la recarga y navega. Aparte (y con `readEntries` inyectable) para probarlo sin DOM: la capa
 * unit no tiene jsdom.
 */
export function navFormSubmitHandler(
  action: string,
  go: (href: string) => void,
  omit?: (name: string, value: string) => boolean,
  readEntries: (form: HTMLFormElement) => Entries = formEntries,
): (e: FormEvent<HTMLFormElement>) => void {
  return (e) => {
    e.preventDefault();
    go(navFormHref(action, readEntries(e.currentTarget), omit));
  };
}
