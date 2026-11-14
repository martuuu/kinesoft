/**
 * BC2 W3 · U-VIS · render de `components/clinical-share/*` (C-HCR5, D-HCR-2, D-HCR-7). `renderToStaticMarkup` (sin
 * effects ni clics): se prueba el árbol que ve el usuario, la accesibilidad (radiogroup, labels, aria) y que nunca se
 * ofrece al autor como destinatario. Las actions se mockean (no se llaman al renderizar).
 */
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { ReactElement } from "react";

vi.mock("@/lib/clinical-grants", () => ({
  listPatientClinicalGrants: vi.fn(),
  revokeAllClinicalGrants: vi.fn(),
  revokeClinicalGrant: vi.fn(),
  shareClinicalRecord: vi.fn(),
}));

import { ToastProvider } from "@/components/ui/toast";
import { ConfirmProvider } from "@/components/ui/confirm-dialog";
import { ClinicalShareChip } from "@/components/clinical-share/share-chip";
import { ClinicalVisibilitySelector } from "@/components/clinical-share/visibility-selector";
import { ClinicalShareList } from "@/components/clinical-share/share-list";
import { ClinicalRecordSharePanel } from "@/components/clinical-share/record-share-panel";
import type { ClinicalGrantDTO, PatientClinicalGrantsView } from "@/components/clinical-share/types";

const ana = { practitionerId: "p-ana", name: "Ana López" };
const beto = { practitionerId: "p-beto", name: "Beto Ruiz" };
const caro = { practitionerId: "p-caro", name: "Caro Paz" };
const ME = "p-me";
const me = { practitionerId: ME, name: "Yo Mismo" };

const html = (el: ReactElement) =>
  renderToStaticMarkup(
    <ToastProvider>
      <ConfirmProvider>{el}</ConfirmProvider>
    </ToastProvider>
  );

function grant(over: Partial<ClinicalGrantDTO> & Pick<ClinicalGrantDTO, "id" | "scope" | "grantee">): ClinicalGrantDTO {
  return {
    source: "MANUAL",
    authorPractitionerId: ME,
    noteId: null,
    fileId: null,
    programId: null,
    createdAt: "2026-11-13T12:00:00.000Z",
    ...over,
  };
}

describe("[HCR-UVIS7] chip de estado", () => {
  it("[HCR-UVIS7] chip «Solo yo» sin nadie; compartido, con quién en texto visible (ZB-6)", () => {
    expect(html(<ClinicalShareChip grantees={[]} />)).toContain("Solo yo");
    const two = html(<ClinicalShareChip grantees={[ana, beto]} />);
    expect(two).toContain(">Compartida con Ana López y Beto Ruiz</span>");
    expect(two).not.toContain("k-tag");
    expect(html(<ClinicalShareChip grantees={[ana]} subject="FILE" />)).toContain("Compartido con Ana López");
    // Con más de 3: dos nombres y «N más» a la vista; la lista entera para lectores de pantalla y en `title`.
    const dan = { practitionerId: "p-dan", name: "Dan Gil" };
    const many = html(<ClinicalShareChip grantees={[ana, beto, caro, dan]} />);
    expect(many).toContain('<span aria-hidden="true">Compartida con Ana López, Beto Ruiz y 2 más</span>');
    expect(many).toContain('<span class="k-sr-only">Compartida con Ana López, Beto Ruiz, Caro Paz y Dan Gil</span>');
  });
});

