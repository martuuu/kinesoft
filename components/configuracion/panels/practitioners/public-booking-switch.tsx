"use client";

/**
 * «Aparece en el turnero online» de UN profesional (PL-3b, plan §20.5.12, H-TURN; decisión 20 de Martin).
 *
 * El turnero se prende en el consultorio (pestaña General de Configuración) y, si está prendido, por profesional
 * (`Practitioner.publicBookingEnabled`, opt-in: un profesional nuevo nace apagado). Con el del consultorio apagado el
 * switch se ve deshabilitado con «Primero prendé el turnero del consultorio»: el valor del profesional queda guardado
 * y rige cuando se prenda (la action no depende del switch general, `lib/practitioner-public.ts`).
 *
 * Lo usan Profesionales (ficha de cada uno) y Usuarios (fila de quien atiende) de Configuración, y el
 * menú de perfil (PL-Z: el profesional sin Configuración prende/apaga el suyo). Quién
 * puede: el propio profesional siempre; el de otro, solo con `tenant.sensitive` (T3, C-AS1: antes `tenant.admin`, y la
 * Secretaria con «Configuración» prendía el turnero de cualquiera). La barrera es la action
 * (`lib/practitioner-public.ts`); quien monta el switch decide si lo ofrece (T3d-1g: Profesionales y Usuarios solo con
 * `tenant.sensitive`, el menú de perfil solo el propio).
 */
import { useEffect, useState, useTransition } from "react";
import { setPractitionerPublicBooking } from "@/lib/practitioner-public";
import { useTenantModules } from "@/components/layout/tenant-modules-context";
// FC-4i: directo de la primitiva y no por `../../controls` (que la re-exporta): esta switch viaja en el layout de
// todas las rutas del equipo (topbar → menú de la cuenta) y `controls.tsx` arrastraba las pestañas de Configuración,
// su barra y el copy (medido: +36 B gz en `/agenda` solo por sumar «Mis fichas», FC-3i).
import { Switch } from "@/components/ui/switch";

export const TURNERO_OFF_HINT = "Primero prendé el turnero del consultorio.";
/**
 * PL-Z (a): el propio profesional (menú de perfil) no puede prender el turnero del consultorio, así que «Primero
 * prendé…» le pedía algo imposible: se le dice quién tiene que hacerlo.
 */
export const OWN_TURNERO_OFF_HINT = "Primero el consultorio tiene que prender el turnero.";

/** Un throw (red, o un error del server redactado en prod): el mismo copy de red que el resto de Configuración. */
export const PUBLIC_BOOKING_NETWORK_ERROR = "No pudimos guardar. Revisá la conexión y probá de nuevo.";

/** Pura: el copy de abajo del switch (exportada para el test). */
export function publicBookingHint(tenantOpen: boolean, on: boolean, offHint: string = TURNERO_OFF_HINT): string {
  if (!tenantOpen) return offHint;
  return on
    ? "Los pacientes pueden sacarle turno desde el link del consultorio, en los servicios que ofrece online."
    : "No aparece en el turnero: sus turnos se dan solo desde la agenda.";
}

export function PublicBookingSwitch({
  practitionerId,
  name,
  enabled,
  tenantOpen: tenantOpenProp,
  compact = false,
  offHint = TURNERO_OFF_HINT,
}: {
  practitionerId: string;
  /** Nombre a mostrar (nunca el email, decisión 19). */
  name: string;
  enabled: boolean;
  /** Turnero del consultorio prendido. Sin valor, el del contexto (`turneroPublico`). */
  tenantOpen?: boolean;
  /** En la fila de Usuarios: una sola línea, sin el texto largo. */
  compact?: boolean;
  /** Copy con el turnero del consultorio apagado (el menú de perfil usa `OWN_TURNERO_OFF_HINT`). */
  offHint?: string;
}) {
  const modules = useTenantModules();
  const tenantOpen = tenantOpenProp ?? modules.has("turneroPublico");
  const [on, setOn] = useState(enabled);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  // Cuando llega el árbol nuevo (la action revalida) manda el server.
  useEffect(() => setOn(enabled), [enabled]);

  const toggle = () => {
    if (!tenantOpen || pending) return;
    const next = !on;
    setOn(next);
    setError(null);
    // CF5-R (§32): try/catch explícito y NO `useSaveAction`: este switch viaja en el menú de la cuenta de todas las rutas
    // del equipo (ver el import de `Switch`), y el hook arrastra el step-up y la red de rechazos al first-load de
    // `/agenda` (al techo, 179,4/180). Toggle optimista (§1d): sin toast de éxito; error = vuelta atrás + el motivo. Antes
    // un throw (red, ForbiddenError redactado) llegaba al error boundary («Algo salió mal») con el switch ya movido.
    start(async () => {
      try {
        const r = await setPractitionerPublicBooking(practitionerId, next);
        // Sin `router.refresh()`: la action revalida `/configuracion` y su respuesta trae el árbol nuevo (PF-0d).
        if (!r.ok) {
          setOn(!next);
          setError(r.error);
        }
      } catch {
        setOn(!next);
        setError(PUBLIC_BOOKING_NETWORK_ERROR);
      }
    });
  };

  const hint = publicBookingHint(tenantOpen, on, offHint);
  return (
    <div style={{ display: "grid", gap: 4, minWidth: 0 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
        <Switch
          on={tenantOpen && on}
          onChange={toggle}
          disabled={!tenantOpen || pending}
          aria-label={`Aparece en el turnero online: ${name}`}
        />
        <span style={{ fontSize: 13, fontWeight: 600, color: "var(--navy-900)" }}>Aparece en el turnero online</span>
      </div>
      {(!compact || !tenantOpen) && (
        <div data-public-booking-hint style={{ fontSize: 11.5, color: "var(--navy-500)", lineHeight: 1.4 }}>
          {hint}
        </div>
      )}
      {error && (
        <div role="alert" style={{ fontSize: 11.5, color: "var(--danger-fg)" }}>
          {error}
        </div>
      )}
    </div>
  );
}
