/**
 * Plantillas de mail con la marca de `lib/brand.ts` (IAM-0b, C-IAM1). PURAS: ni red ni
 * env ni `server-only` (las importan los tests y el script de diagnóstico).
 * Cada una devuelve `{ subject, html, text }` listo para `sendEmail`.
 *
 * Layout (portado del v2 de Traze, con la paleta de la app):
 *  - Tabla de 600 px con estilos INLINE: Gmail y Outlook descartan `<style>` en
 *    muchos casos y no leen variables CSS, por eso los colores son los hex
 *    literales de `app/globals.css` (EMAIL_COLORS) y no `var(--sky-700)`.
 *  - Sin imágenes, fuentes web ni píxeles de seguimiento: la marca es un
 *    wordmark en texto armado con `BRAND_NAME` (primera palabra navy 700 +
 *    el resto sky 500, como el `KineLogo` de Q5) y un tile sky-700 con la
 *    inicial y el punto lima (el «Sello C» del glifo, en texto + CSS inline).
 *    Se ve igual con las imágenes bloqueadas, que es el default de muchos
 *    clientes corporativos.
 *  - `color-scheme: light` declarado y fondo explícito en cada celda, para que
 *    la inversión automática del modo oscuro no deje texto navy sobre negro.
 *  - CTA "a prueba de balas" (tabla con bgcolor, no un `<a>` con padding solo:
 *    Outlook lo ignora), alto ≥ 48 px, y debajo el link de respaldo para
 *    copiar (algunos clientes rompen los botones o los escáneres corporativos
 *    reescriben el href).
 *  - Pie: por qué te llegó el mail y cuándo vence el link.
 *  - Parte en texto plano con el MISMO contenido y el link crudo: mejora la
 *    entregabilidad (los filtros penalizan html sin texto) y es lo que leen los
 *    lectores de pantalla y los relojes.
 *
 * Seguridad: TODO dato de afuera (nombre del consultorio, de quien invita, rol,
 * URLs) pasa por `escapeHtml` en el html. Un consultorio llamado
 * `<a href="…">Hacé clic</a>` metería un link real en un mail con nuestra marca
 * (pasó en Traze, S3.7). Las URLs además pasan por `safeHref`: solo http(s).
 * El asunto es texto de cabecera: sin saltos ni `<>`.
 *
 * Copy en voseo rioplatense, sin emojis (los filtros de spam los penalizan y se
 * ven distinto en cada cliente).
 *
 * Duración de los links: los de Supabase (magic link, verificación, reset)
 * vencen según "Email OTP Expiration" del proyecto, que por default es 1 hora.
 * Si Martin la cambia en la consola, hay que cambiar `SUPABASE_LINK_TTL_COPY`.
 */
import { BRAND_NAME, BRAND_TAGLINE } from "@/lib/brand";
import { DEFAULT_PALETTE, isAppPalette, type AppPalette } from "@/lib/brand-palettes";
import type { RenderedEmail } from "@/lib/email/types";
import { PATH_HINTS, pathHintText } from "@/lib/path-hints";
// CZ (ZG-2 (3)): el WhatsApp del pie del consultorio legible («+54 9 11 2222-3333»), no el E.164 pegado.
import { formatPhone } from "@/lib/phone";

/** Hex de los tokens de `app/globals.css` (paleta base, no la reasignada por `[data-palette]`). */
export const EMAIL_COLORS = {
  ink: "#0f1e33", // --navy-900: títulos y cuerpo (16:1 sobre blanco)
  body: "#1b2d4a", // --navy-700: párrafos
  muted: "#5a6b87", // --navy-400: secundario y pie (5.4:1, AA)
  brand: "#1f4fbe", // --sky-700: botón, «Soft», enlaces (6.6:1 con blanco)
  brandSoft: "#5e92cc", // --sky-500: borde del botón secundario
  accent: "#c8f564", // --lime-300: punto del logo
  canvas: "#eef4fb", // entre --sky-50 y --sky-100: fondo exterior
  card: "#ffffff",
  panel: "#f6f9fd", // --bg-panel: recuadro del link de respaldo
  line: "#d2e2f4", // --sky-200: filetes y bordes
  white: "#ffffff",
} as const;

const C = EMAIL_COLORS;

/** Pila de sistema (sin fuentes web). En Outlook (mso) todo cae a Arial. */
export const EMAIL_FONT = "-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";
export const EMAIL_MONO = "ui-monospace,SFMono-Regular,Menlo,Consolas,'Courier New',monospace";
const FONT = EMAIL_FONT;
const MONO = EMAIL_MONO;

const AR_TZ = "America/Argentina/Buenos_Aires";

/** Copy de vencimiento de los links que emite Supabase (ver cabecera). */
export const SUPABASE_LINK_TTL_COPY = "1 hora";

// ── Escapes ──────────────────────────────────────────────────────────────────

export function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** La URL si es http(s); si no (`javascript:`, `data:`, basura), `#`. Sin escapar: escapá al usar. */
export function safeHref(url: string): string {
  const v = (url ?? "").trim();
  try {
    const u = new URL(v);
    return u.protocol === "https:" || u.protocol === "http:" ? v : "#";
  } catch {
    return "#";
  }
}

/** Texto de afuera para una línea de texto plano o un asunto: sin saltos ni controles. */
export function plain(s: string | null | undefined): string {
  return (s ?? "").replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, " ").replace(/\s+/g, " ").trim();
}

/** Asunto: texto de cabecera, sin `<>` (algunos clientes los interpretan) y con techo. */
function subjectLine(s: string): string {
  const v = plain(s).replace(/[<>]/g, "");
  return v.length <= 120 ? v : `${v.slice(0, 119).trimEnd()}…`;
}

/**
 * «20 de octubre de 2026, 23:30» en hora argentina, aunque el server corra en
 * UTC (Vercel): con el TZ del host, una invitación que vence 23:30 AR diría
 * "21 de octubre, 02:30".
 */
export function formatExpiryAR(d: Date): string {
  const date = d.toLocaleDateString("es-AR", { day: "numeric", month: "long", year: "numeric", timeZone: AR_TZ });
  const time = d.toLocaleTimeString("es-AR", { hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone: AR_TZ });
  return `${date}, ${time}`;
}

// ── Piezas del layout ────────────────────────────────────────────────────────

const P = `margin:0 0 16px;font-family:${FONT};font-size:16px;line-height:26px;color:${C.body};`;
const P_SMALL = `margin:0 0 8px;font-family:${FONT};font-size:13px;line-height:20px;color:${C.muted};`;

/** Párrafo de cuerpo. `html` ya escapado por quien lo arma. */
export function para(html: string): string {
  return `<p style="${P}">${html}</p>`;
}

/** Botón primario (sólido sky-700) o secundario (contorno). `href` CRUDO: se valida y escapa acá. */
function button(
  href: string,
  label: string,
  variant: "primary" | "secondary" = "primary",
  // PP-K-MAIL: los mails del paciente pintan el botón con la paleta del consultorio (D-PP-21). El default es la de la
  // plataforma, así los mails de siempre salen byte a byte iguales (`tests/unit/pp-k-mail-legacy.test.ts`).
  pal: Pick<EmailPalette, "brand" | "brandSoft"> = C,
): string {
  const h = escapeHtml(safeHref(href));
  const primary = variant === "primary";
  const bg = primary ? pal.brand : C.white;
  const fg = primary ? C.white : pal.brand;
  const border = primary ? pal.brand : pal.brandSoft;
  return `<table role="presentation" class="ks-btn" cellpadding="0" cellspacing="0" border="0" style="border-collapse:separate;margin:8px 0 0;">
  <tr><td align="center" bgcolor="${bg}" style="background-color:${bg};border:1px solid ${border};border-radius:10px;">
    <a href="${h}" target="_blank" rel="noopener" style="display:inline-block;padding:14px 28px;font-family:${FONT};font-size:16px;line-height:20px;font-weight:600;color:${fg};text-decoration:none;border-radius:10px;">${escapeHtml(label)}</a>
  </td></tr>
</table>`;
}

