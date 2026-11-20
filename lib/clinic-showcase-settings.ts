"use server";

/**
 * GA · SIT-SHOW (corrida 6, W1b; §4.10 del diseño, C-SIT17, D-SIT-29/30): el permiso de `/consultorios` desde
 * Configuración › «Sitio web» (tarjeta «Página de consultorios»).
 *
 * Gate `tenant.sensitive` (como todo «Sitio web», C-SIT11): aparecer en una lista pública de la marca es publicar el
 * consultorio. **Soporte nunca** (§4.10): se corta explícito antes de todo, aunque tenga `tenant.sensitive` en sus
 * capacidades; tampoco está en `SUPPORT_WRITABLE_ACTIONS` (sin esto rebotaría igual por el solo lectura del request,
 * pero con un mensaje que no explica por qué).
 *
 * Escritura (una tx, `runWithRls`, `where: { tenantId }` a mano): la fila de `TenantSite` se crea perezosa
 * (`createMany` + `skipDuplicates` = ON CONFLICT DO NOTHING, que no aborta la tx si otro request la creó a la vez) y
 * se bloquea (FOR UPDATE) antes de decidir. Prender sella `showcaseListedAt` y `showcaseListedByUserId`; apagar los
 * deja como rastro (el CHECK solo exige la fecha con el permiso prendido). Sin cambios: ni write ni audit.
 *
 * El `updatedAt` de `TenantSite` NO se toca: es el CAS del formulario del editor (`updateSiteSettings`) y esta tarjeta
 * se guarda aparte. Si lo subiera, el próximo «Guardar» del editor rebotaría con «Otro cambio se guardó antes» sin que
 * nadie haya tocado el formulario. Mismo criterio en el pedido del Sitio y en la moderación de Plataforma.
 *
 * Audit `tenant.showcase.update` en la misma tx: claves cambiadas y el permiso final, nunca el texto de «Qué atienden».
 * Después del commit: `global:sites` (lista y sede), `/consultorios` y `/configuracion`.
 */
import { revalidatePath, revalidateTag } from "next/cache";
import { runWithRls } from "@/lib/rls";
import { ForbiddenError } from "@/lib/session";
import { requireTenantSensitive } from "@/lib/authz";
import { auditInTx } from "@/lib/audit";
import { withReadOnlyResult } from "@/lib/read-only-result";
import { CLINIC_SITES_TAG } from "@/lib/cache-tags";
import {
  SHOWCASE_COPY,
  ShowcaseListingInput,
  showcaseSettingsOf,
  type ShowcaseListingValues,
  type ShowcaseSettings,
} from "@/lib/clinic-showcase-logic";
import type { ActionResult } from "@/lib/validation";

type Locked = {
  showcaseListed: boolean;
  showcaseListedAt: Date | null;
  showcaseLabel: string | null;
  showcaseHiddenAt: Date | null;
  showcaseHiddenReason: string | null;
  updatedAt: Date;
};

/** Prende o apaga «Aparecer en la página de consultorios» y guarda «Qué atienden». */
export async function setShowcaseListing(input: ShowcaseListingValues): Promise<ActionResult<ShowcaseSettings>> {
  return withReadOnlyResult(async () => {
    let actor;
    try {
      actor = await requireTenantSensitive(SHOWCASE_COPY.forbidden);
    } catch (e) {
      if (e instanceof ForbiddenError) return { ok: false as const, error: e.message };
      throw e;
    }
    if (actor.support) return { ok: false as const, error: SHOWCASE_COPY.support };

    const parsed = ShowcaseListingInput.safeParse(input);
    if (!parsed.success) {
      const fieldErrors: Record<string, string[]> = {};
      for (const [k, v] of Object.entries(parsed.error.flatten().fieldErrors)) if (v) fieldErrors[k] = v;
      const first = Object.values(fieldErrors)[0]?.[0];
      return { ok: false as const, error: first ?? SHOWCASE_COPY.invalid, fieldErrors };
    }
    const v = parsed.data;
    const tenantId = actor.tenantId;
    const userId = actor.userId;

    const r = await runWithRls(tenantId, async (tx) => {
      const tenant = await tx.tenant.findFirst({ where: { id: tenantId }, select: { vertical: true } });
      if (!tenant) return null;
      await tx.tenantSite.createMany({ data: [{ tenantId }], skipDuplicates: true });
      const rows = await tx.$queryRaw<Locked[]>`
        SELECT "showcaseListed", "showcaseListedAt", "showcaseLabel", "showcaseHiddenAt", "showcaseHiddenReason", "updatedAt"
        FROM "TenantSite" WHERE "tenantId" = ${tenantId} FOR UPDATE`;
      const cur = rows[0];
      if (!cur) return null;

      const changed: string[] = [];
      const data: { showcaseListed?: boolean; showcaseListedAt?: Date; showcaseListedByUserId?: string; showcaseLabel?: string | null } = {};
      if (cur.showcaseListed !== v.listed) {
        changed.push("showcaseListed");
        data.showcaseListed = v.listed;
        if (v.listed) {
          data.showcaseListedAt = new Date();
          data.showcaseListedByUserId = userId;
        }
      }
      if (cur.showcaseLabel !== v.label) {
        changed.push("showcaseLabel");
        data.showcaseLabel = v.label;
      }
      if (changed.length === 0) return { changed, settings: showcaseSettingsOf(cur, tenant.vertical) };

      const next = await tx.tenantSite.update({
        where: { tenantId },
        // `updatedAt` explícito = el mismo: no es un guardado del editor (ver la cabecera).
        data: { ...data, updatedAt: cur.updatedAt },
        select: {
          showcaseListed: true,
          showcaseListedAt: true,
          showcaseLabel: true,
          showcaseHiddenAt: true,
          showcaseHiddenReason: true,
        },
      });
      await auditInTx(tx, {
        tenantId,
        actorId: userId,
        action: "tenant.showcase.update",
        entity: "TenantSite",
        entityId: tenantId,
        payload: { changed, listed: v.listed },
      });
      return { changed, settings: showcaseSettingsOf(next, tenant.vertical) };
    });

    if (!r) return { ok: false as const, error: SHOWCASE_COPY.notFound };
    if (r.changed.length > 0) {
      revalidateTag(CLINIC_SITES_TAG);
      revalidatePath("/consultorios");
      revalidatePath("/configuracion");
    }
    return { ok: true as const, data: r.settings };
  });
}
