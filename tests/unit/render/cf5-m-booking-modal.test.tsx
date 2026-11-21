import { describe, it, expect } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

/**
 * CF5-M (§32, CF5b A-W1) · modal de alta del turno.
 *
 * [CF5-M2] el submit en vuelo se ve: «Creando…» + `aria-busy` en el botón que se clickeó; con otra escritura en vuelo
 *          (un aviso de fuerza) solo se deshabilita. Antes el botón se deshabilitaba sin `aria-busy` y con la red lenta
 *          parecía que el click no había entrado. (El throw que ya no llega al boundary lo cubren el núcleo
 *          `runSave` en `cf5-save-core` y el ratchet [CF5-M1]: vitest no corre transitions async con clicks.)
 * [CF5-M3] el aviso «sin servicios» / «no atiende» es un `PathHint` de `lib/path-hints.ts` (sin «Configuración ›
 *          Profesionales»): con permiso, link a la pestaña; sin permiso, el mismo texto sin link.
 *
 * Render real sin jsdom (`renderToStaticMarkup`); no se mockea nada del módulo bajo test.
 */
import { CreateFooter } from "@/components/agenda/booking-modal/create-footer";
import { submitLabel } from "@/lib/booking-modal-state";
import { ServiceSection, NO_BOOKABLE_PRACTITIONERS_COPY } from "@/components/agenda/booking-modal/service-section";
import {
  servicesFixHint,
  servicesHintViewer,
  teamFixHint,
} from "@/components/agenda/booking-modal/services-hint";
import { PATH_HINTS } from "@/lib/path-hints";
import {
  BlockedPrompt,
  PatientOverlapPrompt,
  PROMPT_BUSY_KEYS,
} from "@/components/agenda/booking-modal/conflict-prompts";

const text = (html: string) => html.replace(/<[^>]+>/g, "");
const submitTag = (html: string) => html.match(/<button[^>]*type="submit"[^>]*>/)?.[0] ?? "";

describe("[CF5-M2] submit del turno nuevo con busy", () => {
  it("creando: «Creando…», aria-busy y deshabilitado", () => {
    const html = renderToStaticMarkup(
      <CreateFooter label={submitLabel("single", 1, true)} busy pending onCancel={() => {}} />
    );
    expect(submitTag(html)).toContain('aria-busy="true"');
    expect(submitTag(html)).toContain("disabled");
    expect(text(html)).toContain("Creando…");
  });

  it("quieto: «Crear turno», sin aria-busy", () => {
    const html = renderToStaticMarkup(
      <CreateFooter label={submitLabel("sessions", 6, false)} busy={false} pending={false} onCancel={() => {}} />
    );
    expect(submitTag(html)).not.toContain("aria-busy");
    expect(submitTag(html)).not.toContain("disabled");
    expect(text(html)).toContain("Crear 6 sesiones");
  });

  it("otra escritura en vuelo (un aviso): se deshabilita pero no dice «Creando…»", () => {
    const html = renderToStaticMarkup(
      <CreateFooter label={submitLabel("single", 1, false)} busy={false} pending onCancel={() => {}} />
    );
    expect(submitTag(html)).toContain("disabled");
    expect(submitTag(html)).not.toContain("aria-busy");
    expect(text(html)).not.toContain("Creando…");
  });

  it("avisos de fuerza: el botón clickeado dice «Creando…» y el resto solo se deshabilita", () => {
    expect(PROMPT_BUSY_KEYS).toEqual(["confirm", "next", "force", "all", "free"]);
    const ref = { current: null };
    const blocked = { reason: "Feriado", nextFreeISO: "2027-03-09T13:00:00.000Z", payload: {} } as never;
    const html = renderToStaticMarkup(
      <BlockedPrompt promptRef={ref} blocked={blocked} pending busy="force" onForce={() => {}} onUseSuggestedSlot={() => {}} onBack={() => {}} />
    );
    const busyButtons = html.match(/<button[^>]*aria-busy="true"[^>]*>[^<]*/g) ?? [];
    expect(busyButtons).toHaveLength(1);
    expect(busyButtons[0]).toContain("Creando…");
    const overlap = renderToStaticMarkup(
      <PatientOverlapPrompt
        promptRef={ref}
        patientOverlap={{ existingISO: "2027-03-09T13:00:00.000Z", payload: {} } as never}
        pending
        busy="confirm"
        onConfirm={() => {}}
        onCancel={() => {}}
      />
    );
    expect(overlap.match(/aria-busy="true"/g) ?? []).toHaveLength(1);
  });
});

describe("[CF5-M3] aviso de servicios como PathHint", () => {
  const OWNER = servicesHintViewer(["tenant.admin", "tenant.sensitive"], "pr-owner");
  const SELF = servicesHintViewer([], "pr-1");
  const OTHER = servicesHintViewer([], "pr-9");

  it("el hint ES el de lib/path-hints (con link solo si el lector puede abrirlo)", () => {
    expect(servicesFixHint(OWNER, "pr-1")).toEqual(PATH_HINTS.profesionales);
    expect(servicesFixHint(SELF, "pr-1")).toEqual(PATH_HINTS["mi-agenda#servicios"]);
    expect(servicesFixHint(OTHER, "pr-1")).toEqual({ ...PATH_HINTS.profesionales, href: null });
    expect(servicesFixHint(null, "pr-1").href).toBeNull();
    expect(teamFixHint(OWNER)).toEqual(PATH_HINTS.usuarios);
    expect(teamFixHint(SELF).href).toBeNull();
  });

  const section = (viewer: ReturnType<typeof servicesHintViewer> | null, opts: { pros?: number } = {}) =>
    renderToStaticMarkup(
      <ServiceSection
        practitioners={opts.pros === 0 ? [] : ([{ id: "pr-1", name: "Lucía Méndez" }] as never)}
        practitionerId={opts.pros === 0 ? "" : "pr-1"}
        onPractitionerChange={() => {}}
        services={[]}
        serviceId=""
        onServiceChange={() => {}}
        serviceEnabled={null}
        viewer={viewer}
      />
    );

  it("con permiso: «Habilitalos en [Profesionales] de Configuración.» con link y sin separadores", () => {
    const html = section(OWNER);
    expect(text(html)).toContain("Lucía Méndez no tiene servicios habilitados. Habilitalos en Profesionales de Configuración.");
    expect(html).toMatch(/<a [^>]*href="\/configuracion\?tab=profesionales"[^>]*>Profesionales<\/a> de Configuración/);
    expect(text(html)).not.toMatch(/[→›]/);
  });

  it("sin permiso (otro profesional): el mismo texto, sin link", () => {
    const html = section(OTHER);
    expect(text(html)).toContain("Habilitalos en Profesionales de Configuración.");
    expect(html).not.toContain("<a ");
  });

  // GA C7 SET-1 (Anexo C): «Usuarios» se llama «Usuarios y permisos».
  it("sin profesionales: «Sumá uno desde [Usuarios y permisos] de Configuración», link solo para quien ve Usuarios", () => {
    const owner = section(OWNER, { pros: 0 });
    expect(text(owner)).toContain(`${NO_BOOKABLE_PRACTITIONERS_COPY} Sumá uno desde Usuarios y permisos de Configuración.`);
    expect(owner).toContain('href="/configuracion?tab=usuarios"');
    const self = section(SELF, { pros: 0 });
    expect(text(self)).toContain("Sumá uno desde Usuarios y permisos de Configuración.");
    expect(self).not.toContain("<a ");
  });
});
