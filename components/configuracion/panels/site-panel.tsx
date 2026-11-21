"use client";

/**
 * Configuración → «Sitio web»: la página pública del consultorio `/<slug>`.
 *
 * CF3 (SD-C, D-CF3-9/D-CF3-10) armó el panel: publicar o no (apagar pide confirmación), la dirección con «Ver mi sitio»
 * y «Copiar», la frase, la descripción (la MISMA del directorio; su único hogar es acá, el Directorio la muestra de
 * solo lectura) y los colores (BR-P; dejar la paleta de marca pide confirmación, CF3 ZF5).
 *
 * GA SET-2S (C-SET8, §2.4 «un solo hogar»): el contacto (teléfono, WhatsApp, email) se mudó a «Datos del consultorio» ›
 * Contacto (`clinic-contact-card.tsx`). Acá queda el RESUMEN de lo que el sitio muestra, con el enlace a su hogar
 * (`data-set-link="contacto"`), y el aviso del logo lleva a «Datos del consultorio» › Marca (`data-set-link="logo"`).
 * El formulario ya no manda el contacto (`updateSiteSettings` lo ignoraría igual).
 *
 * GA SIT-UE + SIT-UI (corrida 6, §4.1/§4.2/§4.6/§4.8/§4.10; recortes del 21-nov: un solo estilo «Precisa», sin vista
 * previa con link ni demos) suma los niveles:
 *   • Estados de SIT-D §6.1 (`editor.panel`): Base · Pedido enviado · Ya lo tenés · Caído. Arriba, la etiqueta del
 *     nivel, de dónde sale el Sitio y la banda «hasta cuándo se mantiene y qué se conserva» (`siteTierStatus`, nunca
 *     una fecha guardada: `site-panel/site-tier-header.tsx`).
 *   • Variante de Base («Centrada» / «Partida») en todos los estados, con la imagen lateral de «Partida» (recorte
 *     cuadrado en el navegador, `site-images/*`). La imagen se guarda al subirla y no ensucia el formulario.
 *   • Con el Sitio: estilo (del clásico a «Precisa», con confirmación porque no tiene vuelta), secciones, «Antes de
 *     venir», indicaciones por sede e Instagram (`site-panel/site-content-fields.tsx`).
 *   • Sin el Sitio: «Mejorá tu sitio» con el precio de la oferta vigente y el Drawer «Pedir el Sitio»; caído, la
 *     tarjeta «Tu Sitio está guardado» con «Recuperar mi Sitio» (`site-panel/site-upgrade.tsx`).
 *   • Al final, en todos los estados, «Página de consultorios» (`site-panel/showcase-card.tsx`).
 *
 * Guardado: el formulario entero con `updateSiteSettings(input, expectedUpdatedAt, expectedSiteUpdatedAt)`. Dos CAS:
 * `Tenant.updatedAt` (lo de CF3) y el sello del editor (`editor.siteUpdatedAt`, solo si viajan campos de GA). Si rebota
 * («Otro cambio se guardó antes»), el form NO se pisa solo y ofrece «Traer lo último». Antes de mandar se valida con el
 * MISMO zod del server. El switch de publicar manda la BASE guardada (lo de CF3) sin campos de GA: no necesita el sello
 * del editor y lo que esté a medio escribir no viaja.
 *
 * Dirty-guard: aviso de cambios sin guardar, «Descartar» con `useConfirm`, `beforeunload` y `onDirtyChange` (el shell
 * de Configuración frena el cambio de pestaña).
 */
import { useCallback, useEffect, useRef, useState } from "react";
import dynamic from "next/dynamic";
import { Card } from "@/components/ui/card";
import { Button, buttonClassName } from "@/components/ui/button";
import { EyebrowLabel } from "@/components/ui/eyebrow";
import { FormField } from "@/components/ui/form-field";
import { IconAlert } from "@/components/ui/icons";
import { Switch } from "@/components/ui/switch";
import { useConfirm, type ConfirmOptions } from "@/components/ui/confirm-dialog";
import { useToast } from "@/components/ui/toast";
import { SAVE_BUTTON_COPY } from "@/components/ui/save-button";
import { useSaveAction } from "@/hooks/use-save-action";
import { getSiteSettings, updateSiteSettings } from "@/lib/clinic-site-settings";
import { brandPaletteFor, palettesForTenant, type AppPalette } from "@/lib/brand-palettes";
import { BRAND_NAME } from "@/lib/brand";
import { BRAND_PALETTE_OPTIONS, PALETTE_OPTIONS, type PaletteOption } from "@/components/layout/appearance-options";
import {
  SITE_DESCRIPTION_MAX,
  SITE_SETTINGS_COPY,
  SITE_TAGLINE_MAX,
  SiteSettingsInput,
  type SiteEditor,
  type SiteSettings,
  type SiteSettingsInputValues,
} from "@/lib/clinic-site-settings-schemas";
import type { SiteImageDTO } from "@/lib/clinic-site-images-internal";
import type { ActionResult } from "@/lib/validation";
import { PathHintLink } from "@/components/ui/path-hint-link";
import { PATH_HINTS } from "@/lib/path-hints";
import { SiteTierHeader } from "./site-panel/site-tier-header";
import { BaseLayoutField } from "./site-panel/base-layout-field";
import { SiteContentFields } from "./site-panel/site-content-fields";
import {
  TEMPLATE_LABEL,
  editorFormDirty,
  editorFormFrom,
  editorInput,
  type EditorFormState,
} from "./site-panel/site-panel-logic";
import styles from "./site-panel.module.css";

