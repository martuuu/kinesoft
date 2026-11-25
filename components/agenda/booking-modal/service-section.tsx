"use client";

/**
 * Profesional + Servicio del turno nuevo. Los dos son CONTROLADOS (B5.1): su valor vive en `index.tsx` porque alimenta
 * el SlotPicker, el modo Sesiones y el chequeo en vivo. Los `name` (`practitionerId`, `serviceId`) se mantienen: el
 * dirty-guard toma la foto de los inputs con `name`.
 *
 * GA WA2 · BK-U1 (diseño `wip-20/ga-wa2-design.md` §C; pedido de Martin del 24-nov: «al seleccionar un profesional se
 * deshabilita el servicio y me obliga a elegir horario; tiene que ser al revés»). Antes el select Servicio mostraba solo
 * los del profesional elegido (`servicesForPractitioner`): con un profesional sin ese servicio, o sin servicios, quedaba
 * vacío y «deshabilitado». Ahora el servicio NUNCA queda sin opciones:
 *   • con profesional y mapa (`serviceGroups`), `<optgroup>` «Servicios de Ana Pérez» / «De otros profesionales» (cada
 *     opción dice quién lo atiende); sin mapa o sin profesional, lista plana (`services`);
 *   • con servicio elegido y mapa (`practitionerGroups`), el select Profesional se agrupa «Atienden X» / «No atienden X»;
 *   • el par inválido ya no es una línea de aviso bajo el select: es la tarjeta `NotOfferedCard`, que `index.tsx` pinta a
 *     todo el ancho debajo de esta sección (con el selector «cualquiera» más abajo, en el bloque de fecha y hora).
 */
import { Select } from "../controls";
import type { PractitionerOption, ServiceOption } from "./types";
import { PathHintLink } from "@/components/ui/path-hint-link";
import { PATH_HINTS, type PathHint } from "@/lib/path-hints";
import { hintPlainText, servicesFixHint, servicesHintShowWithin, teamFixHint, type ServicesHintViewer } from "./services-hint";
import {
  notOfferedCopy,
  otherServiceOptionLabel,
  SCHEDULE_NEEDS_SERVICE_COPY,
  serviceGroupLabels,
} from "@/lib/booking-modal-state";

/**
 * IAM-4b: profesional inicial del turno nuevo. El default (columna, chip o el
 * profesional del usuario) si está en la lista; si no, el ÚNICO profesional
 * (no hay nada que elegir); con varios, ninguno: obliga a elegir. Antes caía
 * en silencio al primero de la lista, y la Secretaria (sin profesional propio
 * desde IAM-4a) le cargaba el turno a cualquiera. La lista ya viene filtrada a
 * los reservables (`listPractitioners`, IAM-2e).
 */
export function initialPractitionerId(
  defaultId: string | null | undefined,
  practitioners: ReadonlyArray<{ id: string }>
): string {
  if (defaultId && practitioners.some((p) => p.id === defaultId)) return defaultId;
  return practitioners.length === 1 ? practitioners[0].id : "";
}

/** CF5-M: sin «Configuración → Usuarios»; el lugar va aparte, como link (`teamFixHint`). */
export const NO_BOOKABLE_PRACTITIONERS_COPY = "No hay profesionales con agenda en este consultorio.";

/**
 * [AS-0a] Profesional sin servicios habilitados (`enabledServiceIds[pid] = []`, todos sus PractitionerService
 * apagados): el select quedaba con un placeholder genérico y parecía roto. Ahora dice quién y dónde se arregla.
 */
export function noServicesCopy(practitionerName: string, hint: PathHint = PATH_HINTS.profesionales): string {
  return `${practitionerName} no tiene servicios habilitados. Habilitalos en ${hintPlainText(hint)}.`;
}

