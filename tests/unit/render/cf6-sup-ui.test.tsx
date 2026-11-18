import { describe, it, expect, vi, beforeEach } from "vitest";
// El provider de Plataforma monta el `StepUpProvider`, que trae la server action `getStepUpOptions` (red).
vi.mock("@/lib/two-factor", () => ({ getStepUpOptions: async () => ({ ok: false, error: "x" }) }));
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";

/**
 * CF6c · SUP-UI · `[CF6-SUP-UI*]`: la tarjeta «Supresión de datos» del ticket (C-SUP11) con el componente REAL, en cada
 * estado del pedido; el loader de `/plataforma/mensajes/[id]` (solo LEAD + PRIVACY) y `InboxThreadView`. Se mockean el
 * router de Next, el toast/confirm (providers) y las server actions (red). Sin DOM (`environment: node`): lo que depende
 * de un clic (el orden email → useConfirm → action) lo cubre `runSuppress` en `[CF6-SUP-UIL4]`.
 */
vi.mock("next/navigation", () => ({
  usePathname: () => "/plataforma/mensajes/th1",
  useRouter: () => ({ refresh: () => {}, push: () => {}, replace: () => {} }),
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND");
  },
}));
vi.mock("@/components/ui/toast", () => ({
  useToast: () => ({ success: () => {}, error: () => {}, warning: () => {}, info: () => {}, dismiss: () => {} }),
}));
vi.mock("@/components/ui/confirm-dialog", () => ({ useConfirm: () => async () => true, useOptionalConfirm: () => async () => true }));
const inbox = vi.hoisted(() => ({ getInboxThread: vi.fn() }));
vi.mock("@/lib/platform-inbox", () => ({
  replyInboxThread: async () => ({ ok: true, data: { messageId: "m", mail: "sent" } }),
  setInboxThreadStatus: async () => ({ ok: true, data: { changed: true } }),
  takeInboxThread: async () => ({ ok: true, data: { changed: true } }),
  addInboxNote: async () => ({ ok: true, data: { noteId: "n" } }),
  countInboxUnread: async () => 0,
  getInboxThread: inbox.getInboxThread,
}));
const privacyActions = vi.hoisted(() => ({
  getPrivacyErasure: vi.fn(),
  getErasureScope: vi.fn(),
  linkPrivacyTicketAccount: vi.fn(),
  requestErasureConfirmation: vi.fn(),
  closeErasureRequest: vi.fn(),
  executeErasure: vi.fn(),
  retryErasureCleanup: vi.fn(),
}));
vi.mock("@/lib/platform-privacy", () => privacyActions);

import { ErasureScopeTable, PrivacyErasureCard, SuppressPanel } from "@/components/plataforma/inbox/privacy-erasure-card";
import { InboxThreadView } from "@/components/plataforma/inbox/inbox-thread";
import PlataformaMensajePage from "@/app/(platform)/plataforma/mensajes/[id]/page";
import { toPrivacyCardData, type PrivacyCardData } from "@/components/plataforma/inbox/privacy-erasure-logic";
import type { PrivacyErasureRequestView, PrivacyErasureView } from "@/lib/platform-privacy-types";
import type { PublicErasureScope } from "@/lib/patient-erasure-types";
import type { TicketDetail } from "@/lib/support-threads-types";

const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/&#x27;|&#39;/g, "'").replace(/&quot;/g, '"').replace(/\s+/g, " ");
const NOW = new Date("2026-11-18T15:00:00Z"); // miércoles
const ACCOUNT_EMAIL = "cuenta.zq7@ejemplo.com";
const LEAD_EMAIL = "ticket.zq7@ejemplo.com";
/** Centinelas de PHI del paciente: nada de esto puede salir en la tarjeta (C-SUP8 / C-SUP11). */
const SENTINELS = ["Zq7Nombre", "Zq7Apellido", "30111222", "Zq7Dni"];

