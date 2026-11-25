/**
 * GA WA2 · BK-U1 (plan GA §13, diseño `wip-20/ga-wa2-design.md` §C, D-BK-1, D-BK-2): el modal «Nuevo turno» con el
 * servicio primero. Pedido de Martin (24-nov): «al seleccionar un profesional se deshabilita el servicio y me obliga a
 * elegir horario; tiene que ser al revés». Causa: el select Servicio mostraba solo los del profesional elegido
 * (`servicesForPractitioner`, vacío con uno sin ese servicio) y la fecha/hora manual estaba activa, `required` y
 * precargada antes del servicio.
 *
 * Render real con `renderToStaticMarkup` (sin jsdom, como el resto de `tests/unit/render`); se mockean solo las server
 * actions y los hooks de toast/confirm (mismo set que `booking-modal-practitioner.test.tsx`). Lo interactivo (cambiar de
 * profesional con un servicio elegido, elegir un horario en «cualquiera») queda en la lógica pura (`[GA-BK-K*]`), en los
 * pines de fuente de abajo y en la E2E `ga-bk-nuevo-turno.spec.ts` (W4).
 */
import { describe, it, expect, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";

const { proxy } = vi.hoisted(() => ({
  proxy: () =>
    new Proxy(
      {},
      {
        get: (_t: object, k: string | symbol) =>
          k === "__esModule" ? true : k === "then" ? undefined : async () => ({ ok: true, data: {} }),
      }
    ),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn(), replace: vi.fn() }) }));
vi.mock("@/components/ui/toast", () => ({
  useToast: () => ({ success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn(), show: vi.fn(), dismiss: vi.fn() }),
}));
vi.mock("@/components/ui/confirm-dialog", () => ({
  useConfirm: () => vi.fn(async () => true),
  useOptionalConfirm: () => vi.fn(async () => true),
}));
vi.mock("@/lib/bookings", () => proxy());
vi.mock("@/lib/plans-move", () => proxy());
vi.mock("@/lib/plans-read", () => proxy());
vi.mock("@/lib/plans-adopt", () => proxy());
vi.mock("@/lib/plans-edit", () => proxy());
vi.mock("@/lib/sessions", () => proxy());
vi.mock("@/lib/patients", () => proxy());
vi.mock("@/lib/diagnosis", () => proxy());
vi.mock("@/lib/availability-actions", () => proxy());
vi.mock("@/lib/time-blocks", () => proxy());
vi.mock("@/lib/session", () => proxy());
vi.mock("@/lib/search", () => proxy());

import { BookingModal } from "@/components/agenda/booking-modal";
import { NotOfferedCard, ServiceSection } from "@/components/agenda/booking-modal/service-section";
import { ScheduleSection } from "@/components/agenda/booking-modal/schedule-section";
import { servicesHintViewer } from "@/components/agenda/booking-modal/services-hint";
import { capabilitiesFor } from "@/lib/capabilities";
import { abs, rel, resolveLocal } from "@/tests/helpers/import-graph";

const OWNER = [...capabilitiesFor("OWNER")];
const SERVICES = [
  { id: "s-kine", name: "Kinesiología", durationMin: 45, priceCents: 0, color: null },
  { id: "s-osteo", name: "Osteopatía", durationMin: 60, priceCents: 0, color: null },
  { id: "s-rpg", name: "RPG", durationMin: 50, priceCents: 0, color: null },
  { id: "s-nadie", name: "Drenaje", durationMin: 30, priceCents: 0, color: null },
];
const PROS = [
  { id: "p-ana", name: "Ana Pérez" },
  { id: "p-luis", name: "Luis Gómez" },
  { id: "p-marta", name: "Marta Ruiz" },
  { id: "p-sin", name: "Sofía Sin Servicios" },
];
const MAP = { "p-ana": ["s-kine"], "p-luis": ["s-osteo", "s-kine"], "p-marta": ["s-osteo", "s-rpg"], "p-sin": [] };
const base = {
  services: SERVICES,
  practitioners: PROS,
  patients: [{ id: "pt1", name: "Juana Gómez" }],
  insurers: [],
  onClose: () => {},
  onSaved: () => {},
  enabledServiceIds: MAP,
  capabilities: OWNER,
};
const noop = () => {};
const text = (html: string) => html.replace(/<[^>]+>/g, "");
const selectOf = (html: string, name: string) =>
  html.match(new RegExp(`<select name="${name}"[^>]*>([\\s\\S]*?)</select>`))?.[1] ?? "";
