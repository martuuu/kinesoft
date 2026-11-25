import "server-only";
/**
 * PF2-d (C-PF8): datos de `/configuracion` en ≤ 3 transacciones (antes 11 de la página + 2 de plata = 13 por carga
 * del Titular, medido con `tests/integration/pf2-config-budget.test.ts`).
 *
 * Por qué: la página pedía cada pestaña con su lector, y cada lector abría su `runWithRls` (BEGIN + `set_config` +
 * consulta + COMMIT = 4 idas y vueltas por lectura). Con Supavisor en modo transacción eso son 11 conexiones del
 * pool por carga; en misma región cada tx suma ~4 RTT y en una región cruzada el total se iba a 3,3 s (PERF.md,
 * tabla «antes» de PF-0b). Ahora: UNA tx con todas las lecturas de Configuración (en serie sobre la misma conexión)
 * y, en paralelo con ella, los lectores de plata de PL tal como están (`getTenantPlanUsage`, `getBillingOverview`:
 * contrato de plata, no se reescriben) y el catálogo público (`unstable_cache`, canal de servicio, sin tx).
 *
 * Qué NO cambia (el test compara contra los lectores reales, uno por uno):
 *   - qué se lee para quién: las mismas capacidades por pestaña que la página de PL-F1b (`tenant.admin`,
 *     `schedule.configure`, `account.billing`, `!actor.support`) y los mismos chequeos de cada lector (los que
 *     tiraban `ForbiddenError` y daban un 500 de la página, lo siguen haciendo ANTES de abrir la tx; los que
 *     devolvían `null` por `unlessForbidden`, devuelven `null`);
 *   - el módulo: `diagnostico` para las patologías propias, `salas` para las salas (`[]` sin el módulo);
 *   - cada fila: las de services/insurers/locations/rooms/invitations salen de sus `*-read.ts` (los MISMOS que usan
 *     sus lectores); las de tenant-settings, conditions, practitioner-schedule y platform-support (archivos que esta
 *     sesión no toca) se leen acá con la misma consulta, y el test de igualdad es la red contra el desvío.
 *
 * Lo que se pierde a propósito: `listServicesWithCounts`/`listInsurers` estaban detrás de `unstable_cache`; acá van
 * frescos dentro de la tx ya abierta (1 sentencia cada uno, sin tx extra). Configuración es donde se editan: leerlos
 * frescos nunca muestra algo viejo.
 *
 * `where: { tenantId }` a mano en cada consulta (en prod la conexión tiene BYPASSRLS: es la única barrera).
 *
 * DIR-3c (C-DIR9): la pestaña «Directorio» y el editor de especialidades leen DENTRO de la misma tx (opt-in,
 * descripción y moderación del consultorio salen en la consulta del Tenant que ya estaba; catálogo de especialidades y
 * las asignadas, 2 sentencias más) y, en paralelo con ella, UNA lectura por el canal service: el estado del perfil
 * público de cada profesional (`ProfessionalPublicProfile` es SERVICE_ONLY, DIR-D12: `kinesoft_app` no la ve con ningún
 * GUC). Esa lectura no abre tx (el presupuesto de PF2 sigue en ≤ 3) y filtra por el consultorio a mano a través de la
 * relación (`user.practitioners.some.tenantId`). El `userId` se usa solo para cruzar y NO sale de este archivo: al
 * cliente le llega practitionerId + nombre + estado. Con `DIRECTORY_MODE=off` no se lee nada de esto (la pestaña no
 * existe todavía para nadie).
 *
 * FC-4i (handoff de FC-3i): «Mis fichas» (honorífico, matrícula, ¿hay firma?) y el logo de General se leen DENTRO de
 * la misma tx (antes la página abría una tx chica aparte en paralelo: 1 tx menos por carga). Solo flags y `updatedAt`
 * (el CAS de C-FC9): las claves de Storage no salen de acá; la vista previa se pide aparte con una URL firmada de 60 s.
 *
 * TP-3a (T5, §25.10/§25.11): las pestañas «Cobros online» (`tenant.sensitive`) y «Mi Mercado Pago» (quien tiene
 * profesional propio) leen DENTRO de la misma tx: la política (1 sentencia) y las cuentas de Mercado Pago del
 * consultorio (1 sentencia; `MpAccount` es SELECT para `kinesoft_app` con RLS). Antes de esto, montar los lectores
 * del contrato (`getOnlinePaymentsSettings`, `getMyMpAccount`) sumaba 1 tx + 2 lecturas por el canal service por
 * carga. Las vistas salen con el MISMO criterio que esos lectores (`mpAccountViewOf`, la cuenta viva o la última
 * desconectada) y el test de igualdad de `pf2-config-budget` compara contra los símbolos reales. Ni tokens, ni
 * `webhookRef`, ni `mpUserId`: el select es el de la vista (C-TP4). La vista previa de «¿Cuánto se cobra online?» usa
 * el precio del servicio más usado de los que ya trae la tx (0 sentencias).
 *
 * WA-U1 (T6, §26.5): la pestaña «WhatsApp» NO lee nada acá (0 sentencias, con cualquier modo): solo el modo, el
 * destino del popup del alta (`signupDialogTarget`, para validar `event.origin`) y si el que mira conecta (Titular).
 * La cuenta, las plantillas y el cupo de pruebas los pide el panel al montar (`getWhatsAppPanel`): quien no abre la
 * pestaña no paga la lectura y el presupuesto de PF2 no cambia.
 *
 * CF2 (§29, brief T.A/T.C, M21): la pestaña personal «Mi agenda» (switch propio del turnero, anticipación, contacto
 * dentro de la anticipación, avisos de turnos online) sale de la MISMA lectura del profesional propio que «Mis fichas»
 * (columnas sumadas al select: 0 sentencias). La anticipación del consultorio («Usar la del consultorio (N)») viene de
 * la fila del Tenant con `tenant.admin` (0 sentencias); el Profesional sin delegaciones no lee esa fila y paga +1 (4 → 5
 * medidas el 02-nov en pf2-config-budget, declarada ahí). Los dispositivos de push NO se leen acá: el panel los pide al
 * montar (como WhatsApp). En Profesionales, cada fila del resumen trae `publicLead` del select de siempre.
 *
 * CF3b CT-L (M23): la sección «Matrícula» de «Mi agenda» lee la matrícula de la PERSONA (`UserProfile.license*`) con
 * `ownLicenseInTx` dentro de la misma tx: +1 sentencia DECLARADA para todo el que recibe «Mi agenda» (Titular 42 → 43,
 * Profesional 5 → 6 en pf2-config-budget). No sale gratis: sumarla como relación (`user`) al select de la ficha propia
 * Prisma 5 la manda igual como sentencia aparte (sin `relationJoins`), y la foto de acceso (`getAccessSnapshot`, que ya
 * lee el `UserProfile`) es de lib/session.ts y correría en CADA request. El `userId` es el del Actor (la sesión), nunca
 * un input; `UserProfile` no tiene RLS ni `tenantId`.
 *
 * CF3b PH-S (M24): la sección de la foto de «Mi agenda» (`miAgenda.photo`) no suma sentencias: la foto de la persona
 * (`UserProfile.photoUpdatedAt`) viaja en esa MISMA lectura (`ownLicenseAndPhotoInTx` reemplaza a `ownLicenseInTx` con
 * las columnas de las dos) y `showPhotoPublic` es una columna más del select del profesional propio.
 *
 * CF4 PNU (D-CF4-5/6, diseño A.6): la pestaña personal «Avisos» lee `UserPreferences.notificationPrefs` de la PERSONA
 * (`actor.userId`, la sesión) dentro de la misma tx: +1 sentencia DECLARADA para quien la ve (Titular 43 → 44,
 * Profesional 6 → 7 en pf2-config-budget; el ADMIN que no atiende ni es co-titular, sin cambio). No se suma a la
 * lectura de `UserProfile` de la matrícula: es otra tabla, y Prisma 5 sin `relationJoins` la mandaría igual aparte. Lo
 * de «Turnos online» (mail/push) sale de la fila del profesional propio que ya lee «Mi agenda» (0 sentencias).
 *
 * BC3 AUS-U3 (C-AUS1, decisiones 15 y 33; D-AUS-15/22; E15): plazos, seña y cargo por ausencia del consultorio
 * (`bookingPolicy`, General, `tenant.sensitive` + `tenant.admin`, el mismo gate que «Portal del paciente») y del
 * profesional propio («Mi agenda», `miAgenda.bookingPolicy`). +1 sentencia DECLARADA para quien ve cualquiera de las dos
 * (Titular 44 → 45, ADMIN 21 → 22, Profesional 7 → 8 en pf2-config-budget): `loadBookingPolicyConfigInTx` de AUS-CFG
 * (multas vigentes + overrides crudos, sin resolver herencia; con «Mi agenda» sola, filtrada al profesional propio). Lo
 * del consultorio que se hereda sale de lo que ya se leía: los plazos de la fila del Tenant, la seña de la política de
 * «Cobros online». El Profesional sin «Configuración» no lee esas dos: su lectura de la anticipación del consultorio pasa
 * a un SELECT del Tenant con LEFT JOIN a `BookingPaymentPolicy` (misma sentencia, +0). Sin cobros online
 * (`MP_CONNECT_MODE=off`) la seña no viaja (null: no se configura) y no se pregunta por la cuenta.
 *
 * CF6b PSM-POL (C-PSM15): la regla del PLAN (seña y multa del plan, M38) entra en esas mismas vistas
 * (`clinic.planRule`, `planRule` de cada profesional) como tercer `json_agg` de `loadBookingPolicyConfigInTx`: +0
 * sentencias (pf2-config-budget sin moverse). La tarjeta «Planes: seña y multa» es de PSM-U-CFG (W3, `dynamic()`).
 *
 * CF6d (C-QF-PRF, hallazgo 4 de §37.1): la pestaña personal «Mi perfil» (foto de la persona; switch y matrícula si
 * atiende) es de TODO miembro. Sale de la MISMA lectura de `UserProfile` de arriba (`ownLicenseAndPhotoInTx`), que antes
 * corría solo con «Mi agenda»: quien atiende no suma nada; quien no atiende (Titular con `clinical = false`, Secretaria,
 * Admin, Facturación) paga +1 DECLARADA (ADMIN 22 → 23 en pf2-config-budget). Con la foto al final de «Mi agenda» el
 * Titular no la encontraba, y quien no atiende nunca tuvo dónde subirla.
 */
