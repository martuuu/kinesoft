/**
 * [ARC-U-CFG-L] BC4 W3 · ARC-U-CFG · lógica pura de la pestaña «Archivados» (`components/configuracion/panels/
 * archivados-logic.ts`; C-ARC3, C-ARC5). Las transiciones que el render (sin DOM) no puede clickear: chips, páginas,
 * restaurar, errores.
 *
 *   [ARC-U-CFG-L1] chips: solo los tipos con count > 0, con el rótulo de ARCHIVE_KIND_LABEL y en el orden del server.
 *   [ARC-U-CFG-L2] chip elegido: el actual si sigue; si no, el primero; sin chips, ninguno.
 *   [ARC-U-CFG-L3] «Cargar más»: acumula sin duplicar y toma el `nextCursor` nuevo.
 *   [ARC-U-CFG-L4] restaurar: la fila sale y el contador baja (nunca < 0); el chip en 0 desaparece; id ajeno no toca nada.
 *   [ARC-U-CFG-L5] la fila: «Archivado el … por …», [Restaurar] / motivo del bloqueo / nada en solo lectura.
 *   [ARC-U-CFG-L6] el ref de [Restaurar] es CAS sobre el `archivedAt` visto y valida con el zod de ArchiveRef.
 *   [ARC-U-CFG-L7] toast de éxito con el `notice` del área; errores: notFound → drop, stale → reload, choque → inline.
 *   [ARC-U-CFG-L8] el copy del panel: voseo, sin «→» ni PHI.
 */
import { describe, expect, it } from "vitest";
import {
  ARCHIVADOS_COPY,
  EMPTY_ARCHIVADOS_LIST,
  afterRestore,
  appendArchivedPage,
  archivadosChips,
  archivadosRowView,
  decrementArchivedCount,
  dropArchivedRow,
  restoreErrorEffect,
  restoreRefOf,
  restoreSaveKey,
  restoredToast,
  selectedArchivadosKind,
} from "@/components/configuracion/panels/archivados-logic";
import { ARCHIVE_COPY, ARCHIVE_KIND_LABEL, ArchiveRef, type ArchivedRow, type ArchivedSummary } from "@/lib/archive-types";

const row = (id: string, over: Partial<ArchivedRow> = {}): ArchivedRow => ({
  kind: "service",
  id,
  title: `Servicio ${id}`,
  subtitle: null,
  archivedAt: "2026-11-10T15:00:00.000Z",
  archivedByName: "Ana",
  canRestore: true,
  blockedReason: null,
  ...over,
});

const SUMMARY: ArchivedSummary = {
  kinds: [
    { kind: "booking", count: 0 },
    { kind: "service", count: 2 },
    { kind: "insurer", count: 1 },
    { kind: "membership", count: 0 },
  ],
  patientsHref: "/pacientes?filter=archived",
};

