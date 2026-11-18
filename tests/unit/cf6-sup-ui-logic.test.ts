import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import {
  ARCHIVED_AWAITING_COPY,
  CLOSE_REASON_LABEL,
  CONFIRM_MAX_SENDS,
  MANUAL_CLOSE_REASONS,
  REASON_TEXT,
  manualCloseReasons,
  REPLY_TEMPLATES,
  SCOPE_CHANGED_COPY,
  STAFF_ACCOUNT_COPY,
  TYPED_EMAIL_REQUIRED,
  ackTemplate,
  addBusinessDaysAR,
  businessDaysBetween,
  canOfferSuppress,
  confirmState,
  confirmStatusText,
  erasureLegalDeadline,
  erasureResultSummary,
  executeFailureView,
  identityText,
  legalDeadlineText,
  privacyCardStage,
  reasonKind,
  runSuppress,
  scopeRows,
  scopeTotals,
  suppressConfirmAsk,
  toPrivacyCardData,
  typedEmailMatches,
  withTemplate,
} from "@/components/plataforma/inbox/privacy-erasure-logic";
import {
  ERASURE_CLOSE_REASONS,
  ERASURE_CONFIRM_MAX_SENDS,
  ERASURE_COPY,
  ERASURE_REASONS,
  ERASURE_REASON_KIND,
  type ErasureResult,
  type PublicErasureScope,
} from "@/lib/patient-erasure-types";
import type { PrivacyErasureView } from "@/lib/platform-privacy-types";

/**
 * CF6c · SUP-UI · `[CF6-SUP-UIL*]`: la lógica pura de la tarjeta «Supresión de datos» (C-SUP11): el plazo legal de 5 días
 * hábiles (bordes UTC/AR y fin de semana), los códigos de C-SUP3 en texto llano, las plantillas (alineadas con el Anexo D de
 * `.docs/LEGALES-ABOGADO.md`), el orden de «Suprimir» (email tipeado → useConfirm → action) y el copy de las fallas. Corre
 * igual con `TZ=UTC` y con `TZ=America/Argentina/Buenos_Aires`: nada depende del huso del proceso.
 */

const scope = (records: PublicErasureScope["records"], over: Partial<PublicErasureScope> = {}): PublicErasureScope => ({
  userId: "u1",
  refusal: null,
  accountArchived: false,
  eraseRecords: false,
  records,
  scopeHash: "h".repeat(64),
  ...over,
});

describe("[CF6-SUP-UIL1] plazo legal: 5 días hábiles desde que entró el pedido (día AR, sin el TZ del proceso)", () => {
  it("lunes → lunes siguiente; viernes → viernes siguiente; sábado y domingo → viernes", () => {
    expect(addBusinessDaysAR("2026-11-16T15:00:00Z", 5)).toBe("2026-11-23"); // lun 12:00 AR
    expect(addBusinessDaysAR("2026-11-20T15:00:00Z", 5)).toBe("2026-11-27"); // vie
    expect(addBusinessDaysAR("2026-11-21T15:00:00Z", 5)).toBe("2026-11-27"); // sáb
    expect(addBusinessDaysAR("2026-11-22T15:00:00Z", 5)).toBe("2026-11-27"); // dom
  });

  it("bordes UTC/AR: el día es el de Buenos Aires, no el de UTC", () => {
    // jueves 19 a las 22:00 AR = viernes 20 01:00 UTC → cuenta desde el JUEVES (vence el jueves 26, no el viernes 27).
    expect(addBusinessDaysAR(new Date("2026-11-20T01:00:00Z"), 5)).toBe("2026-11-26");
    // domingo 22 a las 23:00 AR = lunes 23 02:00 UTC → cuenta desde el DOMINGO (vence el viernes 27, no el lunes 30).
    expect(addBusinessDaysAR(new Date("2026-11-23T02:00:00Z"), 5)).toBe("2026-11-27");
    // fin de año: martes 29-dic → martes 5-ene.
    expect(addBusinessDaysAR("2026-12-29T15:00:00Z", 5)).toBe("2027-01-05");
  });

  it("días que quedan, vence hoy y vencido (con el «hoy» AR)", () => {
    const created = "2026-11-16T15:00:00Z"; // vence el lunes 23
    const wed = erasureLegalDeadline(created, new Date("2026-11-18T15:00:00Z"));
    expect(wed).toEqual({ dueKey: "2026-11-23", daysLeft: 3, overdue: false, dueToday: false }); // jue, vie, lun
    expect(legalDeadlineText(wed)).toMatch(/^Plazo legal: hasta el .+ \(quedan 3 días hábiles\)\.$/);
    // domingo 22 a las 23:00 AR (lunes 02:00 UTC): todavía NO es el día del vencimiento.
    const sunNight = erasureLegalDeadline(created, new Date("2026-11-23T02:00:00Z"));
    expect(sunNight).toMatchObject({ dueToday: false, overdue: false, daysLeft: 1 });
    expect(legalDeadlineText(sunNight)).toContain("quedan 1 día hábil)");
    const mon = erasureLegalDeadline(created, new Date("2026-11-23T20:00:00Z"));
    expect(mon).toMatchObject({ dueToday: true, overdue: false, daysLeft: 0 });
    expect(legalDeadlineText(mon)).toMatch(/^El plazo legal vence hoy/);
    // martes 24 a las 00:30 AR (03:30 UTC): vencido.
    const tue = erasureLegalDeadline(created, new Date("2026-11-24T03:30:00Z"));
    expect(tue).toMatchObject({ overdue: true });
    expect(legalDeadlineText(tue)).toMatch(/^El plazo legal venció el /);
    expect(businessDaysBetween("2026-11-20", "2026-11-23")).toBe(1); // vie → lun
    expect(businessDaysBetween("2026-11-23", "2026-11-20")).toBe(0);
  });
});