/** «¿El botón no funciona?» + la URL entera en un recuadro, partible. */
function fallbackLink(href: string, pal: Pick<EmailPalette, "brand" | "line" | "panel"> = C): string {
  const h = escapeHtml(safeHref(href));
  return `<p style="margin:28px 0 8px;font-family:${FONT};font-size:13px;line-height:20px;color:${C.muted};">¿El botón no funciona? Copiá y pegá este link en tu navegador:</p>
<p style="margin:0;padding:12px 14px;background-color:${pal.panel};border:1px solid ${pal.line};border-radius:8px;font-family:${MONO};font-size:12px;line-height:18px;word-break:break-all;"><a href="${h}" target="_blank" rel="noopener" style="color:${pal.brand};text-decoration:underline;">${h}</a></p>`;
}

type LayoutParts = {
  /** Texto de vista previa en la bandeja (texto plano; se escapa acá). */
  preheader: string;
  /** Rótulo a la derecha del encabezado: el consultorio, o el tipo de mensaje. Texto plano. */
  context: string | null;
  /** H1. Texto plano. */
  title: string;
  /** Cuerpo en HTML (cada dato de afuera YA escapado por quien lo arma). */
  bodyHtml: string;
  /** Pie: por qué te llegó y el vencimiento. Texto plano, una línea por ítem. */
  footer: string[];
};

/**
 * Q5 (BR): el wordmark del encabezado sale de `BRAND_NAME` y no de un literal, así un cambio de marca es tocar
 * `lib/brand.ts`. Primera palabra en navy 700 + el resto en sky 500 («Consultorio» + «Online»), como el `KineLogo`;
 * el tile lleva la inicial y el punto lima del glifo «Sello C». Se calcula una vez: es constante del módulo.
 */
const BRAND_MARK = (() => {
  const [first = "", ...rest] = BRAND_NAME.trim().split(/\s+/);
  return {
    initial: escapeHtml(first.charAt(0).toUpperCase()),
    first: escapeHtml(first),
    rest: escapeHtml(rest.join(" ")),
  };
})();

/** Pie de marca de todos los mails (BR-5): sin la vertical, la marca ya no es solo de kinesiología. */
export const BRAND_FOOTER = `${BRAND_NAME} · ${BRAND_TAGLINE}`;

/**
 * `<head>` de TODOS los mails (el de la plataforma y el del consultorio): un solo bloque `@media`. Los clientes de mail
 * no leen CSS Modules ni `<link>`, así que el ajuste a 480 px tiene que ir en un `<style>` del propio html; tenerlo en
 * un solo lugar deja el ratchet de MB2 (`tests/unit/mb2-tier-ratchets.test.ts`) en 1 para este archivo. `.ks-ctx`
 * solo existe en el layout de la plataforma: en el del consultorio la regla no encuentra nada.
 */
function emailHead(title: string): string {
  return `<!doctype html>
<html lang="es" xmlns="http://www.w3.org/1999/xhtml">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<meta name="x-apple-disable-message-reformatting" />
<meta name="color-scheme" content="light" />
<meta name="supported-color-schemes" content="light" />
<title>${escapeHtml(title)}</title>
<!--[if mso]><style>* { font-family: Arial, sans-serif !important; }</style><![endif]-->
<style>
  :root { color-scheme: light; supported-color-schemes: light; }
  @media (max-width: 480px) {
    .ks-pad { padding-left: 22px !important; padding-right: 22px !important; }
    .ks-h1 { font-size: 22px !important; line-height: 28px !important; }
    .ks-btn { width: 100% !important; }
    .ks-btn a { display: block !important; }
    .ks-ctx { display: none !important; }
  }
</style>
</head>`;
}

function layout(p: LayoutParts): string {
  const pre = escapeHtml(p.preheader.slice(0, 110));
  const ctx = p.context ? escapeHtml(p.context) : "";
  return `${emailHead(p.title)}
<body style="margin:0;padding:0;background-color:${C.canvas};-webkit-text-size-adjust:100%;-ms-text-size-adjust:100%;">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;color:${C.canvas};font-size:1px;line-height:1px;">${pre}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="${C.canvas}" style="background-color:${C.canvas};">
<tr><td align="center" style="padding:32px 12px;background-color:${C.canvas};">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="${C.card}" style="width:100%;max-width:600px;background-color:${C.card};border:1px solid ${C.line};border-radius:14px;border-collapse:separate;">
    <tr><td height="4" style="height:4px;background-color:${C.brand};border-radius:14px 14px 0 0;font-size:0;line-height:0;">&nbsp;</td></tr>
    <tr><td class="ks-pad" style="padding:24px 40px 20px;background-color:${C.card};border-bottom:1px solid ${C.line};">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr>
        <td valign="middle" style="font-family:${FONT};">
          <table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr>
            <td width="30" height="30" align="center" valign="middle" bgcolor="${C.brand}" style="width:30px;height:30px;background-color:${C.brand};border-radius:9px;font-family:${FONT};font-size:17px;line-height:30px;font-weight:800;color:${C.white};white-space:nowrap;">${BRAND_MARK.initial}<span style="display:inline-block;width:5px;height:5px;margin-left:1px;vertical-align:middle;background-color:${C.accent};border-radius:50%;font-size:0;line-height:0;">&nbsp;</span></td>
            <td style="padding-left:10px;font-family:${FONT};font-size:20px;line-height:24px;letter-spacing:-0.02em;"><span style="color:${C.ink};font-weight:700;">${BRAND_MARK.first}</span>${BRAND_MARK.rest ? ` <span style="color:${C.brandSoft};font-weight:500;">${BRAND_MARK.rest}</span>` : ""}</td>
          </tr></table>
        </td>
        ${ctx ? `<td class="ks-ctx" align="right" valign="middle" style="font-family:${FONT};font-size:13px;line-height:18px;color:${C.muted};">${ctx}</td>` : ""}
      </tr></table>
    </td></tr>
    <tr><td class="ks-pad" style="padding:36px 40px 32px;background-color:${C.card};">
      <h1 class="ks-h1" style="margin:0 0 20px;font-family:${FONT};font-size:24px;line-height:31px;font-weight:700;letter-spacing:-0.01em;color:${C.ink};">${escapeHtml(p.title)}</h1>
      ${p.bodyHtml}
    </td></tr>
    <tr><td class="ks-pad" style="padding:20px 40px 28px;background-color:${C.panel};border-top:1px solid ${C.line};border-radius:0 0 14px 14px;">
      ${p.footer.map((l) => `<p style="${P_SMALL}">${escapeHtml(l)}</p>`).join("\n      ")}
      <p style="margin:14px 0 0;font-family:${FONT};font-size:12px;line-height:18px;color:${C.muted};"><strong style="color:${C.ink};">${escapeHtml(BRAND_NAME)}</strong> · ${escapeHtml(BRAND_TAGLINE)}</p>
    </td></tr>
  </table>
</td></tr>
</table>
</body>
</html>`;
}

type TextParts = {
  title: string;
  paragraphs: string[];
  ctas: Array<{ label: string; url: string }>;
  footer: string[];
};

function textBody(t: TextParts): string {
  const lines = [
    BRAND_NAME,
    "",
    t.title,
    "",
    ...t.paragraphs.flatMap((p) => [p, ""]),
    ...t.ctas.flatMap((c) => [`${c.label}:`, safeHref(c.url), ""]),
    "--",
    ...t.footer,
    "",
    BRAND_FOOTER,
  ];
  return lines.join("\n");
}

/**
 * Arma un mail completo. `paragraphs` son TEXTO PLANO (se escapan para el html
 * y van tal cual al texto); `htmlParagraphs` permite resaltar partes con
 * `<strong>` armadas con datos ya escapados, y debe decir lo mismo.
 *
 * PL-2 (integración): se exporta para que `templates-account/-billing/-support`
 * tengan EL MISMO layout (antes cada sesión había copiado uno propio). Para eso:
 *  - `ctas` puede ir vacío (el mail del código de 2FA no lleva links a propósito;
 *    la respuesta a un lead tampoco): sin botón no hay link de respaldo;
 *  - `bodyBlocksHtml` reemplaza a los párrafos del html cuando hace falta un bloque
 *    que no es un párrafo (el código en monoespaciada, una cita). Cada bloque YA
 *    escapado por quien lo arma; el texto plano sigue saliendo de `paragraphs`.
 */
