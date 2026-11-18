/**
 * Mail del aviso de 15 días de los legales nuevos (CF6c · LEG-NOTICE, §36 Anexo C §C.4, C-LEG3; kind
 * `legal_update_notice`). PURA como `templates.ts`: ni red ni env ni `server-only` (la importa el test con campos trampa).
 * La emite `lib/legal-notice-internal.ts` una vez por persona.
 *
 * C-LEG3 (literal): «Plantilla sin PHI ni nombres de consultorios: asunto «Cambios en los Términos y la Política de
 * privacidad desde el <fecha>», viñetas «Qué cambia» por audiencia, links a las dos páginas `/proxima`, y «la próxima vez
 * que ingreses después de esa fecha te vamos a pedir que los aceptes; si no estás de acuerdo podés dar de baja tu cuenta
 * antes».»
 *
 * Por qué la firma no acepta NADA del destinatario (ni nombre, ni consultorio, ni email): el mismo texto sale a todas las
 * cuentas de la plataforma; un consultorio en el cuerpo diría de quién es paciente esa casilla (dato de salud por
 * inferencia) y un mail reenviado lo expondría. La audiencia (`team` | `patient`) solo elige la lista «Qué cambia»: el
 * equipo lee lo que le cambia al consultorio (la instrucción de supresión de C-LEG2, la seña y la multa del plan); el
 * paciente, lo de su cuenta del portal. Quien es equipo y paciente a la vez recibe UN mail, el del equipo (el núcleo).
 *
 * Con el layout de la plataforma (`compose`), no el de un consultorio: quien cambia los textos es la plataforma.
 * La fecha sale de la versión (`YYYY-MM-DD`, la fecha de vigencia) con aritmética de calendario: no depende del huso del
 * host (AGENTS.md §4, Fechas). Copy en voseo, sin emojis.
 */
import { BRAND_NAME } from "@/lib/brand";
import type { RenderedEmail } from "@/lib/email/types";
import { EMAIL_COLORS as C, EMAIL_FONT as FONT, compose, escapeHtml, para } from "@/lib/email/templates";
import { PATH_HINTS, pathHintText } from "@/lib/path-hints";

/** A quién le habla el aviso: al equipo de un consultorio o al paciente con cuenta del portal. */
export type LegalNoticeAudience = "team" | "patient";

/** Asunto de C-LEG3 sin la fecha (el test lo fija literal). */
export const LEGAL_NOTICE_SUBJECT_PREFIX = "Cambios en los Términos y la Política de privacidad desde el";

/** C-LEG3 (literal). */
export const LEGAL_NOTICE_ACCEPT_COPY =
  "La próxima vez que ingreses después de esa fecha te vamos a pedir que los aceptes; si no estás de acuerdo podés dar de baja tu cuenta antes.";

/**
 * CF6c ZF1 (ZB-18, LEG-NOTICE-H4): solo para `team`, después del literal de C-LEG3 (que no se toca). «Podés dar de baja tu
 * cuenta» también le llega al equipo, que no tiene «Eliminar mi cuenta» en la app: esto le dice cómo. El lugar va con
 * `pathHintText` («Soporte, en Configuración») y no «Configuración › Soporte», como pide ZB: el ratchet de CF5
 * (`cf5-path-separators`) está en 0 y `lib/path-hints.ts` es puro (no rompe la pureza de esta plantilla).
 */
export const LEGAL_NOTICE_TEAM_ACCOUNT_COPY = `Si sos del equipo de un consultorio, para dar de baja tu cuenta pedíselo al Titular o escribinos desde ${pathHintText(
  PATH_HINTS.soporte
)}.`;

/**
 * «Qué cambia», por audiencia. Resume C-LEG2 (cambios mínimos del v2 de Términos y de Privacidad); el detalle está en las
 * dos páginas `/proxima`. No promete nada que el v2 no diga: si cambia el texto final (push A, con el OK del abogado),
 * se revisa esta lista en el mismo push.
 */