describe("[CF6-SUP-UIL2] códigos de C-SUP3 en texto llano y copy de C-SUP1 / C-SUP4 sin divergir", () => {
  it("los 17 códigos tienen texto; TERMS_PENDING explica que el borrado de fichas no está habilitado", () => {
    expect(Object.keys(REASON_TEXT).sort()).toEqual([...ERASURE_REASONS].sort());
    for (const r of ERASURE_REASONS) {
      expect(REASON_TEXT[r].length).toBeGreaterThan(10);
      expect(reasonKind(r)).toBe(ERASURE_REASON_KIND[r]);
    }
    expect(REASON_TEXT.TERMS_PENDING).toContain("el borrado de fichas todavía no está habilitado");
  });

  it("el copy literal de C-SUP1 (b) y C-SUP4 paso 7, y el tope de reenvíos de C-SUP2, son los del núcleo", () => {
    expect(STAFF_ACCOUNT_COPY).toBe(ERASURE_COPY.staff);
    expect(SCOPE_CHANGED_COPY).toBe(ERASURE_COPY.scopeChanged);
    expect(CONFIRM_MAX_SENDS).toBe(ERASURE_CONFIRM_MAX_SENDS);
  });

  it("cierre: etiqueta para los 6 motivos del CHECK; a mano solo withdrawn, duplicate y not_confirmed", () => {
    expect(Object.keys(CLOSE_REASON_LABEL).sort()).toEqual([...ERASURE_CLOSE_REASONS].sort());
    expect([...MANUAL_CLOSE_REASONS]).toEqual(["withdrawn", "duplicate", "not_confirmed"]);
    // CF6c ZB-7 (W3-REV-3): con el pedido CONFIRMED, «El titular no confirmó» no se ofrece.
    expect([...manualCloseReasons("confirmed")]).toEqual(["withdrawn", "duplicate"]);
    for (const st of ["open", "awaiting"] as const) expect([...manualCloseReasons(st)]).toEqual(["withdrawn", "duplicate", "not_confirmed"]);
  });

  it("la tabla del alcance sale solo con campos de la lista blanca (aunque el objeto traiga de más)", () => {
    const leaky = scope([
      { tenantId: "t1", tenantName: "Kine Norte", verdict: "RETAIN", reasons: ["CLINICAL_NOTE", "FEE"], bookings: 4, futureBookings: 1 },
      { tenantId: "t2", tenantName: "Kine Sur", verdict: "RETAIN", reasons: ["TERMS_PENDING"], bookings: 2, futureBookings: 2 },
      // un campo de más que no debería existir: no puede salir en ninguna fila
      { tenantId: "t3", tenantName: "Kine Oeste", verdict: "ERASE", reasons: [], bookings: 1, futureBookings: 1, patientName: "Zq7Nombre", dni: "Zq7Dni" } as never,
    ]);
    const rows = scopeRows(leaky);
    expect(JSON.stringify(rows)).not.toMatch(/Zq7|patientId|dni/i);
    expect(rows.map((r) => [r.tenantName, r.verdictLabel])).toEqual([
      ["Kine Norte", "Se conserva"],
      ["Kine Sur", "Se conserva"],
      ["Kine Oeste", "Se borra"],
    ]);
    expect(rows[0].kinds).toEqual(["Historia clínica (Ley 26.529)", "Registros de cobro"]);
    expect(rows[1].reasons[0]).toContain("todavía no está habilitado");
    expect(scopeTotals(leaky)).toEqual({ erase: 1, retain: 2, freed: 1 });
  });
});

