/**
 * Lógica pura del turnero público (B5.6). Vive fuera del componente
 * (`components/booking/public-booking-wizard.tsx`, "use client") para poder
 * testearla sin DOM (tests/unit/public-wizard-state.test.ts).
 *
 * Fuente de verdad: `getPublicClinic` (B3.2). Los campos de B3.2 son
 * opcionales en el tipo (`practitionerIds`, `durationByPractitioner`,
 * `locationIds`, `acceptedInsurerIds`, `locations`, `insurers`): si faltan,
 * caemos al comportamiento previo (filtro por `practitionerId`, sin filtros
 * de sede/cobertura) en vez de esconder todo.
 */
import { addDays, dowOfDayKey, isDayKey } from "@/lib/availability/day";
// `formatARS` ya está en el first load del turnero (resumen y `payment-choice.tsx`): importarlo acá no suma bytes.
import { formatARS } from "@/lib/format";
import { PENDING_PUBLIC_HOLD_MS } from "@/lib/booking-capacity";
import type { TenantVertical } from "@prisma/client";
import type {
  PublicClinic,
  PublicFirstSlot,
  PublicLocation,
  PublicSlot,
  PublicSlotWindow,
  PublicWindowDay,
} from "@/lib/public-booking-types";

type Practitioner = PublicClinic["practitioners"][number];
type Service = PublicClinic["services"][number];

/** Filtros opcionales del paso 1. null = sin filtro ("todas"). */
export type WizardFilters = {
  insurerId: string | null;
  locationId: string | null;
};

// ─── Servicios por profesional ─────────────────────────────────────────

/** Quiénes ofrecen el servicio online. Sin `practitionerIds` (payload viejo)
 *  devuelve null = "no sabemos" y el llamador usa el filtro legacy. */
function offeredBy(s: Service): string[] | null {
  return s.practitionerIds ?? null;
}

/** ¿El profesional ofrece este servicio online? */
export function serviceOfferedBy(s: Service, practitionerId: string): boolean {
  const ids = offeredBy(s);
  // Compat: antes de B3.2 el filtro era `practitionerId === elegido || null`.
  if (!ids) return s.practitionerId === practitionerId || s.practitionerId === null;
  return ids.includes(practitionerId);
}

/** Servicios que ofrece ese profesional. Reemplaza el filtro por
 *  `s.practitionerId`, que con 3+ profesionales mostraba a un tercero un
 *  servicio que no da (horarios vacíos y submit rechazado). */
export function servicesForPractitioner(clinic: PublicClinic, practitionerId: string): Service[] {
  return clinic.services.filter((s) => serviceOfferedBy(s, practitionerId));
}

/** Servicios para "cualquier profesional": los que ofrece al menos uno de
 *  los profesionales que pasan los filtros. */
export function servicesForAny(clinic: PublicClinic, filters: WizardFilters): Service[] {
  const pros = filterPractitioners(clinic, filters);
  return clinic.services.filter((s) => pros.some((p) => serviceOfferedBy(s, p.id)));
}

/** Duración efectiva: override del profesional (`PractitionerService`) o la
 *  del servicio. Sin profesional (modo "cualquiera") = la del servicio. */
export function durationFor(s: Service, practitionerId: string | null): number {
  if (practitionerId) {
    const d = s.durationByPractitioner?.[practitionerId];
    if (typeof d === "number" && d > 0) return d;
  }
  return s.durationMin;
}

// ─── Filtros de cobertura y sede ───────────────────────────────────────

/** Sin cobertura elegida, o sin dato (payload viejo) = acepta. */
export function practitionerAcceptsInsurer(p: Practitioner, insurerId: string | null): boolean {
  if (!insurerId || !p.acceptedInsurerIds) return true;
  return p.acceptedInsurerIds.includes(insurerId);
}

/** Sin sede elegida, o sin dato = atiende. */
export function practitionerAtLocation(p: Practitioner, locationId: string | null): boolean {
  if (!locationId || !p.locationIds) return true;
  return p.locationIds.includes(locationId);
}

export function filterPractitioners(clinic: PublicClinic, filters: WizardFilters): Practitioner[] {
  return clinic.practitioners.filter(
    (p) => practitionerAcceptsInsurer(p, filters.insurerId) && practitionerAtLocation(p, filters.locationId)
  );
}

/** Sedes activas (la principal primero, como las manda el server). */
export function clinicLocations(clinic: PublicClinic): PublicLocation[] {
  return clinic.locations ?? [];
}

/** Elegir sede solo tiene sentido con más de una. */
export function hasMultipleLocations(clinic: PublicClinic): boolean {
  return clinicLocations(clinic).length > 1;
}

/** Opciones de "¿Con qué cobertura venís?": Particular primero y después
 *  las obras sociales por nombre. Vacío si el consultorio solo atiende
 *  particular (no hay nada que filtrar). Nunca lleva montos. */
export function coverageOptions(clinic: PublicClinic): { id: string; name: string; isParticular: boolean }[] {
  const all = clinic.insurers ?? [];
  if (!all.some((i) => !i.isParticular)) return [];
  const particular = all.filter((i) => i.isParticular);
  const rest = all.filter((i) => !i.isParticular).sort((a, b) => a.name.localeCompare(b.name, "es"));
  return [...particular, ...rest];
}

/** Sedes donde atiende un profesional, en el orden del consultorio. */
export function locationsForPractitioner(clinic: PublicClinic, practitionerId: string): PublicLocation[] {
  const p = clinic.practitioners.find((x) => x.id === practitionerId);
  const locs = clinicLocations(clinic);
  if (!p?.locationIds) return locs;
  return locs.filter((l) => p.locationIds!.includes(l.id));
}

/** "Av. Siempre Viva 742, Piso 2 · Rosario" (lo que haya). */
export function formatLocationAddress(l: PublicLocation): string {
  const street = [l.address, l.addressLine2].filter(Boolean).join(", ");
  const place = [l.city, l.province].filter(Boolean).join(", ");
  return [street, place].filter(Boolean).join(" · ");
}

export function findLocation(clinic: PublicClinic, locationId: string | null | undefined): PublicLocation | null {
  if (!locationId) return null;
  return clinicLocations(clinic).find((l) => l.id === locationId) ?? null;
}

/**
 * Qué selección sobrevive a un cambio de filtros: si el profesional elegido
 * ya no pasa los filtros se limpia (y con él servicio y horario, que
 * dependen de él); si el servicio dejó de ofrecerse, se limpia el servicio.
 */