describe("[HCR-UVIS8] selector «Solo yo» / «Compartida con…»", () => {
  it("[HCR-UVIS8] default «Solo yo»: radiogroup con nombre, sin lista de profesionales", () => {
    const out = html(
      <ClinicalVisibilitySelector
        value={{ mode: "private" }}
        onChange={() => {}}
        recipients={[ana, beto]}
        authorPractitionerId={ME}
        idPrefix="t"
      />
    );
    expect(out).toContain('role="radiogroup"');
    expect(out).toContain('aria-labelledby="t-legend"');
    expect(out).toContain("Quién la ve");
    expect(out.match(/type="radio"/g)?.length).toBe(2);
    const radios = out.match(/<input[^>]*type="radio"[^>]*>/g) ?? [];
    expect(radios.find((r) => r.includes('value="private"'))).toContain("checked");
    expect(radios.find((r) => r.includes('value="shared"'))).not.toContain("checked");
    expect(out).toContain("Solo yo");
    expect(out).toContain("Compartida con…");
    expect(out).not.toContain('type="checkbox"');
  });

  it("[HCR-UVIS8] «Compartida con…»: casillas con label, nunca el autor; quien ya lo ve, marcado y deshabilitado", () => {
    const out = html(
      <ClinicalVisibilitySelector
        value={{ mode: "shared", practitionerIds: ["p-beto"] }}
        onChange={() => {}}
        recipients={[ana, beto, me]}
        authorPractitionerId={ME}
        alreadySeeingIds={["p-ana"]}
        idPrefix="t"
      />
    );
    const boxes = out.match(/<input[^>]*type="checkbox"[^>]*>/g) ?? [];
    expect(boxes).toHaveLength(2);
    expect(out).not.toContain("Yo Mismo");
    const box = (id: string) => boxes.find((b) => b.includes(`value="${id}"`)) ?? "";
    expect(box("p-beto")).toContain("checked");
    expect(box("p-beto")).not.toContain("disabled");
    expect(box("p-ana")).toContain("checked");
    expect(box("p-ana")).toContain("disabled");
    expect(out).toContain("Ya la ve");
    expect(out).toMatch(/<label[^>]*for="t-r-p-beto"/);
  });

  it("[HCR-UVIS8] «Compartida con…» sin nadie elegido avisa (aria-live) y sin destinatarios lo explica", () => {
    const empty = html(
      <ClinicalVisibilitySelector value={{ mode: "shared", practitionerIds: [] }} onChange={() => {}} recipients={[ana]} authorPractitionerId={ME} />
    );
    expect(empty).toContain("Elegí al menos un profesional.");
    expect(empty).toContain('aria-live="polite"');
    const none = html(
      <ClinicalVisibilitySelector value={{ mode: "private" }} onChange={() => {}} recipients={[me]} authorPractitionerId={ME} />
    );
    expect(none).toContain("No hay otros profesionales que atiendan en el consultorio.");
    expect((none.match(/<input[^>]*value="shared"[^>]*>/) ?? [""])[0]).toContain("disabled");
  });
});

describe("[HCR-UVIS9] lista «Compartida con» con «Dejar de compartir»", () => {
  it("[HCR-UVIS9] un botón por destinatario con nombre accesible; el atajo y el traspaso del plan, rotulados", () => {
    const out = html(
      <ClinicalShareList
        grants={[
          grant({ id: "g1", scope: "NOTE", noteId: "n1", grantee: ana }),
          grant({ id: "g2", scope: "PLAN", programId: "pl", source: "PLAN_HANDOFF", grantee: beto }),
        ]}
        viaAuthor={[{ practitionerId: "p-caro", name: "Caro Paz" }]}
      />
    );
    expect(out.match(/Dejar de compartir</g)?.length).toBe(2);
    expect(out).toContain('aria-label="Dejar de compartir con Ana López"');
    expect(out).toContain("Sigue el plan (era el responsable)");
    expect(out).toContain("Caro Paz");
    expect(out).toContain("Ve toda tu historia clínica de este paciente");
  });
  it("[HCR-UVIS9] solo lectura: sin botones; vacía: lo dice", () => {
    const ro = html(<ClinicalShareList grants={[grant({ id: "g1", scope: "NOTE", noteId: "n1", grantee: ana })]} readOnly />);
    expect(ro).not.toContain("<button");
    expect(html(<ClinicalShareList grants={[]} />)).toContain("No está compartida con nadie.");
  });
});

describe("[HCR-UVIS10] panel de un registro guardado", () => {
  const view: PatientClinicalGrantsView = {
    grants: [
      grant({ id: "g1", scope: "FILE", fileId: "f1", grantee: ana }),
      grant({ id: "g2", scope: "FILE", fileId: "f2", grantee: beto }),
    ],
    recipients: [ana, beto],
  };
  it("[HCR-UVIS10] quien no comparte y no ve permisos: no se pinta nada (el chip «Solo yo» mentiría)", () => {
    expect(
      html(
        <ClinicalRecordSharePanel kind="NOTE" recordId="n9" authorPractitionerId="p-otro" view={{ grants: [], recipients: [] }} canShare={false} />
      )
    ).toBe("");
  });
  it("[HCR-UVIS10] archivo: chip, lista del registro y botón «Compartir con…» con el aviso de D-HCR-7", () => {
    const out = html(<ClinicalRecordSharePanel kind="FILE" recordId="f1" authorPractitionerId={ME} view={view} canShare />);
    expect(out).toContain("Compartido con Ana López");
    expect(out).toContain("Ana López");
    expect(out).not.toContain("Beto Ruiz</span><button");
    expect(out).toContain("Compartir con…");
    expect(out).toContain('aria-expanded="false"');
  });
});