/*
 * «Mejorá tu sitio» (+ Drawer «Pedir el Sitio») y «Página de consultorios» entran por `next/dynamic` (`ssr: false`):
 * traen sus server actions (`requestSiteUpgrade`, `setShowcaseListing`) solo al montar el panel en el navegador, y los
 * tests de render de otras sesiones que importan este panel (BR-P, AU-U2) no cargan esas actions. Los tests de SIT-UE
 * las montan directo.
 */
const SiteUpgradeCard = dynamic(() => import("./site-panel/site-upgrade").then((m) => m.SiteUpgradeCard), { ssr: false });
const ShowcaseCard = dynamic(() => import("./site-panel/showcase-card").then((m) => m.ShowcaseCard), { ssr: false });

// ───────────────────────────── lógica pura (exportada para los tests) ─────────────────────────────

/** Lo de texto que edita este panel (GA SET-2S: el contacto ya no, su hogar es «Datos del consultorio»). */
export type SiteFormState = {
  siteTagline: string;
  publicDescription: string;
};

export type SiteFieldKey = keyof SiteFormState;
/** Campos que el server puede marcar: los de texto, la paleta (BR-P) y los del editor de GA. */
export type SiteFieldErrors = Partial<
  Record<SiteFieldKey | "palette" | "instagram" | "visitNote" | "arrivalNotes" | "template" | "baseLayout", string>
>;

/**
 * Lo que `getSiteSettings` suma para la imagen lateral (handoff a `lib/clinic-site-settings.ts`, ver el informe de
 * SIT-UE): la foto actual y si el logo es JPG. Opcionales: sin ellos el panel muestra «sin imagen» y el aviso genérico.
 */
export type SiteEditorWithImages = SiteEditor & { baseSide?: SiteImageDTO | null; logoBoxed?: boolean };

export const SITE_PANEL_COPY = {
  switchLabel: "Publicar el sitio del consultorio",
  on: "El sitio está publicado: cualquiera lo ve con el link y aparece en Google.",
  off: "El sitio no está publicado: la dirección todavía no muestra nada.",
  reserved:
    "La dirección de tu consultorio coincide con una página de la app, así que el sitio no se puede publicar con ella. Escribinos desde Soporte y te la cambiamos.",
  noLogo: "Tu consultorio todavía no tiene logo: el sitio muestra solo el nombre.",
  // GA SET-2S (§2.6, Anexo C): el logo vive en «Datos del consultorio» › Marca.
  noLogoLinkLead: "Subilo en",
  turnOffTitle: "¿Dejar de publicar el sitio?",
  turnOffMessage:
    "El link que compartiste deja de mostrar el consultorio y Google lo va a ir sacando. Lo que cargaste queda guardado y lo podés volver a publicar cuando quieras.",
  reload: "Traer lo último",
  saved: "Sitio web guardado",
  published: "El sitio del consultorio está publicado",
  unpublished: "El sitio del consultorio ya no está publicado",
  copied: "Dirección copiada",
  copyFailed: "No se pudo copiar. Seleccioná la dirección y copiala a mano.",
  network: "No se pudo guardar. Revisá la conexión y probá de nuevo.",
  loadFailed: "No se pudo cargar el sitio web. Recargá la página.",
  paletteLegend: "Colores del sitio y del turnero",
  paletteHint: "Los usan la página del consultorio y los turnos online. No cambian cómo ve la app cada uno (eso es Apariencia).",
  brandLeaving: (label: string) =>
    `${label} son los colores de tu marca. Si elegís otros y guardás, para volver a ellos escribinos desde Soporte.`,
  contentTitle: "Lo que muestra tu página",
  contactTitle: "Contacto",
  contactLead: "Lo que el sitio muestra para comunicarse con el consultorio.",
  contactWhere: "El teléfono, el WhatsApp y el email se cambian en",
  contactEmpty: "Sin cargar",
  contactEmailNote: "No se publica en el sitio.",
  afterSave: "Los cambios se ven en tu página unos minutos después de guardar.",
} as const;