export function reconcileSelection(
  clinic: PublicClinic,
  filters: WizardFilters,
  sel: { practitionerId: string | null; serviceId: string | null }
): { practitionerId: string | null; serviceId: string | null } {
  let { practitionerId, serviceId } = sel;
  if (practitionerId && !filterPractitioners(clinic, filters).some((p) => p.id === practitionerId)) {
    practitionerId = null;
  }
  if (serviceId) {
    const pool = practitionerId
      ? servicesForPractitioner(clinic, practitionerId)
      : servicesForAny(clinic, filters);
    if (!pool.some((s) => s.id === serviceId)) serviceId = null;
  }
  return { practitionerId, serviceId };
}

/**
 * Hasta dos iniciales del nombre del consultorio, para el monograma del nav. Copia de `clinicInitials` de
 * `components/booking/booking-unavailable.tsx` (paridad en `tests/unit/public-wizard-state.test.ts`): importarla de ahí
 * metía en el chunk de la página del turnero todo `BookingFrame` y el mapa de clases de `booking-result.module.css`
 * (~1,1 kB gz, medido con `perf:bundle --explain` en TP-3h) por una función de 6 líneas.
 */
export function clinicInitials(name: string): string {
  return name
    .split(/\s+/)
    .map((w) => w.replace(/[^\p{L}\p{N}]/gu, ""))
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]!.toUpperCase())
    .join("");
}

// ─── Estado inicial y deep link (DIR-2d, C-DIR7) ──────────────────────

/** Pasos del wizard: 0 Profesional · 1 Servicio · 2 Fecha y hora · 3 Tus datos. */
export type WizardStep = 0 | 1 | 2 | 3;

/**
 * Con qué arranca el wizard. `pro` es el `?pro=` del deep link del directorio: input de un anónimo. Si es uno de
 * `clinic.practitioners` (= reservable hoy: switch prendido, membresía usable, ≥ 1 servicio PUBLIC) se entra al paso 1
 * con él elegido. Si no (apagado, de otro consultorio, basura) se ignora EN SILENCIO y queda el default de siempre
 * (un solo profesional = paso 1 con él; si no, paso 0): un aviso revelaría si el id existe.
 */
export function initialWizardSelection(
  clinic: PublicClinic,
  pro: string | null | undefined
): { step: WizardStep; practitionerId: string | null; mode: "pick" } {
  if (pro && clinic.practitioners.some((p) => p.id === pro)) return { step: 1, practitionerId: pro, mode: "pick" };
  if (clinic.practitioners.length === 1) return { step: 1, practitionerId: clinic.practitioners[0].id, mode: "pick" };
  return { step: 0, practitionerId: null, mode: "pick" };
}

/**
 * CF3 (D-CF3-12): encabezado «Turnos con {Nombre}» cuando se entró por el link propio (`?pro=`). Misma validación que
 * `initialWizardSelection`: un id que no es de `clinic.practitioners` se ignora en silencio (null). El wizard muestra
 * además «Ver otros profesionales» solo si hay más de uno.
 */
export function entryPractitionerHeading(clinic: PublicClinic, pro: string | null | undefined): string | null {
  if (!pro) return null;
  const p = clinic.practitioners.find((x) => x.id === pro);
  return p ? `Turnos con ${p.name}` : null;
}

// ─── Idempotencia por instancia (AUDIT §5, A2b-S-pub) ──────────────────

/** Firma de un intento: si cambia profesional, servicio u horario es OTRO
 *  turno y lleva key nueva (el server rechaza una key reusada con otros
 *  datos). Un doble click o reintento tras error de MP reusan la misma. */
export function attemptSignature(sel: {
  practitionerId: string;
  serviceId: string;
  slotISO: string;
}): string {
  return `${sel.practitionerId}|${sel.serviceId}|${sel.slotISO}`;
}

export type Attempt = { sig: string; key: string };

/** Devuelve el intento vigente para `sig`: el mismo si la firma no cambió,
 *  o uno nuevo con `mintKey()` si cambió. */
export function nextAttempt(prev: Attempt | null, sig: string, mintKey: () => string): Attempt {
  if (prev && prev.sig === sig) return prev;
  return { sig, key: mintKey() };
}

// ─── "Cualquier profesional" ───────────────────────────────────────────

/** Input de `findFirstPublicSlot` desde el estado del wizard (sin claves
 *  undefined: el schema las acepta, pero así el payload queda limpio). */
export function firstSlotQuery(args: {
  tenantSlug: string;
  serviceId: string;
  filters: WizardFilters;
  fromDate?: string;
}): { tenantSlug: string; serviceId: string; insurerId?: string; locationId?: string; fromDate?: string } {
  const q: { tenantSlug: string; serviceId: string; insurerId?: string; locationId?: string; fromDate?: string } = {
    tenantSlug: args.tenantSlug,
    serviceId: args.serviceId,
  };
  if (args.filters.insurerId) q.insurerId = args.filters.insurerId;
  if (args.filters.locationId) q.locationId = args.filters.locationId;
  if (args.fromDate) q.fromDate = args.fromDate;
  return q;
}

export type WizardSelection = {
  practitionerId: string;
  /** Día AR del horario. TP-1: el wizard posiciona ahí la ventana de 5 días (`windowNavAt`). */
  dateISO: string;
  slotISO: string;
  slotLocationId: string | null;
};

/** El primer turno libre se convierte en una selección concreta: a partir
 *  de acá se reserva igual que eligiendo profesional y horario a mano. */
export function selectionFromFirstSlot(first: PublicFirstSlot): WizardSelection {
  return {
    practitionerId: first.practitionerId,
    dateISO: first.date,
    slotISO: first.iso,
    slotLocationId: first.locationId ?? null,
  };
}

/**
 * Al pasar a "Tus datos": si eligió una obra social y el campo está vacío,
 * lo precargamos con su nombre (Particular no se precarga). Nunca pisa lo
 * que ya escribió el paciente o vino del prefill.
 */
export function coverageInsurerPrefill(
  current: string,
  clinic: PublicClinic,
  insurerId: string | null
): string {
  if (current.trim() || !insurerId) return current;
  const ins = (clinic.insurers ?? []).find((i) => i.id === insurerId);
  if (!ins || ins.isParticular) return current;
  return ins.name;
}

/** Día siguiente a una clave AR "YYYY-MM-DD" (aritmética de calendario del
 *  motor: no depende del huso del navegador). Tira si la clave es inválida. */
export function nextDayKey(dayKey: string): string {
  return addDays(dayKey, 1);
}

// ─── Cobro online o reserva sin cobro (TP-0 → T5, TP-3h) ──────────────

