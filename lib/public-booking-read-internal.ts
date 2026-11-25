/**
 * Lecturas públicas del turnero (sin Actor): `getPublicClinic` (datos del wizard, la sede y el directorio) y
 * `getPublicBookingStatus` (páginas de resultado y el poller `/api/booking/:id/status`).
 *
 * CF4 PUB (M6): vivían en `lib/public-booking.ts`, que es `"use server"`: todo export async de ese archivo es un
 * endpoint RPC que un extraño puede invocar con el action id, sin pasar por la página, el rate limit de la ruta ni el
 * gate que ella aplica. Ninguna de las dos la llama un client component (solo server components, route handlers y
 * otros módulos internos), así que no tenían por qué ser actions. Acá con `import "server-only"`: no son RPC y un
 * import desde el cliente rompe el build. `[CF4-PUB3]` (unit) fija que ningún `"use server"` las vuelva a exportar.
 *
 * El código se movió tal cual; los únicos cambios son los de M1 en `getPublicBookingStatus` (ver su comentario).
 *
 * Ciclo de imports: este módulo usa helpers de `public-booking-internal.ts` (switch, nota de particular, WhatsApp) y
 * aquel llama `getPublicClinic` desde `loadPublicBookingPage`. Para que el grafo estático quede acíclico, aquel lo trae
 * con `await import()` adentro de la función. Ninguno de los dos usa bindings importados al cargar el módulo.
 */
import "server-only";
import { headers } from "next/headers";
import { z } from "zod";
import type { Prisma } from "@prisma/client";
// No-Actor surface (anonymous turnero) → service channel (BYPASSRLS). See lib/db.ts#prismaService.
import { prismaService as prisma } from "@/lib/db";
import { publicOnlineChargeView, publicStatusAmountCents } from "@/lib/public-booking-payment";
import { chargeFlagsOf } from "@/lib/online-charges-view";
import { loadPublicOnlinePayment, resolvePublicCopagoCents } from "@/lib/public-booking-charge-internal";
import { loadEffectiveBookingPoliciesInTx, loadEffectiveBookingPolicyInTx } from "@/lib/booking-policy-internal";
import { bookingPolicyNotice } from "@/lib/booking-policy-logic";
import type { BookingPolicySet, EffectiveBookingPolicy } from "@/lib/booking-policy-types";
import { absenceFeeAmountCents } from "@/lib/absence-fee-logic";
import { quoteOnlineCharge } from "@/lib/online-charge-logic";
import { isPublicReservation } from "@/lib/booking-capacity";
import { getParticularCopagoCents, getPractitionerPriceCentsInTx } from "@/lib/billing-internal";
import { particularQuoteCents } from "@/lib/copago";
import { rateLimit } from "@/lib/rate-limit";
import { clientIp } from "@/lib/client-ip";
import { acceptsInsurer, eligiblePractitioners, resolvePractitionerService } from "@/lib/availability";
import { buildPublicPricing, insuredContactEligible, publicClinicPhone } from "@/lib/public-insured-contact";
import {
  PUBLIC_BOOKING_SWITCH_SELECT,
  PUBLIC_PARTICULAR_CHARGE_NOTE,
  isPublicTurneroOpen,
  turneroWhatsAppFlags,
} from "@/lib/public-booking-internal";
import { bookablePractitionerWhere } from "@/lib/practitioner-scope";
import { publicPractitionerName } from "@/lib/display-name";
import { publicProPhotoUrlFor } from "@/lib/user-photo-logic";
import { isSiteSlugShape, siteLogoUrl } from "@/lib/clinic-site-logic";
import { RESERVED_SLUGS } from "@/lib/onboarding-logic";
import { publicOpeningRanges, summarizeOpeningHours } from "@/lib/opening-hours-summary";
import type { PublicBookingPolicyNotice, PublicBookingStatus, PublicClinic } from "@/lib/public-booking-types";

function callerIp(): string {
  const h = headers();
  return clientIp(h);
}

// ──────────────────────────────────────────────────────────────────────
// Public reads
// ──────────────────────────────────────────────────────────────────────

/**
 * Profesionales que el público puede ver/reservar: membresía ACEPTADA (mismo
 * criterio que `listPractitioners` y el loader). Antes `getPublicClinic`
 * listaba toda fila Practitioner, incluso la de un miembro dado de baja
 * (`removeMember` deja la fila por historial) y se le podía reservar.
 */
