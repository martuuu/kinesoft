/**
 * [PP-UI-PERFIL] Formatos y textos armados del Perfil y los Ajustes del portal (puro, sin imports de la app).
 *
 * Por qué sin imports: lo usan las islas de cliente (datos, domicilios, facturación, avisos, barra). Los contratos de la
 * cuenta (`lib/patient-user-profile-types.ts`) y de los pedidos (`lib/portal-pending-changes.ts`) arrastran zod al
 * módulo (los schemas se evalúan al importar) y el portal tiene techo de 125 kB: las pages server leen de ahí y les
 * pasan a las islas solo strings y opciones ya armadas.
 */

/** Nombres de campo como los dice el paciente (prototipo: «el cambio de celular»), no los del staff («teléfono»). */
export const PROFILE_FIELD_NAMES: Record<string, string> = {
  phone: "celular",
  email: "email",
  dateOfBirth: "fecha de nacimiento",
  address: "domicilio",
  coverage: "obra social",
  emergencyContact: "contacto de emergencia",
  passport: "pasaporte",
};

/** «a», «a y b», «a, b y c». */
export function listJoin(items: readonly string[]): string {
  if (items.length <= 1) return items[0] ?? "";
  return `${items.slice(0, -1).join(", ")} y ${items[items.length - 1]}`;
}

/** DNI de 7-8 dígitos con puntos («34.567.890»); un pasaporte u otro documento, tal cual. */
export function formatDocumentId(id: string | null | undefined): string {
  if (!id) return "";
  return /^[0-9]{7,8}$/.test(id) ? id.replace(/\B(?=(\d{3})+(?!\d))/g, ".") : id;
}

/**
 * «YYYY-MM-DD» → «14/03/1989». Es fecha de calendario (AGENTS §4: excepción de `dateOfBirth`): se corta el string, sin
 * `Date` ni zona, así un host en UTC no la corre un día.
 */
export function formatBirthDate(iso: string | null | undefined): string {
  const m = iso ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso) : null;
  return m ? `${m[3]}/${m[2]}/${m[1]}` : "";
}

/** Iniciales del avatar: nombre y apellido, o la primera letra del email. */
export function profileInitials(firstName: string | null, lastName: string | null, email: string): string {
  const a = (firstName ?? "").trim().charAt(0);
  const b = (lastName ?? "").trim().charAt(0);
  const out = `${a}${b}`.toLocaleUpperCase("es-AR");
  return out || email.trim().charAt(0).toLocaleUpperCase("es-AR") || "·";
}

/**
 * Nota después de guardar (prototipo «Guardado con pedido de cambio»): qué se guardó y a qué consultorios se mandó el
 * pedido. `sentTo` vacío = nada propagable cambió o no se eligió ningún consultorio: solo «Guardamos…».
 */
export function propagationNote(
  saved: string,
  r: { sentTo: readonly { name: string }[]; fields: readonly string[] } | null
): { lead: string; clinics: string | null; tail: string | null } {
  if (!r || r.sentTo.length === 0) return { lead: `${saved}.`, clinics: null, tail: null };
  const fields = listJoin(r.fields.map((f) => PROFILE_FIELD_NAMES[f] ?? f));
  const one = r.sentTo.length === 1;
  return {
    lead: `${saved}. Le mandamos el cambio${fields ? ` de ${fields}` : ""} a `,
    clinics: listJoin(r.sentTo.map((c) => c.name)),
    tail: one ? " para que lo revise." : " para que lo revisen.",
  };
}

/** Lo que pide el pedido PENDING, en frases para el paciente («tu celular a 11 6144-0298»). */
export type PendingChangeLike = {
  phone?: string | null;
  email?: string | null;
  dateOfBirth?: string | null;
  coverage?: { insurerName: string; planName?: string | null; memberId?: string | null } | null;
  emergencyContact?: { name: string; phone: string } | null;
  /** HF-PASS (M42e). */
  passport?: string | null;
};

/**
 * GA WA2 · ZF3 (ZG-2): desde el `PhoneInput` (W3b) el celular del pedido se guarda en E.164 y la frase lo mostraba crudo
 * («tu celular a +5491161440298»). El formato lo pasa quien llama (la page, server: `formatPhoneNational` de
 * `lib/phone.ts`, «11 6144-0298», el mismo que ve el paciente en el campo al salir): este módulo sigue sin imports de la
 * app porque lo cargan islas de cliente que no traen el parser de teléfonos (ver la cabecera).
 */
export function pendingPhrases(
  c: PendingChangeLike,
  addressText: string | null,
  o: { formatPhone?: (raw: string) => string } = {}
): string[] {
  const out: string[] = [];
  if (c.phone) out.push(`tu celular a ${o.formatPhone ? o.formatPhone(c.phone) : c.phone}`);
  if (c.email) out.push(`tu email a ${c.email}`);
  if (c.dateOfBirth) out.push(`tu fecha de nacimiento a ${formatBirthDate(c.dateOfBirth)}`);
  if (c.coverage) out.push(`tu obra social a ${[c.coverage.insurerName, c.coverage.planName].filter(Boolean).join(" ")}`);
  if (c.emergencyContact) out.push(`tu contacto de emergencia a ${c.emergencyContact.name}`);
  if (addressText) out.push(`tu domicilio a ${addressText}`);
  // HF-PASS (M42e): al final, como en el orden fijo de los pedidos.
  if (c.passport) out.push(`tu pasaporte a ${c.passport}`);
  return out;
}

/** El valor de la cookie `ks_ui` en `document.cookie` (o undefined). La parsea `parseUiCookie` de `lib/ui-tier.ts`. */
export function readCookieValue(all: string, name: string): string | undefined {
  for (const part of all.split(";")) {
    const i = part.indexOf("=");
    if (i < 0) continue;
    if (part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return undefined;
}
