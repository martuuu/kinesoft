import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { ReactElement } from "react";
import { readFileSync } from "node:fs";

/**
 * GA SET-2P (corrida 7, ola 2; §2.2, §2.4, D-SET-7, D-SET-13, C-SET6) · «Mis fichas» se disolvió y cada parte quedó en
 * su hogar: la matrícula impresa en Mi perfil › Matrícula («Cómo sale en tus fichas y en el turnero», con «Usar …»),
 * «Cómo firmás» (título y firma) en Mi perfil, el respaldo en Respaldo y exportación (con «Traer datos») y los
 * diagnósticos propios en Diagnósticos.
 *
 * Símbolos REALES: `MiPerfilPanel`, `PrintedLicenseForm`, `FichasPanel`, `ExportPanel`, `DiagnosticosPanel`,
 * `printedLicenseOf` y el helper de hogar único. Se mockean la red (server actions) y el router; sin jsdom no corren
 * effects ni clics: «propone y no guarda» se afirma por el render (el action no se llamó) y por la fuente del botón.
 */
const { signatureCalls } = vi.hoisted(() => ({ signatureCalls: [] as unknown[] }));
vi.mock("next/navigation", () => ({
  usePathname: () => "/configuracion",
  useSearchParams: () => new URLSearchParams(""),
  useRouter: () => ({ refresh: () => {}, push: () => {}, replace: () => {} }),
}));
vi.mock("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {}, unstable_cache: (f: unknown) => f }));
vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  return { ...actual, default: actual, cache: <T,>(fn: T) => fn };
});
vi.mock("@/lib/user-photo", () => ({
  uploadOwnPhoto: async () => ({ ok: true, data: { photoUrl: null } }),
  removeOwnPhoto: async () => ({ ok: true, data: undefined }),
  setOwnShowPhotoPublic: async (show: boolean) => ({ ok: true, data: { showPhotoPublic: show } }),
}));
vi.mock("@/lib/user-license", () => ({
  setOwnLicense: async () => ({ ok: true, data: { license: null, updatedAt: null } }),
  getOwnLicense: async () => ({ ok: true, data: { license: null, updatedAt: null } }),
}));
vi.mock("@/lib/practitioner-self-settings", () => ({ setOwnSiteBio: async () => ({ ok: true, data: { bio: null } }) }));
vi.mock("@/lib/practice-assets", () => ({
  updateOwnSignatureInfo: async (input: unknown) => {
    signatureCalls.push(input);
    return { ok: true, data: undefined };
  },
  uploadOwnSignature: async () => ({ ok: true, data: undefined }),
  removeOwnSignature: async () => ({ ok: true, data: undefined }),
  uploadTenantLogo: async () => ({ ok: true, data: undefined }),
  removeTenantLogo: async () => ({ ok: true, data: undefined }),
  getPracticeAssetPreviewUrl: async () => ({ ok: true, data: { url: null } }),
}));
vi.mock("@/lib/diagnoses", () => ({
  listTenantDiagnoses: async () => [],
  archiveTenantDiagnosis: async () => ({ ok: true, data: undefined }),
  updateTenantDiagnosis: async () => ({ ok: true, data: undefined }),
}));
vi.mock("@/lib/conditions", () => ({
  createCustomCondition: async () => ({ ok: true, data: undefined }),
  updateCustomCondition: async () => ({ ok: true, data: undefined }),
  archiveCustomCondition: async () => ({ ok: true, data: undefined }),
}));
vi.mock("@/lib/archive", () => ({ restoreArchived: async () => ({ ok: true, data: undefined }) }));
vi.mock("@/lib/two-factor", () => ({ getStepUpOptions: async () => ({ ok: false, error: "x" }) }));
vi.mock("@/components/fichas/backup-setup", () => ({ BackupSetup: () => <div data-backup-setup="" /> }));

import { MiPerfilPanel, PrintedLicenseForm } from "@/components/configuracion/panels/mi-perfil-panel";
import { FichasPanel } from "@/components/configuracion/panels/fichas-panel";
import { ExportPanel, IMPORT_PATIENTS_HREF } from "@/components/configuracion/panels/export-panel";
import { DiagnosticosPanel } from "@/components/configuracion/panels/diagnosticos-panel";
import { ConfirmProvider } from "@/components/ui/confirm-dialog";
import { ToastProvider } from "@/components/ui/toast";
import { USER_LICENSE_COPY, printedLicenseOf, type UserLicense } from "@/lib/user-license-logic";
import type { ConfiguracionMiPerfilData } from "@/lib/configuracion-page-loader";
import { homesOf, linksOf } from "../../helpers/single-home";