export function publicPractitionerWhere(tenantId: string): Prisma.PractitionerWhereInput {
  // IAM-2e: + rol clínico y sin suspender. La Secretaria y Facturación tienen
  // fila Practitioner (hasta IAM-4) y se les podía reservar desde el turnero.
  // PL-2f (§20.5.12, H-TURN, decisión 20 de Martin): + el switch POR PROFESIONAL
  // (`Practitioner.publicBookingEnabled`, opt-in). El del consultorio ya lo
  // miran los callers (`isPublicTurneroOpen`); este se suma en el MISMO where,
  // así que `getPublicClinic`, `listPublicSlots` (`resolvePublicTarget`) y el
  // submit lo aplican sin sentencias nuevas: un profesional apagado no aparece,
  // no tiene horarios y un submit armado a mano con su id se rechaza antes de
  // escribir (ni ficha ni turno).
  return { ...bookablePractitionerWhere(tenantId, { includeDisabledFilter: true }), publicBookingEnabled: true };
}

/**
 * Datos del wizard público. Desde B3.2 solo lo que se ofrece ONLINE (motor de
 * disponibilidad, `eligiblePractitioners` con `publicOnly`):
 *   • servicios que al menos un profesional tiene habilitados y PUBLIC
 *     (`PractitionerService`; sin fila = default de Configuración);
 *   • profesionales con membresía aceptada que ofrecen al menos uno;
 *   • nuevos opcionales para B5.6: sedes activas, coberturas activas (sin
 *     montos), sedes y coberturas aceptadas por profesional, quién ofrece cada
 *     servicio y con qué duración. Ver `PublicClinic` (public-booking-types).
 */
