"use client";

/**
 * F1 EJ-US (W2; `wip-20/bc-design-f1.md` §A.4, C-EJ6, C-EJ9, D-EJ-5, §G): sección «Compartir» del cajón de un
 * ejercicio compartido. Las maneras de mandárselo al paciente:
 *
 * - **En el portal**: el estado de siempre (lo ve en su portal mientras esté compartido).
 * - **Link para el paciente** (`/e/<code>`, sin login): se crea A PEDIDO (`getOrCreateExerciseShareLink`, idempotente)
 *   la primera vez que se usa cualquiera de las maneras de abajo. Nada de links creados «por las dudas».
 *   - «Copiar link» (portapapeles + toast). Si el link todavía no existe, la escritura arranca en el clic con
 *     `ClipboardItem` y una promesa (Safari descarta `writeText` después de un `await`): ver `copyToClipboard`.
 *   - «Enviar por WhatsApp»: el server arma el `wa.me` con el texto literal de C-EJ9 y el celular de la ficha
 *     (`getExerciseShareWhatsApp`); sin celular válido, `wa.me/?text=` y el aviso. La pestaña se abre EN el clic
 *     y recibe la dirección después (Safari iOS bloquea `window.open` tras un `await`): `navigateWhenReady`.
 *   - «Compartir…»: la hoja nativa (`navigator.share`), solo si existe y no es escritorio.
 *   - «Abrir» e «Imprimir»: la página pública en otra pestaña (la de imprimir llama a `print()` cuando cargó, si es
 *     del mismo origen; si no, la persona imprime desde ahí: la página tiene CSS de impresión, EJ-UL).
 *   - «Regenerar link» / «Desactivar link»: `useConfirm` ANTES del primer `await` (ratchet cf5-confirm-before-await),
 *     con el copy de que el anterior deja de andar en el acto.
 * - Aviso a la vista (D-EJ-5, §G): el link lo abre quien lo tenga, y la vista previa de WhatsApp queda en el chat.
 *
 * Manejar el link NO mueve `updatedAt` del compartido (EJ-XS): el CAS del form de la indicación sigue valiendo.
 * Nunca se loguea ni se manda a analytics el código (C-EJ6): solo vive en el estado y en el recuadro.
 */
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Button, buttonClassName } from "@/components/ui/button";
import { Icon, IconCheck, IconCheckCircle } from "@/components/ui/icons";
import { WhatsAppIcon } from "@/components/ui/brand-icons";
import { Tag } from "@/components/ui/tag";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { useToast } from "@/components/ui/toast";
import { useUiTier } from "@/components/layout/ui-prefs-context";
import { useSaveAction } from "@/hooks/use-save-action";
import {
  disableExerciseShareLink,
  getExerciseShareWhatsApp,
  getOrCreateExerciseShareLink,
  rotateExerciseShareLink,
} from "@/lib/patient-exercise-shares";
import { exerciseLinkUrl } from "@/lib/exercise-link-logic";
import type { ExerciseShareLinkDTO, StaffExerciseShareDTO } from "@/lib/exercise-share-types";
import {
  EXERCISE_SHARE_WAYS_COPY as C,
  copyToClipboard,
  displayLink,
  nativeShareVisible,
  navigateWhenReady,
  whatsAppRecipientNotice,
  type PendingWindow,
} from "./exercise-share-logic";
import styles from "./exercise-share-ways.module.css";

/** Base del link: la del deploy (`NEXT_PUBLIC_APP_URL`, la misma que usa el server para WhatsApp) o la de la pestaña. */
function appOrigin(): string {
  const env = process.env.NEXT_PUBLIC_APP_URL;
  if (env) return env;
  return typeof window !== "undefined" ? window.location.origin : "";
}

const noopSubscribe = () => () => {};
const readHasShare = () => typeof navigator !== "undefined" && typeof navigator.share === "function";

/** ¿El navegador tiene la hoja de compartir? Server = false (el SSR no lo sabe; el panel igual se monta sin SSR). */
function useHasNativeShare(): boolean {
  return useSyncExternalStore(noopSubscribe, readHasShare, () => false);
}