/**
 * Cobro online que el wizard le ofrece a ESTE turno (C-TP8: `PublicClinic.onlinePayment`). null = sin cobro: política
 * OFF/ausente, el profesional elegido sin cuenta usable (`practitionerIds`) o un monto bajo $1.
 *
 * PEND-a (enmienda C-TP8, §26.9): la base de la cotización es lo que el server va a cobrar, no el precio de lista.
 *   - Sin obra social declarada (eligió «Particular» o no dijo nada): `particularCopagoCents ?? priceCents`, la misma
 *     rama de `resolveBookingCopagoCents` (lib/copago.ts, AUDIT §5.5) para un paciente sin cobertura. Antes se cotizaba
 *     `priceCents` y el server cobraba el copago de Particular (hallazgo «particular-en-cero-cotiza» de T5-Z).
 *   - Con obra social: el copago es de su cobertura (que el wizard no conoce: lo público nunca trae copagos de OS), así
 *     que `coverageDependent` y no se promete un número («El monto final depende de tu cobertura»); `quote` sigue
 *     calculado sobre el precio solo para el flujo (seña/total) y el interstitial muestra siempre el monto real.
 *   - Un paciente ya registrado con otra cobertura en su ficha puede igual pagar otro monto: para eso queda el
 *     interstitial de TP-UI-D6 / TP-ZF2 (`amountDiffers`) como red.
 * `baseCents` y `coverageDependent` son opcionales solo por los literales de los tests de render (ausente = el precio y
 * cotización exacta).
 */
export type WizardOnlinePayment = {
  mode: "OPTIONAL" | "REQUIRED";
  quote: { amountCents: number; chargeKind: "FULL" | "DEPOSIT" };
  cancellationNote: string | null;
  /** Valor del turno sobre el que se cotizó (copago de Particular o precio). Ausente = `priceCents`. */
  baseCents?: number;
  /** true = el paciente declaró obra social: el wizard no promete un monto. */
  coverageDependent?: boolean;
  /**
   * CF3 (D-CF3-3): el profesional tiene el precio oculto (`showPublicPrice=false`: no está en `particularQuotes`), así
   * que el wizard no sabe cuánto cobra el server. No promete número y el interstitial va siempre (`quotedForInterstitial`
   * devuelve `"coverage"`): «al pagar online el monto se muestra siempre», antes de ir a Mercado Pago. `quote` se calcula
   * sobre `priceCents` solo para el flujo (como con obra social).
   */
  amountHidden?: boolean;
};

/**
 * Lo que el paciente dijo de su cobertura: el select del paso 1 (`WizardFilters.insurerId`) y el campo «Obra social»
 * de «Tus datos» (`coverageInsurer`, texto libre). Ausente = no dijo nada (= particular para el server si es nuevo).
 */
export type WizardCoverage = { insurerId: string | null; coverageInsurer?: string | null };

/**
 * ¿Declaró obra social? Lo tipeado en «Obra social» manda: el server le crea una `Coverage` con ese texto
 * (`resolvePublicPatient`) y entonces ya no cobra Particular, aunque arriba haya elegido «Particular». Un id que no está
 * en `insurers` (cobertura dada de baja con el wizard abierto) cuenta como obra social: mejor no prometer.
 */
function declaresObraSocial(clinic: PublicClinic, cov: WizardCoverage | undefined): boolean {
  if (!cov) return false;
  if (cov.coverageInsurer?.trim()) return true;
  if (!cov.insurerId) return false;
  const ins = (clinic.insurers ?? []).find((i) => i.id === cov.insurerId);
  return !ins || !ins.isParticular;
}

/**
 * CF3: la cotización de un particular con ese profesional (`PublicClinic.particularQuotes`). `undefined` = payload viejo
 * (sin mapa: conducta de antes); `null` = el server no la mandó (precio oculto, D-CF3-3, o servicio que no ofrece).
 * Solo cuenta un entero ≥ 0 propio del objeto (no `constructor` ni otra clave heredada: los ids vienen del payload).
 */
function knownParticularQuote(clinic: PublicClinic, practitionerId: string, serviceId: string): number | null | undefined {
  const map = clinic.particularQuotes;
  if (!map) return undefined;
  const byService = Object.prototype.hasOwnProperty.call(map, practitionerId) ? map[practitionerId] : undefined;
  const v = byService && Object.prototype.hasOwnProperty.call(byService, serviceId) ? byService[serviceId] : undefined;
  return typeof v === "number" && Number.isInteger(v) && v >= 0 ? v : null;
}

/** Valor PROPIO de un mapa del payload (no `constructor` ni otra clave heredada: los ids vienen del server). */
function ownEntry<T>(map: Record<string, T> | undefined, key: string | null | undefined): T | undefined {
  return map && key && Object.prototype.hasOwnProperty.call(map, key) ? map[key] : undefined;
}

/**
 * BC3 (C-AUS1, §G-6, AUS-TRN): la seña con la que se cotiza es la EFECTIVA del profesional elegido
 * (`onlinePayment.byPractitioner`, la propia en bloque o la del consultorio); sin el mapa (payload viejo), la de arriba.
 * La nota de cancelación sigue siendo la del consultorio.
 */
function chargingPolicy(clinic: PublicClinic, practitionerId: string | null) {
  const op = clinic.onlinePayment;
  if (!op || !practitionerId || !op.practitionerIds.includes(practitionerId)) return null;
  const own = ownEntry(op.byPractitioner, practitionerId);
  return own ? { ...op, ...own } : op;
}

/**
 * BC3 (C-AUS10, AUS-TRN): las líneas del aviso de la política del profesional elegido (plazos, seña y multa), tal cual
 * las armó el server (`PublicClinic.bookingPolicies`, copy único en `lib/booking-policy-logic.ts`). Con el servicio y la
 * multa en %, las de ese servicio (el cargo en pesos, §H-8). [] = no hay aviso (sin profesional, sin mapa o clave
 * ajena): el wizard no inventa una política.
 */
export function wizardPolicyNoticeFor(
  clinic: PublicClinic,
  practitionerId: string | null,
  serviceId: string | null
): string[] {
  const n = ownEntry(clinic.bookingPolicies, practitionerId);
  if (!n || !Array.isArray(n.lines)) return [];
  const byService = ownEntry(n.byService, serviceId);
  return Array.isArray(byService) ? byService : n.lines;
}