describe("[ARC-U-CFG-L] lógica de la pestaña Archivados", () => {
  it("[ARC-U-CFG-L1] chips: solo count > 0, rótulo de ARCHIVE_KIND_LABEL, orden del server", () => {
    expect(archivadosChips(SUMMARY)).toEqual([
      { kind: "service", label: ARCHIVE_KIND_LABEL.service, count: 2 },
      { kind: "insurer", label: ARCHIVE_KIND_LABEL.insurer, count: 1 },
    ]);
    expect(archivadosChips(null)).toEqual([]);
    expect(archivadosChips({ kinds: [{ kind: "booking", count: 0 }], patientsHref: null })).toEqual([]);
  });

  it("[ARC-U-CFG-L2] chip elegido: el actual si sigue visible, si no el primero, sin chips ninguno", () => {
    const chips = archivadosChips(SUMMARY);
    expect(selectedArchivadosKind(chips, null)).toBe("service");
    expect(selectedArchivadosKind(chips, "insurer")).toBe("insurer");
    // `booking` está en 0 (sin chip): cae al primero.
    expect(selectedArchivadosKind(chips, "booking")).toBe("service");
    expect(selectedArchivadosKind([], "service")).toBeNull();
  });

  it("[ARC-U-CFG-L3] «Cargar más» acumula sin duplicar y toma el cursor nuevo", () => {
    const p1 = appendArchivedPage(EMPTY_ARCHIVADOS_LIST, { rows: [row("a"), row("b")], nextCursor: "c1" });
    expect(p1).toEqual({ rows: [row("a"), row("b")], nextCursor: "c1", loaded: true });
    const p2 = appendArchivedPage(p1, { rows: [row("b"), row("c")], nextCursor: null });
    expect(p2.rows.map((r) => r.id)).toEqual(["a", "b", "c"]);
    expect(p2.nextCursor).toBeNull();
    expect(p2.loaded).toBe(true);
    // Una página vacía igual marca «cargado» (el tipo quedó sin filas: «No queda nada archivado de este tipo»).
    expect(appendArchivedPage(EMPTY_ARCHIVADOS_LIST, { rows: [], nextCursor: null })).toEqual({
      rows: [],
      nextCursor: null,
      loaded: true,
    });
  });

  it("[ARC-U-CFG-L4] restaurar: la fila sale, el contador baja y el chip en 0 desaparece; id ajeno no toca nada", () => {
    const list = { rows: [row("a")], nextCursor: "c1", loaded: true };
    const ins = { kind: "insurer" as const };
    const r1 = afterRestore(SUMMARY, { rows: [row("x", ins)], nextCursor: null, loaded: true }, "insurer", "x");
    expect(r1.list.rows).toEqual([]);
    expect(r1.summary.kinds.find((k) => k.kind === "insurer")?.count).toBe(0);
    expect(archivadosChips(r1.summary).map((c) => c.kind)).toEqual(["service"]);
    // El cursor no cambia (apunta a la última fila cargada; el keyset sigue valiendo).
    const r2 = afterRestore(SUMMARY, list, "service", "a");
    expect(r2.list).toEqual({ rows: [], nextCursor: "c1", loaded: true });
    expect(r2.summary.kinds.find((k) => k.kind === "service")?.count).toBe(1);
    // Un id que no está en la lista: ni la lista ni el contador cambian.
    const r3 = afterRestore(SUMMARY, list, "service", "zzz");
    expect(r3.summary).toBe(SUMMARY);
    expect(r3.list).toBe(list);
    // Nunca bajo 0.
    expect(decrementArchivedCount(SUMMARY, "booking").kinds.find((k) => k.kind === "booking")?.count).toBe(0);
    expect(dropArchivedRow(list, "zzz")).toBe(list);
  });

  it("[ARC-U-CFG-L5] la fila: «Archivado el … por …» y [Restaurar], el motivo del bloqueo o nada en solo lectura", () => {
    const now = new Date("2026-11-14T12:00:00.000Z");
    const v = archivadosRowView(row("a", { subtitle: "Kinesiología" }), { canWrite: true, now });
    expect(v).toEqual({
      key: "service:a",
      title: "Servicio a",
      subtitle: "Kinesiología",
      byLine: "Archivado el 10/11 por Ana",
      action: { type: "restore" },
    });
    // Sin quién (archivado por el sistema o por una cuenta borrada de Plataforma): solo la fecha. Otro año: con año.
    expect(archivadosRowView(row("b", { archivedByName: null, archivedAt: "2025-03-02T13:00:00.000Z" }), { canWrite: true, now }).byLine).toBe(
      "Archivado el 02/03/2025"
    );
    // Bloqueada (C-ARC3): el motivo EN LUGAR del botón, aunque pueda escribir.
    const blocked = archivadosRowView(row("c", { canRestore: false, blockedReason: ARCHIVE_COPY.expired }), { canWrite: true, now });
    expect(blocked.action).toEqual({ type: "blocked", reason: ARCHIVE_COPY.expired });
    // Bloqueada sin motivo (no debería pasar): nunca un hueco, el copy de permiso.
    expect(archivadosRowView(row("d", { canRestore: false, blockedReason: "  " }), { canWrite: true, now }).action).toEqual({
      type: "blocked",
      reason: ARCHIVE_COPY.forbidden,
    });
    // Soporte o modo lectura: sin botón (el server lo rechazaría igual).
    expect(archivadosRowView(row("e"), { canWrite: false, now }).action).toEqual({ type: "none" });
    // La fecha es la de Buenos Aires (02:00 UTC del 11 = 23:00 del 10 en AR).
    expect(archivadosRowView(row("f", { archivedAt: "2026-11-11T02:00:00.000Z" }), { canWrite: true, now }).byLine).toBe(
      "Archivado el 10/11 por Ana"
    );
  });

  it("[ARC-U-CFG-L6] [Restaurar] manda CAS sobre el archivedAt visto (valida con ArchiveRef) y su key es por fila", () => {
    const r = row("a", { kind: "timeBlock", archivedAt: "2026-11-10T15:00:00.123Z" });
    const ref = restoreRefOf(r);
    expect(ref).toEqual({ kind: "timeBlock", id: "a", expectedArchivedAt: "2026-11-10T15:00:00.123Z" });
    expect(ArchiveRef.safeParse(ref).success).toBe(true);
    expect(restoreSaveKey("timeBlock", "a")).not.toBe(restoreSaveKey("timeBlock", "b"));
    expect(restoreSaveKey("service", "a")).not.toBe(restoreSaveKey("insurer", "a"));
  });

  it("[ARC-U-CFG-L7] toast con el notice del área; notFound → drop, stale → reload, choques de C-ARC5 → inline", () => {
    expect(restoredToast(undefined)).toBe(ARCHIVE_COPY.restored);
    expect(restoredToast("  ")).toBe(ARCHIVE_COPY.restored);
    expect(restoredToast("Hay 2 turnos en ese horario: siguen como están.")).toEqual({
      title: ARCHIVE_COPY.restored,
      description: "Hay 2 turnos en ese horario: siguen como están.",
    });
    expect(restoreErrorEffect(ARCHIVE_COPY.notFound)).toBe("drop");
    expect(restoreErrorEffect(ARCHIVE_COPY.stale)).toBe("reload");
    for (const e of [
      ARCHIVE_COPY.conflictPatientDni,
      ARCHIVE_COPY.conflictInsurerName,
      ARCHIVE_COPY.conflictTenantDiagnosis,
      ARCHIVE_COPY.conflictScheduleException,
      ARCHIVE_COPY.expired,
      ARCHIVE_COPY.forbidden,
      ARCHIVE_COPY.conflictGeneric,
      "No hay lugar en el plan para sumar a otra persona.",
    ]) {
      expect(restoreErrorEffect(e), e).toBe("inline");
    }
  });

  it("[ARC-U-CFG-L8] copy del panel: voseo, sin «→»/«›» y sin nombres", () => {
    for (const [k, v] of Object.entries(ARCHIVADOS_COPY)) {
      expect(v, k).not.toMatch(/[→›]/);
      expect(v, k).not.toMatch(/\b(usted|puede usted)\b/i);
    }
    expect(ARCHIVADOS_COPY.title).toBe(ARCHIVE_COPY.tabLabel);
    expect(ARCHIVADOS_COPY.lead).toMatch(/podés restaurar/);
  });
});