function req(over: Partial<PrivacyErasureRequestView> = {}): PrivacyErasureRequestView {
  return {
    id: "r1",
    status: "OPEN",
    identityVia: null,
    fromPortal: false,
    createdAt: new Date("2026-11-16T15:05:00Z"),
    confirmSentAt: null,
    confirmExpiresAt: null,
    confirmSends: 0,
    confirmAttempts: 0,
    confirmedAt: null,
    executedAt: null,
    result: null,
    authDeleted: false,
    noticeSent: false,
    closedAt: null,
    closeReason: null,
    ...over,
  };
}

function view(request: PrivacyErasureRequestView | null, over: Partial<PrivacyErasureView> = {}): PrivacyCardData {
  return toPrivacyCardData({
    threadId: "th1",
    threadCreatedAt: new Date("2026-11-16T15:00:00Z"), // lunes: vence el lunes 23
    request,
    previousRequests: 0,
    account: request ? { userId: "u1", email: ACCOUNT_EMAIL, archived: false, archivedReason: null, refusal: null } : null,
    archivedAwaitingErasure: false,
    eraseRecords: false,
    ...over,
  });
}

const card = (data: PrivacyCardData) =>
  renderToStaticMarkup(<PrivacyErasureCard data={data} actions={privacyActions} leadEmail={LEAD_EMAIL} onTemplate={() => {}} now={NOW} />);

/** El botón «Suprimir» (no el texto de una explicación). */
const SUPPRIMIR_BTN = />Suprimir<\/button>/;

function noSentinels(html: string) {
  for (const s of SENTINELS) expect(html).not.toContain(s);
}

describe("[CF6-SUP-UI1] sin pedido: «Buscar la cuenta» con el email del ticket, plazo legal y acuse", () => {
  it("form con el email del ticket editable, el plazo legal y la plantilla de acuse; sin alcance ni «Suprimir»", () => {
    const html = card(view(null));
    const t = text(html);
    expect(t).toContain("Supresión de datos");
    expect(t).toContain("Sin pedido");
    expect(t).toContain("Buscar la cuenta");
    expect(html).toContain(`value="${LEAD_EMAIL}"`);
    expect(t).toContain("El link de confirmación va siempre a la casilla de la cuenta");
    expect(t).toMatch(/Plazo legal: hasta el .+ \(quedan 3 días hábiles\)/);
    expect(html).toContain('data-legal-deadline="2026-11-23"');
    expect(t).toContain("Usar plantilla «Acuse de recibo»");
    expect(t).not.toContain("Ver alcance");
    expect(html).not.toMatch(SUPPRIMIR_BTN);
    noSentinels(html);
  });
});

describe("[CF6-SUP-UI2] OPEN y AWAITING: la casilla de la cuenta, pedir/reenviar la confirmación y cerrar", () => {
  it("OPEN: el email de la CUENTA solo como casilla del link, «Pedir confirmación al titular», «Ver alcance» y cerrar", () => {
    const html = card(view(req({ status: "OPEN" })));
    const t = text(html);
    expect(t).toContain(`El link de confirmación va a la casilla de la cuenta: ${ACCOUNT_EMAIL}`);
    expect(t).toContain("Pedir confirmación al titular");
    expect(t).toContain("Ver alcance");
    expect(t).toContain("Cerrar pedido");
    for (const o of ["El titular lo retiró", "Duplicado de otro pedido", "El titular no confirmó"]) expect(t).toContain(o);
    expect(t).not.toContain("Buscar la cuenta");
    expect(html).not.toMatch(SUPPRIMIR_BTN);
    noSentinels(html);
  });

  it("AWAITING: «Enviado el… vence el…» con los reenvíos que quedan; sin reenvíos, el botón deshabilitado", () => {
    const sent = { status: "AWAITING" as const, confirmSentAt: new Date("2026-11-17T13:00:00Z"), confirmExpiresAt: new Date("2026-11-20T13:00:00Z") };
    const t = text(card(view(req({ ...sent, confirmSends: 1 }))));
    expect(t).toMatch(/Enviado el .+, vence el .+\. Quedan 2 reenvíos \(máximo 3 envíos\)\./);
    expect(t).toContain("Reenviar el link");
    expect(t).toContain("Usar plantilla «Sin confirmación»");

    const last = card(view(req({ ...sent, confirmSends: 3 })));
    expect(text(last)).toContain("No quedan reenvíos.");
    expect(last).toMatch(/<button[^>]*disabled=""[^>]*>Reenviar el link<\/button>/);

    const expired = card(view(req({ ...sent, confirmExpiresAt: new Date("2026-11-18T12:00:00Z"), confirmSends: 1 })));
    expect(text(expired)).toContain("venció el");
    expect(text(expired)).toContain("El link venció sin que el titular confirmara.");
  });
});

