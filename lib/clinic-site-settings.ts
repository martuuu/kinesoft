"use server";

/**
 * CF3 (SD-S, §30 D-CF3-9/D-CF3-10): Configuración → «Sitio web», la sede digital pública `/<slug>`.
 *
 * Gate `tenant.sensitive` (`requireTenantSensitive`) en las DOS actions, también en la lectura: prender la sede publica
 * el consultorio en Google (D-CF3-10: prendida = indexable y en el sitemap), como abrir el turnero, que ya es
 * `tenant.sensitive` (T3, C-AS1). La Secretaria con «Configuración» no la prende ni edita lo que dice.
 *
 * Soporte: desde GA SIT-S (D-SIT-18, D-GA-3) `updateSiteSettings` está en `SUPPORT_WRITABLE_ACTIONS` para el
 * CONTENIDO (textos, colores, estilo, secciones, indicaciones). Publicar sigue sin ser «ayudar a configurar»
 * (default de SD-S): si el guardado de un soporte cambia el interruptor, se revierte entero (`SupportCannotPublish`);
 * el superadmin la prende o apaga desde Plataforma con doble audit (`setPlatformTenantSite`, `lib/platform-tenants.ts`).
 *
 * GA SET-2S (C-SET8.6): el contacto (teléfono, WhatsApp, email) ya NO se escribe acá: su hogar es «Datos del consultorio»
 * › Contacto (`lib/clinic-contact.ts#updateClinicContact`). El input todavía acepta las tres claves (un JS viejo las
 * manda) y se ignoran; `getSiteSettings` las sigue devolviendo para el resumen con enlace del panel.
 *
 * Escritura (una tx, `runWithRls`):
 *   1. `updateTenantProfileInTx` (núcleo de BO2-D compartido con /plataforma y `updateTenantBasics`) con el patch VACÍO:
 *      solo el FOR UPDATE de la fila + el CAS contra `expectedUpdatedAt`. El CAS acá es OBLIGATORIO: el superadmin
 *      puede estar cambiando el switch desde Plataforma, y la tarjeta de contacto escribe la misma fila.
 *   2. Diff y write de lo propio de la sede (switch, frase, descripción) con `updatedAt` estrictamente mayor que el que
 *      dejó el paso 1 (dos writes en el mismo ms dejarían pasar un CAS viejo; mismo motivo que el núcleo).
 *      `siteEnabledAt` = ahora SOLO al pasar de apagada a prendida; apagar no lo borra (auditoría, M22).
 *   3. Audit `tenant.site.update` en la misma tx con las CLAVES que cambiaron (sin valores) y el switch final.
 *   Sin cambios reales: ni write ni audit ni revalidación (el `updatedAt` del form sigue vigente).
 *
 * Después del commit (nunca adentro: un rollback dejaría el cache invalidado contra datos viejos y otro request lo
 * llenaría con el estado previo): `CLINIC_SITES_TAG` (snapshot de la sede), `tags.directory()` (el directorio publica
 * la misma descripción y el mismo contacto, `lib/directory-internal.ts:52`), `/<slug>` (ISR de la sede),
 * `/configuracion` y, si cambiaron los colores, el turnero (BR-P: el turnero pinta `Tenant.palette`).
 *
 * BR-P · «Colores del sitio y del turnero» (`palette`): las cuatro generales o la de marca que el consultorio tenga
 * ASIGNADA (hoy = la que ya tiene guardada; la asigna Plataforma, `setPlatformTenantSite`). Se valida contra la fila
 * ya bloqueada por el paso 1 (no contra el input ni contra lo que vio el form): si la de marca no es la suya, la tx se
 * revierte entera (`PaletteNotAllowed`) y el contacto del paso 1 tampoco queda escrito.
 *
 * GA · SIT-S (corrida 6, W1b; §4.8, SIT-D §6.2, C-SIT1/2/11, D-SIT-2/18): suma los ajustes de `TenantSite` (variante de
 * Base, estilo, Instagram, «Antes de venir», interruptores de sección) y las indicaciones por sede
 * (`Location.arrivalNote`), en la MISMA tx que lo de CF3:
 *   • `TenantSite` es perezosa (sin fila = `TENANT_SITE_DEFAULTS`) y tiene SU CAS (`expectedSiteUpdatedAt`, sello de
 *     `siteEditorStamp`): el de `Tenant` no alcanza porque Plataforma y el pedido del Sitio escriben otras cosas. La
 *     fila se crea con ON CONFLICT DO NOTHING (dos primeros guardados a la vez: el segundo rebota como «otro cambio»,
 *     sin abortar la tx con un 23505) y se bloquea antes de comparar.
 *   • Cada `locationId` se busca con `tenantId` antes de escribir (las FK saltean RLS y en prod la conexión tiene
 *     BYPASSRLS): una sede ajena o archivada revierte TODO el guardado.
 *   • El estilo se elige solo con nivel Sitio (nivel calculado en la tx, `lib/site-tier.ts`); del estilo no se vuelve al
 *     clásico (D-SIT-2). La variante de Base se guarda en cualquier nivel (Base es de todos). El resto del contenido se
 *     guarda aunque hoy no se muestre (C-SIT2: el contenido no depende del nivel; C-SIT3 lo recorta del DTO).
 *   • Soporte (D-SIT-18): edita el contenido (está en `SUPPORT_WRITABLE_ACTIONS`), NUNCA el interruptor de publicar:
 *     si el guardado de un soporte cambia `siteEnabled`, se revierte entero con `SupportCannotPublish`.
 */
