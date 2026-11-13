/**
 * F1 · EJ-XS (W1) · compartidos con peso y descanso + link público `/e/<code>` + WhatsApp (C-EJ5, C-EJ6, C-EJ9, C-EJ12).
 * Diseño: `wip-20/bc-design-f1.md` §C. Handoff de EJ-MIG: revocar limpia `publicCode` en el MISMO UPDATE (EJ-MIG-H1).
 *
 * Símbolos REALES: las actions de `lib/patient-exercise-shares.ts` con el `getActor()` real (solo se mockea la sesión de
 * Supabase con `asUser`), `getPatientShareContact` real adentro de la de WhatsApp. Corre en los 3 roles
 * (`test:integration` = kinesoft_app con RLS; `:owner` = BYPASSRLS como prod; `:service`).
 *
 *   [EJ-XS1] compartir con peso y descanso: sin las claves → precarga los defaults del ejercicio; `null` explícito →
 *            sin peso; valores guardados tal cual; fuera de rango → error de campo, sin fila.
 *   [EJ-XS2] corregir peso y descanso con el CAS; manejar el link NO mueve `updatedAt` (el cajón abierto no queda
 *            «desactualizado» por copiar el link); revocado → «ya no está compartido».
 *   [EJ-XS3] `getOrCreateExerciseShareLink` idempotente (también con dos llamadas a la vez): un solo código base58 de 12
 *            (= el DTO `{code, issuedAt}` y el `publicLink` del cajón), audit `link.create` una vez y solo con ids; el
 *            código nunca va a un log.
 *   [EJ-XS4] «Regenerar» cambia el código y el anterior deja de existir; «Desactivar» → NULL (idempotente); volver a
 *            pedirlo da uno nuevo. Audit `link.rotate` / `link.disable`. Colisión del único global → reintenta con otro;
 *            3 seguidas → error genérico sin escribir. ZA-3: la colisión se detecta con un EXISTS previo y el código
 *            no sale por ningún log (con owner, el DETAIL del 23505 lo traía).
 *   [EJ-XS5] revocar el compartido limpia `publicCode` y `publicCodeIssuedAt` en el mismo UPDATE; después, las acciones
 *            del link y WhatsApp → «ya no está compartido»; ejercicio o ficha archivados → no se emite link (el que ya
 *            había se ve y se desactiva).
 *   [EJ-XS6] WhatsApp (C-EJ9): `wa.me/<celular>?text=` con «Hola {nombre}…{url}» sin datos clínicos; sin celular →
 *            `wa.me/?text=`. Permisos: acceso básico y Secretaria → rechazo; otro consultorio → no encontrado; sin
 *            módulo → copy del módulo. Ninguno toca la fila.
 */
import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from "vitest";
import type { PrismaClient } from "@prisma/client";
import {
  shareExercise,
  updateExerciseSharePrescription,
  revokeExerciseShare,
  listPatientExerciseShares,
  getOrCreateExerciseShareLink,
  rotateExerciseShareLink,
  disableExerciseShareLink,
  getExerciseShareWhatsApp,
} from "@/lib/patient-exercise-shares";
import { EXERCISE_SHARE_COPY, EXERCISE_SHARE_LINK_COPY } from "@/lib/exercise-share-types";
import { exerciseLinkUrl } from "@/lib/exercise-link-logic";
import { env } from "@/lib/env";
import { MODULE_DENIED_COPY } from "@/lib/tenant-modules";
import { normalizeArMobile } from "@/lib/phone-e164";
import { logger } from "@/lib/logger";
import {
  ownerClient,
  createEphemeralTenant,
  addPatient,
  addPractitioner,
  addStaff,
  uniqueSuffix,
  type EphemeralTenant,
} from "@/tests/helpers/tenant-factory";
import { asUser } from "@/tests/helpers/actor";

// Fuente de códigos controlable SOLO para forzar una colisión del único global (≈ 0 con ~70 bits, imposible de provocar
// de otra forma). Sin nada en la cola, el generador REAL (`randomBytes`). Las actions no se mockean.
const codes = vi.hoisted(() => ({ queue: [] as string[] }));
vi.mock("@/lib/exercise-link-code", async (orig) => {
  const real = await orig<typeof import("@/lib/exercise-link-code")>();
  return { generateExerciseLinkCode: () => codes.queue.shift() ?? real.generateExerciseLinkCode() };
});

