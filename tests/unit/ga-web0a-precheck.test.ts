/**
 * [GA-WEB-0A] `pre.WEB.reservedSlugs` (plan «GA» §5.2, sesión WEB-0 A): la lista literal del precheck y su lugar en la
 * tabla impresa. La consulta (FAIL con un consultorio o un alias que usa uno de los cinco) la fija el test de integración
 * `tests/integration/inf-prod-precheck.test.ts` [GA-WEB-0A-7] contra el Docker; acá va lo que no necesita base.
 *
 * Por qué: el precheck lleva la lista LITERAL (corre con `tsx` sin alias y es la de esta salida, mismo criterio que
 * `M22_NEW_RESERVED_SLUGS`). Si alguien suma o saca un slug en `RESERVED_SLUGS` y no acá, el precheck dejaría pasar justo
 * al consultorio que el código nuevo deja sin sede, portal ni PWA.
 *
 * WEB-0 ZF suma el otro chequeo del grupo `WEB`: `pre.WEB.dormantRooms` ([GA-WEB-ZF-1], el veredicto puro) y la cobertura de
 * toda la reserva por algún precheck (segundo [GA-WEB-0A-5]).
 */
import { describe, expect, it } from "vitest";
import {
  formatPrecheckTable,
  M22_NEW_RESERVED_SLUGS,
  SIT_NEW_RESERVED_SLUGS,
  WEB_NEW_RESERVED_SLUGS,
  webDormantRoomsVerdict,
  type CheckRow,
  type WebDormantRoomsRow,
} from "@/scripts/lib/prod-precheck-core";
import { RESERVED_SLUGS, SLUG_RE } from "@/lib/onboarding-logic";

/**
 * La base histórica de `RESERVED_SLUGS`: lo que ya estaba reservado ANTES de CF3 (alta de A2/A3, BO1-A, PL-1e y ZF1a),
 * copiado literal de `lib/onboarding-logic.ts` en `ac011b4^` (el commit anterior a CF3). Todos estaban reservados antes
 * del reset de prod del 29/30-oct (ZF1a, el último, es de PV, 27-oct), así que `isValidSlug` los rechazó desde el primer
 * alta de la prod actual: ningún consultorio pudo tomarlos y no necesitan precheck. Todo lo que se reservó DESPUÉS
 * (M22 en CF3, `WEB_NEW_RESERVED_SLUGS` en GA) pudo estar en uso el día del push, y por eso cada tanda lleva su chequeo.
 * Se fija acá, en el test, y no en el código: es un dato histórico que no cambia, y una lista «base» exportada invitaría a
 * sumarle slugs nuevos sin precheck, que es justo lo que [GA-WEB-0A-5] quiere frenar (WEB-0 ZF, B4).
 */
const PRE_CF3_BASE = [
  "admin", "api", "app", "auth", "agenda", "biblioteca", "booking",
  "c", "configuracion", "dashboard", "diagnostico", "elegir-consultorio", "forgot", "invite",
  "login", "logout", "onboarding", "pacientes", "plataforma", "portal",
  "reportes", "reset", "seguimiento", "signup", "sin-acceso", "terapia-manual", "www",
  "suspendido", "cuenta-desactivada",
  "verificar-acceso", "cuenta",
  "aceptar-terminos",
] as const;

describe("[GA-WEB-0A] pre.WEB.reservedSlugs", () => {
  it("[GA-WEB-0A-5] la lista literal son los slugs de GA (WEB-0 A y SEO-0), todos reservados en el código, con forma de slug y fuera de la de M22", () => {
    expect([...WEB_NEW_RESERVED_SLUGS]).toEqual([
      "funcionalidades", "precios", "seguridad", "ayuda", "para", "condiciones",
      // SEO-0 (plan «GA» §5.7): los del SEO.
      "alternativas", "comparar", "blog", "guias", "recursos", "novedades", "demo",
      "clientes", "casos", "kinesiologia", "osteopatia", "turnos", "turnero", "soporte",
    ]);
    for (const s of WEB_NEW_RESERVED_SLUGS) {
      expect(RESERVED_SLUGS.has(s), s).toBe(true);
      // Con forma de slug: un consultorio pudo tomarlo antes de la reserva (por eso existe el chequeo).
      expect(SLUG_RE.test(s), s).toBe(true);
      // La de M22 no se toca (es la de CF3): las dos listas no se pisan.
      expect((M22_NEW_RESERVED_SLUGS as readonly string[]).includes(s), s).toBe(false);
    }
  });

  it("[GA-WEB-0A-5] todo slug reservado fuera de la base histórica lo cubre un precheck (M22, WEB o SIT): reservar uno nuevo sin sumarlo rompe acá", () => {
    const base = new Set<string>(PRE_CF3_BASE);
    // GA corrida 6 (C6-MIG): `v` (vista previa del Sitio) lo cubre `pre.SIT.reservedSlugs` ([GA-SIT-PRE3], ga-c6-precheck).
    const covered = new Set<string>([...M22_NEW_RESERVED_SLUGS, ...WEB_NEW_RESERVED_SLUGS, ...SIT_NEW_RESERVED_SLUGS]);
    // La base sigue reservada (si alguien saca uno, es otra decisión, no un olvido) y no se pisa con las de los prechecks.
    for (const s of PRE_CF3_BASE) {
      expect(RESERVED_SLUGS.has(s), s).toBe(true);
      expect(covered.has(s), s).toBe(false);
    }
    // Lo que importa: un sexto slug de GA (o uno de cualquier tanda) en `RESERVED_SLUGS` sin su lista de precheck aparece acá.
    const uncovered = [...RESERVED_SLUGS].filter((s) => !base.has(s) && !covered.has(s));
    expect(uncovered, "reservados sin precheck: sumalos a WEB_NEW_RESERVED_SLUGS (o a la lista de su tanda)").toEqual([]);
    // Y al revés: ninguna lista de precheck tiene un slug que el código no reserva (el chequeo buscaría de más).
    expect([...covered].filter((s) => !RESERVED_SLUGS.has(s))).toEqual([]);
  });

  it("[GA-WEB-0A-6] la tabla impresa pone `WEB` en un bloque propio al final, sin partir el de Base", () => {
    const row = (id: string, group: string, status: CheckRow["status"] = "PASS"): CheckRow => ({ id, group, title: id, status, detail: "-" });
    // En el orden en que corre el `--pre`: base, migraciones, LEG, WEB y otra vez base (actividad).
    const out = formatPrecheckTable({
      mode: "pre",
      failed: true,
      rows: [
        row("pre.server.version", "base"),
        row("pre.state.M22", "M22"),
        row("pre.LEG.notice", "LEG"),
        row("pre.M22.reservedSlugs", "M22"),
        row("pre.WEB.reservedSlugs", "WEB", "FAIL"),
        row("pre.activity.longTx", "base"),
      ],
    });
    const headers = out.split("\n").filter((l) => l.startsWith("── "));
    expect(headers).toEqual(["── Base ──", "── M22 ──", "── LEG ──", "── WEB ──"]);
    // La fila de WEB queda debajo de su encabezado (no en el medio de Base).
    const lines = out.split("\n");
    expect(lines.indexOf("[FAIL] pre.WEB.reservedSlugs")).toBe(lines.indexOf("── WEB ──") + 1);
  });
});