/** Diálogo de «Guardar» al dejar el diseño clásico por un estilo (no tiene vuelta, D-SIT-2). null = no hace falta. */
export function classicLeaveDialog(saved: EditorFormState | null, next: EditorFormState | null): ConfirmOptions | null {
  if (!saved || !next || saved.template !== null || next.template === null) return null;
  const name = TEMPLATE_LABEL[next.template];
  return {
    title: `¿Cambiar al estilo ${name}?`,
    message: "El diseño anterior deja de estar disponible. Tus textos, secciones y datos siguen iguales.",
    confirmLabel: `Cambiar a ${name}`,
    cancelLabel: "Seguir con el anterior",
  };
}

/**
 * CF3 ZF5: diálogo de «Guardar» cuando la paleta GUARDADA es la de marca y la elegida es otra (ver la cabecera). null =
 * no hace falta preguntar (sin cambio, entre generales, volviendo a la de marca, o sin paleta del server).
 */
export function brandPaletteLeaveDialog(saved: AppPalette | undefined, next: AppPalette | undefined): ConfirmOptions | null {
  const brand = saved ? brandPaletteFor(saved) : null;
  if (!brand || next === undefined || next === saved) return null;
  const to = sitePaletteOption(next).label;
  return {
    title: "¿Dejar los colores de tu marca?",
    message: `Si cambiás a ${to}, la paleta ${brand.label} solo la puede volver a asignar el equipo de ${BRAND_NAME}.`,
    confirmLabel: `Cambiar a ${to}`,
    cancelLabel: `Seguir con ${brand.label}`,
    tone: "danger",
  };
}

/** `true` = seguir guardando (no hacía falta preguntar o la persona confirmó). Exportado para el test (sin jsdom). */
export async function confirmBrandPaletteLeave(
  confirm: (o: ConfirmOptions) => Promise<boolean>,
  saved: AppPalette | undefined,
  next: AppPalette | undefined
): Promise<boolean> {
  const dialog = brandPaletteLeaveDialog(saved, next);
  return dialog ? confirm(dialog) : true;
}

/** BR-P: swatch y rótulo de cada paleta (los mismos de Apariencia). */
export function sitePaletteOption(p: AppPalette): PaletteOption {
  const brand = brandPaletteFor(p);
  return brand ? BRAND_PALETTE_OPTIONS[brand.key] : (PALETTE_OPTIONS.find((o) => o.value === p) ?? PALETTE_OPTIONS[0]);
}

/** `char_length` de Postgres cuenta code points (como el CHECK y el zod): un emoji es 1, no 2. */
export function codePointLength(s: string): number {
  return [...s.trim()].length;
}

export function formFromSettings(s: Pick<SiteSettings, SiteFieldKey>): SiteFormState {
  return {
    siteTagline: s.siteTagline ?? "",
    publicDescription: s.publicDescription ?? "",
  };
}

const FIELDS: SiteFieldKey[] = ["siteTagline", "publicDescription"];
const ERROR_KEYS = [...FIELDS, "palette", "instagram", "visitNote", "arrivalNotes", "template", "baseLayout"] as const;

/** Recortado, como lo compara el server: un espacio al final no es un cambio. */
export function siteFormDirty(a: SiteFormState, b: SiteFormState): boolean {
  return FIELDS.some((k) => a[k].trim() !== b[k].trim());
}

/** Lo del editor de GA que viaja con el formulario (ausente = el form de CF3 de antes, o el switch de publicar). */
export type SiteEditorDraft = { content: EditorFormState; panel: SiteEditor["panel"] };

/** BR-P: `palette` solo viaja si el form la conoce (ausente = el server no la toca). GA: el editor, según el estado. */
export function toSiteInput(
  form: SiteFormState,
  siteEnabled: boolean,
  palette?: AppPalette,
  editor?: SiteEditorDraft
): SiteSettingsInputValues {
  const base: SiteSettingsInputValues = palette === undefined ? { siteEnabled, ...form } : { siteEnabled, ...form, palette };
  return editor ? { ...base, ...editorInput(editor.content, editor.panel) } : base;
}

/** Primer mensaje de cada campo (el server manda `string[]`). Lo que no es un campo del form se ignora. */
export function pickFieldErrors(fe: Record<string, string[] | undefined> | undefined): SiteFieldErrors {
  const out: SiteFieldErrors = {};
  for (const k of ERROR_KEYS) {
    const m = fe?.[k]?.[0];
    if (m) out[k] = m;
  }
  // Las indicaciones por sede llegan como `arrivalNotes.<i>.arrivalNote` en algunos caminos: se juntan en una.
  if (!out.arrivalNotes && fe) {
    const k = Object.keys(fe).find((x) => x.startsWith("arrivalNotes"));
    if (k && fe[k]?.[0]) out.arrivalNotes = fe[k]![0];
  }
  return out;
}

export type SiteSaveOutcome =
  | {
      ok: true;
      updatedAt: string;
      saved: SiteFormState;
      siteEnabled: boolean;
      palette?: AppPalette;
      /** Sello nuevo del editor (solo si viajaron campos de GA). */
      siteUpdatedAt?: string | null;
      /** Lo del editor como quedó (normalizado por el zod: Instagram sin @ y en minúsculas). */
      content?: EditorFormState;
    }
  | { ok: false; error: string; fieldErrors: SiteFieldErrors; stale: boolean };

