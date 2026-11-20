/**
 * [HD-18] / [GA-WEB2-HOME13..15] Flags del deploy en la home (`app/page.tsx` real) y panel de producto del login
 * (PV §27, sesión W1j; reescrito para la home nueva en GA WEB-2 «Home»).
 *
 * - **Flags (HD-18):** dos funciones existen en el código pero dependen de cómo está configurado el deploy: los cobros
 *   online con Mercado Pago (`mpConnectMode() !== "off"`) y la pantalla de TV (`env.REALTIME_DRIVER === "supabase"`).
 *   La página los lee en el render ISR y los pasa al contenido; con el flag apagado la home no nombra esa función ni
 *   monta su escena. Antes eran dos tiles de «Funciones»; ahora cruzan la franja de hechos, «Un día», los roles, los
 *   módulos y los precios, así que se afirma sobre el contenido (`content.ts`, las cuatro combinaciones) y sobre el
 *   HTML de la página real.
 * - **Panel del login:** turnos con avatar y estado, con ellipsis en el texto (no cambió).
 *
 * Se renderiza la página real; se mockea solo la base (el catálogo sale de `toPublicPlans`), `next/cache`, la ruta
 * actual, la server action del formulario y los hooks de `react-dom` que el 18 estable no trae.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { join } from "node:path";

type DbRow = Record<string, unknown>;
const db = vi.hoisted(() => ({ rows: [] as DbRow[] }));

vi.mock("@/lib/db", () => ({ prismaService: { saasPlanConfig: { findMany: async () => db.rows } } }));
vi.mock("next/cache", () => ({ unstable_cache: (fn: unknown) => fn }));
vi.mock("next/navigation", async (orig) => ({
  ...(await orig<typeof import("next/navigation")>()),
  usePathname: () => "/",
}));
vi.mock("react-dom", async (orig) => ({
  ...(await orig<typeof import("react-dom")>()),
  useFormState: () => [null, "/"],
  useFormStatus: () => ({ pending: false, data: null, method: null, action: null }),
}));
vi.mock("@/lib/leads", () => ({ submitLeadForm: vi.fn() }));

import HomePage, { dynamic, revalidate } from "@/app/page";
import { env } from "@/lib/env";
import { ProductPanel } from "@/components/auth/product-panel";
import {
  homeDayPanels,
  homeFacts,
  homeModules,
  homeParagraphs,
  homeRoles,
  type HomeFlags,
} from "@/components/marketing/home/content";
import { ALL_FEATURE_FLAGS, NO_FEATURE_FLAGS, planScope } from "@/lib/marketing/modulos";
import { PLAN_DEFAULTS, SAAS_PLANS } from "@/lib/saas-plans-logic";
import { SAAS_PLAN_LABEL } from "@/lib/tenant-modules";

const mutableEnv = env as { REALTIME_DRIVER: string };
let prevDriver: string;
let prevMp: string | undefined;

beforeEach(() => {
  prevDriver = mutableEnv.REALTIME_DRIVER;
  prevMp = process.env.MP_CONNECT_MODE;
  db.rows = SAAS_PLANS.map((plan) => {
    const d = PLAN_DEFAULTS[plan];
    return {
      plan,
      label: d.label,
      priceCents: null,
      maxUsers: d.limits.maxUsers,
      maxProfessionals: d.limits.maxProfessionals,
      maxStaff: d.limits.maxStaff,
      trialDays: d.trialDays,
      isPublic: d.isPublic,
      sortOrder: d.sortOrder,
    };
  });
});
afterEach(() => {
  mutableEnv.REALTIME_DRIVER = prevDriver;
  if (prevMp === undefined) delete process.env.MP_CONNECT_MODE;
  else process.env.MP_CONNECT_MODE = prevMp;
});

const render = async () => renderToStaticMarkup(await HomePage());
const setFlags = (mp: string | undefined, driver: string) => {
  if (mp === undefined) delete process.env.MP_CONNECT_MODE;
  else process.env.MP_CONNECT_MODE = mp;
  mutableEnv.REALTIME_DRIVER = driver;
};
/** Todo el copy propio de la home con esos flags (títulos incluidos). */
const allCopy = (flags: HomeFlags): string[] => [
  ...homeParagraphs(flags),
  ...homeFacts(flags).map((f) => f.title),
  ...homeDayPanels(flags).flatMap((p) => [p.label, p.title]),
  ...homeRoles(flags).map((r) => r.name),
  ...homeModules(flags).flatMap((m) => m.badges.map((b) => b.text)),
];
const MP = /mercado\s*pago/i;
const TV = /pantalla de TV|\bTV\b|televisor/;