import { runWithRls, type DbClient } from "@/lib/rls";
// DIR-3c: solo para `ProfessionalPublicProfile` (SERVICE_ONLY, DIR-D12); ver la cabecera.
import { prismaService } from "@/lib/db";
import { directoryMode } from "@/lib/directory-mode";
import { ForbiddenError, getAccessSnapshot, type Actor } from "@/lib/session";
import type { Capability } from "@/lib/capabilities";
import { modulesFor, roomsEnabled } from "@/lib/tenant-modules";
import { displayMemberName } from "@/lib/display-name";
import { bookablePractitionerWhere } from "@/lib/practitioner-scope";
import { summarizeWeek, dayKeyToDbDate } from "@/lib/schedule-validate";
import { toARDateKey } from "@/lib/datetime-ar";
import { FALLBACK_WORKING_DOWS } from "@/lib/availability/types";
import { toSupportSessionRow, type SupportSessionRow } from "@/lib/support-session-internal";
import { listInsurersInTx } from "@/lib/insurers-read";
import { listServicesWithCountsInTx } from "@/lib/services-read";
import { listLocationsInTx } from "@/lib/locations-read";
import { listRoomsInTx } from "@/lib/rooms-read";
import { listPendingInvitationsInTx, listTeamMembersInTx } from "@/lib/invitations-read";
import { getTenantPlanUsage } from "@/lib/tenant-plan-usage";
import { getBillingOverview } from "@/lib/saas-billing";
import { getPublicPlanCatalog } from "@/lib/saas-plans-public";
import type { TenantSettings } from "@/lib/tenant-settings";
import type { InsurerRow } from "@/lib/insurers-types";
import type { ServiceRow } from "@/lib/services-types";
import type { InvitationRow } from "@/lib/invitations-types";
// CF3b (CT-U): la fila del equipo con «Co-titular» y la matrícula (lib/invitations-read.ts).
import type { TeamMemberView } from "@/lib/co-owner-types";
import type { CustomConditionRow } from "@/lib/conditions";
import type { LocationRow } from "@/lib/locations-schemas";
import type { RoomRow } from "@/lib/rooms-schemas";
import type { PractitionerScheduleSummaryRow } from "@/lib/practitioner-schedule-schemas";
import type { PractitionerBookingCapView } from "@/lib/booking-cap-config";
import { isClinicalMember } from "@/lib/roles-core";
import type { Honorific } from "@/lib/directory-constants";
import { mpConnectMode, webPushVapid, whatsappMode } from "@/lib/env";
import { isPatientOwnerRecipient } from "@/lib/push-events-logic";
import {
  PUSH_EVENT_KEYS,
  sanitizeNotificationPrefs,
  type NotificationPrefs,
  type PushEventKey,
} from "@/lib/notification-prefs";
import { signupDialogTarget } from "@/lib/whatsapp/graph";
import { myWhatsAppTabFor, type ConfiguracionMyWhatsAppData } from "@/lib/whatsapp/my-whatsapp-tab";
import type { WaAccountMode } from "@/lib/whatsapp/types";
import { publicPractitionerName } from "@/lib/display-name";
import { DEFAULT_PAYMENT_POLICY, type PaymentPolicyInput } from "@/lib/booking-payment-policy-types";
import { asPlanPaymentMode } from "@/lib/plan-payment-logic";
import type { PortalSettingsView } from "@/lib/portal-settings-logic";
import { MIN_ONLINE_CHARGE_CENTS } from "@/lib/online-charge-logic";
import {
  MP_ACCOUNT_NONE,
  type MpAccountView,
  type MpConnectMode,
  type OnlinePaymentsSettingsView,
} from "@/lib/mp-connect-types";
import { bookingHref } from "@/lib/public-booking-links";
// CF3b PH-S: la matrícula (CT-L) y la foto de la persona salen de UNA lectura de UserProfile (ver la cabecera).
import { ownLicenseAndPhotoInTx } from "@/lib/user-photo-internal";
import type { UserLicenseView } from "@/lib/user-license-logic";
// BC3 AUS-U3: la lectura de la regla por profesional (1 sentencia, AUS-CFG) y sus vistas crudas.
import { loadBookingPolicyConfigInTx } from "@/lib/absence-fee-rules-internal";
import type {
  AbsenceFeeRuleView,
  BookingPolicyConfigView,
  PractitionerBookingPolicyView,
} from "@/lib/practitioner-booking-policy-types";
// CF6b PSM-POL (C-PSM15): la regla del plan viaja en la misma lectura (tercer `json_agg`, +0 sentencias).
import type { PlanPolicyRuleView } from "@/lib/plan-policy-types";

/** Mismo texto que `READ_MSG` de lib/locations.ts y lib/practitioner-schedule.ts (lo que tiraban sus lectores). */
const AGENDA_READ_MSG = "No tenés permiso para ver la agenda del consultorio.";

/**
 * DIR-3c (C-DIR9): estado del perfil público de un profesional reservable, visto desde el consultorio. El perfil es
 * PERSONAL (se edita en `/cuenta/perfil-publico`): el consultorio lo ve, no lo edita.
 *   published = publicado con consentimiento vigente · hidden = Plataforma lo ocultó · none = sin perfil, sin
 *   publicar o con el consentimiento retirado (para el consultorio es lo mismo: no aparece).
 */
export type DirectoryProfileStatus = "published" | "hidden" | "none";

export type DirectoryPractitionerRow = {
  practitionerId: string;
  /** `displayMemberName`: nunca el email (decisión 19). */
  name: string;
  /** Switch del turnero de ESTE profesional (PL-3b): apagado = no es reservable, no aparece aunque esté publicado. */
  inTurnero: boolean;
  status: DirectoryProfileStatus;
};

/** Pestaña «Directorio» de Configuración (null = modo `off` o sin «Configuración»). */
export type ConfiguracionDirectoryData = {
  mode: "preview" | "public";
  slug: string;
  listed: boolean;
  description: string | null;
  /** Moderación de Plataforma («Plataforma ocultó el consultorio: <motivo>»). */
  hidden: { at: string; reason: string } | null;
  /** Switch del turnero del consultorio: el directorio necesita el turnero prendido (C-DIR4). */
  turneroOn: boolean;
  practitioners: DirectoryPractitionerRow[];
  /** Catálogo global de especialidades (sin archivadas), por nombre: el combobox del editor. */
  specialtyCatalog: { id: string; name: string }[];
  /** practitionerId → ids de sus especialidades (solo las del catálogo vigente). */
  specialtiesByPractitioner: Record<string, string[]>;
};

/** Lo que sale de la tx: igual que lo público, pero con el `userId` para cruzar con el canal service (no sale). */
type DirectoryTxPart = Omit<ConfiguracionDirectoryData, "practitioners"> & {
  practitioners: (Omit<DirectoryPractitionerRow, "status"> & { userId: string })[];
};

type ProfileStatusRow = { userId: string; listed: boolean; consentWithdrawnAt: Date | null; hiddenAt: Date | null };

/** Puro: el estado que ve el consultorio. Oculto gana (aunque esté `listed`): Plataforma lo sacó. */
export function directoryProfileStatus(p: Omit<ProfileStatusRow, "userId"> | null | undefined): DirectoryProfileStatus {
  if (!p) return "none";
  if (p.hiddenAt) return "hidden";
  return p.listed && !p.consentWithdrawnAt ? "published" : "none";
}

/**
 * CF-U4 (M20): reglas de agenda del profesional, CRUDAS (NULL = «Como el consultorio»), y las del consultorio para
 * rotular esa opción. La herencia efectiva la decide `effectiveAgendaRules` (lib/availability/agenda-rules.ts); acá
 * no se resuelve porque el form tiene que distinguir «hereda» de «eligió el mismo valor».
 */
export type PractitionerAgendaRulesView = {
  allowParallelServices: boolean;
  agendaSlotStepMin: number | null;
  publicSlotStepMin: number | null;
  tenant: { agendaSlotStepMin: number | null; publicSlotStepMin: number | null };
};

/**
 * Fila del resumen de horarios + el tope por intervalo (T3e-2c) + las reglas de agenda (CF-U4). Mismas columnas del
 * mismo select: 0 sentencias.
 */
export type ConfiguracionScheduleRow = PractitionerScheduleSummaryRow & {
  bookingCap: PractitionerBookingCapView;
  agendaRules: PractitionerAgendaRulesView;
  /** CF2 (T.A): anticipación del turnero, CRUDA (NULL = hereda). Columna del mismo select: 0 sentencias. */
  publicLead: PractitionerPublicLeadView;
  /** CF2 (T.B): el profesional muestra su contacto en el turnero → el titular ve «Ocultar su contacto». */
  leadContactShown: boolean;
  /** CF3: switch propio del turnero (link directo de la ficha, D-CF3-12). */
  publicBookingEnabled: boolean;
  /** CF3: WhatsApp para pacientes con obra social prendido (D-CF3-5). */
  insuredContactShown: boolean;
};

/**
 * CF2 (T.A, M21): anticipación mínima del turnero de un profesional (`Practitioner.publicMinLeadMinutes`) y la del
 * consultorio (`Tenant.publicMinLeadMinutes`), CRUDAS: NULL = «Usar la del consultorio» / «el default (1 hora)». Como
 * `agendaRules`, no se resuelve acá: el editor tiene que distinguir «hereda» de «eligió el mismo valor». La herencia
 * efectiva (servicio > profesional > consultorio > 60) la decide `effectivePublicMinLead`.
 */
export type PractitionerPublicLeadView = { own: number | null; tenant: number | null };

