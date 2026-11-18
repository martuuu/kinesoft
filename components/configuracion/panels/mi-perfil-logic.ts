/**
 * CF6d QF-PRF (C-QF-PRF, hallazgo 4 de §37.1) — copy y destino de la pestaña personal «Mi perfil». Puro (sin React):
 * lo importa «Mi agenda» para su línea con el link, y ese panel no tiene que arrastrar el chunk de «Mi perfil».
 *
 * Por qué existe la pestaña: la foto quedó al final de «Mi agenda» (CF4, `efcf3e9`), que es larga; el Titular entra
 * por General y no la encontraba, y quien no atiende (Titular con `clinical = false`, Secretaria, Admin, Facturación)
 * nunca tuvo dónde subirla. La PWA usa el mismo panel: el problema era el mismo.
 */

/** `/configuracion?tab=mi-perfil` (el menú de cuenta y el «Más» de la PWA lo repiten literal: ver `my-profile-href.ts`). */
export const MI_PERFIL_TAB_HREF = "/configuracion?tab=mi-perfil";

export const MI_PERFIL_COPY = {
  // Quien no atiende no tiene turnero ni sitio donde mostrarla: el texto de «Tu foto» de quien atiende
  // (`PHOTO_COPY.intro`) le hablaba de un switch que no ve.
  photoIntroStaff: "Es tu avatar en la app. La foto es tuya: es la misma en todos tus consultorios.",
  // «Mi agenda» (molde de la línea «Avisos», CF5-R E5): el nombre de la pestaña es el link.
  agendaLine: "Tu foto y tu matrícula están en",
  agendaLink: "Mi perfil",
} as const;