function clipboardEnv() {
  const clip = typeof navigator !== "undefined" ? navigator.clipboard : undefined;
  const Item = typeof window !== "undefined" ? (window as { ClipboardItem?: typeof ClipboardItem }).ClipboardItem : undefined;
  return {
    clipboard: clip ? { writeText: (t: string) => clip.writeText(t), write: (items: unknown[]) => clip.write(items as ClipboardItem[]) } : null,
    makeItem: Item ? (blob: Promise<Blob>) => new Item({ "text/plain": blob }) : null,
  };
}

/**
 * «Imprimir»: espera a que la página pública termine de cargar y abre el diálogo. Con otro origen (o si se cerró) no
 * se puede tocar la ventana: queda abierta y se imprime desde ahí. Un tope de ~15 s para no dejar el intervalo vivo.
 */
function printWhenLoaded(w: Window | null) {
  if (!w) return;
  let tries = 0;
  const timer = window.setInterval(() => {
    tries++;
    try {
      if (w.closed || tries > 60) {
        window.clearInterval(timer);
        return;
      }
      if (w.document.readyState === "complete" && w.location.pathname.startsWith("/e/")) {
        window.clearInterval(timer);
        // Un respiro para que las imágenes de la galería terminen de pintarse antes del diálogo.
        window.setTimeout(() => {
          try {
            w.focus();
            w.print();
          } catch {
            // La pestaña se cerró o cambió de origen: nada que hacer.
          }
        }, 300);
      }
    } catch {
      window.clearInterval(timer);
    }
  }, 250);
}

const IconLink = () => (
  <Icon size={18} decorative>
    <path d="M10 13a5 5 0 0 0 7.07 0l3-3a5 5 0 0 0-7.07-7.07l-1.5 1.5" />
    <path d="M14 11a5 5 0 0 0-7.07 0l-3 3a5 5 0 0 0 7.07 7.07l1.5-1.5" />
  </Icon>
);
const IconShare = () => (
  <Icon size={18} decorative>
    <path d="M12 3v12" />
    <path d="m7 8 5-5 5 5" />
    <path d="M5 13v6a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-6" />
  </Icon>
);
const IconOpen = () => (
  <Icon size={18} decorative>
    <path d="M14 4h6v6" />
    <path d="M20 4 11 13" />
    <path d="M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5" />
  </Icon>
);
const IconPrint = () => (
  <Icon size={18} decorative>
    <path d="M7 9V3h10v6" />
    <rect x="3" y="9" width="18" height="8" rx="2" />
    <path d="M7 14h10v7H7z" />
  </Icon>
);

export type ExerciseShareWaysProps = {
  share: StaffExerciseShareDTO;
  /** El form de la indicación tiene cambios sin guardar: el link muestra lo último guardado. */
  dirty?: boolean;
  /** Recién compartido desde este mismo cajón: banner «Listo…». */
  justShared?: boolean;
  /** El link cambió (creado, regenerado, desactivado) o el compartido ya no está: la lista de atrás se pone al día. */
  onChanged?: () => void;
};

