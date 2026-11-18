/**
 * CF6a · EJP-U2 (C-EJP13, ADR-053; D-CF6-A18 maniobras, D-CF6-A19 píldoras) · biblioteca, terapia manual y detalle:
 *   - [CF6-EJP-U2-1] chips de la tarjeta: «Catálogo», «Mío», «Del consultorio», «Mío» + «Solo yo», o un solo «Creado por
 *     <nombre>» para el «Solo yo» ajeno (CF6d · ZB-4, 18-nov; antes «Del consultorio» + «Privado de <nombre>»);
 *   - [CF6-EJP-U2-2] píldoras «Mis ejercicios» (`mineOnly`, `?mine=1`) y «Del consultorio» (`privateOnly`, `?priv=1`),
 *     también en maniobras; sin poder ser autor no se ofrece «Mis …»;
 *   - [CF6-EJP-U2-3] las dos páginas leen `?mine=1` y lo pasan a `listExercises` y al cliente, con `canAuthor` del viewer;
 *   - [CF6-EJP-U2-4] el detalle sin `canEdit` muestra `readOnlyReason` (notAuthor / clinicOwned) y no ofrece «Editar»
 *     ni «Archivar»;
 *   - [CF6-EJP-U2-5] el detalle lleva los mismos chips que la tarjeta y, con `canEdit`, no muestra motivo.
 *
 * Se mockea el framework (navegación, `next/dynamic`), las lecturas (DB, Storage, actor) y las server actions; nunca
 * `BibliotecaClient`, las páginas ni `exerciseOwnershipChips`.
 */
import React from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { state, listExercises } = vi.hoisted(() => ({
  state: { ex: null as unknown, viewerUserId: "u-pro" as string | null },
  listExercises: vi.fn(async (_f: unknown) => [] as unknown[]),
}));

vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND");
  },
  useRouter: () => ({ refresh: () => {}, push: () => {}, replace: () => {} }),
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => "/biblioteca",
}));
vi.mock("next/dynamic", () => ({ default: () => () => null }));
vi.mock("@/lib/favourites", () => ({ toggleFavourite: async () => ({ ok: true }) }));
vi.mock("@/lib/module-wall", () => ({ moduleWall: async () => "ok" }));
vi.mock("@/lib/clinical-wall", () => ({ clinicalSurfaceAllowed: async () => true }));
vi.mock("@/lib/session", () => ({ getActor: async () => ({ isPlatformAdmin: false, tenantId: "t1" }) }));
vi.mock("@/lib/plan-gating", () => ({
  gatingForActor: async () => ({
    plan: "CONSULTORIO",
    canFavourite: true,
    hasFullCatalog: true,
    viewer: { userId: state.viewerUserId, seesAll: false },
  }),
}));
vi.mock("@/lib/exercises", () => ({
  listExercises: (f: unknown) => listExercises(f),
  loadFilterFacets: async () => ({ muscleGroups: [], equipment: [], difficulties: [], conditions: [] }),
  listAllTags: async () => [],
  canCreateOwnExercises: async () => true,
  getExercise: async () => state.ex,
  createExercise: async () => ({ ok: true }),
  ensureTag: async () => ({}),
}));
vi.mock("@/lib/exercise-media-internal", () => ({ youtubeId: () => null, signExerciseMedia: async () => null }));

import { renderToStaticMarkup } from "react-dom/server";
import { ConfirmProvider } from "@/components/ui/confirm-dialog";
import { ToastProvider } from "@/components/ui/toast";
import { BibliotecaClient } from "@/components/biblioteca/biblioteca-client";
import {
  EXERCISE_PRIVATE_ORPHAN_AUTHOR,
  bibliotecaFiltersFrom,
  bibliotecaSearch,
  exerciseOwnershipChips,
  type ExerciseOwnershipInput,
} from "@/components/biblioteca/exercise-audience-chips";
import { EXERCISE_AUDIENCE_COPY } from "@/lib/exercise-audience";
import { PLAN_TEMPLATE_PRIVATE_ORPHAN_AUTHOR } from "@/lib/plan-templates-types";
import type { ExerciseRow } from "@/lib/exercises-types";
import BibliotecaPage from "@/app/(app)/biblioteca/page";
import TerapiaManualPage from "@/app/(app)/terapia-manual/page";
import DetailPage from "@/app/(app)/biblioteca/[slug]/page";