export function compose(p: {
  subject: string;
  preheader: string;
  context: string | null;
  title: string;
  paragraphs: string[];
  htmlParagraphs?: string[];
  bodyBlocksHtml?: string[];
  ctas: Array<{ label: string; url: string; variant?: "primary" | "secondary" }>;
  afterCta?: string[];
  footer: string[];
}): RenderedEmail {
  const parasHtml = p.bodyBlocksHtml
    ? p.bodyBlocksHtml.join("\n")
    : (p.htmlParagraphs ?? p.paragraphs.map(escapeHtml)).map(para).join("\n");
  const buttons = p.ctas.map((c) => button(c.url, c.label, c.variant ?? "primary")).join("\n");
  const after = (p.afterCta ?? []).map((l) => `<p style="margin:20px 0 0;font-family:${FONT};font-size:14px;line-height:22px;color:${C.muted};">${escapeHtml(l)}</p>`).join("\n");
  const fallback = p.ctas.length > 0 ? fallbackLink(p.ctas[0].url) : "";
  const bodyHtml = `${parasHtml}\n${buttons}\n${after}\n${fallback}`;
  return {
    subject: subjectLine(p.subject),
    html: layout({ preheader: p.preheader, context: p.context, title: p.title, bodyHtml, footer: p.footer }),
    text: textBody({
      title: p.title,
      paragraphs: [...p.paragraphs, ...(p.afterCta ?? [])],
      ctas: p.ctas,
      footer: p.footer,
    }),
  };
}

export const strong = (s: string) => `<strong style="color:${C.ink};font-weight:600;">${escapeHtml(s)}</strong>`;

const NOT_EXPECTED = "Si no esperabas este mail, podés ignorarlo: no se va a hacer ningún cambio.";

// ── Las 8 plantillas de C-IAM1 + las 3 de Plataforma (BO2) ────────────────────────────────────────────────

export function staffInviteEmail(p: {
  tenantName: string;
  inviterName: string | null;
  roleLabel: string;
  url: string;
  expiresAt: Date;
}): RenderedEmail {
  const tenant = plain(p.tenantName);
  const inviter = plain(p.inviterName);
  const role = plain(p.roleLabel);
  const lead = inviter
    ? `${inviter} te invitó a sumarte a ${tenant} en ${BRAND_NAME} como ${role}.`
    : `Te invitaron a sumarte a ${tenant} en ${BRAND_NAME} como ${role}.`;
  const leadHtml = inviter
    ? `${strong(inviter)} te invitó a sumarte a ${strong(tenant)} en ${BRAND_NAME} como ${strong(role)}.`
    : `Te invitaron a sumarte a ${strong(tenant)} en ${BRAND_NAME} como ${strong(role)}.`;
  const second = "Aceptá la invitación para crear tu acceso. Vas a poder ver la agenda y trabajar con el resto del equipo.";
  const expiry = formatExpiryAR(p.expiresAt);
  return compose({
    subject: inviter ? `${inviter} te invitó a ${tenant} en ${BRAND_NAME}` : `Te invitaron a ${tenant} en ${BRAND_NAME}`,
    preheader: `Aceptá la invitación antes del ${expiry}.`,
    context: tenant,
    title: `Te invitaron a ${BRAND_NAME}`,
    paragraphs: [lead, second],
    htmlParagraphs: [leadHtml, escapeHtml(second)],
    ctas: [{ label: "Aceptar invitación", url: p.url }],
    footer: [
      `Te llegó este mail porque alguien de ${tenant} te invitó a su equipo en ${BRAND_NAME}.`,
      `La invitación vence el ${expiry} (hora de Argentina). Si venció, pedile a ${tenant} que te la reenvíe.`,
      NOT_EXPECTED,
    ],
  });
}

/**
 * ES4 S24v: con `fallbackUrl` el mail lleva DOS links. El magic link (`url`) lo emite GoTrue y vence en 1 hora
 * (`SUPABASE_LINK_TTL_COPY`); la invitación (token de `/portal/vincular?t=`) vale 7 días. Sin el segundo link, quien
 * abría el mail al otro día tenía un botón vencido y una invitación todavía vigente que no podía usar (riesgo 2 del
 * brief). El de respaldo lleva a la página, que pide entrar con el mismo email y vincula con un clic.
 */
export function portalInviteEmail(p: { tenantName: string; url: string; fallbackUrl?: string }): RenderedEmail {
  const tenant = plain(p.tenantName);
  const second = "Desde tu portal podés ver tus turnos y la información que el consultorio comparte con vos.";
  const paragraphs = [`${tenant} te dio acceso a tu portal de paciente.`, second];
  const htmlParagraphs = [`${strong(tenant)} te dio acceso a tu portal de paciente.`, escapeHtml(second)];
  const ctas: Array<{ label: string; url: string; variant?: "primary" | "secondary" }> = [
    { label: "Entrar a mi portal", url: p.url },
  ];
  if (p.fallbackUrl) {
    const twoLinks =
      `El botón «Entrar a mi portal» te hace entrar directo y vence en ${SUPABASE_LINK_TTL_COPY}. ` +
      "Si ya venció, usá el segundo: vale 7 días y te pide entrar con este mismo email.";
    paragraphs.push(twoLinks);
    htmlParagraphs.push(escapeHtml(twoLinks));
    ctas.push({ label: "Si el primero venció, entrá desde acá", url: p.fallbackUrl, variant: "secondary" });
  }
  return compose({
    subject: `${tenant} te dio acceso a tu portal de paciente`,
    preheader: "Entrá a tu portal para ver tus turnos.",
    context: tenant,
    title: "Tu portal de paciente",
    paragraphs,
    htmlParagraphs,
    ctas,
    footer: [
      `Te llegó este mail porque ${tenant} te registró como paciente en ${BRAND_NAME}.`,
      p.fallbackUrl
        ? `La invitación vale 7 días. Si venció, pedile a ${tenant} que te la reenvíe.`
        : "Por seguridad, el link vence. Si venció, podés pedir uno nuevo desde la pantalla de ingreso del portal.",
      NOT_EXPECTED,
    ],
  });
}

export function portalMagicLinkEmail(p: { tenantName: string | null; url: string }): RenderedEmail {
  const tenant = plain(p.tenantName);
  const lead = tenant
    ? `Usá este link para entrar a tu portal de paciente de ${tenant}.`
    : "Usá este link para entrar a tu portal de paciente.";
  const leadHtml = tenant
    ? `Usá este link para entrar a tu portal de paciente de ${strong(tenant)}.`
    : escapeHtml(lead);
  const ttl = `El link vence en ${SUPABASE_LINK_TTL_COPY} y sirve una sola vez.`;
  return compose({
    subject: "Tu link para entrar al portal",
    preheader: ttl,
    context: tenant || "Portal de paciente",
    title: "Tu link para entrar al portal",
    paragraphs: [lead, ttl],
    htmlParagraphs: [leadHtml, escapeHtml(ttl)],
    ctas: [{ label: "Entrar a mi portal", url: p.url }],
    footer: [
      "Te llegó este mail porque alguien pidió un link de ingreso al portal con este email.",
      `${ttl} Si venció, pedí uno nuevo desde la pantalla de ingreso.`,
      "Si no lo pediste vos, ignorá este mail: nadie puede entrar sin este link.",
    ],
  });
}

export function emailVerificationEmail(p: { url: string }): RenderedEmail {
  const ttl = `El link vence en ${SUPABASE_LINK_TTL_COPY}.`;
  return compose({
    subject: `Confirmá tu email para ${BRAND_NAME}`,
    preheader: "Un paso más para terminar de crear tu cuenta.",
    context: null,
    title: "Confirmá tu email",
    paragraphs: ["Confirmá tu email para terminar de crear tu cuenta.", "Es un solo clic: después ya podés configurar tu consultorio."],
    ctas: [{ label: "Confirmar mi email", url: p.url }],
    footer: [
      `Te llegó este mail porque alguien creó una cuenta en ${BRAND_NAME} con este email.`,
      `${ttl} Si venció, pedí uno nuevo desde la pantalla de ingreso.`,
      "Si no fuiste vos, ignorá este mail: la cuenta no se activa sin confirmar.",
    ],
  });
}

