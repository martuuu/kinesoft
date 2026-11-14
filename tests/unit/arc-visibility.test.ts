/**
 * BC4 · ARC-VIS (C-ARC4 (a), D-ARC-23): `lib/booking-visibility.ts` es el punto único de «qué turno existe». Un turno
 * archivado (`archivedAt` no NULL; por `Booking_archived_check` siempre CANCELLED) no aparece en la agenda, el Mes, la
 * ficha, el portal, la búsqueda, el export de turnos, el ICS ni Reportes, sin tocar a sus consumidores.
 *
 * Capa 1 (sin base): fija la FORMA de los dos fragmentos y, por estructura, que cada lector de §0.4 los use (en un
 * `AND`, nunca esparcidos con `...`, que dejaría a una clave propia del caller pisar `archivedAt`). Lo que necesita la
 * base (el turno archivado de verdad fuera de cada pantalla, el EXPLAIN de `Booking_hcr_mine_idx` y el copy «en
 * Archivados» del ICS) va en las suites de integración de ARC-T/ARC-BK (handoff en `bc4-handoffs.md`).
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, it, expect } from "vitest";
import {
  bookingVisibleSql,
  bookingVisibleWhere,
  notLapsedPublicHoldSql,
  notLapsedPublicHoldWhere,
} from "@/lib/booking-visibility";
import { reportBookingBaseSql } from "@/lib/reports/report-sql";
import { PUBLIC_HOLD_CAPACITY_MS } from "@/lib/booking-capacity";

const now = new Date("2027-03-10T13:00:00.000Z");
const flat = (s: string) => s.replace(/\s+/g, " ").trim();
const src = (rel: string) => readFileSync(resolve(process.cwd(), rel), "utf8");

/** Los lectores de turnos de §0.4 (C-ARC4 (a): «todos sus consumidores excluyen archivados sin tocarse»). */
const READERS = [
  "lib/bookings.ts", // agenda (`listAgendaBookings`, `listBookingsInRange`)
  "lib/agenda-month-internal.ts", // Mes
  "lib/patients-profile-internal.ts", // ficha (resumen, historial, próximo turno)
  "lib/patient-profile-loader.ts", // ficha (perfil completo)
  "lib/patients-list-internal.ts", // listado de pacientes (próximo turno, actividad)
  "lib/portal.ts", // portal
  "lib/portal-bookings-internal.ts",
  "lib/portal-account-internal.ts",
  "lib/portal-identity-internal.ts",
  "lib/search.ts", // búsqueda
  "lib/bookings-export-internal.ts", // export de turnos
  "lib/reports/report-sql.ts", // Reportes (`reportBookingBaseSql`)
  "lib/dashboard.ts", // Inicio
  "lib/visibility.ts", // vínculo «turno conmigo» (C-HCR1)
  "lib/practitioner-scope.ts",
  "lib/sessions.ts",
  "app/(app)/agenda/turno/[id]/calendario/route.ts", // ICS de la agenda
  "app/(booking)/booking/[id]/ics/route.ts", // ICS del paciente
] as const;

