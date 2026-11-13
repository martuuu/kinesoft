/**
 * [PP-UI-TRT] Render de «Tratamiento» del portal: la pestaña (con plan, ejercicios, compartidos y documentos; y como
 * «Documentos» sin plan ni ejercicios), «Ejercicios» por sesión, el detalle de un ejercicio, la lista y el detalle de
 * documentos, y los estados de carga y error.
 *
 * Símbolos REALES: las pages de `app/(portal)/portal/c/[slug]/{tratamiento,ejercicios,documentos}/**`, los bloques de
 * `components/portal/treatment/*`, `portalClinicNav` y `getPortalExercisesView`. Se mockea solo el borde de server
 * (identidad, lecturas de plan / ejercicios / documentos) con DTOs de la forma exacta del contrato, y la navegación de
 * Next. Sin DOM: `renderToStaticMarkup`.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { ReactElement } from "react";

const h = vi.hoisted(() => ({
  ref: null as unknown,
  user: null as unknown,
  moved: null as null | { slug: string },
  movedRef: null as unknown,
  plan: null as unknown,
  planCalls: 0,
  exercises: null as unknown,
  shared: [] as unknown[],
  docs: [] as unknown[],
  doc: null as unknown,
  shellLabel: null as null | string,
}));

vi.mock("next/navigation", () => ({
  usePathname: () => "/portal/c/palermo/tratamiento",
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND");
  },
  redirect: (to: string) => {
    throw new Error(`NEXT_REDIRECT ${to}`);
  },
  permanentRedirect: (to: string) => {
    throw new Error(`NEXT_REDIRECT 308 ${to}`);
  },
}));
vi.mock("@/lib/portal-identity-internal", () => ({
  requirePortalPatient: async (slug: string) => (slug === "palermo" ? h.ref : slug === "nuevo" ? h.movedRef : null),
  getPortalUser: async () => h.user,
}));
vi.mock("@/lib/public-booking-internal", () => ({ resolveSlugAlias: async () => h.moved }));
vi.mock("@/lib/portal", () => ({
  getPortalPlan: async () => {
    h.planCalls++;
    return h.plan;
  },
}));
vi.mock("@/lib/portal-exercises-internal", () => ({
  loadPortalExercises: async () => h.exercises,
  // Mismo gate que el loader real (D-PP-19: solo el módulo `ejercicios`).
  loadPortalSharedExercises: async (ref: { modules: ReadonlySet<string> }) => (ref.modules.has("ejercicios") ? h.shared : []),
}));
vi.mock("@/lib/portal-documents-internal", () => ({
  listPortalDocuments: async () => h.docs,
  getPortalDocument: async (_ref: unknown, id: string) => (h.doc && (h.doc as { id: string }).id === id ? h.doc : null),
}));
vi.mock("@/components/hc/hc-printable-view", () => ({
  HcPrintableView: ({ content }: { content: { body: string } }) => <div data-snapshot="">{content.body}</div>,
}));
vi.mock("@/lib/client-error-report", () => ({ reportClientError: () => {} }));
vi.mock("@/lib/portal-clinic-shell-internal", () => ({
  loadPortalClinicShell: async () => (h.shellLabel ? { nav: { treatmentLabel: h.shellLabel } } : null),
}));

import TreatmentPage, { generateMetadata as treatmentMetadata } from "@/app/(portal)/portal/c/[slug]/tratamiento/page";
import TreatmentLoading from "@/app/(portal)/portal/c/[slug]/tratamiento/loading";
import TreatmentError from "@/app/(portal)/portal/c/[slug]/tratamiento/error";
import ExercisesPage from "@/app/(portal)/portal/c/[slug]/ejercicios/page";
import ExercisePage from "@/app/(portal)/portal/c/[slug]/ejercicios/[id]/page";
import DocumentsPage from "@/app/(portal)/portal/c/[slug]/documentos/page";
import DocumentPage from "@/app/(portal)/portal/c/[slug]/documentos/[id]/page";
import { TREATMENT_COPY } from "@/components/portal/treatment/treatment-copy";

const SLUG = "palermo";
const DAY = 86_400_000;
const now = Date.now();
const iso = (ms: number) => new Date(ms).toISOString();

type Mod = "planes" | "ejercicios" | "turneroPublico";
function ref(modules: Mod[] = ["planes", "ejercicios", "turneroPublico"], vertical: "KINESIOLOGY" | "GENERAL" = "KINESIOLOGY") {
  return {
    userId: "user-1",
    tenantId: "t-1",
    patientId: "p-1",
    tenant: { id: "t-1", slug: SLUG, name: "Kine Palermo", vertical, publicEmail: null },
    modules: new Set(modules),
    surfacesOpen: true,
    patient: { firstName: "Lucía", lastName: "Fernández", assignedPractitionerId: null },
  };
}

const PLAN = {
  programId: "prog-1",
  title: "Rehabilitación de rodilla izquierda",
  totalSessions: 4,
  completedSessions: 2,
  startDate: iso(now - 20 * DAY),
  sessions: [
    { id: "s1", index: 1, ordinal: 1, scheduledFor: iso(now - 10 * DAY), completedAt: iso(now - 10 * DAY), booking: null },
    { id: "s2", index: 2, ordinal: 2, scheduledFor: iso(now - 3 * DAY), completedAt: iso(now - 3 * DAY), booking: null },
    {
      id: "s3",
      index: 3,
      ordinal: 3,
      scheduledFor: iso(now + 2 * DAY),
      completedAt: null,
      booking: { scheduledFor: iso(now + 2 * DAY), durationMin: 45, serviceName: "Kinesiología", practitionerName: "Lic. Martín Sosa" },
    },
    { id: "s4", index: 4, ordinal: 4, scheduledFor: iso(now + 9 * DAY), completedAt: null, booking: null },
  ],
};

const EXERCISES = {
  programTitle: PLAN.title,
  totalSessions: 4,
  sessions: [
    {
      index: 3,
      ordinal: 3,
      date: iso(now + 2 * DAY),
      exercises: [
        {
          name: "Puente de glúteos",
          sets: 3,
          reps: 12,
          durationSeconds: null,
          instructions: "1. Acostate boca arriba.\n2. Subí la cadera.\n3. Bajá despacio.",
          media: { kind: "youtube" as const, url: "https://www.youtube-nocookie.com/embed/abcDEF12345" },
          // F1 (EJ-PORT): el DTO del portal trae la galería 4:5 aparte de `media` (que queda para el video).
          gallery: [],
        },
        { name: "Sentadilla en la pared", sets: 3, reps: 1, durationSeconds: 30, instructions: null, media: null, gallery: [] },
      ],
    },
  ],
};

const SHARED = [
  {
    id: "cshare00000000000001",
    name: "Movilidad de tobillo con banda",
    sets: 2,
    reps: 15,
    durationSeconds: null,
    frequency: "antes de caminar",
    instructions: "Con la banda en el antepié, llevá la punta hacia vos.",
    media: { kind: "image" as const, url: "https://storage.test/exercise-media/global/tobillo.png?ttl=600" },
    // F1 (EJ-PORT): galería aparte y peso/descanso del compartido (nulos: este fixture fija lo de antes de F1).
    gallery: [],
    weightGrams: null,
    restSeconds: null,
    sharedAt: iso(now - 1 * DAY),
  },
];

const DOCS = [
  { id: "doc-1", title: "Indicaciones para la rodilla", occurredAt: iso(now - 2 * DAY), sharedAt: iso(now - 2 * DAY) },
  { id: "doc-2", title: "Evaluación kinésica inicial", occurredAt: iso(now - 20 * DAY), sharedAt: iso(now - 20 * DAY) },
];

const html = async (p: Promise<ReactElement> | ReactElement) => renderToStaticMarkup(await p);
const params = { slug: SLUG };

/** Identificadores del modelo de notas y sus columnas, y la palabra «evolución»: nada de eso puede salir del portal. */
const BANNED = /clinicalNote|ClinicalNote|clinical-notes|EVOLUTION|amendsNoteId|voidReason|authorPractitionerId|evoluci/i;