export function wizardOnlinePaymentFor(
  clinic: PublicClinic,
  practitionerId: string | null,
  priceCents: number,
  coverage?: WizardCoverage,
  /**
   * CF3 (D-CF3-1): con el servicio, un particular cotiza con `particularQuotes[profesional][servicio]` (lo que el server
   * resuelve con el precio del profesional: paridad con `decideOnlineCharge` en `cf3-turnero-precio.test.ts`). Sin él
   * (llamador viejo) o sin el mapa (payload viejo): `particularCopagoCents ?? priceCents`, como en PEND-a.
   */
  serviceId?: string | null
): WizardOnlinePayment | null {
  const op = chargingPolicy(clinic, practitionerId);
  if (!op) return null;
  const cancellationNote = op.cancellationNote?.trim() || null;
  if (declaresObraSocial(clinic, coverage)) {
    // CF3 ZF3 (B6): con el precio del servicio en 0 (oculto, o servicio propio sin precio) `quoteTurnero` da null, pero
    // el server cobra el copago de la OS (`resolveBookingCopagoCents` no mira el precio si la cobertura tiene copago).
    // Antes el wizard decía «Lo pagás en el consultorio» y después mandaba a Mercado Pago. Si la política es usable
    // (cotiza algo sobre una base de prueba), igual se ofrece el cobro sin número: `quote` es un centinela que nadie
    // muestra (`checkoutCopyFor` solo usa `quote` con cotización exacta) y el interstitial muestra el monto real.
    const quote = quoteTurnero(op, priceCents) ?? (quoteTurnero(op, POLICY_PROBE_CENTS) ? COVERAGE_SENTINEL_QUOTE : null);
    return quote && { mode: op.mode, quote, cancellationNote, baseCents: priceCents, coverageDependent: true };
  }
  const known = serviceId ? knownParticularQuote(clinic, practitionerId!, serviceId) : undefined;
  if (known === null) {
    // Precio oculto: sin número. Si el precio del servicio da < $1 no se ofrece pagar, pero si el server cobra igual
    // (`next: "checkout"`), `amountDiffers(…, null)` muestra el monto antes de Mercado Pago.
    const quote = quoteTurnero(op, priceCents);
    return quote && { mode: op.mode, quote, cancellationNote, amountHidden: true };
  }
  const base = known ?? op.particularCopagoCents ?? priceCents;
  const quote = quoteTurnero(op, base);
  return quote && { mode: op.mode, quote, cancellationNote, baseCents: base };
}

/**
 * PEND-a: el consultorio cobra online, este profesional también, pero a un particular el server no le cobraría nada
 * (Particular en $ 0, o una seña/porcentaje que da < $1 sobre ese copago). El wizard no ofrece pagar
 * (`wizardOnlinePaymentFor` = null) y lo dice («se reserva sin pago online») en vez de callar: el consultorio anunció
 * cobro online y el paciente esperaba pagar. Con obra social declarada no aplica: el server puede cobrar su copago.
 */
export function reservesWithoutOnlinePayment(
  clinic: PublicClinic,
  practitionerId: string | null,
  coverage?: WizardCoverage,
  /** CF3: con el servicio y `particularQuotes`, decide sobre la cotización del profesional (Particular en $ 0 con un
   *  profesional que cobra $ 15.000 SÍ cobra). Precio oculto → false (no se sabe: no se avisa nada). */
  serviceId?: string | null
): boolean {
  const op = chargingPolicy(clinic, practitionerId);
  if (!op || declaresObraSocial(clinic, coverage)) return false;
  const known = serviceId ? knownParticularQuote(clinic, practitionerId!, serviceId) : undefined;
  if (known === null) return false;
  if (known !== undefined) return quoteTurnero(op, known) === null;
  if (op.particularCopagoCents == null) return false;
  return quoteTurnero(op, op.particularCopagoCents) === null;
}

/** «$ 8.000», «Seña de $ 3.000» o, con obra social, «El monto final depende de tu cobertura» (sin número). */
export function paymentAmountText(p: WizardOnlinePayment): string {
  if (p.coverageDependent) return COVERAGE_DEPENDENT_TEXT;
  if (p.amountHidden) return HIDDEN_AMOUNT_TEXT;
  return p.quote.chargeKind === "DEPOSIT" ? `Seña de ${formatARS(p.quote.amountCents)}` : formatARS(p.quote.amountCents);
}

/** Base de prueba ($ 10.000) para saber si una política cobra algo cuando el wizard no conoce la base real. */
const POLICY_PROBE_CENTS = 1_000_000;
/** Centinela de `quote` con obra social y base desconocida: no se muestra (`coverageDependent` oculta el número). */
const COVERAGE_SENTINEL_QUOTE: WizardOnlinePayment["quote"] = { amountCents: 0, chargeKind: "FULL" };

const COVERAGE_DEPENDENT_TEXT = "El monto final depende de tu cobertura";
const HIDDEN_AMOUNT_TEXT = "Ves el monto antes de ir a pagar";

/**
 * Copia de la regla de montos de `quoteOnlineCharge` (`lib/online-charge-logic.ts`, TP-P3), con paridad fijada por
 * `tests/unit/public-wizard-state.test.ts` sobre una matriz de políticas y precios. No se importa porque webpack no
 * recorta exports de un módulo compartido entre rutas: importar `online-charge-logic` metía el módulo entero en el
 * first load del turnero (+0,65 kB gz medido con `perf:bundle --explain` en TP-3h, techo ≤115 kB, §25.11).
 * Base inválida o política mal formada → null (el server no cobra); < $1 o > $1.000.000 → null; ≥ valor → FULL por el
 * valor.
 */
function quoteTurnero(
  p: { chargeKind: "COPAGO" | "FIXED" | "PERCENT"; fixedCents: number | null; percentBps: number | null },
  base: number
): WizardOnlinePayment["quote"] | null {
  if (!Number.isInteger(base) || base < 0) return null;
  let cents = base;
  if (p.chargeKind === "FIXED") {
    if (!Number.isInteger(p.fixedCents) || p.fixedCents! <= 0) return null;
    cents = p.fixedCents!;
  } else if (p.chargeKind === "PERCENT") {
    const bps = p.percentBps!;
    if (!Number.isInteger(bps) || bps <= 0 || bps > 10_000) return null;
    cents = Math.floor((base * bps + 500_000) / 1_000_000) * 100;
  } else if (p.chargeKind !== "COPAGO") return null;
  const q = cents >= base ? { amountCents: base, chargeKind: "FULL" as const } : { amountCents: cents, chargeKind: "DEPOSIT" as const };
  return q.amountCents < 100 || q.amountCents > 100_000_000 ? null : q;
}

/** Elección del paciente con OPTIONAL. null = todavía no eligió: sin preselección (TP-UI-D5). */
export type PayChoice = "now" | "later" | null;

/**
 * Lo que el wizard manda como `payNow` (C-TP8). REQUIRED y sin cobro: ausente (el server lo ignora). OPTIONAL: la
 * elección explícita; sin elegir no se puede confirmar (`canConfirmPayment`), así que nunca viaja «undefined = sí».
 */