const ex = (over: Partial<ExerciseRow> & { id: string }): ExerciseRow => ({
  slug: over.id,
  name: `Ejercicio ${over.id}`,
  description: null,
  difficulty: 2,
  defaultSets: 3,
  defaultReps: 12,
  durationSeconds: null,
  equipment: null,
  muscleGroups: "Cuádriceps",
  cues: null,
  instructions: null,
  videoUrl: null,
  kind: "EXERCISE",
  isPrivate: false,
  isBasic: false,
  isFavourite: false,
  conditionsCount: 0,
  conditions: [],
  imageCount: 0,
  defaultWeightGrams: null,
  defaultRestSeconds: null,
  audience: "TENANT",
  isMine: false,
  authorName: null,
  ...over,
});

const CAPS = { plan: "CONSULTORIO", canFavourite: true, hasFullCatalog: true, canCreateOwn: true, canAuthor: true };

const renderList = (over: Partial<React.ComponentProps<typeof BibliotecaClient>> = {}) =>
  renderToStaticMarkup(
    <ToastProvider>
      <ConfirmProvider>
        <BibliotecaClient
          items={[]}
          facets={{ muscleGroups: [], equipment: [], difficulties: [], conditions: [] }}
          active={{}}
          tags={[]}
          capabilities={CAPS}
          {...over}
        />
      </ConfirmProvider>
    </ToastProvider>
  );

