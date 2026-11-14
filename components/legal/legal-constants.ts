/**
 * BC4 ZB-8: constantes de las páginas legales SIN JSX ni el texto de la página. `PRIVACY_CONTACT_HREF` vivía en
 * `privacidad-content.tsx`; la hoja «Eliminar mi cuenta» del portal (isla cliente) también la linkea y, importada de
 * ahí, arrastraba la página de privacidad entera al chunk de `/portal/ajustes`.
 */
export const PRIVACY_CONTACT_HREF = "/contacto?motivo=privacidad";

/** La frase que se vuelve link al formulario en los textos de la cuenta del portal (hoja, aviso final y /privacidad). */
export const PRIVACY_FORM_PHRASE = "el formulario de privacidad";
