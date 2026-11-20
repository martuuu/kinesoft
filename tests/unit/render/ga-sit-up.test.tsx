import { describe, expect, it, vi } from "vitest";
// El provider de Plataforma monta el `StepUpProvider`, que trae la server action `getStepUpOptions`.
vi.mock("@/lib/two-factor", () => ({ getStepUpOptions: async () => ({ ok: false, error: "x" }) }));
vi.mock("@/lib/platform-site-grants", () => ({
  getTenantSiteGrants: vi.fn(),
  grantTenantSite: vi.fn(),
  setTenantSiteGrantEnd: vi.fn(),
  revokeTenantSiteGrant: vi.fn(),
  listSiteGrantsToReview: vi.fn(),
}));
vi.mock("@/lib/platform-showcase", () => ({ hideShowcaseTenant: vi.fn(), showShowcaseTenant: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }), usePathname: () => "/plataforma/sitios" }));
vi.mock("@/components/ui/toast", () => ({
  useToast: () => ({ success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn(), show: vi.fn(), dismiss: vi.fn() }),
}));
vi.mock("@/components/ui/confirm-dialog", () => ({ useConfirm: () => vi.fn(async () => true), useOptionalConfirm: () => vi.fn(async () => true) }));
import { renderToStaticMarkup } from "react-dom/server";

/**
 * [GA SIT-UP · diseño §4.9, §4.10 y §8 W2] Tarjeta «Sitio web» del detalle del consultorio y Plataforma › Sitios. Sin
 * jsdom (molde `ga-ofe-up.test.tsx`): se renderizan los componentes reales con props y la lógica pura real; se mockean
 * las actions, el router, el toast y el confirm, nunca lo que se prueba.
 */
import {
  GrantSiteForm,
  RevokeSiteForm,
  TenantSiteCard,
  TenantSiteCardView,
} from "@/components/plataforma/tenants/tenant-site-card";
import { ShowcaseHideForm, ShowcaseModerationActions } from "@/components/plataforma/sites/showcase-actions";
import { ShowcaseAdminList, SitesReviewList } from "@/components/plataforma/sites/sites-lists";
import {
  EMPTY_GRANT_FORM,
  buildGrantPayload,
  endDateError,
  grantState,
  reasonError,
  showcaseRowStatus,
  siteStatusLines,
  validateGrantForm,
  type ShowcaseAdminRow,
} from "@/components/plataforma/sites/site-grant-logic";
import { parseGrantSite, type TenantSiteGrantDTO, type TenantSiteGrantsView } from "@/lib/platform-site-grants-schemas";
import { platformActionLabel } from "@/components/plataforma/tenants/labels";
import { PLATFORM_NAV_ITEMS } from "@/components/plataforma/platform-nav";
import type { SiteTierStatus } from "@/lib/site-tier";

const NOW = new Date("2026-11-21T13:00:00.000Z");
const TODAY = "2026-11-21";
const text = (h: string) => h.replace(/<[^>]+>/g, " ").replace(/&nbsp;| /g, " ").replace(/\s+/g, " ").trim();
const noop = () => {};

const STATUS_BASE: SiteTierStatus = { tier: "BASE", source: null, paused: null, bonusPaused: null, keepsUntil: null, hadSite: false };

function grant(p: Partial<TenantSiteGrantDTO> = {}): TenantSiteGrantDTO {
  return {
    id: "g1",
    source: "PLATFORM",
    startsAt: "2026-10-01T15:00:00.000Z",
    endsOn: null,
    endsReason: null,
    revokedAt: null,
    revokedReason: null,
    amountCents: null,
    note: "Cortesía de lanzamiento",
    grantedByUserId: "u1",
    revokedByUserId: null,
    updatedAt: "2026-10-01T15:00:00.000Z",
    ...p,
  };
}

function view(status: SiteTierStatus, grants: TenantSiteGrantDTO[]): TenantSiteGrantsView {
  return { tenant: { id: "t1", name: "Consultorio Ficticio", slug: "consultorio-ficticio" }, status, grants };
}

function grantFormHtml(patch: Partial<typeof EMPTY_GRANT_FORM>, errors: Record<string, string> = {}, pending = false) {
  return renderToStaticMarkup(
    <GrantSiteForm
      form={{ ...EMPTY_GRANT_FORM, ...patch }}
      errors={errors}
      serverError={null}
      pending={pending}
      dirty
      onChange={noop}
      onSubmit={noop}
      onCancel={noop}
    />
  );
}

