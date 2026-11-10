/**
 * CF4-NAV (§31.4, «no puedo crear un servicio»): adónde manda el aviso «sin servicios» / «no atiende este servicio» del
 * turno nuevo, según QUIÉN lo lee. Antes decía siempre «Configuración → Profesionales», una pestaña que el profesional
 * sin permisos de configuración no ve: el aviso lo mandaba a un lugar inexistente para él. Ahora:
 *  - quien configura el consultorio (`tenant.admin`, la capability de la pestaña Profesionales en
 *    `components/configuracion/controls.tsx`) → Configuración → Profesionales;
 *  - el propio profesional sin ese permiso, mirando SU agenda → Mi agenda › Servicios y precios (sus servicios y
 *    precios los edita él desde ahí, CF3);
 *  - cualquier otro (la Secretaria sin «Configuración» mirando a otro profesional) → el mismo texto de Profesionales,
 *    sin link: no puede abrirla, lo habilita quien administra.
 *
 * Puro (sin React) para el unit test. Solo cambia el copy: el server sigue rechazando el alta con el servicio apagado.
 */

export type ServicesHintViewer = {
  /** `tenant.admin`: ve Configuración → Profesionales. */
  canConfigure: boolean;
  /** Profesional del usuario (`viewerPractitionerId`); null = no atiende. */
  practitionerId: string | null;
};

export type ServicesFixHint = {
  /** Texto del camino, tal como se lee en la UI. */
  where: string;
  /** Link a la pestaña; null = el lector no puede abrirla (sin link). */
  href: string | null;
};

// CF4 ZF2 (ZB-13): «›» como en los caminos nuevos de CF4 («Configuración › Avisos» de Mi agenda y los mails). Los
// dos del aviso cambian juntos: el mismo aviso no mezcla separadores según quién lo lea.
export const ADMIN_SERVICES_WHERE = "Configuración › Profesionales";
export const ADMIN_SERVICES_HREF = "/configuracion?tab=profesionales";
export const SELF_SERVICES_WHERE = "Configuración › Mi agenda › Servicios y precios";
/** `#servicios` = la sección de Mi agenda (`Section id="servicios"` de `mi-agenda-panel.tsx`). */
export const SELF_SERVICES_HREF = "/configuracion?tab=mi-agenda#servicios";

/** Visor a partir de lo que ya recibe el modal (`capabilities` como array y `viewerPractitionerId`). */
export function servicesHintViewer(
  capabilities: readonly string[] | null | undefined,
  viewerPractitionerId: string | null | undefined
): ServicesHintViewer {
  return {
    canConfigure: !!capabilities?.includes("tenant.admin"),
    practitionerId: viewerPractitionerId ?? null,
  };
}

/**
 * Sin visor (render suelto, caps que no llegaron) → el texto de siempre, sin link: falla cerrado, nunca ofrece una
 * pestaña que quizá no se ve.
 */
export function servicesFixHint(
  viewer: ServicesHintViewer | null | undefined,
  practitionerId: string | null | undefined
): ServicesFixHint {
  if (viewer?.canConfigure) return { where: ADMIN_SERVICES_WHERE, href: ADMIN_SERVICES_HREF };
  if (viewer?.practitionerId && practitionerId && viewer.practitionerId === practitionerId) {
    return { where: SELF_SERVICES_WHERE, href: SELF_SERVICES_HREF };
  }
  return { where: ADMIN_SERVICES_WHERE, href: null };
}
