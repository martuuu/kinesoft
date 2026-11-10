"use client";

/**
 * Plataforma → Catálogo → Importaciones: bitácora de `scripts/catalog-import.ts
 * --apply` (CatalogImportRun). Solo lectura: el import lo corre Martin desde la
 * terminal (dry-run por defecto); acá se ve qué entró, cuándo y con cuántos
 * conflictos. Cliente para formatear fechas en hora AR de forma uniforme y para
 * el botón "Refrescar catálogo": el script corre fuera de Next y no invalida el
 * cache de los consultorios (`tags.catalog()`); sin el botón, lo importado
 * aparece en los pickers recién cuando vence el ttl (1 h).
 */
import type { CSSProperties } from "react";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { usePlatformSave } from "@/components/plataforma/use-platform-save";
import { refreshCatalogCache } from "@/lib/catalog-admin";
import type { CatalogImportRunRow } from "@/lib/catalog-admin-types";
import { formatARDateTime } from "@/components/plataforma/catalog/catalog-copy";
import table from "@/components/plataforma/responsive-table.module.css";

const COLS = "150px minmax(180px,1.6fr) 110px 70px 70px 70px 90px minmax(110px,1fr)";
/** B4b: grilla compartida de Plataforma (cards con rótulos bajo 768, tabla con scroll propio desde 768). */
const TABLE_VARS = { "--pt-cols": COLS, "--pt-min-w": "880px" } as CSSProperties;
const HEADS = ["Fecha", "Archivo", "Tipo", "Nuevas", "Act.", "Omit.", "Conflictos", "Corrió"] as const;

export function ImportRunsClient({ runs }: { runs: CatalogImportRunRow[] }) {
  return (
    <div style={{ display: "grid", gap: 12 }}>
      <RefreshCatalogBar />
      <RunsTable runs={runs} />
    </div>
  );
}

function RefreshCatalogBar() {
  // CF5-Y: por el hook (un throw adentro de la transition async tiraba la pantalla al error boundary). Sin re-render
  // propio: refresca la caché que leen los consultorios, no esta tabla.
  const save = usePlatformSave();
  const refresh = () =>
    void save.run(() => refreshCatalogCache(), {
      errorTitle: "No se pudo refrescar el catálogo",
      success: { title: "Catálogo refrescado", description: "Los consultorios ya ven lo último que se importó." },
    });
  return (
    <Card className={table.tapScope} style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, flexWrap: "wrap" }}>
      <div style={{ fontSize: 12.5, color: "var(--navy-700)", maxWidth: 560 }}>
        Después de correr el import con <span className="k-mono">--apply</span>, refrescá el catálogo para que los
        consultorios vean los cambios ya (si no, tardan hasta una hora).
      </div>
      <Button type="button" variant="ghost" onClick={refresh} busy={save.isBusy()} busyText="Refrescando…">
        Refrescar catálogo
      </Button>
    </Card>
  );
}

function RunsTable({ runs }: { runs: CatalogImportRunRow[] }) {
  return (
    <Card style={{ padding: 0, overflow: "hidden" }}>
      <div className={table.scroller} style={TABLE_VARS}>
        <div className={table.inner}>
          <div
            className={table.head}
            style={{
              gap: 12,
              padding: "10px 16px",
              borderBottom: "1px solid rgba(15,30,51,0.07)",
              background: "rgba(246,249,253,0.6)",
            }}
          >
            {HEADS.map((h) => (
              <span key={h} style={headStyle}>
                {h}
              </span>
            ))}
          </div>
          {runs.length === 0 ? (
            <div style={{ padding: "44px 20px", textAlign: "center", fontSize: 13.5, color: "var(--navy-700)", fontWeight: 600 }}>
              Todavía no se corrió ningún import con --apply.
            </div>
          ) : (
            runs.map((r) => (
              <div
                key={r.id}
                className={table.row}
                style={{
                  gap: 12,
                  padding: "10px 16px",
                  alignItems: "center",
                  borderBottom: "1px solid rgba(15,30,51,0.045)",
                  fontSize: 12.5,
                  color: "var(--navy-700)",
                }}
              >
                <span className="k-mono" style={{ fontSize: 11.5 }}>
                  {formatARDateTime(r.ranAt)}
                </span>
                <span data-label="Archivo" className={table.wide} style={{ minWidth: 0, overflowWrap: "anywhere" }}>
                  <span style={{ fontWeight: 600, color: "var(--navy-900)" }}>{r.file}</span>
                  <span
                    className="k-mono"
                    title={r.sha256}
                    style={{ display: "block", fontSize: 10.5, color: "var(--navy-300)" }}
                  >
                    {r.sha256.slice(0, 12)}
                  </span>
                </span>
                <span data-label="Tipo">{r.kind}</span>
                <span data-label="Nuevas" className="k-mono">{r.created}</span>
                <span data-label="Actualizadas" className="k-mono">{r.updated}</span>
                <span data-label="Omitidas" className="k-mono">{r.skipped}</span>
                <span data-label="Conflictos" className="k-mono" style={{ color: r.conflictCount ? "var(--danger-fg)" : "var(--navy-300)", fontWeight: r.conflictCount ? 700 : 400 }}>
                  {r.conflictCount}
                </span>
                <span data-label="Corrió" style={{ fontSize: 12, color: "var(--navy-500)" }}>{r.ranBy ?? "—"}</span>
              </div>
            ))
          )}
        </div>
      </div>
    </Card>
  );
}

const headStyle: React.CSSProperties = {
  // PF1.2 (C-PF5.6): rótulo de tabla `nowrap` y navy-500 (navy-300 no llegaba a AA). 11 px y no `--fs-xs`: con
  // las columnas fijas, «PRESCRIPCIÓN» en mayúsculas a 12 px pasaba los 96 px de su columna.
  fontSize: 11,
  fontWeight: 700,
  letterSpacing: "0.06em",
  textTransform: "uppercase",
  color: "var(--navy-500)",
  whiteSpace: "nowrap",
};
