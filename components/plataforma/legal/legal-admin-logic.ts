/**
 * CF6c · LEG-UI (W3b; §36 Anexo C §C.4, C-LEG2 / C-LEG3 / L5) · lógica pura de Plataforma › Legales: cuándo se ofrece
 * mandar el aviso, el loop de tandas y el copy. Sin I/O ni React: la usan la vista (server) y la isla de los botones
 * (cliente), y la prueba `tests/unit/render/cf6-leg-ui.test.tsx` (`[CF6-LEG-U3]`, `[CF6-LEG-U4]`).
 *
 * C-LEG3 (de la sesión): «el botón solo existe con `LEGAL_NEXT.status = "announced"` y vigencia ≥ hoy(AR) + 15 días: con
 * "draft" (hoy) la página lo explica y no ofrece enviar». La regla es LA MISMA que la del núcleo
 * (`lib/legal-notice-internal.ts`: `version < addDays(today, LEGAL_NOTICE_MIN_DAYS)` → `too_soon`), con la misma constante
 * y la misma suma de días sobre claves AR (`YYYY-MM-DD`), así la pantalla nunca ofrece algo que el server niega.
 *
 * Decisiones de la sesión (LEG-UI-D*, `wip-20/cf6c-hallazgos.md`):
 *  - D1 Aviso completo (`completedOn`) → no se ofrece «Enviar aviso»: ya salió a todos; una cuenta nueva acepta la versión
 *    vigente con el aviso de C-LEG5 en la casilla.
 *  - D2 Aviso empezado y no completo con la vigencia ya a menos de 15 días → se ofrece «Seguir mandando»
 *    (`continue_late`), con un `useConfirm` que avisa que a los que faltan les llega con menos de 15 días. CF6d ·
 *    LEG-UI-D2 (decisión de Martin del 18-nov): antes no se ofrecía nada y un aviso cortado a la mitad (una pestaña
 *    cerrada, un rechazo) quedaba trabado sin forma de terminarlo desde la pantalla, aunque el núcleo lo permitía. La
 *    protección legal no cambia: el núcleo (`lib/legal-notice-internal.ts`) exige ≥ 15 días SOLO en el primer envío (sin
 *    reservas) y deja seguir uno empezado; el push B sigue exigiendo `pre.LEG.notice` (15 días desde que el aviso quedó
 *    completo), así que mandar tarde corre la vigencia posible, no la saltea. `[CF6D-UIX4]`.
 */
import { addDays } from "@/lib/availability/day";
import { LEGAL_NOTICE_MIN_DAYS } from "@/lib/legal";
import { legalDateLong } from "@/components/legal/next/legal-next";

/** Ruta de Plataforma › Legales (el link del nav lo suma INT-W3 en `platform-nav.tsx`). */
export const LEGAL_ADMIN_PATH = "/plataforma/legales";
/** C-LEG2: la vista previa del v2, una por documento. */
export const LEGAL_PREVIEW_PATHS = {
  terminos: `${LEGAL_ADMIN_PATH}/vista-previa/terminos`,
  privacidad: `${LEGAL_ADMIN_PATH}/vista-previa/privacidad`,
} as const;

export type LegalNextView = { version: string; label: string; status: "draft" | "announced" } | null;
export type NoticeCounts = { sent: number; failed: number; remaining: number };

export type NoticeAvailability =
  | { kind: "none" }
  | { kind: "draft"; deadline: string }
  | { kind: "too_soon"; deadline: string }
  | { kind: "ready"; deadline: string }
  /** D2: empezado, no completo y con la vigencia a menos de 15 días: se puede terminar de mandar («Seguir mandando»). */
  | { kind: "continue_late"; deadline: string }
  | { kind: "completed"; completedOn: string; effectiveFrom: string };

/** Fecha larga para la UI: «3 de febrero de 2027» (de la clave AR, sin `Date`). */
export const dateLong = legalDateLong;