describe("[CF6-SUP-UIL3] plantillas de respuesta = Anexo D de .docs/LEGALES-ABOGADO.md", () => {
  const anexo = readFileSync(".docs/LEGALES-ABOGADO.md", "utf8").replace(/\s+/g, " ");

  it("cada plantilla aparece literal en el Anexo D (acuse con la fecha en lugar de <fecha>)", () => {
    for (const t of Object.values(REPLY_TEMPLATES)) expect(anexo).toContain(t);
    expect(anexo).toContain(ackTemplate("<fecha>"));
    expect(REPLY_TEMPLATES.noAccount).toContain("escribile directamente a él");
  });

  it("pegar una plantilla no pisa lo escrito", () => {
    expect(withTemplate("", "A")).toBe("A");
    expect(withTemplate("  \n", "A")).toBe("A");
    expect(withTemplate("Hola,\n", "A")).toBe("Hola,\n\nA");
  });
});

describe("[CF6-SUP-UIL4] «Suprimir»: email tipeado obligatorio → useConfirm → recién ahí la action", () => {
  const ask = suppressConfirmAsk({ erase: 0, retain: 2 }, false);

  it("sin email o con otro email no pregunta ni ejecuta", async () => {
    for (const typed of ["", "   ", "otra@ejemplo.com"]) {
      const confirm = vi.fn(async () => true);
      const execute = vi.fn(async () => "x");
      const out = await runSuppress({ typedEmail: typed, accountEmail: "ana@ejemplo.com", ask, confirm, execute });
      expect(out).toEqual({ kind: "blocked", error: TYPED_EMAIL_REQUIRED });
      expect(confirm).not.toHaveBeenCalled();
      expect(execute).not.toHaveBeenCalled();
    }
  });

  it("con el email correcto (mayúsculas y espacios dan igual) confirma ANTES de ejecutar; cancelar no ejecuta", async () => {
    const order: string[] = [];
    const confirm = vi.fn(async () => {
      order.push("confirm");
      return true;
    });
    const execute = vi.fn(async () => {
      order.push("execute");
      return { ok: true };
    });
    // CF6c ZB-6 (W3-REV-2): el «Suprimiendo…» (`onConfirmed`) va entre el «Suprimir» del diálogo y la action.
    const onConfirmed = vi.fn(() => order.push("onConfirmed"));
    const out = await runSuppress({ typedEmail: "  ANA@ejemplo.com ", accountEmail: "ana@ejemplo.com", ask, confirm, onConfirmed, execute });
    expect(out).toEqual({ kind: "done", result: { ok: true } });
    expect(order).toEqual(["confirm", "onConfirmed", "execute"]);
    expect(confirm).toHaveBeenCalledWith(ask);

    const no = vi.fn(async () => "x");
    const notConfirmed = vi.fn();
    const cancelled = await runSuppress({
      typedEmail: "ana@ejemplo.com",
      accountEmail: "ana@ejemplo.com",
      ask,
      confirm: async () => false,
      onConfirmed: notConfirmed,
      execute: no,
    });
    expect(cancelled).toEqual({ kind: "cancelled" });
    expect(no).not.toHaveBeenCalled();
    expect(notConfirmed).not.toHaveBeenCalled();
  });

  it("el diálogo es de peligro y dice que no se puede deshacer; con el flag apagado, que las fichas se conservan", () => {
    expect(ask).toMatchObject({ tone: "danger", confirmLabel: "Suprimir" });
    expect(ask.message).toContain("No se puede deshacer");
    expect(ask.message).toContain("Las 2 fichas se conservan");
    // CF6c ZB-8 (W3-REV-4): plurales y el caso 0.
    expect(suppressConfirmAsk({ erase: 1, retain: 1 }, true).message).toContain("Se borra 1 ficha y se conserva 1.");
    expect(suppressConfirmAsk({ erase: 2, retain: 3 }, true).message).toContain("Se borran 2 fichas y se conservan 3.");
    expect(suppressConfirmAsk({ erase: 0, retain: 0 }, false).message).toContain("La cuenta no tiene fichas en ningún consultorio.");
    expect(suppressConfirmAsk({ erase: 0, retain: 1 }, false).message).toContain("La ficha se conserva y se desvincula del portal.");
    for (const t of [{ erase: 0, retain: 0 }, { erase: 0, retain: 1 }, { erase: 1, retain: 0 }])
      expect(suppressConfirmAsk(t, false).message).not.toMatch(/Las [01] fichas/);
    expect(typedEmailMatches("", "")).toBe(false);
  });

  it("solo se ofrece con el pedido CONFIRMED, la cuenta sin rechazo y la vista previa cargada", () => {
    const ok = { stage: "confirmed" as const, account: { refusal: null }, scope: { refusal: null } };
    expect(canOfferSuppress(ok)).toBe(true);
    for (const stage of ["none", "open", "awaiting", "executed", "closed"] as const) expect(canOfferSuppress({ ...ok, stage })).toBe(false);
    expect(canOfferSuppress({ ...ok, scope: null })).toBe(false);
    expect(canOfferSuppress({ ...ok, account: null })).toBe(false);
    expect(canOfferSuppress({ ...ok, account: { refusal: "staff" } })).toBe(false);
    expect(canOfferSuppress({ ...ok, scope: { refusal: "staff_history" } })).toBe(false);
  });
});

