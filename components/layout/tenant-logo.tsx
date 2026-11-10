"use client";

/**
 * CF3 (BR-L): el logo del consultorio en el chrome y en `/elegir-consultorio`. Caja de tamaño FIJO (`width`/`height` +
 * `flex: none`): nada se corre cuando llega la imagen.
 *
 * - `alt` vacío por default: casi siempre el nombre del consultorio ya está escrito al lado (o en el `aria-label` del
 *   botón). Donde no lo está (riel, barra móvil) se pasa el nombre.
 * - Si la imagen no carga (Storage caído, logo borrado en otra pestaña) se pinta `fallback`. Un error ANTES de hidratar
 *   no dispara `onError` de React: se mira `complete && naturalWidth === 0` al montar.
 * - `<img>` y no `next/image`: es una ruta propia con cache privada inmutable por versión (`?v`); el optimizador la
 *   pediría desde el server sin las cookies de la sesión (401).
 *
 * Dos variantes:
 * - `tile` (la de CF3): cuadrado de `size` con fondo blanco y borde suave, para las filas de la lista de consultorios y
 *   `/elegir-consultorio` (un logo con transparencia sobre el vidrio se perdía).
 * - `wordmark` (MB2-BRAND, C-MB2-BRAND + E5; prototipo `design_source/mb2/marca.html`): la marca del shell del equipo,
 *   donde el logo del consultorio REEMPLAZA al de la plataforma (D-MB2-8). Caja de 160×32 expandido (sidebar, topbar,
 *   barra móvil) o 40×40 contraído (riel), `object-fit: contain`, sin fondo (como el prototipo). Un logo horizontal
 *   llena la caja; uno **cuadrado** (proporción < 2:1) en 160×32 quedaba chiquito y sin contexto, así que va a 32×32
 *   con el nombre del consultorio en texto al lado (E5).
 *
 * Por qué se mide al cargar y no se guarda: el modelo no tiene la proporción (`Tenant.logoStorageKey` +
 * `logoUpdatedAt`, ADR-038; las medidas solo quedan en el payload de auditoría de la subida) y MB2 no tiene migración.
 * Sin CLS igual: la caja reservada no cambia nunca (160×32), y con `object-position: left center` un logo cuadrado ya
 * se pinta a 32×32 pegado a la izquierda ANTES de medirlo; medir solo encoge el `<img>` a lo que ya se veía y suma el
 * nombre en el hueco que estaba vacío. La medida queda en memoria por URL (`?v` cambia con cada logo nuevo) para que
 * un remontaje (contraer/expandir, abrir «Más») pinte directo la forma correcta.
 */
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";

/** Proporción ancho/alto debajo de la cual el logo se trata como cuadrado (E5: «proporción < 2:1»). */
export const SQUARE_LOGO_MAX_RATIO = 2;

/** Puro: ¿el logo es «cuadrado» (más alto que 2:1)? Medidas inválidas (0, NaN) → no: queda como horizontal. */
export function isSquareLogo(width: number, height: number): boolean {
  if (!(width > 0) || !(height > 0)) return false;
  return width / height < SQUARE_LOGO_MAX_RATIO;
}

/** Forma medida por URL del logo (la URL lleva la versión: un logo nuevo es otra clave). */
const shapeBySrc = new Map<string, boolean>();

/** Lo que hace el `onLoad` del `<img>`: guarda si el logo de esa URL es cuadrado. Exportada para el render test. */
export function rememberLogoShape(src: string, naturalWidth: number, naturalHeight: number): boolean {
  const square = isSquareLogo(naturalWidth, naturalHeight);
  shapeBySrc.set(src, square);
  return square;
}

export const WORDMARK_BOX = { width: 160, height: 32 } as const;
export const RAIL_BOX = 40;
/** Lado del logo cuadrado dentro de la caja de 160×32 (E5). */
const SQUARE_IN_WORDMARK = 32;

