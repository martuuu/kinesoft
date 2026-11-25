/**
 * Lógica pura del signup verificado y del stepper de alta (A3c-S-signup).
 *
 * Sin Prisma, sin `next/*`, sin Supabase: la importan el layout de la app, la
 * página de `/onboarding`, `lib/tenant-bootstrap.ts` (que también usa el
 * script `create-tenant`) y los unit tests (tests/unit/onboarding-logic.test.ts).
 */
// Solo tipo (se borra al compilar) y relativo: `tenant-bootstrap` lo importa desde un script de tsx.
import type { AccessState } from "./access-logic";
// Relativo por lo mismo (script de tsx). `support-contact` es puro: no arrastra nada al script.

// ──────────────────────────────────────────────────────────────────────
// Slug del consultorio
// ──────────────────────────────────────────────────────────────────────

/** 3-40 chars, minúsculas/números/guiones, sin guión al inicio ni al final. */
export const SLUG_RE = /^[a-z0-9](?:[a-z0-9-]{1,38}[a-z0-9])$/;

/**
 * Segmentos de primer nivel de la app: desde CF3 la sede digital del consultorio vive en `/<slug>` (ADR-036), así que un
 * tenant con el slug de una ruta real (`caja`, `pagar`, `sitemap`…) la taparía o se quedaría sin sede. La lista se
 * deriva del árbol `app/` en `tests/unit/cf3-reserved-slugs.test.ts` (no se mantiene a mano) y en prod la chequean
 * `pre.M22.reservedSlugs` y `pre.WEB.reservedSlugs`. También la usa el subdominio dormido `<slug>.<SITE_ROOT_DOMAIN>`
 * (`lib/site-host.ts`).
 */
export const RESERVED_SLUGS: ReadonlySet<string> = new Set([
  "admin", "api", "app", "auth", "agenda", "biblioteca", "booking",
  "c", "configuracion", "dashboard", "diagnostico", "elegir-consultorio", "forgot", "invite",
  "login", "logout", "onboarding", "pacientes", "plataforma", "portal",
  "reportes", "reset", "seguimiento", "signup", "sin-acceso", "terapia-manual", "www",
  // BO1-A: pantallas de bloqueo del gate (fuera de `(app)`).
  "suspendido", "cuenta-desactivada",
  // PL-1e (C-PL6): verificación en dos pasos y ajustes de la cuenta (fuera de `(app)`; las páginas son de PL-2a).
  "verificar-acceso", "cuenta",
  // ZF1a (ZA M1): aceptación de los Términos del titular de un alta asistida (fuera de `(app)`).
  "aceptar-terminos",
  // CF3 (SD-R, §30 D-CF3-10): la sede digital vive en `/<slug>` (`app/(sede)/[slug]/`) y Next resuelve antes los
  // segmentos estáticos: un consultorio con uno de estos slugs tendría la sede tapada por la ruta fija. Faltaban las
  // rutas de los grupos `(app)`, `(booking)`, `(directory)` y `(legal)`, las de primer nivel sueltas y los archivos de
  // metadata de Next y de `public/`. `tests/unit/cf3-reserved-slugs.test.ts` deriva la lista del árbol `app/` y falla
  // si aparece un segmento nuevo sin reservar. En prod lo chequea `pre.M22.reservedSlugs` (misma lista, literal).
  "caja", "cobros", "planes", "sala",
  "pagar", "profesionales", "consultorios", "privacidad", "terminos", "contacto",
  "mantenimiento", "plataforma-mfa",
  "icons", "apple-icon", "opengraph-image", "icon", "favicon", "manifest", "robots", "sitemap", "offline",
  // CF3b (BR-H): `public/sede/` (la foto del encabezado de la sede) crea el segmento `/sede`: un consultorio con ese
  // slug vería su sede tapada por la carpeta estática.
  "sede",
  // GA (WEB-0 A, plan «GA» §5.2): las páginas públicas del sitio de la marca (`/funcionalidades`, `/precios`,
  // `/seguridad`, `/para/<tipo>` y `/ayuda`, en `app/(marketing)/` y `app/(ayuda)/`) se reservan ANTES de que existan:
  // el test derivado del árbol `app/` todavía no las ve, y un alta en el medio tomaría el slug. Ojo: la reserva pega
  // desde el deploy de ESTE código, no desde el de las páginas (el portal, la PWA, el logo y los avisos ya miran
  // `RESERVED_SLUGS`), así que el `pre.WEB.reservedSlugs` del precheck va antes de ese push.
  "funcionalidades", "precios", "seguridad", "ayuda", "para", "condiciones", // GA WA2 LEGC-K: /condiciones.
  // GA (SEO-0, plan «GA» §5.7): los segmentos de primer nivel que va a usar el SEO (comparativas, contenido, casos de
  // clientes, landings por disciplina y por intención de búsqueda, soporte). Mismo motivo que los de WEB-0 A: se reservan
  // antes de que existan sus carpetas, porque un alta en el medio tomaría el slug. Varios son nombres plausibles de
  // consultorio («Kinesiología», «Turnos», «Osteopatía»): desde SLUG-UX el alta lo avisa y sugiere otras direcciones
  // (una con `-consultorio`); el alta de Plataforma se las agrega sola (`autoSlugBase`, `[GA-SEO-01]`, `[GA-SEO-02]`).
  // Los cubre `pre.WEB.reservedSlugs` (lista literal `WEB_NEW_RESERVED_SLUGS`), que corre antes del push.
  "alternativas", "comparar", "blog", "guias", "recursos", "novedades", "demo",
  "clientes", "casos", "kinesiologia", "osteopatia", "turnos", "turnero", "soporte",
  // GA (SIT, C-SIT19, C6-H2): `/v/<token>` = vista previa del Sitio con link privado. Se reserva ya aunque esos links se
  // difieran (recorte del 21-nov). Un alta nueva no lo puede tomar (SLUG_RE pide 3..40), pero un alias o un slug viejo sí
  // (`SITE_SLUG_RE` acepta 1 carácter). Lo cubre `pre.SIT.reservedSlugs` (lista literal `SIT_NEW_RESERVED_SLUGS`).
  "v",
]);