describe("[CF6-SUP-UI3] CONFIRMED: identidad, alcance antes de suprimir y la cuenta archivada (W1-REV-9)", () => {
  it("EMAIL_LINK: dice cómo confirmó, pide ver el alcance y NO muestra el email de la cuenta", () => {
    const html = card(view(req({ status: "CONFIRMED", identityVia: "EMAIL_LINK", confirmedAt: new Date("2026-11-17T18:00:00Z") })));
    const t = text(html);
    expect(t).toContain("Confirmado");
    expect(t).toContain("El titular confirmó desde el link");
    expect(t).toContain("Ver alcance");
    expect(t).toContain("Mirá el alcance antes de suprimir");
    expect(html).not.toContain(ACCOUNT_EMAIL);
    // sin la vista previa cargada no hay «Suprimir» (necesita su scopeHash)
    expect(html).not.toMatch(SUPPRIMIR_BTN);
  });

  it("W2-REV-1: PORTAL_SESSION con el pedido abierto por Plataforma no dice «lo pidió desde el portal»", () => {
    const promoted = text(card(view(req({ status: "CONFIRMED", identityVia: "PORTAL_SESSION", fromPortal: false }))));
    expect(promoted).toContain("Lo abrió Plataforma y el titular lo confirmó desde su sesión del portal");
    const fromPortal = text(card(view(req({ status: "CONFIRMED", identityVia: "PORTAL_SESSION", fromPortal: true }))));
    expect(fromPortal).toContain("Lo pidió el titular desde su sesión del portal");
  });

  // CF6c ZB-11 (W3-REV-9): sin intento previo (p. ej. después de «Archivar cuenta» de Usuarios) no dice «probá de nuevo».
  it("archivedAwaitingErasure: «La cuenta ya está archivada (sin acceso al portal): falta suprimirla.»", () => {
    const html = card(view(req({ status: "CONFIRMED", identityVia: "EMAIL_LINK" }), { archivedAwaitingErasure: true }));
    const t = text(html);
    expect(t).toContain("La cuenta ya está archivada (sin acceso al portal): falta suprimirla.");
    expect(t).not.toContain("probá de nuevo");
    // ZB-7 (W3-REV-3): en CONFIRMED, «El titular no confirmó» no se ofrece al cerrar.
    expect(html).toMatch(/name="closeReason"/);
    expect(html).not.toContain('value="not_confirmed"');
    expect(html).toContain('value="withdrawn"');
  });

  it("cuenta que pasó a ser del equipo: copy de C-SUP1 y «Cerrar como cuenta del equipo», sin alcance", () => {
    const d = view(req({ status: "CONFIRMED", identityVia: "EMAIL_LINK" }));
    d.account = { ...d.account!, refusal: "staff" };
    const t = text(card(d));
    expect(t).toContain("Esta cuenta también es del equipo de un consultorio: no se suprime por esta vía.");
    expect(t).toContain("Cerrar como cuenta del equipo");
    expect(t).toContain("Usar plantilla «Cuenta del equipo»");
    expect(t).not.toContain("Ver alcance");
  });
});

