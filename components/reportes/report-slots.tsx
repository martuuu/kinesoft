import type {
  ReportBlock,
  ReportBlockResult,
  ReportBookingsBlock,
  ReportMoneyBlock,
  ReportPatientsBlock,
  ReportReceivablesBlock,
} from "@/lib/reports/report-types";
import {
  BlockFailed,
  BookingsBlockView,
  MoneyBlockView,
  PatientsBlockView,
  ReceivablesBlockView,
  type HeadingLevel,
} from "./report-blocks";

/**
 * BC1 · REP-U · un bloque de `/reportes` dentro de su `<Suspense>`: server component async que ESPERA la promesa que
 * arrancó la página (los cuatro loaders corren en paralelo desde el primer byte; cada bloque aparece cuando llega el suyo).
 *
 * Por qué la promesa entra por prop y el loader no se importa acá: `components/**` cuenta como posible cliente para el
 * guard `[REP-X-G]` (ningún cliente alcanza `lib/reports/*-internal`). La página (`app/(app)/reportes/page.tsx`) es la
 * que llama a los `load*Block`; esto solo pinta el resultado:
 *   - `null` → el alcance no ve ese bloque: no se pinta nada (ni título).
 *   - `{ ok: false }` → aviso amable con «Reintentar» en ESE bloque; el resto sigue (C-REP7).
 *   - `{ ok: true }` → la vista pura.
 */
type SlotCtx = { level: HeadingLevel; vs: string; retryHref: string };
type Result<T> = Promise<ReportBlockResult<T> | null>;

async function settle<T>(
  block: ReportBlock,
  result: Result<T>,
  ctx: SlotCtx,
  render: (data: T) => JSX.Element
): Promise<JSX.Element | null> {
  // Los loaders no tiran por contrato (`runReportBlockTx`); si alguno lo hiciera igual, rompe su bloque y no la página.
  const r = await result.catch((): ReportBlockResult<T> => ({ ok: false, reason: "error" }));
  if (r == null) return null;
  if (!r.ok) return <BlockFailed block={block} level={ctx.level} reason={r.reason} retryHref={ctx.retryHref} />;
  return render(r.data);
}

export function MoneySlot({ result, ...ctx }: SlotCtx & { result: Result<ReportMoneyBlock> }) {
  return settle("money", result, ctx, (data) => <MoneyBlockView data={data} level={ctx.level} vs={ctx.vs} />);
}

export function BookingsSlot({ result, clinic, ...ctx }: SlotCtx & { result: Result<ReportBookingsBlock>; clinic: boolean }) {
  return settle("bookings", result, ctx, (data) => (
    <BookingsBlockView data={data} level={ctx.level} vs={ctx.vs} clinic={clinic} />
  ));
}

export function PatientsSlot({ result, clinic, ...ctx }: SlotCtx & { result: Result<ReportPatientsBlock>; clinic: boolean }) {
  return settle("patients", result, ctx, (data) => (
    <PatientsBlockView data={data} level={ctx.level} vs={ctx.vs} clinic={clinic} />
  ));
}

export function ReceivablesSlot({ result, ...ctx }: SlotCtx & { result: Result<ReportReceivablesBlock> }) {
  return settle("receivables", result, ctx, (data) => <ReceivablesBlockView data={data} level={ctx.level} />);
}