export function isValidSlug(slug: string): boolean {
  return SLUG_RE.test(slug) && !RESERVED_SLUGS.has(slug);
}

const RESERVED_SUFFIX = "-consultorio";

/** `base` + `suffix` recortando la base para que el total quepa en 40 (sin guion colgando en el corte). */
function withSlugSuffix(base: string, suffix: string): string {
  return `${base.slice(0, 40 - suffix.length).replace(/-+$/g, "")}${suffix}`;
}

/**
 * Lo que la persona escribe en «Tu dirección», normalizado: minúsculas, sin acentos, cualquier otra cosa → guion, sin
 * guiones en las puntas, hasta 40. A diferencia de `slugify` NO tiene red: «ab» queda «ab» (inválido) para que el campo
 * diga por qué, en vez de cambiarle la dirección por otra que no eligió.
 */
export function normalizeSlug(raw: string): string {
  return raw
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/g, "");
}

/**
 * "Centro Kinésico Movare" → "centro-kinesico-movare": el nombre TAL CUAL, normalizado. Si el nombre no deja nada usable
 * (emojis, "!!", menos de 3 letras) cae a "consultorio".
 *
 * GA · SLUG-UX (decisión de Martin del 20-nov, plan «GA», «Dirección pública»): «el nombre queda tal cual lo pone el
 * consultorio. No le agregamos nada». Hasta acá, un nombre que caía en un slug reservado («Osteopatía», «Turnos»)
 * recibía `-consultorio` sin que nadie lo eligiera (SEO-0b, `[GA-SEO-02]`). Ahora `slugify` puede devolver un
 * reservado: el alta lo avisa en el campo y ofrece sugerencias (`slugSuggestionCandidates`); `-consultorio` es una de
 * ellas. Los caminos automáticos sin persona delante (alta de Plataforma, script) usan `autoSlugBase`/`pickFreeSlug`,
 * que sí siguen esquivando la reserva. Largo: hasta 40 (`SLUG_RE`), sin el recorte a 36 que dejaba lugar al sufijo.
 */