// WEB-0 ZF (hallazgo M1): `pre.WEB.dormantRooms`. La consulta la fija [GA-WEB-ZF-1] de `inf-prod-precheck.test.ts` contra el
// Docker; acá el veredicto puro: informativo (WARN solo si alguno despierta, nunca FAIL) y qué nombra.
describe("[GA-WEB-ZF-1] pre.WEB.dormantRooms (veredicto)", () => {
  const r = (slug: string, o: Partial<WebDormantRoomsRow> = {}): WebDormantRoomsRow => ({
    tenantId: `id-${slug}`,
    slug,
    rooms: 1,
    schedules: 2,
    bookings: 3,
    blocks: 0,
    granted: false,
    revoked: false,
    ...o,
  });

  it("[GA-WEB-ZF-1] sin filas → PASS; un Consultorio que despierta → WARN con su slug, id, números y qué hacer", () => {
    expect(webDormantRoomsVerdict([])).toEqual({
      status: "PASS",
      detail: "ningún consultorio en plan Consultorio tiene salas activas ni franjas, turnos futuros o bloqueos con sala",
    });
    const v = webDormantRoomsVerdict([r("kine-sur")]);
    expect(v.status).toBe("WARN");
    expect(v.detail).toMatch(/^1 en plan Consultorio con salas dormidas que despiertan con el deploy/);
    expect(v.detail).toContain(
      "«kine-sur» → id-kine-sur (salas activas 1, franjas con sala 2, turnos futuros con sala 3, bloqueos de sala 0)"
    );
    expect(v.detail).toContain("avisale al consultorio o deshabilitale «Salas» a mano desde Plataforma antes del push");
  });

  it("[GA-WEB-ZF-1] con `salas` en moduleGrants (ya andaban) o en moduleRevokes (siguen dormidas) no despierta: PASS, listado aparte", () => {
    const v = webDormantRoomsVerdict([r("a", { granted: true }), r("b", { revoked: true })]);
    expect(v.status).toBe("PASS");
    expect(v.detail).toMatch(/^ninguno despierta · no cambian con el deploy: /);
    expect(v.detail).toContain("«a» → id-a (salas activas 1, franjas con sala 2, turnos futuros con sala 3, bloqueos de sala 0; `salas` en moduleGrants: ya andaban)");
    expect(v.detail).toContain("«b» → id-b (salas activas 1, franjas con sala 2, turnos futuros con sala 3, bloqueos de sala 0; `salas` en moduleRevokes: siguen dormidas)");
    // Mezclado: WARN por el que despierta, con los otros al final.
    const mixed = webDormantRoomsVerdict([r("a", { granted: true }), r("c")]);
    expect(mixed.status).toBe("WARN");
    expect(mixed.detail).toMatch(/^1 en plan Consultorio/);
    expect(mixed.detail.indexOf("«c»")).toBeLessThan(mixed.detail.indexOf("no cambian con el deploy: «a»"));
  });

  it("[GA-WEB-ZF-1] nunca FAIL (no frena el push), aunque sean muchos", () => {
    const many = Array.from({ length: 30 }, (_, i) => r(`k${i}`));
    const v = webDormantRoomsVerdict(many);
    expect(v.status).toBe("WARN");
    expect(v.detail).toMatch(/^30 en plan Consultorio/);
    expect(v.detail).toContain("… (+10)");
  });
});