export function ExerciseShareWays({ share, dirty = false, justShared = false, onChanged }: ExerciseShareWaysProps) {
  const [link, setLink] = useState<ExerciseShareLinkDTO | null>(share.publicLink);
  const [notice, setNotice] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const save = useSaveAction();
  const confirm = useConfirm();
  const toast = useToast();
  const tier = useUiTier();
  const hasShare = useHasNativeShare();
  const copiedTimer = useRef<number | null>(null);

  useEffect(
    () => () => {
      if (copiedTimer.current != null) window.clearTimeout(copiedTimer.current);
    },
    []
  );

  const urlOf = (code: string | null | undefined) => exerciseLinkUrl(appOrigin(), code);
  const url = urlOf(link?.code);
  const canIssue = !share.exerciseArchived && share.revokedAt == null;
  const showNative = nativeShareVisible({ hasShare, tier });

  const adopt = (next: ExerciseShareLinkDTO | null) => {
    setLink(next);
    onChanged?.();
  };

  /** Asegura el link (crea si falta). Devuelve el outcome de `useSaveAction` (el error ya salió como toast). */
  const ensureLink = (key: string) =>
    save.run(() => getOrCreateExerciseShareLink({ id: share.id }), { key }).then((out) => {
      if (out.kind === "ok") {
        if (out.data.code !== link?.code) adopt(out.data);
      } else if (out.kind === "rejected") onChanged?.();
      return out;
    });

  const flashCopied = () => {
    setCopied(true);
    if (copiedTimer.current != null) window.clearTimeout(copiedTimer.current);
    copiedTimer.current = window.setTimeout(() => setCopied(false), 2000);
  };

  const onCopy = async () => {
    if (save.busy) return;
    if (url) {
      const ok = await copyToClipboard(clipboardEnv(), url);
      if (ok) {
        flashCopied();
        toast.success(C.copiedToast);
      } else toast.error(C.copyFailed, { description: C.copyFailedDetail });
      return;
    }
    // Sin link: se crea y la copia arranca YA, en el clic, con la promesa del texto (ver el encabezado).
    const pending = ensureLink("copy");
    const ok = await copyToClipboard(
      clipboardEnv(),
      pending.then((out) => (out.kind === "ok" ? urlOf(out.data.code) : null))
    );
    const out = await pending;
    if (out.kind !== "ok") return;
    if (ok) {
      flashCopied();
      toast.success(C.copiedToast);
    } else toast.info(C.readyNotCopied, { description: C.readyNotCopiedDetail });
  };

  const onWhatsApp = async () => {
    if (save.busy) return;
    const w = window.open("", "_blank") as PendingWindow | null;
    const out = await navigateWhenReady(
      w,
      save.run(() => getExerciseShareWhatsApp({ id: share.id }), { key: "wa" }),
      (d) => d.waUrl
    );
    if (out.kind === "ok") {
      if (out.data.link.code !== link?.code) adopt(out.data.link);
      setNotice(whatsAppRecipientNotice(out.data.recipient));
    } else if (out.kind === "rejected") onChanged?.();
  };

  const shareNative = async (u: string) => {
    try {
      await navigator.share({ title: share.exerciseName, url: u });
    } catch (e) {
      // Cancelar la hoja no es un error. Sin el gesto (el link se creó recién) el navegador la rechaza: otro toque.
      if (e instanceof Error && e.name === "NotAllowedError") toast.info(C.nativeShareRetry);
    }
  };

  const onNativeShare = async () => {
    if (save.busy) return;
    if (url) {
      await shareNative(url);
      return;
    }
    const out = await ensureLink("share");
    if (out.kind !== "ok") return;
    const u = urlOf(out.data.code);
    if (u) await shareNative(u);
  };

  // Sin `noopener` a propósito: es nuestra propia página pública y hace falta la referencia para llamar a `print()`.
  const onPrint = () => {
    if (!url || save.busy) return;
    printWhenLoaded(window.open(url, "_blank"));
  };

  const onRotate = async () => {
    if (save.busy) return;
    if (!(await confirm(C.rotateConfirm))) return;
    const out = await save.run(() => rotateExerciseShareLink({ id: share.id }), { key: "rotate", success: C.rotated });
    if (out.kind === "ok") adopt(out.data);
    else if (out.kind === "rejected") onChanged?.();
  };

  const onDisable = async () => {
    if (save.busy) return;
    if (!(await confirm(C.disableConfirm))) return;
    const out = await save.run(() => disableExerciseShareLink({ id: share.id }), {
      key: "disable",
      success: C.disabled,
    });
    if (out.kind === "ok") {
      adopt(null);
      setNotice(null);
    } else if (out.kind === "rejected") onChanged?.();
  };

  const busy = save.busy;
  const issueDisabled = busy || !canIssue;

  const waButton = (
    <Button
      type="button"
      variant="ghost"
      size="md"
      disabled={issueDisabled}
      busy={save.isBusy("wa")}
      busyText={C.busyCreating}
      onClick={() => void onWhatsApp()}
      data-share="whatsapp"
    >
      <WhatsAppIcon size={18} brand />
      {C.whatsapp}
    </Button>
  );
  const nativeButton = showNative ? (
    <Button
      type="button"
      variant="ghost"
      size="md"
      disabled={issueDisabled}
      busy={save.isBusy("share")}
      busyText={C.busyCreating}
      onClick={() => void onNativeShare()}
      data-share="native"
    >
      <IconShare />
      {C.nativeShare}
    </Button>
  ) : null;

  return (
    <div className={styles.ways} data-testid="exercise-share-ways">
      {justShared && (
        <p className={styles.banner} role="status">
          <span aria-hidden="true" style={{ display: "inline-flex" }}>
            <IconCheckCircle size={18} />
          </span>
          <span>{C.justShared}</span>
        </p>
      )}
      {dirty && <p className={styles.note}>{C.unsaved}</p>}

      <div className={styles.channel} data-share-way="portal">
        <span className={`${styles.icon} ${share.exerciseArchived ? "" : styles.iconOk}`} aria-hidden="true">
          <IconCheck size={18} />
        </span>
        <div className={styles.body}>
          <div className={styles.titleRow}>
            <h3 className={styles.title}>{C.portalTitle}</h3>
            {!share.exerciseArchived && <Tag tone="lime">{C.portalState}</Tag>}
          </div>
          <p className={styles.text}>{share.exerciseArchived ? C.portalArchived : C.portalOn}</p>
        </div>
      </div>

      <div className={styles.channel} data-share-way="link">
        <span className={styles.icon} aria-hidden="true">
          <IconLink />
        </span>
        <div className={styles.body}>
          <div className={styles.titleRow}>
            <h3 className={styles.title}>{C.linkTitle}</h3>
            {url && <Tag tone="lime">{C.portalState}</Tag>}
          </div>
          <p className={styles.text}>{url ? C.linkIntroLive : C.linkIntroNone}</p>
          {share.exerciseArchived && (
            <p className={styles.note} role="note">
              {C.archived}
            </p>
          )}

          {url ? (
            <div className={styles.linkBox} key={link?.code}>
              <input
                className={styles.linkInput}
                readOnly
                value={displayLink(url)}
                aria-label={C.linkFieldLabel}
                onFocus={(e) => e.currentTarget.select()}
                data-testid="exercise-share-link"
              />
              <Button
                type="button"
                variant="ghost"
                size="md"
                className={`${styles.copyBtn} ${copied ? styles.copyBtnDone : ""}`}
                disabled={busy}
                onClick={() => void onCopy()}
                data-share="copy"
              >
                {copied ? (
                  <>
                    <span className={styles.check} aria-hidden="true">
                      <IconCheck size={16} />
                    </span>
                    {C.copied}
                  </>
                ) : (
                  C.copy
                )}
              </Button>
            </div>
          ) : null}

          <div className={styles.actions}>
            {waButton}
            {!url && (
              <Button
                type="button"
                variant="ghost"
                size="md"
                disabled={issueDisabled}
                busy={save.isBusy("copy")}
                busyText={C.busyCreating}
                onClick={() => void onCopy()}
                data-share="copy"
              >
                <IconLink />
                {C.copy}
              </Button>
            )}
            {nativeButton}
            {url && (
              <>
                <a
                  className={buttonClassName({ variant: "ghost", size: "md" })}
                  href={url}
                  target="_blank"
                  rel="noopener noreferrer"
                  data-share="open"
                >
                  <IconOpen />
                  {C.open}
                </a>
                <Button type="button" variant="ghost" size="md" disabled={busy} onClick={onPrint} data-share="print">
                  <IconPrint />
                  {C.print}
                </Button>
              </>
            )}
          </div>

          <div aria-live="polite">
            {notice && <p className={styles.note}>{notice}</p>}
          </div>

          {url && (
            <div className={styles.manage}>
              <Button
                type="button"
                variant="ghost"
                size="md"
                disabled={issueDisabled}
                busy={save.isBusy("rotate")}
                busyText={C.busyRotating}
                onClick={() => void onRotate()}
                data-share="rotate"
              >
                {C.rotate}
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="md"
                className={styles.danger}
                disabled={busy}
                busy={save.isBusy("disable")}
                busyText={C.busyDisabling}
                onClick={() => void onDisable()}
                data-share="disable"
              >
                {C.disable}
              </Button>
            </div>
          )}

          <p className={styles.fine}>
            {C.warning} {C.previewStays}
          </p>
        </div>
      </div>
    </div>
  );
}