describe("[CF6-SUP-UI4] «Ver alcance» y «Suprimir»", () => {
  const scope: PublicErasureScope = {
    userId: "u1",
    refusal: null,
    accountArchived: false,
    eraseRecords: false,
    scopeHash: "h".repeat(64),
    records: [
      { tenantId: "t1", tenantName: "Kine Norte", verdict: "RETAIN", reasons: ["CLINICAL_NOTE", "FEE"], bookings: 4, futureBookings: 1 },
      { tenantId: "t2", tenantName: "Kine Sur", verdict: "RETAIN", reasons: ["TERMS_PENDING"], bookings: 2, futureBookings: 2 },
      // campos de más que el DTO nunca trae: la tabla no los puede mostrar
      { tenantId: "t3", tenantName: "Kine Oeste", verdict: "ERASE", reasons: [], bookings: 1, futureBookings: 0, patientName: "Zq7Nombre Zq7Apellido", dni: "30111222" } as never,
    ],
  };

  it("tabla consultorio / Se borra / Se conserva / motivo en texto llano, el flag apagado explicado y sin datos del paciente", () => {
    const html = renderToStaticMarkup(<ErasureScopeTable scope={scope} />);
    const t = text(html);
    for (const s of ["Consultorio", "Qué pasa", "Motivo", "Kine Norte", "Kine Sur", "Kine Oeste", "Se borra", "Se conserva"]) expect(t).toContain(s);
    expect(t).toContain("Historia clínica (Ley 26.529) · Registros de cobro");
    // CF6c ZB-10 (W3-REV-6): «ficha» es el paciente; el motivo dice «fichas clínicas».
    expect(t).toContain("Tiene fichas clínicas");
    expect(t).toContain("el borrado de fichas todavía no está habilitado");
    expect(t).toContain("Por ahora se suprime solo la cuenta del portal");
    expect(t).toContain("(2 por venir)");
    noSentinels(html);
    expect(html).not.toContain("t1");
  });

  it("vista previa con rechazo: el copy de C-SUP1, sin tabla", () => {
    const t = text(renderToStaticMarkup(<ErasureScopeTable scope={{ ...scope, refusal: "staff_history", records: [] }} />));
    expect(t).toContain("Esta cuenta también es del equipo de un consultorio");
    expect(t).not.toContain("Qué pasa");
  });

  it("«Suprimir»: el email se tipea (campo vacío, nunca precargado) y sin tipearlo el botón queda deshabilitado", () => {
    const html = renderToStaticMarkup(
      <SuppressPanel
        requestId="r1"
        scope={scope}
        accountEmail={ACCOUNT_EMAIL}
        executeErasure={privacyActions.executeErasure}
        run={async (fn) => fn()}
        onDone={() => {}}
        onFailure={() => {}}
        pending={null}
        setPending={() => {}}
      />
    );
    const t = text(html);
    expect(t).toContain("Para confirmar, escribí el email de la cuenta");
    // CF6c ZB-9 (W3-REV-5): el hint dice cuál es, sin precargarlo.
    expect(t).toContain("El de la cuenta del portal: puede no ser el del ticket. Si no lo tenés a mano, buscalo en Usuarios, en Plataforma.");
    expect(html).toMatch(/<input[^>]*name="confirmEmail"[^>]*value=""/);
    expect(html).not.toContain(ACCOUNT_EMAIL);
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Suprimir<\/button>/);
    expect(t).toContain("No se puede deshacer");
    expect(privacyActions.executeErasure).not.toHaveBeenCalled();
  });
});