describe("[CF6-SUP-UIL5] fallas de «Suprimir» con su copy (scope_changed, busy, refused, W1-REV-9)", () => {
  it("scope_changed: literal de C-SUP4 y la vista previa se vuelve a pedir", () => {
    const v = executeFailureView({ code: "scope_changed", error: "x", accountArchived: false, archivedNow: false });
    expect(v).toEqual({ message: SCOPE_CHANGED_COPY, archivedNote: null, reloadScope: true, offerStaffClose: false });
  });

  it("busy con la cuenta ya archivada por el intento: el copy del núcleo + «La cuenta ya quedó archivada; probá de nuevo»", () => {
    const v = executeFailureView({ code: "busy", error: ERASURE_COPY.busy, accountArchived: true, archivedNow: true });
    expect(v.message).toBe(ERASURE_COPY.busy);
    expect(v.archivedNote).toBe(ARCHIVED_AWAITING_COPY);
  });

  it("refused por cuenta del equipo: copy de C-SUP1 y se ofrece cerrar con staff_account", () => {
    const v = executeFailureView({ code: "refused", error: "x", refusal: "staff_history", accountArchived: false, archivedNow: false });
    expect(v).toMatchObject({ message: STAFF_ACCOUNT_COPY, offerStaffClose: true });
  });

  it("email distinto o la verificación cancelada (sin code): el copy tal cual, sin nota de archivado", () => {
    expect(executeFailureView({ code: "email_mismatch", error: "E", accountArchived: true, archivedNow: false })).toMatchObject({ message: "E", archivedNote: null });
    expect(executeFailureView({ error: "Cancelaste la verificación" })).toMatchObject({ message: "Cancelaste la verificación", reloadScope: false });
  });
});

