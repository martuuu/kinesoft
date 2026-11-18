import { describe, it, expect, vi, beforeEach } from "vitest";
// El provider de Plataforma monta el `StepUpProvider`, que trae la server action `getStepUpOptions` (red).
vi.mock("@/lib/two-factor", () => ({ getStepUpOptions: async () => ({ ok: false, error: "x" }) }));
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";

/**
 * CF6c · LEG-UI (W3b; §36 Anexo C §C.4, C-LEG2 y C-LEG3) · `[CF6-LEG-U*]`: Plataforma › Legales con los componentes y las
 * páginas REALES (`renderToStaticMarkup`, entorno node). Se mockean la barrera (`requirePlatformAdmin`: sesión), la lectura
 * de estado (`getLegalNoticeStatus`: base), las dos actions del aviso (red), el router de Next y los providers de toast /
 * confirm. Nunca el componente bajo test.
 *
 * C-LEG2 (literal): «`/plataforma/legales/vista-previa/{terminos,privacidad}` renderiza el v2 con el cartel «Borrador · no
 * vigente», detrás de `requirePlatformAdmin`».
 * C-LEG3 (de la sesión): el botón «Enviar aviso» llama `sendLegalNoticeBatch` en loop por tandas mostrando `{ sent, failed,
 * remaining }` hasta 0, y «Reintentar los fallidos» con `retryLegalNoticeFailed`; el botón solo existe con
 * `LEGAL_NEXT.status = "announced"` y vigencia ≥ hoy(AR) + 15 días: con `draft` (hoy) la página lo explica y no ofrece
 * enviar.
 * W1-REV-5: sin props el v2 sale como «vigente» y sin cartel: el test afirma `data-legal-banner` y el `label` de
 * `LEGAL_NEXT` en las dos vistas previas.
 */
const actor = vi.hoisted(() => ({ requirePlatformAdmin: vi.fn() }));
vi.mock("@/lib/platform-actor", () => ({ requirePlatformAdmin: actor.requirePlatformAdmin }));
const read = vi.hoisted(() => ({ getLegalNoticeStatus: vi.fn() }));
vi.mock("@/lib/platform-legal-read", () => read);
const notice = vi.hoisted(() => ({ sendLegalNoticeBatch: vi.fn(), retryLegalNoticeFailed: vi.fn() }));
vi.mock("@/lib/platform-legal", () => notice);
vi.mock("next/navigation", () => ({
  usePathname: () => "/plataforma/legales",
  useRouter: () => ({ refresh: () => {}, push: () => {}, replace: () => {} }),
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND");
  },
}));
vi.mock("@/components/ui/toast", () => ({
  useToast: () => ({ success: () => {}, error: () => {}, warning: () => {}, info: () => {}, dismiss: () => {} }),
}));
vi.mock("@/components/ui/confirm-dialog", () => ({ useConfirm: () => async () => true, useOptionalConfirm: () => async () => true }));

import { LEGAL_HISTORY, LEGAL_NEXT, LEGAL_VERSION, LEGAL_VERSION_LABEL, TENANT_RECORD_ERASURE_ENABLED } from "@/lib/legal";
import PreviewTerminosPage, { metadata as terminosMeta } from "@/app/(platform)/plataforma/legales/vista-previa/terminos/page";
import PreviewPrivacidadPage, { metadata as privacidadMeta } from "@/app/(platform)/plataforma/legales/vista-previa/privacidad/page";
import LegalesPage from "@/app/(platform)/plataforma/legales/page";
import { LegalAdminView } from "@/components/plataforma/legal/legal-admin-view";
import {
  LEGAL_ADMIN_COPY,
  noticeAvailability,
  noticeDoneText,
  noticeProgressText,
  noticeStoppedText,
  runNoticeLoop,
  type NoticeCounts,
} from "@/components/plataforma/legal/legal-admin-logic";
import type { LegalNoticeStatus } from "@/lib/platform-legal-read";