beforeEach(() => {
  h.ref = ref();
  h.user = { id: "user-1", email: "l@x.com", fullName: null, isStaff: false, denied: null };
  h.moved = null;
  h.movedRef = null;
  h.plan = PLAN;
  h.planCalls = 0;
  h.exercises = EXERCISES;
  h.shared = SHARED;
  h.docs = DOCS;
  h.doc = null;
  h.shellLabel = null;
});

describe("[PP-UI-TRT-R1] Tratamiento con plan, ejercicios, compartidos y documentos", () => {
  it("pinta el plan (hechas, profesional, próxima sesión), los ejercicios sin repetir y los documentos", async () => {
    const out = await html(TreatmentPage({ params }));
    expect(out).toContain(">Tratamiento</h1>");
    expect(out).toContain(PLAN.title);
    expect(out).toMatch(/<b>2<\/b><span>de 4 sesiones hechas<\/span>/);
    expect(out).toContain("Con Lic. Martín Sosa");
    expect(out).toContain("Sesión 3 de 4");
    // pips: 2 hechas, la próxima marcada, 1 por hacer
    expect(out.match(/data-s="done"/g)).toHaveLength(2);
    expect(out.match(/data-s="next"/g)).toHaveLength(1);
    expect(out).toContain("Te queda 1 sesión sin turno todavía.");
    expect(out).toContain(TREATMENT_COPY.fromPlan);
    expect(out).toContain("Puente de glúteos");
    expect(out).toContain("3 series × 12 · video");
    expect(out).toContain(TREATMENT_COPY.shared);
    expect(out).toContain("Movilidad de tobillo con banda");
    expect(out).toContain("2 series × 15 · antes de caminar · imagen");
    expect(out).toContain("Indicaciones para la rodilla");
    expect(out).toContain(">Nuevo<"); // compartido hace 2 días
    expect(out).toContain(TREATMENT_COPY.footTreatment);
    // Links: claves opacas y paths de `portal-paths` (nada de nombres en la URL, C-PP6).
    expect(out).toContain('href="/portal/c/palermo/ejercicios/plan-3-0"');
    expect(out).toContain(`href="/portal/c/palermo/ejercicios/${SHARED[0].id}"`);
    expect(out).toContain('href="/portal/c/palermo/documentos/doc-1"');
    expect(out).toContain('href="/portal/c/palermo/ejercicios"'); // «Ver por sesión»
    // Lista: el video no se baja (ni iframe ni <video>); la imagen sí, diferida.
    expect(out).not.toContain("<iframe");
    expect(out).not.toContain("<video");
    expect(out).toContain('loading="lazy"');
  });

  it("D-PP-19: con `planes` apagado y compartidos vivos es «Tratamiento» sin plan (y no pide el plan)", async () => {
    h.ref = ref(["ejercicios"]);
    const out = await html(TreatmentPage({ params }));
    expect(out).toContain(">Tratamiento</h1>");
    expect(out).not.toContain(PLAN.title);
    expect(out).not.toContain("data-plan");
    expect(out).toContain("Movilidad de tobillo con banda");
    expect(out).not.toContain(TREATMENT_COPY.fromPlan);
    expect(h.planCalls).toBe(0);
  });

  it("plan sin ejercicios: vacío de ejercicios dentro de Tratamiento", async () => {
    h.exercises = null;
    h.shared = [];
    const out = await html(TreatmentPage({ params }));
    expect(out).toContain(">Tratamiento</h1>");
    expect(out).toContain(TREATMENT_COPY.noExercisesTitle);
  });
});