import { revalidatePath, revalidateTag } from "next/cache";
import { runWithRls } from "@/lib/rls";
import { ForbiddenError } from "@/lib/session";
import { requireTenantSensitive } from "@/lib/authz";
import { auditInTx } from "@/lib/audit";
import { withReadOnlyResult } from "@/lib/read-only-result";
import { CLINIC_SITES_TAG, tags } from "@/lib/cache-tags";
import { RESERVED_SLUGS } from "@/lib/onboarding-logic";
import { updateTenantProfileInTx } from "@/lib/tenant-profile-internal";
import { isAppPalette, paletteAllowedForTenant, palettesForTenant, type AppPalette } from "@/lib/brand-palettes";
import {
  SITE_CONTENT_KEYS,
  SITE_SETTINGS_COPY,
  SiteSettingsExpected,
  SiteSettingsExpectedSite,
  SiteSettingsInput,
  siteEditorStamp,
  sitePanelState,
  siteAnnualBonusOf,
  type SiteEditor,
  type SiteEditorContent,
  type SiteSettings,
  type SiteSettingsInputValues,
  type SiteSettingsKey,
} from "@/lib/clinic-site-settings-schemas";
import { withSupportWritable } from "@/lib/support-writable";
import { tenantAccessEnforcement } from "@/lib/env";
import { TENANT_ACCESS_SELECT, effectiveMode, publicSurfacesOpen, tenantAccessFor } from "@/lib/tenant-access";
import { siteSubscriptionFacts, siteTierStatus, type SiteTierStatus } from "@/lib/site-tier";
import {
  SITE_BASE_LAYOUTS,
  SITE_SECTION_TOGGLES,
  SITE_TEMPLATES,
  SITE_TEMPLATES_AVAILABLE,
  TENANT_SITE_DEFAULTS,
  type SiteBaseLayout,
  type SiteRequestPayment,
  type SiteSectionToggle,
  type SiteTemplate,
} from "@/lib/clinic-site-types";
import { showcaseSettingsOf } from "@/lib/clinic-showcase-logic";
import { logoNeedsBox, SITE_IMAGE_BUCKET } from "@/lib/site-image-logic";
import { storageSign } from "@/lib/storage-internal";
import type { SiteImageDTO } from "@/lib/clinic-site-images-internal";
import { getPublicOffer } from "@/lib/saas-offer-public";
import { toARDateKey } from "@/lib/datetime-ar";
import type { Prisma } from "@prisma/client";
import type { ActionResult } from "@/lib/validation";