export const LEGAL_NOTICE_CHANGES: Record<LegalNoticeAudience, readonly string[]> = {
  team: [
    "A pedido del paciente, con su identidad verificada, podemos borrar sus datos en un consultorio donde no tiene historia clínica ni registros de cobro; le avisamos al consultorio.",
    "Qué pasa con los datos cuando un consultorio se da de baja y qué conservamos.",
    "La seña y la multa de los planes de tratamiento.",
    "Los proveedores nuevos (avisos push y videos de YouTube) y cuánto tiempo conservamos cada dato.",
  ],
  patient: [
    "Somos responsables de tu cuenta del portal de pacientes: contamos qué datos guarda (perfil, DNI, datos fiscales, domicilios y dispositivos).",
    "Cómo eliminar tu cuenta: qué se borra, qué conserva cada consultorio por ley y qué queda en nuestros registros.",
    "Los proveedores nuevos (avisos push y videos de YouTube) y cuánto tiempo conservamos cada dato.",
  ],
};

const MONTHS = [
  "enero",
  "febrero",
  "marzo",
  "abril",
  "mayo",
  "junio",
  "julio",
  "agosto",
  "septiembre",
  "octubre",
  "noviembre",
  "diciembre",
] as const;

/** `2026-12-31` → «31 de diciembre de 2026». Una clave mal formada sale tal cual (nunca «undefined»). */
export function legalNoticeDateLabel(version: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(version);
  const month = m ? MONTHS[Number(m[2]) - 1] : undefined;
  if (!m || !month) return version;
  return `${Number(m[3])} de ${month} de ${m[1]}`;
}

function list(items: readonly string[]): string {
  const li = items
    .map((s) => `<li style="margin:0 0 6px;font-family:${FONT};font-size:16px;line-height:24px;color:${C.body};">${escapeHtml(s)}</li>`)
    .join("");
  return `<ul style="margin:0 0 16px;padding:0 0 0 22px;">${li}</ul>`;
}

/**
 * C-LEG3. `termsUrl` / `privacyUrl` = `/terminos/proxima` y `/privacidad/proxima` absolutos (los arma el núcleo con
 * `NEXT_PUBLIC_APP_URL`); `version` = la fecha de vigencia de `LEGAL_NEXT`.
 */
export function legalUpdateNoticeEmail(p: {
  version: string;
  audience: LegalNoticeAudience;
  termsUrl: string;
  privacyUrl: string;
}): RenderedEmail {
  const date = legalNoticeDateLabel(p.version);
  const lead = `El ${date} entran en vigencia versiones nuevas de los Términos y condiciones y de la Política de privacidad de ${BRAND_NAME}. Hasta esa fecha rigen las actuales.`;
  const head = "Qué cambia:";
  const more = "El detalle está en los dos textos nuevos, que ya podés leer:";
  const changes = LEGAL_NOTICE_CHANGES[p.audience];
  const teamAccount = p.audience === "team" ? [LEGAL_NOTICE_TEAM_ACCOUNT_COPY] : [];
  return compose({
    subject: `${LEGAL_NOTICE_SUBJECT_PREFIX} ${date}`,
    preheader: `El ${date} cambian los Términos y la Política de privacidad.`,
    context: "Legales",
    title: "Actualizamos los Términos y la Política de privacidad",
    paragraphs: [lead, head, ...changes.map((c) => `• ${c}`), LEGAL_NOTICE_ACCEPT_COPY, ...teamAccount, more],
    bodyBlocksHtml: [
      para(escapeHtml(lead)),
      para(`<strong style="color:${C.ink};font-weight:600;">${escapeHtml(head)}</strong>`),
      list(changes),
      para(escapeHtml(LEGAL_NOTICE_ACCEPT_COPY)),
      ...teamAccount.map((t) => para(escapeHtml(t))),
      para(escapeHtml(more)),
    ],
    ctas: [
      { label: "Leer los Términos nuevos", url: p.termsUrl },
      { label: "Leer la Política de privacidad nueva", url: p.privacyUrl, variant: "secondary" },
    ],
    footer: [
      `Te llegó este mail porque tenés una cuenta en ${BRAND_NAME}.`,
      "Es un aviso sobre tu cuenta, no publicidad: lo mandamos una sola vez.",
    ],
  });
}