export function slugify(name: string): string {
  const s = normalizeSlug(name);
  return s.length < 3 ? "consultorio" : s;
}

/**
 * Base del slug de un alta SIN persona que elija (Plataforma, `scripts/create-tenant.ts`): `slugify` y, si cae en un
 * reservado, `-consultorio` (lo que hacía `slugify` hasta SLUG-UX). Es la vista previa de lo que va a hacer
 * `pickFreeSlug` con el mismo nombre.
 */
export function autoSlugBase(name: string): string {
  const s = slugify(name);
  return RESERVED_SLUGS.has(s) ? withSlugSuffix(s, RESERVED_SUFFIX) : s;
}

/**
 * Lo que queda en el campo «Tu dirección» MIENTRAS se tipea: como `normalizeSlug` pero sin comerse el guion del final
 * (si no, «centro-» se borraría antes de escribir «kine»). Lo que se consulta y se guarda es `normalizeSlug` de esto.
 */
export function typingSlug(raw: string): string {
  return raw
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/-{2,}/g, "-")
    .replace(/^-+/g, "")
    .slice(0, 40);
}

/** Estado de una dirección pedida (GA · SLUG-UX). */
export type SlugStatus = "free" | "taken" | "reserved" | "invalid";

/** Copy del campo «Tu dirección» por estado: lo comparten el aviso en línea y el rechazo de la action. */
export const SLUG_STATUS_MESSAGE: Record<Exclude<SlugStatus, "free">, string> = {
  taken: "Esa dirección ya la usa otro consultorio. Elegí otra.",
  reserved: "Esa dirección está reservada para una página del sitio. Elegí otra.",
  invalid: "Usá de 3 a 40 letras, números o guiones.",
};

/** Por qué un slug no se puede usar, sin mirar la base: `null` = la forma es buena y no está reservado. */
export type SlugProblem = "invalid" | "reserved";
export function slugProblem(slug: string): SlugProblem | null {
  if (!SLUG_RE.test(slug)) return "invalid";
  if (RESERVED_SLUGS.has(slug)) return "reserved";
  return null;
}

/** Palabra de la sugerencia por tipo de consultorio (la de `-consultorio` va siempre aparte). */
const VERTICAL_SLUG_WORD: Record<"KINESIOLOGY" | "GENERAL", string> = { KINESIOLOGY: "kine", GENERAL: "salud" };

/**
 * Candidatas a sugerencia para una dirección tomada o reservada, en orden de preferencia (GA · SLUG-UX): con la ciudad
 * (si se conoce), con `-consultorio`, con la palabra del tipo de consultorio y con un número (2..20). Todas válidas, no
 * reservadas, distintas entre sí y distintas de la pedida. Puras: cuáles están libres lo decide el server
 * (`pickSlugSuggestions` sobre lo que ya existe en la base).
 *
 * Si lo pedido ni siquiera tiene forma (menos de 3 letras), se parte de «consultorio» + lo que haya.
 */
export function slugSuggestionCandidates(
  requested: string,
  opts: { city?: string | null; vertical?: "KINESIOLOGY" | "GENERAL" | null } = {}
): string[] {
  const norm = normalizeSlug(requested);
  const stem = norm.length >= 3 ? norm : norm ? `consultorio-${norm}` : "consultorio";
  const words: string[] = [];
  const city = opts.city ? normalizeSlug(opts.city) : "";
  if (city.length >= 2) words.push(city);
  words.push("consultorio");
  if (opts.vertical) words.push(VERTICAL_SLUG_WORD[opts.vertical]);
  const out: string[] = [];
  const add = (c: string) => {
    if (c !== norm && !out.includes(c) && slugProblem(c) === null) out.push(c);
  };
  for (const w of words) {
    // «movare-consultorio» pedido → no sugerir «movare-consultorio-consultorio».
    // «consultorio-ab» (pedida corta) → tampoco «consultorio-ab-consultorio».
    if (stem === w || stem.endsWith(`-${w}`) || stem.startsWith(`${w}-`)) continue;
    add(withSlugSuffix(stem, `-${w}`));
  }
  for (let n = 2; n <= 20; n++) add(withSlugSuffix(stem, `-${n}`));
  return out;
}