describe("[GA-SIT-UP1] otorgar pide nota y, en compra, monto", () => {
  it("sin nota → error en el campo; compra sin monto → error; cortesía sin monto pasa", () => {
    expect(validateGrantForm({ ...EMPTY_GRANT_FORM }, TODAY).note).toMatch(/nota/i);
    const e = validateGrantForm({ ...EMPTY_GRANT_FORM, source: "PURCHASE", note: "Pagó por transferencia" }, TODAY);
    expect(e.amount).toBe("Cargá el monto que pagó.");
    expect(validateGrantForm({ ...EMPTY_GRANT_FORM, source: "PURCHASE", amount: "0", note: "Pagó" }, TODAY).amount).toMatch(/mayor que/);
    expect(validateGrantForm({ ...EMPTY_GRANT_FORM, note: "Cortesía de lanzamiento" }, TODAY)).toEqual({});
    expect(validateGrantForm({ ...EMPTY_GRANT_FORM, note: "Cortesía", endsOn: "2026-11-20" }, TODAY).endsOn).toMatch(/anterior a hoy/);
  });

  it("la compra muestra «Monto que pagó» y no la fecha; la cortesía muestra la fecha y no el monto; los dos piden nota", () => {
    const buy = text(grantFormHtml({ source: "PURCHASE" }));
    expect(buy).toContain("Monto que pagó");
    expect(buy).not.toContain("Último día");
    expect(buy).toContain("Nota");
    const gift = text(grantFormHtml({ source: "PLATFORM" }));
    expect(gift).toContain("Último día (opcional)");
    expect(gift).not.toContain("Monto que pagó");
    expect(gift).toContain("Nota");
  });

  it("pinta el error de la nota y el botón con busy mientras otorga", () => {
    const html = grantFormHtml({}, { note: "Escribí una nota: por qué se otorga (queda en el historial)." }, true);
    expect(text(html)).toContain("Escribí una nota");
    expect(html).toMatch(/<button[^>]*type="submit"[^>]*aria-busy="true"|<button[^>]*aria-busy="true"[^>]*type="submit"/);
  });

  it("el payload es exacto y el server lo acepta (compra: monto en texto y sin fecha; cortesía: fecha y sin monto)", () => {
    const buy = buildGrantPayload("t1", { source: "PURCHASE", endsOn: "2027-01-01", amount: " 149.000 ", note: " Pagó " });
    expect(buy).toEqual({ tenantId: "t1", source: "PURCHASE", endsOn: null, amount: "149.000", note: "Pagó" });
    const p1 = parseGrantSite(buy);
    expect(p1.ok && p1.data.amountCents).toBe(14_900_000);
    const gift = buildGrantPayload("t1", { source: "PLATFORM", endsOn: "2027-06-30", amount: "999", note: "Regalo" });
    expect(gift).toEqual({ tenantId: "t1", source: "PLATFORM", endsOn: "2027-06-30", amount: null, note: "Regalo" });
    expect(parseGrantSite(gift).ok).toBe(true);
    expect(buildGrantPayload("t1", { ...EMPTY_GRANT_FORM, note: "x y z" }).endsOn).toBeNull();
  });
});

describe("[GA-SIT-UP2] revocar exige motivo", () => {
  it("motivo vacío o corto → error; 3..500 pasa", () => {
    expect(reasonError("")).toMatch(/motivo/);
    expect(reasonError("  ab ")).toMatch(/mínimo 3/);
    expect(reasonError("Reintegro")).toBeNull();
    expect(reasonError("x".repeat(501))).toMatch(/hasta 500/);
  });

  it("el Drawer pinta el motivo obligatorio con su error y el submit con busy", () => {
    const html = renderToStaticMarkup(
      <RevokeSiteForm
        summary="Comprado · $ 149.000 · sin fecha de fin"
        reason=""
        error="Escribí el motivo (mínimo 3 caracteres)."
        serverError={null}
        pending
        onChange={noop}
        onSubmit={noop}
        onCancel={noop}
      />
    );
    const t = text(html);
    expect(t).toContain("Motivo");
    expect(t).toContain("Escribí el motivo (mínimo 3 caracteres).");
    expect(t).toContain("el contenido queda guardado");
    expect(html).toMatch(/aria-busy="true"/);
  });

  it("la fecha de fin: vacía o pasada → error", () => {
    expect(endDateError("", TODAY)).toMatch(/Elegí/);
    expect(endDateError("2026-11-20", TODAY)).toMatch(/anterior/);
    expect(endDateError(TODAY, TODAY)).toBeNull();
  });
});