export const LEGAL_ADMIN_COPY = {
  noNext: "No hay una versión nueva en preparación: rige la vigente y no hay aviso que mandar.",
  // CF6c ZB-15 (W3-REV-11): sin IDs internos ni «push».
  draft:
    "La versión nueva está en borrador: el aviso se manda recién cuando esté anunciada (cuando el abogado dé el OK y se publique). Hasta entonces, revisá el texto en la vista previa.",
  readyLead:
    "Le manda un mail a cada persona del equipo y a cada paciente con cuenta, una sola vez, en tandas de 40. Si se corta, volvé a tocar «Enviar aviso»: sigue desde donde quedó y nadie lo recibe dos veces.",
  retryLead:
    "Reenvía el aviso a quienes tienen su reserva y todavía no lo recibieron (hasta 3 reenvíos por persona). Los que fallaron hace menos de 10 minutos esperan: volvé a intentar en unos minutos.",
  initialVersion: "Versión inicial: sin aviso previo",
  confirmTitle: "¿Mandar el aviso de los legales nuevos?",
  confirmMessage:
    "Sale un mail a cada persona del equipo y a cada paciente con cuenta. No se puede deshacer: quien ya lo recibió no lo vuelve a recibir.",
  sendingFirst: "Mandando la primera tanda…",
  // CF6d · LEG-UI-D2: terminar un aviso empezado cuando ya no quedan 15 días.
  sendLabel: "Enviar aviso",
  continueLabel: "Seguir mandando",
  continueConfirmTitle: "¿Seguir mandando el aviso?",
  continueConfirmMessage:
    "A los que todavía no lo recibieron les llega con menos de 15 días de anticipación. La versión nueva puede entrar en vigencia recién 15 días después de que el aviso quede completo. Quien ya lo recibió no lo vuelve a recibir.",
  sendingContinue: "Mandando a los que faltan…",
  erasureOn: "Habilitado: la supresión a pedido borra también las fichas sin historia clínica ni cobros.",
  erasureOff:
    "Apagado: la supresión a pedido borra la cuenta del portal, pero ninguna ficha de los consultorios. Se prende cuando entra en vigencia la versión 2.",
} as const;

export function tooSoonCopy(version: string, deadline: string): string {
  return `La versión nueva entra en vigencia el ${dateLong(version)}: el aviso tiene que salir al menos ${LEGAL_NOTICE_MIN_DAYS} días antes (a más tardar el ${dateLong(deadline)}). Mové la fecha de vigencia antes de mandarlo.`;
}

/**
 * D2 (`continue_late`): el texto de la tarjeta cuando el aviso empezó y ya no quedan 15 días. CF6d Z (ZB-9): decía «entra
 * en vigencia el <fecha>» y, en la misma oración, «puede entrar en vigencia recién 15 días después de que el aviso quede
 * completo»: se contradecía. La fecha es la PREVISTA; la vigencia real la fija el aviso completo.
 */
export function continueLateCopy(version: string): string {
  return `El aviso empezó a salir pero todavía no llegó a todos, y la vigencia prevista (el ${dateLong(version)}) está a menos de ${LEGAL_NOTICE_MIN_DAYS} días. Podés terminarlo con «Seguir mandando»: a los que faltan les llega con menos de ${LEGAL_NOTICE_MIN_DAYS} días, y la versión nueva entra en vigencia recién ${LEGAL_NOTICE_MIN_DAYS} días después de que el aviso quede completo.`;
}

export function readyDeadlineCopy(deadline: string): string {
  return `Tiene que salir a más tardar el ${dateLong(deadline)} (${LEGAL_NOTICE_MIN_DAYS} días antes de la vigencia).`;
}

export function completedCopy(completedOn: string, effectiveFrom: string): string {
  // ZB-15: la fecha ISO queda (es la que se anota en `LEGAL_HISTORY.noticeCompletedOn` al subir la versión), sin el nombre.
  return `El aviso quedó completo el ${dateLong(completedOn)}. La versión nueva puede entrar en vigencia desde el ${dateLong(effectiveFrom)}. Al subirla, esta fecha (${completedOn}) se anota en el historial.`;
}

/**
 * ¿Se ofrece «Enviar aviso»? `ready` solo con `announced` y `version >= today + 15` (C-LEG3 / L5); `completed` gana a
 * todo (D1). `deadline` = el último día en que el aviso puede empezar. `started` = ya hay reservas de esta versión (la
 * vista lo saca de `reserved > 0` de `getLegalNoticeStatus`): con la fecha vencida da `continue_late` (D2), la misma
 * regla del núcleo, que solo chequea la fecha en el primer envío.
 */
export function noticeAvailability(p: {
  next: LegalNextView;
  today: string;
  completedOn: string | null;
  started?: boolean;
}): NoticeAvailability {
  const { next, today, completedOn } = p;
  if (!next) return { kind: "none" };
  const deadline = addDays(next.version, -LEGAL_NOTICE_MIN_DAYS);
  if (next.status !== "announced") return { kind: "draft", deadline };
  if (completedOn) return { kind: "completed", completedOn, effectiveFrom: addDays(completedOn, LEGAL_NOTICE_MIN_DAYS) };
  if (next.version < addDays(today, LEGAL_NOTICE_MIN_DAYS)) {
    return p.started ? { kind: "continue_late", deadline } : { kind: "too_soon", deadline };
  }
  return { kind: "ready", deadline };
}

/** CF6c ZB-14: «enviados: X» en vez de «1 enviados». */
export function noticeProgressText(c: NoticeCounts): string {
  return `Mandando… enviados: ${c.sent} · fallidos: ${c.failed} · quedan: ${c.remaining}`;
}

