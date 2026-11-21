/**
 * [ARC-U1..4] BC4 W3 · ARC-U-CFG · pestaña «Archivados» de Configuración (render, sin DOM: `renderToStaticMarkup`).
 * IDs de §F de `wip-20/bc-design-arc.md` («[ARC-U1-8] render: panel por permisos, chips, «Cargar más», fila bloqueada
 * con motivo, copy del drawer, Ajustes del portal»): los 4 primeros son de esta pantalla; el drawer y el portal son de
 * ARC-U-AG y ARC-U-PORT.
 *
 *   [ARC-U1] panel por permisos: la pestaña existe con `access.archives` (= `canSeeArchives`, C-ARC3) y no sin él;
 *            Facturación (sin ningún tipo) no la ve; entrar por `?tab=archivados` sin permiso cae en otra pestaña.
 *            El panel es un chunk diferido que NO lee nada en el render del server (+0 sentencias): pinta «Cargando» y
 *            no llama a ninguna action hasta montar.
 *   [ARC-U2] chips: un chip por tipo con count > 0, con contador, el elegido `aria-pressed`; sin nada, «No hay nada
 *            archivado.»; el link de pacientes archivados cuando el server lo manda.
 *   [ARC-U3] «Cargar más» solo con `nextCursor`; con busy dice «Cargando…».
 *   [ARC-U4] fila: título, subtítulo, «Archivado el 10/11 por Ana» y [Restaurar]; bloqueada → el motivo en lugar del
 *            botón; el error de un choque (C-ARC5) debajo de SU fila; soporte y modo lectura sin [Restaurar].
 *
 * Componentes REALES (`ConfiguracionClient`, `ArchivadosPanel`, `ArchivadosView`). Se mockean `next/dynamic` (resuelto
 * en `beforeAll`), el router y las actions de `lib/archive.ts` (red), que cuentan llamadas.
 */
import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const { dynamicLoads, calls } = vi.hoisted(() => ({
  dynamicLoads: [] as Promise<unknown>[],
  calls: { summary: 0, list: 0, restore: 0 },
}));
vi.mock("next/dynamic", () => ({
  default: (loader: () => Promise<React.ComponentType<Record<string, unknown>>>) => {
    let Loaded: React.ComponentType<Record<string, unknown>> | null = null;
    dynamicLoads.push(loader().then((C) => (Loaded = C)));
    return function DynamicMock(props: Record<string, unknown>) {
      return Loaded ? <Loaded {...props} /> : null;
    };
  },
}));
beforeAll(async () => {
  let n = -1;
  while (n !== dynamicLoads.length) {
    n = dynamicLoads.length;
    await Promise.all(dynamicLoads);
  }
});
vi.mock("next/navigation", () => ({
  usePathname: () => "/configuracion",
  useSearchParams: () => new URLSearchParams(""),
  useRouter: () => ({ refresh: () => {}, push: () => {} }),
}));
vi.mock("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {}, unstable_cache: (f: unknown) => f }));
vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  return { ...actual, default: actual, cache: <T,>(fn: T) => fn };
});
vi.mock("@/lib/archive", () => ({
  getArchivedSummary: async () => {
    calls.summary++;
    return { ok: true, data: { kinds: [], patientsHref: null } };
  },
  listArchived: async () => {
    calls.list++;
    return { ok: true, data: { rows: [], nextCursor: null } };
  },
  restoreArchived: async () => {
    calls.restore++;
    return { ok: true, data: {} };
  },
}));
vi.mock("@/lib/support-threads", () => ({
  listSupportThreads: async () => ({ ok: true, data: [] }),
  getSupportThread: async () => ({ ok: false, error: "x" }),
  createSupportThread: async () => ({ ok: false, error: "x" }),
  replySupportThread: async () => ({ ok: false, error: "x" }),
  markSupportThreadRead: async () => ({ ok: true, data: undefined }),
}));
vi.mock("@/lib/support-session-tenant", () => ({ endSupportAccessForTenant: async () => ({ ok: true, data: undefined }) }));