describe("[GA-SIT-UP3] «Bonificado · hoy no cuenta» con su porqué", () => {
  it("bonificación pausada por Individual: Base y el porqué", () => {
    const st: SiteTierStatus = { ...STATUS_BASE, paused: "plan", bonusPaused: "plan", hadSite: true };
    const lines = siteStatusLines(st);
    expect(lines.tier).toBe("Base");
    expect(lines.paused).toBe("Bonificado · hoy no cuenta: el consultorio está en Individual.");
    const t = text(
      renderToStaticMarkup(<TenantSiteCardView view={view(st, [grant({ source: "ANNUAL_BONUS", note: null })])} now={NOW} onChanged={noop} />)
    );
    expect(t).toContain("Bonificado · hoy no cuenta: el consultorio está en Individual.");
    expect(t).toContain("Vuelve sola");
  });

  it("Sitio por cortesía con fecha: origen y último día; el historial ofrece cambiar o quitar la fecha y revocar", () => {
    const st: SiteTierStatus = { ...STATUS_BASE, tier: "SITIO", source: "PLATFORM", keepsUntil: "2027-06-30", hadSite: true };
    const html = renderToStaticMarkup(
      <TenantSiteCardView view={view(st, [grant({ endsOn: "2027-06-30" })])} now={NOW} onChanged={noop} />
    );
    const t = text(html);
    expect(t).toContain("Sitio");
    expect(t).toContain("Cortesía, hasta el 30 de jun de 2027");
    expect(t).toContain("Vigente");
    expect(t).toContain("Cambiar la fecha");
    expect(t).toContain("Quitar la fecha");
    expect(t).toContain("Revocar");
    expect(t).toContain("Otorgar el Sitio");
    expect(t).not.toContain("hoy no cuenta");
  });

  it("lo comprado no ofrece fecha de fin; lo revocado no ofrece acciones y muestra el motivo", () => {
    const st: SiteTierStatus = { ...STATUS_BASE, hadSite: true };
    const html = renderToStaticMarkup(
        <TenantSiteCardView
          view={view(st, [
            grant({ id: "g2", source: "PURCHASE", amountCents: 14_900_000, revokedAt: "2026-11-10T12:00:00.000Z", revokedReason: "Reintegro pedido" }),
          ])}
          now={NOW}
          onChanged={noop}
        />
    );
    const t = text(html);
    expect(t).toContain("Revocado");
    expect(t).toContain("Reintegro pedido");
    expect(t).toContain("$ 149.000");
    expect(t).not.toContain("Poner fecha de fin");
    expect(html).not.toMatch(/<button[^>]*>Revocar<\/button>/);
    expect(t).toContain("Tuvo el Sitio y volvió al Base");
  });

  it("estado de una fila: vencido por fecha (día AR) y programado", () => {
    expect(grantState(grant({ endsOn: "2026-11-20" }), NOW, TODAY)).toBe("ended");
    expect(grantState(grant({ endsOn: TODAY }), NOW, TODAY)).toBe("live");
    expect(grantState(grant({ startsAt: "2026-12-01T03:00:00.000Z" }), NOW, TODAY)).toBe("scheduled");
  });

  it("la tarjeta sin datos arranca cargando (pide la foto al montar)", () => {
    const html = renderToStaticMarkup(<TenantSiteCard tenantId="t1" />);
    expect(html).toContain('aria-busy="true"');
    expect(text(html)).toContain("Sitio web");
  });
});

const ROW: ShowcaseAdminRow = {
  tenantId: "t9",
  name: "Kine Ficticia",
  slug: "kine-ficticia",
  listed: true,
  listedAt: "2026-11-01T12:00:00.000Z",
  label: null,
  hidden: null,
  visible: true,
};