export function payNowFor(payment: WizardOnlinePayment | null, choice: PayChoice): boolean | undefined {
  return payment?.mode === "OPTIONAL" && choice ? choice === "now" : undefined;
}

/** Con OPTIONAL el último paso exige elegir cómo pagar (sin preselección, TP-UI-D5). */
export function canConfirmPayment(payment: WizardOnlinePayment | null, choice: PayChoice): boolean {
  return payment?.mode !== "OPTIONAL" || choice !== null;
}

export type CheckoutCopy = {
  /** Si el submit va a terminar en Mercado Pago. */
  online: boolean;
  cta: string;
  ctaPending: string;
  totalLabel: string;
  /**
   * PEND-a: el monto de la fila de total. Con cobro y sin obra social = la base cotizada (copago de Particular): antes el
   * resumen mostraba `Service.priceCents` bajo «Total a pagar» aunque el botón cobrara el copago. Con obra social o sin
   * cobro = el precio del servicio («Valor del turno»).
   */
  totalCents: number;
  /** Sin cobro y con precio 0 no hay fila de total: antes se leía «$ 0» como si el turno fuera gratis (H-TP2). */
  showTotal: boolean;
  note: string;
  /** Con seña (§25.10): «Seña a pagar ahora» / «Resto en el consultorio». null = sin seña. */
  split: { nowCents: number; restCents: number } | null;
  /**
   * CF3 (decisión 1 de Martin, D-CF3-5): el paciente declaró obra social → el turnero no muestra precio (`showTotal`
   * false) y muestra `text`. Con `contactAvailable` el wizard pide el WhatsApp a `getInsuredContact`. Clave OMITIDA si
   * no aplica (los literales de los tests de TP-0 quedan iguales).
   */
  insured?: InsuredCheckoutCopy;
};

export type InsuredCheckoutCopy = { kind: "insured"; contactAvailable: boolean; text: string };

/**
 * Copy del cierre del wizard y del resumen. Sin cobro (o OPTIONAL «pagar en el consultorio»): «Confirmar turno» y «Lo
 * pagás en el consultorio.», como TP-0. Con cobro: «Pagar y reservar»; REQUIRED avisa la pasarela de 15 min
 * (`PENDING_PUBLIC_HOLD_MS`, paridad en el test) y OPTIONAL que el turno queda reservado igual. Con una seña, el resumen
 * parte el valor en lo que se paga ahora y el resto.
 */
export function checkoutCopyFor(args: {
  payment?: WizardOnlinePayment | null;
  choice?: PayChoice;
  /** CF3: `checkoutPricingFor(...).priceCents`. null = el server no mandó el precio (oculto o con obra social): sin
   *  fila de total salvo que el cobro online tenga monto exacto. */
  priceCents: number | null;
  /** PEND-a: `reservesWithoutOnlinePayment(...)` (Particular en $ 0 con cobro prendido). Solo cambia la nota. */
  withoutOnlinePayment?: boolean;
  /** CF3: `checkoutPricingFor(...).insured` (declaró obra social). Ausente = la conducta de antes. */
  insured?: { contactAvailable: boolean; practitionerName: string | null };
}): CheckoutCopy {
  const copy = checkoutCopyCore(args);
  if (!args.insured) return copy;
  const { contactAvailable, practitionerName } = args.insured;
  const available = contactAvailable && !!practitionerName;
  return {
    ...copy,
    showTotal: false,
    insured: { kind: "insured", contactAvailable: available, text: insuredCoverageText(practitionerName, available) },
  };
}

function checkoutCopyCore(args: {
  payment?: WizardOnlinePayment | null;
  choice?: PayChoice;
  priceCents: number | null;
  withoutOnlinePayment?: boolean;
}): CheckoutCopy {
  const p = args.payment ?? null;
  const online = !!p && (p.mode === "REQUIRED" || args.choice === "now");
  const exact = !!p && !p.coverageDependent && !p.amountHidden;
  const price = args.priceCents ?? 0;
  const totalCents = exact ? (p!.baseCents ?? price) : price;
  if (p && online) {
    const deposit = exact && p.quote.chargeKind === "DEPOSIT";
    const mp =
      p.mode === "REQUIRED"
        ? // CF4 (E2, decisión 16 de Martin): la pasarela de pago. El número sale del símbolo (paridad en el test).
          `El pago se hace en Mercado Pago. Tenés ${PENDING_PUBLIC_HOLD_MS / 60_000} minutos para completar el pago; si no, el horario se libera.`
        : "El pago se hace en Mercado Pago. Si no se completa, el turno queda reservado y lo pagás en el consultorio.";
    return {
      online: true,
      cta: "Pagar y reservar",
      ctaPending: "Redirigiendo…",
      // Con obra social no hay «Total a pagar»: el número de la fila es el valor del servicio, no lo que se cobra.
      totalLabel: deposit || !exact ? "Valor del turno" : "Total a pagar",
      totalCents,
      // CF3: precio oculto sin monto exacto → sin fila (lo muestra el interstitial antes de Mercado Pago).
      showTotal: exact || args.priceCents !== null,
      note: exact
        ? mp
        : p.amountHidden
          ? `${HIDDEN_AMOUNT_TEXT}. ${mp}`
          : `${COVERAGE_DEPENDENT_TEXT}: lo ves antes de ir a pagar. ${mp}`,
      split: deposit ? { nowCents: p.quote.amountCents, restCents: Math.max(0, totalCents - p.quote.amountCents) } : null,
    };
  }
  return {
    online: false,
    cta: "Confirmar turno",
    ctaPending: "Reservando…",
    totalLabel: "Valor del turno",
    totalCents,
    showTotal: totalCents > 0,
    note:
      p && !args.choice
        ? "Podés pagar ahora con Mercado Pago o en el consultorio."
        : !p && args.withoutOnlinePayment
          ? "Este turno se reserva sin pago online: lo pagás en el consultorio."
          : "Lo pagás en el consultorio.",
    split: null,
  };
}

/**
 * CF3 (D-CF3-5): copy del bloque de cobertura del resumen. Con el WhatsApp del profesional disponible (opt-in), lo
 * nombra; si no (sin opt-in, `getInsuredContact` → `none`/`rate_limited`, o sin nombre), el consultorio.
 */
export function insuredCoverageText(practitionerName: string | null, contactAvailable: boolean): string {
  return contactAvailable && practitionerName
    ? `El valor depende de tu cobertura. Consultá con ${practitionerName} si tiene convenio con tu obra social y cuánto te cubre.`
    : "Consultá tu cobertura con el consultorio.";
}

