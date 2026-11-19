import { describe, it, expect } from "vitest";
import baseline from "./ga-load-ratchets.baseline.json";
import {
  LOAD_KINDS,
  actionWithoutBusyOffenders,
  downloadWithoutBusyOffenders,
  formatLoadOffenders,
  loadLoadScanFiles,
  loadOffendersByKind,
  maskComments,
  nativeGetFormOffenders,
  navAfterSaveOffenders,
  pageWithoutLoadingOffenders,
  rawRouterNavOffenders,
  serverFormWithoutPendingOffenders,
  type LoadKind,
  type ScanFile,
} from "@/tests/helpers/load-scan";

/**
 * [GA-LOAD-RT1..7] Ratchets del estado de carga (GA §38, relevamiento LOAD-0 §4.7). Los números solo bajan, como los de
 * CF5 (`cf5-save-ratchets`):
 * - subió → falla con la lista de casos nuevos: un botón que trabaja sin `busy`, un `router.push` crudo, una navegación
 *   después de guardar, un form con server action sin pending, un form GET nativo, una descarga sin señal o una página
 *   sin esqueleto con forma. Se usa la primitiva (`Button busy`, `useNavigate`, `navigateTo`, `SubmitButton`, `NavForm`,
 *   `DownloadButton`, `loading.tsx`) o, si el caso es un falso positivo, `// load-ok: <motivo>`;
 * - bajó → pasa e imprime el conteo para regrabar el baseline (lo regraba el integrador de la ola, no cada sesión, para
 *   que dos sesiones en paralelo no se pisen el JSON). Cada sesión de adopción deja SUS archivos en cero con
 *   `loadOffenders(loadScanFiles([...]))` en su propio test.
 */
const f = (rel: string, text: string): ScanFile => ({ rel, text });
const at = (list: { rel: string; line: number }[]) => list.map((o) => `${o.rel}:${o.line}`);

describe("[GA-LOAD-RT0] utilidades", () => {
  it("maskComments borra comentarios conservando largo y líneas; no toca strings ni `://`", () => {
    const src = [`const a = "x // y"; // router.push("/a")`, `/* router.push("/b")`, `*/ go("https://k.ar");`].join("\n");
    const out = maskComments(src);
    expect(out.length).toBe(src.length);
    expect(out.split("\n")).toHaveLength(3);
    expect(out).toContain(`"x // y"`);
    expect(out).toContain(`"https://k.ar"`);
    expect(out).not.toContain("router.push");
  });
});