describe("[HD-18] home: sigue siendo ISR con los flags leídos en el render", () => {
  it("[HD-18] revalidate + force-static: los flags son env del server, no APIs dinámicas", () => {
    expect(revalidate).toBe(3600);
    expect(dynamic).toBe("force-static");
  });
});

describe("[GA-WEB2-HOME13] contenido: cada flag prende solo lo suyo", () => {
  it("[GA-WEB2-HOME13] con los dos apagados el copy no nombra Mercado Pago, ni la seña online, ni la TV", () => {
    const copy = allCopy(NO_FEATURE_FLAGS);
    expect(copy.length).toBeGreaterThan(70);
    for (const t of copy) {
      expect(t, t).not.toMatch(MP);
      expect(t, t).not.toMatch(TV);
      // `\b`: «contraseña» no es una seña.
      expect(t, t).not.toMatch(/(^|[^a-záéíóúñ])señas?\b/i);
    }
    // Lo que queda en su lugar no es un hueco: el hecho, el panel y el módulo cuentan otra cosa.
    expect(homeFacts(NO_FEATURE_FLAGS).map((f) => f.title)).toContain("Turnos online");
    expect(homeModules(NO_FEATURE_FLAGS).find((m) => m.slug === "cobros")?.scene).toBe("cobro");
    expect(homeRoles(NO_FEATURE_FLAGS).find((r) => r.id === "paciente")?.title).toBe("Reserva y cambia su turno sin llamar.");
  });

  it("[GA-WEB2-HOME13] con los dos prendidos aparecen los cobros online y la pantalla de TV, con el plan de la matriz", () => {
    const copy = allCopy(ALL_FEATURE_FLAGS);
    expect(copy.some((t) => MP.test(t))).toBe(true);
    expect(homeFacts(ALL_FEATURE_FLAGS).map((f) => f.title)).toContain("Cobros con Mercado Pago");
    expect(homeModules(ALL_FEATURE_FLAGS).find((m) => m.slug === "cobros")?.scene).toBe("cobros-online");
    const llegada = homeDayPanels(ALL_FEATURE_FLAGS).find((p) => p.id === "llegada")!.text;
    expect(llegada).toContain("la pantalla de TV");
    expect(llegada).toContain(`En el plan ${SAAS_PLAN_LABEL.CLINICA}`);
    // El alcance por plan no se escribe: sale de la matriz real.
    const badges = homeModules(ALL_FEATURE_FLAGS).find((m) => m.slug === "agenda")!.badges.map((b) => b.text);
    expect(badges).toEqual([`Salas · ${planScope("salas").label}`, `Sala de espera y TV · ${planScope("salaEspera").label}`]);
    expect(planScope("salas").tier).toBe("consultorio");
    expect(planScope("salaEspera").tier).toBe("clinica");
  });

  it("[GA-WEB2-HOME13] cruzados: solo cobros online no trae la TV, y solo la TV no trae Mercado Pago", () => {
    const soloMp = allCopy({ onlinePayments: true, tvDisplay: false });
    expect(soloMp.some((t) => MP.test(t))).toBe(true);
    for (const t of soloMp) expect(t, t).not.toMatch(TV);
    const soloTv = allCopy({ onlinePayments: false, tvDisplay: true });
    expect(soloTv.some((t) => TV.test(t))).toBe(true);
    for (const t of soloTv) expect(t, t).not.toMatch(MP);
  });
});