// CF3 ZF2 (B3): el copy tiene que decir lo mismo que el gate `tenant.sensitive` (lib/capabilities.ts, C-AS1): el Titular
// siempre; un Administrador o un profesional solo con «Configuración» (antes decía «el administrador» a secas, y un
// Administrador sin la delegación tampoco pasa); Secretaría y Facturación nunca, aunque tengan «Configuración» (corte
// de staff). Lo usan la lectura y el guardado, por eso «lo maneja» y no «puede cambiar».
const FORBIDDEN =
  "El sitio web lo maneja el titular, o un administrador o profesional con permiso de «Configuración». Secretaría y Facturación no tienen acceso.";

/** Corta la tx (rollback del paso 1): la paleta de marca pedida no es la del consultorio. */
class PaletteNotAllowed extends Error {
  constructor() {
    super("palette_not_allowed");
    this.name = "PaletteNotAllowed";
  }
}

/** Corta la tx: un soporte intentó prender o apagar la publicación (D-SIT-18). */
class SupportCannotPublish extends Error {
  constructor() {
    super("support_cannot_publish");
    this.name = "SupportCannotPublish";
  }
}

/** Corta la tx con un copy de negocio (todo el guardado se revierte, también el paso 1). */
class SiteSettingsRejected extends Error {
  constructor(public copy: string, public field: string) {
    super(copy);
    this.name = "SiteSettingsRejected";
  }
}

type Tx = Prisma.TransactionClient;

/** Columnas de `TenantSite` que lee el editor (y bloquea el guardado). */
type SiteRow = SiteEditorContent & {
  requestedAt: Date | null;
  requestThreadId: string | null;
  requestedPayment: string | null;
  requestedTemplate: string | null;
  showcaseListed: boolean;
  showcaseListedAt: Date | null;
  showcaseLabel: string | null;
  showcaseHiddenAt: Date | null;
  showcaseHiddenReason: string | null;
  createdAt: Date;
  updatedAt: Date;
};

const SITE_ROW_SELECT = {
  baseLayout: true,
  template: true,
  instagram: true,
  visitNote: true,
  ...(Object.fromEntries(SITE_SECTION_TOGGLES.map((k) => [k, true])) as Record<SiteSectionToggle, true>),
  requestedAt: true,
  requestThreadId: true,
  requestedPayment: true,
  requestedTemplate: true,
  showcaseListed: true,
  showcaseListedAt: true,
  showcaseLabel: true,
  showcaseHiddenAt: true,
  showcaseHiddenReason: true,
  createdAt: true,
  updatedAt: true,
} as const;

const asLayout = (v: string): SiteBaseLayout =>
  (SITE_BASE_LAYOUTS as readonly string[]).includes(v) ? (v as SiteBaseLayout) : TENANT_SITE_DEFAULTS.baseLayout as SiteBaseLayout;
const asTemplate = (v: string | null): SiteTemplate | null =>
  v !== null && (SITE_TEMPLATES as readonly string[]).includes(v) ? (v as SiteTemplate) : null;

function contentOf(row: Omit<SiteRow, "createdAt" | "updatedAt" | "requestedAt" | "requestThreadId" | "requestedPayment" | "requestedTemplate"> | null): SiteEditorContent {
  const src = row ?? { ...TENANT_SITE_DEFAULTS };
  const toggles = Object.fromEntries(SITE_SECTION_TOGGLES.map((k) => [k, src[k]])) as Record<SiteSectionToggle, boolean>;
  return {
    baseLayout: asLayout(src.baseLayout),
    template: asTemplate(src.template),
    instagram: src.instagram,
    visitNote: src.visitNote,
    ...toggles,
  };
}

