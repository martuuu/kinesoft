"use server";

/**
 * GA SET-2S (C-SET8, D-SET-10): el contacto del consultorio (teléfono, WhatsApp y email) con UN solo hogar,
 * Configuración › «Datos del consultorio» › Contacto (`components/configuracion/panels/clinic-contact-card.tsx`).
 *
 * Por qué se mudó: SET-0 encontró el contacto editable en «Sitio web» mientras el resto de los datos del consultorio
 * vivía en General, y el turnero, el portal y el directorio también lo leen: no es «del sitio». Desde acá lo escribe
 * solo esta action; «Sitio web» lo muestra resumido con un enlace (`updateSiteSettings` ya no lo guarda) y Plataforma
 * sigue con su editor propio (`updatePlatformTenantProfile`), con el mismo núcleo.
 *
 * Gate `tenant.sensitive` en las DOS (también la lectura), el mismo de «Sitio web»: el contacto sale publicado en la
 * sede, el turnero y el directorio, y la Secretaría con «Configuración» no lo cambia (C-AS1). Soporte: igual que
 * `updateTenantBasics` (en `SUPPORT_WRITABLE_ACTIONS`): «ayudar a configurar» incluye los datos del consultorio.
 *
 * Escritura (una tx, `runWithRls`): `updateTenantProfileInTx` (`where: { id: tenantId }` a mano, `FOR UPDATE`, CAS
 * OBLIGATORIO contra `expectedUpdatedAt`: Plataforma y la tarjeta de Datos escriben la misma fila) y el audit
 * `tenant.contact.update` en la misma tx con las CLAVES que cambiaron, nunca los valores. Sin cambios reales: ni
 * write, ni audit, ni revalidación, y el `updatedAt` del form sigue vigente.
 *
 * Después del commit (nunca adentro: un rollback dejaría el cache invalidado contra datos viejos) las mismas
 * revalidaciones que hacía «Sitio web» para el contacto: `CLINIC_SITES_TAG` (snapshot de la sede), `tags.directory()`
 * (el directorio muestra el teléfono), `/<slug>`, el turnero (`clinicPhone`/`clinicWhatsapp` y la página de cerrado) y
 * `/configuracion` (el resumen de Sitio web y el `updatedAt` de la tarjeta de Datos).
 */
import { revalidatePath, revalidateTag } from "next/cache";
import { runWithRls } from "@/lib/rls";
import { ForbiddenError } from "@/lib/session";
import { requireTenantSensitive } from "@/lib/authz";
import { auditInTx } from "@/lib/audit";
import { withReadOnlyResult } from "@/lib/read-only-result";
import { withSupportWritable } from "@/lib/support-writable";
import { CLINIC_SITES_TAG, tags } from "@/lib/cache-tags";
import { updateTenantProfileInTx } from "@/lib/tenant-profile-internal";
import {
  CLINIC_CONTACT_COPY,
  ClinicContactInput,
  SiteSettingsExpected,
  type ClinicContact,
  type ClinicContactInputValues,
  type ClinicContactKey,
} from "@/lib/clinic-site-settings-schemas";
import type { ActionResult } from "@/lib/validation";

async function sensitiveActor() {
  try {
    return { ok: true as const, actor: await requireTenantSensitive(CLINIC_CONTACT_COPY.forbidden) };
  } catch (e) {
    if (e instanceof ForbiddenError) return { ok: false as const, error: e.message };
    throw e;
  }
}

/** Lo que muestra la tarjeta «Contacto» de «Datos del consultorio». */
export async function getClinicContact(): Promise<ActionResult<ClinicContact>> {
  const gate = await sensitiveActor();
  if (!gate.ok) return gate;
  const { actor } = gate;
  const t = await runWithRls(actor.tenantId, (tx) =>
    tx.tenant.findFirst({
      where: { id: actor.tenantId },
      select: { phone: true, whatsapp: true, publicEmail: true, updatedAt: true },
    })
  );
  if (!t) return { ok: false, error: CLINIC_CONTACT_COPY.notFound };
  return { ok: true, data: { phone: t.phone, whatsapp: t.whatsapp, publicEmail: t.publicEmail, updatedAt: t.updatedAt.toISOString() } };
}

/**
 * Guarda los tres campos juntos (formulario entero: "" = borrar). `expectedUpdatedAt` = `ClinicContact.updatedAt` que
 * leyó la tarjeta (o el que devolvió su último guardado).
 */
export async function updateClinicContact(
  // GA WA2 (D-TEL-4): `phone`/`whatsapp` ausentes = no se tocan (la tarjeta los manda siempre; un caller que no los
  // editó puede omitirlos y un valor viejo que no parsea no bloquea guardar el email).
  input: { phone?: string; whatsapp?: string; publicEmail: string },
  expectedUpdatedAt: string
): Promise<ActionResult<{ updatedAt: string; changed: ("phone" | "whatsapp" | "publicEmail")[] }>> {
  return withReadOnlyResult(() =>
    withSupportWritable("lib/clinic-contact.ts#updateClinicContact", () => updateClinicContactImpl(input, expectedUpdatedAt))
  );
}

async function updateClinicContactImpl(
  input: ClinicContactInputValues,
  expectedUpdatedAt: string
): Promise<ActionResult<{ updatedAt: string; changed: ClinicContactKey[] }>> {
  const gate = await sensitiveActor();
  if (!gate.ok) return gate;
  const { actor } = gate;

  const parsed = ClinicContactInput.safeParse(input);
  if (!parsed.success) {
    const fieldErrors: Record<string, string[]> = {};
    for (const [k, v] of Object.entries(parsed.error.flatten().fieldErrors)) if (v) fieldErrors[k] = v;
    const first = Object.values(fieldErrors)[0]?.[0] ?? parsed.error.issues[0]?.message;
    return { ok: false, error: first ?? CLINIC_CONTACT_COPY.invalid, fieldErrors };
  }
  // Versión con forma inválida = vieja: nunca se guarda «sin CAS».
  const expected = SiteSettingsExpected.safeParse(expectedUpdatedAt);
  if (!expected.success) return { ok: false, error: CLINIC_CONTACT_COPY.stale };

  const r = await runWithRls(actor.tenantId, async (tx) => {
    const res = await updateTenantProfileInTx(tx, {
      tenantId: actor.tenantId,
      patch: parsed.data,
      expectedUpdatedAt: new Date(expected.data),
    });
    if (res.ok && res.changed.length > 0) {
      await auditInTx(tx, {
        tenantId: actor.tenantId,
        actorId: actor.userId,
        action: "tenant.contact.update",
        entity: "Tenant",
        entityId: actor.tenantId,
        payload: { changed: res.changed },
      });
    }
    return res;
  });
  if (!r.ok) return { ok: false, error: r.reason === "stale" ? CLINIC_CONTACT_COPY.stale : CLINIC_CONTACT_COPY.notFound };

  // El núcleo solo recibió las tres claves del contacto: `changed` no puede traer otra.
  const changed = r.changed as ClinicContactKey[];
  if (changed.length > 0) {
    revalidateTag(CLINIC_SITES_TAG);
    revalidateTag(tags.directory());
    revalidatePath(`/${actor.tenantSlug}`);
    revalidatePath(`/c/${actor.tenantSlug}/booking`);
    revalidatePath("/configuracion");
  }
  return { ok: true, data: { updatedAt: r.updatedAt.toISOString(), changed } };
}
