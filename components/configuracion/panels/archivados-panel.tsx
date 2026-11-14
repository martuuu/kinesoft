"use client";

/**
 * BC4 W3 · ARC-U-CFG · Configuración → «Archivados» (`wip-20/bc-design-arc.md` C-ARC2, C-ARC3, C-ARC5; ADR-050).
 *
 * «En la app nada se borra en duro» (C-ARC6): lo que se archiva desde cada pantalla (turnos, archivos, servicios,
 * obras sociales, diagnósticos, plantillas, ejercicios, excepciones, bloqueos, equipo) aparece acá y se restaura.
 *
 * Presupuesto (C-ARC3, brief BC4): este panel es un chunk `next/dynamic` de `configuracion-client.tsx` y NO recibe
 * nada del loader de la página: +0 sentencias en el render de /configuracion y +0 en su JS inicial. Al abrir pide
 * `getArchivedSummary()` (1 tx, 1 sentencia) y la primera página del primer chip (1 sentencia): 2 al abrir, 1 por
 * página después («Cargar más»). Restaurar no vuelve a pedir el resumen: el contador baja en el cliente
 * (`afterRestore`).
 *
 * Quién ve qué lo decide el server por tipo (C-ARC2, `archiveScopeFor`): el resumen solo trae los tipos del actor y cada
 * fila ya viene con `canRestore`/`blockedReason`. Acá no se replica ningún permiso; la pestaña misma se muestra con
 * `canSeeArchives` (la página arma `access.archives`).
 *
 * Restaurar va por `useSaveAction` (AGENTS §5) con `errorTo: "none"`: el choque de C-ARC5 («Hay otro paciente activo
 * con ese DNI…», «Ya hay otra excepción ese día: editala.») queda escrito debajo de SU fila, que sigue en la lista para
 * que el lector haga lo que dice el copy y vuelva a probar; un toast se iría antes de leerlo. Sin confirm: restaurar no
 * pierde nada (un turno vuelve CANCELLED, C-ARC10) y la fila desaparece de la vista. La excepción es el Equipo (ZB-9):
 * devuelve el acceso y ocupa un lugar del plan, así que pregunta (`useConfirm` ANTES de `save.run`, CF5-ZF6-7).
 */
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { useToast } from "@/components/ui/toast";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { useSaveAction } from "@/hooks/use-save-action";
import { getArchivedSummary, listArchived, restoreArchived } from "@/lib/archive";
import { ARCHIVE_COPY, type ArchiveKind, type ArchivedRow, type ArchivedSummary } from "@/lib/archive-types";
import {
  ARCHIVADOS_COPY,
  ARCHIVADOS_LIST_ID,
  EMPTY_ARCHIVADOS_LIST,
  appendArchivedPage,
  archivadosChips,
  archivadosRowView,
  decrementArchivedCount,
  dropArchivedRow,
  restoreErrorEffect,
  restoreRefOf,
  restoreSaveKey,
  restoreMemberConfirm,
  restoredToast,
  scrollListIntoViewOnNarrow,
  selectedArchivadosKind,
  type ArchivadosList,
} from "./archivados-logic";
import styles from "./archivados.module.css";

type Lists = Partial<Record<ArchiveKind, ArchivadosList>>;

