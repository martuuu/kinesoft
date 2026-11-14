/**
 * AUS-PERF-2: aparte (sin imports) para que los importadores cliente (Configuración, «Mi agenda», la política) no
 * arrastren `lib/portal-self-service-copy.ts` entero a la isla de reprogramar. `portal-self-service-copy` lo re-exporta.
 */

/** «24 h», «12 h», «1 h 30 min», «45 min». Los presets son horas enteras (2/12/24/48/72 h); el resto, por si acaso. */
export function windowDuration(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  if (h === 0) return `${m} min`;
  return m === 0 ? `${h} h` : `${h} h ${m} min`;
}