/**
 * CF2 (T.C): pestaña personal «Mi agenda» del que mira (null = no es miembro clínico con `Practitioner`, o es soporte:
 * el mismo gate que «Mis fichas»). Todo es del profesional PROPIO (`actor.practitionerId`, nunca de un input).
 *   - `publicBookingEnabled`: su switch del turnero (el mismo dato que lee el layout para el menú de cuenta);
 *     `tenantPublicBookingEnabled`: el del consultorio (apagado = el propio no tiene efecto; de `actor.entitlements`).
 *   - `publicMinLeadMinutes` / `tenantPublicMinLeadMinutes`: crudos, como `PractitionerPublicLeadView`.
 *   - Contacto dentro de la anticipación (T.B): número E.164, opt-in y fecha del consentimiento (ISO o null).
 *   - Avisos de turnos online: mail y push. CF4 PNU: se muestran en la pestaña «Avisos» (`avisos.onlineBooking`, mismo
 *     dato); acá quedan porque «Mi agenda» los sigue recibiendo del mismo select (0 sentencias).
 *   - CF3 (§30, D-CF3-3/5/12; M22): `showPublicPrice` y `showContactForInsured` (los dos switches propios) y el link
 *     propio del turnero: `tenantSlug` y `bookingUrl` = `bookingHref(slug, practitionerId)` (RELATIVO: el origin solo
 *     existe en el browser, la UI lo completa como `general-panel.tsx:849-853`). El estado honesto del link sale de
 *     `tenantPublicBookingEnabled` + `ownPublicBookingEnabled` (= `publicBookingEnabled`, alias con el nombre de D-CF3-12).
 *     0 sentencias: el slug viene en el Actor y las columnas de M22 se suman al select de siempre.
 */
export type ConfiguracionMiAgendaData = {
  practitionerId: string;
  name: string;
  publicBookingEnabled: boolean;
  tenantPublicBookingEnabled: boolean;
  publicMinLeadMinutes: number | null;
  tenantPublicMinLeadMinutes: number | null;
  contactWhatsapp: string | null;
  showContactInLeadWindow: boolean;
  contactConsentAt: string | null;
  notifyBookingEmail: boolean;
  notifyBookingPush: boolean;
  /** CF3: alias de `publicBookingEnabled` (el switch propio), con el nombre del brief D-CF3-12. */
  ownPublicBookingEnabled: boolean;
  showPublicPrice: boolean;
  showContactForInsured: boolean;
  tenantSlug: string;
  /** `/c/<slug>/booking?pro=<id>` (relativo). */
  bookingUrl: string;
  /**
   * CF3b CT-L (M23): la matrícula de la PERSONA (`UserProfile`, no del profesional de este consultorio) para la sección
   * «Matrícula». `{ license: null, updatedAt: null }` = no cargó. +1 sentencia (ver la cabecera).
   */
  license: UserLicenseView;
  /**
   * CF3b PH-S (M24, contrato FOTO): la foto de la PERSONA (`url` = `/api/me/photo?v=<ms>`, la misma del avatar; null =
   * no subió) y `showPublic` = `Practitioner.showPhotoPublic` de ESTE consultorio (si sale en su turnero y su sede).
   * 0 sentencias: la foto viaja en la lectura de `UserProfile` de la matrícula y el flag en el select del profesional.
   *
   * CF6d (C-QF-PRF): «Mi agenda» ya no muestra foto ni matrícula (se mudaron a «Mi perfil», `miPerfil`). `license` y
   * `photo` siguen acá con los mismos valores (0 sentencias: la misma lectura) porque `ct-l-user-license` y
   * `ph-s-user-photo` los fijan; la UI lee los de `miPerfil`.
   */
  photo: { url: string | null; showPublic: boolean };
  /**
   * BC3 AUS-U3 (C-AUS1, decisión 33): sus plazos, su seña y su cargo por ausencia («Usar la del consultorio») + lo del
   * consultorio que hereda. Opcional en el tipo (fixtures de render viejos); el loader lo manda siempre con «Mi agenda».
   */
  bookingPolicy?: ConfiguracionOwnBookingPolicy | null;
};

/**
 * BC3 AUS-U3: lo del consultorio que hereda un profesional sin override (C-AUS1), CRUDO.
 *   - Plazos: `Tenant.portalCancelMinMinutes` / `portalRescheduleMinMinutes` (NULL = sin plazo: sin autogestión ni
 *     tardías, D-AUS-6/13).
 *   - Seña: `BookingPaymentPolicy` (sin fila = `DEFAULT_PAYMENT_POLICY`, OFF). null = cobros online apagados
 *     (`MP_CONNECT_MODE=off`): la seña no se configura ni se muestra.
 *   - Multa: la versión VIGENTE del consultorio (abierta, prendida o apagada; null = sin multa, D-AUS-22).
 */
export type ConfiguracionClinicBookingPolicy = {
  cancelMinMinutes: number | null;
  rescheduleMinMinutes: number | null;
  deposit: PaymentPolicyInput | null;
  feeRule: AbsenceFeeRuleView | null;
  /**
   * CF6b PSM-POL (C-PSM1/15): la regla del PLAN vigente del consultorio (seña y multa del plan, M38; null = sin regla:
   * los planes nuevos nacen sin seña ni multa). Viaja en el tercer `json_agg` de `loadBookingPolicyConfigInTx` (+0).
   * Opcional en el tipo (fixtures de render viejos); el loader lo manda siempre.
   */
  planRule?: PlanPolicyRuleView | null;
};

/** BC3 AUS-U3: el override de UN profesional tal cual está (sin resolver herencia: eso es `effectiveBookingPolicy`). */
export type ConfiguracionPractitionerBookingPolicy = {
  practitionerId: string;
  name: string;
  /** Plazos y seña propios (null = no tiene fila: hereda todo). */
  policy: PractitionerBookingPolicyView | null;
  /** Su multa vigente propia (null = usa la del consultorio). */
  feeRule: AbsenceFeeRuleView | null;
  /**
   * CF6b PSM-POL (C-PSM1, D-CF6-B3): su regla del PLAN vigente propia (null = usa la del consultorio EN BLOQUE: seña y
   * multa juntas). Opcional en el tipo (fixtures de render viejos); el loader lo manda siempre.
   */
  planRule?: PlanPolicyRuleView | null;
  /**
   * TP-D8 (AUS-TRN-H4): ¿tiene con qué cobrar una seña online? Cuenta propia ACTIVE, o la del consultorio ACTIVE con
   * «Usar la cuenta del consultorio». null = no aplica (sin cobros online) o no se sabe (el Profesional sin
   * «Configuración» no lee la cuenta del consultorio: con «Usar la cuenta del consultorio» prendido no se le avisa).
   */
  depositAccountReady: boolean | null;
};

/** BC3 AUS-U3: General › debajo de «Portal del paciente» (`tenant.sensitive` + `tenant.admin`). */
export type ConfiguracionBookingPolicyData = {
  clinic: ConfiguracionClinicBookingPolicy;
  /** Una fila por profesional que atiende (los de `practitioners`, mismo orden). */
  practitioners: ConfiguracionPractitionerBookingPolicy[];
};

/** BC3 AUS-U3: «Mi agenda» › «Cancelaciones, seña y cargo por ausencia». */
export type ConfiguracionOwnBookingPolicy = {
  clinic: ConfiguracionClinicBookingPolicy;
  own: ConfiguracionPractitionerBookingPolicy;
};

/**
 * CF4 PNU (A.6): pestaña personal «Avisos». null = sin pestaña (Facturación, el soporte). GA SET-1 (D-SET-11): quien
 * opera la agenda de todos (Secretaria, Admin) la tiene por la tarjeta de la sala de espera, con `events: []`.
 *  - `prefs`: las de la persona ya saneadas (NULL en la base = todo prendido, D-CF4-1).
 *  - `events`: SOLO los eventos que le pueden llegar, en el orden de la pantalla. Quien atiende: los cuatro (el
 *    «Paciente nuevo» de los que tiene a cargo). El Titular / co-titular que no atiende: solo «Paciente nuevo» (no
 *    tiene turnos propios: los otros tres no le llegarían nunca y mostrarlos sería un switch sin efecto).
 *  - `patientNewScope`: «clinic» si recibe el «Paciente nuevo» de todo el consultorio (Titular / co-titular, D-CF4-2),
 *    «mine» si solo el de sus pacientes. Cambia el texto del evento.
 *  - `onlineBooking`: mail y push de «Turnos online» (`Practitioner.notifyBooking*`, la misma action de CF2); null =
 *    no atiende.
 *  - `pushConfigured` / `vapidPublicKey`: VAPID en el server. Viaja SOLO la clave pública (la que el navegador necesita
 *    para `pushManager.subscribe`); la privada y el subject no salen de `lib/env.ts`.
 */
export type ConfiguracionAvisosData = {
  prefs: NotificationPrefs;
  events: PushEventKey[];
  patientNewScope: "mine" | "clinic";
  onlineBooking: { email: boolean; push: boolean } | null;
  pushConfigured: boolean;
  vapidPublicKey: string | null;
};

/** FC-3i: estado de un asset del consultorio (logo, firma) sin la clave de Storage. */
export type PracticeAssetFlag = { has: boolean; updatedAt: string | null };

/** FC-3i: «Mis fichas» del que mira (null = no es miembro clínico con `Practitioner`, o es soporte). */
export type ConfiguracionFichasData = {
  me: { honorific: Honorific | null; licenseNumber: string | null; signature: PracticeAssetFlag };
  backupScope: { tenantId: string; userId: string };
};

/**
 * CF6d (C-QF-PRF): pestaña personal «Mi perfil» del que mira. Todo es de la PERSONA de la sesión (`actor.userId`), nunca
 * de un input. null = sin pestaña (soporte, actor demo).
 */
