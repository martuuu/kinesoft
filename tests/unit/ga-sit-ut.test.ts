import { describe, it, expect, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

/**
 * [GA-SIT-UT1..3] GA SIT-UT (corrida 6, M42; C-SIT18, §4.11 del diseño) — el tema del ticket en Plataforma › Tickets.
 *
 *   UT1 · cada hilo con tema muestra su etiqueta («Sitio PRO» / «Pedido del Sitio») como SEGUNDA, después del origen
 *         (que no cambia: «Web · precios», «Elegir plan»); sin tema, la fila de siempre.
 *   UT2 · el filtro «Tema» lista los dos temas (con las etiquetas de `TICKET_TOPIC_LABEL`) y queda elegido el de la URL.
 *   UT3 · `?tema=` ↔ tema: desconocido = sin filtro, y sin `?tema` el objeto de siempre (los links viejos no cambian);
 *         cambiar de etapa o paginar conserva el tema.
 *
 * Símbolos REALES (`InboxList`, `parseInboxQuery`, `inboxHref`, `TOPIC_FILTERS`); se mockea solo el router. El filtro
 * contra Postgres (que `?tema` traiga solo los suyos) lo prueba la integración de la bandeja con el lector real.
 */
vi.mock("next/navigation", () => ({
  usePathname: () => "/plataforma/mensajes",
  useRouter: () => ({ refresh: () => {}, push: () => {}, replace: () => {} }),
}));

import { InboxList } from "@/components/plataforma/inbox/inbox-list";
import {
  TOPIC_FILTERS,
  TOPIC_SLUG,
  inboxHref,
  parseInboxQuery,
  topicSlugOf,
} from "@/components/plataforma/inbox/inbox-logic";
import { TICKET_SOURCE_LABEL, TICKET_TOPICS, TICKET_TOPIC_LABEL } from "@/lib/support-ticket-sources";
import { TICKET_STAGE_LABEL, type TicketInboxPage, type TicketInboxRow } from "@/lib/support-threads-types";

const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

const BASE = {
  createdAt: "2026-11-20T12:00:00.000Z",
  lastMessageAt: "2026-11-20T13:00:00.000Z",
  messageCount: 1,
  unread: false,
  takenByName: null,
} as const;

const ROWS: TicketInboxRow[] = [
  { ...BASE, id: "pro", kind: "LEAD", status: "OPEN", subject: "Sitio PRO · Laura", fromLabel: "Laura", tenantId: null, source: "PRICING", stage: "NEW", topic: "SITE_PRO" },
  { ...BASE, id: "req", kind: "TENANT", status: "OPEN", subject: "Pedido del Sitio · Kine Sur", fromLabel: "Kine Sur", tenantId: "t1", source: "PLAN_CHANGE", stage: "IN_PROGRESS", topic: "SITE_REQUEST" },
  { ...BASE, id: "plain", kind: "TENANT", status: "OPEN", subject: "Factura", fromLabel: "Kine Centro", tenantId: "t2", source: "TENANT_SUPPORT", stage: "NEW", topic: null },
  // Fila armada a mano sin la clave (fixtures viejos): se lee como sin tema.
  { ...BASE, id: "legacy", kind: "LEAD", status: "OPEN", subject: "Consulta", fromLabel: "Ana", tenantId: null, source: "LANDING", stage: "NEW" },
];

const render = (page: TicketInboxPage, sp: Record<string, string> = {}) =>
  renderToStaticMarkup(createElement(InboxList, { page, query: parseInboxQuery(sp) }));

/** El `<li>` de una fila, por el id del link. */
function rowHtml(html: string, id: string): string {
  const start = html.indexOf(`/plataforma/mensajes/${id}"`);
  expect(start).toBeGreaterThan(-1);
  return html.slice(start, html.indexOf("</li>", start));
}
const tagsOf = (row: string) => Array.from(row.matchAll(/class="k-tag[^"]*"[^>]*>([^<]+)</g)).map((m) => m[1]);

describe("[GA-SIT-UT] tema del ticket en Plataforma › Tickets", () => {
  it("[GA-SIT-UT1] el tema va como segunda etiqueta, después del origen; sin tema, la fila de siempre", () => {
    const html = render({ rows: ROWS, nextCursor: null });
    expect(tagsOf(rowHtml(html, "pro"))).toEqual([TICKET_SOURCE_LABEL.PRICING, "Sitio PRO", TICKET_STAGE_LABEL.NEW]);
    expect(tagsOf(rowHtml(html, "req"))).toEqual([
      TICKET_SOURCE_LABEL.PLAN_CHANGE,
      TICKET_TOPIC_LABEL.SITE_REQUEST,
      TICKET_STAGE_LABEL.IN_PROGRESS,
    ]);
    expect(tagsOf(rowHtml(html, "plain"))).toEqual([TICKET_SOURCE_LABEL.TENANT_SUPPORT, TICKET_STAGE_LABEL.NEW]);
    expect(tagsOf(rowHtml(html, "legacy"))).toEqual([TICKET_SOURCE_LABEL.LANDING, TICKET_STAGE_LABEL.NEW]);
    // El tag del tema va en contorno: no se confunde con «En curso» (sky lleno).
    expect(rowHtml(html, "req")).toMatch(/class="k-tag k-tag-sky" style="border:[^"]+">Pedido del Sitio</);
  });

  it("[GA-SIT-UT2] el filtro «Tema» lista solo los temas, con sus etiquetas, y queda elegido el de la URL", () => {
    expect(TOPIC_FILTERS.map((o) => o.label)).toEqual(["Todos los temas", ...TICKET_TOPICS.map((t) => TICKET_TOPIC_LABEL[t])]);
    const html = render({ rows: [], nextCursor: null }, { tema: "pedido-sitio", estado: "todos" });
    const select = /<select[^>]*name="tema"[^>]*>([\s\S]*?)<\/select>/.exec(html)?.[1] ?? "";
    expect(Array.from(select.matchAll(/<option value="([^"]*)"/g)).map((m) => m[1])).toEqual(["", "sitio-pro", "pedido-sitio", "arrepentimiento", "baja"]); // + los 2 de LEGC (GA WA2, M42c)
    expect(select).toMatch(/<option value="pedido-sitio"[^>]*selected=""[^>]*>Pedido del Sitio<\/option>/);
    expect(text(html)).toContain("Tema");
    // El mismo form manda origen y tema, con la etapa como hidden.
    expect(html).toMatch(/aria-label="Filtrar por origen y tema"/);
    expect(html).toContain('name="estado" value="todos"');
    // Las etapas conservan el tema.
    expect(html).toContain('href="/plataforma/mensajes?estado=nuevos&amp;tema=pedido-sitio"');
  });

  it("[GA-SIT-UT3] `?tema=` ↔ tema: desconocido = sin filtro; sin `?tema`, el objeto de siempre; el href lo conserva", () => {
    expect(parseInboxQuery({ tema: "sitio-pro" })).toMatchObject({ topic: "SITE_PRO" });
    expect(parseInboxQuery({ tema: "pedido-sitio" })).toMatchObject({ topic: "SITE_REQUEST" });
    for (const raw of ["", "SITE_PRO", "constructor", "otro"]) expect(parseInboxQuery({ tema: raw }), raw).not.toHaveProperty("topic");
    expect(parseInboxQuery({})).toEqual({ stage: "open", source: "all", status: "OPEN", kind: "all", cursor: null });
    expect(inboxHref({ stage: "CLOSED", topic: "SITE_PRO" }, "c1")).toBe("/plataforma/mensajes?estado=resueltos&tema=sitio-pro&desde=c1");
    expect(inboxHref({ topic: "all" })).toBe("/plataforma/mensajes");
    for (const t of TICKET_TOPICS) {
      const url = new URL(inboxHref({ source: "PRICING", topic: t }), "https://x.test");
      expect(parseInboxQuery(Object.fromEntries(url.searchParams))).toMatchObject({ source: "PRICING", topic: t });
      expect(topicSlugOf(t)).toBe(TOPIC_SLUG[t]);
    }
    expect(topicSlugOf(undefined)).toBe("");
    // «sitio-pro» es el mismo slug que `/contacto?motivo=sitio-pro`.
    expect(TOPIC_SLUG.SITE_PRO).toBe("sitio-pro");
    // Paginar conserva el tema.
    const html = render({ rows: ROWS.slice(0, 1), nextCursor: "next" }, { tema: "sitio-pro" });
    expect(html).toContain('href="/plataforma/mensajes?tema=sitio-pro&amp;desde=next"');
  });
});