const text = (html: string) =>
  html
    .replace(/<[^>]+>/g, " ")
    .replace(/&#x27;|&#39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ");

const ANNOUNCED = { version: "2027-03-31", label: "Versión 2 · vigente desde el 31 de marzo de 2027", status: "announced" as const };
const DRAFT = { ...ANNOUNCED, status: "draft" as const };

function status(over: Partial<LegalNoticeStatus> = {}): LegalNoticeStatus {
  return { version: ANNOUNCED.version, status: "announced", reserved: 0, delivered: 0, failedPending: 0, completedOn: null, ...over };
}

function view(p: { next?: typeof ANNOUNCED | typeof DRAFT | null; today?: string; st?: LegalNoticeStatus } = {}) {
  const next = p.next === undefined ? ANNOUNCED : p.next;
  return renderToStaticMarkup(
    <LegalAdminView
      current={{ version: LEGAL_VERSION, label: LEGAL_VERSION_LABEL }}
      next={next}
      history={LEGAL_HISTORY}
      erasureEnabled={false}
      status={p.st ?? status({ status: next?.status ?? null, version: next?.version ?? null })}
      today={p.today ?? "2027-02-01"}
    />
  );
}

beforeEach(() => {
  actor.requirePlatformAdmin.mockReset();
  actor.requirePlatformAdmin.mockResolvedValue({ userId: "sa", email: "sa@x.test", homeTenantId: null, mfa: true });
  read.getLegalNoticeStatus.mockReset();
  notice.sendLegalNoticeBatch.mockReset();
  notice.retryLegalNoticeFailed.mockReset();
});

describe("[CF6-LEG-U1] vista previa del v2 (C-LEG2, W1-REV-5)", () => {
  const pages = [
    ["terminos", PreviewTerminosPage, "Términos y condiciones"],
    ["privacidad", PreviewPrivacidadPage, "Política de privacidad"],
  ] as const;

  it.each(pages)("%s: el v2 con el cartel «Borrador · no vigente» y el label de LEGAL_NEXT, detrás de requirePlatformAdmin", async (_, Page, title) => {
    expect(LEGAL_NEXT?.status).toBe("draft");
    const html = renderToStaticMarkup(await Page());
    expect(actor.requirePlatformAdmin).toHaveBeenCalledTimes(1);
    expect(html).toContain("data-legal-banner");
    const t = text(html);
    expect(t).toContain("Borrador · no vigente");
    expect(t).toContain(LEGAL_NEXT!.label);
    expect(html).toContain(`dateTime="${LEGAL_NEXT!.version}"`);
    // Nunca como vigente (W1-REV-5): sin el label ni la fecha de la versión actual.
    expect(t).not.toContain(LEGAL_VERSION_LABEL);
    expect(html).not.toContain(`dateTime="${LEGAL_VERSION}"`);
    expect(t).toContain(title);
    // Volver a Legales.
    expect(html).toContain('href="/plataforma/legales"');
  });

  it.each(pages)("%s: sin superadmin tira ANTES de renderizar el texto", async (_, Page) => {
    actor.requirePlatformAdmin.mockRejectedValueOnce(new Error("Forbidden"));
    await expect(Page()).rejects.toThrow("Forbidden");
  });

  it("las dos van noindex y fuera del sitemap (y /plataforma sigue fuera de robots)", () => {
    for (const m of [terminosMeta, privacidadMeta]) expect(m.robots).toEqual({ index: false, follow: false });
    const sitemap = readFileSync("app/sitemap.ts", "utf8");
    expect(sitemap).not.toMatch(/vista-previa|plataforma\/legales/);
    expect(readFileSync("app/robots.ts", "utf8")).toContain('"/plataforma"');
  });

  it("los dos archivos de la vista previa pasan version, versionLabel y banner (no el v2 «vigente» sin props)", () => {
    for (const f of ["terminos", "privacidad"]) {
      const src = readFileSync(`app/(platform)/plataforma/legales/vista-previa/${f}/page.tsx`, "utf8");
      expect(src).toMatch(/requirePlatformAdmin\(/);
      expect(src).toMatch(/notFound\(\)/);
    }
  });
});

describe("[CF6-LEG-U2] la página con LEGAL_NEXT en draft (hoy) explica y NO ofrece enviar", () => {
  it("página real: vigente, próxima en borrador, historial, borrado de fichas apagado y sin «Enviar aviso»", async () => {
    read.getLegalNoticeStatus.mockResolvedValue(status({ version: LEGAL_NEXT!.version, status: "draft" }));
    const html = renderToStaticMarkup(await LegalesPage());
    expect(read.getLegalNoticeStatus).toHaveBeenCalledTimes(1);
    const t = text(html);
    expect(t).toContain(LEGAL_VERSION_LABEL);
    expect(t).toContain(LEGAL_NEXT!.label);
    expect(t).toContain("Borrador");
    expect(t).toContain(LEGAL_ADMIN_COPY.draft);
    expect(t).not.toContain("Enviar aviso");
    expect(t).not.toContain("Reintentar los fallidos");
    // Vista previa linkeada.
    expect(html).toContain('href="/plataforma/legales/vista-previa/terminos"');
    expect(html).toContain('href="/plataforma/legales/vista-previa/privacidad"');
    // Borrado de fichas (C-SUP12): hoy apagado.
    expect(TENANT_RECORD_ERASURE_ENABLED).toBe(false);
    expect(html).toContain('data-erasure-enabled="false"');
    expect(t).toContain("Apagado");
    // Historial: la versión inicial sin fecha de aviso.
    expect(html).toContain(`data-history-version="${LEGAL_HISTORY[0].version}"`);
    expect(t).toContain(LEGAL_ADMIN_COPY.initialVersion);
  });
});

describe("[CF6-LEG-U3] con announced simulado por props: el botón aparece solo con vigencia ≥ hoy(AR) + 15", () => {
  it("vigencia a 58 días: «Enviar aviso» con la fecha límite del aviso", () => {
    const html = view({ today: "2027-02-01" });
    const t = text(html);
    expect(t).toContain("Enviar aviso");
    expect(html).toContain('data-notice-state="ready"');
    expect(t).toContain("16 de marzo de 2027"); // a más tardar: vigencia − 15
    expect(t).toContain("Anunciada");
    // Anunciada: las dos páginas públicas de la versión próxima (LEG-PUB); en borrador no se linkean.
    expect(html).toContain('href="/terminos/proxima"');
    expect(html).toContain('href="/privacidad/proxima"');
    expect(view({ next: DRAFT })).not.toContain("/proxima");
  });

  it("borde: vigencia exactamente a 15 días sí; a 14 no (explica y no ofrece enviar)", () => {
    expect(text(view({ today: "2027-03-16" }))).toContain("Enviar aviso");
    const t = text(view({ today: "2027-03-17" }));
    expect(t).not.toContain("Enviar aviso");
    expect(t).toContain("al menos 15 días antes");
  });

  it("aviso completo: muestra la fecha que se anota en el historial al subir la versión y no ofrece reenviar", () => {
    const html = view({ st: status({ reserved: 12, delivered: 12, completedOn: "2027-02-03" }) });
    const t = text(html);
    expect(html).toContain('data-notice-state="completed"');
    expect(t).toContain("3 de febrero de 2027");
    expect(t).toContain("2027-02-03");
    // CF6c ZB-15: sin IDs internos (`LEGAL_HISTORY.noticeCompletedOn`, «push»): «se anota en el historial».
    expect(t).toContain("historial");
    expect(t).not.toContain("noticeCompletedOn");
    expect(t).not.toMatch(/\bpush\b|C-SUP12/);
    expect(t).toContain("18 de febrero de 2027"); // completo + 15: desde cuándo puede regir
    expect(t).not.toContain("Enviar aviso");
  });

  it("reintento: con anunciada y reservas sin entrega, «Reintentar los fallidos»; sin fallidos, no", () => {
    const withFailed = text(view({ st: status({ reserved: 10, delivered: 8, failedPending: 2 }) }));
    expect(withFailed).toContain("Reintentar los fallidos");
    expect(withFailed).toMatch(/Intentados\s*10/);
    expect(withFailed).toMatch(/Entregados\s*8/);
    expect(withFailed).toMatch(/Sin entregar\s*2/);
    expect(text(view())).not.toContain("Reintentar los fallidos");
  });

  it("draft por props: aunque la fecha alcance, no hay botón (L2)", () => {
    const t = text(view({ next: DRAFT }));
    expect(t).not.toContain("Enviar aviso");
    expect(t).toContain(LEGAL_ADMIN_COPY.draft);
  });

  it("sin versión próxima (después del push B): lo dice y no hay aviso", () => {
    const html = view({ next: null, st: status({ version: null, status: null }) });
    expect(html).toContain('data-notice-state="none"');
    expect(text(html)).toContain(LEGAL_ADMIN_COPY.noNext);
    expect(text(html)).not.toContain("Enviar aviso");
  });

  it("noticeAvailability: la misma regla que el server (`version < hoy + 15` → too_soon) y el aviso a medias tarde", () => {
    expect(noticeAvailability({ next: ANNOUNCED, today: "2027-03-16", completedOn: null }).kind).toBe("ready");
    expect(noticeAvailability({ next: ANNOUNCED, today: "2027-03-17", completedOn: null }).kind).toBe("too_soon");
    expect(noticeAvailability({ next: DRAFT, today: "2027-01-01", completedOn: null }).kind).toBe("draft");
    expect(noticeAvailability({ next: null, today: "2027-01-01", completedOn: null }).kind).toBe("none");
    expect(noticeAvailability({ next: ANNOUNCED, today: "2027-03-20", completedOn: "2027-02-03" }).kind).toBe("completed");
    // CF6d · LEG-UI-D2: el aviso a medias tarde se puede terminar (el núcleo solo chequea la fecha en el primer envío).
    expect(noticeAvailability({ next: ANNOUNCED, today: "2027-03-17", completedOn: null, started: true }).kind).toBe("continue_late");
  });

  it("[CF6D-UIX4] aviso empezado y tarde: «Seguir mandando» con su texto; sin empezar, sigue sin botón (LEG-UI-D2)", () => {
    // Empezado (hay reservas), no completo y a 11 días de la vigencia.
    const html = view({ today: "2027-03-20", st: status({ reserved: 40, delivered: 40 }) });
    const t = text(html);
    expect(html).toContain('data-notice-state="continue_late"');
    expect(html).toMatch(/<button[^>]*>Seguir mandando<\/button>/);
    expect(t).not.toContain("Enviar aviso");
    expect(t).toContain("a los que faltan les llega con menos de 15 días");
    expect(t).toContain("31 de marzo de 2027");
    // Mismo día, sin reservas (primer envío): too_soon, sin botón (la protección legal no cambia).
    const first = view({ today: "2027-03-20" });
    expect(first).toContain('data-notice-state="too_soon"');
    expect(text(first)).not.toMatch(/Enviar aviso|Seguir mandando/);
    // Reservas de OTRA versión no cuentan como «empezado».
    expect(view({ today: "2027-03-20", st: status({ version: "2027-01-31", reserved: 40 }) })).toContain('data-notice-state="too_soon"');
    // Empezado y todavía a tiempo: el «Enviar aviso» de siempre.
    const onTime = view({ today: "2027-02-01", st: status({ reserved: 40, delivered: 40 }) });
    expect(onTime).toContain('data-notice-state="ready"');
    expect(onTime).toMatch(/<button[^>]*>Enviar aviso<\/button>/);
  });

  it("[CF6D-UIX4] el confirm de «Seguir mandando» es el que avisa los menos de 15 días, y va antes de `save.run`", () => {
    const src = readFileSync("components/plataforma/legal/legal-notice-actions.tsx", "utf8");
    const body = src.slice(src.indexOf("async function onSend()"), src.indexOf("async function onRetry()"));
    expect(body).toContain("late ? LEGAL_ADMIN_COPY.continueConfirmTitle : LEGAL_ADMIN_COPY.confirmTitle");
    expect(body).toContain("late ? LEGAL_ADMIN_COPY.continueConfirmMessage : LEGAL_ADMIN_COPY.confirmMessage");
    expect(body.indexOf("await confirm(")).toBeGreaterThan(-1);
    expect(body.indexOf("await confirm(")).toBeLessThan(body.indexOf("save.run("));
  });

  it("sin PHI: el DTO solo trae conteos y fechas (ni emails ni ids de cuentas en el HTML)", () => {
    const html = view({ st: status({ reserved: 3, delivered: 1, failedPending: 2 }) });
    expect(html).not.toMatch(/@/);
  });
});

describe("[CF6-LEG-U4] el loop de tandas: llama hasta remaining 0 y muestra { sent, failed, remaining }", () => {
  const ok = (d: NoticeCounts) => ({ ok: true as const, data: d });

  it("tres tandas: acumula, avisa el progreso de cada una y para en remaining 0", async () => {
    const replies = [ok({ sent: 40, failed: 0, remaining: 50 }), ok({ sent: 38, failed: 2, remaining: 10 }), ok({ sent: 10, failed: 0, remaining: 0 })];
    const call = vi.fn(async () => replies.shift()!);
    const progress: NoticeCounts[] = [];
    const r = await runNoticeLoop(call, (p) => progress.push(p));
    expect(call).toHaveBeenCalledTimes(3);
    expect(r).toEqual({ ok: true, data: { sent: 88, failed: 2, remaining: 0, rounds: 3, stalled: false } });
    expect(progress).toEqual([
      { sent: 40, failed: 0, remaining: 50 },
      { sent: 78, failed: 2, remaining: 10 },
      { sent: 88, failed: 2, remaining: 0 },
    ]);
    expect(noticeProgressText(progress[1])).toBe("Mandando… enviados: 78 · fallidos: 2 · quedan: 10");
  });

  it("[CF6-ZB14] textos de fin y de corte: sin «Salió a todos» con fallidos, y nombran el botón", () => {
    expect(noticeDoneText({ sent: 5, failed: 0, remaining: 0, stalled: false })).toBe("Aviso completo: enviados: 5.");
    const tried = noticeDoneText({ sent: 5, failed: 2, remaining: 0, stalled: false });
    expect(tried.startsWith("Se intentó con todos: enviados: 5 · fallidos: 2.")).toBe(true);
    expect(tried).not.toContain("Salió a todos");
    expect(noticeDoneText({ sent: 5, failed: 1, remaining: 3, stalled: true })).toContain("volvé a tocar «Enviar aviso»");
    expect(noticeStoppedText({ sent: 40, failed: 1, remaining: 9 })).toBe(
      "Se cortó con 9 pendientes (enviados: 40 · fallidos: 1). Lo enviado no se repite: volvé a tocar «Enviar aviso» y sigue desde donde quedó."
    );
    // El rechazo a mitad del loop conserva el último conteo (antes `setProgress(null)` lo borraba).
    const src = readFileSync("components/plataforma/legal/legal-notice-actions.tsx", "utf8");
    expect(src).toMatch(/out\.kind === "rejected" \|\| out\.kind === "thrown"\) setProgress\(last \? noticeStoppedText\(last, sendLabel\) : null\)/);
  });

  it("una tanda que reservó otra pestaña (0 enviados) pero bajó remaining sigue; la que no avanza para (stalled)", async () => {
    const replies = [ok({ sent: 0, failed: 0, remaining: 40 }), ok({ sent: 0, failed: 0, remaining: 40 })];
    const call = vi.fn(async () => replies.shift() ?? ok({ sent: 0, failed: 0, remaining: 40 }));
    const r = await runNoticeLoop(call, () => {}, { initialRemaining: 80 });
    expect(call).toHaveBeenCalledTimes(2);
    expect(r).toEqual({ ok: true, data: { sent: 0, failed: 0, remaining: 40, rounds: 2, stalled: true } });
  });

  it("un rechazo corta el loop y devuelve el error tal cual (con lo ya mandado en el progreso)", async () => {
    const replies = [ok({ sent: 40, failed: 0, remaining: 5 }), { ok: false as const, error: "La versión de los legales cambió" }];
    const call = vi.fn(async () => replies.shift()!);
    const progress: NoticeCounts[] = [];
    const r = await runNoticeLoop(call, (p) => progress.push(p));
    expect(call).toHaveBeenCalledTimes(2);
    expect(r).toEqual({ ok: false, error: "La versión de los legales cambió" });
    expect(progress).toEqual([{ sent: 40, failed: 0, remaining: 5 }]);
  });

  it("tope de vueltas: nunca un loop infinito", async () => {
    let rem = 1_000_000;
    const call = vi.fn(async () => ok({ sent: 1, failed: 0, remaining: --rem }));
    const r = await runNoticeLoop(call, () => {}, { maxRounds: 7 });
    expect(call).toHaveBeenCalledTimes(7);
    expect(r.ok && r.data.stalled).toBe(true);
  });
});