/**
 * Hasta `max` sugerencias LIBRES (no están en `taken`) de `candidates`, mezclando: primero hasta dos con palabra
 * (ciudad, consultorio, tipo) y después la primera con número, así la persona ve opciones distintas y no «-2, -3, -4».
 * Si no alcanzan, se completa con lo que quede en orden.
 */
export function pickSlugSuggestions(candidates: readonly string[], taken: Iterable<string>, max = 3): string[] {
  const used = new Set(taken);
  const free = candidates.filter((c) => !used.has(c));
  const isNumbered = (c: string) => /-\d+$/.test(c);
  const out: string[] = [];
  for (const c of free.filter((c) => !isNumbered(c)).slice(0, Math.max(0, max - 1))) out.push(c);
  const firstNumber = free.find(isNumbered);
  if (firstNumber && out.length < max) out.push(firstNumber);
  for (const c of free) if (out.length < max && !out.includes(c)) out.push(c);
  return out.slice(0, max);
}

/**
 * Primer slug libre para `base`: `base`, `base-2`, `base-3`… `taken` son los
 * slugs que ya existen con ese prefijo (una sola query `startsWith`). El
 * índice único de la DB sigue siendo la verdad: ante una carrera, el caller
 * reintenta (ver `lib/tenant-bootstrap.ts`).
 */
export function pickFreeSlug(rawBase: string, taken: Iterable<string>): string {
  // GA · SLUG-UX: `slugify` ya no esquiva la reserva; el camino automático (sin persona que elija) sí.
  const base = RESERVED_SLUGS.has(rawBase) ? withSlugSuffix(rawBase, RESERVED_SUFFIX) : rawBase;
  const used = new Set(taken);
  if (!used.has(base)) return base;
  for (let n = 2; n < 10_000; n++) {
    const cand = withSlugSuffix(base, `-${n}`);
    if (!used.has(cand)) return cand;
  }
  // Inalcanzable en la práctica (10k consultorios con el mismo nombre).
  return `${base.slice(0, 31)}-${Date.now().toString(36)}`;
}

// ──────────────────────────────────────────────────────────────────────
// Guard del layout de la app (`app/(app)/layout.tsx`)
// ──────────────────────────────────────────────────────────────────────

export type AppGateInput = {
  /** Hay sesión de Supabase (getUser devolvió usuario). */
  hasSession: boolean;
  /** Se pudo armar un Actor (membresía usable). También true con el actor demo (sin sesión). */
  hasActor: boolean;
  /**
   * IAM-3a: estado de acceso de la sesión (`resolveAccessState` sobre TODAS sus membresías). null = no hay foto
   * (sin sesión, o actor demo).
   */
  access: AccessState | null;
  /** IAM-3a (decisión 6): 2+ consultorios usables y la cookie `kine_tenant` no apunta a uno → preguntar. */
  needsChoice: boolean;
  /** Rol del actor en el tenant activo (null si no hay actor). */
  role: string | null;
  /** `Tenant.onboardingCompletedAt != null` del tenant activo. */
  onboardingCompleted: boolean;
  /** Path pedido, para volver después del login / la elección (ya pasado por safeNext o null). */
  nextPath: string | null;
  /**
   * BO1-A: bloqueo de la sesión (`getSessionBlock`, lib/session.ts). Opcional para no romper a los callers de
   * IAM; ausente = sin bloqueo.
   */
  block?: AppGateBlock | null;
  /**
   * PL-1e (C-PL6): la sesión tiene la 2FA prendida y no la pasó (`AccessSnapshot.twoFactor.state === "required"`).
   * Opcional para no romper a los callers viejos; ausente = no hace falta.
   */
  twoFactorRequired?: boolean;
  /**
   * [CZ-SA] La sesión es de un superadmin de Plataforma habilitado (`AccessSnapshot.profile.isPlatformAdmin`, la misma
   * marca que exige `requirePlatformAdmin`). Opcional para no romper a los callers viejos; ausente = no lo es.
   */
  platformAdmin?: boolean;
};