export function passwordResetEmail(p: { url: string }): RenderedEmail {
  const ttl = `El link vence en ${SUPABASE_LINK_TTL_COPY} y sirve una sola vez.`;
  return compose({
    subject: `Restablecé tu contraseña de ${BRAND_NAME}`,
    preheader: "Elegí una contraseña nueva para tu cuenta.",
    context: null,
    title: "Restablecé tu contraseña",
    paragraphs: ["Pediste restablecer tu contraseña.", "Tocá el botón para elegir una nueva."],
    ctas: [{ label: "Elegir contraseña nueva", url: p.url }],
    afterCta: ["Si no fuiste vos, ignorá este mail. Tu contraseña actual sigue funcionando."],
    footer: [
      `Te llegó este mail porque se pidió restablecer la contraseña de la cuenta de ${BRAND_NAME} asociada a este email.`,
      `${ttl} Si venció, pedí uno nuevo desde «¿Olvidaste tu contraseña?».`,
    ],
  });
}

export function adminPasswordResetEmail(p: { tenantName: string; url: string }): RenderedEmail {
  const tenant = plain(p.tenantName);
  const ttl = `El link vence en ${SUPABASE_LINK_TTL_COPY} y sirve una sola vez.`;
  const second = "Tocá el botón para elegir tu contraseña. Nadie del consultorio la ve ni la conoce.";
  return compose({
    subject: `Creá una contraseña nueva para ${BRAND_NAME}`,
    preheader: `${tenant} te mandó un link para crear una contraseña nueva.`,
    context: tenant,
    title: "Creá una contraseña nueva",
    paragraphs: [`${tenant} te mandó un link para crear una contraseña nueva.`, second],
    htmlParagraphs: [`${strong(tenant)} te mandó un link para crear una contraseña nueva.`, escapeHtml(second)],
    ctas: [{ label: "Crear contraseña nueva", url: p.url }],
    footer: [
      `Te llegó este mail porque alguien de ${tenant} pidió restablecer tu acceso a ${BRAND_NAME}.`,
      `${ttl} Si venció, pedile a ${tenant} uno nuevo.`,
      "Si no lo esperabas, ignorá este mail: tu contraseña actual sigue funcionando.",
    ],
  });
}

export function accountExistsEmail(p: { loginUrl: string; resetUrl: string }): RenderedEmail {
  return compose({
    subject: `Ya tenés una cuenta en ${BRAND_NAME}`,
    preheader: "Ingresá con tu contraseña o recuperala.",
    context: null,
    title: "Ya tenés una cuenta",
    paragraphs: [
      `Ya tenés una cuenta en ${BRAND_NAME} con este email.`,
      "Alguien (probablemente vos) intentó crear una cuenta nueva con esta dirección. No hace falta: ingresá con tu contraseña o, si no te la acordás, recuperala.",
    ],
    ctas: [
      { label: "Ingresar", url: p.loginUrl },
      { label: "Recuperar contraseña", url: p.resetUrl, variant: "secondary" },
    ],
    footer: [
      `Te llegó este mail porque se intentó crear una cuenta de ${BRAND_NAME} con este email.`,
      "Si no fuiste vos, ignorá este mail: tu cuenta sigue igual y nadie entró.",
    ],
  });
}

export function welcomeEmail(p: { tenantName: string; url: string }): RenderedEmail {
  const tenant = plain(p.tenantName);
  const second = "Ya podés entrar con tu email y tu contraseña.";
  return compose({
    subject: `Ya sos parte de ${tenant} en ${BRAND_NAME}`,
    preheader: "Tu acceso ya está listo.",
    context: tenant,
    title: `Te damos la bienvenida a ${BRAND_NAME}`,
    paragraphs: [`Ya sos parte de ${tenant} en ${BRAND_NAME}.`, second],
    htmlParagraphs: [`Ya sos parte de ${strong(tenant)} en ${BRAND_NAME}.`, escapeHtml(second)],
    ctas: [{ label: `Ir a ${BRAND_NAME}`, url: p.url }],
    footer: [`Te llegó este mail porque activaste tu acceso al equipo de ${tenant} en ${BRAND_NAME}.`],
  });
}

// ── Plataforma (BO2): mails del equipo de la plataforma, no de un consultorio ────────────────────────────────────

/**
 * BO2-A: alta asistida. El superadmin crea el consultorio con este email como titular; el link es de recovery
 * (lleva a /reset: elige su contraseña y entra). Antes salía `welcome`, que dice «ya podés entrar con tu
 * contraseña» a alguien que todavía no tiene.
 */
export function tenantOwnerActivationEmail(p: { tenantName: string; url: string; needsPassword?: boolean }): RenderedEmail {
  const tenant = plain(p.tenantName);
  const ttl = `El link vence en ${SUPABASE_LINK_TTL_COPY} y sirve una sola vez.`;
  // BO-Z (B7): el titular puede ser alguien que YA tiene cuenta (titular de otro consultorio): a esa persona no se le
  // pide «elegí tu contraseña» (la tiene) sino que entre. `needsPassword` lo calcula el alta (cuenta creada ahora o sin
  // confirmar). Default true: el caso histórico.
  const needsPassword = p.needsPassword ?? true;
  const second = needsPassword
    ? `Tocá el botón para elegir tu contraseña y entrar. ${ttl}`
    : `Tocá el botón para entrar al consultorio. También podés entrar con tu email y tu contraseña de siempre. ${ttl}`;
  return compose({
    subject: `Tu consultorio ${tenant} ya está en ${BRAND_NAME}`,
    preheader: needsPassword ? "Elegí tu contraseña para entrar." : "Ya podés entrar a tu consultorio nuevo.",
    context: tenant,
    title: needsPassword ? "Activá tu acceso" : "Tu consultorio nuevo está listo",
    paragraphs: [`Te dimos de alta como titular de ${tenant} en ${BRAND_NAME}.`, second],
    htmlParagraphs: [`Te dimos de alta como titular de ${strong(tenant)} en ${BRAND_NAME}.`, escapeHtml(second)],
    ctas: [{ label: needsPassword ? "Activar mi acceso" : "Entrar al consultorio", url: p.url }],
    footer: [
      `Te llegó este mail porque el equipo de ${BRAND_NAME} creó el consultorio ${tenant} con este email como titular. Si el link venció, escribinos y te mandamos otro.`,
      NOT_EXPECTED,
    ],
  });
}

/**
 * BO2-C: Plataforma → Usuarios → «Mandar link para entrar». `activation` = nunca entró (invitado o alta sin
 * terminar), `recovery` = ya entró alguna vez. Los dos llevan a /reset. Sin nombre de consultorio: lo manda
 * soporte de la plataforma (antes salía `admin_password_reset` con «{marca} te mandó…» en el lugar del consultorio).
 */
export function platformAccessLinkEmail(p: { url: string; purpose: "activation" | "recovery" }): RenderedEmail {
  const ttl = `El link vence en ${SUPABASE_LINK_TTL_COPY} y sirve una sola vez.`;
  const activation = p.purpose === "activation";
  return compose({
    subject: activation ? `Activá tu acceso a ${BRAND_NAME}` : `Tu link para volver a entrar a ${BRAND_NAME}`,
    preheader: activation ? "Elegí tu contraseña para entrar." : "Elegí una contraseña nueva para tu cuenta.",
    context: `Soporte de ${BRAND_NAME}`,
    title: activation ? "Activá tu acceso" : `Volvé a entrar a ${BRAND_NAME}`,
    paragraphs: [
      activation
        ? `El equipo de soporte de ${BRAND_NAME} te mandó un link para activar tu acceso.`
        : `El equipo de soporte de ${BRAND_NAME} te mandó un link para que vuelvas a entrar.`,
      `Tocá el botón para elegir tu contraseña. Nadie del equipo de ${BRAND_NAME} la ve ni la conoce.`,
    ],
    ctas: [{ label: activation ? "Activar mi acceso" : "Elegir contraseña nueva", url: p.url }],
    footer: [
      `Te llegó este mail porque el equipo de soporte de ${BRAND_NAME} pidió un link de acceso para la cuenta asociada a este email.`,
      `${ttl} Si venció, escribinos y te mandamos otro.`,
      activation ? NOT_EXPECTED : "Si no lo esperabas, ignorá este mail: tu contraseña actual sigue funcionando.",
    ],
  });
}