/**
 * Nivel efectivo del consultorio, calculado dentro de la tx (C-SIT1): otorgamientos (TENANT_READONLY, el consultorio
 * los lee) + plan + acceso. `subscriptionCurrent` con el modo EFECTIVO (`publicSurfacesOpenFor`); el «hasta cuándo»,
 * con el modo real y la suscripción (`siteSubscriptionFacts`).
 */
async function tierInTx(tx: Tx, tenantId: string, now: Date): Promise<SiteTierStatus | null> {
  const t = await tx.tenant.findFirst({ where: { id: tenantId }, select: { ...TENANT_ACCESS_SELECT, saasPlan: true } });
  if (!t) return null;
  const grants = await tx.tenantSiteGrant.findMany({
    where: { tenantId },
    select: { source: true, startsAt: true, endsAt: true, revokedAt: true },
  });
  const sub = await tx.saasSubscription.findFirst({
    where: { tenantId },
    select: { cancelAtPeriodEnd: true, cancelEffectiveOn: true, pendingPlan: true, pendingPlanEffectiveOn: true },
  });
  const enforcement = tenantAccessEnforcement();
  const access = tenantAccessFor(t, now);
  return siteTierStatus(
    grants,
    now,
    { saasPlan: t.saasPlan, subscriptionCurrent: publicSurfacesOpen(effectiveMode(access.mode, enforcement)) },
    siteSubscriptionFacts(access, sub, now, enforcement)
  );
}

async function sensitiveActor() {
  try {
    return { ok: true as const, actor: await requireTenantSensitive(FORBIDDEN) };
  } catch (e) {
    if (e instanceof ForbiddenError) return { ok: false as const, error: e.message };
    throw e;
  }
}