/**
 * CF3 ZF2: el mismo texto, pero sabiendo si `getInsuredContact` ya respondió que no (`none` / `rate_limited` / error).
 * En ese caso el bloque cae al teléfono del consultorio y el texto no puede seguir diciendo «Consultá con {Nombre}»:
 * prometería un contacto que no está.
 */
export function insuredCoverageTextAfterContact(
  practitionerName: string | null,
  contactAvailable: boolean,
  contactFailed: boolean
): string {
  return insuredCoverageText(practitionerName, contactAvailable && !contactFailed);
}

/** CF3 (D-CF3-5): ¿ofrecer el WhatsApp del profesional a un paciente con obra social? Solo con un profesional ya
 *  elegido o resuelto (en «cualquier profesional» antes del horario, nunca) y `true` explícito del server. */
export function insuredContactAvailableFor(clinic: PublicClinic, practitionerId: string | null): boolean {
  if (!practitionerId) return false;
  const map = clinic.insuredContactAvailable;
  return !!map && Object.prototype.hasOwnProperty.call(map, practitionerId) && map[practitionerId] === true;
}

/**
 * CF3 (D-CF3-1/3/4): precio del paso de servicio. Con `particularQuotes`: la cotización de un particular con ESE
 * profesional; null con «cualquier profesional» (D-CF3-4: aparece en el resumen, cuando ya se sabe con quién es) o si el
 * server no la mandó (precio oculto, D-CF3-3). Sin el mapa (payload viejo): `priceCents` del servicio, como antes
 * (también en «cualquiera»). El wizard lo pinta si es > 0, igual que hoy.
 */
export function particularQuoteFor(clinic: PublicClinic, practitionerId: string | null, serviceId: string): number | null {
  if (!clinic.particularQuotes) return clinic.services.find((s) => s.id === serviceId)?.priceCents ?? null;
  if (!practitionerId) return null;
  return knownParticularQuote(clinic, practitionerId, serviceId) ?? null;
}

/**
 * CF3: lo que `checkoutCopyFor` necesita del precio para el resumen (`{ ...checkoutPricingFor(...) }`).
 *   - Payload viejo (sin `particularQuotes`): `priceCents` del servicio, sin variante insured (conducta de antes).
 *   - Declaró obra social: sin precio (decisión 1 de Martin: el turnero no lo muestra) + `insured`.
 *   - Particular: la cotización del profesional (null si está oculta).
 */
export function checkoutPricingFor(
  clinic: PublicClinic,
  practitionerId: string | null,
  serviceId: string | null,
  coverage: WizardCoverage | undefined
): { priceCents: number | null; insured?: { contactAvailable: boolean; practitionerName: string | null } } {
  if (!clinic.particularQuotes) {
    return { priceCents: (serviceId && clinic.services.find((s) => s.id === serviceId)?.priceCents) || 0 };
  }
  if (declaresObraSocial(clinic, coverage)) {
    const practitionerName = clinic.practitioners.find((p) => p.id === practitionerId)?.name ?? null;
    return { priceCents: null, insured: { contactAvailable: insuredContactAvailableFor(clinic, practitionerId), practitionerName } };
  }
  return { priceCents: practitionerId && serviceId ? knownParticularQuote(clinic, practitionerId, serviceId) ?? null : null };
}

/**
 * PEND-a: lo que el wizard le pasa a `amountDiffers`. null = no prometió cobro (sin cobro u OPTIONAL «en el
 * consultorio»); `"coverage"` = prometió cobro sin número (obra social, o precio oculto de CF3): el interstitial va
 * siempre.
 */
export function quotedForInterstitial(payment: WizardOnlinePayment | null, online: boolean): number | "coverage" | null {
  if (!online || !payment) return null;
  return payment.coverageDependent || payment.amountHidden ? "coverage" : payment.quote.amountCents;
}

/**
 * TP-UI-D6: el server cobró otro monto que el cotizado (copago de la obra social del paciente, o particular por
 * TP-D22) → antes de ir a Mercado Pago se muestra el monto real. Sin cotización (no esperábamos cobro) también.
 *
 * TP-ZF2 (hallazgo A1 de T5-Z): el wizard cotiza con el PRECIO del servicio, pero el server cobra sobre el copago
 * resuelto (lib/copago.ts); con Particular u obra social en $ 0 `decideOnlineCharge` no cobra y responde `reserved`.
 * Antes el wizard iba directo a `/ok` después de prometer «Pagar $ 5.000» en el botón: ahora, si hubo cotización y el
 * server no cobró, también hay interstitial (el wizard lo muestra como «Tu turno quedó reservado»). Un `checkout` sin
 * monto no debería pasar y no se trata como diferencia (mostraría «$ 0» antes de Mercado Pago).
 */
export function amountDiffers(
  r: { next: "checkout" | "reserved"; amountCents: number | null },
  quotedCents: number | "coverage" | null
): boolean {
  if (r.next !== "checkout") return quotedCents != null;
  // PEND-a: con obra social el wizard no mostró número: el monto real se muestra siempre antes de Mercado Pago.
  if (quotedCents === "coverage") return r.amountCents != null;
  return r.amountCents != null && r.amountCents !== quotedCents;
}

/**
 * Adónde va el navegador después de `submitPublicBooking`. Manda `next` (la decisión es del server, que puede degradar
 * a reservado si la preferencia de MP falla): `reserved` → la pantalla de resultado, aunque viniera un `initPoint`;
 * `checkout` → Mercado Pago. Un `checkout` sin `initPoint` no debería pasar: cae a `/pending`, cuyo poller muestra el
 * estado real en vez de dejar al paciente con el botón trabado.
 */
export function destinationAfterSubmit(r: {
  bookingId: string;
  next: "checkout" | "reserved";
  initPoint: string | null;
}): string {
  const id = encodeURIComponent(r.bookingId);
  if (r.next === "reserved") return `/booking/${id}/ok`;
  return r.initPoint ?? `/booking/${id}/pending`;
}

// ─── Ventana de 5 días hábiles (TP-1) ──────────────────────────────────

/**
 * Navegación de la ventana del paso «Fecha y hora». `from` es lo que se le pide a `listPublicSlotWindow` (el server
 * arranca en el primer día hábil desde ahí); `history` es la pila de «‹ Anteriores»: la ventana no se puede calcular
 * hacia atrás sin otra búsqueda (los días hábiles dependen de franjas, excepciones y bloqueos), así que se vuelve a
 * arranques ya vistos.
 */
export type WindowNav = { from: string; history: string[] };

export function initialWindowNav(today: string): WindowNav {
  return { from: today, history: [] };
}

/** Deshabilitado en hoy: no hay turnos antes. */
export function canGoPrevWindow(nav: WindowNav, today: string): boolean {
  return nav.from > today;
}