/**
 * BO2-E (decisión 3 de Martin): aviso al OWNER cuando el equipo de la plataforma entra a su consultorio «como soporte».
 * Motivo GENÉRICO a propósito: el motivo que tipea el superadmin es una nota interna (puede nombrar un paciente o
 * un ticket); el detalle, con quién y cuándo, queda en Configuración → Accesos de soporte, detrás del login.
 */
export function supportAccessEmail(p: {
  tenantName: string;
  superadminEmail: string;
  startedAt: Date;
  url: string;
}): RenderedEmail {
  const tenant = plain(p.tenantName);
  const who = plain(p.superadminEmail);
  // BO-Z (C8): «el 20 de octubre de 2026 a las 13:27» (antes «…de 2026, 13:27», que en una oración se leía mal).
  const date = p.startedAt.toLocaleDateString("es-AR", { day: "numeric", month: "long", year: "numeric", timeZone: AR_TZ });
  const time = p.startedAt.toLocaleTimeString("es-AR", { hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone: AR_TZ });
  const when = `${date} a las ${time}`;
  const lead = `El equipo de soporte de ${BRAND_NAME} (${who}) entró a ${tenant} el ${when} para ayudarte con el consultorio.`;
  const leadHtml = `El equipo de soporte de ${BRAND_NAME} (${strong(who)}) entró a ${strong(tenant)} el ${escapeHtml(when)} para ayudarte con el consultorio.`;
  const second =
    "Mientras dure el acceso, soporte ve lo mismo que un/a Secretario/a (nada de historia clínica) y solo puede cambiar la Configuración. Todo lo que hace queda registrado.";
  return compose({
    subject: `Soporte de ${BRAND_NAME} entró a ${tenant}`,
    preheader: `Podés ver el detalle en ${pathHintText(PATH_HINTS["accesos-soporte"])}.`,
    context: tenant,
    title: "Soporte entró a tu consultorio",
    paragraphs: [lead, second],
    htmlParagraphs: [leadHtml, escapeHtml(second)],
    ctas: [{ label: "Ver accesos de soporte", url: p.url }],
    // CF5-X (E5, UX §4): sin «Configuración → …»; el lugar es el del botón (misma URL absoluta).
    afterCta: [`Los vas a encontrar en ${pathHintText(PATH_HINTS["accesos-soporte"])}: cada uno con el motivo y cuándo terminó.`],
    footer: [
      `Te llegó este mail porque sos titular de ${tenant} en ${BRAND_NAME} y el equipo de soporte entró a ayudarte.`,
      "Si no pediste ayuda, respondé este mail y lo revisamos.",
    ],
  });
}

// ── Cron (BO5-A): mails que dispara un job diario, sin Actor ─────────────────────────────────────────────────

/**
 * BO5-A: recordatorio de fin de prueba al OWNER (BO-D1/2: 14 días PRO, después 7 de gracia). `daysLeft` es el de
 * `tenantAccessFor` (contando hoy; 1 = hoy es el último día), así el mail dice lo mismo que la banda de la app.
 * SIN precios ni planes inventados. PL-Z M9: desde PL el siguiente paso es elegir el plan en Configuración → Plan y
 * uso (antes «Escribinos para seguir», cuando no había autogestión); responder el mail igual llega a
 * `EMAIL_REPLY_TO` (lo pone `sendEmail`). Tampoco promete un corte: con
 * `TENANT_ACCESS_ENFORCEMENT=banner` (el default de hoy) nada se bloquea, por eso «puede pasar a modo lectura».
 */
export function trialReminderEmail(p: { tenantName: string; daysLeft: number; expired: boolean; url: string }): RenderedEmail {
  const tenant = plain(p.tenantName);
  const n = Math.max(1, Math.floor(p.daysLeft));
  // CF5-X: el lugar en texto (el botón «Ver plan y uso» lleva a la misma pestaña, con la URL absoluta).
  const keep = `Para seguir, elegí tu plan en ${pathHintText(PATH_HINTS.plan)}. Tus datos no se pierden.`;
  let subject: string;
  let title: string;
  let lead: string;
  let leadHtml: string;
  let second: string;
  if (p.expired) {
    subject = `Tu prueba de ${BRAND_NAME} terminó`;
    title = "Tu prueba terminó";
    lead = `La prueba de ${tenant} en ${BRAND_NAME} terminó.`;
    leadHtml = `La prueba de ${strong(tenant)} en ${BRAND_NAME} terminó.`;
    second =
      (n === 1
        ? "Hoy es el último día para seguir usándolo como hasta ahora."
        : `Tenés ${n} días más para seguir usándolo como hasta ahora.`) +
      " Después, el consultorio puede pasar a modo lectura: vas a poder consultar todo, incluida la historia clínica, pero no cargar datos nuevos.";
  } else if (n === 1) {
    subject = `Tu prueba de ${BRAND_NAME} vence hoy`;
    title = "Hoy termina tu prueba";
    lead = `Hoy es el último día de la prueba de ${tenant} en ${BRAND_NAME}.`;
    leadHtml = `Hoy es el último día de la prueba de ${strong(tenant)} en ${BRAND_NAME}.`;
    second = "Si querés seguir sin interrupciones, elegí tu plan hoy.";
  } else {
    subject = `Tu prueba de ${BRAND_NAME} vence en ${n} días`;
    title = "Tu prueba está por terminar";
    lead = `La prueba de ${tenant} en ${BRAND_NAME} vence en ${n} días.`;
    leadHtml = `La prueba de ${strong(tenant)} en ${BRAND_NAME} vence en ${strong(`${n} días`)}.`;
    second = "Hasta entonces podés seguir usando todo como hasta ahora.";
  }
  return compose({
    subject,
    preheader: keep,
    context: tenant,
    title,
    paragraphs: [lead, second, keep],
    htmlParagraphs: [leadHtml, escapeHtml(second), escapeHtml(keep)],
    ctas: [{ label: "Ver plan y uso", url: p.url }],
    footer: [`Te llegó este mail porque sos titular de ${tenant} en ${BRAND_NAME} y el consultorio está en período de prueba.`],
  });
}

/** «14 de octubre de 2026» de una clave AR «YYYY-MM-DD» (mediodía AR: ningún TZ del host la corre de día). */
function formatDateKeyAR(key: string): string {
  const d = new Date(`${key}T12:00:00-03:00`);
  if (Number.isNaN(d.getTime())) return plain(key);
  return d.toLocaleDateString("es-AR", { day: "numeric", month: "long", year: "numeric", timeZone: AR_TZ });
}

/**
 * BO5-A: resumen diario de `/plataforma/salud` a los superadmins activos. Solo CONTEOS: ni emails ni nombres de
 * consultorios (el mail sale de la plataforma y queda en buzones que no controlamos; el detalle está detrás del
 * login con MFA). Sale solo los días con algún conteo > 0 (lo decide el job).
 */