describe("[GA-LOAD-RT1] actionWithoutBusy: self-test", () => {
  it("cuenta cualquier variante y `<button>` crudo que trabaja deshabilitado por un flag en vuelo, sin busy", () => {
    const files = [
      // + secundario con handler local que escribe
      f("a.tsx", [`const onDisable = async () => { await disableMethod(); };`, `<Button variant="ghost" onClick={onDisable} disabled={busy}>Desactivar</Button>`].join("\n")),
      // + `<button>` crudo con `save.run` en el onClick, aunque no esté deshabilitado
      f("b.tsx", `<button type="button" onClick={() => save.run(() => markAll())}>Marcar todo</button>`),
      // + submit con aria-disabled por pending
      f("c.tsx", `<button type="submit" aria-disabled={save.busy || navigating}>Seguir</button>`),
      // + callback del padre (`p.onConfirm`)
      f("d.tsx", `<button type="button" onClick={p.onConfirm} disabled={p.busy}>Confirmar</button>`),
      // + «Cancelar el turno» con un handler que sí escribe (el vocabulario no alcanza para excluirlo)
      f("e.tsx", [`const confirmCancel = () => save.run("cancel", async () => { await cancelBooking(id); });`, `<button onClick={confirmCancel} disabled={save.busy}>Sí, cancelar el turno</button>`].join("\n")),
      // − con busy (Button), con aria-busy (crudo) o con `busy` booleano corto
      f("f.tsx", `<Button variant="ghost" onClick={go} disabled={pending} busy={pending} busyText="Enviando…">Enviar</Button>`),
      f("g.tsx", `<button onClick={() => save.run(x)} aria-busy={save.busy}>Ok</button>`),
      f("h.tsx", `<Button disabled={a || busy} busy>Ok</Button>`),
      // − acompañante: «Cancelar» que cierra mientras el otro guarda
      f("i.tsx", `<Button variant="ghost" onClick={onClose} disabled={save.busy}>Cancelar</Button>`),
      // − abre un diálogo (setter de estado): el diálogo tiene su propio botón con busy
      f("j.tsx", `<button type="button" disabled={pending} onClick={() => setDialog({ kind: "price" })}>Precio</button>`),
      // − «Descartar» local con confirm (no escribe)
      f("k.tsx", [`const discard = useCallback(async () => {`, `  const ok = await confirm({ title: "¿Descartar?" });`, `  if (ok) setValue(baseline);`, `}, []);`, `<Button variant="ghost" onClick={discard} disabled={pending}>Descartar</Button>`].join("\n")),
      // − deshabilitado por algo que no es «en vuelo»
      f("l.tsx", `<Button variant="ghost" onClick={() => save.run(x)} disabled={!dirty} busy={save.isBusy("x")}>Guardar</Button>`),
      f("m.tsx", `<button onClick={remove} disabled={!canEdit}>Quitar</button>`),
      // − `it.run()` de la barra del editor (formato local, no un hook de guardado)
      f("n.tsx", `<button aria-disabled={disabled} onClick={() => { it.run(); }}>B</button>`),
      // − .ts sin JSX
      f("o.ts", `<Button disabled={pending} onClick={() => save.run(x)}>x</Button>`),
      // − escape en la línea de arriba (JSX) y dentro del tag
      f("p.tsx", [`{/* load-ok: el texto ya dice «Ocultando…» y es un aviso que se va */}`, `<button onClick={() => save.run(x)} disabled={pending}>Más tarde</button>`].join("\n")),
      f("q.tsx", `<button\n  // load-ok: toggle optimista, la fila cambia al instante\n  onClick={() => save.run(x)}\n  disabled={pending}\n>Fijar</button>`),
    ];
    expect(at(actionWithoutBusyOffenders(files))).toEqual(["a.tsx:2", "b.tsx:1", "c.tsx:1", "d.tsx:1", "e.tsx:2"]);
  });

  it("[GA-LOAD-RT1] cuenta el botón SIN disabled con handler nombrado que escribe (revisor corrida 3, B2)", () => {
    const files = [
      f("lib/thing-actions.ts", [`"use server";`, `export async function archiveThing(id: string) {}`].join("\n")),
      f("lib/thing-util.ts", `export function buildUrl(id: string) { return "/x/" + id; }`),
      // + `save.run` en el handler nombrado, botón sin disabled
      f("r.tsx", [`const handleSave = async () => { await save.run(() => updateX(v)); };`, `<Button variant="ghost" onClick={handleSave}>Guardar</Button>`].join("\n")),
      // + action importada de un módulo "use server", llamada por una flecha
      f("s.tsx", [`import { archiveThing } from "@/lib/thing-actions";`, `const onArchive = async () => { await archiveThing(id); };`, `<button type="button" onClick={() => onArchive()}>Archivar</button>`].join("\n")),
      // + un nivel de indirección local (`handleClick` → `doSave` → `save.run`)
      f("v.tsx", [`const doSave = () => save.run(x);`, `const handleClick = () => { track(); doSave(); };`, `<button onClick={handleClick}>Listo</button>`].join("\n")),
      // − el handler nombrado no escribe (portapapeles + utilidad importada que no es action)
      f("t.tsx", [`import { buildUrl } from "@/lib/thing-util";`, `const onCopy = () => { navigator.clipboard.writeText(buildUrl(id)); };`, `<Button variant="ghost" onClick={onCopy}>Copiar</Button>`].join("\n")),
      // − escribe pero ya muestra busy
      f("u.tsx", [`const handleSave = () => save.run(x);`, `<Button variant="ghost" onClick={handleSave} busy={save.busy}>Guardar</Button>`].join("\n")),
      // − handler que no está en el archivo (prop del padre sin disabled: no se puede saber si escribe)
      f("w.tsx", `<Button variant="ghost" onClick={onPick}>Elegir</Button>`),
    ];
    expect(at(actionWithoutBusyOffenders(files))).toEqual(["r.tsx:2", "s.tsx:3", "v.tsx:3"]);
  });

  it("[GA-LOAD-RT1] `load-ok:` exime solo su línea o la inmediata de abajo, no la segunda", () => {
    const files = [
      f("x.tsx", [`{/* load-ok: aviso que se va solo */}`, `<span />`, `<button onClick={() => save.run(x)} disabled={pending}>Más tarde</button>`].join("\n")),
      f("y.tsx", [`{/* load-ok: aviso que se va solo */}`, `<button onClick={() => save.run(x)} disabled={pending}>Más tarde</button>`].join("\n")),
      f("z.tsx", `<button onClick={() => save.run(x)} disabled={pending}>Más tarde</button> {/* load-ok: misma línea */}`),
    ];
    expect(at(actionWithoutBusyOffenders(files))).toEqual(["x.tsx:3"]);
  });
});