describe("[CF6-SUP-UIL6] estados: etapa, confirmación, identidad, resultado y serialización", () => {
  const view: PrivacyErasureView = {
    threadId: "th1",
    threadCreatedAt: new Date("2026-11-16T15:00:00Z"),
    request: {
      id: "r1",
      status: "AWAITING",
      identityVia: null,
      fromPortal: false,
      createdAt: new Date("2026-11-16T15:05:00Z"),
      confirmSentAt: new Date("2026-11-16T15:10:00Z"),
      confirmExpiresAt: new Date("2026-11-19T15:10:00Z"),
      confirmSends: 1,
      confirmAttempts: 0,
      confirmedAt: null,
      executedAt: null,
      result: null,
      authDeleted: false,
      noticeSent: false,
      closedAt: null,
      closeReason: null,
    },
    previousRequests: 0,
    account: { userId: "u1", email: "ana@ejemplo.com", archived: false, archivedReason: null, refusal: null },
    archivedAwaitingErasure: false,
    eraseRecords: false,
  };

  it("toPrivacyCardData: las fechas viajan en ISO y lo demás igual", () => {
    const d = toPrivacyCardData(view);
    expect(d.threadCreatedAt).toBe("2026-11-16T15:00:00.000Z");
    expect(d.request?.confirmExpiresAt).toBe("2026-11-19T15:10:00.000Z");
    expect(d.request?.confirmedAt).toBeNull();
    expect(d.account).toEqual(view.account);
    expect(privacyCardStage(d)).toBe("awaiting");
    expect(privacyCardStage({ request: null })).toBe("none");
  });

  it("«Enviado el… vence el…» y los reenvíos que quedan (tope 3)", () => {
    const req = toPrivacyCardData(view).request!;
    const s = confirmState(req, new Date("2026-11-18T12:00:00Z"));
    expect(s).toMatchObject({ expired: false, sendsLeft: 2 });
    expect(confirmStatusText(s)).toMatch(/^Enviado el .+, vence el .+\. Quedan 2 reenvíos \(máximo 3 envíos\)\.$/);
    const last = confirmState({ ...req, confirmSends: 3 }, new Date("2026-11-20T12:00:00Z"));
    expect(last).toMatchObject({ expired: true, sendsLeft: 0 });
    expect(confirmStatusText(last)).toContain("venció el");
    expect(confirmStatusText(last)).toContain("No quedan reenvíos.");
    expect(confirmStatusText(confirmState({ ...req, confirmSends: 2 }, new Date("2026-11-18T12:00:00Z")))).toContain("Queda 1 reenvío");
  });

  it("W2-REV-1: la identidad sale de identityVia (un pedido de Plataforma confirmado desde el portal)", () => {
    expect(identityText({ identityVia: "EMAIL_LINK", fromPortal: false })).toContain("desde el link");
    expect(identityText({ identityVia: "PORTAL_SESSION", fromPortal: true })).toMatch(/^Lo pidió el titular desde su sesión del portal/);
    expect(identityText({ identityVia: "PORTAL_SESSION", fromPortal: false })).toMatch(/^Lo abrió Plataforma y el titular lo confirmó/);
    expect(identityText({ identityVia: null, fromPortal: false })).toBeNull();
  });

  it("resultado en conteos (sin ids de consultorio a la vista)", () => {
    const result: ErasureResult = {
      v: 1,
      account: { addresses: 2, devices: 1, linkRequests: 0 },
      records: [
        { tenantId: "t1", outcome: "ERASED", reasons: [], bookings: 3, futureBookings: 2 },
        { tenantId: "t2", outcome: "RETAINED", reasons: ["CLINICAL_NOTE", "ATTENDED"], bookings: 5, futureBookings: 0 },
        { tenantId: "t3", outcome: "RETAINED", reasons: ["FEE"], bookings: 1, futureBookings: 0 },
      ],
      scrubbed: { auditEvents: 4, notifications: 1, emailLogs: 2, importRows: 0, threads: 1 },
    };
    const s = erasureResultSummary(result);
    expect(s).toMatchObject({ erased: 1, retained: 2, bookingsDeleted: 3, freedBookings: 2 });
    expect(s.retainedBy).toEqual([
      { text: "Historia clínica (Ley 26.529)", n: 1 },
      { text: "Registros de cobro", n: 1 },
    ]);
    expect(JSON.stringify(s)).not.toContain("t1");
  });
});

describe("[CF6-SUP-UIL7] la lógica no arrastra zod al cliente", () => {
  it("de patient-erasure-types y platform-privacy-types importa SOLO tipos", () => {
    const src = readFileSync("components/plataforma/inbox/privacy-erasure-logic.ts", "utf8");
    const imports = [...src.matchAll(/^import\s+(type\s+)?[\s\S]*?from\s+"([^"]+)";/gm)].map((m) => ({ type: !!m[1], from: m[2] }));
    for (const i of imports.filter((x) => /patient-erasure-types|platform-privacy-types/.test(x.from))) expect(i.type, i.from).toBe(true);
    expect(imports.map((i) => i.from)).not.toContain("zod");
    const card = readFileSync("components/plataforma/inbox/privacy-erasure-card.tsx", "utf8");
    expect(card).toMatch(/import type \{[^}]*\} from "@\/lib\/patient-erasure-types";/);
    expect(card).not.toMatch(/^import \{[^}]*\} from "@\/lib\/patient-erasure-types";/m);
  });
});