/** `SessionBlock["kind"]` de lib/session.ts (acá solo el tipo: este módulo es puro). */
export type AppGateBlock = "user_disabled" | "tenant_suspended" | "tenant_closed";

const BLOCK_DESTINATION: Record<AppGateBlock, string> = {
  user_disabled: "/cuenta-desactivada",
  tenant_suspended: "/suspendido",
  tenant_closed: "/suspendido",
};

/** Destinos del gate. Todos viven FUERA del grupo `(app)`: ninguno vuelve a pasar por este layout. */
export const APP_GATE_DESTINATIONS = [
  "/login",
  "/onboarding",
  "/sin-acceso",
  "/elegir-consultorio",
  "/suspendido",
  "/cuenta-desactivada",
  "/verificar-acceso",
  // [CZ-SA] El superadmin sin consultorio usable. Vive en `(platform)`, que no pasa por este layout.
  "/plataforma",
] as const;

function withNext(path: string, next: string | null): string {
  // /dashboard es el default de todos estos destinos: no hace falta ensuciar la URL.
  return next && next !== "/dashboard" ? `${path}?next=${encodeURIComponent(next)}` : path;
}

/**
 * Adónde manda el layout de la app. `null` = renderizar la app.
 *
 * - Sin sesión → `/login?next=<path>` (handoff de A3b-S-auth: antes se perdía
 *   el destino y el usuario caía siempre en /dashboard).
 * - Sesión sin ninguna membresía → `/onboarding`. Antes iba a `/login`, que
 *   lo mandaba de vuelta a /dashboard: loop para toda cuenta nueva y para un
 *   invitado que todavía no aceptó. `/onboarding` resuelve las dos cosas: si
 *   hay una invitación pendiente para su email la ofrece primero; si no, arranca
 *   el alta del consultorio.
 * - IAM-3a: sesión con membresías pero NINGUNA usable (todas suspendidas, sin
 *   aceptar o sin profesional) → `/sin-acceso`. Antes iba a `/onboarding`, que
 *   veía membresías y decía «done» → /dashboard → acá → … (bucle del 14-oct,
 *   §19.1). `/sin-acceso` está fuera de `(app)` y no redirige solo a la app.
 * - IAM-3a (decisión 6): 2+ consultorios usables sin cookie válida →
 *   `/elegir-consultorio?next=<path>`. Antes que el alta abierta: primero se
 *   elige DÓNDE entrar.
 * - BO1-A: usuario deshabilitado en la plataforma → `/cuenta-desactivada`; su
 *   único consultorio (o todos) suspendido o dado de baja → `/suspendido`. Si
 *   tiene otro consultorio usable no hay bloqueo: entra a ese (`getAccessSnapshot`).
 * - PL-1e (C-PL6): 2FA prendida y sin pasar en esta sesión → `/verificar-acceso?next=<path>` (fuera de `(app)`:
 *   esa página no pasa por este gate y vuelve a `next` recién con la sesión verificada, así que no hay bucle). Va
 *   después del bloqueo (un usuario deshabilitado ve el bloqueo, no un pedido de código) y ANTES de todo lo demás:
 *   sin el segundo factor no se le muestra ni el alta, ni la elección de consultorio, ni /sin-acceso.
 * - [CZ-SA] (15-nov, pedido de Martin) Superadmin de Plataforma sin consultorio usable (sin membresías o ninguna
 *   usable) → `/plataforma`. La PWA abre en `/dashboard` (`app/manifest.ts`) y sin barra de direcciones el superadmin
 *   quedaba atrapado en el alta del consultorio, sin forma de escribir la URL. Mismo criterio que
 *   `verifyAccessFallback` y `/cuenta/seguridad`. Va después del bloqueo y de la 2FA: un superadmin deshabilitado ve
 *   `/cuenta-desactivada`. Quien quiera armar su propio consultorio entra igual a `/onboarding` desde Plataforma.
 * - OWNER de un tenant con el alta sin terminar → `/onboarding`. Los demás
 *   roles NO: un profesional invitado mientras el dueño todavía configura no
 *   tiene nada que hacer en el stepper (y no podría: es OWNER-only).
 */