describe("[GA-LOAD-RT2] rawRouterNav: self-test", () => {
  it("cuenta `router.push|replace` (también `this.router` / `appRouter`); no en comentarios, ni en `use-navigate`, ni con escape", () => {
    const files = [
      f("a.tsx", `const go = () => router.push("/agenda?date=" + d);`),
      f("b.ts", [`useEffect(() => {`, `  if (saved) router.replace(href, { scroll: false });`, `}, []);`].join("\n")),
      f("c.tsx", `onClick={() => appRouter.push(x)}`),
      f("d.tsx", [`/**`, ` * Al terminar: router.push("/dashboard").`, ` */`, `// router.replace(next)`].join("\n")),
      f("hooks/use-navigate.ts", `start(() => router.push(href));`),
      f("e.tsx", [`// load-ok: atajo de teclado, la ruta tiene loading.tsx propio`, `router.push(DESK_NEW_BOOKING_HREF);`].join("\n")),
      f("f.tsx", `router.refresh(); history.push(x); parts.push(y);`),
      // + destructurado de useRouter (con alias); no `items.push`, ni la declaración, ni otro destructurado
      f("g.tsx", [`const { push, replace: go, refresh } = useRouter();`, `push("/a");`, `items.push(1);`, `go(href);`, `refresh();`].join("\n")),
      f("h.tsx", [`const { push } = useStack();`, `push(1);`].join("\n")),
      // + el escape a DOS líneas no exime (solo la línea o la inmediata de arriba)
      f("i.tsx", [`// load-ok: motivo`, `const x = 1;`, `router.push("/b");`].join("\n")),
    ];
    expect(at(rawRouterNavOffenders(files))).toEqual(["a.tsx:1", "b.ts:2", "c.tsx:1", "g.tsx:2", "g.tsx:4", "i.tsx:3"]);
  });
});

describe("[GA-LOAD-RT3] navAfterSave: self-test", () => {
  it("cuenta la navegación que corre después de una escritura visible en su alcance", () => {
    const files = [
      // + `.then` después de `save.run` (con el `.run` en otra línea y un closure largo en el medio)
      f("a.tsx", [`void save`, `  .run(async () => {`, ...Array.from({ length: 40 }, (_, i) => `    step${i}();`), `  })`, `  .then((o) => {`, `    if (o.kind !== "ok") return;`, `    router.push("/pacientes/" + o.data.id);`, `  });`].join("\n")),
      // + adentro del cuerpo del run
      f("b.tsx", [`await save.run(async () => {`, `  const r = await discardImport(id);`, `  if (r.ok) router.push("/pacientes/importar");`, `});`].join("\n")),
      // + `await` de una action y después la navegación
      f("c.tsx", [`async function submit() {`, `  const r = await updateBilling(v);`, `  if (!r.ok) return;`, `  router.push(doneHref);`, `}`].join("\n")),
      // + runStepUp
      f("d.tsx", [`const res = await runStepUp(() => verify(code));`, `router.replace(next);`].join("\n")),
      // − la escritura está en un closure hermano (ya cerrado)
      f("e.tsx", [`start(async () => {`, `  await markRead(id);`, `});`, `if (row.link) {`, `  setOpen(false);`, `  router.push(row.link);`, `}`].join("\n")),
      // − después de un confirm (no es escritura)
      f("f.tsx", [`const go = async (href) => {`, `  if (!(await confirmDiscard())) return;`, `  router.push(href);`, `};`].join("\n")),
      // − navegación pura
      f("g.tsx", `const openDay = (d) => router.push("/agenda?date=" + d);`),
      // − escape
      f("h.tsx", [`const r = await save.run(x);`, `// load-ok: misma URL, solo repinta el lote`, `router.replace(batchHref(id), { scroll: false });`].join("\n")),
    ];
    expect(at(navAfterSaveOffenders(files))).toEqual(["a.tsx:46", "b.tsx:3", "c.tsx:4", "d.tsx:2"]);
  });
});