export async function getPublicClinic(slug: string): Promise<PublicClinic | null> {
  const tenant = await prisma.tenant.findUnique({
    where: { slug },
    select: {
      id: true,
      slug: true,
      name: true,
      legalName: true,
      palette: true,
      // VX2-d1: red de seguridad del horario resumido (profesional sin franjas = horario del consultorio).
      businessHoursStart: true,
      businessHoursEnd: true,
      // CF3 (D-CF3-5): el teléfono PÚBLICO del consultorio (el mismo que muestra la página de turnero cerrado y el
      // directorio) para «Consultá tu cobertura con el consultorio». Columna de la misma lectura.
      phone: true,
      // PP (D-PP-4 / E4, H-TRN-2): el WhatsApp público para «¿Dudas antes de reservar?». Misma lectura: 0 sentencias.
      whatsapp: true,
      // CF3b PH-S (handoff de PH-U2): el logo del consultorio para la insignia sobre la foto del profesional. Columnas
      // de la misma lectura; la clave NO sale de esta función (solo la URL pública con `?v`).
      logoStorageKey: true,
      logoUpdatedAt: true,
      // GA WA2 (W2b, WA2-CONS; D-WA2-10): «avisos por WhatsApp activados por defecto» para pretildar la casilla. Columna
      // de la misma lectura (0 sentencias) y fresca: esta lectura no se cachea, así que apagarlo en Configuración se ve
      // en la próxima visita sin depender de ningún tag.
      waConsentDefault: true,
      ...PUBLIC_BOOKING_SWITCH_SELECT,
    },
  });
  // Turnero apagado (EV0, EV-D2 opt-in) = mismo resultado que un slug que no
  // existe: el wizard no recibe profesionales, servicios ni sedes. La página
  // distingue los dos casos con `getPublicBookingGate` (cerrado ≠ 404).
  if (!tenant || !isPublicTurneroOpen(tenant)) return null;
  const tenantId = tenant.id;

  const [practitioners, services, psRows, insurerRows, ppRows, locations, schedules] = await Promise.all([
    prisma.practitioner.findMany({
      where: publicPractitionerWhere(tenantId),
      // DIR-0: sin `email`; el nombre público nunca cae al email (`publicPractitionerName`).
      // CF3 ZF1 (B2): `select` de lo que se usa (antes `include` de la fila entera). `contactWhatsapp` y el
      // consentimiento SOLO para `insuredContactEligible` (el booleano por profesional): el número no sale de esta
      // función (lo da `getInsuredContact`, con rate limit). Nada de esto se copia al `PublicClinic`.
      select: {
        id: true,
        specialty: true,
        licenseNumber: true,
        yearsExp: true,
        showPublicPrice: true,
        showContactForInsured: true,
        contactWhatsapp: true,
        contactConsentAt: true,
        contactConsentVersion: true,
        // CF3b PH-S (M24): el opt-in de la foto (columna de esta lectura) y la fecha de la foto de la persona en la
        // relación `user`, que ya es su propia sentencia (Prisma 5 sin `relationJoins`): 0 sentencias nuevas. Ni la
        // clave del objeto ni `avatarUrl`: la URL pública se arma con la fecha (`publicProPhotoUrlFor`).
        showPhotoPublic: true,
        user: { select: { fullName: true, photoUpdatedAt: true } },
      },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    }),
    // CF3 ZF4a (B, auditoría de PH-S): `select` de lo que se usa (antes la fila entera: `color`, `practiceId`,
    // `discipline` viajaban a cada visita del turnero sin uso). Lo usan el motor (`eligiblePractitioners` /
    // `resolvePractitionerService`: duración, cupos y dueño), la cotización (`priceCents`) y el DTO (nombre y
    // descripción). Misma sentencia.
    // BC4 (C-ARC4 (c), §A-7): el turnero no ofrece un servicio archivado (filtro en la misma sentencia).
    prisma.service.findMany({
      where: { tenantId, archivedAt: null },
      select: { id: true, name: true, description: true, durationMin: true, maxConcurrent: true, practitionerId: true, priceCents: true },
      orderBy: { name: "asc" },
    }),
    prisma.practitionerService.findMany({
      where: { tenantId },
      select: {
        practitionerId: true,
        serviceId: true,
        enabled: true,
        visibility: true,
        durationMin: true,
        minLeadMinutes: true,
        maxLeadDays: true,
        concurrencyOverride: true,
        maxConcurrent: true,
        // CF3 (M22, D-CF3-1): precio del profesional por servicio. Columna de la MISMA lectura (0 sentencias nuevas).
        priceCents: true,
      },
    }),
    // CF3 (contrato PR-T ↔ PR-P): la fila «Particular» se lee SIEMPRE (antes solo con cobro online), porque la
    // cotización de un particular sin precio propio del profesional cae a ella (`particularQuoteCents`). En vez de una
    // sentencia más, la MISMA lectura de coberturas trae también la Particular inactiva (como `getParticularCopagoCents`,
    // que no mira `active`) y su copago; la lista pública se arma abajo sin montos (C-TP8: nunca copagos de OS).
    prisma.insurer.findMany({
      where: { tenantId, OR: [{ active: true }, { isParticular: true }] },
      select: { id: true, name: true, isParticular: true, active: true, copagoCents: true },
      orderBy: [{ isParticular: "desc" }, { name: "asc" }],
    }),
    prisma.practitionerPayer.findMany({
      where: { tenantId },
      select: { practitionerId: true, insurerId: true, active: true },
    }),
    prisma.location.findMany({
      where: { tenantId, active: true },
      select: {
        id: true,
        name: true,
        address: true,
        addressLine2: true,
        city: true,
        province: true,
        isPrimary: true,
      },
      orderBy: [{ isPrimary: "desc" }, { sortOrder: "asc" }, { name: "asc" }],
    }),
    // VX2-d1: TODAS las franjas (también de sedes inactivas y con cualquier vigencia), como el motor
    // (`availability-loader`): «tiene alguna franja» decide si cae a la red de seguridad. Las sedes del
    // profesional (`locationIds`) siguen saliendo solo de las activas.
    prisma.practitionerSchedule.findMany({
      where: { tenantId },
      select: {
        practitionerId: true,
        locationId: true,
        dow: true,
        startMin: true,
        endMin: true,
        validFrom: true,
        validUntil: true,
        location: { select: { active: true } },
      },
    }),
  ]);

  const insurers = insurerRows.filter((i) => i.active).map(({ id, name, isParticular }) => ({ id, name, isParticular }));
  const particularRow = insurerRows.find((i) => i.isParticular);
  const particularCopagoCents = particularRow ? particularRow.copagoCents : null;
  const pracIds = practitioners.map((p) => p.id);
  const serviceInfos = services.map((s) => ({
    id: s.id,
    durationMin: s.durationMin,
    maxConcurrent: s.maxConcurrent,
    practitionerId: s.practitionerId,
  }));

  const offered = services
    .map((s, i) => {
      const offeredBy = eligiblePractitioners({
        practitionerIds: pracIds,
        serviceId: s.id,
        practitionerServices: psRows,
        services: serviceInfos,
        publicOnly: true,
      });
      const durationByPractitioner: Record<string, number> = {};
      for (const pid of offeredBy) {
        const rule = psRows.find((r) => r.practitionerId === pid && r.serviceId === s.id);
        durationByPractitioner[pid] = resolvePractitionerService(rule, serviceInfos[i], pid).durationMin;
      }
      return { s, offeredBy, durationByPractitioner };
    })
    .filter((o) => o.offeredBy.length > 0);

  const offering = new Set(offered.flatMap((o) => o.offeredBy));
  const offeringIds = pracIds.filter((id) => offering.has(id));
  // BC3 (C-AUS1/C-AUS10, E15: +1 sentencia declarada): la política EFECTIVA del consultorio y de cada profesional que se
  // ofrece, en UNA sentencia y SIEMPRE (el aviso de plazos y multa no depende de Mercado Pago). Con ella, T5 (C-TP8):
  // cobro online con la cuenta del vendedor; con `MP_CONNECT_MODE=off` o ninguna seña efectiva no lee más.
  // WA-S8: la casilla de WhatsApp, en paralelo; con `WHATSAPP_MODE=off` no lee nada (y con la cuenta cacheada, nada
  // en caliente). GA WA2 (WA2-CONS): por profesional (el remitente de un turno de cada uno, C-WA2-1) y con el default
  // del consultorio, en UNA lectura de cuentas.
  const [{ policySet, policyPayment }, waFlags] = await Promise.all([
    (async () => {
      const policySet = await loadEffectiveBookingPoliciesInTx(prisma, tenantId, offeringIds);
      return { policySet, policyPayment: await loadPublicOnlinePayment(tenantId, offeringIds, policySet) };
    })(),
    turneroWhatsAppFlags(tenantId, offeringIds, tenant.waConsentDefault),
  ]);
  // CF3 (D-CF3-1/3): qué números de plata salen (`buildPublicPricing`, puro y testeado): la cotización de un particular
  // por profesional SOLO de los que muestran su precio, y los números del consultorio (precio del servicio, copago de
  // Particular) solo si no pueden ser el precio de alguien que lo ocultó. Todo sale de lecturas que ya estaban.
  const offeringPractitioners = practitioners.filter((p) => offering.has(p.id));
  const pricing = buildPublicPricing({
    services: offered.map(({ s, offeredBy }) => ({ id: s.id, priceCents: s.priceCents, offeredBy })),
    practitioners: offeringPractitioners.map((p) => ({ id: p.id, showPublicPrice: p.showPublicPrice })),
    practitionerPrices: psRows,
    particularCopagoCents,
  });
  // CF3 (D-CF3-5): solo el booleano por profesional (clave solo si es true); el número lo trae `getInsuredContact`.
  const insuredContactAvailable: Record<string, boolean> = {};
  for (const p of offeringPractitioners) if (insuredContactEligible(p)) insuredContactAvailable[p.id] = true;
  // PEND-a (enmienda C-TP8): el copago de Particular, para que el wizard cotice lo que el server cobra a un paciente sin
  // obra social (hallazgo «particular-en-cero-cotiza» de T5-Z). Antes era una lectura serial solo con cobro; CF3: sale
  // de la lectura de coberturas (arriba, misma fila que `getParticularCopagoCents`: aunque esté inactiva). El wizard
  // nuevo cotiza con `particularQuotes` y este queda de fallback; null si es el precio de un profesional oculto.
  const onlinePayment = policyPayment && {
    ...policyPayment,
    particularCopagoCents: pricing.particularCopagoPublic ? particularCopagoCents : null,
  };
  // BC3 (C-AUS10): el aviso de cada profesional, armado acá (copy único) para que el wizard no cargue la lógica.
  const bookingPolicies = publicBookingPolicies(policySet, offeringIds, {
    charging: new Set(onlinePayment?.practitionerIds ?? []),
    particularQuotes: pricing.particularQuotes,
  });
  const primary = locations.find((l) => l.isPrimary) ?? null;
  const locationOrder = locations.map((l) => l.id);
  // VX2-d1: el nav del turnero decía «lun-sáb 8 a 19hs» fijo. Ahora sale de las franjas de los profesionales
  // que el turnero ofrece (null = no se muestra). Reloj: hoy AR adentro de `summarizeOpeningHours`.
  const openingSummary = summarizeOpeningHours(
    publicOpeningRanges({
      practitionerIds: pracIds.filter((id) => offering.has(id)),
      rows: schedules.map((r) => ({ ...r, locationActive: r.location.active })),
      tenant,
    }),
    new Date()
  );

  return {
    slug: tenant.slug,
    name: tenant.name,
    legalName: tenant.legalName,
    palette: tenant.palette,
    // EV1-C2: ya viene en PUBLIC_BOOKING_SWITCH_SELECT; el wizard la usa para el copy.
    vertical: tenant.vertical,
    openingSummary,
    practitioners: practitioners
      .filter((p) => offering.has(p.id))
      .map((p) => {
        const own = new Set(
          schedules.filter((r) => r.practitionerId === p.id && r.location.active).map((r) => r.locationId)
        );
        // Sin franjas = red de seguridad del motor (horario del tenant en la principal).
        const locationIds = own.size > 0 ? locationOrder.filter((id) => own.has(id)) : primary ? [primary.id] : [];
        return {
          id: p.id,
          name: publicPractitionerName(p.user.fullName),
          specialty: p.specialty,
          licenseNumber: p.licenseNumber,
          yearsExp: p.yearsExp,
          locationIds,
          acceptedInsurerIds: insurers
            .filter((ins) => ins.isParticular || acceptsInsurer(ppRows, p.id, ins.id))
            .map((ins) => ins.id),
          // CF3b PH-S: solo con opt-in Y foto (la ruta pública vuelve a chequear todo antes de servir los bytes).
          photoUrl: publicProPhotoUrlFor({ id: p.id, showPhotoPublic: p.showPhotoPublic, photoUpdatedAt: p.user.photoUpdatedAt }),
        };
      }),
    services: offered.map(({ s, offeredBy, durationByPractitioner }) => ({
      id: s.id,
      name: s.name,
      description: s.description,
      durationMin: offeredBy.length === 1 ? durationByPractitioner[offeredBy[0]] : s.durationMin,
      // CF3 (D-CF3-3): 0 si solo lo ofrecen profesionales con el precio oculto o si es el precio de alguno de ellos.
      priceCents: pricing.servicePriceCents[s.id] ?? 0,
      // Compat con el filtro del wizard actual (ver `PublicClinic.services`).
      practitionerId: offeredBy.length === 1 ? offeredBy[0] : null,
      practitionerIds: offeredBy,
      durationByPractitioner,
    })),
    locations,
    insurers,
    // Solo el copy del wizard (cotiza con `quoteOnlineCharge` sobre `particularCopagoCents`); cada submit lo decide
    // `decideOnlineCharge` con el copago real.
    onlinePayment,
    bookingPolicies,
    whatsappNotices: waFlags.whatsappNotices,
    whatsappNoticesByPractitioner: waFlags.whatsappNoticesByPractitioner,
    whatsappConsentDefault: waFlags.whatsappConsentDefault,
    particularQuotes: pricing.particularQuotes,
    insuredContactAvailable,
    clinicPhone: publicClinicPhone(tenant.phone),
    clinicWhatsapp: publicClinicPhone(tenant.whatsapp),
    // CF3b PH-S: `/<slug>/logo?v=<ms>`; esa ruta sirve con la sede publicada O el turnero abierto (acá siempre lo está),
    // con la misma regla de slug (forma de la sede, no reservado). Si no, null: la ruta daría 404.
    logoUrl:
      isSiteSlugShape(tenant.slug) && !RESERVED_SLUGS.has(tenant.slug)
        ? siteLogoUrl(tenant.slug, tenant.logoStorageKey, tenant.logoUpdatedAt)
        : null,
  };
}