describe("[GA-SIT-UP4] ocultar de /consultorios pide motivo", () => {
  it("el Drawer exige el motivo y lo explica; ya oculto, «Guardar el motivo» se apaga sin cambios", () => {
    const html = renderToStaticMarkup(
      <ShowcaseHideForm
        name="Kine Ficticia"
        hidden={false}
        reason=""
        initial=""
        error="Escribí el motivo (mínimo 3 caracteres)."
        serverError={null}
        pending={false}
        onChange={noop}
        onSubmit={noop}
        onCancel={noop}
      />
    );
    const t = text(html);
    expect(t).toContain("Motivo");
    expect(t).toContain("Escribí el motivo (mínimo 3 caracteres).");
    expect(t).toContain("su interruptor no cambia");
    const again = renderToStaticMarkup(
      <ShowcaseHideForm name="X" hidden reason="Spam" initial="Spam" error={null} serverError={null} pending={false} onChange={noop} onSubmit={noop} onCancel={noop} />
    );
    expect(again).toMatch(/<button[^>]*type="submit"[^>]*disabled=""/);
    expect(text(again)).toContain("Guardar el motivo");
  });

  it("la fila oculta muestra el motivo y ofrece «Editar motivo» y «Mostrar»; la visible, «Ocultar»", () => {
    const hidden = { ...ROW, visible: false, hidden: { at: "2026-11-15T12:00:00.000Z", reason: "Datos falsos" } };
    const t = text(renderToStaticMarkup(<ShowcaseAdminList rows={[ROW, hidden]} truncated={false} />));
    expect(t).toContain("Aparece");
    expect(t).toContain("Oculto por Plataforma");
    expect(t).toContain("Datos falsos");
    expect(t).toContain("Editar motivo");
    expect(t).toContain("Mostrar");
    expect(t).toContain("Ocultar");
    expect(text(renderToStaticMarkup(<ShowcaseModerationActions tenantId="t9" name="K" hiddenReason={null} />))).toBe("Ocultar");
  });

  it("estados: apagado por el consultorio y prendido sin acceso", () => {
    expect(showcaseRowStatus({ ...ROW, listed: false, visible: false, hidden: null }).text).toBe("Apagado por el consultorio");
    expect(showcaseRowStatus({ ...ROW, visible: false }).text).toMatch(/^Prendido, pero no aparece/);
  });
});

describe("[GA-SIT-UP5] Plataforma › Sitios: «Para revisar», nav y auditoría", () => {
  it("lista las bonificaciones que no cuentan y las cortesías por vencer, con link a Suscripción", () => {
    const html = renderToStaticMarkup(
      <SitesReviewList
        items={[
          { kind: "bonus_paused", tenantId: "t1", tenantName: "Uno", slug: "uno", grantId: "g1", reason: "unpaid", until: null },
          { kind: "courtesy_ending", tenantId: "t2", tenantName: "Dos", slug: "dos", grantId: "g2", reason: null, until: "2026-12-10" },
        ]}
      />
    );
    const t = text(html);
    expect(t).toContain("Bonificación que hoy no cuenta: la suscripción tiene un pago pendiente");
    expect(t).toContain("Cortesía que vence: sigue hasta el 10 de dic de 2026.");
    expect(html).toContain('href="/plataforma/consultorios/t1/suscripcion"');
    expect(text(renderToStaticMarkup(<SitesReviewList items={[]} />))).toContain("Nada para revisar.");
  });

  it("vacío de consultorios listados", () => {
    expect(text(renderToStaticMarkup(<ShowcaseAdminList rows={[]} truncated={false} />))).toContain("Ningún consultorio prendió todavía");
  });

  it("el nav tiene «Sitios» y la auditoría nombra las acciones nuevas", () => {
    expect(PLATFORM_NAV_ITEMS.find((i) => i.href === "/plataforma/sitios")?.label).toBe("Sitios");
    expect(platformActionLabel("platform.site.grant")).toBe("Sitio otorgado");
    expect(platformActionLabel("platform.site.end")).toBe("Fecha de fin del Sitio");
    expect(platformActionLabel("platform.site.restore")).toBe("Sitio sin fecha de fin");
    expect(platformActionLabel("platform.site.revoke")).toBe("Sitio revocado");
    expect(platformActionLabel("platform.showcase.hide")).not.toBe("platform.showcase.hide");
    expect(platformActionLabel("platform.showcase.show")).not.toBe("platform.showcase.show");
  });
});