export function ArchivadosPanel({ readOnly = false, support = false }: { readOnly?: boolean; support?: boolean } = {}) {
  const toast = useToast();
  const save = useSaveAction();
  const confirm = useConfirm();
  const [summary, setSummary] = useState<ArchivedSummary | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [current, setCurrent] = useState<ArchiveKind | null>(null);
  const [lists, setLists] = useState<Lists>({});
  const [listError, setListError] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [rowErrors, setRowErrors] = useState<Record<string, string>>({});
  // Una página por tipo a la vez: el efecto de la primera página y «Cargar más» no se pisan (ni un doble clic).
  const inflight = useRef(new Set<ArchiveKind>());

  const chips = archivadosChips(summary);
  const kind = selectedArchivadosKind(chips, current);
  const list = kind ? lists[kind] ?? EMPTY_ARCHIVADOS_LIST : EMPTY_ARCHIVADOS_LIST;

  const loadSummary = useCallback(async () => {
    try {
      const r = await getArchivedSummary();
      if (!r.ok) {
        setLoadError(r.error);
        return;
      }
      setLoadError(null);
      setSummary(r.data);
    } catch {
      setLoadError(ARCHIVADOS_COPY.loadFailed);
    }
  }, []);

  const loadPage = useCallback(async (k: ArchiveKind, cursor: string | null) => {
    if (inflight.current.has(k)) return;
    inflight.current.add(k);
    setListError(null);
    if (cursor) setLoadingMore(true);
    try {
      const r = await listArchived({ kind: k, cursor });
      if (!r.ok) {
        setListError(r.error);
        return;
      }
      setLists((prev) => ({
        ...prev,
        [k]: appendArchivedPage(cursor ? prev[k] ?? EMPTY_ARCHIVADOS_LIST : EMPTY_ARCHIVADOS_LIST, r.data),
      }));
    } catch {
      setListError(ARCHIVADOS_COPY.loadFailed);
    } finally {
      inflight.current.delete(k);
      if (cursor) setLoadingMore(false);
    }
  }, []);

  useEffect(() => {
    void loadSummary();
  }, [loadSummary]);

  // La primera página del chip elegido, una sola vez por tipo (volver a un chip ya cargado no pide nada).
  const needsFirstPage = kind !== null && !list.loaded && listError === null;
  useEffect(() => {
    if (needsFirstPage && kind) void loadPage(kind, null);
  }, [needsFirstPage, kind, loadPage]);

  // «Alguien lo cambió mientras mirabas»: resumen y lista de nuevo (las 2 sentencias de abrir).
  const reload = useCallback(async () => {
    setLists({});
    setRowErrors({});
    setListError(null);
    await loadSummary();
  }, [loadSummary]);

  const onRestore = useCallback(
    async (row: ArchivedRow) => {
      if (row.kind === "membership" && !(await confirm(restoreMemberConfirm(row.title)))) return;
      const key = restoreSaveKey(row.kind, row.id);
      setRowErrors((prev) => (key in prev ? Object.fromEntries(Object.entries(prev).filter(([k]) => k !== key)) : prev));
      const out = await save.run(() => restoreArchived(restoreRefOf(row)), {
        key,
        success: (d) => restoredToast(d.notice),
        errorTo: "none",
      });
      // La fila estaba en pantalla (se clickeó): sale de la lista y su chip baja uno, sin volver a pedir el resumen.
      const drop = () => {
        setSummary((s) => (s ? decrementArchivedCount(s, row.kind) : s));
        setLists((prev) => {
          const l = prev[row.kind];
          return l ? { ...prev, [row.kind]: dropArchivedRow(l, row.id) } : prev;
        });
      };
      if (out.kind === "ok") {
        drop();
        return;
      }
      if (out.kind === "rejected") {
        const effect = restoreErrorEffect(out.error);
        if (effect === "drop") {
          toast.info(out.error);
          drop();
        } else if (effect === "reload") {
          toast.info(out.error);
          void reload();
        } else {
          setRowErrors((prev) => ({ ...prev, [key]: out.error }));
        }
        return;
      }
      if (out.kind === "thrown") setRowErrors((prev) => ({ ...prev, [key]: out.error }));
    },
    [save, toast, reload, confirm]
  );

  return (
    <ArchivadosView
      summary={summary}
      loadError={loadError}
      kind={kind}
      list={list}
      listError={listError}
      loadingMore={loadingMore}
      rowErrors={rowErrors}
      canWrite={!readOnly && !support}
      readOnly={readOnly}
      support={support}
      isRestoring={(row) => save.isBusy(restoreSaveKey(row.kind, row.id))}
      restoreBusy={save.busy}
      onRetry={() => {
        setLoadError(null);
        void reload();
      }}
      onSelect={(k) => {
        setCurrent(k);
        setListError(null);
        scrollListIntoViewOnNarrow();
      }}
      onLoadMore={() => {
        if (kind && list.nextCursor) void loadPage(kind, list.nextCursor);
      }}
      onRestore={(row) => void onRestore(row)}
    />
  );
}

/**
 * La vista, sin estado ni red: la monta `ArchivadosPanel` y la pintan los render tests ([ARC-U1..4]) con cada estado
 * (cargando, error, sin nada, chips, fila con [Restaurar] o bloqueada, «Cargar más»).
 */
