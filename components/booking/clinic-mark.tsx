"use client";

/**
 * PP (UI-TRN-BR, decisión 4 de Martin): la marca del CONSULTORIO arriba del turnero y de su resultado. Con logo
 * (`/<slug>/logo`, la ruta pública propia) va el logo; sin logo, o mientras carga, o si la ruta da 404, el monograma de
 * siempre. Nunca el logo de la plataforma al lado: el crédito de la plataforma va en texto chico al pie
 * (`PlatformCredit`).
 *
 * Por qué cliente: el resultado del turnero solo conoce el slug (el estado público del turno no trae el logo) y pide la
 * ruta sin `?v`, que responde 308 a la versión vigente o 404 si el consultorio no subió logo. Un `<img>` roto no puede
 * quedar en la marca: las iniciales se ven hasta que el logo cargó de verdad (`onLoad`, o `complete` + `naturalWidth`
 * si cargó antes de hidratar) y el `<img>` se saca si falla. Sin JS se ven las iniciales (el `<img>` arranca oculto).
 * El nombre del consultorio va al lado en texto: logo e iniciales son decorativos (`alt=""`, `aria-hidden`).
 */
import { useEffect, useRef, useState } from "react";
import { clinicBrand } from "@/lib/portal-branding";

export function ClinicMark({
  name,
  logoUrl,
  monoClassName,
  size,
}: {
  name: string;
  logoUrl?: string | null;
  /** Clase del monograma de la superficie (`navMono` del wizard, `mono` del resultado). */
  monoClassName: string;
  /** Alto de la marca en px (el monograma es cuadrado; el logo, hasta 4 veces más ancho). */
  size: number;
}) {
  const brand = clinicBrand({ name, logoUrl });
  const [state, setState] = useState<"loading" | "ok" | "failed">("loading");
  const img = useRef<HTMLImageElement>(null);
  useEffect(() => {
    const el = img.current;
    // Cargó (o falló) antes de que React enganchara `onLoad`/`onError`: el evento ya pasó.
    if (el?.complete) setState(el.naturalWidth > 0 ? "ok" : "failed");
  }, []);
  const showLogo = !!brand.logoUrl && state !== "failed";
  return (
    <>
      {state !== "ok" && brand.initials && (
        <span className={monoClassName} aria-hidden="true">
          {brand.initials}
        </span>
      )}
      {showLogo && (
        // eslint-disable-next-line @next/next/no-img-element -- ruta propia con cache de un año; next/image no suma nada acá
        <img
          ref={img}
          src={brand.logoUrl!}
          alt=""
          aria-hidden="true"
          data-clinic-logo=""
          height={size}
          onLoad={() => setState("ok")}
          onError={() => setState("failed")}
          style={
            state === "ok"
              ? { height: size, width: "auto", maxWidth: size * 4, objectFit: "contain", flex: "none" }
              : // Oculto y fuera del flujo hasta que cargó: sin ícono roto ni salto con las iniciales al lado.
                { position: "absolute", width: 1, height: 1, opacity: 0, pointerEvents: "none" }
          }
        />
      )}
    </>
  );
}
