/**
 * [WA-U6] /plataforma/whatsapp — render de la vista con DTOs armados a mano (brief §26.5 «Plataforma → WhatsApp, sin
 * teléfonos»). La garantía de que el DTO real no trae teléfonos está en la integración `wa-u6-platform-read.test.ts`;
 * acá se prueba lo que la vista pinta: el aviso de apagado, la presencia de variables (nunca un valor), la fila por
 * consultorio con sus agregados y la entrada del nav. Correr con TZ=UTC: las fechas tienen que salir en hora AR.
 *
 * GA WA2 (WA2-U-PLAT, D-WA2-15): la fila pasó a ser POR CUENTA (`data-wa-account` = id de la cuenta, «Consultorio» o
 * «Profesional AP», «Coexistencia») y suma la columna «Acciones» (cliente, con `useConfirm` y `usePlatformSave`): por
 * eso la vista se pinta dentro de los providers de UI, como en el layout de Plataforma, y `next/cache` va mockeado
 * (lo importa la action). Las plantillas se leen «n de 7». Los `[GA-WA2-PLAT-U*]` son lo nuevo.
 */
import { describe, it, expect, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

vi.mock("next/navigation", () => ({
  usePathname: () => "/plataforma/whatsapp",
  useRouter: () => ({ push: () => {}, replace: () => {}, refresh: () => {}, prefetch: () => {} }),
}));
vi.mock("@/components/plataforma/inbox/use-inbox-unread", () => ({ useInboxUnread: () => 0 }));
// Para «con off no consulta tablas»: un prismaService que anota y tira en CUALQUIER acceso, y el guard resuelto (la
// barrera real se prueba en la integración, con un no superadmin de verdad).
const dbAccess = vi.hoisted(() => [] as string[]);
vi.mock("@/lib/db", () => ({
  prismaService: new Proxy(
    {},
    {
      get(_t, prop) {
        dbAccess.push(String(prop));
        throw new Error(`[WA-U6] prismaService.${String(prop)} con WhatsApp apagado`);
      },
    }
  ),
}));
vi.mock("@/lib/platform-actor", () => ({ requirePlatformAdmin: vi.fn(async () => ({ userId: "super" })) }));
vi.mock("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {}, unstable_cache: (f: unknown) => f }));

import type { ReactElement } from "react";
import { WhatsAppOverview as RawOverview } from "@/components/plataforma/whatsapp/whatsapp-overview";
import { DisconnectWhatsAppForm, waReasonError } from "@/components/plataforma/whatsapp/whatsapp-account-actions";
import { ConfirmProvider } from "@/components/ui/confirm-dialog";
import { ToastProvider } from "@/components/ui/toast";
import { PlatformNav, PLATFORM_NAV_ITEMS } from "@/components/plataforma/platform-nav";
import { getPlatformWhatsAppOverview } from "@/lib/platform-whatsapp-read";
import type { PlatformWhatsAppAccountRow, PlatformWhatsAppOverview, WaEnvPresence } from "@/lib/platform-whatsapp-read";

function WhatsAppOverview(p: { overview: PlatformWhatsAppOverview }): ReactElement {
  return (
    <ToastProvider>
      <ConfirmProvider>
        <RawOverview {...p} />
      </ConfirmProvider>
    </ToastProvider>
  );
}

const ENV_ALL: WaEnvPresence[] = [
  { name: "WHATSAPP_APP_ID", present: true },
  { name: "WHATSAPP_APP_SECRET", present: true },
  { name: "WHATSAPP_CONFIG_ID", present: false },
  { name: "WHATSAPP_WEBHOOK_VERIFY_TOKEN", present: true },
];

function row(over: Partial<PlatformWhatsAppAccountRow> = {}): PlatformWhatsAppAccountRow {
  return {
    accountId: "acc-1",
    tenantId: "t-1",
    tenantName: "Consultorio Norte",
    owner: { kind: "clinic" },
    coexistence: false,
    mode: "fake",
    status: "ACTIVE",
    qualityRating: "GREEN",
    messagingLimit: "TIER_250",
    wabaIdTail: "4321",
    paymentIssue: false,
    lastErrorCode: null,
    // 15:30 UTC = 12:30 AR.
    lastWebhookAt: "2026-10-20T15:30:00.000Z",
    disconnectedAt: null,
    templatesApproved: 4,
    templatesTotal: 7,
    messages7d: { sent: 12, delivered: 10, read: 7, failed: 2, skipped: 3 },
    topErrors: [
      { code: "rate_limit:131056", count: 2 },
      { code: "undeliverable:131026", count: 1 },
    ],
    ...over,
  };
}

describe("[WA-U6] Plataforma → WhatsApp", () => {
  it("[WA-U6] con modo off dice que está apagado y no pinta la tabla", () => {
    const html = renderToStaticMarkup(<WhatsAppOverview overview={{ mode: "off", env: ENV_ALL }} />);
    expect(html).toContain("WhatsApp está apagado (WHATSAPP_MODE=off)");
    expect(html).not.toContain("data-wa-account");
  });

  it("[WA-U6] variables: solo presencia (Cargada / Falta), por nombre", () => {
    const o: PlatformWhatsAppOverview = { mode: "live", env: ENV_ALL, windowDays: 7, stats: { available: true, lastWebhookAt: null, accounts: [] } };
    const html = renderToStaticMarkup(<WhatsAppOverview overview={o} />);
    expect(html).toContain('data-wa-env="WHATSAPP_CONFIG_ID" data-present="false"');
    expect(html).toContain('data-wa-env="WHATSAPP_APP_SECRET" data-present="true"');
    expect(html).toContain("Falta");
    expect(html).toContain("Ningún consultorio conectó WhatsApp");
    expect(html).toContain("Último webhook");
    expect(html).toContain("Nunca");
  });

  it("[WA-U6] fila por consultorio: estado, calidad, límite, plantillas, mensajes de 7 días y errores; fechas en AR", () => {
    const o: PlatformWhatsAppOverview = {
      mode: "fake",
      env: ENV_ALL,
      windowDays: 7,
      stats: {
        available: true,
        lastWebhookAt: "2026-10-20T15:30:00.000Z",
        accounts: [row(), row({ accountId: "acc-2", tenantId: "t-2", tenantName: "Sur", status: "REAUTH_REQUIRED", paymentIssue: true, topErrors: [] })],
      },
    };
    const html = renderToStaticMarkup(<WhatsAppOverview overview={o} />);
    const start = html.indexOf('data-wa-account="acc-1"');
    expect(start).toBeGreaterThan(-1);
    const a = html.slice(start, html.indexOf('data-wa-account="acc-2"'));
    expect(a).toContain("Consultorio Norte");
    expect(a).toContain("Activa");
    expect(a).toContain("Alta");
    expect(a).toContain("250");
    expect(a).toContain("4 de 7");
    expect(a).toContain("…4321");
    for (const [k, v] of [["sent", 12], ["delivered", 10], ["read", 7], ["failed", 2], ["skipped", 3]] as const) {
      expect(a).toContain(`data-wa-count="${k}">${v}<`);
    }
    expect(a).toContain("rate_limit:131056");
    expect(a).toContain("×2");
    expect(a).toContain("12:30");
    const b = html.slice(html.indexOf('data-wa-account="acc-2"'));
    expect(b).toContain("Hay que reconectar");
    expect(b).toContain("Problema con el medio de pago");
    expect(html).toContain("Modo");
    expect(html).toContain("fake");
  });

  it("[GA-WA2-PLAT-U1] una fila por cuenta: consultorio, profesional con iniciales y coexistencia; acciones solo en las vivas", () => {
    const o: PlatformWhatsAppOverview = {
      mode: "fake",
      env: ENV_ALL,
      windowDays: 7,
      stats: {
        available: true,
        lastWebhookAt: null,
        accounts: [
          row(),
          row({ accountId: "acc-p", owner: { kind: "practitioner", initials: "AP" }, coexistence: true }),
          row({ accountId: "acc-old", status: "DISCONNECTED", disconnectedAt: "2026-10-21T15:30:00.000Z" }),
        ],
      },
    };
    const html = renderToStaticMarkup(<WhatsAppOverview overview={o} />);
    const at = (id: string, next?: string) => html.slice(html.indexOf(`data-wa-account="${id}"`), next ? html.indexOf(`data-wa-account="${next}"`) : undefined);
    const c = at("acc-1", "acc-p");
    const p = at("acc-p", "acc-old");
    const d = at("acc-old");
    expect(c).toContain('data-wa-owner="clinic"');
    expect(c).toContain(">Consultorio<");
    expect(c).not.toContain("Coexistencia");
    expect(c).toContain('data-wa-actions="acc-1"');
    expect(c).toContain("Resincronizar plantillas");
    expect(c).toContain("Forzar desconexión");
    expect(p).toContain("Profesional AP");
    expect(p).toContain("Coexistencia");
    expect(p).toContain('data-wa-actions="acc-p"');
    expect(d).toContain("Desconectada");
    expect(d).toContain("Desde");
    expect(d).toContain("12:30");
    expect(d).not.toContain("data-wa-actions");
    expect(html).not.toContain("›");
  });

  it("[GA-WA2-PLAT-U2] el formulario de desconexión pide motivo y avisa de la coexistencia", () => {
    const props = { label: "Sur · profesional AP", reason: "", error: null, serverError: null, pending: false, onChange: () => {}, onSubmit: () => {}, onCancel: () => {} };
    const withCoex = renderToStaticMarkup(<DisconnectWhatsAppForm {...props} coexistence />);
    expect(withCoex).toContain("Motivo");
    expect(withCoex).toContain("Sur · profesional AP");
    expect(withCoex).toContain("app WhatsApp Business");
    expect(renderToStaticMarkup(<DisconnectWhatsAppForm {...props} coexistence={false} />)).not.toContain("app WhatsApp Business");
    const busy = renderToStaticMarkup(<DisconnectWhatsAppForm {...props} coexistence={false} pending />);
    expect(busy).toContain("Desconectando…");
    expect(busy).toContain('aria-busy="true"');
    expect(waReasonError("")).not.toBeNull();
    expect(waReasonError("ab ")).not.toBeNull();
    expect(waReasonError("Número dado de baja")).toBeNull();
    expect(waReasonError("x".repeat(201))).not.toBeNull();
  });

  it("[WA-U6] estadísticas no disponibles: lo dice, sin tabla", () => {
    const o: PlatformWhatsAppOverview = { mode: "sandbox", env: ENV_ALL, windowDays: 7, stats: { available: false } };
    const html = renderToStaticMarkup(<WhatsAppOverview overview={o} />);
    expect(html).toContain("No se pudieron leer");
    expect(html).not.toContain("data-wa-account");
  });

  it("[WA-U6] el nav de Plataforma tiene «WhatsApp» y se marca activo en /plataforma/whatsapp", () => {
    const item = PLATFORM_NAV_ITEMS.find((i) => i.href === "/plataforma/whatsapp");
    expect(item?.label).toBe("WhatsApp");
    const html = renderToStaticMarkup(<PlatformNav />);
    expect(html).toMatch(/<a[^>]*href="\/plataforma\/whatsapp"[^>]*aria-current="page"|<a[^>]*aria-current="page"[^>]*href="\/plataforma\/whatsapp"/);
  });

  it("[WA-U6] getPlatformWhatsAppOverview con WHATSAPP_MODE=off no toca la base (y con fake sí: el detector no es ciego)", async () => {
    const prev = process.env.WHATSAPP_MODE;
    try {
      process.env.WHATSAPP_MODE = "off";
      dbAccess.length = 0;
      const o = await getPlatformWhatsAppOverview();
      expect(o).toEqual({
        mode: "off",
        env: expect.arrayContaining([expect.objectContaining({ name: "WHATSAPP_APP_ID" })]),
      });
      expect(dbAccess).toEqual([]);

      process.env.WHATSAPP_MODE = "fake";
      const f = await getPlatformWhatsAppOverview();
      expect(f.mode).toBe("fake");
      expect(f.mode !== "off" && f.stats.available).toBe(false);
      expect(dbAccess.length).toBeGreaterThan(0);
    } finally {
      if (prev === undefined) delete process.env.WHATSAPP_MODE;
      else process.env.WHATSAPP_MODE = prev;
    }
  });
});