type UpdateFn = (
  input: SiteSettingsInputValues,
  expectedUpdatedAt: string,
  expectedSiteUpdatedAt?: string | null
) => Promise<ActionResult<{ updatedAt: string; changed: string[]; siteUpdatedAt?: string | null }>>;

/**
 * Valida con el zod del server y, si pasa, guarda con CAS. `saved` = el valor NORMALIZADO por el mismo zod (lo que
 * quedó en la base), para usarlo de base sin releer. `stale` = el CAS rebotó (otro guardado en el medio).
 * `editor` + `expectedSiteUpdatedAt`: los campos de GA y el sello del editor (C-SIT, segundo CAS).
 */
export async function saveSiteForm(
  form: SiteFormState,
  siteEnabled: boolean,
  expectedUpdatedAt: string,
  update: UpdateFn = updateSiteSettings,
  palette?: AppPalette,
  editor?: SiteEditorDraft & { expectedSiteUpdatedAt: string | null }
): Promise<SiteSaveOutcome> {
  const input = toSiteInput(form, siteEnabled, palette, editor);
  const parsed = SiteSettingsInput.safeParse(input);
  if (!parsed.success) {
    const fieldErrors = pickFieldErrors(parsed.error.flatten().fieldErrors as Record<string, string[]>);
    return { ok: false, error: Object.values(fieldErrors)[0] ?? SITE_SETTINGS_COPY.invalid, fieldErrors, stale: false };
  }
  let r: Awaited<ReturnType<UpdateFn>>;
  try {
    r = editor ? await update(input, expectedUpdatedAt, editor.expectedSiteUpdatedAt) : await update(input, expectedUpdatedAt);
  } catch {
    return { ok: false, error: SITE_PANEL_COPY.network, fieldErrors: {}, stale: false };
  }
  if (!r.ok) {
    return {
      ok: false,
      error: r.error,
      fieldErrors: pickFieldErrors(r.fieldErrors),
      stale: r.error === SITE_SETTINGS_COPY.stale,
    };
  }
  const v = parsed.data;
  const content: EditorFormState | undefined = editor
    ? {
        ...editor.content,
        instagram: v.instagram === undefined ? editor.content.instagram : (v.instagram ?? ""),
        visitNote: v.visitNote === undefined ? editor.content.visitNote : (v.visitNote ?? ""),
        arrivalNotes: v.arrivalNotes
          ? Object.fromEntries(v.arrivalNotes.map((a) => [a.locationId, a.arrivalNote ?? ""]))
          : editor.content.arrivalNotes,
      }
    : undefined;
  return {
    ok: true,
    updatedAt: r.data.updatedAt,
    siteEnabled: v.siteEnabled,
    ...(v.palette !== undefined ? { palette: v.palette } : {}),
    ...(editor ? { siteUpdatedAt: r.data.siteUpdatedAt ?? editor.expectedSiteUpdatedAt, content } : {}),
    saved: formFromSettings({ siteTagline: v.siteTagline, publicDescription: v.publicDescription }),
  };
}

// ───────────────────────────── componente ─────────────────────────────

export function SitePanel({ onDirtyChange }: { onDirtyChange?: (dirty: boolean) => void } = {}) {
  const [settings, setSettings] = useState<SiteSettings | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const r = await getSiteSettings();
      if (!r.ok) {
        setLoadError(r.error);
        return;
      }
      setLoadError(null);
      setSettings(r.data);
    } catch {
      setLoadError(SITE_PANEL_COPY.loadFailed);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  if (loadError && !settings) {
    return (
      <div role="alert" className={styles.note}>
        <IconAlert size={16} />
        <span>{loadError}</span>
      </div>
    );
  }
  if (!settings) {
    return (
      <Card className={styles.card} aria-busy="true">
        <span className={styles.state}>Cargando el sitio web…</span>
      </Card>
    );
  }
  // `key`: al «Traer lo último» el form arranca de cero con la foto nueva (sin mezclar estados viejos).
  return (
    <SiteForm
      key={`${settings.updatedAt}|${settings.editor?.siteUpdatedAt ?? ""}`}
      settings={settings}
      onReload={load}
      onDirtyChange={onDirtyChange}
    />
  );
}