/** Los chips (texto) de la tarjeta de un ejercicio, en orden. */
function cardChips(html: string, name: string): string[] {
  const cards = html.split('data-testid="exercise-card"').slice(1);
  const card = cards.find((c) => c.includes(`>${name}</button>`));
  if (!card) throw new Error(`sin tarjeta para ${name}`);
  return [...card.matchAll(/<span class="k-tag[^"]*"[^>]*>([^<]*)<\/span>/g)].map((m) => m[1]);
}

/** El `<button>` de una píldora de «Acceso rápido» por su texto (con sus atributos). */
function pill(html: string, label: string): string | null {
  const m = html.match(new RegExp(`<button type="button"[^>]*>${label}</button>`));
  return m ? m[0] : null;
}

beforeEach(() => {
  state.viewerUserId = "u-pro";
  state.ex = null;
  listExercises.mockClear();
});

describe("[CF6-EJP-U2-1] chips de la tarjeta (C-EJP13)", () => {
  it("pura: base + audiencia; el huérfano usa el mismo texto que las plantillas", () => {
    const base: ExerciseOwnershipInput = { isPrivate: true, isMine: false, audience: "TENANT", authorName: null };
    const labels = (o: Partial<ExerciseOwnershipInput>) => exerciseOwnershipChips({ ...base, ...o }).map((c) => c.label);
    expect(labels({ isPrivate: false })).toEqual(["Catálogo"]);
    expect(labels({ isMine: true })).toEqual(["Mío"]);
    expect(labels({})).toEqual(["Del consultorio"]);
    expect(labels({ isMine: true, audience: "AUTHOR" })).toEqual(["Mío", "Solo yo"]);
    // CF6d · ZB-4 (18-nov): el «Solo yo» ajeno lleva un solo chip, sin «privado» (`[CF6D-UIX1]`).
    expect(labels({ audience: "AUTHOR", authorName: "Ana Pérez" })).toEqual(["Creado por Ana Pérez"]);
    expect(labels({ audience: "AUTHOR", authorName: null })).toEqual(["Creado por alguien que ya no está"]);
    expect(EXERCISE_PRIVATE_ORPHAN_AUTHOR).toBe(PLAN_TEMPLATE_PRIVATE_ORPHAN_AUTHOR);
    // Un global nunca lleva audiencia, aunque la fila viniera rara.
    expect(labels({ isPrivate: false, audience: "AUTHOR", isMine: true })).toEqual(["Catálogo"]);
  });

  it("render: cada tarjeta con sus chips; ya no hay «Mío» para lo ajeno", () => {
    const html = renderList({
      items: [
        ex({ id: "g" }),
        ex({ id: "m", isPrivate: true, isMine: true }),
        ex({ id: "s", isPrivate: true, isMine: true, audience: "AUTHOR" }),
        ex({ id: "c", isPrivate: true }),
        ex({ id: "p", isPrivate: true, audience: "AUTHOR", authorName: "Ana Pérez" }),
        ex({ id: "k", kind: "MANUAL_THERAPY", isPrivate: true, audience: "AUTHOR", authorName: null }),
      ],
    });
    expect(cardChips(html, "Ejercicio g")).toContain("Catálogo");
    expect(cardChips(html, "Ejercicio m")).toEqual(["Nivel 2", "Mío"]);
    expect(cardChips(html, "Ejercicio s")).toEqual(["Nivel 2", "Mío", "Solo yo"]);
    expect(cardChips(html, "Ejercicio c")).toEqual(["Nivel 2", "Del consultorio"]);
    expect(cardChips(html, "Ejercicio p")).toEqual(["Nivel 2", "Creado por Ana Pérez"]);
    // D-CF6-A18: maniobras propias igual.
    expect(cardChips(html, "Ejercicio k")).toEqual(["Nivel 2", "Maniobra", "Creado por alguien que ya no está"]);
    // Los chips de la tarjeta envuelven (390 px): un «Creado por <nombre largo>» no empuja la tarjeta.
    expect(html).toMatch(/flex-wrap:wrap;justify-content:flex-end/);
  });
});

describe("[CF6-EJP-U2-2] píldoras «Mis ejercicios» y «Del consultorio» (D-CF6-A19)", () => {
  it("«Mis ejercicios» sigue a mineOnly y «Del consultorio» a privateOnly, cada una por su lado", () => {
    const mine = renderList({ active: { mineOnly: true } });
    expect(pill(mine, "Mis ejercicios")).toContain('aria-pressed="true"');
    expect(pill(mine, "Del consultorio")).toContain('aria-pressed="false"');
    expect(mine).toContain("Filtros (1)");
    const clinic = renderList({ active: { privateOnly: true } });
    expect(pill(clinic, "Mis ejercicios")).toContain('aria-pressed="false"');
    expect(pill(clinic, "Del consultorio")).toContain('aria-pressed="true"');
  });

  it("maniobras: «Mis maniobras» + «Del consultorio» (D-CF6-A18)", () => {
    const html = renderList({ mode: "manual-therapy", active: { mineOnly: true } });
    expect(pill(html, "Mis maniobras")).toContain('aria-pressed="true"');
    expect(pill(html, "Del consultorio")).not.toBeNull();
    expect(html).not.toContain(">Mis ejercicios<");
  });

  it("sin poder ser autor (Secretaria) no se ofrece «Mis …»; «Del consultorio» sí", () => {
    const html = renderList({ capabilities: { ...CAPS, canCreateOwn: false, canAuthor: false } });
    expect(html).not.toContain(">Mis ejercicios<");
    expect(pill(html, "Del consultorio")).not.toBeNull();
  });

  it("URL: ?mine=1 y ?priv=1 de ida y vuelta", () => {
    expect(bibliotecaSearch({ mineOnly: true })).toBe("mine=1");
    expect(bibliotecaSearch({ privateOnly: true, mineOnly: true, q: "puente" })).toBe("q=puente&mine=1&priv=1");
    expect(bibliotecaSearch({ mineOnly: false, privateOnly: false })).toBe("");
    expect(bibliotecaFiltersFrom({ mine: "1" })).toMatchObject({ mineOnly: true, privateOnly: false });
    expect(bibliotecaFiltersFrom({ priv: "1", mine: "0" })).toMatchObject({ mineOnly: false, privateOnly: true });
  });
});

describe("[CF6-EJP-U2-3] las páginas pasan mineOnly y canAuthor", () => {
  type ClientProps = React.ComponentProps<typeof BibliotecaClient>;

  it("/biblioteca: ?mine=1 llega a listExercises y al cliente; canAuthor = viewer con usuario", async () => {
    const el = (await BibliotecaPage({ searchParams: { mine: "1" } })) as React.ReactElement<ClientProps>;
    expect(listExercises).toHaveBeenCalledWith(expect.objectContaining({ mineOnly: true, privateOnly: false }));
    expect(el.props.active).toMatchObject({ mineOnly: true });
    expect(el.props.capabilities.canAuthor).toBe(true);
  });

  it("/terapia-manual: igual, con kind MANUAL_THERAPY; sin usuario en el viewer, canAuthor false", async () => {
    state.viewerUserId = null;
    const el = (await TerapiaManualPage({ searchParams: { mine: "1", priv: "1" } })) as React.ReactElement<ClientProps>;
    expect(listExercises).toHaveBeenCalledWith(
      expect.objectContaining({ mineOnly: true, privateOnly: true, kind: "MANUAL_THERAPY" })
    );
    expect(el.props.mode).toBe("manual-therapy");
    expect(el.props.capabilities.canAuthor).toBe(false);
  });
});

function ownExercise(over: Record<string, unknown> = {}) {
  return {
    id: "ex1",
    slug: "puente-gluteo",
    name: "Puente de glúteo",
    description: "Boca arriba.",
    difficulty: 2,
    defaultSets: 3,
    defaultReps: 12,
    durationSeconds: null,
    equipment: null,
    muscleGroups: "Glúteo",
    cues: null,
    instructions: null,
    videoUrl: null,
    defaultWeightGrams: null,
    defaultRestSeconds: null,
    kind: "EXERCISE",
    tenantId: "t1",
    updatedAt: new Date("2026-11-13T10:00:00Z"),
    conditions: [],
    tags: [],
    media: [],
    article: null,
    isPrivate: true,
    canEdit: false,
    version: "2026-11-13T10:00:00.000Z",
    images: [],
    editorImages: [],
    audience: "TENANT",
    isMine: false,
    authorName: null,
    readOnlyReason: EXERCISE_AUDIENCE_COPY.notAuthor,
    ...over,
  };
}

async function renderDetail(e: unknown) {
  state.ex = e;
  const el = await DetailPage({ params: { slug: "puente-gluteo" }, searchParams: {} });
  return renderToStaticMarkup(el as React.ReactElement);
}

describe("[CF6-EJP-U2-4] detalle sin canEdit: motivo y sin «Editar» ni «Archivar»", () => {
  it("notAuthor (el autor administra): el copy literal, sin acciones de edición", async () => {
    const html = await renderDetail(ownExercise());
    expect(html).toContain('role="note"');
    expect(html).toContain(EXERCISE_AUDIENCE_COPY.notAuthor);
    expect(html).not.toContain("Editar ejercicio");
    expect(html).not.toContain("Archivar");
    expect(html).not.toContain("Agregar fotos");
  });

  it("clinicOwned (el autor ya no está), también en una maniobra", async () => {
    const html = await renderDetail(
      ownExercise({ kind: "MANUAL_THERAPY", readOnlyReason: EXERCISE_AUDIENCE_COPY.clinicOwned })
    );
    expect(html).toContain(EXERCISE_AUDIENCE_COPY.clinicOwned);
    expect(html).not.toContain("Editar maniobra");
    expect(html).not.toContain("Editar ejercicio");
  });

  it("sin motivo (rol, módulo o solo lectura) no inventa uno", async () => {
    const html = await renderDetail(ownExercise({ readOnlyReason: null }));
    expect(html).not.toContain('role="note"');
    expect(html).not.toContain("Editar ejercicio");
  });
});

describe("[CF6-EJP-U2-5] detalle: chips como la tarjeta; con canEdit no hay motivo", () => {
  it("privado ajeno (Titular): un solo «Creado por Ana Pérez» (CF6d · ZB-4); ya no dice «Propio»", async () => {
    const html = await renderDetail(ownExercise({ audience: "AUTHOR", authorName: "Ana Pérez" }));
    expect(html).toContain(">Creado por Ana Pérez<");
    expect(html).not.toContain(">Del consultorio<");
    expect(html).not.toContain("Privado de");
    expect(html).not.toContain(">Propio<");
  });

  it("mío y «Solo yo» con canEdit: «Mío» + «Solo yo», «Editar ejercicio» y sin motivo aunque viniera uno", async () => {
    const html = await renderDetail(
      ownExercise({ canEdit: true, isMine: true, audience: "AUTHOR", readOnlyReason: EXERCISE_AUDIENCE_COPY.notAuthor })
    );
    expect(html).toContain(">Mío<");
    expect(html).toContain(">Solo yo<");
    expect(html).toContain("Editar ejercicio");
    expect(html).not.toContain('role="note"');
  });

  it("global: «Catálogo» y nada de motivo", async () => {
    const html = await renderDetail(
      ownExercise({ isPrivate: false, tenantId: null, readOnlyReason: null })
    );
    expect(html).toContain(">Catálogo<");
    expect(html).not.toContain('role="note"');
  });
});
