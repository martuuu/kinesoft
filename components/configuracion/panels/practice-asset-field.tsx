"use client";

/**
 * [FC-3i] Logo del consultorio (General, `tenant.sensitive`) y firma propia («Mis fichas»): elegir una imagen, ver la
 * vista previa, cambiarla o quitarla (C-FC9). Un solo componente para los dos porque la máquina es la misma. Viaja
 * SOLO en el chunk de «Mis fichas»: General lo pide por `next/dynamic` al mismo módulo (`LogoAssetField` de
 * fichas-panel.tsx). Importarlo estático desde los dos paneles hacía que webpack armara un chunk compartido más
 * (este archivo + `lib/file-sniff` + el copy): cada chunk nuevo suma ~20 B al runtime de TODAS las rutas, y /agenda
 * no tiene margen (handoff de FC-3i1).
 *
 * Por qué así:
 *  - Chequeo en el cliente ANTES de subir: tamaño/tipo (`precheckPracticeAssetFile`) y después magic bytes y
 *    dimensiones con el MISMO `checkPracticeAsset` de la action (`lib/file-sniff.ts`, puro). Un SVG renombrado o una
 *    foto de 4000 px se frenan acá sin viajar; la action lo repite (es la barrera).
 *  - `expectedUpdatedAt` (C-FC9 lo acepta opcional): viaja el `updatedAt` que conocemos; si otra pestaña lo cambió
 *    la action responde conflicto y no se pisa. Después de subir se guarda el `updatedAt` nuevo que devuelve.
 *  - La vista previa es una URL firmada de 60 s (`getPracticeAssetPreviewUrl`): se pide al montar y después de cada
 *    cambio, nunca en el SSR (no hace falta para pintar la página y vencería en el HTML cacheado).
 *  - Quitar pide confirmación (`useConfirm`): las fichas que se impriman desde ahora salen sin la imagen.
 */
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { useSaveAction } from "@/hooks/use-save-action";
import { FICHAS_SETTINGS_COPY as COPY } from "./fichas-settings-copy";
import { checkPracticeAsset, type PracticeAssetKind } from "@/lib/file-sniff";
import {
  getPracticeAssetPreviewUrl,
  removeOwnSignature,
  removeTenantLogo,
  uploadOwnSignature,
  uploadTenantLogo,
} from "@/lib/practice-assets";
import { PRACTICE_ASSET_ACCEPT, precheckPracticeAssetFile } from "./mis-fichas-logic";

export type PracticeAssetState = { has: boolean; updatedAt: string | null };

type Msg = { tone: "ok" | "err"; text: string } | null;