export function ArchivadosView({
  summary,
  loadError,
  kind,
  list,
  listError,
  loadingMore,
  rowErrors,
  canWrite,
  readOnly,
  support,
  isRestoring,
  restoreBusy,
  onRetry,
  onSelect,
  onLoadMore,
  onRestore,
  now,
}: {
  summary: ArchivedSummary | null;
  loadError: string | null;
  kind: ArchiveKind | null;
  list: ArchivadosList;
  listError: string | null;
  loadingMore: boolean;
  rowErrors: Readonly<Record<string, string>>;
  canWrite: boolean;
  readOnly: boolean;
  support: boolean;
  isRestoring: (row: ArchivedRow) => boolean;
  restoreBusy: boolean;
  onRetry: () => void;
  onSelect: (k: ArchiveKind) => void;
  onLoadMore: () => void;
  onRestore: (row: ArchivedRow) => void;
  /** Solo tests: el «hoy» de «Archivado el 10/11» (con otro año, la fecha lleva el año). */
  now?: Date;
}) {
  const head = (
    <div className={styles.head}>
      <h2 className={styles.title}>{ARCHIVADOS_COPY.title}</h2>
      <p className={styles.lead}>{ARCHIVADOS_COPY.lead}</p>
      {/* §G-10 (C-HCR2): el Titular no ve archivos ajenos tampoco acá; se avisa para que no los busque. */}
      <p className={styles.note}>{ARCHIVE_COPY.filesNote}</p>
      {support ? (
        <p className={styles.note}>{ARCHIVADOS_COPY.support}</p>
      ) : readOnly ? (
        <p className={styles.note}>{ARCHIVADOS_COPY.readOnly}</p>
      ) : null}
    </div>
  );

  if (loadError && !summary) {
    return (
      <Card className={styles.card}>
        {head}
        <p role="alert" className={styles.rowError}>
          {loadError}
        </p>
        <div>
          <Button variant="ghost" size="sm" onClick={onRetry}>
            {ARCHIVADOS_COPY.retry}
          </Button>
        </div>
      </Card>
    );
  }
  if (!summary) {
    return (
      <Card className={styles.card} aria-busy="true">
        {head}
        <span className={styles.state}>{ARCHIVADOS_COPY.loading}</span>
      </Card>
    );
  }

  const chips = archivadosChips(summary);
  const patients = summary.patientsHref ? (
    <Link href={summary.patientsHref} className={styles.patients}>
      {ARCHIVE_COPY.patientsLink}
    </Link>
  ) : null;

  return (
    <div className={styles.panel}>
      <Card className={styles.card}>
        {head}
        {chips.length === 0 ? (
          <span className={styles.state}>{ARCHIVE_COPY.empty}</span>
        ) : (
          <div className={styles.chips} role="group" aria-label={ARCHIVADOS_COPY.chipsLabel}>
            {chips.map((c) => (
              <button
                key={c.kind}
                type="button"
                className={styles.chip}
                aria-pressed={c.kind === kind}
                onClick={() => onSelect(c.kind)}
              >
                {c.label}
                <span className={styles.count}>{c.count}</span>
              </button>
            ))}
          </div>
        )}
        {patients}
      </Card>

      {kind && (
        <Card id={ARCHIVADOS_LIST_ID} className={styles.card} aria-busy={!list.loaded || undefined}>
          {listError ? (
            <>
              <p role="alert" className={styles.rowError}>
                {listError}
              </p>
              {/* Volver a elegir el chip limpia el error y el efecto pide la página otra vez. */}
              <div>
                <Button variant="ghost" size="sm" onClick={() => onSelect(kind)}>
                  {ARCHIVADOS_COPY.retry}
                </Button>
              </div>
            </>
          ) : !list.loaded ? (
            <span className={styles.state}>{ARCHIVADOS_COPY.loadingList}</span>
          ) : list.rows.length === 0 ? (
            <span className={styles.state}>{ARCHIVADOS_COPY.emptyKind}</span>
          ) : (
            <ul className={styles.list}>
              {list.rows.map((row) => {
                const v = archivadosRowView(row, { canWrite, now });
                const err = rowErrors[restoreSaveKey(row.kind, row.id)];
                return (
                  <li key={v.key} className={styles.row}>
                    <div className={styles.rowMain}>
                      <span className={styles.rowTitle}>{v.title}</span>
                      {v.subtitle && <span className={styles.rowSub}>{v.subtitle}</span>}
                      <span className={styles.rowBy}>{v.byLine}</span>
                    </div>
                    {v.action.type === "restore" ? (
                      <div className={styles.rowAction}>
                        <Button
                          variant="ghost"
                          size="sm"
                          busy={isRestoring(row)}
                          busyText={ARCHIVADOS_COPY.restoring}
                          disabled={restoreBusy && !isRestoring(row)}
                          onClick={() => onRestore(row)}
                        >
                          {ARCHIVE_COPY.restoreAction}
                        </Button>
                      </div>
                    ) : v.action.type === "blocked" ? (
                      <p className={styles.blocked}>{v.action.reason}</p>
                    ) : null}
                    {err && (
                      <p role="alert" className={styles.rowError}>
                        {err}
                      </p>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
          {list.loaded && list.nextCursor && !listError && (
            <div className={styles.more}>
              <Button variant="ghost" size="sm" busy={loadingMore} busyText={ARCHIVADOS_COPY.loadingMore} onClick={onLoadMore}>
                {ARCHIVE_COPY.loadMore}
              </Button>
            </div>
          )}
        </Card>
      )}
    </div>
  );
}