/**
 * BC3 (C-AUS10, §H-8): el aviso de la política de un profesional para el paciente. La seña solo se nombra si ese
 * profesional cobra online de verdad (`charging`): con Mercado Pago apagado o sin cuenta usable no hay seña que perder.
 * `feeQuoteCents` = la multa en % en pesos sobre la cotización de un particular (`absenceFeeAmountCents` de AUS-K, la
 * ÚNICA cuenta del monto); sin cotización (precio oculto) queda «X % del precio de la sesión».
 */
function policyNoticeLines(eff: EffectiveBookingPolicy, charging: boolean, feeQuoteCents?: number | null): string[] {
  const shown = charging ? eff : { ...eff, deposit: { ...eff.deposit, mode: "OFF" as const } };
  return bookingPolicyNotice(shown, { feeQuoteCents }).lines;
}

/**
 * `PublicClinic.bookingPolicies` (C-AUS10): `lines` por profesional y, con el precio público, las líneas por servicio
 * (`byService`, solo si cambian algo): con la multa en %, el cargo en pesos; y (ZB-3) sin la seña cuando a un particular
 * ESE servicio no se le cobraría online (precio $0, o una seña que da < $1: el wizard dice «se reserva sin pago online»,
 * `reservesWithoutOnlinePayment` con la misma cotización, `quoteOnlineCharge` = la regla que copia `quoteTurnero`).
 * Con el precio oculto (sin clave en `particularQuotes`) la seña queda: el server puede cobrar igual. Puro sobre lo ya
 * leído (0 sentencias).
 */