export function SiteForm({
  settings,
  onReload,
  onDirtyChange,
  update = updateSiteSettings,
  initialForm,
  initialContent,
  initialErrors,
  initialStale = false,
}: {
  settings: SiteSettings;
  onReload: () => Promise<void> | void;
  onDirtyChange?: (dirty: boolean) => void;
  /** Inyectable solo para los tests; en la app es la action real. */
  update?: UpdateFn;
  /** Solo tests (render en node sin interacción): estado del form y errores como quedarían tras un guardado. */
  initialForm?: SiteFormState;
  initialContent?: EditorFormState;
  initialErrors?: { error: string; fieldErrors: SiteFieldErrors };
  initialStale?: boolean;
}) {
  const toast = useToast();
  const confirm = useConfirm();
  const ed = settings.editor as SiteEditorWithImages | undefined;

  const [baseline, setBaseline] = useState<SiteFormState>(() => formFromSettings(settings));
  const [form, setForm] = useState<SiteFormState>(() => initialForm ?? formFromSettings(settings));
  const [enabled, setEnabled] = useState(settings.siteEnabled);
  const [version, setVersion] = useState(settings.updatedAt);
  const [error, setError] = useState<string | null>(initialErrors?.error ?? null);
  const [fieldErrors, setFieldErrors] = useState<SiteFieldErrors>(initialErrors?.fieldErrors ?? {});
  const [stale, setStale] = useState(initialStale);
  // GA: el editor (null = server sin `editor`, fixtures de CF3) con su base, su sello y el estado del panel.
  const [contentBase, setContentBase] = useState<EditorFormState | null>(() => (ed ? editorFormFrom(ed) : null));
  const [content, setContent] = useState<EditorFormState | null>(() => initialContent ?? (ed ? editorFormFrom(ed) : null));
  const [siteVersion, setSiteVersion] = useState<string | null>(ed?.siteUpdatedAt ?? null);
  const [panel, setPanel] = useState<SiteEditor["panel"] | null>(ed?.panel ?? null);
  const [sideImage, setSideImage] = useState<SiteImageDTO | null>(ed?.baseSide ?? null);
  // CF5-V (§32, §1d): guardar y publicar pasan por `useSaveAction` (compuerta contra el doble clic, «Guardando…» desde
  // el mismo clic y ningún throw al error boundary). `saveSiteForm` ya no tira y arma sus propios errores por campo /
  // `stale`, así que va con `errorTo: "none"` y el resultado lo reparte `applyFailure`.
  const saveAction = useSaveAction({ errorTo: "none" });
  const pending = saveAction.busy;
  const [origin, setOrigin] = useState<string | null>(null);
  // BR-P: la guardada (base) y la elegida. `undefined` = el server no la mandó (fixtures viejos): no se muestra ni viaja.
  const [basePalette, setBasePalette] = useState<AppPalette | undefined>(settings.palette);
  const [palette, setPalette] = useState<AppPalette | undefined>(settings.palette);
  const [paletteOptions, setPaletteOptions] = useState<AppPalette[]>(
    settings.paletteOptions ?? (settings.palette ? palettesForTenant(settings.palette) : [])
  );

  useEffect(() => setOrigin(window.location.origin), []);

  const dirty =
    siteFormDirty(form, baseline) ||
    palette !== basePalette ||
    (content !== null && contentBase !== null && editorFormDirty(content, contentBase));
  const onDirtyRef = useRef(onDirtyChange);
  onDirtyRef.current = onDirtyChange;
  useEffect(() => {
    onDirtyRef.current?.(dirty);
  }, [dirty]);
  useEffect(() => () => onDirtyRef.current?.(false), []);
  useEffect(() => {
    if (!dirty) return;
    const h = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", h);
    return () => window.removeEventListener("beforeunload", h);
  }, [dirty]);

  const set = (k: SiteFieldKey, v: string) => {
    saveAction.markEdited("site");
    setForm((f) => ({ ...f, [k]: v }));
    if (fieldErrors[k]) setFieldErrors((fe) => ({ ...fe, [k]: undefined }));
  };
  const setContentWith = (fn: (c: EditorFormState) => EditorFormState, errKey?: keyof SiteFieldErrors) => {
    saveAction.markEdited("site");
    setContent((c) => (c ? fn(c) : c));
    if (errKey && fieldErrors[errKey]) setFieldErrors((fe) => ({ ...fe, [errKey]: undefined }));
  };

  const applyFailure = (o: Extract<SiteSaveOutcome, { ok: false }>) => {
    setError(o.error);
    setFieldErrors(o.fieldErrors);
    setStale(o.stale);
  };

  const save = async () => {
    if (pending || !dirty) return;
    // CF3 ZF5: dejar la paleta de marca no tiene vuelta desde acá (ver la cabecera): se pregunta antes de mandar.
    if (!(await confirmBrandPaletteLeave(confirm, basePalette, palette))) return;
    // GA: dejar el diseño clásico tampoco tiene vuelta (D-SIT-2).
    const classic = classicLeaveDialog(contentBase, content);
    if (classic && !(await confirm(classic))) return;
    setError(null);
    setFieldErrors({});
    setStale(false);
    const editorDraft = content && panel ? { content, panel, expectedSiteUpdatedAt: siteVersion } : undefined;
    const out = await saveAction.run(
      async () => ({ ok: true as const, data: await saveSiteForm(form, enabled, version, update, palette, editorDraft) }),
      { key: "site" }
    );
    if (out.kind === "thrown") return applyFailure({ ok: false, error: out.error, fieldErrors: {}, stale: false });
    if (out.kind !== "ok") return;
    const o = out.data;
    if (!o.ok) return applyFailure(o);
    setVersion(o.updatedAt);
    setBaseline(o.saved);
    setForm(o.saved);
    if (o.content) {
      setContentBase(o.content);
      setContent(o.content);
    }
    if (o.siteUpdatedAt !== undefined) setSiteVersion(o.siteUpdatedAt);
    if (o.palette !== undefined) {
      setBasePalette(o.palette);
      // Dejar la de marca la saca de la lista (para volver la asigna Plataforma): mismo cálculo que el server.
      setPaletteOptions(palettesForTenant(o.palette));
    }
    // Editor en línea que queda abierto (§1d): sin toast; el pie dice «Guardado ✓» hasta que se vuelva a editar.
  };

  const toggle = async () => {
    if (pending) return;
    const next = !enabled;
    if (!next) {
      const ok = await confirm({
        title: SITE_PANEL_COPY.turnOffTitle,
        message: SITE_PANEL_COPY.turnOffMessage,
        confirmLabel: "Dejar de publicar",
        cancelLabel: "Seguir publicado",
        tone: "danger",
      });
      if (!ok) return;
    }
    setError(null);
    setStale(false);
    // La BASE con el switch cambiado: lo que esté a medio escribir no viaja con el switch (ni los campos de GA).
    const out = await saveAction.run(
      async () => ({ ok: true as const, data: await saveSiteForm(baseline, next, version, update, basePalette) }),
      { key: "publish" }
    );
    if (out.kind === "thrown") return applyFailure({ ok: false, error: out.error, fieldErrors: {}, stale: false });
    if (out.kind !== "ok") return;
    const o = out.data;
    if (!o.ok) return applyFailure({ ...o, fieldErrors: {} });
    setEnabled(next);
    setVersion(o.updatedAt);
    toast.success(next ? SITE_PANEL_COPY.published : SITE_PANEL_COPY.unpublished);
  };

  const discard = async () => {
    const ok = await confirm({
      title: "¿Descartar los cambios?",
      message: "El sitio web vuelve a como estaba guardado.",
      confirmLabel: "Descartar",
      tone: "danger",
    });
    if (!ok) return;
    setForm(baseline);
    setPalette(basePalette);
    setContent(contentBase);
    setError(null);
    setFieldErrors({});
  };

  const reload = async () => {
    if (dirty) {
      const ok = await confirm({
        title: "¿Traer lo último?",
        message: "Se pierde lo que cambiaste acá y ves lo que quedó guardado.",
        confirmLabel: "Traer lo último",
        tone: "danger",
      });
      if (!ok) return;
    }
    onDirtyRef.current?.(false);
    await onReload();
  };

  const url = origin ? `${origin}${settings.sitePath}` : settings.sitePath;
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url);
      toast.success(SITE_PANEL_COPY.copied);
    } catch {
      toast.error(SITE_PANEL_COPY.copyFailed);
    }
  };

  const taglineLen = codePointLength(form.siteTagline);
  const descLen = codePointLength(form.publicDescription);
  const taglineOver = taglineLen > SITE_TAGLINE_MAX;
  const descOver = descLen > SITE_DESCRIPTION_MAX;
  const isSite = panel === "site";

  return (
    <div className={styles.panel}>
      {settings.slugReserved && (
        <div role="alert" className={styles.note}>
          <IconAlert size={16} />
          <span>{SITE_PANEL_COPY.reserved}</span>
        </div>
      )}

      <Card className={styles.card}>
        <div>
          <EyebrowLabel>Sitio web</EyebrowLabel>
          {ed && panel ? (
            <SiteTierHeader editor={{ tier: ed.tier, panel, request: ed.request }} />
          ) : (
            <p className={styles.lead}>
              Una página del consultorio con el logo, la frase, la descripción, los profesionales, los horarios, las sedes,
              las obras sociales y el contacto, con el botón para sacar turno. Nunca muestra datos de pacientes, el WhatsApp
              de un profesional ni emails.
            </p>
          )}
        </div>

        <div className={styles.switchRow}>
          <Switch
            on={enabled}
            onChange={() => void toggle()}
            disabled={pending}
            aria-label={SITE_PANEL_COPY.switchLabel}
          />
          <span className={styles.switchLabel}>{SITE_PANEL_COPY.switchLabel}</span>
        </div>
        <div className={styles.state} aria-live="polite">
          {enabled ? SITE_PANEL_COPY.on : SITE_PANEL_COPY.off}
        </div>

        <div className={styles.urlRow}>
          <span className={styles.url} data-testid="site-url">
            {url}
          </span>
          <div className={styles.urlActions}>
            {enabled && !settings.slugReserved && (
              <a className={buttonClassName({ variant: "ghost" })} href={settings.sitePath} target="_blank" rel="noopener noreferrer">
                Ver mi sitio
              </a>
            )}
            <Button type="button" variant="ghost" onClick={() => void copy()}>
              Copiar
            </Button>
          </div>
        </div>

        {!settings.hasLogo && (
          <div role="note" className={styles.note}>
            <IconAlert size={16} />
            <span data-set-link="logo">
              {SITE_PANEL_COPY.noLogo} {SITE_PANEL_COPY.noLogoLinkLead}{" "}
              <PathHintLink hint={PATH_HINTS["general#marca"]} showWithin={false}>
                Datos del consultorio
              </PathHintLink>
              .
            </span>
          </div>
        )}
      </Card>

      <Card className={styles.card}>
        <div className={styles.fields}>
          {ed && <h3 className={styles.sectionTitle}>{SITE_PANEL_COPY.contentTitle}</h3>}
          <FormField
            label="Frase"
            value={form.siteTagline}
            onChange={(v) => set("siteTagline", v.replace(/[\r\n]+/g, " "))}
            placeholder="Ej.: Kinesiología y osteopatía en Rosario"
            hint="Va arriba de todo, debajo del nombre. Una línea."
            error={fieldErrors.siteTagline}
            describedBy="site-tagline-count"
            disabled={pending}
          />
          {/* CF3 ZF3 (revisor de UI): sin `aria-live` (anunciaba el contador en cada tecla). */}
          <div id="site-tagline-count" className={`${styles.counter} ${taglineOver ? styles.counterOver : ""}`}>
            {taglineLen} / {SITE_TAGLINE_MAX}
          </div>

          {/* GA SET-2S (C-SET6): el único editor de la descripción; el Directorio la muestra de solo lectura.
              `display: contents` para no cambiar la grilla (el contador se pega al campo con su margen negativo). */}
          <div data-set-home="descripcion" style={{ display: "contents" }}>
            <FormField
              as="textarea"
              rows={5}
              label="Descripción"
              value={form.publicDescription}
              onChange={(v) => set("publicDescription", v)}
              placeholder="Contá en pocas líneas qué atienden y cómo trabajan."
              hint="Es la misma descripción que muestra el directorio."
              error={fieldErrors.publicDescription}
              describedBy="site-description-count"
              disabled={pending}
            />
            <div id="site-description-count" className={`${styles.counter} ${descOver ? styles.counterOver : ""}`}>
              {descLen} / {SITE_DESCRIPTION_MAX}
            </div>
          </div>

          {palette !== undefined && paletteOptions.length > 0 && (
            <SitePaletteField
              value={palette}
              saved={basePalette}
              options={paletteOptions}
              error={fieldErrors.palette}
              disabled={pending}
              onChange={(p) => {
                setPalette(p);
                saveAction.markEdited("site");
                if (fieldErrors.palette) setFieldErrors((fe) => ({ ...fe, palette: undefined }));
              }}
            />
          )}

          {content && (
            <BaseLayoutField
              value={content.baseLayout}
              onChange={(v) => setContentWith((c) => ({ ...c, baseLayout: v }), "baseLayout")}
              disabled={pending}
              isSite={isSite}
              image={sideImage}
              logoBoxed={ed?.logoBoxed ?? false}
              hasLogo={settings.hasLogo}
              onImageChange={setSideImage}
            />
          )}

          {content && contentBase && ed && isSite && (
            <SiteContentFields
              value={content}
              saved={contentBase}
              editor={ed}
              disabled={pending}
              errors={fieldErrors}
              onToggle={(k, on) => setContentWith((c) => ({ ...c, toggles: { ...c.toggles, [k]: on } }))}
              onText={(k, v) => setContentWith((c) => ({ ...c, [k]: v }), k)}
              onArrival={(id, v) => setContentWith((c) => ({ ...c, arrivalNotes: { ...c.arrivalNotes, [id]: v } }), "arrivalNotes")}
              onTemplate={(t) => setContentWith((c) => ({ ...c, template: t }), "template")}
            />
          )}

          <SiteContactSummary settings={settings} />
        </div>

        {error && (
          <div role="alert" className={`${styles.note} ${styles.noteDanger}`}>
            <IconAlert size={16} />
            <span className={styles.noteStack}>
              <span>{error}</span>
              {stale && (
                <span>
                  <Button type="button" variant="ghost" size="sm" onClick={() => void reload()}>
                    {SITE_PANEL_COPY.reload}
                  </Button>
                </span>
              )}
            </span>
          </div>
        )}

        <div className={styles.footer}>
          <span role="status" className={dirty ? styles.dirty : styles.clean}>
            {dirty ? "Tenés cambios sin guardar" : saveAction.justSaved("site") ? SAVE_BUTTON_COPY.saved : "Sin cambios"}
          </span>
          <div className={styles.footerActions}>
            {dirty && (
              <Button type="button" variant="ghost" onClick={() => void discard()} disabled={pending}>
                Descartar
              </Button>
            )}
            <Button
              type="button"
              variant="primary"
              onClick={() => void save()}
              disabled={!dirty || pending || taglineOver || descOver}
              busy={saveAction.isBusy("site")}
              busyText="Guardando…"
            >
              Guardar
            </Button>
          </div>
        </div>
        {ed && <p className={styles.state}>{SITE_PANEL_COPY.afterSave}</p>}
      </Card>

      {ed && panel && panel !== "site" && (
        <SiteUpgradeCard
          editor={{
            panel,
            sitePriceCents: ed.sitePriceCents,
            tier: ed.tier,
            annualBonus: ed.annualBonus,
            content: contentBase ? { ...ed.content, template: contentBase.template } : ed.content,
          }}
          hasSideImage={sideImage !== null}
          disabled={pending}
          onRequested={() => setPanel((p) => (p === "site" ? p : "requested"))}
        />
      )}

      {ed && <ShowcaseCard initial={ed.showcase} disabled={pending} />}
    </div>
  );
}