describe("[CF6-SUP-UI5] CLOSED y EXECUTED", () => {
  it("CLOSED staff_account (SUP-PLAT-D1): el copy, la plantilla y abrir un pedido nuevo", () => {
    const d = view(req({ status: "CLOSED", closedAt: new Date("2026-11-17T12:00:00Z"), closeReason: "staff_account" }));
    const t = text(card(d));
    expect(t).toContain("Cerrado");
    expect(t).toContain("Es una cuenta del equipo de un consultorio");
    expect(t).toContain("Esta cuenta también es del equipo de un consultorio: no se suprime por esta vía.");
    expect(t).toContain("Usar plantilla «Cuenta del equipo»");
    expect(t).toContain("Abrir un pedido nuevo");
    expect(t).not.toContain("Plazo legal");
    expect(t).not.toContain("Ver alcance");
  });

  it("CLOSED not_confirmed: la plantilla «Sin confirmación»", () => {
    const t = text(card(view(req({ status: "CLOSED", closedAt: new Date("2026-11-17T12:00:00Z"), closeReason: "not_confirmed" }))));
    expect(t).toContain("El titular no confirmó");
    expect(t).toContain("Usar plantilla «Sin confirmación»");
  });

  it("EXECUTED sin Auth: conteos, «Falta borrar el acceso» y «Reintentar limpieza»; con Auth, sin el botón", () => {
    const result = {
      v: 1 as const,
      account: { addresses: 2, devices: 1, linkRequests: 0 },
      records: [
        { tenantId: "t1", outcome: "RETAINED" as const, reasons: ["CLINICAL_NOTE" as const], bookings: 3, futureBookings: 0 },
        { tenantId: "t2", outcome: "RETAINED" as const, reasons: ["TERMS_PENDING" as const], bookings: 1, futureBookings: 1 },
      ],
      scrubbed: { auditEvents: 2, notifications: 1, emailLogs: 3, importRows: 0, threads: 1 },
    };
    const executed = req({ status: "EXECUTED", executedAt: new Date("2026-11-18T14:00:00Z"), result, authDeleted: false, noticeSent: true });
    const html = card(view(executed, { account: null }));
    const t = text(html);
    expect(t).toContain("Ejecutado");
    expect(t).toContain("Fichas borradas: 0 · fichas conservadas: 2");
    expect(t).toContain("Se conservaron por: Historia clínica (Ley 26.529) (1), Borrado de fichas no habilitado (1)");
    // CF6c ZB-12: plurales y «notificaciones de la campana» (no «avisos»).
    expect(t).toContain("De la cuenta: 2 domicilios, 1 dispositivo con avisos y 0 pedidos de vínculo");
    expect(t).toContain(
      "Limpiamos: 1 ticket, 1 notificación de la campana, 3 registros de mail, 2 registros de actividad y 0 filas de importación"
    );
    expect(t).toContain("Le mandamos el resultado al titular.");
    expect(t).toContain("Falta borrar el acceso");
    expect(t).toContain("Reintentar limpieza");
    expect(t).not.toContain("t1");
    noSentinels(html);

    const ok = text(card(view({ ...executed, authDeleted: true }, { account: null })));
    expect(ok).not.toContain("Reintentar limpieza");
    expect(ok).not.toContain("Falta borrar el acceso");
    // CF6c ZG (handoff ZF2 → ZG, ZA-3 (3)): con el acceso borrado pero la constancia a Plataforma sin salir, «Reintentar
    // limpieza» sale igual (sin el aviso del acceso); con las dos al día, no.
    const noConst = text(card(view({ ...executed, authDeleted: true, constancySent: false }, { account: null })));
    expect(noConst).toContain("Reintentar limpieza");
    expect(noConst).toContain("Falta mandar la constancia de la supresión a la bandeja de Plataforma.");
    expect(noConst).not.toContain("Falta borrar el acceso");
    const allOk = text(card(view({ ...executed, authDeleted: true, constancySent: true }, { account: null })));
    expect(allOk).not.toContain("Reintentar limpieza");
    expect(allOk).not.toContain("Falta mandar la constancia");
    // ZB-12: el mail de resultado que no salió no se reintenta (la dirección se borró con la cuenta).
    expect(text(card(view({ ...executed, noticeSent: false }, { account: null })))).toContain(
      "El mail con el resultado no salió y no se puede reenviar: la dirección ya se borró."
    );
  });

  it("pedidos anteriores en el mismo ticket", () => {
    expect(text(card(view(req(), { previousRequests: 2 })))).toContain("Hubo 2 pedidos anteriores en este ticket.");
  });
});