export function TenantLogo({
  src,
  size,
  alt = "",
  title,
  fallback = null,
  variant = "tile",
  collapsed = false,
  name = "",
}: {
  src: string;
  /** Lado de la variante `tile`. La `wordmark` usa sus cajas fijas (160×32 / 40×40). */
  size: number;
  alt?: string;
  title?: string;
  fallback?: ReactNode;
  variant?: "tile" | "wordmark";
  /** `wordmark` contraído (riel / sidebar contraído): caja de 40×40, nunca con el nombre al lado. */
  collapsed?: boolean;
  /** `wordmark`: nombre del consultorio, para el texto al lado del logo cuadrado y como `alt` del horizontal. */
  name?: string;
}) {
  const [failed, setFailed] = useState<string | null>(null);
  // Se lee la forma del mapa en cada render; esto solo fuerza el re-render cuando se midió.
  const [, setMeasured] = useState(0);
  const ref = useRef<HTMLImageElement | null>(null);
  const isWordmark = variant === "wordmark";
  const measure = (img: HTMLImageElement) => {
    if (!isWordmark || collapsed) return;
    const before = shapeBySrc.get(src);
    const square = rememberLogoShape(src, img.naturalWidth, img.naturalHeight);
    if (before !== square) setMeasured((n) => n + 1);
  };
  useEffect(() => {
    const img = ref.current;
    if (!img || !img.complete) return;
    if (img.naturalWidth === 0) setFailed(src);
    // Cargó antes de hidratar: el `onLoad` de React no corrió.
    else measure(img);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `measure` depende de src/variant/collapsed, ya en deps
  }, [src, isWordmark, collapsed]);
  if (failed === src) return <>{fallback}</>;

  if (!isWordmark) {
    return (
      // eslint-disable-next-line @next/next/no-img-element -- ruta propia con cookies de sesión y cache inmutable (ver cabecera)
      <img
        ref={ref}
        src={src}
        alt={alt}
        title={title}
        width={size}
        height={size}
        decoding="async"
        onError={() => setFailed(src)}
        data-tenant-logo
        style={{
          width: size,
          height: size,
          flex: "none",
          display: "block",
          boxSizing: "border-box",
          objectFit: "contain",
          borderRadius: "var(--r-md)",
          background: "#fff",
          border: "1px solid rgba(15,30,51,0.08)",
        }}
      />
    );
  }

  const square = !collapsed && shapeBySrc.get(src) === true;
  const boxW = collapsed ? RAIL_BOX : WORDMARK_BOX.width;
  const boxH = collapsed ? RAIL_BOX : WORDMARK_BOX.height;
  const imgW = square ? SQUARE_IN_WORDMARK : boxW;
  const imgH = square ? SQUARE_IN_WORDMARK : boxH;
  const showName = square && !!name;
  return (
    <span
      data-shell-brand
      data-logo-shape={collapsed ? "rail" : square ? "square" : "wide"}
      style={{
        width: boxW,
        height: boxH,
        flex: "none",
        display: "flex",
        alignItems: "center",
        justifyContent: collapsed ? "center" : "flex-start",
        gap: 8,
        minWidth: 0,
        overflow: "hidden",
      }}
    >
      {/* eslint-disable-next-line @next/next/no-img-element -- ruta propia con cookies de sesión y cache inmutable (ver cabecera) */}
      <img
        ref={ref}
        src={src}
        // Con el nombre escrito al lado, alt vacío (no se lee dos veces); si no, el nombre del consultorio.
        alt={showName ? "" : alt || name}
        title={title}
        width={imgW}
        height={imgH}
        decoding="async"
        onLoad={(e) => measure(e.currentTarget)}
        onError={() => setFailed(src)}
        data-tenant-logo
        style={{
          width: imgW,
          height: imgH,
          flex: "none",
          display: "block",
          objectFit: "contain",
          objectPosition: collapsed ? "center" : "left center",
        }}
      />
      {showName && (
        <span data-shell-brand-name title={name} style={NAME_STYLE}>
          {name}
        </span>
      )}
    </span>
  );
}

/** Mismo tono que el nombre del prototipo (`.tname` de marca.html): 15/700, se corta con «…» si no entra. */
const NAME_STYLE: CSSProperties = {
  minWidth: 0,
  fontSize: 15,
  fontWeight: 700,
  letterSpacing: "-0.015em",
  lineHeight: 1.2,
  color: "var(--navy-900)",
  whiteSpace: "nowrap",
  overflow: "hidden",
  textOverflow: "ellipsis",
};