export function decideAppGate(i: AppGateInput): string | null {
  // BO1-A: el bloqueo manda sobre todo lo demás (también sobre un Actor de una carrera). Sin `next`: esas pantallas
  // no devuelven a la app solas (como /sin-acceso), así que no hay a dónde volver.
  if (i.hasSession && i.block) return BLOCK_DESTINATION[i.block];
  if (i.hasSession && i.twoFactorRequired) return withNext("/verificar-acceso", i.nextPath);
  if (!i.hasActor) {
    if (!i.hasSession) return withNext("/login", i.nextPath);
    if (i.platformAdmin) return "/plataforma";
    if (!i.access || i.access.kind === "needs_onboarding") return "/onboarding";
    // `no_access`, o `ok` sin Actor (no debería pasar: `buildActor` arma el Actor desde la misma foto). Las dos van
    // a /sin-acceso, que muestra el motivo y NUNCA rebota solo a la app: si hubiera una carrera, no hay bucle.
    return "/sin-acceso";
  }
  if (i.needsChoice) return withNext("/elegir-consultorio", i.nextPath);
  if (!i.onboardingCompleted && i.role === "OWNER") return "/onboarding";
  return null;
}

// ──────────────────────────────────────────────────────────────────────
// Pasos del stepper
// ──────────────────────────────────────────────────────────────────────

/**
 * BO-Z (BO-D11): copy de `SIGNUP_MODE=assisted`, el mismo en /signup y en el rechazo del server (alta del consultorio
 * y `signUpPractitioner`).
 *
 * PV (§27, INT-c): antes decía «escribinos a <email>» (o «escribile al equipo» sin `NEXT_PUBLIC_SUPPORT_EMAIL`): un
 * mail suelto no deja ticket en /plataforma. Ahora apunta a la página de contacto, que con `motivo=alta` abre el
 * ticket «Alta asistida» (decisión de Martin del 27-oct: todo contacto entra como ticket). Es texto plano porque el
 * rechazo del server viaja como `error: string`; el link lo pone `SignupAssisted` (`/contacto?motivo=alta`).
 */
export const SIGNUP_ASSISTED_MESSAGE =
  "Por ahora las altas son asistidas: escribinos desde la página de contacto y te damos de alta.";

export function signupAssistedMessage(): string {
  return SIGNUP_ASSISTED_MESSAGE;
}

/**
 * El paso 1 fue la cuenta (signup + verificación); el stepper arranca en el 2.
 * B5.5 ONB (B-pre) sumó "Sede" y "Tu horario" (la agenda por profesional los
 * necesita) y metió prácticas y coberturas del catálogo dentro de Servicios y
 * Obras sociales. Los componentes usan `STEP.*`, nunca el número pelado: así
 * insertar un paso no obliga a renumerar a mano cada `go(n)`.
 */
export const ONBOARDING_STEPS = [
  { n: 1, key: "account", label: "Tu cuenta" },
  { n: 2, key: "clinic", label: "Consultorio" },
  { n: 3, key: "location", label: "Sede" },
  { n: 4, key: "hours", label: "Horario" },
  { n: 5, key: "myHours", label: "Tu horario" },
  { n: 6, key: "services", label: "Servicios" },
  { n: 7, key: "insurers", label: "Obras sociales" },
  { n: 8, key: "team", label: "Equipo" },
  { n: 9, key: "done", label: "Listo" },
] as const;

