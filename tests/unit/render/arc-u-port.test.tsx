/**
 * [ARC-U-PORT] BC4 W3 · la cuenta y los domicilios del paciente en el portal (C-ARC8, D-ARC-14, §H-4, §H-13).
 *
 * Desde BC4 «Eliminar mi cuenta» ya no deja un pedido al soporte (G3 de PP): `requestAccountDeletion` ARCHIVA la cuenta
 * en el acto y cierra la sesión; la restaura solo Plataforma, a pedido, por el formulario de privacidad. Los domicilios
 * que el paciente quitó se ven en Ajustes («Domicilios quitados») con [Restaurar] (`restoreMyAddress`); los que se
 * fueron con la cuenta (`archivedReason='account'`) no los lista `getMyArchivedAddresses` (lo fija `[ARC-PORT*]`).
 *
 *   - [ARC-U-PORT1] Ajustes con domicilios quitados: la sección, la línea, la fecha en hora AR y [Restaurar] por fila;
 *   - [ARC-U-PORT2] sin domicilios quitados, o si la lectura falla: sin la sección, el resto de Ajustes igual;
 *   - [ARC-U-PORT3] la hoja «Eliminar mi cuenta»: baja en el acto, archivada (no borrada), la recupera el soporte a
 *     pedido, las fichas quedan (Ley 26.529), los turnos no se cancelan; sin el campo de mensaje (no va a ningún lado)
 *     y sin el copy del ticket de G3;
 *   - [ARC-U-PORT4] `/privacidad#eliminar-cuenta`: la baja inmediata y la recuperación por soporte, sin plazo;
 *   - [ARC-U-PORT5] «Quitar domicilio» avisa que se restaura desde Ajustes.
 *
 * Se montan las pages REALES con `renderToStaticMarkup` (sin DOM; la hoja `<dialog>` se pinta cerrada pero con su
 * contenido). Solo se mockea la frontera: identidad del hub, las actions de ACC/PUSH, la cookie y la navegación.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PortalHubContext } from "@/lib/portal-identity-internal";
import type { MyArchivedAddressDTO } from "@/lib/patient-user-profile-types";

const st = vi.hoisted(() => ({
  hub: { status: "signed-out" } as PortalHubContext,
  archived: { ok: true, data: [] } as { ok: true; data: MyArchivedAddressDTO[] } | { ok: false; error: string },
  archivedCalls: 0,
}));

vi.mock("react", async (orig) => ({ ...(await orig<typeof import("react")>()), cache: <T,>(fn: T) => fn }));
vi.mock("@/lib/portal-identity-internal", async (orig) => ({
  ...(await orig<typeof import("@/lib/portal-identity-internal")>()),
  loadPortalHubContext: async () => st.hub,
  requirePortalPatient: async () => null,
  loadPortalClinicContext: async () => null,
}));
vi.mock("@/lib/session-user", () => ({ getVerifiedSessionUser: async () => null, getSessionUser: async () => null }));
vi.mock("@/lib/portal-claim", () => ({ listPendingPortalLinkRequests: async () => [] }));
vi.mock("@/lib/portal", () => ({ searchMyPortalPatients: vi.fn() }));
// CF6c INT-W3 (SUP-UI-PORT-H4): la hoja «Eliminar mi cuenta» importa también la supresión (frontera del server action).
vi.mock("@/lib/portal-erasure", () => ({ requestAccountErasure: vi.fn() }));
vi.mock("@/lib/patient-user-profile", () => ({
  // GA SET-3P: «Domicilios quitados» y la Cuenta están en Mi cuenta (`/portal/perfil`), que lee la cuenta.
  getMyAccount: async () => ({
    ok: true,
    data: {
      email: "lucia@mail.com",
      signInProvider: null,
      onboarded: true,
      profile: { firstName: "Lucía", lastName: "Fernández", documentId: null, dateOfBirth: null, phone: null, updatedAt: "2026-11-01T10:00:00.000Z" },
      billing: { billingName: null, billingTaxId: null, billingTaxIdKind: null, billingTaxCondition: null },
      addresses: [],
      canAddAddress: true,
      clinics: [],
    },
  }),
  updateMyProfile: vi.fn(),
  addAddress: vi.fn(),
  updateAddress: vi.fn(),
  archiveAddress: vi.fn(),
  setPrimaryAddress: vi.fn(),
  updateBillingData: vi.fn(),
  requestAccountDeletion: vi.fn(),
  restoreMyAddress: vi.fn(),
  getMyArchivedAddresses: async () => {
    st.archivedCalls++;
    return st.archived;
  },
}));
vi.mock("@/lib/portal-push", () => ({
  getPortalPushSettings: async () => ({ ok: true, data: { vapidPublicKey: null, dayReminder: true } }),
  savePortalPushSubscription: vi.fn(),
  deletePortalPushSubscription: vi.fn(),
  setPortalDayReminder: vi.fn(),
}));
vi.mock("@/lib/portal-profile", () => ({ requestPortalProfileChange: vi.fn(), signOutPortalEverywhere: vi.fn() }));
vi.mock("@/lib/env", async (orig) => ({ ...(await orig<typeof import("@/lib/env")>()), whatsappMode: () => "off" }));
vi.mock("next/headers", () => ({ cookies: () => ({ get: () => undefined }) }));
vi.mock("next/navigation", () => ({
  usePathname: () => "/portal/perfil",
  useRouter: () => ({ refresh: () => {}, push: () => {} }),
  redirect: (to: string) => {
    throw new Error(`REDIRECT:${to}`);
  },
  notFound: () => {
    throw new Error("NOT_FOUND");
  },
}));

import { renderToStaticMarkup } from "react-dom/server";
import type { ReactNode } from "react";
// GA SET-3P (C-SET23): Ajustes se juntó con Perfil en «Mi cuenta»; lo de Ajustes vive en `/portal/perfil`.
import SettingsPage from "@/app/(portal)/portal/(hub)/perfil/page";
import { AddressForm } from "@/components/portal/profile/address-form";
import * as copy from "@/components/portal/profile/profile-copy";
import { PrivacidadContent } from "@/components/legal/privacidad-content";

// Acceso laxo: `ARCHIVED_ADDRESSES_COPY` no existe antes del cambio (it.fails) y tsc tiene que cerrar igual.
const CP = copy as unknown as Record<string, Record<string, unknown> | undefined>;

const hubOk: PortalHubContext = {
  status: "ok",
  clinics: [{ slug: "palermo", name: "Kinesio Palermo", palette: "sky", logoUrl: null, canBook: true, nextBooking: null }],
  install: { scope: "clinic", slug: "palermo", manifest: "/m", pwaScope: "/s" },
};

const archivedAddr = (id: string, archivedAt: string, over: Partial<MyArchivedAddressDTO> = {}): MyArchivedAddressDTO => ({
  id,
  label: null,
  line: `Calle ${id} 123`,
  unit: null,
  city: "Palermo",
  provinceCode: "C" as never,
  provinceName: "Ciudad Autónoma de Buenos Aires",
  postalCode: "C1414",
  notes: null,
  isPrimary: false,
  updatedAt: "2026-11-01T10:00:00.000Z",
  archivedAt,
  ...over,
});

const html = async (el: Promise<ReactNode> | ReactNode) => renderToStaticMarkup(<>{await el}</>);
const text = (out: string) => out.replace(/<[^>]+>/g, " ").replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/\s+/g, " ");

beforeEach(() => {
  st.hub = hubOk;
  st.archived = { ok: true, data: [] };
  st.archivedCalls = 0;
});

describe("[ARC-U-PORT] Ajustes: domicilios quitados", () => {
  it("[ARC-U-PORT1] la sección con la línea, «Quitado el» en hora AR y [Restaurar] por fila", async () => {
    st.archived = {
      ok: true,
      data: [
        // 02:30 UTC del 10-nov = 23:30 AR del 9-nov: el día que se ve es el 9 (anti false-green con TZ=UTC).
        archivedAddr("a7", "2026-11-10T02:30:00.000Z", { unit: "4.° A", label: "Casa" }),
        archivedAddr("a8", "2026-10-02T15:00:00.000Z"),
      ],
    };
    const out = await html(SettingsPage());
    const t = text(out);
    expect(st.archivedCalls).toBe(1);
    expect(CP.ARCHIVED_ADDRESSES_COPY?.title).toBe("Domicilios quitados");
    expect(t).toContain("Domicilios quitados");
    expect(t).toContain("Calle a7 123, 4.° A");
    expect(t).toContain("Quitado el 09/11/2026");
    expect(t).not.toContain("Quitado el 10/11/2026");
    expect(t).toContain("Calle a8 123");
    expect(t).toContain("Quitado el 02/10/2026");
    expect(out.match(/data-restore-address="a\d"/g)).toEqual(['data-restore-address="a7"', 'data-restore-address="a8"']);
    expect(out.match(/>Restaurar</g)?.length).toBe(2);
  });

  it("[ARC-U-PORT2] sin domicilios quitados, o si la lectura falla: sin la sección y el resto de Ajustes igual", async () => {
    const empty = await html(SettingsPage());
    // GA SET-3P: la pista de Domicilios nombra la lista («queda en “Domicilios quitados”»): se mira el título de la sección.
    expect(empty).not.toMatch(/<h2[^>]*>Domicilios quitados</);
    expect(empty).not.toContain("data-restore-address");
    expect(empty).toContain("Eliminar mi cuenta");
    st.archived = { ok: false, error: "Tu sesión venció." };
    const failed = await html(SettingsPage());
    expect(failed).not.toMatch(/<h2[^>]*>Domicilios quitados</);
    expect(failed).toContain("Cerrar sesión");
  });
});

describe("[ARC-U-PORT] «Eliminar mi cuenta» archiva en el acto", () => {
  it("[ARC-U-PORT3] la hoja: baja ya, archivada, la recupera el soporte a pedido; fichas y turnos quedan; sin mensaje ni ticket", async () => {
    const out = await html(SettingsPage());
    const t = text(out);
    expect(t).toContain("Eliminar mi cuenta");
    // Qué pasa: en el acto, se cierra la sesión, queda archivada (no se borra) y vuelve solo a pedido por soporte.
    expect(t).toMatch(/en el acto/);
    expect(t).toMatch(/cerramos tu sesión/i);
    expect(t).toMatch(/archivada/);
    expect(t).toMatch(/formulario de privacidad/);
    expect(t).toContain("Ley 26.529");
    expect(t).toMatch(/turnos no se cancelan/i);
    // El botón final dice lo que hace y arranca apagado (la casilla).
    expect(out).toMatch(/<button[^>]*disabled=""[^>]*>Dar de baja mi cuenta<\/button>/);
    // El mensaje opcional no viaja a ningún lado desde BC4 (ARC-PORT lo descarta): no se pide.
    expect(out).not.toContain('id="del-msg"');
    expect(out).not.toContain("<textarea");
    // Nada del ticket de G3 ni promesas de borrado definitivo.
    expect(t).not.toMatch(/Pedir que eliminen|Recibimos tu pedido|Ya tenemos tu pedido|te escribe por email para confirmarlo/);
    expect(t).not.toMatch(/no se puede deshacer|Eliminamos tu cuenta|Se borran tu cuenta/);
  });

  it("[ARC-U-PORT4] /privacidad#eliminar-cuenta: baja inmediata desde Ajustes, archivada, recuperación por soporte sin plazo", () => {
    const out = renderToStaticMarkup(<PrivacidadContent />);
    const section = out.slice(out.indexOf('id="eliminar-cuenta"'));
    const t = text(section.slice(0, section.indexOf("</section>") > 0 ? section.indexOf("</section>") : 6000));
    expect(t).toContain("Eliminar mi cuenta");
    expect(t).toMatch(/La baja es inmediata/);
    expect(t).toMatch(/archivad/);
    expect(t).toMatch(/recuperar/);
    expect(t).toMatch(/sin plazo|no hay un plazo/i);
    expect(t).toContain("Ley 26.529");
    // GA SET-3P: el texto VIGENTE no se toca ([CF6-LEG-TXT1], sha256): sigue enlazando la ruta vieja, que redirige a
    // «Mi cuenta» › Cuenta (`hubLegacySettings()`).
    expect(section).toContain('href="/portal/ajustes"');
    expect(section).toContain('href="/contacto?motivo=privacidad"');
    // Lo de PP (pedido revisado por soporte) ya no es cierto.
    expect(t).not.toMatch(/revisa el pedido y te responde por email/);
  });

  it("[ARC-U-PORT5] «Quitar domicilio» avisa que se puede restaurar desde Ajustes", () => {
    const out = renderToStaticMarkup(
      <AddressForm
        id="a1"
        initial={{ line: "Calle 1", unit: "", city: "Palermo", provinceCode: "C", postalCode: "", label: "", notes: "" }}
        lockedPrimary={false}
        initialPrimary={false}
        updatedAt={null}
        atMax={false}
        maxNote=""
        primaryHint=""
        provinces={[{ code: "C", name: "CABA" }]}
        clinics={[]}
        propagationFoot=""
        doneHref="/portal/perfil"
      />
    );
    expect(text(out)).toMatch(/restaurarlo desde «Domicilios quitados», en Mi cuenta/);
  });
});
