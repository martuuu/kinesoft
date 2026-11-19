import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";

/**
 * [GA-4B-ZF-2..4] Fixer de la corrida 4b del plan GA (revisor: M1, M2 y M3). El 1 está en `cf6-leg-next-pages`
 * (`it.fails` del v2), el 5 en `ga-web1-shell` y el 6 en `ga-ga4-k`.
 *
 * La capa unit no tiene jsdom: lo de React (un `useRef`, una `key`) se fija sobre el código sin comentarios, y la
 * descarga y la ruta del export se EJECUTAN (las funciones reales, con la red, la sesión y el rate-limit mockeados).
 */
const rl = vi.hoisted(() => ({ ok: true }));
const actor = vi.hoisted(() => ({ support: false }));
vi.mock("@/lib/idle-logout-internal", () => ({ readIdleShellState: async () => ({ kind: "active" }) }));
vi.mock("@/lib/session", () => ({
  tryGetActor: async () => ({ userId: "u1", tenantId: "t1", support: actor.support }),
}));
vi.mock("@/lib/rate-limit", () => ({
  rateLimit: async () => (rl.ok ? { ok: true, remaining: 4, retryAfterMs: 0 } : { ok: false, remaining: 0, retryAfterMs: 42_000 }),
}));
vi.mock("@/lib/patients-export-internal", () => ({ exportPatientsCsv: async () => "a,b\n" }));

import { GET as exportPatients } from "@/app/api/pacientes/export/route";
import { runDownload, type DownloadRuntime } from "@/components/ui/download-button";
import { downloadErrorMessage, filenameFromDisposition } from "@/components/fichas/ficha-share-download-logic";
import { FICHA_CARD_COPY } from "@/components/fichas/fichas-copy";
import { CLINICAL_NOTE_COPY } from "@/lib/clinical-notes-types";
import { PATIENTS_EXPORT_COPY, PATIENTS_EXPORT_STATUS_MESSAGES } from "@/lib/patients-export-copy";
import { maskComments } from "../../helpers/load-scan";

const code = (rel: string) => maskComments(readFileSync(join(process.cwd(), rel), "utf8"));

describe("[GA-4B-ZF-2] alta de paciente: latch `created` después de crear", () => {
  const s = code("components/patients/new-patient-drawer.tsx");

  it("el ref se prende con el alta OK, corta un segundo submit y apaga el dirty-guard", () => {
    expect(s).toMatch(/const created = useRef\(false\);/);
    expect(s).toMatch(/if \(save\.busy \|\| created\.current\) return;/);
    // Se prende DESPUÉS de chequear el resultado (un error del server deja reintentar) y antes de navegar.
    expect(s).toMatch(/if \(!result\.ok\) return result;\s*created\.current = true;/);
    expect(s).toMatch(/<Drawer[^>]*dirty=\{dirty && !created\.current\}/);
    // Sigue sin cerrar antes de navegar ([GA-LOAD-PAC1-5]).
    expect(s).not.toMatch(/onClose\(\)/);
  });
});