export type ConfiguracionMiPerfilData = {
  /** `actor.practitionerName` (ya sin email): las iniciales del marco sin foto. 0 sentencias. */
  name: string;
  /** La foto de la persona (`/api/me/photo?v=<ms>`, la misma del avatar); null = no subió. */
  photo: { url: string | null };
  /**
   * Solo si atiende en ESTE consultorio (`clinicalSelf`, el gate de «Mi agenda»): `showPhotoPublic` es del
   * `Practitioner` de acá (si la foto sale en su turnero y su sede) y la matrícula es de la persona pero solo la carga
   * quien atiende. null = no atiende: la foto sola, sin el switch ni la matrícula.
   */
  attending: { showPhotoPublic: boolean; license: UserLicenseView; bio: string | null } | null;
};

/** Miembro clínico con ficha propia en el consultorio activo (nunca el soporte): el gate de «Mis fichas» y «Mi agenda». */
function isClinicalSelf(actor: Pick<Actor, "support" | "membership" | "practitionerId">): boolean {
  return !actor.support && !!actor.practitionerId && !!actor.membership && isClinicalMember(actor.membership);
}

/**
 * CF6d (C-QF-PRF, puro): ¿ve «Mi perfil» y atiende? La ve TODO miembro del consultorio (Titular que atiende o no,
 * co-titular, Profesional, Secretaria, Admin, Facturación): la foto es su avatar en la app aunque no atienda. No la ve
 * una sesión de soporte (no es miembro: `membership` null; su foto no es de este consultorio) ni el actor demo.
 */
export function miPerfilTabFor(actor: Pick<Actor, "support" | "membership" | "practitionerId">): { show: boolean; attends: boolean } {
  const show = !actor.support && !!actor.membership;
  return { show, attends: show && isClinicalSelf(actor) };
}

export type ConfiguracionTxData = {
  tenant: TenantSettings | null;
  insurers: InsurerRow[];
  services: ServiceRow[];
  /** `null` = sin acceso a Usuarios (la pestaña no se muestra), como el `unlessForbidden` de antes. */
  team: TeamMemberView[] | null;
  pending: InvitationRow[] | null;
  practitioners: { id: string; name: string }[];
  customConditions: CustomConditionRow[];
  locations: LocationRow[];
  /** T3e-2c (C-AS3): cada fila trae el tope del profesional y el del consultorio (para «Usar el del consultorio»). */
  scheduleSummary: ConfiguracionScheduleRow[];
  rooms: RoomRow[];
  supportSessions: SupportSessionRow[] | null;
  directory: DirectoryTxPart | null;
  /** FC-3i: «Mis fichas» (miembro clínico con `Practitioner`, nunca el soporte). */
  fichas: ConfiguracionFichasData | null;
  /** CF2 (T.C): «Mi agenda» (mismo gate que `fichas`). */
  miAgenda: ConfiguracionMiAgendaData | null;
  /** CF6d (C-QF-PRF): «Mi perfil» (todo miembro, nunca el soporte). */
  miPerfil: ConfiguracionMiPerfilData | null;
  /** CF4 PNU: pestaña «Avisos» (quien atiende, Titular y co-titular; SET-1: y quien opera la agenda; nunca el soporte). */
  avisos: ConfiguracionAvisosData | null;
  /** FC-3i: logo del consultorio en General (`tenant.sensitive`); null = sin la tarjeta. */
  logo: PracticeAssetFlag | null;
  /** [PP-STAFF1] «Portal del paciente» en General (`tenant.sensitive` + `tenant.admin`); null = sin la tarjeta. */
  portal: PortalSettingsView | null;
  /** TP-3a: pestaña «Cobros online» (= `getOnlinePaymentsSettings()`); null = sin `tenant.sensitive`. */
  onlinePayments: OnlinePaymentsSettingsView | null;
  /** TP-3a: pestaña «Mi Mercado Pago» (= `getMyMpAccount()`); null = sin profesional propio, o soporte. */
  myMp: MpAccountView | null;
  /** TP-3a: precio de referencia de la vista previa de «¿Cuánto se cobra online?»; null = sin servicio con precio. */
  previewServicePriceCents: number | null;
  /** BC3 AUS-U3: plazos, seña y cargo por ausencia del consultorio y por profesional; null = sin la sección. */
  bookingPolicy: ConfiguracionBookingPolicyData | null;
};

type Gates = {
  tenantAdmin: boolean;
  /** T3 (C-AS1): lo delicado (equipo, directorio, turnero, quién ve la HC, datos del consultorio). */
  sensitive: boolean;
  team: boolean;
  rooms: boolean;
  diagnostico: boolean;
  support: boolean;
  /**
   * DIR-3c: pestaña «Directorio» + especialidades: `tenant.sensitive` desde T3 (antes `tenant.admin`; soporte la ve
   * en solo lectura) y modo ≠ off.
   */
  directory: boolean;
  /** FC-3i (FC-UI-D3): «Mis fichas» = miembro clínico con `Practitioner`. El soporte nunca (no es miembro). */
  fichas: boolean;
  /**
   * CF2 (T.C): «Mi agenda» = el MISMO gate que `fichas` (miembro clínico con `Practitioner`, nunca soporte). Es
   * personal: no depende de «Configuración». No depende del turnero del consultorio: el profesional puede dejar su
   * anticipación y sus avisos listos antes de que el Titular lo prenda (la UI lo avisa con `tenantPublicBookingEnabled`).
   */
  miAgenda: boolean;
  /** CF6d (C-QF-PRF): «Mi perfil» = todo miembro (`miPerfilTabFor`); el soporte nunca. */
  miPerfil: boolean;
  /**
   * CF4 PNU (D-CF4-6, A.6): «Avisos» = quien tiene al menos un evento que le puede llegar: quien atiende (`clinicalSelf`)
   * o el Titular / co-titular (`isPatientOwnerRecipient`: «Paciente nuevo» del consultorio). Nunca el soporte. La
   * Secretaria con «Configuración» no la ve aunque el server le acepte un dispositivo (A.8: no tiene eventos).
   * CF4 ZF2 (ZB-2): el Titular / co-titular que NO atiende solo tiene un evento de push («Paciente nuevo») y ningún
   * mail; sin VAPID en el server la pestaña quedaba vacía (solo «todavía no disponibles» y el pie). Regla de Martin
   * «lo que no funciona se quita»: sin VAPID, para él no existe. Quien atiende la sigue viendo (el mail de «Turnos
   * online» no depende del push).
   */
  avisos: boolean;
  /**
   * GA SET-1 (C-SET3): `avisos` con algo de push o mail propio (lo de CF4: atiende, o Titular / co-titular con VAPID).
   * `avisos` sin esto = entra SOLO por operar la agenda de todos (`agenda.operateAll`: Secretaría, Admin, Titular que
   * no atiende sin push), por la tarjeta de la sala de espera (D-SET-11): su vista sale sin eventos y SIN leer nada
   * (0 sentencias nuevas, `pf2-config-budget`).
   */
  avisosPush: boolean;
  /** `avisos` por ser Titular / co-titular (el «Paciente nuevo» de todo el consultorio). */
  patientOwner: boolean;
  /**
   * TP-3a: «Cobros online» = `tenant.sensitive` (lo mismo que `getOnlinePaymentsSettings`; soporte la ve en solo
   * lectura). `tenant.admin` también, porque la lista de profesionales sale de la consulta de Profesionales, que corre
   * con `tenant.admin` (hoy uno no existe sin el otro, como en `directory`).
   */
  onlinePayments: boolean;
  /** TP-3a: «Mi Mercado Pago» = profesional propio y no soporte (= `getMyMpAccount`). */
  myMp: boolean;
  /**
   * BC3 AUS-U3: la sección del consultorio en General = el gate de «Portal del paciente» (`tenant.sensitive` y la fila
   * del Tenant, que viene con `tenant.admin`). La escritura la vuelve a exigir cada action (D-AUS-15).
   */
  bookingPolicy: boolean;
};

/**
 * Qué lee cada quien (puro). Copia del criterio de la página + el de cada lector:
 *   - `team`: `requireTeamManager` (lib/invitations.ts) = soporte (que tiene `tenant.sensitive` en `SUPPORT_CAPS`) o
 *     `tenant.sensitive` (T3, C-AS1; antes `tenant.admin`). La Secretaria con «Configuración» ya no baja el equipo:
 *     sin esto la página leía filas (emails, roles) de una pestaña cuyas actions la rechazan;
 *   - `directory`: lo mismo (las actions del directorio exigen `tenant.sensitive`);
 *   - `rooms`: la página pide `schedule.configure` y `listRooms` devuelve `[]` sin el módulo `salas`;
 *   - `diagnostico`: `listCustomConditions` devuelve `[]` sin el módulo;
 *   - `support`: «Accesos de soporte» la lee cualquier miembro; el soporte no (su lector lo rechazaba → `null`).
 */
function gatesFor(actor: Actor, caps: ReadonlySet<Capability>): Gates {
  const tenantAdmin = caps.has("tenant.admin");
  const sensitive = caps.has("tenant.sensitive");
  const onlineOn = mpConnectMode() !== "off";
  const clinicalSelf = isClinicalSelf(actor);
  const patientOwner = !actor.support && !!actor.membership && isPatientOwnerRecipient(actor.membership);
  const avisosPush = clinicalSelf || (patientOwner && webPushVapid() !== null);
  // GA SET-1 (D-SET-11): quien opera la agenda de todos gana «Avisos» por la tarjeta de la sala de espera (antes estaba
  // en General, que la Secretaria sin «Configuración» no abre; Martin la pidió «desde SU configuración», §18.14).
  const operatesAll = !actor.support && !!actor.membership && caps.has("agenda.operateAll");
  return {
    tenantAdmin,
    sensitive,
    team: sensitive,
    rooms: caps.has("schedule.configure") && roomsEnabled(actor.entitlements),
    diagnostico: modulesFor(actor.entitlements).has("diagnostico"),
    support: !actor.support,
    // `tenantAdmin` también: la pestaña se arma sobre la fila del Tenant, que se lee con `tenant.admin`. Hoy
    // `tenant.sensitive` sin `tenant.admin` no existe (los dos vienen de «Configuración»), pero no se asume.
    directory: tenantAdmin && sensitive && directoryMode() !== "off",
    fichas: clinicalSelf,
    miAgenda: clinicalSelf,
    miPerfil: miPerfilTabFor(actor).show,
    avisos: avisosPush || operatesAll,
    avisosPush,
    patientOwner,
    // TP-3z (decisión del orquestador, regla de Martin «lo que no tiene funcionalidad se quita»): con
    // `MP_CONNECT_MODE=off` las dos pestañas no existen (ni sus lecturas: las cuentas no se piden).
    onlinePayments: tenantAdmin && sensitive && onlineOn,
    myMp: !actor.support && !!actor.practitionerId && onlineOn,
    bookingPolicy: tenantAdmin && sensitive,
  };
}