const MODAL_SRC = readFileSync(join(process.cwd(), "components/agenda/booking-modal/index.tsx"), "utf8");

describe("[GA-BK-U1] el servicio nunca queda sin opciones", () => {
  it("con profesional y mapa: «Servicios de Ana Pérez» / «De otros profesionales» con quién lo atiende", () => {
    const sel = selectOf(renderToStaticMarkup(<BookingModal {...base} defaultPractitionerId="p-ana" />), "serviceId");
    expect(sel).toMatch(/<optgroup label="Servicios de Ana Pérez"><option value="s-kine">Kinesiología · 45m<\/option><\/optgroup>/);
    expect(sel).toContain('<optgroup label="De otros profesionales">');
    // Uno solo → el nombre; varios → cuántos.
    expect(sel).toContain(">Osteopatía · 60m — lo atienden 2 profesionales</option>");
    expect(sel).toContain(">RPG · 50m — lo atiende Marta Ruiz</option>");
    // El que no atiende nadie no se ofrece (salvo el ya elegido, `[GA-BK-K1]`).
    expect(sel).not.toContain("Drenaje");
    expect(sel).toContain("— Seleccioná un servicio —");
  });

  it("profesional sin servicios: el aviso se mantiene, pero el select ofrece los de otros (antes quedaba vacío)", () => {
    const html = renderToStaticMarkup(<BookingModal {...base} defaultPractitionerId="p-sin" />);
    const sel = selectOf(html, "serviceId");
    expect(sel).not.toContain("Servicios de Sofía");
    expect(sel).toContain('<optgroup label="De otros profesionales">');
    expect(sel).toContain(">Kinesiología · 45m — lo atienden 2 profesionales</option>");
    expect(sel).toContain("— Seleccioná un servicio —");
    expect(text(html)).toContain(
      "Sofía Sin Servicios no tiene servicios habilitados. Habilitalos en Profesionales de Configuración."
    );
  });

  it("sin mapa o sin profesional: lista plana, sin grupos", () => {
    const noMap = selectOf(
      renderToStaticMarkup(<BookingModal {...base} enabledServiceIds={null} defaultPractitionerId="p-ana" />),
      "serviceId"
    );
    expect(noMap).not.toContain("<optgroup");
    expect(noMap).toContain(">Drenaje · 30m</option>");
    const noPro = selectOf(renderToStaticMarkup(<BookingModal {...base} defaultPractitionerId={null} />), "serviceId");
    expect(noPro).not.toContain("<optgroup");
    expect(noPro).toContain(">Osteopatía · 60m</option>");
  });

  it("la ayuda bajo Servicio sale una vez y ya no pide el profesional primero", () => {
    const html = renderToStaticMarkup(<BookingModal {...base} defaultPractitionerId={null} />);
    expect(html.split("Elegí el servicio para ver días y horarios.").length - 1).toBe(1);
    expect(html).not.toContain("Elegí el profesional y el servicio");
  });

  it("fuente: agrupa con `serviceOptionGroups` (ya no filtra con `servicesForPractitioner`)", () => {
    expect(MODAL_SRC).toMatch(/serviceOptionGroups\(liveServices, enabledServiceIds, practitionerId, serviceId\)/);
    expect(MODAL_SRC).not.toMatch(/servicesForPractitioner\(/);
  });
});

describe("[GA-BK-U2] Profesional agrupado por el servicio elegido", () => {
  it("«Atienden Osteopatía» / «No atienden Osteopatía»; sin grupos, la lista de siempre", () => {
    const html = renderToStaticMarkup(
      <ServiceSection
        practitioners={PROS}
        practitionerId="p-ana"
        onPractitionerChange={noop}
        services={[]}
        serviceGroups={{ offered: [], others: [{ service: SERVICES[1], byNames: ["Luis Gómez", "Marta Ruiz"] }] }}
        practitionerGroups={{
          offering: [PROS[1], PROS[2]],
          others: [PROS[0], PROS[3]],
          labels: { offering: "Atienden Osteopatía", others: "No atienden Osteopatía" },
        }}
        serviceId="s-osteo"
        onServiceChange={noop}
      />
    );
    const pro = selectOf(html, "practitionerId");
    expect(pro).toMatch(
      /<optgroup label="Atienden Osteopatía"><option value="p-luis">Luis Gómez<\/option><option value="p-marta">Marta Ruiz<\/option><\/optgroup>/
    );
    expect(pro).toMatch(/<optgroup label="No atienden Osteopatía"><option value="p-ana"[^>]*>Ana Pérez<\/option>/);
    // El elegido que no atiende nada sigue en el select (no se borra): `[GA-BK-K1]` lo conserva en «De otros».
    expect(selectOf(html, "serviceId")).toContain(">Osteopatía · 60m — lo atienden 2 profesionales</option>");
    const flat = selectOf(renderToStaticMarkup(<BookingModal {...base} defaultPractitionerId="p-ana" />), "practitionerId");
    expect(flat).not.toContain("<optgroup");
    expect(MODAL_SRC).toMatch(/practitionerOptionGroups\(practitioners, enabledServiceIds, serviceId\)/);
  });
});

describe("[GA-BK-U3] sin servicio, fecha y hora plegadas; cambiar de profesional no borra el servicio", () => {
  it("botón «Nuevo turno» / ?new=1 (solo el día): plegado, sin Duración ni hora manual, con el hidden vacío", () => {
    const html = renderToStaticMarkup(<BookingModal {...base} defaultPractitionerId="p-ana" defaultDayKey="2026-10-07" />);
    expect(html).toContain('data-schedule-gate="needService"');
    expect(text(html)).toContain("Fecha y hora · Se habilita al elegir el servicio");
    expect(html).not.toContain('name="durationMin"');
    expect(html).not.toContain('aria-label="Hora"');
    expect(html).not.toContain("Cargalo a mano");
    expect(html).not.toContain("Horario de la celda");
    expect(html).toMatch(/<input type="hidden" name="scheduledFor" value=""\/>/);
  });

  it("desde una celda: «Horario de la celda: lun 05/10 · 09:00. Elegí el servicio para confirmarlo» y el hidden cargado", () => {
    // 2026-10-05 12:00Z = lun 05/10 09:00 AR (corre igual en TZ=UTC).
    const html = renderToStaticMarkup(
      <BookingModal {...base} defaultPractitionerId="p-ana" defaultISO="2026-10-05T12:00:00.000Z" />
    );
    expect(text(html)).toContain("Horario de la celda: lun 05/10 · 09:00. Elegí el servicio para confirmarlo");
    expect(html).toMatch(/<input type="hidden" name="scheduledFor" value="2026-10-05T09:00"\/>/);
  });

  it("fuente: `onPractitionerChange` reconcilia con `reconcileServiceOnPractitionerChange` (que conserva, `[GA-BK-K3]`)", () => {
    expect(MODAL_SRC).toMatch(/reconciledServiceId: reconcileServiceOnPractitionerChange\(serviceId, enabledServiceIds, id\)/);
  });
});

describe("[GA-BK-U4] con servicio: días → horas → Duración, la hora manual plegada (D-BK-1)", () => {
  it("picker arriba, «¿Otro horario?» plegado, «Elegido» y Duración; abrirlo no se ve hasta tocarlo", () => {
    const html = renderToStaticMarkup(
      <ScheduleSection
        gate="slots"
        defaultISO="2026-10-05T12:00:00.000Z"
        value="2026-10-05T12:00:00.000Z"
        durationMin={60}
        onDurationMinChange={noop}
        slotPicker={<div data-picker="">días y horas</div>}
      />
    );
    const order = ["data-picker", "¿Otro horario? Cargalo a mano", "Elegido: lun 05/10 · 09:00", 'name="durationMin"'].map((m) =>
      html.indexOf(m)
    );
    expect(order.every((i) => i >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(html).toMatch(/aria-expanded="false"[^>]*data-manual-cta=""/);
    expect(html).not.toContain('aria-label="Hora"');
  });

  it("servicio sin profesional: el modal arma el SlotPicker «cualquiera» (fuente)", () => {
    expect(MODAL_SRC).toMatch(/practitionerId=\{gate === "slots" \? practitionerId : "any"\}/);
    expect(MODAL_SRC).toMatch(/const anyPicker = gate === "pickPractitioner" \|\| \(notOffered\?\.showAnyPicker \?\? false\)/);
    // Elegir un horario fija el profesional.
    expect(MODAL_SRC).toMatch(/if \(pid && pid !== practitionerId\) onPractitionerChange\(pid\)/);
  });
});

describe("[GA-BK-U5] par inválido: tarjeta + «cualquiera» limitado a quienes lo atienden", () => {
  it("tarjeta con quién lo atiende y dónde se habilita (link según quién lee)", () => {
    const html = renderToStaticMarkup(
      <NotOfferedCard
        practitionerName="Ana Pérez"
        practitionerId="p-ana"
        serviceName="Osteopatía"
        byNames={["Luis Gómez"]}
        viewer={servicesHintViewer(OWNER, null)}
      />
    );
    expect(text(html)).toBe(
      "Ana Pérez no atiende Osteopatía. Lo atiende Luis Gómez: elegí uno de sus horarios abajo, o habilitáselo en Profesionales de Configuración."
    );
    expect(html).toContain('role="status"');
    expect(text(html)).not.toMatch(/[›→]/);
  });

  it("sin nadie que lo atienda: no se ofrece la hora manual (el guardado lo frena igual)", () => {
    const html = renderToStaticMarkup(
      <ScheduleSection gate="notOffered" durationMin={60} onDurationMinChange={noop} slotPicker={null} />
    );
    expect(html).toContain('name="scheduledFor"');
    expect(html).not.toContain('name="durationMin"');
    expect(html).not.toContain('aria-label="Hora"');
  });

  it("fuente: la tarjeta va fuera de `.proSvc` (a todo el ancho) y el picker con alguien que lo atienda", () => {
    const card = MODAL_SRC.indexOf("<NotOfferedCard");
    expect(card).toBeGreaterThan(MODAL_SRC.indexOf("</div>", MODAL_SRC.indexOf("className={styles.proSvc}")));
    expect(card).toBeLessThan(MODAL_SRC.indexOf("<PatientSection"));
  });
});

describe("[GA-BK-U6] la validación del guardado va ANTES de crear la ficha del paciente", () => {
  it("`scheduleSubmitError` después del chequeo del profesional y antes de `createPatient(`", () => {
    const submit = MODAL_SRC.slice(MODAL_SRC.indexOf("const submit = (formData: FormData)"));
    const pro = submit.indexOf('setError("Elegí el profesional del turno.")');
    const sched = submit.indexOf("scheduleSubmitError(");
    const run = submit.indexOf("runCreate(CREATE_KEY");
    const create = submit.indexOf("createPatient(");
    expect(pro).toBeGreaterThan(0);
    expect(sched).toBeGreaterThan(pro);
    expect(run).toBeGreaterThan(sched);
    expect(create).toBeGreaterThan(run);
    // Con error, corta: no llega a `runCreate` ni a la ficha.
    expect(submit.slice(sched, run)).toMatch(/if \(scheduleError\) \{\s*setError\(scheduleError\);\s*return;\s*\}/);
  });
});

describe("[GA-BK-B1] el modal sigue diferido: sus libs fuera de la carga estática de /agenda", () => {
  const stripComments = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");
  const isUseServer = (src: string) => /^\s*["']use server["'];?/.test(stripComments(src).trimStart());
  /** Clausura ESTÁTICA (sin `import()` ni `import type`) desde `entry`; no entra a `"use server"`. */
  function staticClosure(entry: string): Set<string> {
    const start = abs(entry);
    const seen = new Set<string>([start]);
    const queue = [start];
    while (queue.length) {
      const file = queue.shift()!;
      const src = readFileSync(file, "utf8");
      if (file !== start && isUseServer(src)) continue;
      const code = stripComments(src);
      const specs: string[] = [];
      for (const m of code.matchAll(/^\s*(import|export)\s+(type\s+)?([\s\S]*?)\s*from\s*["']([^"']+)["']/gm)) {
        if (!m[2]) specs.push(m[4]);
      }
      for (const m of code.matchAll(/^\s*import\s*["']([^"']+)["']/gm)) specs.push(m[1]);
      for (const spec of specs) {
        const local = resolveLocal(spec, file);
        if (!local || seen.has(local)) continue;
        seen.add(local);
        queue.push(local);
      }
    }
    return new Set([...seen].map(rel));
  }

  it("agenda-from-wire no alcanza el modal ni `lib/booking-modal-state` / `lib/slot-picker-state`", () => {
    const first = staticClosure("app/(app)/agenda/agenda-from-wire.tsx");
    expect(first.has("components/agenda/agenda-client.tsx")).toBe(true); // el recorrido es real
    expect(first.has("components/agenda/booking-modal/index.tsx")).toBe(false);
    expect(first.has("lib/booking-modal-state.ts")).toBe(false);
    expect(first.has("lib/slot-picker-state.ts")).toBe(false);
  });
});