import { ConfiguracionClient } from "@/components/configuracion/configuracion-client";
import { ArchivadosPanel, ArchivadosView } from "@/components/configuracion/panels/archivados-panel";
import { ARCHIVADOS_COPY, EMPTY_ARCHIVADOS_LIST, type ArchivadosList } from "@/components/configuracion/panels/archivados-logic";
import { visibleConfigTabs, type ConfigTabAccess } from "@/components/configuracion/controls";
import { TenantModulesProvider } from "@/components/layout/tenant-modules-context";
import { TweaksProvider } from "@/components/layout/tweaks-context";
import { ConfirmProvider } from "@/components/ui/confirm-dialog";
import { ToastProvider } from "@/components/ui/toast";
import { modulesFor } from "@/lib/tenant-modules";
import { archiveAccessOf, canSeeArchives, ownExerciseBlockedReason } from "@/lib/archive-logic";
import { capabilitiesForMember } from "@/lib/capabilities";
import { ARCHIVE_COPY, ARCHIVE_KIND_LABEL, type ArchivedRow, type ArchivedSummary } from "@/lib/archive-types";
import type { Role } from "@prisma/client";
import { activeConfigTab, configNavLabels } from "../../helpers/config-nav-html";

const ENT = { vertical: "KINESIOLOGY", plan: "CLINICA", publicBookingEnabled: true, moduleGrants: [], moduleRevokes: [] } as const;
const KINE = Array.from(modulesFor(ENT));
const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ");
// GA C7 SET-1 (C-SET5): la barra es `ConfigNav` (sin `role="tab"`); se lee con `data-config-tab` / `aria-current`.
const tabsOf = configNavLabels;
const NOW = new Date("2026-11-14T12:00:00.000Z");

function wrap(node: React.ReactNode) {
  return renderToStaticMarkup(
    <ToastProvider>
      <ConfirmProvider>
        <TenantModulesProvider modules={KINE} vertical="KINESIOLOGY">
          <TweaksProvider>{node}</TweaksProvider>
        </TenantModulesProvider>
      </ConfirmProvider>
    </ToastProvider>
  );
}

function page(o: { role: Role; access: Omit<ConfigTabAccess, "canExport">; tab?: string; readOnly?: boolean; support?: boolean }) {
  return wrap(
    <ConfiguracionClient
      role={o.role}
      access={o.access}
      modules={KINE}
      tenant={null}
      insurers={[]}
      services={[]}
      team={[]}
      pending={[]}
      practitioners={[]}
      customConditions={[]}
      locations={[]}
      rooms={[]}
      scheduleSummary={[]}
      planUsage={null}
      supportSessions={[]}
      initialTab={o.tab ?? "archivados"}
      readOnly={o.readOnly}
      support={o.support}
    />
  );
}

/** Lo que la página manda en `access.archives` para un miembro de ese rol (sin agenda propia salvo `practitionerId`). */
function archivesFor(role: Role, practitionerId: string | null) {
  const membership = {
    role,
    clinical: role === "OWNER" || role === "PRACTITIONER",
    grantSettings: false,
    grantBilling: false,
    grantCoOwner: false,
  };
  const caps = capabilitiesForMember(membership);
  return canSeeArchives(archiveAccessOf({ practitionerId, support: false, entitlements: ENT, membership }, caps));
}

const row = (id: string, over: Partial<ArchivedRow> = {}): ArchivedRow => ({
  kind: "service",
  id,
  title: `Servicio ${id}`,
  subtitle: null,
  archivedAt: "2026-11-10T15:00:00.000Z",
  archivedByName: "Ana",
  canRestore: true,
  blockedReason: null,
  ...over,
});

const SUMMARY: ArchivedSummary = {
  kinds: [
    { kind: "booking", count: 0 },
    { kind: "service", count: 3 },
    { kind: "scheduleException", count: 1 },
  ],
  patientsHref: "/pacientes?filter=archived",
};

