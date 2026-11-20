"use server";

/**
 * /plataforma · moderación de `/consultorios` (GA · SIT-SHOW, corrida 6, W1b; §4.10, C-SIT17, D-SIT-29).
 *
 * Molde de `lib/platform-directory.ts` (DIR-2c): `requirePlatformAdmin("directory.moderate")` (C-BO2: la ÚNICA
 * barrera; todo corre por el canal service, BYPASSRLS) → zod `.strict()` → `prismaService.$transaction` con la fila
 * bloqueada (FOR UPDATE) → audit doble `platform.showcase.*` en la MISMA tx (`auditPlatformInTx`: `PlatformAuditEvent` +
 * `AuditEvent` del consultorio, lo ve su Titular) → revalidar después del commit y solo si algo cambió.
 *
 * Escritor único de `TenantSite.showcaseHidden*` (cabecera de M42). Ocultar pisa el permiso del consultorio SIN
 * tocarlo (el interruptor sigue como él lo dejó): al mostrar, vuelve a aparecer si seguía prendido y cumple el resto.
 * Ocultar un consultorio que todavía no lo prendió también vale (crea la fila perezosa): queda moderado de antemano.
 *
 * Payload SIN el texto del motivo (mismo criterio que el directorio y el ciclo de vida): el registro es solo inserción
 * y el motivo es texto libre; queda en la fila, donde el consultorio lo ve mientras dure la moderación.
 *
 * `updatedAt` de `TenantSite` se conserva: es el CAS del editor de «Sitio web» (ver `lib/clinic-showcase-settings.ts`).
 */
import { revalidatePath, revalidateTag } from "next/cache";
import type { Prisma } from "@prisma/client";
import type { ZodError } from "zod";
import { prismaService } from "@/lib/db";
import { requirePlatformAdmin, type PlatformActor } from "@/lib/platform-actor";
import { auditPlatformInTx } from "@/lib/audit";
import type { PlatformActorRef } from "@/lib/platform-audit-types";
import { CLINIC_SITES_TAG } from "@/lib/cache-tags";
import { SHOWCASE_COPY, ShowcaseHideInput, ShowcaseShowInput } from "@/lib/clinic-showcase-logic";
import type { ActionResult } from "@/lib/validation";

type Result = ActionResult<{ changed: boolean }>;

type Locked = { showcaseHiddenAt: Date | null; showcaseHiddenReason: string | null; updatedAt: Date };

function invalid(err: ZodError): Result {
  const fieldErrors: Record<string, string[]> = {};
  for (const [k, v] of Object.entries(err.flatten().fieldErrors)) if (v) fieldErrors[k] = v as string[];
  return { ok: false, error: Object.values(fieldErrors)[0]?.[0] ?? "Datos inválidos", fieldErrors };
}

function ref(actor: PlatformActor): PlatformActorRef {
  return { userId: actor.userId, email: actor.email, homeTenantId: actor.homeTenantId };
}

/** Después del commit: la lista pública, la pantalla de Plataforma y la tarjeta del consultorio (ve el motivo). */
function revalidateShowcase(): void {
  revalidateTag(CLINIC_SITES_TAG);
  revalidatePath("/consultorios");
  revalidatePath("/plataforma/directorio");
  revalidatePath("/configuracion");
}

async function lockSite(tx: Prisma.TransactionClient, tenantId: string): Promise<Locked | null> {
  const exists = await tx.$queryRaw<{ id: string }[]>`SELECT "id" FROM "Tenant" WHERE "id" = ${tenantId}`;
  if (exists.length === 0) return null;
  await tx.tenantSite.createMany({ data: [{ tenantId }], skipDuplicates: true });
  const rows = await tx.$queryRaw<Locked[]>`
    SELECT "showcaseHiddenAt", "showcaseHiddenReason", "updatedAt" FROM "TenantSite" WHERE "tenantId" = ${tenantId} FOR UPDATE`;
  return rows[0] ?? null;
}

/** Saca el consultorio de `/consultorios` con motivo. Ya oculto = corrige el motivo (sin ventana pública). */
export async function hideShowcaseTenant(raw: unknown): Promise<Result> {
  const actor = await requirePlatformAdmin("directory.moderate");
  const parsed = ShowcaseHideInput.safeParse(raw);
  if (!parsed.success) return invalid(parsed.error);
  const { tenantId, reason } = parsed.data;

  const res = await prismaService.$transaction(async (tx) => {
    const cur = await lockSite(tx, tenantId);
    if (!cur) return null;
    const wasHidden = cur.showcaseHiddenAt !== null;
    if (wasHidden && cur.showcaseHiddenReason === reason) return { changed: false };
    await tx.tenantSite.update({
      where: { tenantId },
      data: {
        // «Oculto desde» es cuándo dejó de verse: corregir el motivo no la mueve.
        showcaseHiddenAt: cur.showcaseHiddenAt ?? new Date(),
        showcaseHiddenReason: reason,
        showcaseHiddenById: actor.userId,
        updatedAt: cur.updatedAt,
      },
    });
    await auditPlatformInTx(tx, {
      actor: ref(actor),
      affectedTenantId: tenantId,
      action: "platform.showcase.hide",
      entity: "TenantSite",
      entityId: tenantId,
      payload: wasHidden
        ? { changed: ["showcaseHiddenReason"], before: { hidden: true }, after: { hidden: true } }
        : {
            changed: ["showcaseHiddenAt", "showcaseHiddenReason", "showcaseHiddenById"],
            before: { hidden: false },
            after: { hidden: true },
          },
    });
    return { changed: true };
  });
  if (!res) return { ok: false, error: SHOWCASE_COPY.notFound };
  if (res.changed) revalidateShowcase();
  return { ok: true, data: res };
}

/** Levanta la moderación. Vuelve a aparecer solo si el consultorio lo sigue teniendo prendido (C-SIT17). */
export async function showShowcaseTenant(raw: unknown): Promise<Result> {
  const actor = await requirePlatformAdmin("directory.moderate");
  const parsed = ShowcaseShowInput.safeParse(raw);
  if (!parsed.success) return invalid(parsed.error);
  const { tenantId } = parsed.data;

  const res = await prismaService.$transaction(async (tx) => {
    const cur = await lockSite(tx, tenantId);
    if (!cur) return null;
    if (cur.showcaseHiddenAt === null) return { changed: false };
    await tx.tenantSite.update({
      where: { tenantId },
      data: { showcaseHiddenAt: null, showcaseHiddenReason: null, showcaseHiddenById: null, updatedAt: cur.updatedAt },
    });
    await auditPlatformInTx(tx, {
      actor: ref(actor),
      affectedTenantId: tenantId,
      action: "platform.showcase.show",
      entity: "TenantSite",
      entityId: tenantId,
      payload: {
        changed: ["showcaseHiddenAt", "showcaseHiddenReason", "showcaseHiddenById"],
        before: { hidden: true },
        after: { hidden: false },
      },
    });
    return { changed: true };
  });
  if (!res) return { ok: false, error: SHOWCASE_COPY.notFound };
  if (res.changed) revalidateShowcase();
  return { ok: true, data: res };
}
