"use client";

/**
 * BC1 · IMP-UI2b · §B.4: qué hacer con cada obra social del archivo (agrupadas por la misma clave que el catálogo:
 * «OSDE», «O.S.D.E.» y «Osde S.A.» son UNA decisión). Opciones por grupo:
 *   - «Vincular» a una obra social del consultorio;
 *   - «Crear en tu catálogo vinculada a X» (solo si el catálogo global la reconoce) — avisa «copago $ 0»;
 *   - «Dejar como texto» (el default de §B.4: el nombre queda en la cobertura y rige Particular);
 *   - «Particular (sin obra social)».
 *
 * Se guarda al elegir, como la asignación (sin toast; error → vuelve a lo guardado). `setImportInsurerMap` MEZCLA, así
 * que se manda solo el grupo que cambió. Los selects se apagan mientras hay una escritura en vuelo (compuerta
 * compartida): un segundo cambio rápido nunca se pierde.
 *
 * ~200 grupos en el archivo real: se muestran los primeros (los de más pacientes, el orden de `groupImportCoverages`)
 * y el resto detrás de «Ver N más», para que el paso no tape la vista previa.
 *
 * CF6d · C-QF-IMP10 «Aplicar a todas» (pedido de Martin: con ~200 obras sociales, elegir de a una era el cuello del
 * import): «Usar la sugerida» · «Dejar como texto» · «Particular (sin obra social)» en el encabezado. `useConfirm`
 * ANTES de `save.run` (CF5-ZF6), después un llamado a `setImportInsurerMap` por tramo de ≤ 2.000 (`bulkInsurerMaps` +
 * `runBulkInsurerApply`, puros y probados en `[CF6D-UC2..3]`); el server no cambia (valida todo o nada). Después se
 * cambia cualquier grupo como siempre. Es un grupo de botones con `aria-labelledby` «Aplicar a todas», no un <label>:
 * el e2e [IMP-E2E-1] encuentra el select de cada obra social con `getByLabel(/^galeno$/i)`.
 */
import { useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { setImportInsurerMap } from "@/lib/patient-import";
import type { ImportCoverageGroupView } from "@/lib/patient-import-types";
import { IMPORT_INSURER_COPY } from "@/lib/patient-import/copy";
import type { InsurerDecision } from "@/lib/patient-import/types";
import { COMMIT_COPY } from "./commit-copy";
import {
  bulkInsurerMaps,
  insurerOptionValue,
  insurerTally,
  parseInsurerOption,
  runBulkInsurerApply,
  staleSuggestionCount,
  type BulkInsurerMode,
} from "./commit-logic";
import { useImportCommit } from "./commit-provider";
import s from "./commit.module.css";

const VISIBLE = 6;

const BULK_MODES: { mode: BulkInsurerMode; label: string }[] = [
  { mode: "suggested", label: COMMIT_COPY.bulkSuggested },
  { mode: "text", label: IMPORT_INSURER_COPY.keepText },
  { mode: "none", label: IMPORT_INSURER_COPY.particular },
];

export function InsurerStep({
  version,
  groups,
  insurers,
}: {
  version: number;
  groups: ImportCoverageGroupView[];
  insurers: { id: string; name: string; active: boolean }[];
}) {
  const { batchId, save, version: currentVersion, setVersion, refresh } = useImportCommit();
  const confirm = useConfirm();
  // Parche optimista: lo elegido se ve al instante y vale hasta que el refresh trae la versión nueva (`at`). Un mapa
  // (no una sola clave) para que «Aplicar a todas» se vea en todas las filas a la vez.
  const [optimistic, setOptimistic] = useState<{ at: number; map: Record<string, InsurerDecision> } | null>(null);
  const [showAll, setShowAll] = useState(false);
  const bulkLabelId = useId();

  const decisionOf = (g: ImportCoverageGroupView): InsurerDecision =>
    (optimistic && optimistic.at === version ? optimistic.map[g.key] : undefined) ?? g.decision;
  const tally = insurerTally(groups.map(decisionOf));
  const visible = showAll ? groups : groups.slice(0, VISIBLE);
  const hidden = groups.length - visible.length;

  function choose(key: string, raw: string) {
    const decision = parseInsurerOption(raw);
    if (!decision || save.busy) return;
    setOptimistic({ at: version, map: { [key]: decision } });
    void save
      .run(
        async () => {
          const r = await setImportInsurerMap(batchId, { [key]: decision }, currentVersion());
          if (r.ok) {
            setVersion(r.data.version);
            refresh();
          }
          return r;
        },
        { key: "insurers" },
      )
      .then((o) => {
        if (o.kind !== "ok") setOptimistic(null);
      });
  }

  async function applyAll(mode: BulkInsurerMode) {
    if (save.busy || groups.length === 0) return;
    const live = insurers.map((i) => i.id);
    // CF5-ZF6: el diálogo va ANTES de `save.run` (adentro de la transition async quedaría colgado).
    const ok = await confirm({
      title: COMMIT_COPY.bulkConfirmTitle,
      message: COMMIT_COPY.bulkConfirmBody(mode, groups.length, mode === "suggested" ? staleSuggestionCount(groups, live) : 0),
      confirmLabel: COMMIT_COPY.bulkConfirmCta,
    });
    if (!ok) return;
    const maps = bulkInsurerMaps(groups, mode, live);
    setOptimistic({ at: version, map: Object.assign({}, ...maps) as Record<string, InsurerDecision> });
    const out = await save.run(
      async () => {
        const r = await runBulkInsurerApply({ batchId, maps, version: currentVersion, setVersion, send: setImportInsurerMap });
        // También con error: un tramo anterior pudo haber quedado guardado; la página muestra lo del server.
        refresh();
        return r;
      },
      // «En lote → toast» (reglas de `useSaveAction`); el error, en toast como el de cada fila (default).
      { key: `insurers-all-${mode}`, success: COMMIT_COPY.bulkDone },
    );
    if (out.kind !== "ok") setOptimistic(null);
  }

  return (
    <div className={s.insurers}>
      <p className={s.stepLead}>
        {IMPORT_INSURER_COPY.intro}{" "}
        <span className={s.muted}>{COMMIT_COPY.insurersSummary(groups.length, tally.link, tally.create, tally.text)}</span>
      </p>
      {groups.length > 1 ? (
        <div className={s.bulk} role="group" aria-labelledby={bulkLabelId}>
          <span className={s.bulkLabel} id={bulkLabelId}>{COMMIT_COPY.bulkLabel}</span>
          {BULK_MODES.map((b) => (
            <Button
              key={b.mode}
              type="button"
              variant="ghost"
              size="sm"
              disabled={save.busy}
              busy={save.isBusy(`insurers-all-${b.mode}`)}
              busyText={COMMIT_COPY.bulkBusy}
              onClick={() => void applyAll(b.mode)}
            >
              {b.label}
            </Button>
          ))}
        </div>
      ) : null}
      <dl className={s.legend}>
        <div>
          <dt>{IMPORT_INSURER_COPY.link}</dt>
          <dd>{COMMIT_COPY.insurerLinkHint}</dd>
        </div>
        <div>
          <dt>{IMPORT_INSURER_COPY.keepText}</dt>
          <dd>{IMPORT_INSURER_COPY.keepTextHint}</dd>
        </div>
        <div>
          <dt>{IMPORT_INSURER_COPY.particular}</dt>
          <dd>{COMMIT_COPY.insurerNoneHint}</dd>
        </div>
      </dl>
      <ul className={s.insurerList}>
        {visible.map((g) => (
          <InsurerRow
            key={g.key}
            group={g}
            decision={decisionOf(g)}
            insurers={insurers}
            disabled={save.busy}
            onChoose={(v) => choose(g.key, v)}
          />
        ))}
      </ul>
      {groups.length > VISIBLE ? (
        <button type="button" className={s.linkButton} onClick={() => setShowAll((v) => !v)} aria-expanded={showAll}>
          {showAll ? COMMIT_COPY.showFewerInsurers : COMMIT_COPY.showAllInsurers(hidden)}
        </button>
      ) : null}
    </div>
  );
}

function InsurerRow({
  group,
  decision,
  insurers,
  disabled,
  onChoose,
}: {
  group: ImportCoverageGroupView;
  decision: InsurerDecision;
  insurers: { id: string; name: string; active: boolean }[];
  disabled: boolean;
  onChoose: (value: string) => void;
}) {
  const selectId = useId();
  const hintId = useId();
  const others = group.spellings.map((x) => x.name).filter((n) => n !== group.label).slice(0, 3);
  // «Crear vinculada» solo existe si el catálogo global reconoció la obra social (la sugerencia la trae con su id).
  const create =
    decision.action === "CREATE" ? decision : group.suggestion.action === "CREATE" ? group.suggestion : null;
  const createName = group.targetName ?? group.label;
  // Por fila solo el aviso que cambia algo después (copago $ 0 al crear); qué significa cada opción se explica UNA vez
  // arriba: 200 filas repitiendo «Dejar como texto…» tapaban la lista.
  const hint = decision.action === "CREATE" ? COMMIT_COPY.insurerCreateHint : null;

  return (
    <li className={s.insurerRow}>
      <div className={s.insurerName}>
        <label htmlFor={selectId} className={s.insurerLabel}>
          {group.label}
        </label>
        <span className={s.insurerMeta}>
          {IMPORT_INSURER_COPY.rows(group.count)}
          {others.length ? ` · ${COMMIT_COPY.insurerAlsoWritten(others)}` : ""}
        </span>
      </div>
      <div className={s.insurerControl}>
        <select
          id={selectId}
          className={`k-input ${s.insurerSelect}`}
          value={insurerOptionValue(decision)}
          disabled={disabled}
          aria-describedby={hint ? hintId : undefined}
          onChange={(e) => onChoose(e.target.value)}
        >
          {insurers.length > 0 ? (
            <optgroup label={COMMIT_COPY.insurerLinkGroup}>
              {insurers.map((i) => (
                <option key={i.id} value={insurerOptionValue({ action: "LINK", insurerId: i.id })}>
                  {`${IMPORT_INSURER_COPY.link}: ${COMMIT_COPY.insurerLinkTo(i.name, i.active)}`}
                </option>
              ))}
            </optgroup>
          ) : null}
          {decision.action === "LINK" && !insurers.some((i) => i.id === decision.insurerId) ? (
            // La sugerida apunta a una que ya no está en la lista (se archivó entre la subida y ahora): que el select
            // muestre lo guardado en vez de saltar a otra opción; el server re-valida al guardar y al confirmar.
            <option value={insurerOptionValue(decision)}>{`${IMPORT_INSURER_COPY.link}: ${group.targetName ?? group.label}`}</option>
          ) : null}
          {create ? (
            <option value={insurerOptionValue(create)}>{IMPORT_INSURER_COPY.createLinked(createName)}</option>
          ) : null}
          <option value="text">{IMPORT_INSURER_COPY.keepText}</option>
          <option value="none">{IMPORT_INSURER_COPY.particular}</option>
        </select>
        {hint ? (
          <p id={hintId} className={s.hintWarn}>
            {hint}
          </p>
        ) : null}
      </div>
    </li>
  );
}