/**
 * «Siguientes ›». Se apila el primer día MOSTRADO, no el `from` pedido: si el server salteó una semana completa
 * (`skippedFrom`), volver a pedir desde el `from` viejo la saltearía otra vez y «Anteriores» quedaría clavado.
 */
export function nextWindow(nav: WindowNav, window: PublicSlotWindow): WindowNav {
  if (!window.nextFrom) return nav;
  const shown = window.days[0]?.date ?? nav.from;
  return { from: window.nextFrom, history: [...nav.history, shown] };
}

/** «‹ Anteriores»: desapila; sin pila (llegó por fecha o por el primer turno), vuelve a hoy. */
export function prevWindow(nav: WindowNav, today: string): WindowNav {
  if (!canGoPrevWindow(nav, today)) return nav;
  if (nav.history.length === 0) return initialWindowNav(today);
  return { from: nav.history[nav.history.length - 1], history: nav.history.slice(0, -1) };
}

/**
 * Ventana posicionada en `date` (piso en hoy) con hoy en el fondo de la pila: «Anteriores» siempre lleva a algo
 * anterior. La usan «Ir a una fecha», el primer turno de «cualquier profesional» y «Ver más horarios de X».
 */
export function windowNavAt(date: string, today: string, earlier: string[] = []): WindowNav {
  if (date <= today) return initialWindowNav(today);
  const history = [today, ...earlier.filter((h) => h > today && h < date)];
  return { from: date, history: history.filter((h, i) => history.indexOf(h) === i) };
}

/** «Ir a una fecha». Basura (el input se puede tipear) = no se mueve; pasada = hoy. Conserva los arranques previos. */
export function jumpToDate(nav: WindowNav, date: string, today: string): WindowNav {
  if (!isDayKey(date)) return nav;
  return windowNavAt(date, today, nav.history);
}

/** El primer horario libre de la ventana (los días «Completo» no tienen slots). */
export function firstAvailable(window: PublicSlotWindow): { date: string; slot: PublicSlot } | null {
  for (const d of window.days) {
    const sl = d.slots.find((x) => x.available);
    if (sl) return { date: d.date, slot: sl };
  }
  return null;
}

/** El horario elegido sigue en la ventana recién cargada (con su sede) o se suelta. */
export function keepSelectionInWindow(window: PublicSlotWindow, slotISO: string | null): PublicSlot | null {
  if (!slotISO) return null;
  for (const d of window.days) {
    const sl = d.slots.find((x) => x.iso === slotISO && x.available);
    if (sl) return sl;
  }
  return null;
}

/**
 * Sin libres en 6 semanas la action devuelve la PRIMERA tanda toda «Completo» (`skippedFrom` null, `nextFrom`
 * normal), no una ventana vacía: si todos los días están completos y no hubo salto, no queda nada en el horizonte.
 * Una ventana vacía (payload defensivo) cuenta igual.
 */
export function windowHasNoFreeSlots(window: PublicSlotWindow): boolean {
  if (window.skippedFrom) return false;
  return window.days.every((d) => d.status === "full" || !d.slots.some((x) => x.available));
}

/**
 * «Buscar más adelante» con la ventana sin libres: 6 semanas (el horizonte de la búsqueda) después del `from`.
 * null pasado el tope de 90 días del server: más allá no hay nada que buscar.
 */
export function laterFrom(nav: WindowNav, window: PublicSlotWindow, today: string): string | null {
  // `nextFrom` de una tanda toda «Completo» cae DENTRO de las 6 semanas ya buscadas (sería repetir la búsqueda): se
  // salta al horizonte, salvo que el server ya indique algo más lejos.
  const horizon = addDays(nav.from, 42);
  const cand = window.nextFrom && window.nextFrom > horizon ? window.nextFrom : horizon;
  return cand <= addDays(today, 90) ? cand : null;
}

// Nombres a mano (no `Intl`): las claves ya son días de calendario AR y así el texto es idéntico en cualquier huso y
// en cualquier ICU (es-AR abrevia «lun.» con punto en unos runtimes y sin punto en otros).
const DOW_LONG = ["domingo", "lunes", "martes", "miércoles", "jueves", "viernes", "sábado"];
const DOW_SHORT = ["dom", "lun", "mar", "mié", "jue", "vie", "sáb"];
const MONTHS = [
  "enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre",
  "diciembre",
];
const MONTHS_SHORT = ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"];

function parts(dayKey: string) {
  return { dow: dowOfDayKey(dayKey), day: Number(dayKey.slice(8, 10)), month: Number(dayKey.slice(5, 7)) - 1 };
}
const cap = (t: string) => t.charAt(0).toUpperCase() + t.slice(1);

/** «jueves 22». */
export function dayLabel(dayKey: string): string {
  const p = parts(dayKey);
  return `${DOW_LONG[p.dow]} ${p.day}`;
}

/** «lun 19 al vie 23 de octubre»; con cambio de mes, los dos meses; un solo día, «lun 19 de octubre». */
export function windowRangeLabel(dates: string[]): string {
  if (dates.length === 0) return "";
  const a = parts(dates[0]);
  const b = parts(dates[dates.length - 1]);
  const head = `${DOW_SHORT[a.dow]} ${a.day}`;
  if (dates.length === 1) return `${head} de ${MONTHS[a.month]}`;
  const tail = `${DOW_SHORT[b.dow]} ${b.day} de ${MONTHS[b.month]}`;
  return a.month === b.month ? `${head} al ${tail}` : `${head} de ${MONTHS[a.month]} al ${tail}`;
}

/** h3 de cada día: «Lunes 19 de oct · 8 horarios» o «… · Completo». */
export function dayHeading(day: PublicWindowDay): string {
  const p = parts(day.date);
  const base = `${cap(DOW_LONG[p.dow])} ${p.day} de ${MONTHS_SHORT[p.month]}`;
  const n = day.slots.filter((x) => x.available).length;
  if (day.status === "full" || n === 0) return `${base} · Completo`;
  return `${base} · ${n} ${n === 1 ? "horario" : "horarios"}`;
}

/** Nombre accesible del botón: la hora sola («09:00») no dice de qué día es al recorrer con lector. */
export function slotAccessibleName(dayKey: string, time: string, locationName?: string | null): string {
  const p = parts(dayKey);
  const base = `${cap(DOW_LONG[p.dow])} ${p.day} de ${MONTHS[p.month]} a las ${time}`;
  return locationName ? `${base}, en ${locationName}` : base;
}

/**
 * Aviso arriba de la ventana. Salto del server (los 5 hábiles completos) gana; si no, «Ir a una fecha» a un día que
 * no es hábil. Navegar con los botones no avisa: ahí no se pidió un día puntual.
 */