/**
 * CF4-NAV / CF5-M: el lugar del aviso «sin servicios», con link si el lector puede abrir esa pestaña
 * (`servicesFixHint`). Antes era un `<a>` propio con «Configuración › Profesionales»; ahora `PathHintLink`
 * («[Profesionales] de Configuración»), el mismo de toda la app. El estilo `inherit` es el de antes: el aviso va en
 * color de advertencia y un link azul ahí se leía como otro mensaje. CF5-ZF5 (hallazgo 58): sin « de Configuración»
 * cuando el rótulo ya dice dónde está («Servicios y precios de Mi agenda», `servicesHintShowWithin`).
 */
export function ServicesHintPath({ hint }: { hint: PathHint }) {
  return (
    <PathHintLink
      hint={hint}
      showWithin={servicesHintShowWithin(hint)}
      className=""
      style={{ color: "inherit", fontWeight: 600, textDecoration: "underline" }}
    />
  );
}

/** GA WA2 (BK-U1): select Servicio agrupado. `byNames` = nombres de los OTROS profesionales que lo atienden. */
export type ServiceSelectGroups = {
  offered: ServiceOption[];
  others: { service: ServiceOption; byNames: string[] }[];
};

/** GA WA2 (BK-U1): select Profesional agrupado por el servicio elegido (`practitionerOptionGroups`). */
export type PractitionerSelectGroups = {
  offering: PractitionerOption[];
  others: PractitionerOption[];
  labels: { offering: string; others: string };
};

export function ServiceSection({
  practitioners,
  practitionerId,
  onPractitionerChange,
  services,
  serviceGroups = null,
  practitionerGroups = null,
  serviceId,
  onServiceChange,
  durationHint,
  viewer = null,
}: {
  practitioners: PractitionerOption[];
  practitionerId: string;
  onPractitionerChange: (id: string) => void;
  /** Lista plana: sin mapa de servicios por profesional o sin profesional elegido. Se ignora con `serviceGroups`. */
  services: ServiceOption[];
  /** Con profesional y mapa: «Servicios de X» / «De otros profesionales» (`serviceOptionGroups`). */
  serviceGroups?: ServiceSelectGroups | null;
  /** Con servicio y mapa: «Atienden X» / «No atienden X». */
  practitionerGroups?: PractitionerSelectGroups | null;
  serviceId: string;
  onServiceChange: (id: string) => void;
  /** Duración del profesional para el servicio, si difiere de la del servicio ("45m"). */
  durationHint?: number | null;
  /** CF4-NAV: quién lee el aviso «sin servicios» (adónde lo manda). Sin visor, el texto de siempre sin link. */
  viewer?: ServicesHintViewer | null;
}) {
  const practitionerName = practitioners.find((p) => p.id === practitionerId)?.name ?? "El profesional";
  const hint = servicesFixHint(viewer, practitionerId);
  const groupLabels = serviceGroupLabels(practitionerName);
  const label = (s: ServiceOption) => `${s.name} · ${s.id === serviceId && durationHint ? durationHint : s.durationMin}m`;
  const proOption = (p: PractitionerOption) => (
    <option key={p.id} value={p.id}>
      {p.name}
    </option>
  );
  // «No tiene servicios habilitados» = el grupo PROPIO vacío (agrupado) o la lista plana vacía con profesional.
  const ownEmpty = serviceGroups ? serviceGroups.offered.length === 0 : services.length === 0;
  const anyOption = serviceGroups
    ? serviceGroups.offered.length + serviceGroups.others.length > 0
    : services.length > 0;
  return (
    <>
      <Select
        label="Profesional"
        name="practitionerId"
        required
        value={practitionerId}
        onChange={onPractitionerChange}
      >
        {/* IAM-4b: placeholder solo sin elegir (con uno elegido, el markup de siempre). */}
        {practitionerId === "" && (
          <option value="" disabled>
            — Elegí un profesional —
          </option>
        )}
        {practitionerGroups ? (
          <>
            {practitionerGroups.offering.length > 0 && (
              <optgroup label={practitionerGroups.labels.offering}>{practitionerGroups.offering.map(proOption)}</optgroup>
            )}
            {practitionerGroups.others.length > 0 && (
              <optgroup label={practitionerGroups.labels.others}>{practitionerGroups.others.map(proOption)}</optgroup>
            )}
          </>
        ) : (
          practitioners.map(proOption)
        )}
      </Select>
      {practitioners.length === 0 && (
        <div role="status" style={{ fontSize: 12, color: "var(--navy-500)" }}>
          {NO_BOOKABLE_PRACTITIONERS_COPY} Sumá uno desde <ServicesHintPath hint={teamFixHint(viewer)} />.
        </div>
      )}
      <div style={{ display: "grid", gap: 4 }}>
        <Select
          label="Servicio"
          name="serviceId"
          required
          value={serviceId}
          onChange={onServiceChange}
        >
          <option value="" disabled>
            {!anyOption
              ? practitionerId
                ? `— ${practitionerName} no tiene servicios habilitados —`
                : "— No hay servicios para elegir —"
              : "— Seleccioná un servicio —"}
          </option>
          {serviceGroups ? (
            <>
              {serviceGroups.offered.length > 0 && (
                <optgroup label={groupLabels.offered}>
                  {serviceGroups.offered.map((s) => (
                    <option key={s.id} value={s.id}>
                      {label(s)}
                    </option>
                  ))}
                </optgroup>
              )}
              {serviceGroups.others.length > 0 && (
                <optgroup label={groupLabels.others}>
                  {serviceGroups.others.map(({ service: s, byNames }) => (
                    <option key={s.id} value={s.id}>
                      {otherServiceOptionLabel(label(s), byNames)}
                    </option>
                  ))}
                </optgroup>
              )}
            </>
          ) : (
            services.map((s) => (
              <option key={s.id} value={s.id}>
                {label(s)}
              </option>
            ))
          )}
        </Select>
        {practitionerId && ownEmpty && (
          <div role="status" style={{ fontSize: 12, color: "var(--warn-fg)" }}>
            {practitionerName} no tiene servicios habilitados. Habilitalos en <ServicesHintPath hint={hint} />.
          </div>
        )}
        {/* G6: la ayuda va pegada al control que la resuelve. GA WA2: el servicio va primero (libera días y horarios),
            así que la ayuda ya no pide el profesional; sale una sola vez (el bloque de fecha y hora no la repite). */}
        {!serviceId && anyOption && (
          <div style={{ fontSize: 12, color: "var(--navy-400)" }}>{SCHEDULE_NEEDS_SERVICE_COPY.serviceHelp}</div>
        )}
      </div>
    </>
  );
}

