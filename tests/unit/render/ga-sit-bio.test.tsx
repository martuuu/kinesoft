import { describe, it, expect, vi } from "vitest";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";

/**
 * [GA-SIT-BIO4..7] GA SIT-BIO (corrida 6, M42; D-SIT-8, C6-H6) — la sección «Presentación para el sitio» de
 * Configuración › «Mi perfil» y su validación pura (espejo del CHECK `Practitioner_bio_check`).
 *
 * Símbolos REALES: `MiPerfilPanel`, `SiteBioSection` y `parseSiteBio` / `normalizeSiteBio` / `siteBioLength`. Se
 * mockean la red (server actions) y el router.
 */
vi.mock("next/navigation", () => ({
  usePathname: () => "/configuracion",
  useSearchParams: () => new URLSearchParams(""),
  useRouter: () => ({ refresh: () => {}, push: () => {}, replace: () => {} }),
}));
vi.mock("@/lib/user-photo", () => ({
  uploadOwnPhoto: async () => ({ ok: true, data: { photoUrl: "/api/me/photo?v=2" } }),
  removeOwnPhoto: async () => ({ ok: true, data: undefined }),
  setOwnShowPhotoPublic: async (show: boolean) => ({ ok: true, data: { showPhotoPublic: show } }),
}));
vi.mock("@/lib/user-license", () => ({
  setOwnLicense: async () => ({ ok: true, data: { license: null, updatedAt: null } }),
}));
// GA SET-2PA: «Mi perfil» funde la firma (título y matrícula de la firma) y llama a esta action del server.
vi.mock("@/lib/practice-assets", () => ({
  updateOwnSignatureInfo: async () => ({ ok: true, data: {} }),
}));
const setOwnSiteBio = vi.fn(async (input: { bio: string | null }) => ({ ok: true as const, data: { bio: input.bio } }));
vi.mock("@/lib/practitioner-self-settings", () => ({ setOwnSiteBio: (i: { bio: string | null }) => setOwnSiteBio(i) }));

import { MiPerfilPanel, SiteBioSection } from "@/components/configuracion/panels/mi-perfil-panel";
import {
  SITE_BIO_COPY,
  SITE_BIO_MAX,
  normalizeSiteBio,
  parseSiteBio,
  siteBioLength,
} from "@/lib/practitioner-self-settings-schemas";
import { ConfirmProvider } from "@/components/ui/confirm-dialog";
import { ToastProvider } from "@/components/ui/toast";
import type { ConfiguracionMiPerfilData } from "@/lib/configuracion-page-loader";

const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
const wrap = (node: ReactNode) =>
  renderToStaticMarkup(
    <ToastProvider>
      <ConfirmProvider>{node}</ConfirmProvider>
    </ToastProvider>
  );

/** El loader suma `bio` a `attending` (handoff de SIT-BIO); el tipo ampliado compila antes y después. */
const perfil = (attends: boolean, bio: string | null = null): ConfiguracionMiPerfilData =>
  ({
    name: "Ana Gómez",
    photo: { url: null },
    attending: attends ? { showPhotoPublic: false, license: { license: null, updatedAt: null }, bio } : null,
  }) as ConfiguracionMiPerfilData;

describe("[GA-SIT-BIO] presentación para el sitio en «Mi perfil»", () => {
  it("[GA-SIT-BIO4] no aparece para quien no atiende (Secretaria, Titular que no atiende)", () => {
    const html = wrap(<MiPerfilPanel data={perfil(false)} />);
    expect(html).not.toContain('data-mi-perfil-section="presentacion"');
    expect(text(html)).not.toContain(SITE_BIO_COPY.section);
    expect(html).not.toContain("data-site-bio-form");
  });

  it("[GA-SIT-BIO5] quien atiende la ve con su texto, el contador contra el tope del CHECK y dónde se publica", () => {
    const html = wrap(<MiPerfilPanel data={perfil(true, "Osteópata 🦴")} />);
    expect(html).toContain('data-mi-perfil-section="presentacion"');
    expect(text(html)).toContain(SITE_BIO_COPY.section);
    expect(html).toContain("Osteópata 🦴</textarea>");
    // Contador en caracteres de Postgres: el emoji cuenta 1 (11, no 12).
    expect(text(html)).toContain(`11 / ${SITE_BIO_MAX}`);
    // D-SIT-8: el aviso de dónde se publica (solo con nivel Sitio) y que no es la del directorio.
    expect(text(html)).toContain(SITE_BIO_COPY.where);
    expect(SITE_BIO_COPY.where).toMatch(/solo si tiene el nivel Sitio/);
    expect(SITE_BIO_COPY.where).toMatch(/directorio/);
    // El contador describe al campo (aria-describedby), sin aria-live.
    const counterId = /id="([^"]+)" data-site-bio-count/.exec(html)?.[1];
    expect(counterId).toBeTruthy();
    expect(html).toMatch(new RegExp(`aria-describedby="[^"]*${counterId!.replace(/[:]/g, "\\:")}`));
    expect(html).not.toMatch(/data-site-bio-count[^>]*aria-live/);
    // Botón de guardar: sin cambios todavía.
    expect(text(html)).toContain("Sin cambios");
  });

  it("[GA-SIT-BIO6] modo lectura del consultorio: el campo bloqueado y sin botón (es un dato del consultorio)", () => {
    const html = wrap(<SiteBioSection initial="Hola" readOnly onDirtyChange={() => {}} />);
    expect(html).toMatch(/<textarea[^>]*disabled/);
    expect(text(html)).not.toContain(SITE_BIO_COPY.save);
    expect(text(html)).not.toContain("Sin cambios");
    // Sin presentación: arranca vacío y en 0.
    const empty = wrap(<SiteBioSection initial={null} onDirtyChange={() => {}} />);
    expect(empty).toContain('data-site-bio-form="empty"');
    expect(text(empty)).toContain(`0 / ${SITE_BIO_MAX}`);
  });

  it("[GA-SIT-BIO7] validación pura = el CHECK: 401 rechaza, 400 emojis entran, vacía o espacios = null", () => {
    expect(parseSiteBio("a".repeat(SITE_BIO_MAX))).toEqual({ ok: true, value: "a".repeat(SITE_BIO_MAX) });
    expect(parseSiteBio("a".repeat(SITE_BIO_MAX + 1))).toEqual({ ok: false, error: SITE_BIO_COPY.tooLong });
    expect(parseSiteBio("🦵".repeat(SITE_BIO_MAX))).toMatchObject({ ok: true });
    expect(siteBioLength("🦵🦵")).toBe(2);
    expect(parseSiteBio("   \n\t ")).toEqual({ ok: true, value: null });
    expect(parseSiteBio(null)).toEqual({ ok: true, value: null });
    expect(parseSiteBio(7)).toEqual({ ok: false, error: SITE_BIO_COPY.invalid });
    // Normaliza saltos, controles y líneas en blanco de más (lo mismo que guarda el server).
    expect(normalizeSiteBio(" Hola\r\n\r\n\r\n\r\nchau\u0007 ")).toBe("Hola\n\nchau");
    // Con espacios en los bordes cuenta lo que se guarda; el payload absurdo se corta antes de normalizar.
    expect(parseSiteBio(` ${"a".repeat(SITE_BIO_MAX)} `)).toMatchObject({ ok: true });
    expect(parseSiteBio("a".repeat(SITE_BIO_MAX * 4 + 1))).toEqual({ ok: false, error: SITE_BIO_COPY.tooLong });
    expect(setOwnSiteBio).not.toHaveBeenCalled();
  });
});