type MpAccountViewRow = {
  practitionerId: string | null;
  status: "ACTIVE" | "REAUTH_REQUIRED" | "DISCONNECTED";
  mpNickname: string | null;
  liveMode: boolean;
  linksDelegated: boolean;
  connectedAt: Date;
  disconnectedAt: Date | null;
};

/**
 * Puro (TP-3a): la cuenta que se le muestra a cada dueño, con el criterio de `loadAccountViews`
 * (lib/mp-connect/accounts-internal.ts): filas por `connectedAt` desc; gana la primera, salvo que sea DISCONNECTED y
 * aparezca una viva (la viva manda; si no hay, la última desconectada, para el «Desconectada el …»).
 */
export function pickMpAccountRows<R extends Pick<MpAccountViewRow, "practitionerId" | "status">>(
  rows: readonly R[]
): { clinic: R | null; byPractitioner: Map<string, R> } {
  let clinic: R | null = null;
  const byPractitioner = new Map<string, R>();
  const better = (cur: R | null | undefined, next: R) => !cur || (cur.status === "DISCONNECTED" && next.status !== "DISCONNECTED");
  for (const r of rows) {
    if (r.practitionerId === null) {
      if (better(clinic, r)) clinic = r;
    } else if (better(byPractitioner.get(r.practitionerId), r)) {
      byPractitioner.set(r.practitionerId, r);
    }
  }
  return { clinic, byPractitioner };
}

/** = `mpAccountViewOf` (lib/mp-connect/accounts-internal.ts, server-only con el canal service): la misma vista. */
function mpViewOf(row: MpAccountViewRow | null, mode: MpConnectMode): MpAccountView {
  if (!row) return MP_ACCOUNT_NONE;
  return {
    status: row.status,
    nickname: row.mpNickname,
    connectedAt: row.connectedAt.toISOString(),
    disconnectedAt: row.disconnectedAt ? row.disconnectedAt.toISOString() : null,
    linksDelegated: row.linksDelegated,
    badge: row.liveMode ? null : mode === "fake" ? "fake" : "sandbox",
  };
}

/**
 * Puro (TP-3a): precio de referencia de la vista previa de «¿Cuánto se cobra online?». El servicio con más turnos (el
 * que el consultorio más cobra, y el que más va a ver el paciente en el turnero); empate → el primero por nombre (el
 * orden de la lista). Solo precios cobrables online (≥ $1): con un servicio sin precio la vista previa diría «no se
 * cobra nada», que es verdad pero no ayuda a elegir la seña.
 */
export function previewServicePriceOf(services: readonly Pick<ServiceRow, "priceCents" | "bookingsCount">[]): number | null {
  let best: Pick<ServiceRow, "priceCents" | "bookingsCount"> | null = null;
  for (const s of services) {
    if (!Number.isInteger(s.priceCents) || s.priceCents < MIN_ONLINE_CHARGE_CENTS) continue;
    if (!best || s.bookingsCount > best.bookingsCount) best = s;
  }
  return best ? best.priceCents : null;
}

/**
 * Todas las lecturas de Configuración sobre UNA `tx` (la abre el llamador con `runWithRls(actor.tenantId, …)`).
 * No abre tx propia ni re-resuelve el actor. La autorización que tira (`agenda.viewAll`) se chequea en
 * `loadConfiguracionPage` antes de abrir la tx.
 */
