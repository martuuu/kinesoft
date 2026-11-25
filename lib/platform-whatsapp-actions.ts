"use server";

/**
 * GA WA2 · Plataforma › WhatsApp (diseño `wip-20/ga-wa2-design.md` §B «Plataforma (B7)», D-WA2-15): las dos acciones
 * del superadmin sobre UNA cuenta (la del consultorio o la de un profesional), sin entrar al consultorio.
 *
 *   • `platformDisconnectWhatsApp({ accountId, reason })`: «Forzar desconexión». Para cuando una cuenta está rota o
 *     mandando mal y el consultorio no responde. Corre el MISMO escritor que el botón del consultorio
 *     (`disconnect` de `lib/whatsapp/account-internal.ts`: desuscribe la app, marca DISCONNECTED, cancela la cola de
 *     ESA cuenta con `cancelQueuedInTx` y borra la credencial, todo en una tx con su audit de consultorio, que lleva el
 *     motivo y al superadmin como actor). El motivo es obligatorio: el consultorio va a preguntar por qué se le cortó.
 *   • `platformResyncWhatsAppTemplates({ accountId })`: «Resincronizar plantillas». `ensureTemplates` lista las del
 *     WABA y crea solo las que faltan (idempotente): es lo que necesita una cuenta de antes de WA2 a la que le faltan
 *     las de cancelación, sin esperar al cron.
 *
 * Molde de las actions de Plataforma (`lib/platform-site-grants.ts`): `requirePlatformAdmin(<clave>)` PRIMERO (el
 * canal service saltea la RLS: es la única barrera; el guard estático `platform-admin-guard` lo exige en cada export)
 * → zod → el escritor. No hay `tenantId` de entrada: sale de la cuenta (se lee por id) y se le pasa a los núcleos
 * como barrera (`disconnect({ accountId, tenantId })` / `ensureTemplates(accountId, { tenantId })`).
 *
 * Clave `repair.run` (medium, 30 cada 10 min): las dos son reparaciones operativas y reversibles (el consultorio
 * reconecta cuando quiera; resincronizar no borra nada), el mismo peso que las reparaciones de usuarios de
 * `lib/platform-users.ts`. No se crea una clave nueva (D-OFE-8 hizo lo mismo).
 *
 * Audit de Plataforma (`auditPlatformInTx`, fila global + fila del consultorio): va en una tx APARTE, después de que el
 * núcleo confirmó. `disconnect` abre su propia tx y no acepta una de afuera; meterlo adentro obligaría a duplicar el
 * escritor único. Si el audit de Plataforma fallara después del corte, el corte igual quedó auditado en el consultorio
 * (con el superadmin como actor y el motivo): no se pierde el rastro.
 *
 * Sin teléfonos en nada de lo que sale: ni en la respuesta ni en los payloads del audit (solo ids, el tipo de cuenta y
 * los conteos).
 */
import { z } from "zod";
import { revalidatePath } from "next/cache";
import { prismaService } from "@/lib/db";
import { requirePlatformAdmin, type PlatformActor } from "@/lib/platform-actor";
import type { PlatformActorRef } from "@/lib/platform-audit-types";
import { auditPlatformInTx } from "@/lib/audit";
import { disconnect, ensureTemplates } from "@/lib/whatsapp/account-internal";
import type { ActionResult } from "@/lib/validation";

const ref = (a: PlatformActor): PlatformActorRef => ({ userId: a.userId, email: a.email, homeTenantId: a.homeTenantId });

const AccountId = z.string().trim().min(1, "Falta la cuenta.").max(64, "Falta la cuenta.");
const DisconnectInput = z.object({
  accountId: AccountId,
  reason: z
    .string({ required_error: "Escribí el motivo." })
    .trim()
    .min(3, "Escribí el motivo (al menos 3 letras).")
    .max(200, "El motivo puede tener hasta 200 caracteres."),
});
const ResyncInput = z.object({ accountId: AccountId });