describe("BC4 · ARC-VIS · turnos archivados fuera de los lectores", () => {
  it("[ARC-VIS1] el fragmento Prisma lleva `archivedAt: null` junto al NOT de la reserva vencida (C-ARC4 (a))", () => {
    const w = notLapsedPublicHoldWhere(now);
    expect(Object.keys(w).sort()).toEqual(["NOT", "archivedAt"]);
    expect(w.archivedAt).toBeNull();
    // El NOT de CF4 E2 sigue intacto (mismo corte de 25 min).
    expect(w.NOT).toEqual({
      status: "PENDING",
      paymentStatus: { in: ["UNPAID", "FAILED"] },
      patientId: { not: null },
      idempotencyKey: { startsWith: "pub:" },
      createdAt: { lt: new Date(now.getTime() - PUBLIC_HOLD_CAPACITY_MS) },
    });
    // Alias de BC4: misma función, mismo resultado.
    expect(bookingVisibleWhere).toBe(notLapsedPublicHoldWhere);
    expect(bookingVisibleWhere(now)).toEqual(w);
  });

  it("[ARC-VIS2] el SQL va entre paréntesis con el predicado sobre el alias (C-ARC4 (a))", () => {
    const s = notLapsedPublicHoldSql(now, "b");
    const text = flat(s.sql);
    expect(text.startsWith("(NOT (")).toBe(true);
    expect(text.endsWith(`AND "b"."archivedAt" IS NULL)`)).toBe(true);
    // El corte de la reserva vencida sigue siendo el único parámetro.
    expect(s.values).toEqual([new Date(now.getTime() - PUBLIC_HOLD_CAPACITY_MS).toISOString()]);
    // Combinado con OR por el caller, el paréntesis exterior evita que el AND se «escape».
    expect((text.match(/\(/g) ?? []).length).toBe((text.match(/\)/g) ?? []).length);
    // Con otro alias, el predicado sigue al alias.
    expect(flat(notLapsedPublicHoldSql(now, "bk").sql)).toContain(`"bk"."archivedAt" IS NULL`);
    expect(() => notLapsedPublicHoldSql(now, `b"; DROP TABLE x; --`)).toThrow("alias inválido");
    expect(bookingVisibleSql).toBe(notLapsedPublicHoldSql);
  });

  it("[ARC-VIS3] cada lector de §0.4 pasa por el helper, dentro de un AND y nunca esparcido", () => {
    for (const file of READERS) {
      const code = src(file);
      expect(code, file).toMatch(/from "@\/lib\/booking-visibility"/);
      expect(code, file).toMatch(/\b(notLapsedPublicHold(Where|Sql)|bookingVisible(Where|Sql))\(/);
      // `{ ...notLapsedPublicHoldWhere(now), archivedAt: x }` dejaría al caller pisar el predicado.
      expect(code, file).not.toMatch(/\.\.\.\s*(notLapsedPublicHoldWhere|bookingVisibleWhere)\(/);
    }
  });

  it("[ARC-VIS4] ningún lector fuera del helper vuelve a mostrar archivados a mano (`archivedAt: { not: null }` sobre turnos)", () => {
    // Solo Archivados (lib/archived/booking.ts, ARC-BK) lista turnos archivados; los lectores de §0.4 no.
    for (const file of READERS) {
      const code = src(file);
      expect(code, file).not.toMatch(/booking[\s\S]{0,200}archivedAt:\s*\{\s*not:\s*null/i);
    }
  });

  it("[ARC-VIS5] Reportes no cuenta el turno archivado (D-REP-3 enmendado, D-ARC-23)", () => {
    const text = flat(reportBookingBaseSql("b", now).sql);
    // Viene solo, por `notLapsedPublicHoldSql`, sobre el turno (no sobre el paciente `rep_p`).
    expect(text).toContain(`AND "b"."archivedAt" IS NULL)`);
    expect(text).toContain(`rep_p."archivedAt" IS NULL`);
    // El comentario de C-REP4 punto 3 ya no dice «hasta BC4».
    const code = src("lib/reports/report-sql.ts");
    expect(code).not.toMatch(/D-REP-3, hasta BC4/);
    expect(code).toMatch(/El turno ARCHIVADO no cuenta/);
    expect(code).toMatch(/D-REP-3/);
  });

  it("[ARC-VIS6] el vínculo «turno conmigo» sigue con el predicado de `Booking_hcr_mine_idx` (status <> CANCELLED)", () => {
    // El índice parcial de M32 es `WHERE "patientId" IS NOT NULL AND "status" <> 'CANCELLED'`: el predicado nuevo
    // (`archivedAt IS NULL`) es un filtro más sobre la fila, no cambia la implicación que habilita el índice.
    // El EXPLAIN real va en integración (handoff a ARC-T).
    const code = flat(src("lib/visibility.ts"));
    expect(code).toMatch(
      /b\."patientId" IS NOT NULL AND b\."patientId" = ANY\(\$\{ids\}::text\[\]\) AND b\."status" <> 'CANCELLED' AND \$\{notLapsedPublicHoldSql\(new Date\(\), "b"\)\}/
    );
    // Y el SQL del helper no envuelve columnas en funciones (sargable).
    expect(flat(notLapsedPublicHoldSql(now, "b").sql)).not.toMatch(/(COALESCE|lower|date_trunc)\(\s*"b"\./i);
  });
});
