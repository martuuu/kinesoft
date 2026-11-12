/**
 * PP-UI-AUTH (W4): reglas puras del ingreso que necesitan `lib/*` (paths y fechas). No lo importa la isla del form
 * (`email-code-form.tsx`): las páginas lo usan en el server y le pasan a la isla solo strings ya resueltos.
 *
 * Todas las URLs salen de `lib/portal-paths.ts` (ratchet `[PP-INT-W1-5]`); acá solo se les suma `?next=`.
 */
import { hubHome, hubOnboarding, hubWelcome, portalSignIn, safePortalNext } from "@/lib/portal-paths";
import { portalReturnPath, portalReturnSection, type PortalReturnSection } from "@/lib/portal-nav";
import { toARDateKey } from "@/lib/datetime-ar";

export type PortalSearchParams = { [k: string]: string | string[] | undefined };

export function firstParam(raw: string | string[] | undefined): string | null {
  const v = Array.isArray(raw) ? raw[0] : raw;
  return typeof v === "string" && v.length > 0 ? v : null;
}

/** `?c=<slug>` del CTA de `/portal/c/<slug>` sin sesión (forma de slug; uno inválido se ignora). */
export function signInSlug(sp: PortalSearchParams | undefined): string | null {
  const v = firstParam(sp?.c);
  return v && /^[a-z0-9-]{1,64}$/.test(v) ? v : null;
}

export type SignInTarget = { next: string; slug: string | null; section: PortalReturnSection | null };

/**
 * A dónde vuelve el ingreso. Precedencia: `?c=` (+ `?n=` de la allow-list, FC-4i) como hasta ahora; si no, `?next=`
 * saneado con `safePortalNext` (solo `/portal…`: lo usan incorporación y bienvenida cuando la sesión venció); si no, el
 * hub. Nunca un destino fuera del portal (C-PP2).
 */
export function signInTarget(sp: PortalSearchParams | undefined): SignInTarget {
  const slug = signInSlug(sp);
  const section = slug ? portalReturnSection(sp?.n) : null;
  if (slug) return { next: portalReturnPath(slug, section), slug, section };
  return { next: safePortalNext(firstParam(sp?.next)), slug: null, section: null };
}

/** `path` + `?next=` solo si el destino no es el hub (el hub es el default: URL limpia). */
function withNext(path: string, next: string | null | undefined): string {
  const safe = safePortalNext(next ?? null);
  return safe === hubHome() ? path : `${path}?${new URLSearchParams({ next: safe }).toString()}`;
}

/** Incorporación (cuenta nueva): `/portal/incorporacion[?next=…]`. */
export function portalOnboardingHref(next?: string | null): string {
  return withNext(hubOnboarding(), next);
}

/**
 * Ingreso que vuelve a `back` (una pantalla del portal que pidió sesión: incorporación, bienvenida). `portalSignIn()`
 * de K-NAV solo arma `?c=`/`?n=`/`?error=`; el `?next=` lo lee `signInTarget` con `safePortalNext`.
 */
export function portalSignInHref(back: string): string {
  return withNext(portalSignIn(), back);
}

/** Bienvenida después de la incorporación (PP0-f): `/portal/bienvenida[?next=…]`. */
export function portalWelcomeHref(next?: string | null): string {
  return withNext(hubWelcome(), next);
}

const AR = "America/Argentina/Buenos_Aires";
const HOUR = new Intl.DateTimeFormat("es-AR", { timeZone: AR, hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
const DAY = new Intl.DateTimeFormat("es-AR", { timeZone: AR, weekday: "long", day: "numeric" });

/**
 * «hoy, 18:00» / «mañana, 9:30» / «lunes 16, 8:30» (bienvenida, prototipo PP0-f). Día y hora en AR aunque el server
 * corra en UTC (Vercel): el «hoy» sale de `toARDateKey`, nunca de `getDate()` del host.
 */
export function shortBookingWhen(iso: string, now: Date = new Date()): string {
  const d = new Date(iso);
  const key = toARDateKey(d);
  const today = toARDateKey(now);
  const tomorrow = toARDateKey(new Date(now.getTime() + 86_400_000));
  const day = key === today ? "hoy" : key === tomorrow ? "mañana" : DAY.format(d).replace(",", "");
  // «8:30», no «08:30» (prototipo): la hora sin cero adelante.
  return `${day}, ${HOUR.format(d).replace(/^0(?=\d)/, "")}`;
}