describe("[CF6-SUP-UI6] el ticket: la tarjeta solo en LEAD + PRIVACY, leída en el server", () => {
  function thread(over: Partial<TicketDetail>): TicketDetail {
    return {
      id: "th1",
      kind: "LEAD",
      subject: "Privacidad · Pedido de supresión",
      status: "OPEN",
      createdAt: "2026-11-16T15:00:00.000Z",
      closedAt: null,
      tenant: null,
      lead: { name: "Quien consultó", email: LEAD_EMAIL, phone: null, clinicName: null, planInterest: null },
      messages: [],
      source: "PRIVACY",
      stage: "NEW",
      takenAt: null,
      takenByName: null,
      contact: { name: "Quien consultó", email: LEAD_EMAIL, phone: null, clinicName: null, planInterest: null, tenant: null, userId: null },
      notes: [],
      ...over,
    };
  }
  const rawView: PrivacyErasureView = {
    threadId: "th1",
    threadCreatedAt: new Date("2026-11-16T15:00:00Z"),
    request: null,
    previousRequests: 0,
    account: null,
    archivedAwaitingErasure: false,
    eraseRecords: false,
  };

  beforeEach(() => {
    inbox.getInboxThread.mockReset();
    privacyActions.getPrivacyErasure.mockReset();
  });

  it("LEAD + PRIVACY: el loader lee la tarjeta y la monta debajo de «Contacto», con el cuadro de respuesta", async () => {
    inbox.getInboxThread.mockResolvedValue(thread({}));
    privacyActions.getPrivacyErasure.mockResolvedValue({ ok: true, data: rawView });
    const el = await PlataformaMensajePage({ params: { id: "th1" } });
    const html = renderToStaticMarkup(el);
    expect(privacyActions.getPrivacyErasure).toHaveBeenCalledWith("th1");
    expect(text(html)).toContain("Supresión de datos");
    expect(html.indexOf("Supresión de datos")).toBeLessThan(html.indexOf('id="ticket-reply"'));
  });

  it("otro origen o un ticket de consultorio: no se consulta la supresión ni se muestra la tarjeta", async () => {
    inbox.getInboxThread.mockResolvedValue(thread({ source: "PRICING" }));
    const html = renderToStaticMarkup(await PlataformaMensajePage({ params: { id: "th1" } }));
    inbox.getInboxThread.mockResolvedValue(thread({ kind: "TENANT", lead: null, tenant: { id: "t", name: "Kine", slug: "kine" } }));
    const html2 = renderToStaticMarkup(await PlataformaMensajePage({ params: { id: "th1" } }));
    expect(privacyActions.getPrivacyErasure).not.toHaveBeenCalled();
    expect(html).not.toContain("Supresión de datos");
    expect(html2).not.toContain("Supresión de datos");
  });

  it("si la lectura falla con un código, el ticket se ve igual sin la tarjeta", async () => {
    inbox.getInboxThread.mockResolvedValue(thread({}));
    privacyActions.getPrivacyErasure.mockResolvedValue({ ok: false, code: "bad_thread", error: "x" });
    const html = renderToStaticMarkup(await PlataformaMensajePage({ params: { id: "th1" } }));
    expect(html).not.toContain("Supresión de datos");
    expect(html).toContain('id="ticket-reply"');
  });

  it("InboxThreadView sin `privacy` (o sin sus actions) no monta la tarjeta", () => {
    expect(renderToStaticMarkup(<InboxThreadView thread={thread({})} />)).not.toContain("Supresión de datos");
    const data = toPrivacyCardData(rawView);
    expect(renderToStaticMarkup(<InboxThreadView thread={thread({})} privacy={data} />)).not.toContain("Supresión de datos");
    expect(renderToStaticMarkup(<InboxThreadView thread={thread({})} privacy={data} privacyActions={privacyActions} />)).toContain("Supresión de datos");
  });

  it("los módulos de cliente no importan lib/platform-privacy (solo su tipo): las actions llegan por prop", () => {
    for (const f of ["components/plataforma/inbox/privacy-erasure-card.tsx", "components/plataforma/inbox/inbox-thread.tsx"]) {
      const src = readFileSync(f, "utf8");
      expect(src, f).not.toMatch(/^import (?!type)[^;]*from "@\/lib\/platform-privacy";/m);
    }
  });
});