function publicBookingPolicies(
  set: BookingPolicySet | null,
  practitionerIds: readonly string[],
  o: { charging: ReadonlySet<string>; particularQuotes: Record<string, Record<string, number>> }
): Record<string, PublicBookingPolicyNotice> {
  const out: Record<string, PublicBookingPolicyNotice> = {};
  if (!set) return out;
  for (const id of practitionerIds) {
    const eff = set.byPractitioner.get(id);
    if (!eff) continue;
    const charging = o.charging.has(id);
    const notice: PublicBookingPolicyNotice = { lines: policyNoticeLines(eff, charging) };
    const fee = eff.absenceFee;
    const quotes = Object.prototype.hasOwnProperty.call(o.particularQuotes, id) ? o.particularQuotes[id] : undefined;
    const percentFee = fee && fee.amountKind === "PERCENT" ? fee : null;
    if (quotes && (percentFee || charging)) {
      const byService: Record<string, string[]> = {};
      for (const [serviceId, quote] of Object.entries(quotes)) {
        const svcCharging = charging && quoteOnlineCharge({ policy: eff.deposit, servicePriceCents: quote }) != null;
        const lines = policyNoticeLines(eff, svcCharging, percentFee ? absenceFeeAmountCents(percentFee, quote) : undefined);
        if (lines.join("\n") !== notice.lines.join("\n")) byService[serviceId] = lines;
      }
      if (Object.keys(byService).length > 0) notice.byService = byService;
    }
    out[id] = notice;
  }
  return out;
}