export function platformHealthDigestEmail(p: {
  dateKey: string;
  lines: ReadonlyArray<{ label: string; count: number }>;
  unavailable: readonly string[];
  url: string;
}): RenderedEmail {
  const date = formatDateKeyAR(p.dateKey);
  const total = p.lines.reduce((a, l) => a + l.count, 0);
  const lead = `Esto es lo que encontraron hoy los controles de salud de la plataforma (${date}):`;
  const items = p.lines.map((l) => `${plain(l.label)}: ${l.count}`);
  const itemsHtml = p.lines.map((l) => `${escapeHtml(plain(l.label))}: ${strong(String(l.count))}`);
  const missing = p.unavailable.length ? [`No se pudo revisar: ${p.unavailable.map(plain).join(", ")}.`] : [];
  return compose({
    subject: `Salud de ${BRAND_NAME}: ${total} ${total === 1 ? "caso" : "casos"} para revisar (${date})`,
    preheader: "Resumen diario de cuentas y consultorios para revisar.",
    context: "Plataforma",
    title: "Resumen de salud",
    paragraphs: [lead, ...items, ...missing],
    htmlParagraphs: [escapeHtml(lead), ...itemsHtml, ...missing.map(escapeHtml)],
    ctas: [{ label: "Ver salud de la plataforma", url: p.url }],
    footer: [
      `Te llegó este mail porque sos superadmin de ${BRAND_NAME}. Sale solo los días en que hay algo para revisar.`,
    ],
  });
}

// ── Export (BO5-C): Plataforma le pide al titular que descargue él sus datos ─────────────────────────────────

/**
 * BO5-C: mail al OWNER cuando Plataforma pide el export (plan §19.5: el superadmin nunca baja PHI, solo le pide al
 * titular que la descargue él). Sin datos del consultorio más allá del nombre. Nació con HTML propio en
 * `lib/tenant-export-logic.ts` porque `compose` no se exporta; el integrador lo movió acá para que use el layout
 * de la casa (escape de `plain`, `subjectLine` sin saltos, `safeHref` en el botón y el link de respaldo).
 */
export function tenantExportRequestEmail(p: { tenantName: string; url: string }): RenderedEmail {
  const tenant = plain(p.tenantName);
  const lead = `El equipo de ${BRAND_NAME} te pide que descargues el export de los datos de ${tenant}.`;
  const leadHtml = `El equipo de ${BRAND_NAME} te pide que descargues el export de los datos de ${strong(tenant)}.`;
  // BO-Z (B6): sin «el botón aparece en la pantalla que ves al entrar»: con varios consultorios esa pantalla podía
  // ser la de otro. El botón del mail lleva directo a ESTE consultorio (`&tenant=<id>`, lib/platform-export-request.ts).
  // GA SET-2X: el texto decía «Exportar datos» (el rótulo viejo) y, entre paréntesis, «Respaldo y exportación» (el de
  // `PATH_HINTS`, renombrado en SET-1): dos nombres para el mismo lugar. Ahora el lugar sale solo del registro.
  const how = `Tocá el botón para ir directo al export de este consultorio (también lo encontrás en ${pathHintText(PATH_HINTS.exportar)}).`;
  const what = `El archivo trae pacientes, turnos, pagos, planes e historia clínica: lo descargás vos y el equipo de ${BRAND_NAME} no lo ve.`;
  return compose({
    subject: `Descargá el export de ${tenant}`,
    preheader: `Descargá vos el export de tus datos: el equipo de ${BRAND_NAME} no lo ve.`,
    context: tenant,
    title: "Descargá el export de tu consultorio",
    paragraphs: [lead, how, what],
    htmlParagraphs: [leadHtml, escapeHtml(how), escapeHtml(what)],
    ctas: [{ label: `Ir a ${PATH_HINTS.exportar.label}`, url: p.url }],
    footer: [
      `Te llegó este mail porque sos titular de ${tenant} en ${BRAND_NAME}.`,
      "Si no esperabas este pedido, respondé este mail.",
    ],
  });
}

// ── Documento compartido con el paciente (FC-2d, T4 §24.5, C-FC6) ─────────────────────────────────────────────

/**
 * FC-2d: aviso al paciente de que tiene un documento nuevo (o actualizado) en su portal. Decisión 4 de Martin (§24.1):
 * **sin datos clínicos**. Ni el título de la ficha (puede ser «Lumbalgia» o «Post quirúrgico de LCA»), ni la fecha de
 * la atención, ni el profesional: el mail lo lee cualquiera con acceso al buzón (una casilla compartida en la familia,
 * el celular desbloqueado) y viaja por proveedores de terceros. Lo clínico se ve solo adentro del portal, con sesión
 * verificada. La firma no recibe nada clínico a propósito: así un cambio futuro no puede colarlo por descuido.
 *
 * `replaced` = se volvió a compartir una ficha ya compartida (el documento viejo quedó `REPLACED`): otro asunto, para
 * que el paciente no crea que es un documento distinto.
 */
export function portalDocumentEmail(p: { tenantName: string; url: string; replaced: boolean }): RenderedEmail {
  const tenant = plain(p.tenantName);
  const lead = `${tenant} compartió un documento con vos.`;
  const leadHtml = `${strong(tenant)} compartió un documento con vos.`;
  const second = "Lo podés ver y descargar desde tu portal de paciente.";
  // T4-Z (revisor b): «en tu portal» en el asunto nuevo, como el de «actualizó»: sin eso el asunto no dice dónde está
  // el documento y parece un adjunto que no vino (o un phishing).
  return compose({
    subject: p.replaced ? `${tenant} actualizó un documento en tu portal` : `Tenés un documento nuevo de ${tenant} en tu portal`,
    preheader: "Entrá a tu portal de paciente para verlo.",
    context: tenant,
    title: p.replaced ? "Documento actualizado" : "Documento nuevo",
    paragraphs: [lead, second],
    htmlParagraphs: [leadHtml, escapeHtml(second)],
    ctas: [{ label: "Ver mis documentos", url: p.url }],
    footer: [
      "Por tu privacidad, este mail no incluye el contenido: entrá a tu portal para verlo.",
      `Te llegó este mail porque tenés un portal de paciente en ${tenant}.`,
    ],
  });
}

/**
 * T4-Y (T5a, decisión de Martin 22-oct: «Estaría bueno que se le avise al paciente que la ficha fue modificada y que
 * debe solicitarla nuevamente»): anular una ficha compartida (la raíz, o una enmienda que iba en el documento de su
 * raíz, T4Z-M1) revoca el documento y el paciente deja de verlo en el portal sin explicación. Este aviso se lo dice.
 *
 * Mismas reglas que `portalDocumentEmail`: la firma recibe solo consultorio y URL. Ni el título, ni la fecha, ni el
 * profesional y sobre todo **ni el motivo de anulación**, que es texto libre del profesional y puede ser clínico
 * («paciente equivocado», «diagnóstico erróneo»). «Fue modificado» es deliberadamente vago: no dice «anulada».
 * El CTA va a Documentos: si el consultorio lo vuelve a compartir, aparece ahí.
 */
export function portalDocumentRevokedEmail(p: { tenantName: string; url: string }): RenderedEmail {
  const tenant = plain(p.tenantName);
  const lead = `Un documento que ${tenant} había compartido con vos ya no está disponible porque fue modificado.`;
  const leadHtml = `Un documento que ${strong(tenant)} había compartido con vos ya no está disponible porque fue modificado.`;
  const second = "Si lo necesitás, pedíselo nuevamente al consultorio.";
  return compose({
    subject: `${tenant} actualizó un documento de tu portal`,
    preheader: "Un documento de tu portal ya no está disponible.",
    context: tenant,
    title: "Documento no disponible",
    paragraphs: [lead, second],
    htmlParagraphs: [leadHtml, escapeHtml(second)],
    ctas: [{ label: "Ir a mis documentos", url: p.url }],
    footer: [
      "Por tu privacidad, este mail no incluye el contenido del documento.",
      `Te llegó este mail porque tenés un portal de paciente en ${tenant}.`,
    ],
  });
}

// ── PP (§33, K-MAIL): mails al paciente con la marca DEL CONSULTORIO (D-PP-21) y el código del portal (PP0-d) ────────

/**
 * Colores de un consultorio para el mail. Hex LITERALES (los clientes de mail no leen `var(--sky-700)`), copiados de
 * `[data-palette]` en `app/globals.css`; `tests/unit/pp-k-mail.test.ts` [PP-KMAIL14] los compara con el CSS, así una
 * paleta retocada allá no deja el mail con el color viejo. Mismo papel que en la app: `brand` = sky-700 (botón, links,
 * barra de arriba; texto blanco encima ≥ 4.5:1 en las cinco), `brandSoft` = sky-500 (borde del secundario), `line` =
 * sky-200 (filetes), `soft` = sky-50 (fondo de la tarjeta del turno), `panel` = `--bg-panel` (pie y link de respaldo).
 */