/**
 * GA SET-2S (C-SET8): el contacto que muestra el sitio, de solo lectura, con el enlace a su único hogar. Los valores son
 * los que leyó `getSiteSettings` al abrir la pestaña (la tarjeta de Contacto revalida `/configuracion` al guardar).
 * Exportado para el test de render.
 */
export function SiteContactSummary({ settings }: { settings: Pick<SiteSettings, "phone" | "whatsapp" | "publicEmail"> }) {
  const rows: { label: string; value: string | null; note?: string }[] = [
    { label: "Teléfono", value: settings.phone },
    { label: "WhatsApp", value: settings.whatsapp },
    { label: "Email del consultorio", value: settings.publicEmail, note: SITE_PANEL_COPY.contactEmailNote },
  ];
  return (
    <section data-set-link="contacto" aria-labelledby="site-contact-title" className={styles.contactSummary}>
      <h3 id="site-contact-title" className={styles.sectionTitle}>
        {SITE_PANEL_COPY.contactTitle}
      </h3>
      <p className={styles.state}>{SITE_PANEL_COPY.contactLead}</p>
      <dl className={styles.contactList}>
        {rows.map((r) => (
          <div key={r.label} className={styles.contactRow}>
            <dt>{r.label}</dt>
            <dd>
              {r.value ?? <span className={styles.contactEmpty}>{SITE_PANEL_COPY.contactEmpty}</span>}
              {r.note && r.value && <span className={styles.contactEmpty}> · {r.note}</span>}
            </dd>
          </div>
        ))}
      </dl>
      <p className={styles.state}>
        {SITE_PANEL_COPY.contactWhere}{" "}
        <PathHintLink hint={PATH_HINTS["general#contacto"]} showWithin={false}>
          Datos del consultorio
        </PathHintLink>
        .
      </p>
    </section>
  );
}

