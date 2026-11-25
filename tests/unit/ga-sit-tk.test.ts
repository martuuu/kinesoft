/**
 * GA · SIT-TK (corrida 6, W1a; C-SIT18, D-SIT-13/32, C6-H1): TEMA del ticket (`SupportThread.topic`, M42).
 *
 *   [GA-SIT-TK1] `ticketTopicFromMotivo("sitio-pro")` = SITE_PRO; cualquier otro → null; `constructor` → null.
 *   [GA-SIT-TK4] Los orígenes no cambiaron: las tres listas, el alias `sitio-pro` → PRICING y el módulo sin imports.
 *   [GA-SIT-TK5] Un tema fuera del catálogo se lee como null.
 *   [GA-SIT-TK6] Cada tema va con su tipo de hilo y su origen; el asunto lleva el prefijo del tema; `contactHref` admite
 *                el alias.
 *   (TK2 y TK3, contra Postgres: `tests/integration/ga-sit-tk.test.ts`.)
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  LEAD_TICKET_SOURCES,
  SUPPORT_TICKET_SOURCES,
  TENANT_TICKET_SOURCES,
  TICKET_MOTIVO_ALIAS,
  TICKET_TOPICS,
  TICKET_TOPIC_LABEL,
  isTicketTopicAllowed,
  ticketSourceFromMotivo,
  ticketTopicFromMotivo,
  ticketTopicOf,
} from "@/lib/support-ticket-sources";
import { ticketSubject } from "@/lib/support-threads-internal";
import { contactHref } from "@/lib/support-contact";

describe("[GA-SIT-TK1] motivo → tema", () => {
  it("sitio-pro → SITE_PRO (con mayúsculas y espacios); el resto → null", () => {
    expect(ticketTopicFromMotivo("sitio-pro")).toBe("SITE_PRO");
    expect(ticketTopicFromMotivo("  Sitio-PRO ")).toBe("SITE_PRO");
    for (const raw of ["precio", "contacto", "", "constructor", "__proto__", "toString", "SITE_PRO", null, undefined, 3, {}]) {
      expect(ticketTopicFromMotivo(raw), String(raw)).toBeNull();
    }
  });
});

describe("[GA-SIT-TK4] los orígenes no cambiaron", () => {
  it("tres listas, alias y origen de sitio-pro iguales que antes de M42", () => {
    expect(SUPPORT_TICKET_SOURCES).toEqual([
      "LANDING", "PRICING", "PLAN_LIBRE", "SIGNUP_ASSISTED", "ONBOARDING", "TENANT_SUPPORT", "PLAN_CHANGE",
      "TENANT_SUSPENDED", "ACCOUNT_DISABLED", "PRIVACY",
    ]);
    expect(TENANT_TICKET_SOURCES).toEqual(["TENANT_SUPPORT", "PLAN_CHANGE", "TENANT_SUSPENDED", "PRIVACY"]);
    expect(LEAD_TICKET_SOURCES).toEqual(["LANDING", "PRICING", "PLAN_LIBRE", "SIGNUP_ASSISTED", "ONBOARDING", "ACCOUNT_DISABLED", "PRIVACY"]);
    expect(TICKET_MOTIVO_ALIAS).toEqual({ "sitio-pro": "PRICING" });
    expect(ticketSourceFromMotivo("sitio-pro")).toBe("PRICING");
  });
  it("el módulo sigue PURO y SIN imports (lo importa el bundle público de /contacto)", () => {
    const src = readFileSync(join(process.cwd(), "lib/support-ticket-sources.ts"), "utf8");
    expect(src).not.toMatch(/^\s*import\s/m);
    expect(src).not.toMatch(/\brequire\(/);
  });
  it("los temas son el dominio del CHECK de M42", () => {
    const sql = readFileSync(join(process.cwd(), "prisma/migrations/20261124120000_ga_sitio_niveles/migration.sql"), "utf8");
    expect(sql).toContain(`"topic" IN ('SITE_PRO','SITE_REQUEST')`);
    // GA WA2 (M42c, LEGC) ensancha el CHECK con WITHDRAWAL y CANCELLATION: los dos primeros siguen siendo los de M42.
    expect(TICKET_TOPICS.slice(0, 2)).toEqual(["SITE_PRO", "SITE_REQUEST"]);
    const m42c = readFileSync(join(process.cwd(), "prisma/migrations/20261125130000_ga_wa2_whatsapp_v2/migration.sql"), "utf8");
    expect(m42c).toContain(`"topic" IN ('SITE_PRO','SITE_REQUEST','WITHDRAWAL','CANCELLATION')`);
    expect(TICKET_TOPICS).toEqual(["SITE_PRO", "SITE_REQUEST", "WITHDRAWAL", "CANCELLATION"]);
  });
});

describe("[GA-SIT-TK5] tema fuera del catálogo", () => {
  it("se lee como null, sin romper", () => {
    expect(ticketTopicOf("SITE_PRO")).toBe("SITE_PRO");
    expect(ticketTopicOf("SITE_REQUEST")).toBe("SITE_REQUEST");
    for (const raw of ["SITE_DEMO", "site_pro", "", null, undefined, 1]) expect(ticketTopicOf(raw), String(raw)).toBeNull();
  });
});

describe("[GA-SIT-TK6] tema ↔ tipo de hilo y origen", () => {
  it("SITE_PRO solo LEAD + PRICING; SITE_REQUEST solo TENANT + PLAN_CHANGE; sin tema, siempre", () => {
    expect(isTicketTopicAllowed("LEAD", "PRICING", "SITE_PRO")).toBe(true);
    expect(isTicketTopicAllowed("LEAD", "LANDING", "SITE_PRO")).toBe(false);
    expect(isTicketTopicAllowed("TENANT", "PRICING", "SITE_PRO")).toBe(false);
    expect(isTicketTopicAllowed("TENANT", "PLAN_CHANGE", "SITE_REQUEST")).toBe(true);
    expect(isTicketTopicAllowed("TENANT", "TENANT_SUPPORT", "SITE_REQUEST")).toBe(false);
    expect(isTicketTopicAllowed("LEAD", "PRICING", "SITE_REQUEST")).toBe(false);
    expect(isTicketTopicAllowed("LEAD", "PRICING", "OTRO")).toBe(false);
    expect(isTicketTopicAllowed("TENANT", "TENANT_SUPPORT", null)).toBe(true);
    expect(isTicketTopicAllowed("LEAD", "LANDING", undefined)).toBe(true);
  });
  it("asunto: el prefijo del tema le gana al del origen; sin tema, igual que antes", () => {
    // GA WA2 (M42c, LEGC) suma «Arrepentimiento» y «Baja»; los de SIT no cambian.
    expect(TICKET_TOPIC_LABEL).toEqual({ SITE_PRO: "Sitio PRO", SITE_REQUEST: "Pedido del Sitio", WITHDRAWAL: "Arrepentimiento", CANCELLATION: "Baja" });
    expect(ticketSubject("PRICING", "Consulta de Ana", "SITE_PRO")).toBe("Sitio PRO · Consulta de Ana");
    expect(ticketSubject("PLAN_CHANGE", "Quiero el Sitio", "SITE_REQUEST")).toBe("Pedido del Sitio · Quiero el Sitio");
    expect(ticketSubject("PRICING", "Consulta de Ana")).toBe("Precio · Consulta de Ana");
    expect(ticketSubject("LANDING", "Consulta de Ana", null)).toBe("Consulta de Ana");
    expect(ticketSubject("PRICING", "x".repeat(300), "SITE_PRO").length).toBe(200);
  });
  it("contactHref acepta el alias sitio-pro", () => {
    expect(contactHref("sitio-pro")).toBe("/contacto?motivo=sitio-pro");
    expect(contactHref("precio", "CLINICA")).toBe("/contacto?motivo=precio&plan=CLINICA");
  });
});
