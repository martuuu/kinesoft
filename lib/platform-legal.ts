"use server";

/**
 * /plataforma › Legales: el aviso de 15 días de los legales nuevos (CF6c · LEG-NOTICE, §36 Anexo C §C.4, C-LEG3 / L4 /
 * L5). La pantalla es de LEG-UI (W3b); hasta entonces las dos actions no tienen llamador (filas en
 * `tests/unit/server-surface-guard.test.ts` por handoff a INT-W2, P0C-12).
 *
 * Solo ORQUESTA (P0C-17): `requirePlatformAdmin("legal.notice")` PRIMERO (canal service, BYPASSRLS: es la única barrera;
 * además aplica el cupo de la clave, high 60 cada 10 min, y el step-up / la re-verificación de las acciones `high`) →
 * zod `.strict()` → el núcleo `lib/legal-notice-internal.ts` con `LEGAL_NEXT` del repo. Las lecturas de destinatarios
 * (equipo y pacientes con cuenta) viven en el núcleo: `lib/platform-*` no lee datos del paciente
 * (`tests/unit/platform-admin-guard.test.ts`).
 *
 * La versión a avisar es SIEMPRE la del repo (`LEGAL_NEXT`, que el push A deja `announced`): la pantalla solo manda la
 * versión que vio, para no avisar otra si un deploy la cambió entre medio. Con `LEGAL_NEXT` en `draft` (hoy) o en `null`
 * (después del push B) las dos se niegan sin leer destinatarios ni escribir.
 *
 * Sin PHI: devuelven conteos (`{ sent, failed, remaining }`) y el copy de los rechazos.
 */
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requirePlatformAdmin, type PlatformActor } from "@/lib/platform-actor";
import type { PlatformActorRef } from "@/lib/audit";
import { LEGAL_NEXT } from "@/lib/legal";
import { runLegalNoticeBatch, runLegalNoticeRetry, type LegalNoticeCounts } from "@/lib/legal-notice-internal";
import type { ActionResult } from "@/lib/validation";

const NoticeInput = z
  .object({ version: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) })
  .strict();
const INVALID = { ok: false as const, error: "Datos inválidos" };

function refOf(actor: PlatformActor): PlatformActorRef {
  return { userId: actor.userId, email: actor.email, homeTenantId: actor.homeTenantId };
}

/**
 * C-LEG3: una tanda de 40 del aviso (reserva por persona y mail). `remaining` = personas que todavía no tienen su aviso;
 * con 0 y sin fallidos pendientes de reintento (LEG-NOTICE-D3), el núcleo escribe `platform.legal.notice.completed` (lo
 * lee `pre.LEG.notice` antes del push B); si quedan fallidos, lo escribe el reintento que los entrega o los agota.
 */
export async function sendLegalNoticeBatch(raw: unknown): Promise<ActionResult<LegalNoticeCounts>> {
  const actor = await requirePlatformAdmin("legal.notice");
  const parsed = NoticeInput.safeParse(raw);
  if (!parsed.success) return INVALID;
  const r = await runLegalNoticeBatch({ actor: refOf(actor), next: LEGAL_NEXT, expectedVersion: parsed.data.version });
  if (!r.ok) return { ok: false, error: r.error };
  revalidatePath("/plataforma/legales");
  return { ok: true, data: r.data };
}

/**
 * C-LEG3: reenvía a los reservados sin `EmailLog` en `sent` (hasta 3 reenvíos por persona, y recién 10 min después de
 * la reserva o del último reenvío: puede haber otra pestaña mandándolos). `remaining` = cuántos siguen sin entrega y con
 * reenvíos disponibles.
 */
export async function retryLegalNoticeFailed(raw: unknown): Promise<ActionResult<LegalNoticeCounts>> {
  const actor = await requirePlatformAdmin("legal.notice");
  const parsed = NoticeInput.safeParse(raw);
  if (!parsed.success) return INVALID;
  const r = await runLegalNoticeRetry({ actor: refOf(actor), next: LEGAL_NEXT, expectedVersion: parsed.data.version });
  if (!r.ok) return { ok: false, error: r.error };
  revalidatePath("/plataforma/legales");
  return { ok: true, data: r.data };
}