export async function loadConfiguracionInTx(
  tx: DbClient,
  actor: Actor,
  caps: ReadonlySet<Capability>,
  now: Date = new Date()
): Promise<ConfiguracionTxData> {
  const g = gatesFor(actor, caps);
  const tenantId = actor.tenantId;
  const today = dayKeyToDbDate(toARDateKey(now));
  // FC-3i: ya chequeado no-null (guard IAM-4a: nunca `actor.practitionerId` crudo como valor de una clave).
  // CF2 (T.C): «Mi agenda» lee la MISMA fila (mismo gate que «Mis fichas»).
  const myPractitionerId: string | null = g.fichas || g.miAgenda ? actor.practitionerId : null;
  // TP-3a: ídem (`g.myMp` ya exige `actor.practitionerId`).
  const myMpPractitionerId: string | null = g.myMp ? actor.practitionerId : null;
  // BC3 AUS-U3: sin cobros online la seña no se configura (no viaja) y no se pregunta por la cuenta.
  const depositOn = mpConnectMode() !== "off";
  const ownPolicyPractitionerId: string | null = g.miAgenda ? myPractitionerId : null;

  // Dentro de una tx interactiva Prisma manda las sentencias en serie por la misma conexión: el `Promise.all` solo
  // las encola sin esperar a que el código de una termine para pedir la siguiente.
  const [
    tenantRow,
    insurers,
    services,
    team,
    pending,
    pracs,
    customConditions,
    locations,
    rooms,
    supportRows,
    specialtyCatalog,
    specialtyRows,
    logoRow,
    me,
    policyRow,
    mpRows,
    tenantLeadRow,
    ownProfile,
    notifPrefsRow,
    policyConfig,
  ] = await Promise.all([
      // = getTenantSettings (lib/tenant-settings.ts); además da el horario del consultorio para el resumen de
      // horarios (= `tenantHours` de lib/practitioner-schedule.ts): una sentencia menos.
      g.tenantAdmin
        ? tx.tenant.findUniqueOrThrow({
            where: { id: tenantId },
            select: {
              slug: true,
              vertical: true,
              plan: true,
              saasPlan: true,
              publicBookingEnabled: true,
              name: true,
              legalName: true,
              taxId: true,
              timezone: true,
              currency: true,
              sharedPatientView: true,
              businessHoursStart: true,
              businessHoursEnd: true,
              agendaSlotMinutes: true,
              // T3e-2c (C-AS3): = getTenantSettings.
              bookingCapCount: true,
              bookingCapIntervalMin: true,
              // CF-U4 (M20, decisiones 3 y 6): = getTenantSettings. Columnas en el select de siempre: 0 sentencias.
              agendaSlotStepMin: true,
              publicSlotStepMin: true,
              publicMinLeadMinutes: true,
              updatedAt: true,
              // DIR-3c: pestaña «Directorio» (M11). Se separan abajo: `tenant` sigue igual a `getTenantSettings`.
              directoryListed: true,
              directoryHiddenAt: true,
              directoryHiddenReason: true,
              publicDescription: true,
              // [PP-STAFF1] (M27, R10/G2): «Portal del paciente» de General. Columnas del mismo select (0 sentencias); se
              // separan abajo como las del directorio, así `tenant` sigue igual a `getTenantSettings`.
              portalCancelMinMinutes: true,
              portalRescheduleMinMinutes: true,
              patientDayReminderHour: true,
            },
          })
        : null,
      g.tenantAdmin ? listInsurersInTx(tx, tenantId) : [],
      g.tenantAdmin ? listServicesWithCountsInTx(tx, tenantId) : [],
      g.team ? listTeamMembersInTx(tx, tenantId, actor.userId) : null,
      g.team ? listPendingInvitationsInTx(tx, tenantId, now) : null,
      // = getPractitionerScheduleSummary (lib/practitioner-schedule.ts) y la lista de profesionales de los pickers
      // (antes una consulta aparte con el MISMO where y orden): solo quien atiende (IAM-2e), membresía aceptada.
      g.tenantAdmin
        ? tx.practitioner.findMany({
            where: bookablePractitionerWhere(tenantId, { includeDisabledFilter: true }),
            orderBy: { createdAt: "asc" },
            select: {
              id: true,
              // DIR-3c: `userId` para cruzar con el perfil público (no sale del loader) y el switch del turnero.
              userId: true,
              publicBookingEnabled: true,
              // T3e-2c (C-AS3): el tope de la ficha del profesional, en el mismo select.
              bookingCapMode: true,
              bookingCapCount: true,
              bookingCapIntervalMin: true,
              // CF-U4 (M20, decisiones 1 y 3): reglas de agenda de la ficha, en el mismo select.
              allowParallelServices: true,
              agendaSlotStepMin: true,
              publicSlotStepMin: true,
              // CF2 (T.A, M21): anticipación del turnero de la ficha, en el mismo select (editor de W5).
              publicMinLeadMinutes: true,
              showContactInLeadWindow: true,
              showContactForInsured: true,
              user: { select: { fullName: true, email: true } },
              schedules: {
                where: { tenantId, OR: [{ validUntil: null }, { validUntil: { gte: today } }] },
                select: { dow: true, startMin: true, endMin: true, locationId: true },
              },
            },
          })
        : [],
      // = listCustomConditions (lib/conditions.ts): sin el módulo, vacío.
      g.tenantAdmin && g.diagnostico
        ? tx.condition.findMany({
            // BC4: sin las archivadas (= listCustomConditions); se ven y restauran en Archivados.
            where: { tenantId, archivedAt: null },
            orderBy: { name: "asc" },
            select: {
              id: true,
              slug: true,
              name: true,
              cie10: true,
              summary: true,
              severity: true,
              redFlags: true,
              mechanism: true,
              createdById: true,
              createdAt: true,
              updatedAt: true,
            },
          })
        : [],
      // B3.4: archivadas incluidas (el panel de Sedes las lista aparte para poder restaurarlas).
      g.tenantAdmin ? listLocationsInTx(tx, tenantId, { includeArchived: true }) : [],
      // SR-U1: salas de todas las sedes, archivadas incluidas.
      g.rooms ? listRoomsInTx(tx, tenantId, { includeArchived: true }, now) : [],
      // = listSupportSessionsForTenant (lib/platform-support.ts).
      g.support
        ? tx.supportSession.findMany({
            where: { tenantId },
            orderBy: { startedAt: "desc" },
            take: 100,
            select: {
              id: true,
              reason: true,
              startedAt: true,
              endedAt: true,
              endedReason: true,
              superadmin: { select: { email: true } },
            },
          })
        : null,
      // DIR-3c: catálogo global (GLOBAL_READONLY, SELECT para todos) y las asignadas del consultorio.
      g.directory
        ? tx.specialty.findMany({ where: { archivedAt: null }, orderBy: { name: "asc" }, select: { id: true, name: true } })
        : [],
      g.directory
        ? tx.practitionerSpecialty.findMany({
            where: { tenantId, specialty: { archivedAt: null } },
            select: { practitionerId: true, specialtyId: true },
          })
        : [],
      // FC-3i: logo de General (misma regla que `sensitive`). Aparte de la consulta del Tenant de arriba para que
      // `tenant` siga igual a `getTenantSettings` y porque esa solo corre con `tenant.admin`.
      g.sensitive
        ? tx.tenant.findFirst({ where: { id: tenantId }, select: { logoStorageKey: true, logoUpdatedAt: true } })
        : null,
      // FC-3i «Mis fichas» + CF2 (T.C) «Mi agenda»: la fila del profesional propio, UNA sentencia para las dos
      // pestañas (las columnas de M21 se suman al select de siempre: 0 sentencias).
      (g.fichas || g.miAgenda) && myPractitionerId
        ? tx.practitioner.findFirst({
            where: { id: myPractitionerId, tenantId },
            select: {
              honorific: true,
              licenseNumber: true,
              signatureStorageKey: true,
              signatureUpdatedAt: true,
              // CF2: el switch propio del turnero (= lo que lee el layout) y las 6 columnas de M21.
              publicBookingEnabled: true,
              publicMinLeadMinutes: true,
              contactWhatsapp: true,
              showContactInLeadWindow: true,
              contactConsentAt: true,
              notifyBookingEmail: true,
              notifyBookingPush: true,
              // CF3 (M22): los dos switches propios de «Mi agenda». Columnas del mismo select: 0 sentencias.
              showPublicPrice: true,
              showContactForInsured: true,
              // CF3b PH-S (M24): el opt-in de la foto en el turnero y la sede de este consultorio. Mismo select: 0 sentencias.
              showPhotoPublic: true,
              // GA SIT-BIO (M42): la presentación para el sitio. Mismo select: 0 sentencias.
              bio: true,
            },
          })
        : null,
      // TP-3a: = la lectura de la política de `getOnlinePaymentsSettings` (lib/online-payments-settings-internal.ts, CF4).
      g.onlinePayments
        ? tx.bookingPaymentPolicy.findUnique({
            where: { tenantId },
            select: {
              mode: true,
              chargeKind: true,
              fixedCents: true,
              percentBps: true,
              useClinicAccount: true,
              cancellationNote: true,
              updatedAt: true,
              // [PP-STAFF1] (M28, C-PP-M5): «Cobro de planes». Mismo select: 0 sentencias.
              planPaymentMode: true,
            },
          })
        : null,
      // TP-3a: cuentas de Mercado Pago. Con «Cobros online», todas las del consultorio (la del consultorio y las de
      // cada profesional; la propia va entre ellas); con solo «Mi Mercado Pago», las del profesional propio. Solo las
      // columnas de la vista: ni `webhookRef`, ni `mpUserId`, ni nada de `MpCredential` (C-TP4).
      g.onlinePayments || (g.myMp && myMpPractitionerId)
        ? tx.mpAccount.findMany({
            where: g.onlinePayments ? { tenantId } : { tenantId, practitionerId: myMpPractitionerId },
            orderBy: [{ connectedAt: "desc" }],
            select: {
              practitionerId: true,
              status: true,
              mpNickname: true,
              liveMode: true,
              linksDelegated: true,
              connectedAt: true,
              disconnectedAt: true,
            },
          })
        : [],
      // CF2 (T.C): la anticipación del consultorio para «Usar la del consultorio (N)». Con `tenant.admin` ya viene en
      // la fila del Tenant de arriba (0 sentencias); el Profesional sin delegaciones no la lee, así que acá va +1
      // (declarada en pf2-config-budget). No se suma como relación al select de la ficha: sin `relationJoins` Prisma 5
      // la manda igual como sentencia aparte, y un raw con JOIN reescribiría la lectura de «Mis fichas».
      // BC3 AUS-U3: la MISMA sentencia trae también los plazos y la seña del consultorio que hereda en «Mi agenda»
      // (LEFT JOIN a `BookingPaymentPolicy`, 1:1 por `tenantId`; sin fila, columnas NULL = OFF). `tenantId` a mano en
      // los dos lados (en prod la conexión es BYPASSRLS). Raw y no `select` con relación: Prisma 5 sin `relationJoins`
      // la mandaría aparte.
      g.miAgenda && myPractitionerId && !g.tenantAdmin
        ? tx
            .$queryRaw<TenantLeadPolicyRow[]>`
              SELECT t."publicMinLeadMinutes", t."portalCancelMinMinutes", t."portalRescheduleMinMinutes",
                     p."mode", p."chargeKind", p."fixedCents", p."percentBps", p."useClinicAccount", p."cancellationNote"
                FROM "Tenant" t
                LEFT JOIN "BookingPaymentPolicy" p ON p."tenantId" = t."id" AND p."tenantId" = ${tenantId}
               WHERE t."id" = ${tenantId}`
            .then((rows) => rows[0] ?? null)
        : null,
      // CF3b CT-L (M23): la matrícula de la PERSONA para «Mi agenda» (+1 declarada; ver la cabecera). `actor.userId` =
      // la sesión (el soporte no llega: `g.miPerfil` lo excluye). CF3b PH-S: + la foto de la persona en la MISMA
      // lectura (`ownLicenseAndPhotoInTx`, misma vista de matrícula que `ownLicenseInTx`): 0 sentencias nuevas.
      // CF6d (C-QF-PRF): «Mi perfil» la necesita para TODO miembro (la foto de quien no atiende): la misma sentencia,
      // ahora también para quien no atiende (+1 solo para él; quien atiende ya la pagaba por «Mi agenda»).
      g.miPerfil ? ownLicenseAndPhotoInTx(tx, actor.userId) : null,
      // CF4 PNU: prefs de avisos de la PERSONA (+1 declarada; ver la cabecera). `UserPreferences` es por `userId` (PK) y
      // no tiene `tenantId` de dominio: el `userId` es el de la sesión, nunca un input.
      // GA SET-1: solo con push o mail propio (`avisosPush`); quien entra a «Avisos» solo por la sala no lee nada.
      g.avisosPush
        ? tx.userPreferences.findUnique({ where: { userId: actor.userId }, select: { notificationPrefs: true } })
        : null,
      // BC3 AUS-U3 (E15, +1 declarada): multas vigentes y overrides crudos. Con la sección del consultorio, de todo el
      // equipo; con «Mi agenda» sola, la del consultorio + lo del profesional propio (nunca un id del input).
      g.bookingPolicy
        ? loadBookingPolicyConfigInTx(tx, tenantId)
        : ownPolicyPractitionerId
          ? loadBookingPolicyConfigInTx(tx, tenantId, { practitionerId: ownPolicyPractitionerId })
          : null,
    ]);

  let tenant: TenantSettings | null = null;
  let portal: PortalSettingsView | null = null;
  let scheduleSummary: ConfiguracionScheduleRow[] = [];
  let directory: DirectoryTxPart | null = null;
  if (tenantRow) {
    const {
      updatedAt,
      directoryListed,
      directoryHiddenAt,
      directoryHiddenReason,
      publicDescription,
      portalCancelMinMinutes,
      portalRescheduleMinMinutes,
      patientDayReminderHour,
      ...t
    } = tenantRow;
    tenant = { ...t, updatedAt: updatedAt.toISOString() };
    // [PP-STAFF1]: la tarjeta es de `tenant.sensitive` (como «Funciones del consultorio»); sin él, null = sin tarjeta.
    portal = g.sensitive
      ? { cancelMinMinutes: portalCancelMinMinutes, rescheduleMinMinutes: portalRescheduleMinMinutes, dayReminderHour: patientDayReminderHour }
      : null;
    const mode = directoryMode();
    if (g.directory && mode !== "off") {
      const specialtiesByPractitioner: Record<string, string[]> = {};
      for (const r of specialtyRows) (specialtiesByPractitioner[r.practitionerId] ??= []).push(r.specialtyId);
      directory = {
        mode,
        slug: t.slug,
        listed: directoryListed,
        description: publicDescription,
        hidden: directoryHiddenAt
          ? { at: directoryHiddenAt.toISOString(), reason: directoryHiddenReason ?? "" }
          : null,
        turneroOn: t.publicBookingEnabled,
        practitioners: pracs.map((p) => ({
          practitionerId: p.id,
          userId: p.userId,
          name: displayMemberName(p.user.fullName),
          inTurnero: p.publicBookingEnabled,
        })),
        specialtyCatalog,
        specialtiesByPractitioner,
      };
    }
    // `tenantHours`: el consultorio existe (findUniqueOrThrow), así que los `?? 8` / `?? 19` no aplican.
    const hours = { startMin: tenantRow.businessHoursStart * 60, endMin: tenantRow.businessHoursEnd * 60 };
    const tenantCap =
      tenantRow.bookingCapCount != null && tenantRow.bookingCapIntervalMin != null
        ? { count: tenantRow.bookingCapCount, intervalMin: tenantRow.bookingCapIntervalMin }
        : null;
    scheduleSummary = pracs.map((p) => {
      const isFallback = p.schedules.length === 0;
      return {
        practitionerId: p.id,
        name: displayMemberName(p.user.fullName),
        summary: isFallback
          ? summarizeWeek(FALLBACK_WORKING_DOWS.map((dow) => ({ dow, ...hours })))
          : summarizeWeek(p.schedules),
        isFallback,
        rangeCount: p.schedules.length,
        locationIds: [...new Set(p.schedules.map((s) => s.locationId))],
        bookingCap: {
          mode: p.bookingCapMode,
          count: p.bookingCapCount,
          intervalMin: p.bookingCapIntervalMin,
          tenant: tenantCap,
        },
        agendaRules: {
          allowParallelServices: p.allowParallelServices,
          agendaSlotStepMin: p.agendaSlotStepMin,
          publicSlotStepMin: p.publicSlotStepMin,
          tenant: { agendaSlotStepMin: tenantRow.agendaSlotStepMin, publicSlotStepMin: tenantRow.publicSlotStepMin },
        },
        publicLead: { own: p.publicMinLeadMinutes, tenant: tenantRow.publicMinLeadMinutes },
        leadContactShown: p.showContactInLeadWindow,
        // CF3 PR-U (D-CF3-12): link directo de la ficha y «Ocultar su WhatsApp para obras sociales» (mismo select).
        publicBookingEnabled: p.publicBookingEnabled,
        insuredContactShown: p.showContactForInsured,
      };
    });
  }

  // TP-3a: mismas vistas que `getOnlinePaymentsSettings` / `getMyMpAccount` (el test de igualdad lo fija).
  const connectMode = mpConnectMode();
  const accounts = pickMpAccountRows(mpRows);
  let onlinePayments: OnlinePaymentsSettingsView | null = null;
  if (g.onlinePayments) {
    const rows = pracs.map((p) => {
      const v = accounts.byPractitioner.get(p.id) ?? null;
      return {
        practitionerId: p.id,
        name: publicPractitionerName(p.user.fullName),
        status: v ? v.status : ("NONE" as const),
        linksDelegated: v ? v.status !== "DISCONNECTED" && v.linksDelegated : false,
      };
    });
    const policy: PaymentPolicyInput = paymentPolicyOfRow(policyRow);
    onlinePayments = {
      policy,
      policyUpdatedAt: policyRow ? policyRow.updatedAt.toISOString() : null,
      planPaymentMode: (policyRow ? asPlanPaymentMode(policyRow.planPaymentMode) : null) ?? "PER_BOOKING",
      connectMode,
      publicBookingEnabled: actor.entitlements.publicBookingEnabled,
      clinicAccount: mpViewOf(accounts.clinic, connectMode),
      canManageClinicAccount: !actor.support && caps.has("account.owner"),
      practitioners: rows,
      withoutMpCount: rows.filter((r) => r.status !== "ACTIVE").length,
      // TP-ZF3 (A1): sale de `insurers` (ya leídos: `onlinePayments` exige `tenant.admin`), sin sentencia extra.
      particularCopagoCents: insurers.find((i) => i.isParticular)?.copagoCents ?? null,
    };
  }
  const myMp =
    g.myMp && myMpPractitionerId ? mpViewOf(accounts.byPractitioner.get(myMpPractitionerId) ?? null, connectMode) : null;

  // BC3 AUS-U3: lo del consultorio que se hereda, de lo ya leído (plazos del Tenant, seña de «Cobros online» o del JOIN).
  let clinicPolicy: ConfiguracionClinicBookingPolicy | null = null;
  if (policyConfig) {
    if (tenantRow) {
      clinicPolicy = {
        cancelMinMinutes: tenantRow.portalCancelMinMinutes,
        rescheduleMinMinutes: tenantRow.portalRescheduleMinMinutes,
        // `onlinePayments` (= `tenant.sensitive` + `tenant.admin` + cobros online) es lo que lee la política; un
        // `tenant.admin` clínico sin «lo delicado» no existe hoy: si existiera, no ve la seña (null) en vez de una falsa.
        deposit: depositOn && g.onlinePayments ? paymentPolicyOfRow(policyRow) : null,
        feeRule: policyConfig.clinicFeeRule,
        planRule: policyConfig.clinicPlanRule,
      };
    } else if (tenantLeadRow) {
      clinicPolicy = {
        cancelMinMinutes: tenantLeadRow.portalCancelMinMinutes,
        rescheduleMinMinutes: tenantLeadRow.portalRescheduleMinMinutes,
        deposit: depositOn ? paymentPolicyOfJoin(tenantLeadRow) : null,
        feeRule: policyConfig.clinicFeeRule,
        planRule: policyConfig.clinicPlanRule,
      };
    }
  }
  const depositAccountReady = (practitionerId: string): boolean | null => {
    if (!depositOn || !clinicPolicy?.deposit) return null;
    if (accounts.byPractitioner.get(practitionerId)?.status === "ACTIVE") return true;
    if (!clinicPolicy.deposit.useClinicAccount) return false;
    // Con «Cobros online» se leyeron todas las cuentas (la del consultorio incluida); sin eso, no se sabe.
    if (!g.onlinePayments) return null;
    return accounts.clinic?.status === "ACTIVE";
  };
  const policyRowOf = (cfg: BookingPolicyConfigView, practitionerId: string, name: string): ConfiguracionPractitionerBookingPolicy => ({
    practitionerId,
    name,
    policy: cfg.practitionerPolicies[practitionerId] ?? null,
    feeRule: cfg.practitionerFeeRules[practitionerId] ?? null,
    planRule: cfg.practitionerPlanRules[practitionerId] ?? null,
    depositAccountReady: depositAccountReady(practitionerId),
  });
  const bookingPolicy: ConfiguracionBookingPolicyData | null =
    g.bookingPolicy && policyConfig && clinicPolicy
      ? {
          clinic: clinicPolicy,
          practitioners: pracs.map((p) => policyRowOf(policyConfig, p.id, displayMemberName(p.user.fullName))),
        }
      : null;
  const ownBookingPolicy: ConfiguracionOwnBookingPolicy | null =
    ownPolicyPractitionerId && policyConfig && clinicPolicy
      ? {
          clinic: clinicPolicy,
          own:
            bookingPolicy?.practitioners.find((r) => r.practitionerId === ownPolicyPractitionerId) ??
            policyRowOf(policyConfig, ownPolicyPractitionerId, actor.practitionerName),
        }
      : null;

  return {
    tenant,
    insurers,
    services,
    team,
    pending,
    practitioners: pracs.map((p) => ({ id: p.id, name: displayMemberName(p.user.fullName) })),
    customConditions,
    locations,
    scheduleSummary,
    rooms,
    supportSessions: supportRows ? supportRows.map(toSupportSessionRow) : null,
    directory,
    logo: logoRow ? { has: !!logoRow.logoStorageKey, updatedAt: logoRow.logoUpdatedAt?.toISOString() ?? null } : null,
    portal,
    fichas: g.fichas && me
      ? {
          me: {
            honorific: (me.honorific as Honorific | null) ?? null,
            licenseNumber: me.licenseNumber,
            signature: { has: !!me.signatureStorageKey, updatedAt: me.signatureUpdatedAt?.toISOString() ?? null },
          },
          backupScope: { tenantId, userId: actor.userId },
        }
      : null,
    miAgenda:
      g.miAgenda && me && myPractitionerId
        ? {
            practitionerId: myPractitionerId,
            // El nombre del actor (el mismo que ve en la agenda y el menú de cuenta): 0 sentencias.
            name: actor.practitionerName,
            publicBookingEnabled: me.publicBookingEnabled,
            tenantPublicBookingEnabled: actor.entitlements.publicBookingEnabled,
            publicMinLeadMinutes: me.publicMinLeadMinutes,
            tenantPublicMinLeadMinutes: tenantRow ? tenantRow.publicMinLeadMinutes : (tenantLeadRow?.publicMinLeadMinutes ?? null),
            contactWhatsapp: me.contactWhatsapp,
            showContactInLeadWindow: me.showContactInLeadWindow,
            contactConsentAt: me.contactConsentAt ? me.contactConsentAt.toISOString() : null,
            notifyBookingEmail: me.notifyBookingEmail,
            notifyBookingPush: me.notifyBookingPush,
            ownPublicBookingEnabled: me.publicBookingEnabled,
            showPublicPrice: me.showPublicPrice,
            showContactForInsured: me.showContactForInsured,
            // El slug VIGENTE (el del Actor, el mismo que usa el layout); un alias viejo redirige igual (308).
            tenantSlug: actor.tenantSlug,
            bookingUrl: bookingHref(actor.tenantSlug, myPractitionerId),
            license: ownProfile?.license ?? { license: null, updatedAt: null },
            // CF3b PH-S: la foto de la persona (avatar, `/api/me/photo?v=`) y el opt-in de ESTE consultorio.
            photo: { url: ownProfile?.photoUrl ?? null, showPublic: me.showPhotoPublic },
            bookingPolicy: ownBookingPolicy,
          }
        : null,
    // CF6d (C-QF-PRF): de lo ya leído (0 sentencias más que la de arriba). `attending` con el mismo gate que «Mi agenda».
    miPerfil: g.miPerfil
      ? {
          name: actor.practitionerName,
          photo: { url: ownProfile?.photoUrl ?? null },
          attending:
            g.miAgenda && me && myPractitionerId
              ? {
                  showPhotoPublic: me.showPhotoPublic,
                  license: ownProfile?.license ?? { license: null, updatedAt: null },
                  bio: me.bio ?? null,
                }
              : null,
        }
      : null,
    avisos: g.avisos ? avisosViewOf(g, notifPrefsRow?.notificationPrefs ?? null, g.miAgenda && me ? me : null) : null,
    onlinePayments,
    myMp,
    previewServicePriceCents: g.onlinePayments ? previewServicePriceOf(services) : null,
    bookingPolicy,
  };
}