export type EmailPalette = { brand: string; brandSoft: string; line: string; soft: string; panel: string };

export const EMAIL_PALETTES: Record<AppPalette, EmailPalette> = {
  sky: { brand: C.brand, brandSoft: C.brandSoft, line: C.line, soft: "#f3f8fe", panel: C.panel },
  mint: { brand: "#166e48", brandSoft: "#2ea570", line: "#b7e7d2", soft: "#eefbf6", panel: "#f4faf6" },
  coral: { brand: "#7c3618", brandSoft: "#c9622e", line: "#f4c9ac", soft: "#fdf4ee", panel: "#fcf4ed" },
  violet: { brand: "#2e1a7c", brandSoft: "#5f40c7", line: "#cbc1f6", soft: "#f3f1fe", panel: "#f5f2fc" },
  tmp: { brand: "#1f5a80", brandSoft: "#53a0aa", line: "#c6e3e7", soft: "#f1f8f9", panel: "#f4f9fa" },
};

/** La paleta del consultorio (`Tenant.palette`); un valor vacío o desconocido cae a la de siempre, como `paletteAttr`. */
export function emailPaletteFor(raw: string | null | undefined): EmailPalette {
  return EMAIL_PALETTES[isAppPalette(raw) ? raw : DEFAULT_PALETTE];
}

/**
 * Crédito de la plataforma en los mails del consultorio (decisión 4 de Martin, 10-nov): «en texto chico», SOLO al pie
 * (el encabezado es del consultorio). Sale de `BRAND_NAME`, como el pie del turnero y de la sede.
 */
export const CLINIC_MAIL_CREDIT = `Turnos online con ${BRAND_NAME}`;

/**
 * Marca del consultorio para el mail. `logoUrl` ABSOLUTA y pública (`/<slug>/logo?v=…`, ADR-038 + D-PP-15): el bucket
 * es privado y una URL firmada vence antes de que el paciente abra el mail. `whatsappE164` ya normalizado
 * (`toWhatsAppE164` de `lib/phone.ts`: `+549…` o un extranjero, D-TEL-3); `phone` tal como lo cargó el consultorio. `address` = la de la sede del turno.
 */
export type EmailClinicBrand = {
  name: string;
  logoUrl?: string | null;
  palette?: string | null;
  whatsappE164?: string | null;
  phone?: string | null;
  address?: string | null;
};

/** `https://wa.me/<dígitos>` de un E.164 válido (8 a 15 dígitos); `null` si no lo es (nunca un link a cualquier cosa). */
export function whatsAppHref(e164: string | null | undefined): string | null {
  const v = (e164 ?? "").trim();
  return /^\+\d{8,15}$/.test(v) ? `https://wa.me/${v.slice(1)}` : null;
}

/** `tel:` con solo dígitos (y el `+` inicial si lo había). `safeHref` no deja pasar `tel:`: por eso va aparte. */
export function telHref(phone: string | null | undefined): string | null {
  const v = (phone ?? "").trim();
  const digits = v.replace(/\D/g, "");
  if (digits.length < 6 || digits.length > 15) return null;
  return `tel:${v.startsWith("+") ? "+" : ""}${digits}`;
}

/** Iniciales para el cuadro sin logo: la primera letra (o dígito) del nombre, en mayúscula. */
function clinicInitial(name: string): string {
  const m = name.match(/[\p{L}\p{N}]/u);
  return m ? m[0].toLocaleUpperCase("es-AR") : "·";
}

/** Botón con la paleta del consultorio. `href` CRUDO (se valida y escapa en `button`). */
export function clinicButton(href: string, label: string, pal: EmailPalette, variant: "primary" | "secondary" = "primary"): string {
  return button(href, label, variant, pal);
}

/** Link de texto con la paleta (calendario, mapa). `href` YA validado por quien llama; acá se escapa. */
export function clinicTextLink(href: string, label: string, pal: EmailPalette): string {
  return `<a href="${escapeHtml(href)}" target="_blank" rel="noopener" style="color:${pal.brand};font-weight:600;text-decoration:underline;">${escapeHtml(label)}</a>`;
}

/** «Kinesio Palermo · Gorriti 4870 · WhatsApp +549… · Tel. 011 …» del pie, en texto plano (la versión texto). */
function clinicContactText(c: EmailClinicBrand): string {
  const wa = whatsAppHref(c.whatsappE164);
  const tel = telHref(c.phone);
  return [
    plain(c.name),
    plain(c.address),
    wa ? `WhatsApp ${formatPhone(plain(c.whatsappE164))}` : "", // claim-ok: lib/clinic-site-settings-schemas.ts:13
    tel ? `Tel. ${plain(c.phone)}` : "",
  ]
    .filter(Boolean)
    .join(" · ");
}

function clinicContactHtml(c: EmailClinicBrand, pal: EmailPalette): string {
  const wa = whatsAppHref(c.whatsappE164);
  const tel = telHref(c.phone);
  const link = (href: string, label: string) =>
    `<a href="${escapeHtml(href)}" style="color:${pal.brand};text-decoration:underline;">${escapeHtml(label)}</a>`;
  return [
    `<strong style="color:${C.body};">${escapeHtml(plain(c.name))}</strong>`,
    plain(c.address) ? escapeHtml(plain(c.address)) : "",
    wa ? `WhatsApp ${link(wa, formatPhone(plain(c.whatsappE164)))}` : "", // claim-ok: lib/clinic-site-settings-schemas.ts:13
    tel ? `Tel. ${link(tel, plain(c.phone))}` : "",
  ]
    .filter(Boolean)
    .join(" · ");
}

/**
 * Layout del mail CON LA MARCA DEL CONSULTORIO (D-PP-21). Mismas reglas que `layout` (tabla de 600 px, estilos inline,
 * `color-scheme: light`, sin fuentes web ni píxeles de seguimiento) con tres cambios:
 *  - Encabezado = el consultorio: su logo de 40 px (si tiene) + su nombre en texto. El nombre va SIEMPRE en texto: con
 *    las imágenes bloqueadas (default de muchos clientes) el logo no se ve y el mail tiene que decir de quién es. Sin
 *    logo, un cuadro con la inicial en el color de su paleta. Nada de la marca de la plataforma arriba (decisión 4).
 *  - Barra de arriba, rótulo, botones y links con la paleta del consultorio.
 *  - Pie: contacto del consultorio (dirección, WhatsApp y teléfono, E4) y el crédito en texto chico, último.
 * El logo es la ÚNICA imagen y no es un píxel: la URL es pública e igual para todos los mails del consultorio (no
 * identifica al paciente ni al mail).
 */