describe("[GA-WEB2-HOME14] página real: los flags del env llegan al HTML", () => {
  it("[GA-WEB2-HOME14] MP_CONNECT_MODE off y REALTIME_DRIVER ≠ supabase: sin el copy ni las escenas de las dos funciones", async () => {
    for (const driver of ["off", "local"]) {
      setFlags(undefined, driver);
      const html = await render();
      expect(html).not.toContain("Cobros con Mercado Pago");
      expect(html).not.toContain("seña por Mercado Pago");
      expect(html).not.toContain("la pantalla de TV");
      expect(html).not.toContain('data-scene="tv"');
      expect(html).not.toContain('data-scene="cobros-online"');
      // El aviso de la seña es el segundo push de la pantalla bloqueada: sin cobros online queda uno solo.
      expect(html).not.toContain("Seña recibida");
      expect(html).toContain("Sala de espera · Plan Clínica");
      expect(html).not.toMatch(/whatsapp/i);
    }
  });

  it("[GA-WEB2-HOME14] MP_CONNECT_MODE ≠ off y REALTIME_DRIVER=supabase: aparecen las dos, copy y escena", async () => {
    setFlags("sandbox", "supabase");
    const html = await render();
    expect(html).toContain("Cobros con Mercado Pago");
    expect(html).toContain("Si querés, con seña por Mercado Pago.");
    expect(html).toContain("la pantalla de TV");
    expect(html).toContain('data-scene="tv"');
    expect(html).toContain('data-scene="cobros-online"');
    expect(html).toContain("Seña recibida");
    expect(html).toContain("Sala de espera y TV · Plan Clínica");
    // Sigue sin lo que el guard de claims frena, aunque los flags estén prendidos.
    expect(html).not.toMatch(/whatsapp|pantalla de la sala/i);
  });

  it("[GA-WEB2-HOME14] cada flag prende solo lo suyo", async () => {
    setFlags("live", "off");
    let html = await render();
    expect(html).toContain("Cobros con Mercado Pago");
    expect(html).not.toContain('data-scene="tv"');
    expect(html).not.toContain("la pantalla de TV");
    setFlags(undefined, "supabase");
    html = await render();
    expect(html).not.toContain("Cobros con Mercado Pago");
    expect(html).not.toContain("Seña recibida");
    expect(html).toContain('data-scene="tv"');
    expect(html).toContain("la pantalla de TV");
  });
});

describe("[GA-WEB2-HOME15] los precios de la home reciben los mismos flags", () => {
  const clinica = (html: string) => html.match(/<li[^>]*data-plan="CLINICA"[\s\S]*?<\/li>/)?.[0] ?? "";

  it("[GA-WEB2-HOME15] Clínica nombra la pantalla de TV solo con el flag prendido", async () => {
    setFlags(undefined, "off");
    const off = clinica(await render());
    expect(off).toContain("sala de espera");
    expect(off).not.toMatch(TV);
    setFlags(undefined, "supabase");
    expect(clinica(await render())).toContain("pantalla de TV");
  });
});

describe("[HD-18] panel de producto del login", () => {
  it("[HD-18] cada turno del mock lleva avatar y estado; el texto corta con ellipsis", () => {
    const h = renderToStaticMarkup(<ProductPanel />);
    const appts = h.match(/<div class="[^"]*_appt_[^"]*"[\s\S]*?(?=<div class="[^"]*_appt_|<\/div><\/div><\/div>)/g) ?? [];
    expect(appts.length).toBeGreaterThanOrEqual(8);
    const short = appts.filter((a) => /class="[^"]*_short_/.test(a.slice(0, 120)));
    expect(short.length).toBeGreaterThanOrEqual(3); // turnos de un cupo
    for (const a of appts) {
      expect(a).toMatch(/class="[^"]*_apptAv_[^"]*"[^>]*>[A-Z]{2}</);
      expect(a).toMatch(/class="[^"]*_apptS_[^"]*"[^>]*>(Atendido|En atención|Confirmado|Pendiente|En sala)</);
    }
    const css = readFileSync(join(process.cwd(), "components/auth/product-panel.module.css"), "utf8");
    for (const cls of ["apptT", "apptS"]) {
      const rule = css.match(new RegExp(`\\n\\.${cls} \\{([^}]*)\\}`))?.[1] ?? "";
      expect(rule, cls).toContain("text-overflow: ellipsis");
      expect(rule, cls).toContain("white-space: nowrap");
      expect(rule, cls).toContain("overflow: hidden");
    }
  });
});
