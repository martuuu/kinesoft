"use client";

/**
 * BC1 · IMP-UI2b: UN `useSaveAction` y UNA versión del lote para todo lo que escribe esta sesión en la página
 * (asignación, obras sociales, descartar, confirmar y deshacer).
 *
 * Por qué compartido (mismo porqué que `ReviewSaveProvider` de IMP-UI2a): cada escritura sube `version` y la siguiente
 * tiene que mandar la nueva. Con un hook por tarjeta, cambiar la obra social mientras la asignación todavía se está
 * refrescando saldría con la versión vieja («Alguien más cambió esta importación»). Con uno solo, `busy` deshabilita
 * todos los controles hasta que se pinta el árbol nuevo, y la versión que devolvió el server queda en un ref.
 *
 * `router.refresh()`: las actions de import NO hacen `revalidatePath` (el lote no es una ruta cacheada; solo el
 * deshacer revalida al terminar), así que sin refresh la página seguiría mostrando lo de antes.
 */
import { createContext, useContext, useEffect, useRef, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { useSaveAction, type SaveAction } from "@/hooks/use-save-action";

type ImportCommitCtx = {
  batchId: string;
  save: SaveAction;
  /** La versión más nueva conocida (prop del server después del refresh, o la que devolvió la última escritura). */
  version(): number;
  setVersion(v: number): void;
  /** Volver a pintar la página con lo del server (las actions de import no revalidan). */
  refresh(): void;
};

const Ctx = createContext<ImportCommitCtx | null>(null);

export function ImportCommitProvider({ batchId, version, children }: { batchId: string; version: number; children: ReactNode }) {
  const router = useRouter();
  const save = useSaveAction();
  const versionRef = useRef(version);
  useEffect(() => {
    if (version > versionRef.current) versionRef.current = version;
  }, [version]);

  // Sin `useMemo`: `save.busy` cambia en cada guardado y los controles TIENEN que re-pintarse con él.
  const value: ImportCommitCtx = {
    batchId,
    save,
    version: () => versionRef.current,
    setVersion: (v) => {
      if (v > versionRef.current) versionRef.current = v;
    },
    refresh: () => {
      // refresh-ok: las actions de import no revalidan (el lote no es una ruta cacheada); sin esto la página no cambia.
      router.refresh();
    },
  };
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

/**
 * La vista previa de IMP-UI2a (`ReviewSaveProvider`) vive ADENTRO de este provider en la página del lote. Revisión de
 * W3: con dos `useSaveAction` y dos refs de versión, una decisión de conflicto subía `version` en el ref de la vista
 * previa y, hasta que el refresh traía la prop nueva, cambiar la asignación u «Importar» salía con la versión vieja
 * («Alguien más cambió esta importación») y «Importar» no se apagaba mientras se guardaba la decisión. Con esto la vista
 * previa usa la MISMA compuerta y la MISMA versión cuando está montada acá (afuera, como en sus tests, usa la suya).
 */
export function useOptionalImportCommit(): ImportCommitCtx | null {
  return useContext(Ctx);
}

export function useImportCommit(): ImportCommitCtx {
  const ctx = useContext(Ctx);
  if (!ctx) throw new Error("ImportCommitProvider falta arriba de los controles de la importación");
  return ctx;
}

/**
 * Mientras confirma o deshace, la vista previa (de IMP-UI2a, que tiene su propio guardado) queda quieta: un
 * `<fieldset disabled>` apaga todos sus botones y selects sin tocar ese componente. Una decisión en el medio de un
 * tramo la rechazaría el server igual («Esa decisión no corresponde…»); así ni se ofrece.
 */
export function CommitLock({ children, className }: { children: ReactNode; className?: string }) {
  const { save } = useImportCommit();
  return (
    <fieldset disabled={save.busy} aria-busy={save.busy || undefined} className={className}>
      {children}
    </fieldset>
  );
}