const wrap = (el: ReactElement) =>
  renderToStaticMarkup(
    <ToastProvider>
      <ConfirmProvider>{el}</ConfirmProvider>
    </ToastProvider>
  );
const text = (h: string) => h.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

const MN: UserLicense = { kind: "MN", number: "12345", jurisdiction: null };
// Sin provincia (no debería pasar con MP: el CHECK de M23 la exige) queda «MP 4567».
const MP: UserLicense = { kind: "MP", number: "4567", jurisdiction: null };
const SCOPE = { tenantId: "t_1", userId: "u_1" };
const meWith = (licenseNumber: string | null) => ({
  honorific: "LIC" as const,
  licenseNumber,
  signature: { has: false, updatedAt: null },
});
const perfil = (license: UserLicense | null): ConfiguracionMiPerfilData =>
  ({
    name: "Ana Pérez",
    photo: { url: null },
    attending: { showPhotoPublic: false, license: { license, updatedAt: null }, bio: null },
  }) as unknown as ConfiguracionMiPerfilData;
const staff = { name: "Sole", photo: { url: null }, attending: null } as unknown as ConfiguracionMiPerfilData;

describe("[GA-SET-2P-1] «Usar MN …» propone la matrícula de la persona y no guarda sola (D-SET-7)", () => {
  it("el molde de la propuesta: «MN 12345» · «MP 4567 (Provincia)»", () => {
    expect(printedLicenseOf(MN)).toBe("MN 12345");
    // «X» = Córdoba (código ISO 3166-2:AR de `lib/ar-provinces`).
    expect(printedLicenseOf({ kind: "MP", number: "4567", jurisdiction: "X" as UserLicense["jurisdiction"] })).toBe(
      "MP 4567 (Córdoba)"
    );
    expect(printedLicenseOf(MP)).toBe("MP 4567");
  });

  it("con matrícula de la persona y la impresa distinta, ofrece «Usar MN 12345»; renderizar no escribe", () => {
    const h = wrap(<MiPerfilPanel data={perfil(MN)} fichas={meWith(null)} />);
    expect(h).toContain('data-printed-use="MN 12345"');
    expect(text(h)).toContain("Usar MN 12345");
    expect(text(h)).toContain(USER_LICENSE_COPY.printedTitle);
    expect(signatureCalls).toEqual([]);
  });

  it("si la impresa ya dice eso, o la persona no cargó matrícula, no hay botón", () => {
    expect(wrap(<MiPerfilPanel data={perfil(MN)} fichas={meWith("MN 12345")} />)).not.toContain("data-printed-use");
    expect(wrap(<MiPerfilPanel data={perfil(null)} fichas={meWith(null)} />)).not.toContain("data-printed-use");
    // En modo lectura tampoco: el campo es del consultorio.
    expect(wrap(<PrintedLicenseForm me={meWith(null)} personLicense={MN} readOnly onDirtyChange={() => {}} />)).not.toContain(
      "data-printed-use"
    );
  });

  it("el botón solo copia al borrador: su `onClick` no llama a la action ni a `save.run`", () => {
    const src = readFileSync("components/configuracion/panels/mi-perfil-panel.tsx", "utf8");
    const btn = src.slice(src.indexOf("data-printed-use"), src.indexOf("printedUse(proposal)"));
    expect(btn).toContain("setDraft(proposal)");
    expect(btn).not.toMatch(/updateOwnSignatureInfo|save\.run|submit\(/);
  });

  it("la matrícula impresa se ve solo con ficha de profesional; quien no atiende no tiene tarjeta «Matrícula»", () => {
    expect(wrap(<MiPerfilPanel data={perfil(MN)} fichas={null} />)).not.toContain("data-printed-license");
    const h = wrap(<MiPerfilPanel data={staff} fichas={null} />);
    expect(h).not.toContain('id="matricula"');
    expect(h).not.toContain("data-printed-license");
  });

  it("el texto de la matrícula ya no manda a «Mis fichas» y la tarjeta tiene el ancla real", () => {
    expect(USER_LICENSE_COPY.intro).not.toContain("Mis fichas");
    const h = wrap(<MiPerfilPanel data={perfil(MN)} fichas={meWith(null)} />);
    expect(h).toMatch(/<[^>]+id="matricula"/);
    expect(text(h)).toContain("Tuyo, en todos tus consultorios");
    expect(text(h)).toContain("Tuyo, en este consultorio");
  });
});

describe("[GA-SET-2P-2] «Cómo firmás»: título y firma, sin la matrícula impresa", () => {
  it("la vista `firma` es una tarjeta con el título y la firma escaneada; la matrícula ya no está ahí", () => {
    const h = wrap(<FichasPanel view="firma" me={meWith("MN 1")} backupScope={SCOPE} />);
    expect(h).toMatch(/<[^>]+id="firma"/);
    expect(h).toContain('name="honorific"');
    expect(h).not.toContain('name="licenseNumber"');
    expect(text(h)).toContain("Cómo firmás");
    expect(text(h)).toContain("Firma");
  });

  it("guardar el título manda la matrícula GUARDADA (la action escribe los dos juntos)", () => {
    const src = readFileSync("components/configuracion/panels/fichas-panel.tsx", "utf8");
    expect(src).toMatch(/licenseNumber: withLicense \? normalizeLicenseInput\(license\) : saved\.licenseNumber/);
    // Y la impresa manda el título guardado.
    const perfilSrc = readFileSync("components/configuracion/panels/mi-perfil-panel.tsx", "utf8");
    expect(perfilSrc).toMatch(/honorific: saved\.honorific, licenseNumber: normalizeLicenseInput\(draft\)/);
  });
});

describe("[GA-SET-2P-3] respaldo en Respaldo y exportación, con «Traer datos»", () => {
  it("la vista `respaldo` monta la carpeta de este dispositivo", () => {
    const h = wrap(<FichasPanel view="respaldo" me={meWith(null)} backupScope={SCOPE} />);
    expect(h).toMatch(/<[^>]+id="respaldo"/);
    // `BackupSetup` baja con `next/dynamic` sin SSR (usa IndexedDB): en el render del server no pinta nada.
    expect(h).toContain('data-set-home="respaldo"');
    expect(text(h)).toContain("En este dispositivo");
  });

  it("«Traer datos» solo con `canImport`, con el enlace a Importar pacientes", () => {
    const con = wrap(<ExportPanel canImport />);
    expect(con).toContain("data-export-import");
    expect(con).toContain(`href="${IMPORT_PATIENTS_HREF}"`);
    expect(IMPORT_PATIENTS_HREF).toBe("/pacientes/importar");
    expect(wrap(<ExportPanel />)).not.toContain("data-export-import");
  });

  it("`showExport={false}`: solo «Traer datos», sin el export", () => {
    const h = wrap(<ExportPanel canImport showExport={false} />);
    expect(h).toContain("data-export-import");
    expect(text(h)).not.toContain("Qué incluye");
    expect(h).not.toContain("data-export-step-up-reason");
  });
});

describe("[GA-SET-2P-4] Diagnósticos: los personalizados y los propios, cada uno con su nombre", () => {
  it("la vista `diagnosticos` es «Diagnósticos propios» (`id=\"propios\"`, del consultorio)", () => {
    const h = wrap(<FichasPanel view="diagnosticos" me={meWith(null)} backupScope={SCOPE} />);
    expect(h).toMatch(/<[^>]+id="propios"/);
    expect(text(h)).toContain("Diagnósticos propios");
    expect(text(h)).toContain("Del consultorio");
  });

  it("«Diagnósticos personalizados» ya no se presenta como «propios» y habla de vos", () => {
    const t = text(wrap(<DiagnosticosPanel conditions={[]} />));
    expect(t).toContain("Diagnósticos personalizados");
    expect(t).toContain("Creá diagnósticos");
    expect(t).not.toContain("diagnósticos propios");
  });
});

describe("[GA-SET-2P-5] un solo hogar (C-SET6)", () => {
  const P = "components/configuracion/panels";
  it.each([
    ["matricula.persona", `${P}/license-section.tsx`],
    ["matricula.impresa", `${P}/mi-perfil-panel.tsx`],
    ["firma", `${P}/fichas-panel.tsx`],
    ["respaldo", `${P}/fichas-panel.tsx`],
    ["diagnosticos.propios", `${P}/fichas-panel.tsx`],
  ])("%s vive solo en %s", (id, file) => {
    const homes = homesOf(id);
    expect(homes).toHaveLength(1);
    expect(homes[0].startsWith(`${file}:`)).toBe(true);
    expect(linksOf(id).filter((l) => l.startsWith(file))).toEqual([]);
  });
});
