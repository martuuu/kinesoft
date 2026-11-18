/**
 * CF6c LEG-TXT (§36 Anexo C, L1/L2, C-LEG2): piezas puras de la versión que viene de los legales (v2, BORRADOR para el
 * abogado). Sin JSX ni imports de runtime: las usan los dos textos v2 (`./privacidad-content`, `./terminos-content`),
 * la vista previa de Plataforma (LEG-UI) y las páginas `/…/proxima` (LEG-PUB).
 *
 * Convención del borrador: cada frase que depende de una respuesta del abogado lleva `// a-confirmar-abogado A<n>`
 * (preguntas A1..A13 de `.docs/LEGALES-ABOGADO.md`, §C.7 del anexo). Con el OK (push A, C-LEG6) se ajusta el texto y se
 * borran esas marcas.
 */
import type { LEGAL_NEXT } from "@/lib/legal";

export type LegalNext = NonNullable<typeof LEGAL_NEXT>;

/**
 * Proveedores del v2 (privacidad, sección «Proveedores», y el acuerdo de tratamiento de los Términos). Los siete del v1
 * van IGUALES (mismo nombre y región: `[LG-3]` y `[CF6-LEG-TXT3]` los comparan) y se suman los dos que faltaban
 * (C.0-9, P0C-18): los servicios de avisos push del navegador y YouTube.
 * a-confirmar-abogado A9: si los servicios push y YouTube son subencargados (art. 25) o terceros que usa el navegador
 * del usuario; hoy se listan acá para que nada quede sin declarar.
 */
export const NEXT_SUBPROCESSORS: readonly { name: string; region: string; what: string }[] = [
  { name: "Supabase", region: "São Paulo, sa-east-1", what: "base de datos, archivos e ingreso a la cuenta" },
  { name: "Vercel", region: "São Paulo, gru1", what: "servidores donde corre la aplicación" },
  { name: "Upstash", region: "sa-east-1", what: "límites de uso y protección contra abusos" },
  { name: "Resend", region: "EE. UU.", what: "envío de emails (recordatorios, avisos, accesos)" },
  { name: "Mercado Pago", region: "Argentina", what: "cobro de la suscripción y cobros online de los consultorios" },
  {
    // claim-ok: prisma/schema.prisma:2513 (WA, M15: `WhatsAppAccount` del consultorio; Meta es encargado real)
    name: "Meta WhatsApp Business",
    region: "EE. UU., solo si se conecta",
    // claim-ok: prisma/schema.prisma:2513
    what: "mensajes por WhatsApp, si el consultorio conecta su número",
  },
  { name: "Sentry", region: "EE. UU.", what: "registro de errores técnicos, sin contenido clínico" },
  {
    // Evidencia: lib/web-push-types.ts:59-60 (los únicos destinos aceptados: Google, Mozilla, Apple y Microsoft). El
    // payload va cifrado de punta a punta por el estándar Web Push (paquete `web-push`, `lib/web-push-internal.ts`).
    name: "Servicios de avisos push de Google, Apple, Mozilla y Microsoft",
    region: "EE. UU., según tu navegador",
    what: "entregan los avisos al celular o la computadora, solo si los activás; el contenido viaja cifrado",
  },
  {
    // Evidencia: lib/youtube.ts:9 y lib/exercise-media-internal.ts:68 (siempre `youtube-nocookie.com`); las pantallas
    // de sala de espera (`components/tv/youtube-pip.tsx:340`) usan el mismo origen (`lib/youtube-player-protocol.ts:14`).
    name: "YouTube",
    region: "EE. UU.",
    what: "videos de algunos ejercicios y de las pantallas de sala de espera, en su modo sin cookies de publicidad",
  },
];

const MONTHS = [
  "enero",
  "febrero",
  "marzo",
  "abril",
  "mayo",
  "junio",
  "julio",
  "agosto",
  "septiembre",
  "octubre",
  "noviembre",
  "diciembre",
] as const;

/**
 * «2026-12-31» → «31 de diciembre de 2026». Las versiones son claves de fecha AR (`YYYY-MM-DD`): se arma del string, sin
 * `Date` ni `toLocale*` (en Vercel el host es UTC y la página es estática). Una clave mal formada se devuelve tal cual.
 */
export function legalDateLong(key: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(key);
  if (!m) return key;
  const month = MONTHS[Number(m[2]) - 1];
  if (!month) return key;
  return `${Number(m[3])} de ${month} de ${m[1]}`;
}

/** Texto del cartel del v2 (C-LEG2): `draft` en la vista previa de Plataforma, `announced` en `/…/proxima`. */
export function nextLegalBanner(next: LegalNext): string {
  return next.status === "draft"
    ? "Borrador · no vigente"
    : `Entra en vigencia el ${legalDateLong(next.version)}. Hasta entonces rige la versión actual.`;
}