/** Lo que muestra la pestaña «Sitio web». */
export async function getSiteSettings(): Promise<ActionResult<SiteSettings>> {
  const gate = await sensitiveActor();
  if (!gate.ok) return gate;
  const { actor } = gate;
  const row = await runWithRls(actor.tenantId, (tx) =>
    tx.tenant.findFirst({
      where: { id: actor.tenantId },
      select: {
        slug: true,
        siteEnabled: true,
        siteEnabledAt: true,
        siteTagline: true,
        publicDescription: true,
        phone: true,
        whatsapp: true,
        publicEmail: true,
        logoStorageKey: true,
        palette: true,
        updatedAt: true,
      },
    })
  );
  if (!row) return { ok: false, error: SITE_SETTINGS_COPY.notFound };
  const now = new Date();
  // Fuera de la tx de RLS: cache global de la oferta, nunca tira (respaldo «lista»).
  const [offer, ed] = await Promise.all([
    getPublicOffer(),
    runWithRls(actor.tenantId, async (tx) => {
      const tier = await tierInTx(tx, actor.tenantId, now);
      const site = (await tx.tenantSite.findFirst({ where: { tenantId: actor.tenantId }, select: SITE_ROW_SELECT })) as SiteRow | null;
      const locations = await tx.location.findMany({
        where: { tenantId: actor.tenantId, active: true },
        select: { id: true, name: true, isPrimary: true, arrivalNote: true },
        orderBy: [{ isPrimary: "desc" }, { sortOrder: "asc" }, { name: "asc" }],
      });
      // Los que el Sitio lista son los que toman turnos online (`getPublicClinic`); la presentación es de cada uno.
      const pros = await tx.practitioner.findMany({
        where: { tenantId: actor.tenantId, publicBookingEnabled: true },
        select: { bio: true },
      });
      const vertical = await tx.tenant.findFirst({ where: { id: actor.tenantId }, select: { vertical: true, saasPlan: true } });
      // C6-ZA-2 (`[GA-C6-ZF-2]`): un pedido cuyo ticket Plataforma cerró sin otorgar (o que no existe) está vencido: no
      // es «Pedido enviado» (el botón quedaba trabado para siempre). `requestSiteUpgrade` aplica la misma regla.
      const thread = site?.requestThreadId
        ? await tx.supportThread.findFirst({ where: { id: site.requestThreadId, tenantId: actor.tenantId }, select: { status: true } })
        : null;
      // GA SIT-UE (handoff W2b): la imagen lateral de Base «Partida» ya subida, para que el panel la muestre al recargar.
      const side = await tx.tenantSiteImage.findFirst({
        where: { tenantId: actor.tenantId, kind: "BASE_SIDE" },
        select: { id: true, width: true, height: true, focusX: true, focusY: true, thumbKey: true },
      });
      return {
        tier,
        site,
        locations,
        pros,
        vertical: vertical?.vertical ?? "KINESIOLOGY",
        saasPlan: vertical?.saasPlan ?? null,
        requestOpen: thread?.status === "OPEN",
        side,
      };
    }),
  ]);
  let editor: SiteEditor | undefined;
  if (ed.tier) {
    const request =
      ed.site?.requestedAt && ed.site.requestedPayment && ed.requestOpen
        ? {
            requestedAt: ed.site.requestedAt.toISOString(),
            payment: ed.site.requestedPayment as SiteRequestPayment,
            template: asTemplate(ed.site.requestedTemplate),
          }
        : null;
    editor = {
      tier: ed.tier,
      panel: sitePanelState(ed.tier, request?.requestedAt ?? null),
      content: contentOf(ed.site),
      siteUpdatedAt: siteEditorStamp(ed.site),
      request,
      templates: SITE_TEMPLATES_AVAILABLE,
      locations: ed.locations,
      bios: { written: ed.pros.filter((p) => (p.bio ?? "").trim() !== "").length, total: ed.pros.length },
      sitePriceCents: offer.offer.sitePriceCents,
      annualBonus: ed.saasPlan ? siteAnnualBonusOf(offer, ed.saasPlan, toARDateKey(now)) : null,
      showcase: showcaseSettingsOf(ed.site, ed.vertical),
      baseSide: ed.side ? await baseSideDto(ed.side) : null,
      logoBoxed: logoNeedsBox(row.logoStorageKey),
    };
  }
  const palette: AppPalette = isAppPalette(row.palette) ? row.palette : "sky";
  return {
    ok: true,
    data: {
      slug: row.slug,
      sitePath: `/${row.slug}`,
      siteEnabled: row.siteEnabled,
      siteEnabledAt: row.siteEnabledAt?.toISOString() ?? null,
      siteTagline: row.siteTagline,
      publicDescription: row.publicDescription,
      phone: row.phone,
      whatsapp: row.whatsapp,
      publicEmail: row.publicEmail,
      hasLogo: row.logoStorageKey !== null,
      slugReserved: RESERVED_SLUGS.has(row.slug),
      updatedAt: row.updatedAt.toISOString(),
      palette,
      paletteOptions: palettesForTenant(row.palette),
      editor,
    },
  };
}

type WriteOutcome =
  | { ok: true; changed: SiteSettingsKey[]; updatedAt: Date; siteUpdatedAt: string | null; slug: string; siteEnabled: boolean }
  | { ok: false; reason: "stale" | "not-found" };

const CONTENT_KEY_SET: ReadonlySet<string> = new Set(SITE_CONTENT_KEYS);

/**
 * Guarda el formulario entero de «Sitio web». `expectedUpdatedAt` = `SiteSettings.updatedAt` que leyó el form (CAS de
 * `Tenant`). `expectedSiteUpdatedAt` = `SiteSettings.editor.siteUpdatedAt` (CAS de `TenantSite`, null = sin guardar):
 * obligatorio si viene cualquiera de los campos de GA. Devuelve los dos sellos nuevos para el próximo guardado.
 */
export async function updateSiteSettings(
  input: SiteSettingsInputValues,
  expectedUpdatedAt: string,
  expectedSiteUpdatedAt?: string | null
): Promise<ActionResult<{ updatedAt: string; changed: SiteSettingsKey[]; siteUpdatedAt?: string | null }>> {
  return withReadOnlyResult(() =>
    withSupportWritable("lib/clinic-site-settings.ts#updateSiteSettings", () =>
      updateSiteSettingsImpl(input, expectedUpdatedAt, expectedSiteUpdatedAt)
    )
  );
}