function view(o: {
  summary?: ArchivedSummary | null;
  loadError?: string | null;
  kind?: ArchivedRow["kind"] | null;
  list?: ArchivadosList;
  listError?: string | null;
  loadingMore?: boolean;
  rowErrors?: Record<string, string>;
  canWrite?: boolean;
  readOnly?: boolean;
  support?: boolean;
  restoring?: string | null;
}) {
  return renderToStaticMarkup(
    <ArchivadosView
      summary={o.summary === undefined ? SUMMARY : o.summary}
      loadError={o.loadError ?? null}
      kind={o.kind === undefined ? "service" : o.kind}
      list={o.list ?? EMPTY_ARCHIVADOS_LIST}
      listError={o.listError ?? null}
      loadingMore={!!o.loadingMore}
      rowErrors={o.rowErrors ?? {}}
      canWrite={o.canWrite ?? true}
      readOnly={!!o.readOnly}
      support={!!o.support}
      isRestoring={(r) => o.restoring === r.id}
      restoreBusy={!!o.restoring}
      onRetry={() => {}}
      onSelect={() => {}}
      onLoadMore={() => {}}
      onRestore={() => {}}
      now={NOW}
    />
  );
}

beforeEach(() => {
  calls.summary = 0;
  calls.list = 0;
  calls.restore = 0;
});