describe("[GA-4B-ZF-3] filtros no controlados con `key` del valor vigente", () => {
  it("/pacientes: el select de OS con `key={os}` y el panel avanzado con los filtros serializados", () => {
    const page = code("app/(app)/pacientes/page.tsx");
    expect(page).toMatch(/<InsurerFilterSelect\s+key=\{os\}\s+value=\{os\}/);
    expect(page).toMatch(/<AdvancedPatientFilters\s+key=\{JSON\.stringify\(advancedCurrent\)\}[\s\S]*?current=\{advancedCurrent\}/);
    // La key incluye todo lo que el panel muestra con `defaultValue` / `defaultChecked`.
    const obj = page.match(/const advancedCurrent = \{([\s\S]*?)\};/)?.[1] ?? "";
    for (const f of ["ageMin", "ageMax", "diagnosisSlug", "lastVisitFrom", "lastVisitTo", "...importFilters"]) expect(obj, f).toContain(f);
    // Los componentes siguen siendo no controlados: sin la key, el valor viejo quedaba pintado.
    expect(code("components/patients/insurer-filter-select.tsx")).toMatch(/defaultValue=\{value\}/);
    expect(code("components/patients/advanced-filters.tsx")).toMatch(/defaultValue=\{current\.ageMin/);
  });

  it("Ocupación: los dos select del `NavForm` llevan `key` con su valor vigente", () => {
    const s = code("components/agenda/occupancy/occupancy-view.tsx");
    expect(s).toMatch(/<select\s+key=\{scope\.practitionerId \?\? ""\}\s+id="occ-pro"[\s\S]*?defaultValue=\{scope\.practitionerId \?\? ""\}/);
    expect(s).toMatch(/<select\s+key=\{`\$\{params\.tab\}:\$\{params\.weeks\}`\}\s+id="occ-weeks"[\s\S]*?defaultValue=\{String\(params\.weeks\)\}/);
  });
});

const realRuntime = (): Promise<DownloadRuntime> =>
  Promise.resolve({ downloadErrorMessage, filenameFromDisposition, networkError: FICHA_CARD_COPY.downloadNetwork });

describe("[GA-4B-ZF-4] export de pacientes: errores en castellano y sin el copy de notas clínicas", () => {
  it("la ruta responde el 429 en castellano (con Retry-After) y el 403 de soporte también", async () => {
    rl.ok = false;
    const r = await exportPatients(new Request("https://x.test/api/pacientes/export"));
    rl.ok = true;
    expect(r.status).toBe(429);
    expect(await r.text()).toBe("Hiciste muchas descargas seguidas. Probá de nuevo en un minuto.");
    expect(r.headers.get("Retry-After")).toBe("42");

    actor.support = true;
    const f = await exportPatients(new Request("https://x.test/api/pacientes/export"));
    actor.support = false;
    expect(f.status).toBe(403);
    expect(await f.text()).toBe(PATIENTS_EXPORT_COPY.forbidden);
    expect(code("app/api/pacientes/export/route.ts")).not.toMatch(/Too many requests|"Forbidden"/);
  });

  it("DownloadButton con el mapa del export: 403 y 429 por status; sin el mapa, el 403 sigue siendo el de las fichas", async () => {
    const save = vi.fn();
    const resp = (status: number, body: string) => async () => new Response(body, { status });
    const run = (status: number, body: string, statusMessages?: Partial<Record<number, string>>) =>
      runDownload("/api/pacientes/export", "pacientes.csv", { fetch: resp(status, body), save, load: realRuntime, statusMessages });

    const forbidden = await run(403, "", PATIENTS_EXPORT_STATUS_MESSAGES);
    expect(forbidden).toEqual({ ok: false, error: PATIENTS_EXPORT_COPY.forbidden });
    expect(forbidden.ok ? "" : forbidden.error).not.toBe(CLINICAL_NOTE_COPY.forbidden);
    // Un 429 de un proxy (cuerpo en inglés) igual sale en castellano.
    expect(await run(429, "Too many requests", PATIENTS_EXPORT_STATUS_MESSAGES)).toEqual({ ok: false, error: PATIENTS_EXPORT_COPY.rateLimited });
    // Lo que el mapa no cubre cae en el de siempre; y sin mapa nada cambia para las fichas.
    expect(await run(401, "", PATIENTS_EXPORT_STATUS_MESSAGES)).toEqual({ ok: false, error: FICHA_CARD_COPY.downloadSession });
    expect(await run(403, "")).toEqual({ ok: false, error: CLINICAL_NOTE_COPY.forbidden });
    expect(save).not.toHaveBeenCalled();
  });

  it("los dos «Exportar CSV» de /pacientes pasan el mapa del export", () => {
    expect(code("app/(app)/pacientes/page.tsx")).toMatch(/filename="pacientes\.csv"\s+statusMessages=\{PATIENTS_EXPORT_STATUS_MESSAGES\}/);
    expect(code("components/patients/bulk-select.tsx")).toMatch(/filename="pacientes\.csv"\s+statusMessages=\{PATIENTS_EXPORT_STATUS_MESSAGES\}/);
  });
});
