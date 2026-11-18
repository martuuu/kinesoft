/**
 * PV (§27, LG; contrato de PV-K): constantes de los Términos y la Política de privacidad.
 *
 * Decisión de Martin (27-oct): legales con borrador + casilla. `LEGAL_VERSION` es lo que se graba en el evento
 * `legal.accepted` (payload `{version, via}`): cambiar el texto de forma sustancial = nueva versión = se vuelve a pedir
 * la aceptación (`hasAcceptedCurrentLegal` filtra por versión).
 *
 * PURO y SIN imports: lo usan las páginas `force-static` de `/terminos` y `/privacidad`, el AuthShell, la landing y el
 * turnero (bundle público).
 */

export const LEGAL_VERSION = "2026-10-31";
export const LEGAL_VERSION_LABEL = "Versión 1 · vigente desde el 31 de octubre de 2026";

/**
 * CF6c LEG-K (§36 Anexo C §C.4, L2/L3/L5): la versión que viene, sin publicar.
 *  - `draft`: solo la vista previa de Plataforma (`/plataforma/legales/vista-previa/*`); `/terminos/proxima` y
 *    `/privacidad/proxima` dan 404.
 *  - `announced` (push A, con el OK del abogado; C-LEG6): las dos páginas `/proxima` son públicas (`noindex`) y se
 *    habilita el aviso de 15 días desde Plataforma › Legales.
 * El push B (vigencia; C-LEG7) sube `LEGAL_VERSION`/`LEGAL_VERSION_LABEL`, deja esto en `null` y suma la fila del
 * historial. Nunca un cambio automático por fecha (D-CF6-C13). `[CF6-LEG-K4]`: posterior a `LEGAL_VERSION`.
 */
export const LEGAL_NEXT: { version: string; label: string; status: "draft" | "announced" } | null =
  { version: "2026-12-31", label: "Versión 2 · vigente desde el 31 de diciembre de 2026", status: "draft" };
/** Historial: al subir la versión se agrega la fila con la fecha en que terminó el aviso (null solo la inicial). */
export const LEGAL_HISTORY = [{ version: "2026-10-31", noticeCompletedOn: null }] as const;
/**
 * Días mínimos entre el aviso completo y la vigencia (L5; C-LEG3 exige `version >= hoy(AR) + 15` en el primer envío,
 * `[CF6-LEG-K3]` lo exige en el historial y `pre.LEG.notice` en prod). Una sola fuente para las tres capas.
 */
export const LEGAL_NOTICE_MIN_DAYS = 15;
export const TENANT_RECORD_ERASURE_ENABLED = false; // C-SUP12: true en el push de vigencia de la v2

export const TERMS_PATH = "/terminos";
export const PRIVACY_PATH = "/privacidad";

export const LEGAL_LINKS = [
  { href: TERMS_PATH, label: "Términos y condiciones" },
  { href: PRIVACY_PATH, label: "Política de privacidad" },
] as const;

/**
 * Quién opera el servicio. Los tres primeros los completa Martin (razón social, CUIT, domicilio); mientras sean `null`
 * la página no muestra esa línea (nunca un «CUIT: null» ni un dato inventado).
 * CF6c LEG-K (C-LEG8): `aaipRegistration` = número de inscripción de la base en la AAIP, si existe; lo da Martin para el
 * push A. Mientras sea `null` no se muestra (D-CF6-C18: la entidad se muestra apenas se carga, también en el v1).
 */
export const LEGAL_ENTITY: {
  name: string | null;
  cuit: string | null;
  address: string | null;
  jurisdiction: string;
  aaipRegistration: string | null;
} = {
  name: null,
  cuit: null,
  address: null,
  jurisdiction: "Tribunales ordinarios de la Ciudad Autónoma de Buenos Aires",
  aaipRegistration: null,
};

export const LEGAL_ACCEPT_ERROR = "Para seguir, aceptá los Términos y la Política de privacidad.";

/**
 * Pantalla de aceptación suelta, fuera de `(app)`. ZF1a (ZA M1): el titular dado de alta desde /plataforma (el link de
 * activación la encadena: `/reset` → acá → `/dashboard`). LG-G: además, el gate del layout de `(app)` manda acá a todo
 * usuario sin la versión vigente aceptada (`lib/legal-gate.ts`).
 */
export const LEGAL_ACCEPT_PATH = "/aceptar-terminos";

/**
 * Por dónde se aceptó (va al payload del evento). `/aceptar-terminos` registra una de dos (`LEGAL_PAGE_VIAS`):
 *  - `platform_activation` (ZF1a): el titular de un alta asistida, después de elegir su contraseña (el link de
 *    activación no lleva `via`: es el default, así los links ya mandados siguen registrando lo mismo);
 *  - `app_gate` (LG-G): cualquier usuario que entró al workspace `(app)` sin haber aceptado la versión vigente (el gate
 *    del layout lo manda con `&via=app_gate`).
 */
export type LegalAcceptVia =
  | "signup"
  | "onboarding"
  | "invite_activate"
  | "invite_accept"
  | "platform_activation"
  | "app_gate"
  /** PP-UI-AUTH (incorporación del portal del paciente, `/portal/incorporacion`). H-AUTH-3, integrador de W4. */
  | "portal_onboarding"
  /**
   * CF6c LEG-GATE (C-LEG4): el paciente del portal con una aceptación de otra versión vuelve a aceptar en
   * `/portal/incorporacion` (`acceptPortalLegalUpdate`, `LegalUpdateForm`).
   */
  | "portal_reaccept";

/** Vías que puede registrar `/aceptar-terminos` (enum cerrado del zod de la action). La primera es el default. */
export const LEGAL_PAGE_VIAS = ["platform_activation", "app_gate"] as const;
export type LegalPageVia = (typeof LEGAL_PAGE_VIAS)[number];

/**
 * Valor de la casilla → aceptó. Un checkbox HTML tildado manda `"on"` (sin `value`); los clientes JS mandan `true` o
 * `"true"`, y `"1"` por paridad con `remember`. Todo lo demás (ausente, vacío, `"off"`, `"false"`, el número 1) es NO:
 * la aceptación tiene que ser explícita, ante la duda no se registra.
 */
export function legalAcceptedFromForm(v: unknown): boolean {
  return v === true || v === "on" || v === "true" || v === "1";
}