describe("[PP-UI-TRT-R2] sin plan ni ejercicios: «Documentos»", () => {
  it("el título de la pestaña del navegador sigue al rótulo de la barra (shell memoizado del layout)", async () => {
    h.shellLabel = "Documentos";
    expect(await treatmentMetadata({ params })).toEqual({ title: "Documentos" });
    h.shellLabel = null;
    expect(await treatmentMetadata({ params })).toEqual({ title: "Tratamiento" });
  });

  it("título «Documentos», la lista y la aclaración de que pasa a llamarse «Tratamiento»", async () => {
    h.plan = null;
    h.exercises = null;
    h.shared = [];
    const out = await html(TreatmentPage({ params }));
    expect(out).toContain(">Documentos</h1>");
    expect(out).not.toContain(">Tratamiento</h1>");
    expect(out).toContain("Indicaciones para la rodilla");
    expect(out).toContain(TREATMENT_COPY.footDocuments);
  });

  it("General (sin `ejercicios`): un compartido viejo no la vuelve «Tratamiento» y no se muestra", async () => {
    h.ref = ref([], "GENERAL");
    const out = await html(TreatmentPage({ params }));
    expect(out).toContain(">Documentos</h1>");
    expect(out).not.toContain("Movilidad de tobillo");
    expect(h.planCalls).toBe(0);
  });

  it("vacío: sin documentos", async () => {
    h.plan = null;
    h.exercises = null;
    h.shared = [];
    h.docs = [];
    const out = await html(TreatmentPage({ params }));
    expect(out).toContain(TREATMENT_COPY.noDocsTitle);
    expect(out).toContain("Cuando Kine Palermo comparta un documento con vos");
  });
});