/**
 * BR-P: «Colores del sitio y del turnero». Botones con `aria-pressed` (mismo patrón que la paleta de Apariencia), con el
 * nombre visible además del swatch: el color solo no alcanza para elegir (WCAG 1.4.1). Exportado para el test de render.
 */
export function SitePaletteField({
  value,
  saved,
  options,
  error,
  disabled,
  onChange,
}: {
  value: AppPalette;
  saved: AppPalette | undefined;
  options: AppPalette[];
  error?: string;
  disabled?: boolean;
  onChange: (p: AppPalette) => void;
}) {
  const savedBrand = saved ? brandPaletteFor(saved) : null;
  const leavingBrand = savedBrand !== null && value !== saved;
  return (
    <fieldset className={styles.paletteField} aria-describedby="site-palette-hint" data-set-home="paleta.publica">
      <legend className={styles.paletteLegend}>{SITE_PANEL_COPY.paletteLegend}</legend>
      <div className={styles.paletteGrid}>
        {options.map((p) => {
          const o = sitePaletteOption(p);
          const on = p === value;
          return (
            <button
              key={p}
              type="button"
              aria-pressed={on}
              data-palette-option={p}
              className={`${styles.paletteOption} ${on ? styles.paletteOptionOn : ""}`}
              onClick={() => onChange(p)}
              disabled={disabled}
              // CF4 ZF2 (BTN-5): `disabled` acá es solo «guardando el form» → cursor de carga (`.paletteOption[aria-busy]`).
              aria-busy={disabled || undefined}
            >
              <span className={styles.paletteSwatch} aria-hidden="true">
                {o.swatch.map((c) => (
                  <span key={c} style={{ background: c }} />
                ))}
              </span>
              <span>{o.label}</span>
            </button>
          );
        })}
      </div>
      <div id="site-palette-hint" className={styles.state}>
        {SITE_PANEL_COPY.paletteHint}
      </div>
      {leavingBrand && (
        <div role="note" className={styles.note}>
          <IconAlert size={16} />
          <span>{SITE_PANEL_COPY.brandLeaving(savedBrand.label)}</span>
        </div>
      )}
      {error && (
        <div role="alert" className={styles.paletteError}>
          {error}
        </div>
      )}
    </fieldset>
  );
}