/** Fila del SELECT del Tenant + LEFT JOIN `BookingPaymentPolicy` de «Mi agenda» del Profesional (BC3 AUS-U3). */
type TenantLeadPolicyRow = {
  publicMinLeadMinutes: number | null;
  portalCancelMinMinutes: number | null;
  portalRescheduleMinMinutes: number | null;
  mode: PaymentPolicyInput["mode"] | null;
  chargeKind: PaymentPolicyInput["chargeKind"] | null;
  fixedCents: number | null;
  percentBps: number | null;
  useClinicAccount: boolean | null;
  cancellationNote: string | null;
};

/** La política de la fila de `BookingPaymentPolicy` (sin fila = `DEFAULT_PAYMENT_POLICY`, OFF), como `getOnlinePaymentsSettings`. */
function paymentPolicyOfRow(
  row: Pick<PaymentPolicyInput, "mode" | "chargeKind" | "fixedCents" | "percentBps" | "useClinicAccount" | "cancellationNote"> | null
): PaymentPolicyInput {
  return row
    ? {
        mode: row.mode,
        chargeKind: row.chargeKind,
        fixedCents: row.fixedCents,
        percentBps: row.percentBps,
        useClinicAccount: row.useClinicAccount,
        cancellationNote: row.cancellationNote,
      }
    : DEFAULT_PAYMENT_POLICY;
}