async function updateSiteSettingsImpl(
  input: SiteSettingsInputValues,
  expectedUpdatedAt: string,
  expectedSiteUpdatedAt: string | null | undefined
): Promise<ActionResult<{ updatedAt: string; changed: SiteSettingsKey[]; siteUpdatedAt?: string | null }>> {
  const gate = await sensitiveActor();
  if (!gate.ok) return gate;
  const { actor } = gate;

  const parsed = SiteSettingsInput.safeParse(input);
  if (!parsed.success) {
    const fieldErrors: Record<string, string[]> = {};
    for (const [k, v] of Object.entries(parsed.error.flatten().fieldErrors)) if (v) fieldErrors[k] = v;
    const first = Object.values(fieldErrors)[0]?.[0] ?? parsed.error.issues[0]?.message;
    return { ok: false as const, error: first ?? SITE_SETTINGS_COPY.invalid, fieldErrors };
  }
  const expected = SiteSettingsExpected.safeParse(expectedUpdatedAt);
  if (!expected.success) return { ok: false as const, error: SITE_SETTINGS_COPY.stale };
  const v = parsed.data;
  const touchesSite = Object.entries(v).some(([k, val]) => CONTENT_KEY_SET.has(k) && val !== undefined);
  const expectedSite = touchesSite ? SiteSettingsExpectedSite.safeParse(expectedSiteUpdatedAt) : null;
  // Sin el sello del editor no se puede saber si el form es viejo: se trata como viejo (nunca se pisa a ciegas).
  if (expectedSite && (!expectedSite.success || expectedSiteUpdatedAt === undefined)) {
    return { ok: false as const, error: SITE_SETTINGS_COPY.stale };
  }

  let r: WriteOutcome;
  try {
    r = await runWithRls(actor.tenantId, async (tx) => {
      const profile = await updateTenantProfileInTx(tx, {
        tenantId: actor.tenantId,
        // GA SET-2S: sin contacto (lo escribe `updateClinicContact`): el núcleo solo bloquea y compara la versión.
        patch: {},
        expectedUpdatedAt: new Date(expected.data),
      });
      if (!profile.ok) return profile;

      const cur = await tx.tenant.findFirst({
        where: { id: actor.tenantId },
        select: { slug: true, siteEnabled: true, siteTagline: true, publicDescription: true, palette: true },
      });
      if (!cur) return { ok: false as const, reason: "not-found" as const };

      // Con el patch vacío el núcleo no cambia nada: lo de abajo es todo lo que este guardado puede tocar.
      const changed: SiteSettingsKey[] = [];
      const data: {
        siteEnabled?: boolean;
        siteEnabledAt?: Date;
        siteTagline?: string | null;
        publicDescription?: string | null;
        palette?: AppPalette;
      } = {};
      const now = new Date();
      if (cur.siteEnabled !== v.siteEnabled) {
        // D-SIT-18: soporte ayuda con el contenido; publicar o despublicar lo decide el consultorio.
        if (actor.support) throw new SupportCannotPublish();
        changed.push("siteEnabled");
        data.siteEnabled = v.siteEnabled;
        if (v.siteEnabled) data.siteEnabledAt = now;
      }
      if (cur.siteTagline !== v.siteTagline) {
        changed.push("siteTagline");
        data.siteTagline = v.siteTagline;
      }
      if (cur.publicDescription !== v.publicDescription) {
        changed.push("publicDescription");
        data.publicDescription = v.publicDescription;
      }
      if (v.palette !== undefined && v.palette !== cur.palette) {
        if (!paletteAllowedForTenant(v.palette, cur.palette)) throw new PaletteNotAllowed();
        changed.push("palette");
        data.palette = v.palette;
      }

      let updatedAt = profile.updatedAt;
      if (Object.keys(data).length > 0) {
        updatedAt = new Date(Math.max(now.getTime(), profile.updatedAt.getTime() + 1));
        await tx.tenant.update({ where: { id: actor.tenantId }, data: { ...data, updatedAt }, select: { id: true } });
      }

      // ── GA SIT-S: TenantSite + Location.arrivalNote ──
      let siteUpdatedAt: string | null = null;
      if (expectedSite?.success) {
        const site = await writeSiteInTx(tx, actor.tenantId, v, expectedSite.data, now);
        if (!site.ok) return site;
        changed.push(...site.changed);
        siteUpdatedAt = site.siteUpdatedAt;
      }

      if (changed.length > 0) {
        await auditInTx(tx, {
          tenantId: actor.tenantId,
          actorId: actor.userId,
          action: "tenant.site.update",
          entity: "Tenant",
          entityId: actor.tenantId,
          payload: { changed, siteEnabled: v.siteEnabled },
        });
      }
      return { ok: true as const, changed, updatedAt, siteUpdatedAt, slug: cur.slug, siteEnabled: v.siteEnabled };
    });
  } catch (e) {
    if (e instanceof PaletteNotAllowed) {
      return {
        ok: false as const,
        error: SITE_SETTINGS_COPY.paletteNotAllowed,
        fieldErrors: { palette: [SITE_SETTINGS_COPY.paletteNotAllowed] },
      };
    }
    if (e instanceof SupportCannotPublish) {
      return { ok: false as const, error: SITE_SETTINGS_COPY.supportPublish, fieldErrors: { siteEnabled: [SITE_SETTINGS_COPY.supportPublish] } };
    }
    if (e instanceof SiteSettingsRejected) {
      return { ok: false as const, error: e.copy, fieldErrors: { [e.field]: [e.copy] } };
    }
    throw e;
  }

  if (!r.ok) {
    return { ok: false as const, error: r.reason === "stale" ? SITE_SETTINGS_COPY.stale : SITE_SETTINGS_COPY.notFound };
  }
  if (r.changed.length > 0) {
    revalidateTag(CLINIC_SITES_TAG);
    revalidateTag(tags.directory());
    revalidatePath(`/${r.slug}`);
    revalidatePath("/configuracion");
    if (r.changed.includes("palette")) {
      revalidatePath(`/c/${r.slug}/booking`);
    }
  }
  // `siteUpdatedAt` solo si el guardado tocó el editor de GA: el form de CF3 sigue recibiendo exactamente lo de antes.
  return {
    ok: true as const,
    data: touchesSite
      ? { updatedAt: r.updatedAt.toISOString(), changed: r.changed, siteUpdatedAt: r.siteUpdatedAt }
      : { updatedAt: r.updatedAt.toISOString(), changed: r.changed },
  };
}

