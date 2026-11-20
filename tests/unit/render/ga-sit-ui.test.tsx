import { describe, it, expect, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

/**
 * [GA-SIT-UI] La imagen lateral de Base «Partida» en «Sitio web» (`site-images/base-side-image.tsx`). Render estático
 * del componente real; las actions de imágenes (la red), el toast y el confirm, reemplazados.
 * [UI3] (reordenar la galería) no aplica: la galería es de los estilos diferidos (recorte del 21-nov).
 */
vi.mock("@/lib/clinic-site-images", () => ({ uploadSiteImage: vi.fn(), removeSiteImage: vi.fn() }));
vi.mock("@/components/ui/toast", () => ({
  useToast: () => ({ success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn(), show: vi.fn(), dismiss: vi.fn() }),
}));
vi.mock("@/components/ui/confirm-dialog", () => ({ useConfirm: () => vi.fn(async () => true), useOptionalConfirm: () => vi.fn(async () => true) }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }), usePathname: () => "/configuracion" }));

import { BASE_SIDE_COPY, BaseSideImage, siteImagePickError } from "@/components/configuracion/panels/site-images/base-side-image";
import type { SiteImageDTO } from "@/lib/clinic-site-images-internal";

const img: SiteImageDTO = { id: "a".repeat(24), kind: "BASE_SIDE", width: 1600, height: 1600, focusX: 50, focusY: 50, previewUrl: "https://x.test/s.jpg" };
const render = (p: Partial<React.ComponentProps<typeof BaseSideImage>> = {}) =>
  renderToStaticMarkup(<BaseSideImage image={null} logoBoxed={false} hasLogo onChange={() => {}} {...p} />);

describe("[GA-SIT-UI] imagen lateral de «Partida»", () => {
  it("[GA-SIT-UI2] elegir: tipo, peso y medida mínima se avisan antes de recortar", () => {
    expect(siteImagePickError({ type: "image/jpeg", size: 1000 }, { width: 1200, height: 1600 })).toBeNull();
    expect(siteImagePickError({ type: "image/jpeg", size: 1000 }, { width: 1199, height: 3000 })).toBe(
      "La imagen es muy chica: tiene que medir al menos 1200 × 1200 px."
    );
    expect(siteImagePickError({ type: "image/gif", size: 1000 }, { width: 2000, height: 2000 })).toMatch(/PNG, JPEG o WEBP/);
    expect(siteImagePickError({ type: "image/png", size: 25 * 1024 * 1024 }, { width: 2000, height: 2000 })).toMatch(/20 MB/);
    expect(siteImagePickError({ type: "image/png", size: 10 }, null)).toMatch(/No pudimos abrir/);
  });

  it("[GA-SIT-UI4] sin imagen: el color del consultorio y los requisitos; con logo JPG, el aviso del recuadro", () => {
    const empty = render();
    expect(empty).toContain(BASE_SIDE_COPY.empty);
    expect(empty).toContain("1200 × 1200 px");
    expect(empty).toContain(`>${BASE_SIDE_COPY.upload}<`);
    expect(empty).not.toContain('data-testid="base-side-logo-note"');
    expect(empty).toContain('accept="image/png,image/jpeg,image/webp"');

    const png = render({ image: img });
    expect(png).toContain('src="https://x.test/s.jpg"');
    expect(png).toContain(BASE_SIDE_COPY.logoNote);
    expect(png).toContain(`>${BASE_SIDE_COPY.remove}<`);

    const jpg = render({ image: img, logoBoxed: true });
    expect(jpg).toContain(BASE_SIDE_COPY.logoJpg);
    expect(jpg).not.toContain(BASE_SIDE_COPY.logoNote);

    // Sin logo no hay nada que avisar.
    expect(render({ image: img, hasLogo: false })).not.toContain('data-testid="base-side-logo-note"');
  });
});