/** Lo mismo desde las columnas del LEFT JOIN (todas NULL = sin fila). */
function paymentPolicyOfJoin(r: TenantLeadPolicyRow): PaymentPolicyInput {
  if (r.mode == null || r.chargeKind == null) return DEFAULT_PAYMENT_POLICY;
  return paymentPolicyOfRow({
    mode: r.mode,
    chargeKind: r.chargeKind,
    fixedCents: r.fixedCents,
    percentBps: r.percentBps,
    useClinicAccount: r.useClinicAccount === true,
    cancellationNote: r.cancellationNote,
  });
}

/**
 * CF4 PNU (A.6): arma la vista de «Avisos» (puro sobre lo ya leído: 0 sentencias). `own` = la fila del profesional
 * propio (solo si atiende): de ahí salen los switches de «Turnos online».
 */
function avisosViewOf(
  g: Pick<Gates, "miAgenda" | "patientOwner" | "avisosPush">,
  rawPrefs: unknown,
  own: { notifyBookingEmail: boolean; notifyBookingPush: boolean } | null
): ConfiguracionAvisosData {
  const vapid = webPushVapid();
  // GA SET-1 (C-SET3): entra solo por la sala de espera → sin eventos ni «Turnos online», sin clave pública y las
  // preferencias por defecto (no se leyeron). El panel no pinta «Dispositivos» ni «Avisos en tus dispositivos».
  if (!g.avisosPush) {
    return {
      prefs: sanitizeNotificationPrefs(null),
      events: [],
      patientNewScope: g.patientOwner ? "clinic" : "mine",
      onlineBooking: null,
      pushConfigured: vapid !== null,
      vapidPublicKey: null,
    };
  }
  const attends = g.miAgenda && own !== null;
  return {
    prefs: sanitizeNotificationPrefs(rawPrefs),
    events: attends ? [...PUSH_EVENT_KEYS] : ["patientNew"],
    patientNewScope: g.patientOwner ? "clinic" : "mine",
    onlineBooking: attends ? { email: own.notifyBookingEmail, push: own.notifyBookingPush } : null,
    pushConfigured: vapid !== null,
    vapidPublicKey: vapid?.publicKey ?? null,
  };
}

/**
 * DIR-3c: estado del perfil público de las personas que atienden en el consultorio. Canal service (SERVICE_ONLY) sin
 * tx; `tenantId` a mano por la relación. Solo las columnas de estado: ni nombre público, ni matrícula, ni bio (son de
 * la persona y se editan en su cuenta).
 */
async function loadProfileStatuses(tenantId: string): Promise<ProfileStatusRow[]> {
  return prismaService.professionalPublicProfile.findMany({
    where: { user: { practitioners: { some: { tenantId } } } },
    select: { userId: true, listed: true, consentWithdrawnAt: true, hiddenAt: true },
  });
}

/** Cruza la parte de la tx con los estados y saca el `userId` (no viaja al cliente). */
function finishDirectory(part: DirectoryTxPart | null, statuses: ProfileStatusRow[]): ConfiguracionDirectoryData | null {
  if (!part) return null;
  const byUser = new Map(statuses.map((s) => [s.userId, s]));
  return {
    ...part,
    practitioners: part.practitioners.map(({ userId, ...p }) => ({ ...p, status: directoryProfileStatus(byUser.get(userId)) })),
  };
}

/** Lecturas que el server puede negar por permiso: `null` en vez de un 500 de la página (solo `ForbiddenError`). */
async function unlessForbidden<T>(p: () => Promise<T>): Promise<T | null> {
  try {
    return await p();
  } catch (err) {
    if (err instanceof ForbiddenError) return null;
    throw err;
  }
}

/** WA-U1: lo que la pestaña «WhatsApp» necesita antes de pedir sus datos. Sin secretos ni ids de Meta. */
export type ConfiguracionWhatsAppData = {
  mode: WaAccountMode;
  dialog: NonNullable<ReturnType<typeof signupDialogTarget>>;
  /** Conectar / continuar / desconectar: Titular y no soporte (la action lo vuelve a exigir, con step-up). */
  canManage: boolean;
};

/**
 * WA-U1 (puro sobre env + capacidades, 0 queries): la pestaña existe con `tenant.sensitive` y `WHATSAPP_MODE` ≠ off
 * (con off no hay nada que configurar: «lo que no tiene funcionalidad se quita», TP-3z). El soporte la ve en solo
 * lectura (tiene `tenant.sensitive` en `SUPPORT_CAPS`); sin destino de popup (sin `NEXT_PUBLIC_APP_URL` en fake) no
 * hay alta posible y tampoco se muestra.
 */
export function whatsappTabFor(actor: Pick<Actor, "support">, caps: ReadonlySet<Capability>): ConfiguracionWhatsAppData | null {
  if (!caps.has("tenant.sensitive")) return null;
  const mode = whatsappMode();
  if (mode === "off") return null;
  const dialog = signupDialogTarget();
  if (!dialog) return null;
  return { mode, dialog, canManage: !actor.support && caps.has("account.owner") };
}

export type ConfiguracionPageData = Omit<ConfiguracionTxData, "directory"> & {
  /**
   * T3 (C-AS1): `tenant.sensitive` del actor, para que la UI esconda lo delicado (turnero, «quién ve la HC», datos del
   * consultorio, directorio, equipo, diagnósticos propios) a la Secretaria con «Configuración». Es UX: cada action
   * exige lo suyo (`requireTenantSensitive`).
   */
  sensitive: boolean;
  /** DIR-3c: pestaña «Directorio» (null = modo `off` o sin «Configuración»). */
  directory: ConfiguracionDirectoryData | null;
  planUsage: Awaited<ReturnType<typeof getTenantPlanUsage>> | null;
  billingOverview: Awaited<ReturnType<typeof getBillingOverview>> | null;
  catalog: Awaited<ReturnType<typeof getPublicPlanCatalog>>;
  /** Foto de acceso del request (la misma que usó el gate; el soporte no la baja). */
  snapshot: Awaited<ReturnType<typeof getAccessSnapshot>>;
  /** WA-U1: pestaña «WhatsApp» (null = modo off o sin `tenant.sensitive`). */
  whatsapp: ConfiguracionWhatsAppData | null;
  /** GA WA2 (WA2-U-MINE): «Mi WhatsApp» (null = sin profesional propio, soporte o modo off). Sin consultas. */
  myWhatsApp: ConfiguracionMyWhatsAppData | null;
};

/**
 * Lo que la página necesita, con el actor y las capacidades ya resueltos por ella (`getActor()` +
 * `getCapabilities()`). 1 tx de Configuración + (con «Planes y pagos») las 2 de los lectores de plata de PL.
 */
export async function loadConfiguracionPage(
  actor: Actor,
  caps: ReadonlySet<Capability>
): Promise<ConfiguracionPageData> {
  const billing = caps.has("account.billing");
  // `listLocations` y `getPractitionerScheduleSummary` exigían `agenda.viewAll` y tiraban (500 de la página). Hoy
  // todo `tenant.admin` la tiene (lib/capabilities.ts), pero si la matriz cambia, el resultado sigue siendo el mismo.
  if (caps.has("tenant.admin") && !caps.has("agenda.viewAll")) throw new ForbiddenError(AGENDA_READ_MSG);
  const g = gatesFor(actor, caps);
  const needsTx =
    g.tenantAdmin ||
    g.rooms ||
    g.support ||
    g.sensitive ||
    g.fichas ||
    g.miAgenda ||
    g.miPerfil ||
    g.avisos ||
    g.onlinePayments ||
    g.myMp;
  const empty: ConfiguracionTxData = {
    tenant: null,
    insurers: [],
    services: [],
    team: null,
    pending: null,
    practitioners: [],
    customConditions: [],
    locations: [],
    scheduleSummary: [],
    rooms: [],
    supportSessions: null,
    directory: null,
    fichas: null,
    miAgenda: null,
    miPerfil: null,
    avisos: null,
    logo: null,
    portal: null,
    onlinePayments: null,
    myMp: null,
    previewServicePriceCents: null,
    bookingPolicy: null,
  };
  const [data, planUsage, billingOverview, catalog, snapshot, profileStatuses] = await Promise.all([
    needsTx ? runWithRls(actor.tenantId, (tx) => loadConfiguracionInTx(tx, actor, caps)) : empty,
    // «Plan y uso»: `getTenantPlanUsage` acepta `account.billing` o `tenant.admin` (PL-3).
    billing ? unlessForbidden(() => getTenantPlanUsage()) : null,
    // PL-3a: Facturación y el drawer de cambio de plan (`requireAccountBilling`).
    billing ? getBillingOverview() : null,
    billing ? getPublicPlanCatalog() : [],
    // [BO-Z B6] El soporte no baja PHI.
    actor.support ? null : getAccessSnapshot(),
    // DIR-3c: en paralelo con la tx (sin tx propia).
    g.directory ? loadProfileStatuses(actor.tenantId) : [],
  ]);
  return {
    ...data,
    sensitive: g.sensitive,
    directory: finishDirectory(data.directory, profileStatuses),
    planUsage,
    billingOverview,
    catalog,
    snapshot,
    whatsapp: whatsappTabFor(actor, caps),
    myWhatsApp: myWhatsAppTabFor(actor),
  };
}