describe("[GA-LOAD-RT4] serverFormWithoutPending: self-test", () => {
  const authSubmit = f(
    "components/auth/auth-submit.tsx",
    [`"use client";`, `import { useFormStatus } from "react-dom";`, `export function AuthSubmit() { const { pending } = useFormStatus(); return null; }`].join("\n")
  );
  const actions = f("lib/portal-actions.ts", [`"use server";`, `export async function linkMe() {}`].join("\n"));
  const util = f("lib/portal-util.ts", `export function buildUrl() { return "/x"; }`);
  const read = (rel: string) => ({ "lib/portal-actions.ts": actions.text, "lib/portal-util.ts": util.text })[rel] ?? null;

  it("cuenta el form con server action sin un componente con useFormStatus; no los nativos ni los del cliente", () => {
    const files = [
      authSubmit,
      // + server component con action
      f("app/elegir/page.tsx", [`import { chooseTenantAction } from "./actions";`, `<form action={chooseTenantAction}>`, `  <Button type="submit">Entrar</Button>`, `</form>`].join("\n")),
      // + client component con action importada de un módulo "use server"
      f("components/x/link.tsx", [`"use client";`, `import { linkMe } from "@/lib/portal-actions";`, `<form action={linkMe}><button>Vincular</button></form>`].join("\n")),
      // − con AuthSubmit adentro
      f("app/login/page.tsx", [`<form action={signIn}>`, `  <AuthSubmit />`, `</form>`].join("\n")),
      // − nativo (method): lo cubre el script global
      f("app/salir/page.tsx", `<form action={signOutUrl(next)} method="post"><button>Cerrar sesión</button></form>`),
      // − texto / template = URL
      f("app/b/page.tsx", "<form action={`/api/x?next=${n}`}><button/></form>"),
      // − client con handler local (lo mira el ratchet 1) o importado de una utilidad
      f("components/x/edit.tsx", [`"use client";`, `const submit = (fd) => save.run(() => update(fd));`, `<form action={submit}><Button busy={save.busy}>Ok</Button></form>`].join("\n")),
      f("components/x/util.tsx", [`"use client";`, `import { buildUrl } from "@/lib/portal-util";`, `<form action={buildUrl}><button/></form>`].join("\n")),
      // − el archivo usa useFormStatus
      f("components/x/own.tsx", [`import { useFormStatus } from "react-dom";`, `<form action={doIt}><Inner/></form>`].join("\n")),
      // − escape
      f("app/c/page.tsx", [`{/* load-ok: el action redirige en < 100 ms y la página tiene loading.tsx */}`, `<form action={go}><button/></form>`].join("\n")),
    ];
    expect(at(serverFormWithoutPendingOffenders(files, { read }))).toEqual(["app/elegir/page.tsx:2", "components/x/link.tsx:3"]);
  });
});

describe("[GA-LOAD-RT5] nativeGetForm: self-test", () => {
  it("cuenta `method=get`, la action texto sin method y el form sin action ni onSubmit", () => {
    const files = [
      f("a.tsx", `<form method="get" action={LIST_PATH} role="search">`),
      f("b.tsx", `<form action="/pacientes" method="GET">`),
      f("c.tsx", `<form action="/profesionales">`),
      f("d.tsx", `<form className={s.filters}>`),
      // − POST nativo (cerrar sesión), server action, handler del cliente
      f("e.tsx", `<form action="/api/auth/sign-out" method="post">`),
      f("f.tsx", `<form action={submit} style={{ display: "grid" }}>`),
      f("g.tsx", `<form onSubmit={onSubmit} noValidate>`),
      // − escape dentro del tag
      f("h.tsx", `<form method="get" action="/x" /* load-ok: página pública sin JS */>`),
    ];
    expect(at(nativeGetFormOffenders(files))).toEqual(["a.tsx:1", "b.tsx:1", "c.tsx:1", "d.tsx:1"]);
  });
});

