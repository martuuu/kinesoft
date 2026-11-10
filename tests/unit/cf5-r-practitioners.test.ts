import { describe, expect, it, vi } from "vitest";

// Los componentes importan server actions ("use server" → `lib/session`, que usa `cache` de React canary).
vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  return { ...actual, default: actual, cache: <T,>(fn: T) => fn };
});
vi.mock("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {}, unstable_cache: (f: unknown) => f }));
import { subTabFromHash } from "@/components/configuracion/panels/practitioners/practitioner-panel-logic";
import { MI_AGENDA_COPY, pushDeviceState } from "@/components/configuracion/panels/mi-agenda-logic";
import { TURNERO_LINK_COPY } from "@/components/configuracion/panels/practitioners/practitioner-panel";
import { CUPO_SCOPE_HINT } from "@/components/configuracion/panels/practitioners/services-editor";
import { PATH_HINTS, configTabTarget } from "@/lib/path-hints";

/**
 * CF5-R (§32, UX §2 «CF5-R») · pestaña Profesionales y «Mi agenda».
 * - [CF5-R1] `subTabFromHash`: `#horarios` / `#excepciones` (links «Horarios de Profesionales» de `PATH_HINTS`) eligen la
 *   sub-pestaña inicial; solo entre las que el lector tiene (sin «Reparto» sin `tenant.sensitive`).
 * - [CF5-R3] copy sin separadores de ruta («Configuración › Avisos», «Compartir → Agregar a inicio», …).
 */
const ALL = ["horarios", "excepciones", "servicios", "coberturas", "especialidades", "reparto"] as const;

describe("[CF5-R1] subTabFromHash", () => {
  it("las dos anclas de PATH_HINTS abren su sub-pestaña", () => {
    for (const key of ["profesionales#horarios", "profesionales#excepciones"] as const) {
      const target = configTabTarget(PATH_HINTS[key].href);
      expect(target?.tab).toBe("profesionales");
      expect(subTabFromHash(`#${target?.hash}`, ALL)).toBe(target?.hash);
    }
  });

  it("con o sin «#», mayúsculas y escapes", () => {
    expect(subTabFromHash("excepciones", ALL)).toBe("excepciones");
    expect(subTabFromHash("#Excepciones", ALL)).toBe("excepciones");
    expect(subTabFromHash("#%65xcepciones", ALL)).toBe("excepciones");
  });

  it("sin hash, uno desconocido o uno roto → null (queda Horarios)", () => {
    expect(subTabFromHash("", ALL)).toBeNull();
    expect(subTabFromHash(null, ALL)).toBeNull();
    expect(subTabFromHash(undefined, ALL)).toBeNull();
    expect(subTabFromHash("#", ALL)).toBeNull();
    expect(subTabFromHash("#funciones", ALL)).toBeNull();
    expect(subTabFromHash("#%E0%A4%A", ALL)).toBeNull();
  });

  it("una sub-pestaña que el lector no tiene no se abre (falla cerrado)", () => {
    const sinReparto = ALL.filter((k) => k !== "reparto");
    expect(subTabFromHash("#reparto", sinReparto)).toBeNull();
    expect(subTabFromHash("#reparto", ALL)).toBe("reparto");
  });
});

describe("[CF5-R3] copy sin separadores de ruta", () => {
  const SEP = /[→›]/;
  it("Mi agenda: el link a Avisos dice el nombre de la pestaña; iOS en prosa", () => {
    expect(MI_AGENDA_COPY.avisosLink).toBe("Avisos");
    expect(MI_AGENDA_COPY.avisosLink).toBe(PATH_HINTS.avisos.label);
    expect(MI_AGENDA_COPY.pushIos).not.toMatch(SEP);
    expect(MI_AGENDA_COPY.pushIos).toContain("tocá Compartir y después Agregar a inicio");
    const ios = pushDeviceState({ vapid: true, support: "needs-install-ios", subscribed: null });
    expect(ios.message).toBe(MI_AGENDA_COPY.pushIos);
  });

  it("Profesionales: link del turnero, hint del cupo", () => {
    for (const s of [TURNERO_LINK_COPY.tenantOff, TURNERO_LINK_COPY.tenantOffWhere, CUPO_SCOPE_HINT]) {
      expect(s).not.toMatch(SEP);
    }
    expect(TURNERO_LINK_COPY.tenantOff).not.toContain("Configuración");
  });
});