export type OnboardingStepKey = Exclude<(typeof ONBOARDING_STEPS)[number]["key"], "account">;
export type OnboardingStepNumber = 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9;

/** Número de cada paso por clave. */
export const STEP = Object.fromEntries(
  ONBOARDING_STEPS.filter((s) => s.key !== "account").map((s) => [s.key, s.n])
) as { readonly [K in OnboardingStepKey]: OnboardingStepNumber };

export const FIRST_STEP: OnboardingStepNumber = STEP.clinic;
export const LAST_STEP: OnboardingStepNumber = STEP.done;

export type OnboardingProgress = {
  hasTenant: boolean;
  /** La sede principal (activa) tiene la dirección cargada. */
  locationReady: boolean;
  /**
   * El OWNER guardó su semana (paso "Tu horario"). La plantilla que deja el
   * alta (lun-sáb con el horario del consultorio) NO cuenta: ver
   * `isCustomSchedule`.
   */
  ownScheduleSaved: boolean;
  servicesCount: number;
  /** Obras sociales además de "Particular". */
  insurersCount: number;
  invitationsCount: number;
  /**
   * VX2-e: el Titular atiende pacientes (`Membership.clinical`, tiene Practitioner). Opcional: ausente = true, que es
   * lo que pasaba antes de PL-1a (el Titular siempre era profesional). false = alta sin «Tu horario»
   * (`onboardingStepsFor`): `saveOnboardingClinic({ ownerClinical: false })` lo crea sin Practitioner ni agenda.
   */
  ownerClinical?: boolean;
};

/** Ausente = atiende (default de PL-1a). */
const isClinical = (p: Pick<OnboardingProgress, "ownerClinical">) => p.ownerClinical !== false;

/**
 * VX2-e: los pasos que existen para este alta. Un Titular que no atiende no tiene semana propia: sin esto el riel le
 * ofrecía «Tu horario», «Horario» lo mandaba ahí y la página caía en Servicios con el número del paso equivocado. Los
 * `n` NO se renumeran (son la clave de `?step=` y de `STEP`); lo que cambia es la posición que se muestra
 * (`stepPosition`).
 */
export function onboardingStepsFor(p: Pick<OnboardingProgress, "ownerClinical">) {
  return isClinical(p) ? ONBOARDING_STEPS : ONBOARDING_STEPS.filter((s) => s.key !== "myHours");
}

/** «Paso N de M» de este alta (N cuenta desde «Tu cuenta», como el riel). */
export function stepPosition(n: number, p: Pick<OnboardingProgress, "ownerClinical">): { index: number; total: number } {
  const steps = onboardingStepsFor(p);
  const i = steps.findIndex((s) => s.n === n);
  return { index: i >= 0 ? i + 1 : n, total: steps.length };
}

/** Paso siguiente («Guardar y seguir»), salteando los que no existen para este alta. */
export function nextStep(n: number, p: Pick<OnboardingProgress, "ownerClinical">): OnboardingStepNumber {
  const next = onboardingStepsFor(p).find((s) => s.n > n);
  return (next ? next.n : LAST_STEP) as OnboardingStepNumber;
}

/** Paso anterior («Volver»), mismo criterio. Nunca antes de Consultorio (la cuenta ya está hecha). */
export function prevStep(n: number, p: Pick<OnboardingProgress, "ownerClinical">): OnboardingStepNumber {
  const prev = [...onboardingStepsFor(p)].reverse().find((s) => s.n < n && s.n >= FIRST_STEP);
  return (prev ? prev.n : FIRST_STEP) as OnboardingStepNumber;
}