export function windowNotice(args: { requestedFrom: string; jumped: boolean; window: PublicSlotWindow }): string | null {
  const first = args.window.days[0]?.date;
  if (!first) return null;
  // `skippedFrom` es el `from` PEDIDO (contrato de TP-1s), no el primer hábil salteado: el aviso nombra el día anterior
  // al primero mostrado («hasta el domingo 25»), que es lo que el paciente puede comprobar.
  if (args.window.skippedFrom) {
    return `No había turnos libres hasta el ${dayLabel(addDays(first, -1))}; te mostramos desde el ${dayLabel(first)}.`;
  }
  if (args.jumped && first > args.requestedFrom) {
    // CF-U5: con anticipación larga los días dentro de ella no son hábiles para el turnero y el server los saltea en
    // silencio (`skippedFrom` queda null). «El jueves 22 no tiene horarios» haría creer que ese día no atiende; se
    // nombra la causa probable. Sin `now` acá no se distingue de un domingo intermedio: el copy no afirma el día.
    // CF-ZF4 (B20): con minLead > 60' el paso ya muestra «Los turnos online se piden con al menos …» (CF-D9, mismo
    // umbral): repetir «por la anticipación del consultorio» decía lo mismo dos veces, una arriba de la otra.
    if (args.window.minLeadMinutes != null && args.window.minLeadMinutes > 60) {
      return `Te mostramos desde el ${dayLabel(first)}.`;
    }
    return `El ${dayLabel(args.requestedFrom)} no tiene horarios. Te mostramos los siguientes.`;
  }
  return null;
}

/**
 * CF-FORM (§28, decisión 5 de Martin): el «diagnóstico» obligatorio del turnero depende de la vertical del consultorio.
 * Kinesiología → `title` («Diagnóstico»); General → `notes` («Motivo de consulta»): en General la UI no muestra el
 * diagnóstico (EV1-C2) y el motivo es su campo equivalente. Sin vertical (un `PublicClinic` viejo) = Kinesiología, el
 * mismo fallback que el copy del wizard (`isGeneral = vertical === "GENERAL"`).
 *
 * No va en `PatientHCSchema` porque la vertical no viaja en el request: el server la lee de la fila del consultorio
 * (un cliente armado a mano no puede elegir qué campo le exigen) y el wizard la tiene en `clinic.vertical`. Pura y
 * compartida por los dos lados, así el botón «Confirmar» y el submit no divergen. Vive ACÁ y no en
 * `public-booking-types.ts` porque ese módulo value-importa zod: importarlo por valor desde el wizard sumaría zod al
 * first load del turnero (techo de 115 kB gz, §25.11).
 */
export const TURNERO_REASON_FIELD = {
  KINESIOLOGY: { field: "title", label: "Diagnóstico", missing: "Completá el diagnóstico." },
  GENERAL: { field: "notes", label: "Motivo de consulta", missing: "Completá el motivo de consulta." },
} as const satisfies Record<TenantVertical, { field: "title" | "notes"; label: string; missing: string }>;

export function turneroReasonField(vertical: TenantVertical | null | undefined) {
  return TURNERO_REASON_FIELD[vertical === "GENERAL" ? "GENERAL" : "KINESIOLOGY"];
}

/** El campo obligatorio de la vertical que falta (`{ title: [...] }` / `{ notes: [...] }`), o null si está. */
export function missingTurneroReason(
  patient: { title?: string | null; notes?: string | null },
  vertical: TenantVertical | null | undefined
): { error: string; fieldErrors: Record<string, string[]> } | null {
  const r = turneroReasonField(vertical);
  if ((patient[r.field] ?? "").trim() !== "") return null;
  return { error: r.missing, fieldErrors: { [r.field]: [r.missing] } };
}

/** PP (CLAIM-TRN): el error de «Tus datos» sin teléfono ni email (mismo texto en el wizard y en el submit). */
export const TURNERO_CONTACT_MISSING = "Dejanos un teléfono o un email.";

/**
 * PP (§33, CLAIM-TRN; R7): ¿el contacto alcanza? La MISMA regla que `PatientHCSchema` en el server: al menos uno de los
 * dos, y el que viene tiene que tener forma (email con «@», teléfono de 6 o más caracteres). Vacío = no lo dio.
 */
export function isTurneroContactComplete(hc: { email: string; phone: string }): boolean {
  const email = hc.email.trim();
  const phone = hc.phone.trim();
  const emailOk = email === "" || email.includes("@");
  const phoneOk = phone === "" || phone.length >= 6;
  return emailOk && phoneOk && (email !== "" || phone !== "");
}

/** Lo que mira `isTurneroHcComplete` del formulario «Tus datos» (subconjunto de `PatientHC` del wizard). */
export type TurneroHcRequired = {
  firstName: string;
  lastName: string;
  email: string;
  phone: string;
  documentId: string;
  dateOfBirth: string;
  title: string;
  notes: string;
};

/**
 * CF-FORM (§28, decisión 5 de Martin): ¿se puede confirmar «Tus datos»? Obligatorios: nombre, apellido, email, teléfono,
 * DNI y el «diagnóstico» de la vertical (`turneroReasonField`: Kinesiología → `title`, General → `notes`), la MISMA
 * regla que aplica el submit con la vertical del server. La fecha de nacimiento es opcional: vacía pasa, y si la
 * cargaron tiene que ser una fecha completa del `<input type="date">` (`YYYY-MM-DD`; el rango 1900..hoy lo valida el
 * server, como antes). Antes la fecha era obligatoria y el diagnóstico no.
 */
export function isTurneroHcComplete(
  hc: TurneroHcRequired,
  vertical: TenantVertical | null | undefined,
  // PP (CLAIM-TRN): `either` = teléfono O email (`isTurneroContactComplete`, lo que acepta el server desde PP). El
  // default `both` es el formulario de CF-FORM que sigue en pantalla hasta que UI-TRN-BR (W3) cambie «Tus datos» y
  // pase `{ contact: "either" }`: el server ya acepta los dos casos, así que el wizard viejo nunca manda algo inválido.
  opts: { contact?: "both" | "either" } = {},
): boolean {
  const dob = hc.dateOfBirth.trim();
  const contactOk =
    opts.contact === "either" ? isTurneroContactComplete(hc) : hc.email.includes("@") && hc.phone.trim().length >= 6;
  return (
    hc.firstName.trim().length > 0 &&
    hc.lastName.trim().length > 0 &&
    contactOk &&
    hc.documentId.trim().length >= 4 &&
    (dob === "" || /^\d{4}-\d{2}-\d{2}$/.test(dob)) &&
    hc[turneroReasonField(vertical).field].trim().length > 0
  );
}