describe("[PP-UI-TRT-R3] gate de las pages", () => {
  it("sin sesión → ingreso con ?c= (documentos con &n=documentos, FC-4i)", async () => {
    h.ref = null;
    h.user = null;
    await expect(TreatmentPage({ params })).rejects.toThrow("NEXT_REDIRECT /portal?c=palermo");
    await expect(ExercisePage({ params: { slug: SLUG, id: "plan-3-0" } })).rejects.toThrow("NEXT_REDIRECT /portal?c=palermo");
    await expect(DocumentsPage({ params })).rejects.toThrow("NEXT_REDIRECT /portal?c=palermo&n=documentos");
    await expect(DocumentPage({ params: { slug: SLUG, id: "doc-1" } })).rejects.toThrow("NEXT_REDIRECT /portal?c=palermo&n=documentos");
  });

  it("sin ficha (o staff) → el mismo 404", async () => {
    h.ref = null;
    for (const p of [
      TreatmentPage({ params }),
      ExercisesPage({ params }),
      ExercisePage({ params: { slug: SLUG, id: "plan-3-0" } }),
      DocumentsPage({ params }),
      DocumentPage({ params: { slug: SLUG, id: "doc-1" } }),
    ]) {
      await expect(p).rejects.toThrow("NEXT_NOT_FOUND");
    }
  });

  it("slug viejo con ficha en el vigente → 308 a la misma pantalla", async () => {
    h.ref = null;
    h.moved = { slug: "nuevo" };
    h.movedRef = { ...ref(), tenant: { ...ref().tenant, slug: "nuevo" } };
    await expect(TreatmentPage({ params })).rejects.toThrow("NEXT_REDIRECT 308 /portal/c/nuevo/tratamiento");
    await expect(DocumentPage({ params: { slug: SLUG, id: "doc-1" } })).rejects.toThrow("NEXT_REDIRECT 308 /portal/c/nuevo/documentos/doc-1");
  });
});

describe("[PP-UI-TRT-R4] detalle de un ejercicio", () => {
  it("del plan: video embebido, chips, «Cómo se hace» en pasos y de qué plan es", async () => {
    const out = await html(ExercisePage({ params: { slug: SLUG, id: "plan-3-0" } }));
    expect(out).toContain('<iframe src="https://www.youtube-nocookie.com/embed/abcDEF12345"');
    expect(out).toContain(">Puente de glúteos</h1>");
    for (const c of ["3 series", "12 repeticiones"]) expect(out).toContain(`>${c}</li>`);
    expect(out).toContain(TREATMENT_COPY.howTo);
    expect(out.match(/<li>/g)?.length).toBe(3); // los 3 pasos (los chips llevan clase)
    expect(out).toContain("Subí la cadera.");
    expect(out).toContain(`Del plan «${PLAN.title}» · Sesión 3 de 4`);
  });

  it("isométrico sin media: el tiempo manda y no hay bloque de media", async () => {
    const out = await html(ExercisePage({ params: { slug: SLUG, id: "plan-3-1" } }));
    expect(out).toContain(">30 segundos</li>");
    expect(out).not.toContain("12 repeticiones");
    expect(out).not.toContain('data-kind="');
  });

  it("compartido: imagen, frecuencia e indicación como párrafo", async () => {
    const out = await html(ExercisePage({ params: { slug: SLUG, id: SHARED[0].id } }));
    expect(out).toContain('<img src="https://storage.test/exercise-media/global/tobillo.png?ttl=600" alt="Movilidad de tobillo con banda"');
    expect(out).toContain(">Antes de caminar</li>");
    expect(out).toContain("Con la banda en el antepié");
    expect(out).toContain("Te lo compartió tu profesional el");
  });

  it("clave inventada, de otra sesión, fuera de rango o de un compartido que no es suyo → 404", async () => {
    for (const id of ["Puente de glúteos", "plan-9-0", "plan-3-7", "cotropaciente000000001", "..%2F"]) {
      await expect(ExercisePage({ params: { slug: SLUG, id } }), id).rejects.toThrow("NEXT_NOT_FOUND");
    }
  });

  it("compartido con el módulo `ejercicios` apagado → 404 (el loader no lo devuelve)", async () => {
    h.ref = ref(["planes"]);
    await expect(ExercisePage({ params: { slug: SLUG, id: SHARED[0].id } })).rejects.toThrow("NEXT_NOT_FOUND");
  });
});