// ──────────────────────────────────────────────────────────────────────
// Public status polling
// ──────────────────────────────────────────────────────────────────────

/**
 * CF4 PUB (M1): forma del id de un turno. Los ids son cuid (v1 = 25 caracteres, minúsculas y dígitos; un cuid2 también
 * entra en 20..40). Lo que no tiene esa forma (`../x`, un string de 200 caracteres, un UUID con guiones) no puede ser
 * un turno: null ANTES del rate limit y de la query (0 sentencias, no gasta cupo del IP).
 */
const PublicBookingIdSchema = z.string().regex(/^[a-z0-9]{20,40}$/);

function initials(...parts: (string | null | undefined)[]): string {
  return parts
    .filter(Boolean)
    .map((s) => s!.trim()[0]?.toUpperCase() ?? "")
    .join("");
}

/**
 * Estado público de un turno del turnero (página de resultado y poller). NO se gatea por el switch del turnero: son
 * turnos ya reservados y el regreso de Mercado Pago tiene que mostrarse aunque lo hayan apagado después.
 *
 * CF4 PUB (M1): solo responde por reservas del TURNERO (`isPublicReservation`: clave `pub:` + ficha). Antes cualquier
 * id de turno, también uno cargado por el staff, devolvía iniciales, servicio, profesional y horario. Un turno del
 * staff responde null, igual que un id que no existe (404 indistinguible). Sin token firmado en la URL (D-CF4-9): el id
 * es un cuid, viaja en los `back_urls` de MP y en el historial del paciente, y un token rompería las preferencias en
 * vuelo al deploy.
 *
 * BC3 (C-AUS10, AUS-TRN): con `{ policyNotice: true }` (la página de confirmación, NO el poller) suma el aviso de la
 * política del profesional del turno (+1 sentencia, `loadEffectiveBookingPolicyInTx`). null para un turno de plan
 * (C-AUS4: se avisa, no se cancela desde la app) o ya cerrado.
 */
