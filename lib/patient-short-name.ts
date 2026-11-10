/**
 * Nombre corto del paciente para lo que se lee o se anuncia en voz alta: «María G.», «María José G.».
 * Es lo que ven la Sala, la Recepción, los avisos de llegada y de llamado, la pantalla de la sala (TV) y el Mes.
 * Alcanza con que el paciente se reconozca, sin exponer el apellido completo.
 *
 * Regla (Martin, 10-nov): **nombre de pila completo + inicial del primer apellido**.
 *   - «María José» + «González» → «María José G.» (antes salía «María J.»: con el nombre ya unido no se sabía dónde
 *     terminaba el nombre de pila, y una «María José» se podía confundir con un «María J.» de otra persona al llamarla).
 *   - Las partículas en minúscula del apellido no dan inicial: «Juan» + «del Valle» → «Juan V.».
 *   - Apellido sin mayúsculas («gonzález») → la inicial igual va en mayúscula: «G.».
 *   - Sin nombre de pila → solo la inicial («G.»): el apellido NUNCA sale entero.
 *
 * El nombre llega de dos formas:
 *   1. Nombre y apellido por separado (`shortNameFromParts`): la TV y el Mes leen los dos campos de la base.
 *   2. Unido como `"firstName lastName"` (`patientName` de la agenda). Para no mandar dos campos por cada turno de la
 *      semana, la agenda agrega `patientGivenWords` SOLO cuando el nombre de pila tiene más de una palabra (ver
 *      `givenWordsOf`): con eso se sabe dónde corta. Sin el dato (nombre de pila de una palabra, o invitado escrito a
 *      mano) vale la heurística de siempre: primera palabra + inicial de la siguiente en mayúscula.
 *
 * Invitado (`guestName`, texto libre de la recepción): «Pérez, Juan» se da vuelta a «Juan P.» (si no, el apellido
 * viajaba entero). Una sola palabra («Pérez») queda tal cual (Martin, 10-nov: se deja).
 *
 * Vive en su propio módulo sin dependencias porque los avisos se montan en TODAS las rutas del workspace.
 */

/** Partículas que no dan inicial cuando el apellido está todo en minúscula («de la torre» → «T.»). */
const PARTICLES = new Set(["de", "del", "la", "las", "los", "y", "e", "da", "das", "do", "dos", "di", "van", "von", "der"]);

const words = (s: string | null | undefined): string[] => (s ?? "").trim().split(/\s+/).filter(Boolean);

/** Inicial del apellido: la primera palabra en mayúscula; si no hay, la primera que no es partícula. */
function surnameInitial(surname: readonly string[]): string {
  const pick =
    surname.find((w) => /^\p{Lu}/u.test(w)) ?? surname.find((w) => !PARTICLES.has(w.toLowerCase())) ?? surname[0];
  const letter = pick ? Array.from(pick).find((c) => /\p{L}/u.test(c)) : undefined;
  return letter ? `${letter.toLocaleUpperCase("es-AR")}.` : "";
}

/** Nombre de pila y apellido por separado → «María José G.». Vacío si no hay nada utilizable. */
export function shortNameFromParts(firstName: string | null | undefined, lastName: string | null | undefined): string {
  const given = words(firstName).join(" ");
  const initial = surnameInitial(words(lastName));
  if (!given) return initial;
  return initial ? `${given} ${initial}` : given;
}

/**
 * Cuántas palabras tiene el nombre de pila (el dato que viaja en la agenda como `patientGivenWords`), SOLO cuando la
 * heurística se equivocaría: más de una palabra («María José»: 2) o ninguna (0: sin nombre de pila, el apellido no
 * puede salir entero). Con una palabra la heurística ya acierta y no se manda nada.
 */
export function givenWordsOf(firstName: string | null | undefined): number | undefined {
  const n = words(firstName).length;
  return n === 1 ? undefined : n;
}

/** Fila con el nombre unido de la agenda y, si el nombre de pila es compuesto, cuántas palabras ocupa. */
export type ShortNameSource = string | { patientName: string; patientGivenWords?: number | null };
// Nota: `patientGivenWords` = 0 es válido (paciente sin nombre de pila).

/**
 * Nombre corto desde el nombre unido. Acepta la fila (usa `patientGivenWords` si viene) o el texto pelado
 * (heurística). Ver la regla arriba.
 */
export function shortPatientName(src: ShortNameSource): string {
  const name = typeof src === "string" ? src : src.patientName;
  const given = typeof src === "string" ? undefined : src.patientGivenWords;
  const all = words(name);
  if (all.length === 0) return "";

  // Corte que mandó el server: nombre de pila compuesto (≥ 2) o vacío (0 → solo la inicial del apellido).
  if (typeof given === "number" && Number.isInteger(given) && given >= 0 && given !== 1) {
    const g = Math.min(given, all.length);
    return shortNameFromParts(all.slice(0, g).join(" "), all.slice(g).join(" "));
  }

  // Invitado escrito «Apellido, Nombre»: se da vuelta para no mostrar el apellido entero.
  const comma = /^([^,]+),\s*(.+)$/.exec(all.join(" "));
  if (comma) return shortNameFromParts(comma[2], comma[1]);

  // Heurística: primera palabra + inicial de la siguiente en mayúscula (las partículas «de», «del» no cuentan; todo
  // en minúscula → la primera que no es partícula).
  const [first, ...rest] = all;
  const initial = surnameInitial(rest);
  return initial ? `${first} ${initial}` : first;
}

/**
 * Para lo que lee el paciente (la TV): si dos personas del mismo día darían el mismo nombre corto, se les agrega la
 * hora del turno («María G. · 10:30») para que nadie pase cuando llaman a otro. Recibe `[clave, nombre corto, hora]`
 * y devuelve la etiqueta final por clave. Las que no chocan quedan igual.
 */
export function disambiguateShortNames(
  items: ReadonlyArray<{ key: string; short: string; time: string }>,
): Map<string, string> {
  const count = new Map<string, number>();
  for (const it of items) {
    const k = it.short.toLocaleLowerCase("es-AR");
    count.set(k, (count.get(k) ?? 0) + 1);
  }
  const out = new Map<string, string>();
  for (const it of items) {
    const clash = (count.get(it.short.toLocaleLowerCase("es-AR")) ?? 0) > 1;
    out.set(it.key, clash ? `${it.short} · ${it.time}` : it.short);
  }
  return out;
}
