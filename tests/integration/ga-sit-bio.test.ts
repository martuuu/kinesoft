/**
 * [GA-SIT-BIO1..3] GA SIT-BIO (corrida 6, M42; D-SIT-8, D-SIT-26, C-SIT11) — `setOwnSiteBio`: la presentación del
 * profesional para el Sitio del consultorio (`Practitioner.bio`), contra Postgres en los dos roles (`kinesoft_app` con
 * RLS y owner BYPASSRLS).
 *
 * Contrato:
 *   - Solo la propia: el profesional del ACTOR (nunca un id del input; una clave de más se rechaza). El Titular escribe
 *     la suya, no la de otro; quien no atiende (Secretaria) → «Esto lo configura cada profesional…». Otro consultorio
 *     no se toca.
 *   - Espejo del CHECK `Practitioner_bio_check`: ≤ 400 caracteres de Postgres (un emoji = 1), vacía o solo espacios =
 *     NULL; 401 → rechazo con `fieldErrors.bio`, sin write.
 *   - Guardar invalida la sede: `revalidateTag(CLINIC_SITES_TAG)` fuera de la tx; mismo texto = sin write, sin audit y
 *     sin revalidar. Audit `practitioner.site_bio` con los largos, nunca el texto.
 *
 * Símbolos reales; se mockea solo la cookie (`asUser`).
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import type { PrismaClient } from "@prisma/client";
import { setOwnSiteBio } from "@/lib/practitioner-self-settings";
import { SELF_SETTINGS_COPY as COPY } from "@/lib/practitioner-self-settings-logic";
import { SITE_BIO_COPY, SITE_BIO_MAX } from "@/lib/practitioner-self-settings-schemas";
import { CLINIC_SITES_TAG } from "@/lib/cache-tags";
import { asUser } from "@/tests/helpers/actor";
import { revalidatePathSpy, revalidateTagSpy } from "@/tests/helpers/integration-setup";
import {
  ownerClient,
  createEphemeralTenant,
  addPractitioner,
  addStaff,
  type EphemeralTenant,
} from "@/tests/helpers/tenant-factory";

const RUN = process.env.INTEGRATION === "1";

describe.skipIf(!RUN)("[GA-SIT-BIO] presentación propia para el Sitio", () => {
  let db: PrismaClient;
  let A: EphemeralTenant;
  let B: EphemeralTenant;
  let P1: { userId: string; practitionerId: string };
  let P2: { userId: string; practitionerId: string };
  let sec: string;

  const bioOf = async (id: string) => (await db.practitioner.findUniqueOrThrow({ where: { id }, select: { bio: true } })).bio;
  const audits = (tenantId: string, entityId: string) =>
    db.auditEvent.findMany({ where: { tenantId, action: "practitioner.site_bio", entityId }, orderBy: { createdAt: "asc" } });

  beforeAll(async () => {
    db = ownerClient();
    A = await createEphemeralTenant(db, { saasPlan: "CLINICA" });
    B = await createEphemeralTenant(db, { saasPlan: "CLINICA" });
    P1 = await addPractitioner(db, A);
    P2 = await addPractitioner(db, A);
    sec = (await addStaff(db, A, "ASSISTANT", { grantSettings: true })).userId;
  });

  afterAll(async () => {
    await A?.cleanup();
    await B?.cleanup();
    await db?.$disconnect();
  });

  beforeEach(() => {
    revalidatePathSpy.mockClear();
    revalidateTagSpy.mockClear();
  });

  it("[GA-SIT-BIO1] solo la propia: el profesional y el Titular escriben la suya; nadie la de otro; quien no atiende, no", async () => {
    asUser(P1.userId);
    const text = "  Kinesióloga deportiva.\r\n\r\n\r\nRodilla y hombro.  ";
    expect(await setOwnSiteBio({ bio: text })).toEqual({ ok: true, data: { bio: "Kinesióloga deportiva.\n\nRodilla y hombro." } });
    expect(await bioOf(P1.practitionerId)).toBe("Kinesióloga deportiva.\n\nRodilla y hombro.");
    expect(await bioOf(P2.practitionerId)).toBeNull();

    // Un id del input no existe: la clave de más se rechaza y no se escribe nada (ni la propia ni la ajena).
    asUser(P2.userId);
    expect(await setOwnSiteBio({ bio: "Pisada", practitionerId: P1.practitionerId } as never)).toEqual({
      ok: false,
      error: SITE_BIO_COPY.invalid,
    });
    expect(await bioOf(P1.practitionerId)).toBe("Kinesióloga deportiva.\n\nRodilla y hombro.");
    expect(await bioOf(P2.practitionerId)).toBeNull();

    // El Titular (atiende: tiene su `Practitioner`) escribe la SUYA; la de P1 queda como estaba (D-SIT-26).
    asUser(A.userId);
    expect(await setOwnSiteBio({ bio: "Titular del consultorio." })).toEqual({ ok: true, data: { bio: "Titular del consultorio." } });
    expect(await bioOf(A.practitionerId)).toBe("Titular del consultorio.");
    expect(await bioOf(P1.practitionerId)).toBe("Kinesióloga deportiva.\n\nRodilla y hombro.");

    // Secretaria con «Configuración»: no tiene profesional → copy, sin write.
    asUser(sec);
    expect(await setOwnSiteBio({ bio: "No" })).toEqual({ ok: false, error: COPY.ownOnly });

    // El otro consultorio no se enteró.
    expect(await bioOf(B.practitionerId)).toBeNull();
    expect(await audits(B.tenantId, B.practitionerId)).toHaveLength(0);
  });

  it("[GA-SIT-BIO2] 401 caracteres → rechazado sin write; 400 emojis (800 UTF-16) entran; vacía = NULL", async () => {
    asUser(P2.userId);
    const over = "a".repeat(SITE_BIO_MAX + 1);
    expect(await setOwnSiteBio({ bio: over })).toEqual({
      ok: false,
      error: SITE_BIO_COPY.tooLong,
      fieldErrors: { bio: [SITE_BIO_COPY.tooLong] },
    });
    expect(await bioOf(P2.practitionerId)).toBeNull();

    // `char_length` cuenta puntos de código: 400 emojis cumplen el CHECK aunque `String.length` dé 800.
    const emojis = "🦵".repeat(SITE_BIO_MAX);
    expect(emojis.length).toBe(SITE_BIO_MAX * 2);
    expect(await setOwnSiteBio({ bio: emojis })).toMatchObject({ ok: true });
    expect(await bioOf(P2.practitionerId)).toBe(emojis);
    expect(await setOwnSiteBio({ bio: emojis + "🦵" })).toMatchObject({ ok: false, error: SITE_BIO_COPY.tooLong });

    // Solo espacios = borrarla (el CHECK no admite '' ni solo espacios).
    expect(await setOwnSiteBio({ bio: "   \n  " })).toEqual({ ok: true, data: { bio: null } });
    expect(await bioOf(P2.practitionerId)).toBeNull();
    expect(await setOwnSiteBio({ bio: 42 } as never)).toEqual({ ok: false, error: SITE_BIO_COPY.invalid });
  });

  it("[GA-SIT-BIO3] guardar invalida la sede (CLINIC_SITES_TAG) y audita los largos; mismo texto = no-op", async () => {
    asUser(P1.userId);
    expect(await setOwnSiteBio({ bio: "Osteópata." })).toEqual({ ok: true, data: { bio: "Osteópata." } });
    expect(revalidateTagSpy).toHaveBeenCalledWith(CLINIC_SITES_TAG);
    expect(revalidatePathSpy).toHaveBeenCalledWith("/configuracion");
    const ev = await audits(A.tenantId, P1.practitionerId);
    const last = ev[ev.length - 1];
    expect(last.actorId).toBe(P1.userId);
    expect(last.payload).toEqual({ fromLength: 41, toLength: 10 });
    expect(JSON.stringify(last.payload)).not.toContain("Osteópata");

    revalidateTagSpy.mockClear();
    revalidatePathSpy.mockClear();
    const before = (await audits(A.tenantId, P1.practitionerId)).length;
    expect(await setOwnSiteBio({ bio: " Osteópata. " })).toEqual({ ok: true, data: { bio: "Osteópata." } });
    expect(revalidateTagSpy).not.toHaveBeenCalled();
    expect(revalidatePathSpy).not.toHaveBeenCalled();
    expect(await audits(A.tenantId, P1.practitionerId)).toHaveLength(before);

    // Borrarla también invalida (el Sitio deja de mostrarla).
    expect(await setOwnSiteBio({ bio: null })).toEqual({ ok: true, data: { bio: null } });
    expect(revalidateTagSpy).toHaveBeenCalledWith(CLINIC_SITES_TAG);
    expect(await bioOf(P1.practitionerId)).toBeNull();
  });
});