describe("[GA-LOAD-RT6] downloadWithoutBusy: self-test", () => {
  it("cuenta `<a download>`, el href a una ruta de export y el `window.open`/`location` a /api", () => {
    const files = [
      f("a.tsx", "<a href={`/api/pacientes/export${q}`} target=\"_blank\">Exportar CSV</a>"),
      f("b.tsx", `<a href={reportExportHref(c)} download className="k-btn">Excel</a>`),
      f("c.tsx", "<ButtonLink href={`/api/agenda/export?from=${k}`}>.ics</ButtonLink>"),
      f("d.ts", "window.open(`/api/pacientes/export?${sp}`, \"_blank\");"),
      f("e.ts", `window.location.href = "/api/caja/reporte";`),
      // − links comunes, `window.open` a un link externo o a una URL ya resuelta, `a.download` imperativo (blob)
      f("f.tsx", `<a href="/pacientes">Pacientes</a><Link href={"/agenda"}>Agenda</Link>`),
      f("g.ts", `window.open(res.data.url, "_blank", "noopener"); window.location.assign("/dashboard");`),
      f("h.ts", `a.download = name; a.href = blobUrl;`),
      // − escape
      f("i.tsx", ["{/* load-ok: el .ics es instantáneo */}", "<a href={`/api/agenda/export?from=${k}`}>.ics</a>"].join("\n")),
    ];
    expect(at(downloadWithoutBusyOffenders(files))).toEqual(["a.tsx:1", "b.tsx:1", "c.tsx:1", "d.ts:1", "e.ts:1"]);
  });
});

describe("[GA-LOAD-RT7] pageWithoutLoading: self-test", () => {
  it("cuenta la página sin loading y la que hereda cruzando un segmento dinámico; los grupos son transparentes", () => {
    const L = "export default function Loading() { return null; }";
    const P = "export default function Page() { return null; }";
    const files = [
      f("app/(app)/pacientes/loading.tsx", L),
      f("app/(app)/pacientes/page.tsx", P), // − propio
      f("app/(app)/pacientes/importar/page.tsx", P), // − heredado sin cruzar dinámico
      f("app/(app)/pacientes/[id]/page.tsx", P), // + hereda la lista cruzando [id]
      f("app/(app)/biblioteca/(g)/page.tsx", P), // + sin ninguno (el grupo no aporta)
      f("app/(portal)/portal/c/[slug]/loading.tsx", L),
      f("app/(portal)/portal/c/[slug]/inicio/page.tsx", P), // − heredado: el [slug] está ARRIBA del loading
      f("app/(portal)/portal/c/[slug]/turnos/[id]/page.tsx", P), // + cruza [id]
      f("app/(portal)/portal/[...rest]/page.tsx", P), // − catch-all = 404
      f("app/onboarding/page.tsx", P), // + área con shell sin loading
      f("app/(auth)/login/page.tsx", P), // − fuera de las áreas (turnero/auth/públicas van aparte)
      f("app/cuenta/x/page.tsx", ["// load-ok: redirect() en el stream da React #310 (AUDIT:3491)", P].join("\n")), // − escape
    ];
    expect(pageWithoutLoadingOffenders(files).map((o) => o.rel)).toEqual([
      "app/(app)/pacientes/[id]/page.tsx",
      "app/(app)/biblioteca/(g)/page.tsx",
      "app/(portal)/portal/c/[slug]/turnos/[id]/page.tsx",
      "app/onboarding/page.tsx",
    ]);
  });
});

describe("[GA-LOAD-RT1..7] conteos del árbol ≤ baseline (solo bajan)", () => {
  const byKind = loadOffendersByKind(loadLoadScanFiles());
  const base = baseline as unknown as Record<LoadKind, number>;

  it.each(LOAD_KINDS.map((k) => [k] as const))("%s", (kind) => {
    const list = byKind[kind];
    const n = list.length;
    if (n < base[kind]) console.log(`[ga-load-ratchets] ${kind} bajó: ${base[kind]} → ${n} (regrabar el baseline)`);
    expect(n, `${kind} subió de ${base[kind]} a ${n}. Casos:\n${formatLoadOffenders(list)}`).toBeLessThanOrEqual(base[kind]);
  });
});