export function PracticeAssetField({
  kind,
  initial,
  label,
  hint,
  formatHint,
  disabled = false,
}: {
  kind: PracticeAssetKind;
  initial: PracticeAssetState;
  label: string;
  hint: string;
  /** Formato aceptado, literal de C-FC9 («Subí el logo en PNG o JPG (hasta 1 MB).»). */
  formatHint: string;
  /** Soporte o modo lectura: se ve, no se cambia. */
  disabled?: boolean;
}) {
  const [state, setState] = useState<PracticeAssetState>(initial);
  const [preview, setPreview] = useState<string | null>(null);
  const [previewFailed, setPreviewFailed] = useState(false);
  // Solo lo que NO sale de `save`: el chequeo rápido del cliente (antes de la action) y el «Imagen guardada.» de la
  // subida. Los errores de la action (y los de la red) los pinta `save.error` (inline).
  const [msg, setMsg] = useState<Msg>(null);
  // CF5-V (§32, diseño UX §1d): subir y quitar pasan por `useSaveAction`. Antes era un `useTransition` con try/catch a
  // mano y un `op` para saber qué botón decía «Subiendo…»; ahora la `key` de cada operación lo dice desde el MISMO
  // clic (`isBusy`), un doble clic no dispara dos subidas y un throw nunca llega al error boundary. Re-render (regla
  // (d) de §1d): el `updatedAt` que devuelve el server se guarda acá (vista previa y próximo `expectedUpdatedAt`); la
  // barra de arriba y la sede se refrescan por la revalidación de la action (solo si salió bien, [CF5-V1]).
  const save = useSaveAction({ errorTo: "inline" });
  const busy = save.busy;
  const inputRef = useRef<HTMLInputElement>(null);
  const confirm = useConfirm();
  const inputId = `practice-asset-${kind}`;

  // Vista previa: al montar y cada vez que cambia la imagen (`updatedAt` nuevo). Sin imagen no se pide nada.
  useEffect(() => {
    let alive = true;
    setPreviewFailed(false);
    if (!state.has) {
      setPreview(null);
      return;
    }
    void getPracticeAssetPreviewUrl(kind)
      .then((r) => {
        if (!alive) return;
        if (r.ok) setPreview(r.data.url);
        else setPreviewFailed(true);
      })
      .catch(() => alive && setPreviewFailed(true));
    return () => {
      alive = false;
    };
  }, [kind, state.has, state.updatedAt]);

  const clearInput = () => {
    if (inputRef.current) inputRef.current.value = "";
  };

  const onFile = async (file: File | undefined) => {
    if (!file || save.busy) return;
    setMsg(null);
    save.clearError();
    const quick = precheckPracticeAssetFile(kind, file);
    if (quick) {
      setMsg({ tone: "err", text: quick });
      clearInput();
      return;
    }
    const out = await save.run(
      async () => {
        const bytes = new Uint8Array(await file.arrayBuffer());
        const checked = checkPracticeAsset(kind, bytes, file.type);
        if (!checked.ok) return { ok: false as const, error: checked.error };
        const fd = new FormData();
        fd.set("file", file);
        fd.set("expectedUpdatedAt", state.updatedAt ?? "");
        return kind === "logo" ? uploadTenantLogo(fd) : uploadOwnSignature(fd);
      },
      // Editor en línea que queda abierto (§1d): sin toast, el «Imagen guardada.» de abajo y la vista previa nueva.
      { key: "upload" }
    );
    clearInput();
    if (out.kind !== "ok") return;
    setState({ has: true, updatedAt: out.data.updatedAt });
    setMsg({ tone: "ok", text: COPY.uploaded });
  };

  const onRemove = async () => {
    if (save.busy) return;
    const ok = await confirm({
      title: kind === "logo" ? COPY.removeLogoTitle : COPY.removeSignatureTitle,
      message: kind === "logo" ? COPY.removeLogoMessage : COPY.removeSignatureMessage,
      confirmLabel: COPY.remove,
      cancelLabel: COPY.cancel,
      tone: "danger",
    });
    if (!ok) return;
    setMsg(null);
    save.clearError();
    // Quitar = borrar (§1d): toast. Sin texto inline de éxito (se veían los dos).
    const out = await save.run(() => (kind === "logo" ? removeTenantLogo() : removeOwnSignature()), {
      key: "remove",
      success: COPY.removed,
    });
    if (out.kind === "ok") setState({ has: false, updatedAt: null });
  };

  const uploadText = state.has ? COPY.replace : COPY.upload;
  const errorText = msg?.tone === "err" ? msg.text : save.error;
  const okText = !errorText && msg?.tone === "ok" ? msg.text : null;

  return (
    <div data-practice-asset={kind} style={{ display: "grid", gap: 10 }}>
      <div>
        {/* [T4-Z] Título de la Card (sin eyebrow arriba que lo repita), mismo estilo que «Carpeta de respaldo». */}
        <h3 id={`${inputId}-label`} style={{ margin: 0, fontSize: 15, fontWeight: 600, color: "var(--navy-900)" }}>
          {label}
        </h3>
        <div style={{ fontSize: 13, color: "var(--navy-500)", marginTop: 4, lineHeight: 1.45 }}>
          {hint} {formatHint}
        </div>
      </div>
      <div style={{ display: "flex", alignItems: "center", gap: 14, flexWrap: "wrap" }}>
        <div
          style={{
            width: 160,
            height: 80,
            borderRadius: "var(--r-md)",
            border: "1px dashed var(--navy-100)",
            background: "var(--card-bg)",
            display: "grid",
            placeItems: "center",
            overflow: "hidden",
            flex: "none",
          }}
        >
          {state.has && preview ? (
            // Imagen privada por URL firmada de 60 s: `next/image` no aplica (no se optimiza ni se cachea).
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={preview}
              alt={COPY.previewAlt(label)}
              style={{ maxWidth: "100%", maxHeight: "100%", objectFit: "contain" }}
            />
          ) : (
            <span style={{ fontSize: 12, color: "var(--navy-500)", padding: 8, textAlign: "center" }}>
              {state.has ? (previewFailed ? COPY.previewUnavailable : COPY.previewLoading) : COPY.noImage}
            </span>
          )}
        </div>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <input
            ref={inputRef}
            id={inputId}
            type="file"
            accept={PRACTICE_ASSET_ACCEPT}
            disabled={disabled || busy}
            onChange={(e) => void onFile(e.target.files?.[0])}
            style={{ position: "absolute", width: 1, height: 1, opacity: 0, pointerEvents: "none" }}
            tabIndex={-1}
            aria-hidden="true"
          />
          {/* [T4-Z] `size="sm"`: 44 px en mobile (`.k-btn-sm`). El `aria-label` nombra el campo: en «Mis fichas»
              conviven el logo y la firma, y dos «Quitar» sueltos no se distinguen. */}
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={disabled || busy}
            busy={save.isBusy("upload")}
            busyText={COPY.uploading}
            aria-label={`${save.isBusy("upload") ? COPY.uploading : uploadText}: ${label}`}
            onClick={() => inputRef.current?.click()}
          >
            {uploadText}
          </Button>
          {state.has && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={disabled || busy}
              busy={save.isBusy("remove")}
              busyText={COPY.removing}
              aria-label={`${save.isBusy("remove") ? COPY.removing : COPY.remove}: ${label}`}
              onClick={() => void onRemove()}
            >
              {COPY.remove}
            </Button>
          )}
        </div>
      </div>
      {(errorText || okText) && (
        <div
          role={errorText ? "alert" : "status"}
          style={{ fontSize: 12.5, fontWeight: 600, color: errorText ? "var(--danger-fg)" : "var(--success-fg)" }}
        >
          {errorText ?? okText}
        </div>
      )}
    </div>
  );
}