/**
 * CF6c ZB-14 (W3-REV-8, INT-W3-D2): un rechazo (o una excepción) a mitad del loop ya no borra el progreso: queda el
 * último conteo y cómo seguir.
 */
export function noticeStoppedText(c: NoticeCounts, button: string = LEGAL_ADMIN_COPY.sendLabel): string {
  // CF6d · LEG-UI-D2: con «Seguir mandando» en pantalla, nombrar «Enviar aviso» mandaba a buscar un botón que no está.
  return `Se cortó con ${c.remaining} pendientes (enviados: ${c.sent} · fallidos: ${c.failed}). Lo enviado no se repite: volvé a tocar «${button}» y sigue desde donde quedó.`;
}

/**
 * INT-W3 (LEG-NOTICE-D3): con fallidos, el núcleo NO escribe el `completed` hasta que el reintento los entregue o agote
 * sus reenvíos; la pantalla no dice «completo» en ese caso.
 */
export function noticeDoneText(c: NoticeCounts & { stalled: boolean }, button: string = LEGAL_ADMIN_COPY.sendLabel): string {
  // ZB-14: «Salió a todos» con fallidos no era cierto; «el botón» no decía cuál.
  if (c.remaining === 0 && c.failed === 0) return `Aviso completo: enviados: ${c.sent}.`;
  if (c.remaining === 0)
    return `Se intentó con todos: enviados: ${c.sent} · fallidos: ${c.failed}. El aviso queda completo cuando los fallidos se entreguen con «Reintentar los fallidos» o se agoten sus reenvíos.`;
  return `Se frenó con ${c.remaining} pendientes (enviados: ${c.sent} · fallidos: ${c.failed}). Recargá la página y volvé a tocar «${button}».`;
}

export function retryDoneText(c: NoticeCounts): string {
  const base = `Reenviados: ${c.sent} · fallaron: ${c.failed} · siguen sin entrega: ${c.remaining}.`;
  // LEG-NOTICE-D3: el reintento que deja 0 pendientes cierra el aviso (si no queda nadie sin reserva); la vista lo muestra
  // al revalidar.
  if (c.remaining === 0) return `${base} No quedan reenvíos pendientes.`;
  return `${base} Los que fallaron hace menos de 10 minutos esperan: volvé a intentar en unos minutos.`;
}

type CallResult = { ok: true; data: NoticeCounts } | { ok: false; error: string };
export type NoticeLoopResult = { ok: true; data: NoticeCounts & { rounds: number; stalled: boolean } } | { ok: false; error: string };

/**
 * El loop de tandas (C-LEG3: «llama `sendLegalNoticeBatch` en loop por tandas mostrando `{ sent, failed, remaining }`
 * hasta 0»). Cada vuelta suma lo enviado y lo fallido y avisa el progreso. Para:
 *  - con `remaining = 0` (el núcleo ya escribió el `completed`);
 *  - con un rechazo (`ok: false`, se devuelve tal cual: la versión cambió, rate limit, etc.);
 *  - si una vuelta no avanzó (0 enviados y 0 fallidos y `remaining` no bajó: `stalled`; p. ej. otra pestaña quedó
 *    trabada a mitad de su tanda) o al llegar a `maxRounds`: nunca un loop infinito.
 * Una tanda que reservó otra pestaña vuelve con 0 enviados pero `remaining` más bajo: sigue.
 * El reintento usa el mismo loop (`mode: "retry"`): cada vuelta toma hasta 40 vencidos y la que no encuentra ninguno
 * (0 y 0) para.
 */
export async function runNoticeLoop(
  call: () => Promise<CallResult>,
  onProgress: (totals: NoticeCounts) => void,
  opts: { maxRounds?: number; initialRemaining?: number; mode?: "send" | "retry" } = {}
): Promise<NoticeLoopResult> {
  const maxRounds = opts.maxRounds ?? 500;
  const totals: NoticeCounts = { sent: 0, failed: 0, remaining: opts.initialRemaining ?? Number.POSITIVE_INFINITY };
  let rounds = 0;
  while (rounds < maxRounds) {
    const before = totals.remaining;
    const r = await call();
    rounds += 1;
    if (!r.ok) return { ok: false, error: r.error };
    totals.sent += r.data.sent;
    totals.failed += r.data.failed;
    totals.remaining = r.data.remaining;
    onProgress({ ...totals });
    if (totals.remaining === 0) return { ok: true, data: { ...totals, rounds, stalled: false } };
    // En el reintento `remaining` cuenta también a los que esperan sus 10 minutos: no baja sin reenvíos, así que solo
    // cuenta lo que salió en la vuelta.
    const moved = r.data.sent + r.data.failed > 0;
    const advanced = opts.mode === "retry" ? moved : moved || r.data.remaining < before;
    if (!advanced) return { ok: true, data: { ...totals, rounds, stalled: true } };
  }
  return { ok: true, data: { ...totals, rounds, stalled: true } };
}