function invalid(err: z.ZodError): { ok: false; error: string; fieldErrors: Record<string, string[]> } {
  const fieldErrors = err.flatten().fieldErrors as Record<string, string[]>;
  const first = Object.values(fieldErrors).flat()[0];
  return { ok: false, error: first ?? "Datos inválidos.", fieldErrors };
}

/** La página es `force-dynamic`: revalidar la ruta hace que la respuesta de la action traiga la tabla nueva. */
function refreshPage(): void {
  try {
    revalidatePath("/plataforma/whatsapp");
  } catch {
    // Fuera de un request (tests): no hay nada que refrescar.
  }
}

const NOT_FOUND = "Esa cuenta ya no está conectada. Recargá la página.";

async function findAccount(accountId: string) {
  return prismaService.whatsAppAccount.findFirst({
    where: { id: accountId },
    select: { id: true, tenantId: true, practitionerId: true, status: true },
  });
}

/** «Forzar desconexión» con motivo. Repetir sobre una cuenta ya cortada = `NOT_FOUND`, sin audit. */
export async function platformDisconnectWhatsApp(raw: unknown): Promise<ActionResult<{ cancelledMessages: number }>> {
  const actor = await requirePlatformAdmin("repair.run");
  const parsed = DisconnectInput.safeParse(raw);
  if (!parsed.success) return invalid(parsed.error);
  const { accountId, reason } = parsed.data;

  const acc = await findAccount(accountId);
  if (!acc || acc.status === "DISCONNECTED") return { ok: false, error: NOT_FOUND };

  const r = await disconnect({ accountId: acc.id, tenantId: acc.tenantId, byUserId: actor.userId, reason });
  if (!r.ok) return { ok: false, error: NOT_FOUND };

  await prismaService.$transaction((tx) =>
    auditPlatformInTx(tx, {
      actor: ref(actor),
      affectedTenantId: acc.tenantId,
      action: "platform.whatsapp.disconnect",
      entity: "WhatsAppAccount",
      entityId: acc.id,
      payload: { reason, kind: acc.practitionerId ? "practitioner" : "clinic", cancelledMessages: r.cancelledMessages },
    })
  );
  refreshPage();
  return { ok: true, data: { cancelledMessages: r.cancelledMessages } };
}

const RESYNC_ERROR: Record<"not_found" | "mode" | "no_credential", string> = {
  not_found: "Esa cuenta no está conectada o todavía no terminó el alta: no hay plantillas que resincronizar.",
  mode: "La cuenta es de otro modo que este deploy (fake, sandbox o live): no se puede resincronizar desde acá.",
  no_credential: "La cuenta no tiene credencial guardada: el consultorio tiene que reconectar WhatsApp.",
};

/** «Resincronizar plantillas»: crea en Meta las que faltan y asienta el estado de todas. Idempotente. */
export async function platformResyncWhatsAppTemplates(raw: unknown): Promise<ActionResult<{ templates: number }>> {
  const actor = await requirePlatformAdmin("repair.run");
  const parsed = ResyncInput.safeParse(raw);
  if (!parsed.success) return invalid(parsed.error);

  const acc = await findAccount(parsed.data.accountId);
  if (!acc) return { ok: false, error: RESYNC_ERROR.not_found };

  const r = await ensureTemplates(acc.id, { tenantId: acc.tenantId });
  if (!r.ok) {
    if (r.error === "graph") {
      return { ok: false, error: `Meta rechazó el pedido (${r.errorCode}). Probá de nuevo en un rato o revisá la cuenta en el Business Manager.` };
    }
    return { ok: false, error: RESYNC_ERROR[r.error] };
  }

  await prismaService.$transaction((tx) =>
    auditPlatformInTx(tx, {
      actor: ref(actor),
      affectedTenantId: acc.tenantId,
      action: "platform.whatsapp.templates_resync",
      entity: "WhatsAppAccount",
      entityId: acc.id,
      payload: { kind: acc.practitionerId ? "practitioner" : "clinic", templates: r.templates },
    })
  );
  refreshPage();
  return { ok: true, data: { templates: r.templates } };
}
