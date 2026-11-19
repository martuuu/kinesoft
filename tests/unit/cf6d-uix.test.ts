/**
 * CF6d · QF-UIX (§37.2, decisiones de Martin del 18-nov) · piezas PURAS de dos de los cuatro cambios de copy y UI:
 *
 *   [CF6D-UIX1] ZB-4 de CF6a: un «Solo yo» de un colega (lo ven Titular y Co-titular) lleva UN solo chip «Creado por X»
 *               (sin «privado»), no «Del consultorio» + «Privado de X». Lo propio y lo de todo el consultorio no cambian;
 *               `privateOf` de las plantillas (C-EJP8 / C-EJP14) tampoco.
 *   [CF6D-UIX4] LEG-UI-D2 de CF6c: un aviso de 15 días EMPEZADO y no completo, con la vigencia ya a menos de 15 días, se
 *               puede terminar de mandar («Seguir mandando», con un `useConfirm` que avisa que a los que faltan les llega
 *               con menos de 15 días). El primer envío sigue exigiendo ≥ 15 días (`too_soon`), igual que el núcleo
 *               (`lib/legal-notice-internal.ts`: el `too_soon` solo frena cuando todavía no hay reservas).
 *
 * Los otros dos viven con su componente: `[CF6D-UIX2]` en `tests/unit/render/arc-u-plat.test.tsx` (confirm de archivar
 * un miembro desde Plataforma) y `[CF6D-UIX3]` en `tests/unit/render/cf6-psm-u-plan.test.tsx` (confirm de «Aplicar la
 * regla vigente»); el render de «Seguir mandando», en `tests/unit/render/cf6-leg-ui.test.tsx`.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  EXERCISE_PRIVATE_ORPHAN_AUTHOR,
  exerciseOwnershipChips,
  type ExerciseOwnershipInput,
} from "@/components/biblioteca/exercise-audience-chips";
import {
  LEGAL_ADMIN_COPY,
  continueLateCopy,
  noticeAvailability,
  noticeDoneText,
  noticeStoppedText,
} from "@/components/plataforma/legal/legal-admin-logic";

const base: ExerciseOwnershipInput = { isPrivate: true, isMine: false, audience: "TENANT", authorName: null };
const chips = (o: Partial<ExerciseOwnershipInput>) => exerciseOwnershipChips({ ...base, ...o });
const labels = (o: Partial<ExerciseOwnershipInput>) => chips(o).map((c) => c.label);

describe("[CF6D-UIX1] «Solo yo» de un colega: un solo chip «Creado por X» (ZB-4)", () => {
  it("ajeno con nombre o huérfano: un solo chip, sin «Del consultorio» ni «privado»", () => {
    expect(labels({ audience: "AUTHOR", authorName: "Ana Pérez" })).toEqual(["Creado por Ana Pérez"]);
    expect(labels({ audience: "AUTHOR", authorName: "  " })).toEqual([`Creado por ${EXERCISE_PRIVATE_ORPHAN_AUTHOR}`]);
    expect(labels({ audience: "AUTHOR", authorName: null })).toEqual(["Creado por alguien que ya no está"]);
    for (const c of chips({ audience: "AUTHOR", authorName: "Ana Pérez" })) expect(c.label).not.toMatch(/privad/i);
    // Mismo tono que tenía el chip de base ajeno (no se confunde con «Mío», que es sky).
    expect(chips({ audience: "AUTHOR", authorName: "Ana Pérez" })[0]).toMatchObject({ tone: "soft", outline: true });
  });

  it("lo propio y lo de todo el consultorio no cambian", () => {
    expect(labels({ isPrivate: false })).toEqual(["Catálogo"]);
    expect(labels({ isPrivate: false, audience: "AUTHOR", isMine: true })).toEqual(["Catálogo"]);
    expect(labels({ isMine: true })).toEqual(["Mío"]);
    expect(labels({ isMine: true, audience: "AUTHOR" })).toEqual(["Mío", "Solo yo"]);
    expect(labels({})).toEqual(["Del consultorio"]);
    expect(labels({ authorName: "Ana Pérez" })).toEqual(["Del consultorio"]);
  });

  it("las plantillas y los errores para quien NO lo ve siguen diciendo «Privado de X» (C-EJP8 / C-EJP14)", () => {
    // `TEMPLATE_COPY` vive en un componente de cliente (el drawer); el render lo fija `[CF6-EJP-U3-1]`. Acá, que no se tocó.
    const drawer = readFileSync("components/planes/templates/template-drawer.tsx", "utf8");
    expect(drawer).toContain("privateOf: (author: string) => `Privado de ${author}`,");
  });
});

const ANNOUNCED = { version: "2027-03-31", label: "Versión 2", status: "announced" as const };

describe("[CF6D-UIX4] aviso empezado y tarde: «Seguir mandando» (LEG-UI-D2)", () => {
  it("empezado, no completo y a menos de 15 días → `continue_late` (antes: too_soon, sin botón)", () => {
    const a = noticeAvailability({ next: ANNOUNCED, today: "2027-03-20", completedOn: null, started: true });
    expect(a).toEqual({ kind: "continue_late", deadline: "2027-03-16" });
    // Incluso con la vigencia ya cumplida: el núcleo deja seguir y el push B sigue frenado por `pre.LEG.notice`.
    expect(noticeAvailability({ next: ANNOUNCED, today: "2027-04-02", completedOn: null, started: true }).kind).toBe("continue_late");
  });

  it("el PRIMER envío sigue exigiendo ≥ 15 días; empezado y a tiempo sigue «ready»; completo y borrador no cambian", () => {
    expect(noticeAvailability({ next: ANNOUNCED, today: "2027-03-17", completedOn: null }).kind).toBe("too_soon");
    expect(noticeAvailability({ next: ANNOUNCED, today: "2027-03-17", completedOn: null, started: false }).kind).toBe("too_soon");
    expect(noticeAvailability({ next: ANNOUNCED, today: "2027-03-16", completedOn: null, started: true }).kind).toBe("ready");
    expect(noticeAvailability({ next: ANNOUNCED, today: "2027-03-20", completedOn: "2027-03-10", started: true }).kind).toBe("completed");
    expect(noticeAvailability({ next: { ...ANNOUNCED, status: "draft" }, today: "2027-03-20", completedOn: null, started: true }).kind).toBe(
      "draft"
    );
  });

  it("copy: el botón, el `useConfirm` que avisa de los menos de 15 días y el texto de la tarjeta", () => {
    expect(LEGAL_ADMIN_COPY.continueLabel).toBe("Seguir mandando");
    expect(LEGAL_ADMIN_COPY.continueConfirmTitle).toBe("¿Seguir mandando el aviso?");
    expect(LEGAL_ADMIN_COPY.continueConfirmMessage).toContain("les llega con menos de 15 días");
    expect(LEGAL_ADMIN_COPY.continueConfirmMessage).toContain("15 días después de que el aviso quede completo");
    const t = continueLateCopy("2027-03-31");
    expect(t).toContain("31 de marzo de 2027");
    expect(t).toContain("menos de 15 días");
    expect(t).toContain("«Seguir mandando»");
    // ZB-9: la fecha es la PREVISTA (no «entra en vigencia el …», que contradecía «recién 15 días después»).
    expect(t).toBe(
      "El aviso empezó a salir pero todavía no llegó a todos, y la vigencia prevista (el 31 de marzo de 2027) está a menos de 15 días. Podés terminarlo con «Seguir mandando»: a los que faltan les llega con menos de 15 días, y la versión nueva entra en vigencia recién 15 días después de que el aviso quede completo."
    );
    expect(t).not.toContain("entra en vigencia el ");
    // Los textos de corte nombran el botón que se ve.
    expect(noticeStoppedText({ sent: 1, failed: 0, remaining: 3 }, LEGAL_ADMIN_COPY.continueLabel)).toContain("«Seguir mandando»");
    expect(noticeDoneText({ sent: 1, failed: 0, remaining: 3, stalled: true }, LEGAL_ADMIN_COPY.continueLabel)).toContain(
      "«Seguir mandando»"
    );
    expect(noticeStoppedText({ sent: 1, failed: 0, remaining: 3 })).toContain("«Enviar aviso»");
  });

  it("el núcleo ya deja seguir un aviso empezado: el `too_soon` solo frena sin reservas (no hace falta handoff)", () => {
    const src = readFileSync("lib/legal-notice-internal.ts", "utf8");
    expect(src).toMatch(/if \(!\(await hasReservations\(version\)\)\) \{\s*const today[^\n]*\n\s*if \(version < addDays\(today, LEGAL_NOTICE_MIN_DAYS\)\) return refuse\("too_soon", version\);/);
  });
});