function clinicLayout(p: {
  preheader: string;
  clinic: EmailClinicBrand;
  pal: EmailPalette;
  logo: string | null;
  eyebrow: string | null;
  title: string;
  bodyHtml: string;
  footer: string[];
  credit: boolean;
}): string {
  const pre = escapeHtml(p.preheader.slice(0, 110));
  const name = escapeHtml(plain(p.clinic.name));
  const pal = p.pal;
  const mark = p.logo
    ? `<img src="${escapeHtml(p.logo)}" width="40" height="40" alt="${name}" style="display:block;width:40px;height:40px;border:0;border-radius:10px;background-color:${C.white};" />`
    : `<table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr><td width="40" height="40" align="center" valign="middle" bgcolor="${pal.brand}" style="width:40px;height:40px;background-color:${pal.brand};border-radius:10px;font-family:${FONT};font-size:19px;line-height:40px;font-weight:800;color:${C.white};">${escapeHtml(clinicInitial(plain(p.clinic.name)))}</td></tr></table>`;
  const eyebrow = p.eyebrow
    ? `<p style="margin:0 0 6px;font-family:${FONT};font-size:14px;line-height:20px;font-weight:600;color:${pal.brand};">${escapeHtml(p.eyebrow)}</p>`
    : "";
  return `${emailHead(p.title)}
<body style="margin:0;padding:0;background-color:${C.canvas};-webkit-text-size-adjust:100%;-ms-text-size-adjust:100%;">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;color:${C.canvas};font-size:1px;line-height:1px;">${pre}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="${C.canvas}" style="background-color:${C.canvas};">
<tr><td align="center" style="padding:32px 12px;background-color:${C.canvas};">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="${C.card}" style="width:100%;max-width:600px;background-color:${C.card};border:1px solid ${pal.line};border-radius:14px;border-collapse:separate;">
    <tr><td height="4" style="height:4px;background-color:${pal.brand};border-radius:14px 14px 0 0;font-size:0;line-height:0;">&nbsp;</td></tr>
    <tr><td class="ks-pad" style="padding:22px 40px 18px;background-color:${C.card};border-bottom:1px solid ${pal.line};">
      <table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr>
        <td width="40" valign="middle" style="width:40px;">${mark}</td>
        <td valign="middle" style="padding-left:12px;font-family:${FONT};font-size:18px;line-height:24px;font-weight:700;letter-spacing:-0.02em;color:${C.ink};">${name}</td>
      </tr></table>
    </td></tr>
    <tr><td class="ks-pad" style="padding:32px 40px 32px;background-color:${C.card};">
      ${eyebrow}
      <h1 class="ks-h1" style="margin:0 0 20px;font-family:${FONT};font-size:24px;line-height:31px;font-weight:700;letter-spacing:-0.01em;color:${C.ink};">${escapeHtml(p.title)}</h1>
      ${p.bodyHtml}
    </td></tr>
    <tr><td class="ks-pad" style="padding:20px 40px 24px;background-color:${pal.panel};border-top:1px solid ${pal.line};border-radius:0 0 14px 14px;">
      <p style="${P_SMALL}">${clinicContactHtml(p.clinic, pal)}</p>
      ${p.footer.map((l) => `<p style="${P_SMALL}">${escapeHtml(l)}</p>`).join("\n      ")}
      ${p.credit ? `<p style="margin:14px 0 0;font-family:${FONT};font-size:11px;line-height:16px;color:${C.muted};">${escapeHtml(CLINIC_MAIL_CREDIT)}</p>` : ""}
    </td></tr>
  </table>
</td></tr>
</table>
</body>
</html>`;
}

/**
 * `compose` con la marca del consultorio (D-PP-21). Mismo contrato de escape que `compose`: `paragraphs` y `afterCta`
 * son TEXTO PLANO (van tal cual a la versión texto); `bodyBlocksHtml` y `afterCtaHtml` son su versión html, con cada
 * dato de afuera YA escapado por quien los arma, y tienen que decir lo mismo. La versión texto arranca con el nombre
 * del consultorio y termina con el crédito (el mismo orden que el html).
 *
 * `credit: false` solo para un mail del consultorio que no sea de turnos (hoy no hay ninguno): el crédito dice
 * «Turnos online», así que en otro tipo de mail no tendría sentido.
 */
export function composeClinic(p: {
  clinic: EmailClinicBrand;
  subject: string;
  preheader: string;
  eyebrow?: string | null;
  title: string;
  paragraphs: string[];
  bodyBlocksHtml: string[];
  ctas: Array<{ label: string; url: string; variant?: "primary" | "secondary" }>;
  afterCta?: string[];
  afterCtaHtml?: string[];
  footer: string[];
  credit?: boolean;
}): RenderedEmail {
  const pal = emailPaletteFor(p.clinic.palette);
  const credit = p.credit ?? true;
  const logoHref = p.clinic.logoUrl ? safeHref(p.clinic.logoUrl) : "#";
  const logo = logoHref === "#" ? null : logoHref;
  const ctas = p.ctas.filter((c) => safeHref(c.url) !== "#");
  const buttons = ctas.map((c) => button(c.url, c.label, c.variant ?? "primary", pal)).join("\n");
  const fallback = ctas.length > 0 ? fallbackLink(ctas[0].url, pal) : "";
  const bodyHtml = [...p.bodyBlocksHtml, buttons, ...(p.afterCtaHtml ?? []), fallback].filter(Boolean).join("\n");
  const contact = clinicContactText(p.clinic);
  const text = [
    plain(p.clinic.name),
    "",
    p.title,
    "",
    ...p.paragraphs.flatMap((x) => [x, ""]),
    ...ctas.flatMap((c) => [`${c.label}:`, safeHref(c.url), ""]),
    ...(p.afterCta ?? []).flatMap((x) => [x, ""]),
    "--",
    contact,
    ...p.footer,
    ...(credit ? ["", CLINIC_MAIL_CREDIT] : []),
  ].join("\n");
  return {
    subject: subjectLine(p.subject),
    html: clinicLayout({
      preheader: p.preheader,
      clinic: p.clinic,
      pal,
      logo,
      eyebrow: p.eyebrow ?? null,
      title: p.title,
      bodyHtml,
      footer: p.footer,
      credit,
    }),
    text,
  };
}

/**
 * PP0-d / C-PP2: código de 6 a 8 números («Email OTP Length» de Supabase; PP-ZF1/ZA-1: 8 recomendado) para entrar al
 * portal del paciente. Con la marca de la PLATAFORMA (el `compose` de
 * siempre): la cuenta del paciente es una sola para todos sus consultorios, así que el código no es «de» ninguno.
 *
 *  - El código NUNCA en el asunto ni en la vista previa: se ven en la notificación con el celular bloqueado y en los
 *    listados del proveedor (mismo criterio que `twoFactorCodeEmail`). La vista previa dice «10 minutos»: no son 3+
 *    dígitos seguidos, no se confunde con un código.
 *  - Sin links (`ctas: []`): el código es lo único que sirve, para que la PWA instalada en iPhone no dependa de abrir un
 *    link en Safari (decisión 1 de Martin), y un mail de acceso sin links no se puede «clonar» como phishing con botón.
 *  - El código va JUNTO («482913», como el prototipo) y no partido como el de la 2FA: el autocompletado de códigos de
 *    iOS/Android lo reconoce así desde el mail.
 *  - El cuerpo no nombra consultorios ni al paciente (no hay sesión todavía: lo pidió quien tipeó el email).
 */
export function portalCodeEmail(p: { code: string; minutes: number }): RenderedEmail {
  // PP-ZG (ZA-1): hasta 8, el mismo rango que `buildPortalCodeMail` e `isPortalOtpShape`. Con `.slice(0, 6)` un código de 8
  // salía cortado y el paciente no podía entrar: bloqueaba pasar «Email OTP Length» a 8.
  const digits = p.code.replace(/\D/g, "").slice(0, 8);
  const minutes = Math.max(1, Math.floor(p.minutes));
  const lead = "Escribilo en la pantalla donde pediste ingresar.";
  const validity = `Vence en ${minutes} minutos y sirve una sola vez.`;
  const safety =
    "Si no lo pediste, ignorá este mail: sin el código nadie puede entrar a tu cuenta. Nunca te lo vamos a pedir por teléfono ni por mensaje.";
  const codeBlock = `<p style="margin:8px 0 20px;padding:16px 20px;background-color:${C.panel};border:1px solid ${C.line};border-radius:10px;font-family:${MONO};font-size:32px;line-height:40px;font-weight:700;letter-spacing:0.2em;color:${C.ink};text-align:center;">${escapeHtml(digits)}</p>`;
  return compose({
    subject: "Tu código para ingresar al portal de pacientes",
    preheader: `Usalo en los próximos ${minutes} minutos. Si no lo pediste, ignorá este mail.`,
    context: "Portal de pacientes",
    title: "Tu código para ingresar",
    paragraphs: [lead, `Código: ${digits}`, validity, safety],
    bodyBlocksHtml: [para(escapeHtml(lead)), codeBlock, para(escapeHtml(validity)), para(escapeHtml(safety))],
    ctas: [],
    footer: ["Te llegó este mail porque alguien pidió ingresar al portal de pacientes con este email."],
  });
}
