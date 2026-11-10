/**
 * CF5-V (§32, diseño UX §0 «Logo in the topbar» y §5 [CF5-V1]) · subir y sacar el logo del consultorio revalidan SOLO
 * si salió bien.
 *
 * Por qué: desde CF5 el campo del logo (`components/configuracion/panels/practice-asset-field.tsx`) ya no hace ningún
 * `router.refresh()`: el logo nuevo llega a la barra de arriba (marca calculada por request en `app/(app)/layout.tsx`)
 * y a la sede `/<slug>` SOLO porque la action llama `revalidatePath`/`revalidateTag` (en Next 14.2 la respuesta de una
 * server action renderiza desde la raíz, diseño §0). Si una rama OK dejara de revalidar, la barra quedaría con el logo
 * viejo sin que ningún test de UI lo note; y si una rama de error revalidara, el cliente pintaría un árbol «nuevo» que
 * no cambió (doble render gratis y, en la sede, un MISS de CDN por nada). Mismo patrón que
 * `bookings-pf0d-revalidate.test.ts`: actions reales contra Postgres, solo `next/cache` (spy del setup) y el admin
 * client de Storage (`tests/helpers/storage-fake.ts`) mockeados. Se corre con los dos roles.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { PrismaClient } from "@prisma/client";
import { addPractitioner, createEphemeralTenant, ownerClient, type EphemeralTenant } from "@/tests/helpers/tenant-factory";
import { asUser } from "@/tests/helpers/actor";
import { storageFake } from "@/tests/helpers/storage-fake";
import { png, pngFile } from "@/tests/helpers/image-bytes";
import { revalidatePathSpy, revalidateTagSpy } from "@/tests/helpers/integration-setup";
import { CLINIC_SITES_TAG } from "@/lib/cache-tags";

vi.mock("@/lib/supabase/admin", async () => {
  const { storageFake: fake } = await import("@/tests/helpers/storage-fake");
  return { getSupabaseAdminClient: () => fake.client() };
});

const RUN = process.env.INTEGRATION === "1";
const enc = (s: string) => new TextEncoder().encode(s);

function form(bytes: Uint8Array, type: string, expectedUpdatedAt?: string): FormData {
  const fd = new FormData();
  fd.set("file", new File([new Uint8Array(bytes)], "logo.png", { type }));
  if (expectedUpdatedAt !== undefined) fd.set("expectedUpdatedAt", expectedUpdatedAt);
  return fd;
}

describe.skipIf(!RUN)("[CF5-V1] logo del consultorio: revalida solo si salió bien", () => {
  let db: PrismaClient;
  let A: EphemeralTenant;
  let pro: { userId: string };
  const assets = () => import("@/lib/practice-assets");

  const expectRevalidatedAll = () => {
    expect(revalidatePathSpy).toHaveBeenCalledWith("/configuracion");
    expect(revalidatePathSpy).toHaveBeenCalledWith(`/${A.slug}`);
    expect(revalidateTagSpy).toHaveBeenCalledWith(CLINIC_SITES_TAG);
  };
  const expectNothingRevalidated = () => {
    expect(revalidatePathSpy).not.toHaveBeenCalled();
    expect(revalidateTagSpy).not.toHaveBeenCalled();
  };
  const logoRow = () =>
    db.tenant.findUniqueOrThrow({ where: { id: A.tenantId }, select: { logoStorageKey: true, logoUpdatedAt: true } });

  beforeAll(async () => {
    db = ownerClient();
    A = await createEphemeralTenant(db);
    // Profesional sin «Configuración»: no tiene `tenant.sensitive` (el logo es del consultorio).
    pro = await addPractitioner(db, A, "PRACTITIONER");
  });

  afterAll(async () => {
    await A?.cleanup();
    await db?.$disconnect();
  });

  beforeEach(() => {
    revalidatePathSpy.mockClear();
    revalidateTagSpy.mockClear();
  });

  afterEach(() => storageFake.reset());

  it("[CF5-V1a] subir OK → revalida Configuración, la sede /<slug> y el tag de sedes; la fila queda con el logo", async () => {
    asUser(A.userId);
    const { uploadTenantLogo } = await assets();
    const r = await uploadTenantLogo(form(pngFile(400, 100), "image/png"));
    expect(r).toMatchObject({ ok: true });
    expectRevalidatedAll();
    const row = await logoRow();
    expect(row.logoStorageKey).not.toBeNull();
    expect(row.logoUpdatedAt?.toISOString()).toBe((r as { data: { updatedAt: string } }).data.updatedAt);
  });

  it("[CF5-V1b] subir con bytes que no son imagen → error y NO revalida nada; la fila no cambia", async () => {
    asUser(A.userId);
    const before = await logoRow();
    const { uploadTenantLogo } = await assets();
    const r = await uploadTenantLogo(form(enc("<svg xmlns='http://www.w3.org/2000/svg'/>"), "image/png"));
    expect(r).toMatchObject({ ok: false });
    expectNothingRevalidated();
    expect(await logoRow()).toEqual(before);
  });

  it("[CF5-V1c] Storage falla al subir → error y NO revalida nada; la fila no cambia", async () => {
    asUser(A.userId);
    const before = await logoRow();
    storageFake.failOps.add("upload");
    const { uploadTenantLogo } = await assets();
    const r = await uploadTenantLogo(form(pngFile(400, 100), "image/png"));
    expect(r).toMatchObject({ ok: false });
    expectNothingRevalidated();
    expect(await logoRow()).toEqual(before);
  });

  it("[CF5-V1d] conflicto (otra pestaña cambió el logo: `expectedUpdatedAt` viejo) → error y NO revalida nada", async () => {
    asUser(A.userId);
    const before = await logoRow();
    expect(before.logoUpdatedAt).not.toBeNull();
    const { uploadTenantLogo } = await assets();
    const r = await uploadTenantLogo(form(pngFile(400, 100), "image/png", "2020-01-01T00:00:00.000Z"));
    expect(r).toMatchObject({ ok: false });
    expectNothingRevalidated();
    expect(await logoRow()).toEqual(before);
  });

  it("[CF5-V1e] sin `tenant.sensitive` (profesional sin Configuración): subir y sacar → error y NO revalida nada", async () => {
    asUser(pro.userId);
    const before = await logoRow();
    const { uploadTenantLogo, removeTenantLogo } = await assets();
    expect(await uploadTenantLogo(form(png(10, 10), "image/png"))).toMatchObject({ ok: false });
    expect(await removeTenantLogo()).toMatchObject({ ok: false });
    expectNothingRevalidated();
    expect(await logoRow()).toEqual(before);
  });

  it("[CF5-V1f] sacar OK → revalida Configuración, la sede /<slug> y el tag de sedes; la fila queda sin logo", async () => {
    asUser(A.userId);
    expect((await logoRow()).logoStorageKey).not.toBeNull();
    const { removeTenantLogo } = await assets();
    expect(await removeTenantLogo()).toEqual({ ok: true, data: undefined });
    expectRevalidatedAll();
    expect(await logoRow()).toEqual({ logoStorageKey: null, logoUpdatedAt: null });
  });
});