describe("[PP-UI-TRT-R5] «Ejercicios» por sesión", () => {
  it("cada sesión con su «Sesión n de N» y fecha, y los compartidos abajo", async () => {
    const out = await html(ExercisesPage({ params }));
    expect(out).toContain(">Ejercicios</h1>");
    expect(out).toContain("Sesión 3 de 4 · ");
    expect(out).toContain('href="/portal/c/palermo/ejercicios/plan-3-1"');
    expect(out).toContain(TREATMENT_COPY.shared);
  });

  it("con `planes` apagado y compartidos: solo los compartidos (H-XS-1)", async () => {
    h.ref = ref(["ejercicios"]);
    const out = await html(ExercisesPage({ params }));
    expect(out).not.toContain("Sesión 3 de 4");
    expect(out).toContain("Movilidad de tobillo con banda");
  });

  it("sin sesión: tarjeta con «Entrar» al ingreso del consultorio (las matrices llaman sin layout)", async () => {
    h.user = null;
    const out = await html(ExercisesPage({ params }));
    expect(out).toContain('href="/portal?c=palermo"');
  });
});

describe("[PP-UI-TRT-R6] documentos", () => {
  it("lista con las primitivas nuevas (sin «← Mis consultorios» ni pestañas viejas)", async () => {
    const out = await html(DocumentsPage({ params }));
    expect(out).toContain(">Documentos</h1>");
    expect(out).toContain("Lo que Kine Palermo compartió con vos");
    expect(out).toContain('href="/portal/c/palermo/documentos/doc-2"');
    expect(out).not.toContain("Mis consultorios");
  });

  it("vacío", async () => {
    h.docs = [];
    const out = await html(DocumentsPage({ params }));
    expect(out).toContain(TREATMENT_COPY.noDocsTitle);
  });

  it("detalle: snapshot, descarga con <a> al PDF (sin prefetch) y el error de descarga por allow-list", async () => {
    h.doc = { id: "doc-1", title: "Indicaciones para la rodilla", sharedAt: iso(now - 2 * DAY), content: { body: "SNAPSHOT-OK" }, verificationCode: "ABC" };
    const out = await html(DocumentPage({ params: { slug: SLUG, id: "doc-1" }, searchParams: { e: "429" } }));
    expect(out).toContain("SNAPSHOT-OK");
    expect(out).toMatch(/<a href="\/portal\/c\/palermo\/documentos\/doc-1\/pdf"/);
    expect(out).toContain('role="alert"');
    const bad = await html(DocumentPage({ params: { slug: SLUG, id: "doc-1" }, searchParams: { e: "<script>" } }));
    expect(bad).not.toContain('role="alert"');
    await expect(DocumentPage({ params: { slug: SLUG, id: "doc-9" } })).rejects.toThrow("NEXT_NOT_FOUND");
  });
});

describe("[PP-UI-TRT-R7] estados de carga y error", () => {
  it("carga: esqueleto con «Cargando…» anunciado una vez", () => {
    const out = renderToStaticMarkup(<TreatmentLoading />);
    expect(out.match(/role="status"/g)).toHaveLength(1);
    expect(out).toContain("Cargando tu tratamiento…");
  });

  it("error: dentro del marco, sin el mensaje crudo, con «Probar de nuevo» y el código", () => {
    const err = Object.assign(new Error("SELECT * FROM secreto"), { digest: "d1g3st" });
    const out = renderToStaticMarkup(<TreatmentError error={err} reset={() => {}} />);
    expect(out).toContain('role="alert"');
    expect(out).toContain(TREATMENT_COPY.error.title);
    expect(out).toContain(TREATMENT_COPY.error.retry);
    expect(out).toContain("d1g3st");
    expect(out).not.toContain("secreto");
  });
});

describe("[PP-UI-TRT-R8] barrido sin PHI clínica", () => {
  it("ninguna pantalla nombra evoluciones ni el modelo de notas; las URLs no llevan nombres", async () => {
    h.doc = { id: "doc-1", title: "Indicaciones", sharedAt: iso(now), content: { body: "x" }, verificationCode: "A" };
    const pages = [
      await html(TreatmentPage({ params })),
      await html(ExercisesPage({ params })),
      await html(ExercisePage({ params: { slug: SLUG, id: "plan-3-0" } })),
      await html(ExercisePage({ params: { slug: SLUG, id: SHARED[0].id } })),
      await html(DocumentsPage({ params })),
      await html(DocumentPage({ params: { slug: SLUG, id: "doc-1" } })),
    ];
    for (const out of pages) {
      expect(out).not.toMatch(BANNED);
      const hrefs = [...out.matchAll(/href="([^"]+)"/g)].map((m) => m[1]);
      for (const href of hrefs) {
        expect(href).toMatch(/^\/portal(\?c=palermo|\/c\/palermo(\/(turnos|ejercicios|documentos)(\/[A-Za-z0-9-]+(\/pdf)?)?)?)$/);
      }
    }
  });
});
