"use client";

/**
 * Profesional + Servicio del turno nuevo. Los dos son CONTROLADOS (B5.1):
 * el profesional elegido filtra los servicios (los habilitados para él, vía
 * `enabledServiceIds` de la disponibilidad de la agenda) y alimenta el
 * SlotPicker, el modo Sesiones y el chequeo en vivo, así que su valor vive en
 * `index.tsx`. Los `name` (`practitionerId`, `serviceId`) se mantienen: el
 * dirty-guard toma la foto de los inputs con `name`.
 *
 * Aviso "No atiende este servicio": sale de `serviceEnabled` (el mapa o el
 * chequeo en vivo `classifyBookingInstant`). Es un aviso, no un bloqueo: el
 * server rechaza el alta con el PractitionerService deshabilitado (contrato
 * post-B3.1) y el mensaje llega igual por el error del submit.
 */
import { Select } from "../controls";
import type { PractitionerOption, ServiceOption } from "./types";
import { PathHintLink } from "@/components/ui/path-hint-link";
import { PATH_HINTS, type PathHint } from "@/lib/path-hints";
import { hintPlainText, servicesFixHint, servicesHintShowWithin, teamFixHint, type ServicesHintViewer } from "./services-hint";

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

export function ServiceSection({
  practitioners,
  practitionerId,
  onPractitionerChange,
  services,
  serviceId,
  onServiceChange,
  serviceEnabled,
  durationHint,
  viewer = null,
}: {
  practitioners: PractitionerOption[];
  practitionerId: string;
  onPractitionerChange: (id: string) => void;
  /** Ya filtrados por profesional (`servicesForPractitioner`). */
  services: ServiceOption[];
  serviceId: string;
  onServiceChange: (id: string) => void;
  /** false = el profesional no tiene habilitado el servicio elegido; null = no se sabe. */
  serviceEnabled: boolean | null;
  /** Duración del profesional para el servicio, si difiere de la del servicio ("45m"). */
  durationHint?: number | null;
  /** CF4-NAV: quién lee el aviso «sin servicios» (adónde lo manda). Sin visor, el texto de siempre sin link. */
  viewer?: ServicesHintViewer | null;
}) {
  const practitionerName = practitioners.find((p) => p.id === practitionerId)?.name ?? "El profesional";
  const hint = servicesFixHint(viewer, practitionerId);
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
        {practitioners.map((p) => (
          <option key={p.id} value={p.id}>
            {p.name}
          </option>
        ))}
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
            {services.length === 0
              ? practitionerId
                ? `— ${practitionerName} no tiene servicios habilitados —`
                : "— No hay servicios para elegir —"
              : "— Seleccioná un servicio —"}
          </option>
          {services.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name} · {s.id === serviceId && durationHint ? durationHint : s.durationMin}m
            </option>
          ))}
        </Select>
        {practitionerId && services.length === 0 && (
          <div role="status" style={{ fontSize: 12, color: "var(--warn-fg)" }}>
            {practitionerName} no tiene servicios habilitados. Habilitalos en <ServicesHintPath hint={hint} />.
          </div>
        )}
        {/* G6: la ayuda va pegada al control que la resuelve (antes quedaba abajo, entre Título y Fecha). */}
        {!serviceId && services.length > 0 && (
          <div style={{ fontSize: 12, color: "var(--navy-400)" }}>
            {practitionerId
              ? "Elegí el servicio para ver los horarios libres."
              : "Elegí el profesional y el servicio para ver los horarios libres."}
          </div>
        )}
        {serviceId && serviceEnabled === false && (
          <div
            role="status"
            style={{
              fontSize: 11.5,
              color: "var(--warn-fg)",
              background: "var(--warn-bg)",
              border: "1px solid var(--warn-border)",
              borderRadius: 10,
              padding: "6px 10px",
            }}
          >
            {practitionerName} no atiende este servicio. Elegí otro servicio u otro profesional
            (se habilita en <ServicesHintPath hint={hint} />).
          </div>
        )}
      </div>
    </>
  );
}