describe("[ARC-U1] pestaña «Archivados» por permisos", () => {
  it("[ARC-U1] con `access.archives` está antes de «Soporte»; sin él, no (ni por `?tab=archivados`)", () => {
    const withIt = page({ role: "OWNER", access: { tenantAdmin: true, billing: true, team: true, sensitive: true, archives: true } });
    const tabs = tabsOf(withIt);
    expect(tabs).toContain("Archivados");
    // GA C7 SET-1 (§2.2): «Archivados» abre la sección Datos (antes de «Respaldo y exportación») y Ayuda va al pie.
    expect(tabs.indexOf("Archivados")).toBeLessThan(tabs.indexOf("Mensajes con soporte"));
    expect(activeConfigTab(withIt)).toBe("archivados");

    const without = page({ role: "OWNER", access: { tenantAdmin: true, billing: true, team: true, sensitive: true } });
    expect(tabsOf(without)).not.toContain("Archivados");
    expect(activeConfigTab(without)).not.toBe("archivados");
    expect(text(without)).not.toContain(ARCHIVADOS_COPY.lead);
  });

  it("[ARC-U1] la matriz de la página: Titular, Secretaria y Profesional la ven; Facturación no (ARC-K-H4)", () => {
    expect(archivesFor("OWNER", null)).toBe(true);
    expect(archivesFor("ASSISTANT", null)).toBe(true);
    expect(archivesFor("PRACTITIONER", "pr_1")).toBe(true);
    expect(archivesFor("BILLING", null)).toBe(false);
    // `visibleConfigTabs` es la misma regla que la barra.
    const NONE = { tenantAdmin: false, billing: false, team: false, canExport: false };
    expect(visibleConfigTabs({ ...NONE, archives: true }, KINE)).toEqual(["archivados", "soporte"]);
    expect(visibleConfigTabs(NONE, KINE)).toEqual(["soporte"]);
  });

  it("[ARC-U1] +0 sentencias en el render: el panel pinta «Cargando» y no llama a ninguna action en el server", () => {
    const html = page({ role: "OWNER", access: { tenantAdmin: true, billing: true, team: true, sensitive: true, archives: true } });
    expect(text(html)).toContain(ARCHIVADOS_COPY.loading);
    expect(html).toContain('aria-busy="true"');
    expect(calls).toEqual({ summary: 0, list: 0, restore: 0 });
    // Solo (fuera de la página) también: el resumen se pide al montar, nunca en el render.
    wrap(<ArchivadosPanel />);
    expect(calls).toEqual({ summary: 0, list: 0, restore: 0 });
  });

  it("[ARC-U1] chunk diferido: `configuracion-client` solo lo trae por `import()` (nada estático, nada del loader)", () => {
    const src = readFileSync(join(__dirname, "../../../components/configuracion/configuracion-client.tsx"), "utf8");
    expect(src).not.toMatch(/^import[^;]*archivados-panel/m);
    expect(src).not.toMatch(/^import[^;]*@\/lib\/archive/m);
    expect(src).toMatch(/dynamic\(\(\) => import\("\.\/panels\/archivados-panel"\)/);
    expect(src).toMatch(/archivados: \(\) => import\("\.\/panels\/archivados-panel"\)/);
  });

  it("[ARC-U1] soporte y modo lectura: el aviso y ninguna fila con [Restaurar]", () => {
    const list = { rows: [row("a")], nextCursor: null, loaded: true };
    const sup = view({ list, canWrite: false, support: true });
    expect(text(sup)).toContain(ARCHIVADOS_COPY.support);
    expect(text(sup)).not.toContain(`>${ARCHIVE_COPY.restoreAction}<`);
    expect(sup).not.toContain(`>${ARCHIVE_COPY.restoreAction}</button>`);
    const ro = view({ list, canWrite: false, readOnly: true });
    expect(text(ro)).toContain(ARCHIVADOS_COPY.readOnly);
    expect(ro).not.toContain(`>${ARCHIVE_COPY.restoreAction}</button>`);
  });
});

describe("[ARC-U2] chips y vacío", () => {
  it("[ARC-U2] un chip por tipo con count > 0, con su contador, el elegido aria-pressed; link de pacientes", () => {
    const html = view({});
    const chips = Array.from(html.matchAll(/<button[^>]*aria-pressed="(true|false)"[^>]*>([^<]+)<span[^>]*>(\d+)<\/span>/g), (m) => [
      m[2],
      m[3],
      m[1],
    ]);
    expect(chips).toEqual([
      [ARCHIVE_KIND_LABEL.service, "3", "true"],
      [ARCHIVE_KIND_LABEL.scheduleException, "1", "false"],
    ]);
    expect(text(html)).not.toContain(ARCHIVE_KIND_LABEL.booking);
    expect(html).toContain('href="/pacientes?filter=archived"');
    expect(text(html)).toContain(ARCHIVE_COPY.patientsLink);
    // §G-10: el aviso de que los archivos ajenos no se ven.
    expect(text(html)).toContain(ARCHIVE_COPY.filesNote);
  });

  it("[ARC-U2] sin nada archivado: «No hay nada archivado.», sin lista; sin módulo de pacientes, sin link", () => {
    const html = view({ summary: { kinds: [{ kind: "service", count: 0 }], patientsHref: null }, kind: null });
    expect(text(html)).toContain(ARCHIVE_COPY.empty);
    expect(html).not.toContain("aria-pressed");
    expect(html).not.toContain("/pacientes?filter=archived");
  });

  it("[ARC-U2] error al abrir: el copy con role=alert y [Reintentar]", () => {
    const html = view({ summary: null, loadError: ARCHIVADOS_COPY.loadFailed });
    expect(html).toMatch(new RegExp(`role="alert"[^>]*>${ARCHIVADOS_COPY.loadFailed}<`));
    expect(text(html)).toContain(ARCHIVADOS_COPY.retry);
  });
});

describe("[ARC-U3] «Cargar más»", () => {
  it("[ARC-U3] solo con nextCursor; con busy dice «Cargando…»", () => {
    const more = view({ list: { rows: [row("a")], nextCursor: "c1", loaded: true } });
    expect(more).toMatch(new RegExp(`<button[^>]*>${ARCHIVE_COPY.loadMore}</button>`));
    const last = view({ list: { rows: [row("a")], nextCursor: null, loaded: true } });
    expect(text(last)).not.toContain(ARCHIVE_COPY.loadMore);
    const busy = view({ list: { rows: [row("a")], nextCursor: "c1", loaded: true }, loadingMore: true });
    expect(busy).toMatch(new RegExp(`<button[^>]*aria-busy="true"[^>]*>${ARCHIVADOS_COPY.loadingMore}</button>`));
    // Primera página en camino: «Cargando…» sin filas ni «Cargar más».
    const first = view({ list: EMPTY_ARCHIVADOS_LIST });
    expect(text(first)).toContain(ARCHIVADOS_COPY.loadingList);
    expect(text(first)).not.toContain(ARCHIVE_COPY.loadMore);
    // El tipo quedó sin filas (restauraron todo): lo dice.
    expect(text(view({ list: { rows: [], nextCursor: null, loaded: true } }))).toContain(ARCHIVADOS_COPY.emptyKind);
  });
});

describe("[ARC-U4] filas", () => {
  it("[ARC-U4] título, subtítulo, «Archivado el 10/11 por Ana» y [Restaurar]; bloqueada → el motivo, sin botón", () => {
    const html = view({
      kind: "scheduleException",
      list: {
        rows: [
          row("a", { kind: "scheduleException", title: "Lunes 17/11", subtitle: "Todo el día" }),
          row("b", {
            kind: "scheduleException",
            title: "Viernes 07/11",
            archivedByName: null,
            canRestore: false,
            blockedReason: ARCHIVE_COPY.expired,
          }),
        ],
        nextCursor: null,
        loaded: true,
      },
    });
    const items = html.split("<li").slice(1);
    expect(items).toHaveLength(2);
    expect(text(items[0])).toContain("Lunes 17/11");
    expect(text(items[0])).toContain("Todo el día");
    expect(text(items[0])).toContain("Archivado el 10/11 por Ana");
    expect(items[0]).toContain(`>${ARCHIVE_COPY.restoreAction}</button>`);
    expect(text(items[1])).toContain("Archivado el 10/11");
    expect(text(items[1])).not.toContain(" por ");
    expect(text(items[1])).toContain(ARCHIVE_COPY.expired);
    expect(items[1]).not.toContain("<button");
  });

  it("[CF6-INT3-ARC1] ejercicio ajeno (C-EJP9): `blockedReason` del server tal cual, sin [Restaurar] aunque pueda escribir", () => {
    // El server arma el motivo con `ownExerciseBlockedReason` (`lib/archive-logic.ts`); la pestaña no replica el permiso
    // ni reescribe el copy: con `canRestore: false` pinta ESE texto en lugar del botón, también para el Titular.
    const blockedReason = ownExerciseBlockedReason("Lucía Pérez");
    expect(blockedReason).toBe("Lo restaura quien lo creó (Lucía Pérez).");
    const html = view({
      summary: { kinds: [{ kind: "ownExercise", count: 2 }], patientsHref: null },
      kind: "ownExercise",
      canWrite: true,
      list: {
        rows: [
          row("mine", { kind: "ownExercise", title: "Puente de glúteo" }),
          row("theirs", { kind: "ownExercise", title: "Plancha lateral", canRestore: false, blockedReason }),
        ],
        nextCursor: null,
        loaded: true,
      },
    });
    const [mine, theirs] = html.split("<li").slice(1);
    expect(mine).toContain(`>${ARCHIVE_COPY.restoreAction}</button>`);
    expect(text(theirs)).toContain("Lo restaura quien lo creó (Lucía Pérez).");
    expect(theirs).not.toContain("<button");
    expect(text(theirs)).not.toContain(ARCHIVE_COPY.restoreAction);
  });

  it("[ARC-U4] el choque de C-ARC5 va debajo de SU fila (role=alert); restaurando: «Restaurando…» y el resto quieto", () => {
    const list = { rows: [row("a", { kind: "insurer" }), row("b", { kind: "insurer" })], nextCursor: null, loaded: true };
    const html = view({ kind: "insurer", list, rowErrors: { "restore:insurer:b": ARCHIVE_COPY.conflictInsurerName } });
    const items = html.split("<li").slice(1);
    expect(items[0]).not.toContain('role="alert"');
    expect(items[1]).toMatch(new RegExp(`role="alert"[^>]*>${ARCHIVE_COPY.conflictInsurerName}<`));

    const busy = view({ kind: "insurer", list, restoring: "a" });
    const [a, b] = busy.split("<li").slice(1);
    expect(a).toMatch(new RegExp(`aria-busy="true"[^>]*>${ARCHIVADOS_COPY.restoring}</button>`));
    // El gate de useSaveAction es único: mientras uno restaura, los otros [Restaurar] esperan deshabilitados.
    expect(b).toMatch(/<button[^>]*disabled=""[^>]*>Restaurar<\/button>/);
  });
});