export async function getPublicBookingStatus(
  id: string,
  opts: { policyNotice?: boolean } = {}
): Promise<PublicBookingStatus | null> {
  if (!PublicBookingIdSchema.safeParse(id).success) return null;
  // Rate-limit status polling — the success page already polls every 3s,
  // attacker scrape attempts should be cheap to reject.
  const rl = await rateLimit(`pub:status:${callerIp()}`, {
    limit: 120,
    windowMs: 60_000,
  });
  if (!rl.ok) return null;

  const b = await prisma.booking.findUnique({
    where: { id },
    select: {
      id: true,
      // CF4 PUB (M1): para `isPublicReservation` (con `patientId`, abajo). Columna de la MISMA lectura.
      idempotencyKey: true,
      status: true,
      paymentStatus: true,
      scheduledFor: true,
      durationMin: true,
      // PP-ZF3 (ZB-1): la paleta, columna de la MISMA lectura (0 sentencias nuevas).
      tenant: { select: { slug: true, name: true, palette: true } },
      service: { select: { name: true, priceCents: true } },
      // CF3: el par del turno para el precio del profesional (escalera) y su flag de precio visible (D-CF3-3), como
      // columnas de las MISMAS lecturas (0 sentencias nuevas).
      practitionerId: true,
      serviceId: true,
      practitioner: {
        select: {
          showPublicPrice: true,
          user: { select: { fullName: true } },
        },
      },
      patient: { select: { firstName: true, lastName: true } },
      payment: { select: { amountCents: true, expectedAmountCents: true, status: true } },
      guestName: true,
      // T5 (C-TP8): el cobro online del turnero, con su comprobante. Misma sentencia (relación).
      tenantId: true,
      patientId: true,
      notes: true,
      copagoCents: true,
      onlineDepositCents: true,
      // BC3 (C-AUS10): el aviso no va en un turno de plan. Columna de la MISMA lectura.
      programId: true,
      onlineCharges: {
        where: { origin: "TURNERO" },
        take: 1,
        select: {
          kind: true,
          status: true,
          amountCents: true,
          mpPaymentId: true,
          approvedAt: true,
          paidAmountCents: true,
          paymentMethodId: true,
          paymentTypeId: true,
          installments: true,
          mpStatus: true,
          refundedAt: true,
          // CF5 (D-CF5-9, PUBK handoff 3): para `blockedByPractitioner`. Columnas de la MISMA lectura. `rawPayload` se
          // lee SOLO para sacar `flags.lapsed` con `chargeFlagsOf`: nunca se devuelve (pagador, tarjeta, intentos).
          cancelReason: true,
          rawPayload: true,
        },
      },
    },
  });
  if (!b || !isPublicReservation(b)) return null;

  const c = b.onlineCharges[0];
  let onlineCharge: PublicBookingStatus["onlineCharge"] = null;
  if (c && (c.kind === "FULL" || c.kind === "DEPOSIT")) {
    // Lo que falta pagar con una seña = copago − señas pagadas. El copago del turno se resuelve como en el alta
    // (`copagoCents` propio si ya lo tiene; si no, la precedencia de la agenda, y particular si el cobro se calculó así
    // por TP-D22: la nota lo marca). Solo con DEPOSIT: un FULL lleva el monto completo y no lee nada más.
    const copago =
      c.kind === "DEPOSIT"
        ? (b.copagoCents ??
          (b.patientId
            ? await resolvePublicCopagoCents(prisma, {
                tenantId: b.tenantId,
                patientId: b.patientId,
                practitionerId: b.practitionerId,
                serviceId: b.serviceId,
                servicePriceCents: b.service.priceCents,
                contactMismatch: (b.notes ?? "").includes(PUBLIC_PARTICULAR_CHARGE_NOTE),
              })
            : b.service.priceCents))
        : 0;
    onlineCharge = publicOnlineChargeView({
      kind: c.kind,
      status: c.status,
      amountCents: c.amountCents,
      copagoCents: copago,
      onlineDepositCents: b.onlineDepositCents,
      receipt: c,
      cancelReason: c.cancelReason,
      lapse: chargeFlagsOf(c.rawPayload, { mpPaymentId: c.mpPaymentId }).lapsed ?? null,
    });
  }

  // CF3 (D-CF3-1/3): sin cobro online (ni pago legado con monto), la fila «A pagar en el consultorio» mostraba
  // `Service.priceCents`, que ya no es lo que cobra el profesional. Ahora: con el precio oculto, 0 (sin fila: el server
  // no manda su precio, tampoco acá); si no, la cotización de un particular con ESE profesional (`particularQuoteCents`,
  // el mismo número que el turnero le mostró en el paso de servicio). +2 lecturas SOLO en esa rama (el estado con cobro,
  // el que se poolea volviendo de Mercado Pago, no las paga). Con obra social sigue mostrando ese número, como antes con
  // el precio del servicio (decisión abierta en el reporte de PR-P).
  const needsPrice =
    !onlineCharge && (!b.payment || (b.payment.status !== "PAID" && b.payment.expectedAmountCents == null));
  let fallbackPriceCents = b.service.priceCents;
  // BC3 (§H-8): la cotización de un particular, si esta rama ya la calculó (para la multa en % en pesos del aviso).
  let feeBaseCents: number | null = null;
  if (needsPrice) {
    if (!b.practitioner.showPublicPrice) {
      fallbackPriceCents = 0;
    } else {
      const [practitionerPriceCents, particularCopagoCents] = await Promise.all([
        getPractitionerPriceCentsInTx(prisma, b.tenantId, b.practitionerId, b.serviceId),
        getParticularCopagoCents(b.tenantId, prisma),
      ]);
      fallbackPriceCents = particularQuoteCents({
        practitionerPriceCents,
        particularCopagoCents,
        servicePriceCents: b.service.priceCents,
      });
      feeBaseCents = fallbackPriceCents;
    }
  }

  let policyNotice: string[] | null | undefined;
  if (opts.policyNotice) {
    const open = (b.status === "CONFIRMED" || b.status === "PENDING") && b.programId == null;
    const eff = open ? await loadEffectiveBookingPolicyInTx(prisma, b.tenantId, b.practitionerId) : null;
    policyNotice = eff
      ? policyNoticeLines(
          eff,
          onlineCharge != null,
          eff.absenceFee && feeBaseCents != null ? absenceFeeAmountCents(eff.absenceFee, feeBaseCents) : null
        )
      : null;
  }

  const patientInitials =
    initials(b.patient?.firstName, b.patient?.lastName) ||
    initials(...(b.guestName?.split(/\s+/) ?? [])) ||
    null;

  return {
    bookingId: b.id,
    status: b.status,
    paymentStatus: b.paymentStatus,
    tenantSlug: b.tenant.slug,
    tenantName: b.tenant.name,
    palette: b.tenant.palette,
    serviceName: b.service.name,
    // DIR-0: página pública; sin nombre → «Profesional», nunca el email.
    practitionerName: publicPractitionerName(b.practitioner.user.fullName),
    scheduledFor: b.scheduledFor.toISOString(),
    durationMin: b.durationMin,
    patientInitials,
    // Con cobro de T5, su monto (≥ $1 por CHECK). Legado (H-TP2): antes `payment?.amountCents ?? price`, y
    // `amountCents` vale 0 hasta que acredita («$ 0» pendiente).
    amountCents: onlineCharge
      ? onlineCharge.amountCents
      : publicStatusAmountCents({ priceCents: fallbackPriceCents, payment: b.payment }),
    onlinePayment: !!b.payment || !!onlineCharge,
    onlineCharge,
    ...(policyNotice !== undefined ? { policyNotice } : {}),
  };
}