type ParsedInput = ReturnType<typeof SiteSettingsInput.parse>;

/**
 * La parte de `TenantSite` y de las sedes, dentro de la tx del guardado. CAS por el sello del editor sobre la fila
 * bloqueada; un rechazo de negocio tira `SiteSettingsRejected` (revierte también el paso 1 de `Tenant`).
 */
async function writeSiteInTx(
  tx: Tx,
  tenantId: string,
  v: ParsedInput,
  expectedStamp: string | null,
  now: Date
): Promise<{ ok: true; changed: SiteSettingsKey[]; siteUpdatedAt: string | null } | { ok: false; reason: "stale" }> {
  // Perezosa: se crea con los DEFAULT (createdAt = updatedAt → sello null) y se bloquea. ON CONFLICT DO NOTHING no
  // aborta la tx si otro request la creó en el medio.
  await tx.tenantSite.createMany({ data: [{ tenantId }], skipDuplicates: true });
  const rows = await tx.$queryRaw<{ createdAt: Date; updatedAt: Date }[]>`
    SELECT "createdAt", "updatedAt" FROM "TenantSite" WHERE "tenantId" = ${tenantId} FOR UPDATE`;
  const locked = rows[0];
  if (!locked || siteEditorStamp(locked) !== (expectedStamp === null ? null : new Date(expectedStamp).toISOString())) {
    return { ok: false, reason: "stale" };
  }
  const cur = (await tx.tenantSite.findFirst({ where: { tenantId }, select: SITE_ROW_SELECT })) as SiteRow;
  const content = contentOf(cur);

  const changed: SiteSettingsKey[] = [];
  const data: Prisma.TenantSiteUpdateInput = {};
  if (v.baseLayout !== undefined && v.baseLayout !== content.baseLayout) {
    changed.push("baseLayout");
    data.baseLayout = v.baseLayout;
  }
  if (v.template !== undefined && v.template !== content.template) {
    if (v.template === null) throw new SiteSettingsRejected(SITE_SETTINGS_COPY.classicIsGone, "template");
    const tier = await tierInTx(tx, tenantId, now);
    if (tier?.tier !== "SITIO") throw new SiteSettingsRejected(SITE_SETTINGS_COPY.templateNeedsSite, "template");
    changed.push("template");
    data.template = v.template;
  }
  if (v.instagram !== undefined && v.instagram !== content.instagram) {
    changed.push("instagram");
    data.instagram = v.instagram;
  }
  if (v.visitNote !== undefined && v.visitNote !== content.visitNote) {
    changed.push("visitNote");
    data.visitNote = v.visitNote;
  }
  for (const k of SITE_SECTION_TOGGLES) {
    const next = v[k];
    if (next !== undefined && next !== content[k]) {
      changed.push(k);
      data[k] = next;
    }
  }

  if (v.arrivalNotes && v.arrivalNotes.length > 0) {
    const ids = v.arrivalNotes.map((a) => a.locationId);
    // `tenantId` a mano: en prod la conexión tiene BYPASSRLS y esto es la única barrera. Solo sedes activas (las que
    // el editor muestra y el sitio publica).
    const own = await tx.location.findMany({
      where: { tenantId, id: { in: ids }, active: true },
      select: { id: true, arrivalNote: true },
    });
    if (own.length !== ids.length) throw new SiteSettingsRejected(SITE_SETTINGS_COPY.locationNotFound, "arrivalNotes");
    const prev = new Map(own.map((l) => [l.id, l.arrivalNote]));
    let any = false;
    for (const a of v.arrivalNotes) {
      // Dentro de la lista, una sede sin texto es «sin indicaciones» (null), no «no tocar».
      const note = a.arrivalNote ?? null;
      if (prev.get(a.locationId) === note) continue;
      any = true;
      await tx.location.updateMany({ where: { id: a.locationId, tenantId }, data: { arrivalNote: note } });
    }
    if (any) changed.push("arrivalNotes");
  }

  let stamp = siteEditorStamp(cur);
  // Cualquier cambio del editor (también solo de sedes) sube el sello: otra pestaña con el form viejo tiene que rebotar.
  if (changed.length > 0) {
    const updatedAt = new Date(Math.max(now.getTime(), cur.updatedAt.getTime() + 1, cur.createdAt.getTime() + 1));
    await tx.tenantSite.update({ where: { tenantId }, data: { ...data, updatedAt }, select: { tenantId: true } });
    stamp = updatedAt.toISOString();
  }
  return { ok: true, changed, siteUpdatedAt: stamp };
}

/** GA SIT-UE: la lateral de Base para el editor, con la chica firmada 60 s (bucket privado). No exportada: no es action. */
async function baseSideDto(side: {
  id: string;
  width: number;
  height: number;
  focusX: number;
  focusY: number;
  thumbKey: string;
}): Promise<SiteImageDTO> {
  const signed = await storageSign(SITE_IMAGE_BUCKET, side.thumbKey, 60);
  return {
    id: side.id,
    kind: "BASE_SIDE",
    width: side.width,
    height: side.height,
    focusX: side.focusX,
    focusY: side.focusY,
    previewUrl: signed.ok ? signed.data : null,
  };
}
