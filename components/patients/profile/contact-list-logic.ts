/**
 * BC1 M30 (IMP-UI4): lógica pura de «Otros teléfonos» y «Otros emails» de la ficha (chips con quitar/agregar), fuera del
 * componente para fijarla con un unit test (AGENTS §3). Sin `server-only`: corre en el cliente.
 *
 * El server manda (`lib/validation.ts` `otherContacts`: normaliza, deduplica y topea DESPUÉS de limpiar); esto solo evita
 * el ida y vuelta en los casos obvios para que el error aparezca al lado del campo y no al guardar:
 *  - vacío → no hace nada (Enter en el campo vacío no es un error);
 *  - repetido → avisa (teléfono = mismos últimos 8 dígitos, la MISMA clave que el server; email sin mayúsculas);
 *  - igual al principal (`phone` / `email` de la ficha) → avisa: el extra es para OTRO contacto;
 *  - más de `PATIENT_OTHER_CONTACTS_MAX` → avisa con el tope.
 * El formato fino (E.164, email válido) lo resuelve el server; acá solo un chequeo grueso del email (tiene @ y punto).
 */
/**
 * Tope de M30 (`Patient_other_contacts_check`). Copia de `PATIENT_OTHER_CONTACTS_MAX` de `lib/validation.ts` a propósito:
 * importar ese módulo desde acá subiría zod y sus schemas al primer load de la ficha (`/pacientes/[id]`, cerca de su
 * techo de bundle). `[IMP-U4-1]` fija que los dos valores sean iguales.
 */
export const PATIENT_OTHER_CONTACTS_MAX = 5;

export type ContactKind = "phone" | "email";

export const CONTACT_LIST_COPY = {
  phone: {
    label: "Otros teléfonos",
    placeholder: "Ej: 11 2345-6789",
    add: "Agregar teléfono",
    invalid: "Revisá el teléfono: tiene que tener al menos 6 números.",
    duplicate: "Ese teléfono ya está cargado.",
    sameAsMain: "Es el teléfono principal: acá van los otros.",
    empty: "Sin otros teléfonos",
  },
  email: {
    label: "Otros emails",
    placeholder: "Ej: familia@correo.com",
    add: "Agregar email",
    invalid: "Revisá el email: le falta la @ o el dominio.",
    duplicate: "Ese email ya está cargado.",
    sameAsMain: "Es el email principal: acá van los otros.",
    empty: "Sin otros emails",
  },
  full: (max: number) => `Ya cargaste ${max}, que es el máximo.`,
  // ZB-17: la misma pista sirve para teléfonos y emails; «un número de trabajo» no tenía sentido bajo «Otros emails».
  hint: (max: number) => `Hasta ${max}. Por ejemplo, el de un familiar o el del trabajo.`,
} as const;

/** Clave de «repetido». Teléfono: últimos 8 dígitos (igual que el server y el import); email: minúsculas. */
export function contactKey(kind: ContactKind, value: string): string {
  const v = value.trim();
  if (kind === "email") return v.toLowerCase();
  const d = v.replace(/\D/g, "");
  return d.length >= 8 ? d.slice(-8) : d;
}

export type ContactAddResult =
  | { kind: "noop" }
  | { kind: "error"; message: string }
  | { kind: "added"; list: string[] };

/** Intenta sumar `draft` a `list`. Puro: no muta `list`. */
export function addContact(
  kind: ContactKind,
  list: readonly string[],
  draft: string,
  main?: string | null,
  max: number = PATIENT_OTHER_CONTACTS_MAX
): ContactAddResult {
  const value = draft.trim();
  if (value === "") return { kind: "noop" };
  const copy = CONTACT_LIST_COPY[kind];
  if (list.length >= max) return { kind: "error", message: CONTACT_LIST_COPY.full(max) };
  if (kind === "phone" && value.replace(/\D/g, "").length < 6) return { kind: "error", message: copy.invalid };
  if (kind === "email" && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) return { kind: "error", message: copy.invalid };
  const key = contactKey(kind, value);
  if (main && main.trim() !== "" && contactKey(kind, main) === key) return { kind: "error", message: copy.sameAsMain };
  if (list.some((x) => contactKey(kind, x) === key)) return { kind: "error", message: copy.duplicate };
  return { kind: "added", list: [...list, value] };
}

/** Saca el de la posición `index` (puro). */
export function removeContact(list: readonly string[], index: number): string[] {
  return list.filter((_, i) => i !== index);
}

/**
 * Lo que se manda al guardar: la lista y, si quedó algo escrito sin «Agregar», también eso (sin chequeos: el server
 * valida). Así un teléfono tipeado y no confirmado no se pierde en silencio al tocar «Guardar».
 */
export function contactsToSubmit(list: readonly string[], draft: string): string[] {
  const v = draft.trim();
  return v === "" ? [...list] : [...list, v];
}