/**
 * GA WA2 (BK-U1): tarjeta del par profesional–servicio inválido (diseño §C, copy de `notOfferedCopy`): «Ana Pérez no
 * atiende Osteopatía. Lo atiende Luis Gómez: elegí uno de sus horarios abajo, o habilitáselo en [Profesionales] de
 * Configuración.». Reemplaza la línea «no atiende este servicio» que vivía bajo el select (CF4-NAV): mismo criterio de
 * link (`servicesFixHint`). `index.tsx` la pinta fuera de `.proSvc` (a todo el ancho; en el escritorio chico la grilla
 * es de dos columnas) y el selector «cualquiera» va abajo, en el bloque de fecha y hora.
 */
export function NotOfferedCard({
  practitionerName,
  practitionerId,
  serviceName,
  byNames,
  viewer = null,
}: {
  practitionerName: string;
  practitionerId: string;
  serviceName: string;
  byNames: readonly string[];
  viewer?: ServicesHintViewer | null;
}) {
  const copy = notOfferedCopy({ practitionerName, serviceName, byNames });
  return (
    <div
      role="status"
      data-not-offered=""
      style={{
        fontSize: 12,
        lineHeight: 1.45,
        color: "var(--warn-fg)",
        background: "var(--warn-bg)",
        border: "1px solid var(--warn-border)",
        borderRadius: 10,
        padding: "8px 10px",
      }}
    >
      <strong>{copy.title}</strong> {copy.lead} <ServicesHintPath hint={servicesFixHint(viewer, practitionerId)} />.
    </div>
  );
}
