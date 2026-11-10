/**
 * CF4-NAV (§31.4, «no puedo crear un servicio»): adónde manda el aviso «sin servicios» / «no atiende este servicio» del
 * turno nuevo, según QUIÉN lo lee. Antes decía siempre «Configuración → Profesionales», una pestaña que el profesional
 * sin permisos de configuración no ve: el aviso lo mandaba a un lugar inexistente para él. Ahora:
 *  - quien configura el consultorio (`tenant.admin`, la capability de la pestaña Profesionales en
 *    `components/configuracion/controls.tsx`) → Profesionales de Configuración, con link;
 *  - el propio profesional sin ese permiso, mirando SU agenda → Servicios y precios de Mi agenda, con link (sus
 *    servicios y precios los edita él desde ahí, CF3);
 *  - cualquier otro (la Secretaria sin «Configuración» mirando a otro profesional) → el mismo texto de Profesionales,
 *    sin link: no puede abrirla, lo habilita quien administra.
 *
 * CF5-M (§32, E5): el `{where, href}` propio («Configuración › Profesionales») pasa a ser un `PathHint` de
 * `lib/path-hints.ts` (`PATH_HINTS.profesionales` / `PATH_HINTS["mi-agenda#servicios"]` con `pathHintFor`): la UI lo
 * pinta con `PathHintLink` («habilitalo en [Profesionales] de Configuración») y ya no hay separadores de ruta.
 *
 * Puro (sin React) para el unit test. Solo cambia el copy: el server sigue rechazando el alta con el servicio apagado.
 */
import { PATH_HINTS, pathHintFor, type PathHint } from "@/lib/path-hints";

export type ServicesHintViewer = {
  /** `tenant.admin`: ve Configuración → Profesionales. */
  canConfigure: boolean;
  /** `tenant.sensitive`: ve la pestaña Usuarios (`TAB_DEFS` de `controls.tsx`), adonde se suma un profesional. */
  canManageTeam?: boolean;
  /** Profesional del usuario (`viewerPractitionerId`); null = no atiende. */
  practitionerId: string | null;
};

export const ADMIN_SERVICES_HREF = PATH_HINTS.profesionales.href as string;
/** `#servicios` = la sección de Mi agenda (`Section id="servicios"` de `mi-agenda-panel.tsx`). */
export const SELF_SERVICES_HREF = PATH_HINTS["mi-agenda#servicios"].href as string;

/** Visor a partir de lo que ya recibe el modal (`capabilities` como array y `viewerPractitionerId`). */
export function servicesHintViewer(
  capabilities: readonly string[] | null | undefined,
  viewerPractitionerId: string | null | undefined
): ServicesHintViewer {
  return {
    canConfigure: !!capabilities?.includes("tenant.admin"),
    canManageTeam: !!capabilities?.includes("tenant.sensitive"),
    practitionerId: viewerPractitionerId ?? null,
  };
}

/**
 * Sin visor (render suelto, caps que no llegaron) → el texto de Profesionales, sin link: falla cerrado, nunca ofrece
 * una pestaña que quizá no se ve.
 */
export function servicesFixHint(
  viewer: ServicesHintViewer | null | undefined,
  practitionerId: string | null | undefined
): PathHint {
  if (viewer?.canConfigure) return pathHintFor(PATH_HINTS.profesionales, true);
  if (viewer?.practitionerId && practitionerId && viewer.practitionerId === practitionerId) {
    return pathHintFor(PATH_HINTS["mi-agenda#servicios"], true);
  }
  return pathHintFor(PATH_HINTS.profesionales, false);
}

/** «No hay profesionales con agenda»: se suman en Usuarios (con link solo si el lector ve esa pestaña). */
export function teamFixHint(viewer: ServicesHintViewer | null | undefined): PathHint {
  return pathHintFor(PATH_HINTS.usuarios, viewer?.canManageTeam === true);
}

/**
 * CF5-ZF5 (hallazgo 58): « de Configuración» después del link, salvo cuando el rótulo ya nombra el lugar.
 * «Servicios y precios de Mi agenda de Configuración» se leía pesado (dos «de» seguidos): Mi agenda ya dice dónde está,
 * así que ahí va solo «Servicios y precios de Mi agenda». Para el resto (`"auto"`) manda la regla de `PathHintLink`.
 */
export function servicesHintShowWithin(h: Pick<PathHint, "label">): false | "auto" {
  return h.label === PATH_HINTS["mi-agenda#servicios"].label ? false : "auto";
}

/** El lugar en texto plano, tal como lo lee `PathHintLink` afuera de Configuración («Profesionales de Configuración»). */
export function hintPlainText(h: Pick<PathHint, "label" | "within">): string {
  return h.within && servicesHintShowWithin(h) !== false ? `${h.label} de ${h.within}` : h.label;
}