const RUN = process.env.INTEGRATION === "1";
const CODE_RE = /^[1-9A-HJ-NP-Za-km-z]{12}$/;
const MOBILE = "11 2345 6789";

describe.skipIf(!RUN)("EJ-XS · compartidos con peso/descanso, link público y WhatsApp", () => {
  let db: PrismaClient;
  let K: EphemeralTenant;
  let B: EphemeralTenant;
  let G: EphemeralTenant;
  let pK: string; // con celular
  let pK2: string; // sin teléfono
  let pB: string;
  let pG: string;
  let exK: string; // propio con defaults de peso y descanso
  let exPlain: string; // propio sin defaults
  let clinicName: string;

  const exercise = async (data: {
    name: string;
    tenantId: string | null;
    archivedAt?: Date;
    defaultWeightGrams?: number;
    defaultRestSeconds?: number;
    instructions?: string;
  }) => (await db.exercise.create({ data: { slug: `ejxs-${uniqueSuffix()}`, ...data } })).id;

  const row = (id: string) => db.patientExerciseShare.findUniqueOrThrow({ where: { id } });

  /** Un compartido vivo nuevo (ejercicio propio nuevo: el único vivo es por ficha y ejercicio). */
  const freshShare = async (patientId = pK, extra: { instructions?: string } = {}) => {
    asUser(K.userId);
    const ex = await exercise({ name: `Ej ${uniqueSuffix()}`, tenantId: K.tenantId });
    const r = await shareExercise({ patientId, exerciseId: ex, prescription: { instructions: extra.instructions } });
    if (!r.ok) throw new Error(`share: ${r.error}`);
    return { id: r.data.id, exerciseId: ex, updatedAt: r.data.updatedAt };
  };

  const audits = (action: string, entityId: string) =>
    db.auditEvent.findMany({ where: { tenantId: K.tenantId, action, entityId } });

  beforeAll(async () => {
    db = ownerClient();
    K = await createEphemeralTenant(db, { saasPlan: "CONSULTORIO" });
    B = await createEphemeralTenant(db, { saasPlan: "CONSULTORIO" });
    G = await createEphemeralTenant(db, { vertical: "GENERAL" });
    pK = await addPatient(db, K, { firstName: "Lucía", lastName: "Apellidoprivado", phone: MOBILE });
    pK2 = await addPatient(db, K, { firstName: "Sinfono" });
    pB = await addPatient(db, B);
    pG = await addPatient(db, G);
    exK = await exercise({
      name: "Sentadilla búlgara",
      tenantId: K.tenantId,
      defaultWeightGrams: 2500,
      defaultRestSeconds: 90,
      instructions: "Del catálogo",
    });
    exPlain = await exercise({ name: "Plancha", tenantId: K.tenantId });
    clinicName = (await db.tenant.findUniqueOrThrow({ where: { id: K.tenantId } })).name;
  });

  afterEach(() => {
    asUser(K.userId);
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    if (!db) return;
    await K?.cleanup();
    await B?.cleanup();
    await G?.cleanup();
    await db.$disconnect();
  });

  it("[EJ-XS1] peso y descanso: defaults del ejercicio si no vienen, null explícito, rango", async () => {
    asUser(K.userId);
    // Sin las claves → precarga los defaults del ejercicio (C-EJ5).
    const d = await shareExercise({ patientId: pK, exerciseId: exK, prescription: { sets: 3 } });
    expect(d.ok).toBe(true);
    if (!d.ok) return;
    expect(d.data.prescription).toMatchObject({ sets: 3, weightGrams: 2500, restSeconds: 90 });
    expect(await row(d.data.id)).toMatchObject({ weightGrams: 2500, restSeconds: 90 });

    // Valores propios y `null` explícito (el profesional sacó el peso del default).
    const own = await shareExercise({ patientId: pK, exerciseId: exPlain, prescription: { weightGrams: 1500, restSeconds: 45 } });
    expect(own.ok).toBe(true);
    if (own.ok) expect(await row(own.data.id)).toMatchObject({ weightGrams: 1500, restSeconds: 45 });
    const none = await shareExercise({ patientId: pK2, exerciseId: exK, prescription: { weightGrams: null, restSeconds: null } });
    expect(none.ok).toBe(true);
    if (none.ok) expect(await row(none.data.id)).toMatchObject({ weightGrams: null, restSeconds: null });

    // Fuera de rango: lo frena zod (error de campo), no la base.
    const ex = await exercise({ name: "Rango", tenantId: K.tenantId });
    for (const prescription of [{ weightGrams: 300001 }, { weightGrams: 0 }, { restSeconds: 901 }, { restSeconds: 0 }]) {
      const r = await shareExercise({ patientId: pK, exerciseId: ex, prescription });
      expect(r.ok).toBe(false);
      if (!r.ok) expect(Object.keys(r.fieldErrors ?? {}).length).toBeGreaterThan(0);
    }
    expect(await db.patientExerciseShare.count({ where: { exerciseId: ex } })).toBe(0);
  });

  it("[EJ-XS2] corregir peso/descanso con CAS; el link no mueve `updatedAt`; revocado → error", async () => {
    const s = await freshShare();
    const u = await updateExerciseSharePrescription({
      id: s.id,
      expectedUpdatedAt: s.updatedAt,
      prescription: { weightGrams: 5000, restSeconds: 60 },
    });
    expect(u.ok).toBe(true);
    if (!u.ok) return;
    expect(u.data.prescription).toMatchObject({ weightGrams: 5000, restSeconds: 60 });
    expect(await row(s.id)).toMatchObject({ weightGrams: 5000, restSeconds: 60 });

    // Copiar / regenerar / desactivar el link no invalida el CAS del cajón abierto.
    expect((await getOrCreateExerciseShareLink({ id: s.id })).ok).toBe(true);
    expect((await rotateExerciseShareLink({ id: s.id })).ok).toBe(true);
    expect((await disableExerciseShareLink({ id: s.id })).ok).toBe(true);
    expect((await row(s.id)).updatedAt.toISOString()).toBe(u.data.updatedAt);
    const again = await updateExerciseSharePrescription({
      id: s.id,
      expectedUpdatedAt: u.data.updatedAt,
      prescription: { weightGrams: null, restSeconds: 120 },
    });
    expect(again.ok).toBe(true);
    expect(await row(s.id)).toMatchObject({ weightGrams: null, restSeconds: 120 });

    // Stale sigue andando con las columnas nuevas.
    const stale = await updateExerciseSharePrescription({
      id: s.id,
      expectedUpdatedAt: u.data.updatedAt,
      prescription: { weightGrams: 1000 },
    });
    expect(stale.ok).toBe(false);
    if (!stale.ok) expect(stale.error).toMatch(/cambió/);

    expect((await revokeExerciseShare({ id: s.id })).ok).toBe(true);
    const onRevoked = await updateExerciseSharePrescription({
      id: s.id,
      expectedUpdatedAt: again.ok ? again.data.updatedAt : u.data.updatedAt,
      prescription: { weightGrams: 1000 },
    });
    expect(onRevoked).toEqual({ ok: false, error: EXERCISE_SHARE_COPY.alreadyRevoked });
  });

  it("[EJ-XS3] link: idempotente (también en paralelo), base58 de 12, audit una vez con ids, sin logs del código", async () => {
    const s = await freshShare();
    const logged: unknown[] = [];
    for (const level of ["info", "warn", "error", "debug"] as const) {
      const fn = (logger as unknown as Record<string, unknown>)[level];
      if (typeof fn === "function") {
        vi.spyOn(logger as unknown as Record<string, (...a: unknown[]) => void>, level).mockImplementation((...a) => {
          logged.push(a);
        });
      }
    }

    const [a, b] = await Promise.all([
      getOrCreateExerciseShareLink({ id: s.id }),
      getOrCreateExerciseShareLink({ id: s.id }),
    ]);
    expect(a.ok && b.ok).toBe(true);
    if (!a.ok || !b.ok) return;
    const r = await row(s.id);
    expect(r.publicCode).toMatch(CODE_RE);
    expect(r.publicCodeIssuedAt).not.toBeNull();
    expect(a.data).toEqual({ code: r.publicCode, issuedAt: r.publicCodeIssuedAt!.toISOString() });
    expect(b.data).toEqual(a.data);
    // El cajón lo ve en `publicLink` (lista del staff) sin pedirlo de nuevo.
    const list = await listPatientExerciseShares({ patientId: pK });
    expect(list.ok && list.data.find((x) => x.id === s.id)?.publicLink).toEqual(a.data);

    const c = await getOrCreateExerciseShareLink({ id: s.id });
    expect(c).toEqual(a);

    const ev = await audits("patient.exerciseShare.link.create", s.id);
    expect(ev).toHaveLength(1);
    expect(ev[0].payload).toEqual({ patientId: pK, exerciseId: s.exerciseId });
    expect(JSON.stringify(ev[0])).not.toContain(r.publicCode!);
    expect(JSON.stringify(logged)).not.toContain(r.publicCode!);
  });

  it("[EJ-XS4] regenerar mata el anterior; desactivar → NULL (idempotente); pedirlo de nuevo da otro", async () => {
    const s = await freshShare();
    const first = await getOrCreateExerciseShareLink({ id: s.id });
    expect(first.ok).toBe(true);
    const code1 = (await row(s.id)).publicCode!;

    const rot = await rotateExerciseShareLink({ id: s.id });
    expect(rot.ok).toBe(true);
    if (!rot.ok) return;
    const code2 = (await row(s.id)).publicCode!;
    expect(code2).toMatch(CODE_RE);
    expect(code2).not.toBe(code1);
    expect(rot.data.code).toBe(code2);
    expect(await db.patientExerciseShare.count({ where: { publicCode: code1 } })).toBe(0);
    const rotEv = await audits("patient.exerciseShare.link.rotate", s.id);
    expect(rotEv).toHaveLength(1);
    expect(rotEv[0].payload).toEqual({ patientId: pK, exerciseId: s.exerciseId });

    const off = await disableExerciseShareLink({ id: s.id });
    expect(off.ok).toBe(true);
    expect(await row(s.id)).toMatchObject({ publicCode: null, publicCodeIssuedAt: null, revokedAt: null });
    // Dos veces: ok sin otro audit (el cajón puede quedar con el botón viejo).
    expect((await disableExerciseShareLink({ id: s.id })).ok).toBe(true);
    const offEv = await audits("patient.exerciseShare.link.disable", s.id);
    expect(offEv).toHaveLength(1);
    expect(offEv[0].payload).toEqual({ patientId: pK, exerciseId: s.exerciseId });

    const back = await getOrCreateExerciseShareLink({ id: s.id });
    expect(back.ok).toBe(true);
    const code3 = (await row(s.id)).publicCode!;
    expect(code3).toMatch(CODE_RE);
    expect([code1, code2]).not.toContain(code3);
    expect(await audits("patient.exerciseShare.link.create", s.id)).toHaveLength(2);

    // Regenerar sin link vivo emite uno (el botón también sirve de «crear»); se audita como alta.
    expect((await disableExerciseShareLink({ id: s.id })).ok).toBe(true);
    const fromNone = await rotateExerciseShareLink({ id: s.id });
    expect(fromNone.ok).toBe(true);
    expect((await row(s.id)).publicCode).toMatch(CODE_RE);
    expect(await audits("patient.exerciseShare.link.create", s.id)).toHaveLength(3);
    expect(await audits("patient.exerciseShare.link.rotate", s.id)).toHaveLength(1);

    // Colisión con el código de OTRO compartido (único global): la tx se reintenta entera con otro código.
    const taken = (await row(s.id)).publicCode!;
    const c = await freshShare();
    codes.queue.push(taken);
    const r = await getOrCreateExerciseShareLink({ id: c.id });
    expect(r.ok).toBe(true);
    expect(codes.queue).toHaveLength(0);
    const cCode = (await row(c.id)).publicCode!;
    expect(cCode).toMatch(CODE_RE);
    expect(cCode).not.toBe(taken);
    expect(await audits("patient.exerciseShare.link.create", c.id)).toHaveLength(1);
    // Tres seguidas: error genérico, sin código ni audit (y el código ajeno intacto).
    const d = await freshShare();
    codes.queue.push(taken, taken, taken);
    expect(await rotateExerciseShareLink({ id: d.id })).toEqual({ ok: false, error: EXERCISE_SHARE_LINK_COPY.generic });
    codes.queue.length = 0;
    expect((await row(d.id)).publicCode).toBeNull();
    expect(await audits("patient.exerciseShare.link.create", d.id)).toHaveLength(0);
    expect((await row(s.id)).publicCode).toBe(taken);
  });

  it("[EJ-XS4] ZA-3: una colisión del código no lo imprime en ningún log (C-EJ6), en el alta ni al regenerar", async () => {
    // Bajo el rol owner (= prod, BYPASSRLS) el 23505 trae `Key ("publicCode")=(<código>) already exists.` y Prisma
    // (`log: ["error"]`, `lib/db.ts`) lo imprimía por consola: era el link VIVO de otro compartido.
    const owner = await freshShare();
    expect((await getOrCreateExerciseShareLink({ id: owner.id })).ok).toBe(true);
    const taken = (await row(owner.id)).publicCode!;

    const sinks = (["error", "warn", "log", "info", "debug"] as const).map((k) => vi.spyOn(console, k).mockImplementation(() => {}));
    const out = vi.spyOn(process.stdout, "write");
    const err = vi.spyOn(process.stderr, "write");
    const c = await freshShare();
    codes.queue.push(taken);
    expect((await getOrCreateExerciseShareLink({ id: c.id })).ok).toBe(true);
    const d = await freshShare();
    expect((await getOrCreateExerciseShareLink({ id: d.id })).ok).toBe(true);
    codes.queue.push(taken);
    expect((await rotateExerciseShareLink({ id: d.id })).ok).toBe(true);
    expect(codes.queue).toHaveLength(0);

    const printed = JSON.stringify([...sinks, out, err].flatMap((s) => s.mock.calls.map((args) => args.map(String))));
    expect(printed).not.toContain(taken);
    expect((await row(owner.id)).publicCode).toBe(taken);
    expect((await row(c.id)).publicCode).not.toBe(taken);
    expect((await row(d.id)).publicCode).not.toBe(taken);
  });

  it("[EJ-XS5] revocar limpia el código en el mismo UPDATE; después el link no se maneja; archivado sin link", async () => {
    const s = await freshShare();
    expect((await getOrCreateExerciseShareLink({ id: s.id })).ok).toBe(true);
    expect((await row(s.id)).publicCode).toMatch(CODE_RE);

    const rev = await revokeExerciseShare({ id: s.id });
    expect(rev.ok).toBe(true);
    const after = await row(s.id);
    expect(after.revokedAt).not.toBeNull();
    expect(after.publicCode).toBeNull();
    expect(after.publicCodeIssuedAt).toBeNull();

    for (const act of [getOrCreateExerciseShareLink, rotateExerciseShareLink, disableExerciseShareLink, getExerciseShareWhatsApp]) {
      expect(await act({ id: s.id })).toEqual({ ok: false, error: EXERCISE_SHARE_LINK_COPY.notLive });
    }
    expect(await row(s.id)).toMatchObject({ publicCode: null, publicCodeIssuedAt: null });

    // Ejercicio archivado después de compartir: el link público no lo mostraría → no se emite.
    const arch = await freshShare();
    await db.exercise.update({ where: { id: arch.exerciseId }, data: { archivedAt: new Date() } });
    const r = await getOrCreateExerciseShareLink({ id: arch.id });
    expect(r.ok).toBe(false);
    expect((await row(arch.id)).publicCode).toBeNull();
    // Desactivar sí anda (sacar un link nunca se bloquea).
    expect((await disableExerciseShareLink({ id: arch.id })).ok).toBe(true);

    // Ficha archivada: no se emite uno nuevo; el que ya tenía se devuelve (para mostrarlo) y se puede desactivar.
    const pArch = await addPatient(db, K, { firstName: "Archivada" });
    const sa = await freshShare(pArch);
    expect((await getOrCreateExerciseShareLink({ id: sa.id })).ok).toBe(true);
    const saCode = (await row(sa.id)).publicCode;
    await db.patient.update({ where: { id: pArch }, data: { archivedAt: new Date() } });
    expect((await rotateExerciseShareLink({ id: sa.id })).ok).toBe(false);
    expect((await row(sa.id)).publicCode).toBe(saCode);
    const kept = await getOrCreateExerciseShareLink({ id: sa.id });
    expect(kept.ok && kept.data.code).toBe(saCode);
    expect((await disableExerciseShareLink({ id: sa.id })).ok).toBe(true);
    expect((await getOrCreateExerciseShareLink({ id: sa.id })).ok).toBe(false);
    expect((await row(sa.id)).publicCode).toBeNull();
  });

  it("[EJ-XS6] WhatsApp con texto armado sin datos clínicos; permisos, aislamiento y módulo", async () => {
    const s = await freshShare(pK, { instructions: "Despacio con la rodilla" });
    const wa = await getExerciseShareWhatsApp({ id: s.id });
    expect(wa.ok).toBe(true);
    if (!wa.ok) return;
    const code = (await row(s.id)).publicCode!;
    expect(code).toMatch(CODE_RE);
    expect(wa.data.link.code).toBe(code);
    const url = exerciseLinkUrl(env.NEXT_PUBLIC_APP_URL, code)!;
    expect(url.endsWith(`/e/${code}`)).toBe(true);
    const e164 = normalizeArMobile(MOBILE);
    expect(e164.ok).toBe(true);
    if (!e164.ok) return;
    expect(wa.data.recipient).toBe("ok");
    expect(wa.data.waUrl.startsWith(`https://wa.me/${e164.e164.replace(/^\+/, "")}?text=`)).toBe(true);
    const text = decodeURIComponent(wa.data.waUrl.split("?text=")[1]);
    const exName = (await db.exercise.findUniqueOrThrow({ where: { id: s.exerciseId } })).name;
    expect(text).toContain("Hola Lucía");
    expect(text).toContain(`«${exName}»`);
    expect(text).toContain(clinicName);
    expect(text).toBe(`Hola Lucía, te comparto el ejercicio «${exName}» de ${clinicName}: ${url}`);
    expect(text).not.toContain("Despacio");
    expect(text).not.toContain("Apellidoprivado");
    // Pedirlo dos veces reusa el mismo link (idempotente, una sola alta).
    const wa2 = await getExerciseShareWhatsApp({ id: s.id });
    expect(wa2.ok && wa2.data.link).toEqual(wa.data.link);
    expect(await audits("patient.exerciseShare.link.create", s.id)).toHaveLength(1);

    // Sin celular válido → sin destinatario.
    const s2 = await freshShare(pK2);
    const wa3 = await getExerciseShareWhatsApp({ id: s2.id });
    expect(wa3.ok).toBe(true);
    if (wa3.ok) {
      expect(wa3.data.waUrl.startsWith("https://wa.me/?text=")).toBe(true);
      expect(wa3.data.recipient).not.toBe("ok");
    }

    // Permisos (D-PP-19): acceso básico y Secretaria no manejan el link ni arman el WhatsApp.
    const s3 = await freshShare();
    const before = await row(s3.id);
    const basic = await addPractitioner(db, K);
    const sec = await addStaff(db, K, "ASSISTANT");
    const acts = [getOrCreateExerciseShareLink, rotateExerciseShareLink, disableExerciseShareLink, getExerciseShareWhatsApp];
    for (const uid of [basic.userId, sec.userId]) {
      asUser(uid);
      for (const act of acts) {
        const r = await act({ id: s3.id });
        expect(r.ok).toBe(false);
        if (!r.ok) expect(r.error).toMatch(/acceso/i);
      }
    }
    // Otro consultorio: no encontrado.
    asUser(B.userId);
    for (const act of acts) {
      const r = await act({ id: s3.id });
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.error).not.toMatch(/acceso/i);
    }
    // Sin el módulo `ejercicios`.
    asUser(G.userId);
    for (const act of acts) expect(await act({ id: s3.id })).toEqual({ ok: false, error: MODULE_DENIED_COPY.ejercicios });
    const unchanged = await row(s3.id);
    expect(unchanged.publicCode).toBeNull();
    expect(unchanged.updatedAt.toISOString()).toBe(before.updatedAt.toISOString());
    expect(pB && pG).toBeTruthy();
  });
});