/**
 * Paso en el que se retoma el alta, derivado del estado (sin columna "paso
 * actual": lo que ya se cargó ES el progreso).
 *
 * Regla: el paso SIGUIENTE a la evidencia más avanzada. Los pasos se recorren
 * en orden, así que el último dato real dice hasta dónde llegó el usuario; se
 * mira de atrás para adelante para que la regla sea monótona (cargar algo
 * nunca hace retroceder el punto de retome). Un alta abierta antes de B-pre
 * que ya tenía servicios retoma en Obras sociales aunque su sede no tenga
 * dirección: Sede y Tu horario quedan a un click en el riel y en el resumen.
 *
 *   sin tenant                 → Consultorio
 *   invitaciones               → Listo
 *   obras sociales             → Equipo
 *   servicios                  → Obras sociales
 *   semana propia guardada     → Servicios
 *   sede con dirección         → Horario (el del consultorio no deja rastro
 *                                propio: tiene default 8-19, así que se
 *                                retoma ahí para que lo vea)
 *   nada más                   → Sede
 */
export function deriveResumeStep(p: OnboardingProgress): OnboardingStepNumber {
  if (!p.hasTenant) return STEP.clinic;
  if (p.invitationsCount > 0) return STEP.done;
  if (p.insurersCount > 0) return STEP.team;
  if (p.servicesCount > 0) return STEP.insurers;
  if (p.ownScheduleSaved) return STEP.services;
  if (p.locationReady) return STEP.hours;
  return STEP.location;
}

/**
 * Paso a mostrar dado el `?step=` de la URL. Sin tenant solo existe
 * Consultorio (los demás escriben sobre el tenant). Sin servicios no se pasa
 * de Servicios: la agenda y el turnero necesitan al menos uno. Sin
 * Practitioner propio (`ownerClinical=false`) «Tu horario» cae en Servicios.
 */
export function resolveStep(requested: string | null | undefined, p: OnboardingProgress): OnboardingStepNumber {
  const resume = deriveResumeStep(p);
  const n = Number(requested);
  if (!requested || !Number.isInteger(n) || n < FIRST_STEP || n > LAST_STEP) return resume;
  if (!p.hasTenant) return STEP.clinic;
  if (p.servicesCount === 0 && n > STEP.services) return STEP.services;
  // VX2-e: «Tu horario» no existe para un Titular que no atiende (no hay Practitioner): el siguiente paso real.
  if (n === STEP.myHours && !isClinical(p)) return STEP.services;
  return n as OnboardingStepNumber;
}

/**
 * Último paso al que se puede saltar desde el riel. Con servicios, todos;
 * sin servicios, hasta Servicios (o más, si el retome ya está más adelante,
 * cosa que hoy no pasa: sin servicios el retome es a lo sumo Servicios).
 */
export function maxReachableStep(p: OnboardingProgress): OnboardingStepNumber {
  if (!p.hasTenant) return STEP.clinic;
  if (p.servicesCount > 0) return LAST_STEP;
  return Math.max(STEP.services, deriveResumeStep(p)) as OnboardingStepNumber;
}

/**
 * ¿La semana del profesional es "suya" (guardada a mano) o la plantilla que
 * dejó el alta? La plantilla (`provisionPractitionerAgenda`, mismo criterio
 * que el backfill de `agenda_foundations`) nace con ids DETERMINÍSTICOS por
 * (profesional, dow) y `setBusinessHours` la actualiza en el lugar (mismos
 * ids). `savePractitionerWeek` reemplaza la semana con filas nuevas (cuid):
 * una sola fila con otro id = el usuario guardó. Sin columna nueva ni
 * migración, y guardar la semana tal cual vino también cuenta (confirmó).
 *
 * `defaultIdFor(dow)` = `agendaDefaultIds.schedule(practitionerId, dow)`: se
 * inyecta porque usa `node:crypto` y este módulo lo importa el cliente.
 */
export function isCustomSchedule(
  rows: ReadonlyArray<{ id: string; dow: number }>,
  defaultIdFor: (dow: number) => string
): boolean {
  return rows.some((r) => r.id !== defaultIdFor(r.dow));
}
