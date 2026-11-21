"use client";

/**
 * CF6d QF-PRF (C-QF-PRF, hallazgo 4 de §37.1) — pestaña personal «Mi perfil» de Configuración, para TODO miembro del
 * consultorio (no una sesión de soporte; lo decide el loader con `miPerfilTabFor`).
 *
 * Por qué una pestaña propia: la foto «desapareció» para el cliente. No se había borrado: CF4 (`efcf3e9`) la mandó al
 * final de «Mi agenda», que es larga; el Titular entra por General y no la encontraba, y quien no atiende (Titular con
 * `clinical = false`, Secretaria, Admin, Facturación) nunca tuvo «Mi agenda» ni dónde subirla. La PWA usa el mismo
 * panel, así que el problema era el mismo; ahora también se llega desde el menú de cuenta y el «Más».
 *
 *   1. «Tu foto» (`PhotoSection`, CF3b PH-U1): para todos. El switch «Mostrar mi foto…» solo si atiende: es de
 *      `Practitioner.showPhotoPublic` de ESTE consultorio (quien no atiende no tiene turnero ni sede donde mostrarla).
 *   2. «Matrícula» (`LicenseSection`, CF3b CT-L): solo si atiende. Es de la persona, la ve el Titular en Usuarios antes de
 *      dar «Co-titular»; tiene dirty propio, que sube al dirty-guard de la página.
 *   3. GA SIT-BIO (corrida 6, M42; D-SIT-8, C6-H6) «Presentación para el sitio» (`SiteBioSection`): solo si atiende. Es
 *      `Practitioner.bio` de ESTE consultorio (≤ 400), la escribe cada uno la suya (`setOwnSiteBio`) y se publica en el
 *      Sitio solo con nivel Sitio y `showBios`. NO es la presentación del directorio (`ProfessionalPublicProfile.bio`,
 *      «Mi perfil público»): el aviso lo dice. Va abajo, a todo el ancho (es texto largo; al lado de la foto quedaba en
 *      una columna de 420 px). Dato del consultorio → se bloquea en modo lectura, como el switch de la foto.
 * Foto y matrícula lado a lado desde ~900 px; abajo de eso (390) una sobre otra, como estaban en «Tu perfil».
 *
 * GA SET-2P (§2.2, D-SET-7, C-SET6): «Mis fichas» se disolvió. Lo que era suyo y es de Mi perfil:
 *   - la matrícula IMPRESA (`Practitioner.licenseNumber`, «Cómo sale en tus fichas y en el turnero») entra a la tarjeta
 *     «Matrícula», debajo de la de la persona, con «Usar MN 12345» (`PrintedLicenseForm`). Se ve para todo el que atiende:
 *     sale también en el turnero y en el sitio, no solo en las fichas;
 *   - «Cómo firmás» (título y firma escaneada) la monta el cliente debajo de este panel desde el chunk de las fichas
 *     (`FichasPanel view="firma"`, C-SET10.1), solo con Evoluciones.
 * Las dos escriben con la MISMA action (`updateOwnSignatureInfo`, título y matrícula juntos, sin CAS): cada una manda su
 * borrador y lo GUARDADO del campo que no muestra, y se re-sincroniza cuando el server devuelve el árbol nuevo
 * (`revalidatePath("/configuracion")`). Así guardar el título no pisa la matrícula impresa, y al revés.
 * Cada tarjeta dice su alcance (`ScopeTag`, D-SET-6): la foto y la matrícula son tuyas en todos tus consultorios; la
 * impresa y la presentación, de este consultorio.
 *
 * Modo lectura del consultorio: la foto y la matrícula son de la PERSONA (no se bloquean acá; decide la action); el
 * switch sí, porque es un dato del consultorio (`PhotoSection`).
 */
import { useEffect, useId, useRef, useState } from "react";
import { Card } from "@/components/ui/card";
import { EyebrowLabel } from "@/components/ui/eyebrow";
import { FormField } from "@/components/ui/form-field";
import { SaveButton } from "@/components/ui/save-button";
import { useSaveAction } from "@/hooks/use-save-action";
import { Button } from "@/components/ui/button";
import { setOwnSiteBio } from "@/lib/practitioner-self-settings";
import { updateOwnSignatureInfo } from "@/lib/practice-assets";
import {
  SITE_BIO_COPY,
  SITE_BIO_MAX,
  normalizeSiteBio,
  parseSiteBio,
  siteBioLength,
} from "@/lib/practitioner-self-settings-schemas";
import type { ConfiguracionMiPerfilData } from "@/lib/configuracion-page-loader";
import type { FichasPanelMe } from "./fichas-panel";
import { USER_LICENSE_COPY as LICENSE_COPY, printedLicenseOf, type UserLicense } from "@/lib/user-license-logic";
import { LicenseSection } from "./license-section";
import { normalizeLicenseInput } from "./mis-fichas-logic";
import { ScopeTag, type ConfigScope } from "../scope-tag";
import { PhotoSection } from "./photo-section";
import { PHOTO_COPY } from "./mi-agenda-logic";
import { MI_PERFIL_COPY } from "./mi-perfil-logic";

const intro: React.CSSProperties = { fontSize: 13, color: "var(--navy-500)", margin: "6px 0 0", lineHeight: 1.45, maxWidth: 640 };

// `min(100%, …)`: la columna mínima no desborda a 320.
const personRow: React.CSSProperties = {
  display: "grid",
  gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 420px), 1fr))",
  gap: 14,
  minWidth: 0,
  alignItems: "start",
};

const sectionHead: React.CSSProperties = { display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap" };

/**
 * `id` = el ancla real (`mi-perfil#matricula` de `PATH_HINTS` llega acá; antes era solo un `data-*` y el link no
 * bajaba a la tarjeta).
 */
function Section({
  id,
  title,
  introText,
  scope,
  children,
}: {
  id: string;
  title: string;
  introText: string;
  scope: ConfigScope;
  children: React.ReactNode;
}) {
  return (
    <Card id={id} style={{ padding: 20, display: "grid", gap: 14, minWidth: 0, scrollMarginTop: 80 }} data-mi-perfil-section={id}>
      <div>
        <div style={sectionHead}>
          <EyebrowLabel as="h2">{title}</EyebrowLabel>
          <ScopeTag scope={scope} />
        </div>
        <p style={intro}>{introText}</p>
      </div>
      {children}
    </Card>
  );
}

/**
 * `attending.bio` lo trae el loader (`lib/configuracion-page-loader.ts`, handoff de SIT-BIO: `bio: true` en el select del
 * profesional propio). Leído con el tipo ampliado para que el panel compile antes y después de aplicarlo; sin el dato,
 * la sección arranca vacía (y guardar vacío sobre una presentación existente la borraría: por eso el handoff va en la
 * misma ola).
 */
type AttendingWithBio = NonNullable<ConfiguracionMiPerfilData["attending"]> & { bio?: string | null };

const hintStyle: React.CSSProperties = { fontSize: 11.5, color: "var(--navy-500)", lineHeight: 1.4, margin: 0 };

/**
 * Editor en línea de la presentación (molde de `LicenseSection`): `SaveButton` («Sin cambios» / «Guardando…» /
 * «Guardado ✓») sin toast, dirty propio que sube al dirty-guard de la página. La validación es la del server
 * (`parseSiteBio`, espejo del CHECK de M42): el contador cuenta caracteres como Postgres (un emoji = 1) y pasar el tope
 * frena antes de enviar. Lo que vuelve normalizado del server reemplaza el borrador.
 */
export function SiteBioSection({
  initial,
  readOnly = false,
  onDirtyChange,
}: {
  initial: string | null;
  readOnly?: boolean;
  onDirtyChange: (dirty: boolean) => void;
}) {
  const counterId = useId();
  const [saved, setSaved] = useState<string | null>(initial);
  const [draft, setDraft] = useState<string>(initial ?? "");
  const [error, setError] = useState<string | null>(null);
  const save = useSaveAction({ errorTo: "none" });
  const dirty = normalizeSiteBio(draft) !== saved;
  const count = siteBioLength(draft.trim());
  const over = count > SITE_BIO_MAX;

  useEffect(() => onDirtyChange(dirty), [dirty, onDirtyChange]);

  const submit = async () => {
    if (!dirty || save.busy || readOnly) return;
    const v = parseSiteBio(draft);
    if (!v.ok) {
      setError(v.error);
      return;
    }
    setError(null);
    // Arrow: la action se toca recién al guardar (los tests que mockean el módulo sin ella siguen andando).
    const out = await save.run(() => setOwnSiteBio({ bio: v.value }), { key: "bio" });
    if (out.kind === "rejected") setError(out.fieldErrors?.bio?.[0] ?? out.error);
    else if (out.kind === "thrown") setError(out.error);
    else if (out.kind === "ok") {
      setSaved(out.data.bio);
      setDraft(out.data.bio ?? "");
    }
  };

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
      style={{ display: "grid", gap: 10, maxWidth: 720 }}
      noValidate
      data-site-bio-form={saved ? "set" : "empty"}
    >
      <div>
        <FormField
          as="textarea"
          rows={5}
          label={SITE_BIO_COPY.label}
          name="siteBio"
          value={draft}
          onChange={(v) => {
            setDraft(v);
            setError(null);
            save.markEdited("bio");
          }}
          placeholder={SITE_BIO_COPY.placeholder}
          error={error ?? undefined}
          describedBy={counterId}
          disabled={readOnly || save.isBusy("bio")}
        />
        {/* Sin `aria-live` (anunciaría el contador en cada tecla): describe al campo (molde CF3 ZF3). */}
        <div
          id={counterId}
          data-site-bio-count
          data-over={over ? "true" : undefined}
          style={{
            marginTop: 4,
            fontSize: 11.5,
            textAlign: "right",
            color: over ? "var(--danger-fg)" : "var(--navy-500)",
            fontWeight: over ? 600 : undefined,
          }}
        >
          {count} / {SITE_BIO_MAX}
        </div>
      </div>
      <p style={hintStyle} data-site-bio-where>
        {SITE_BIO_COPY.where}
      </p>
      {!readOnly && (
        <div style={{ display: "flex", justifyContent: "flex-end" }}>
          <SaveButton
            type="submit"
            variant="primary"
            size="sm"
            dirty={dirty}
            busy={save.isBusy("bio")}
            justSaved={save.justSaved("bio")}
            label={SITE_BIO_COPY.save}
          />
        </div>
      )}
    </form>
  );
}

/**
 * GA SET-2P (D-SET-7) · «Cómo sale en tus fichas y en el turnero»: la matrícula impresa de ESTE consultorio
 * (`Practitioner.licenseNumber`). Editor en línea (molde de `LicenseSection`: `SaveButton`, sin toast, dirty propio).
 *
 * «Usar …» copia la matrícula de la persona (arriba) al campo y NO guarda: la de la persona no se publica, la impresa
 * sí, y pasarla de un lado al otro es decisión de quien la carga (CF3b). El botón aparece solo si hay matrícula de la
 * persona y el campo todavía no dice eso.
 *
 * El título (`honorific`) viaja con lo GUARDADO: la action escribe los dos juntos y el título se edita en «Cómo
 * firmás». Cuando cambia lo guardado afuera (el server devuelve el árbol nuevo después de guardar el título), se toma
 * como base nueva; el borrador se reemplaza solo si no había cambios sin guardar.
 */
export function PrintedLicenseForm({
  me,
  personLicense,
  readOnly = false,
  onDirtyChange,
}: {
  me: FichasPanelMe;
  /** La matrícula de la persona, la última guardada (null = no cargó). */
  personLicense: UserLicense | null;
  readOnly?: boolean;
  onDirtyChange: (dirty: boolean) => void;
}) {
  const fieldId = useId();
  const [saved, setSaved] = useState({ honorific: me.honorific, licenseNumber: me.licenseNumber });
  const [draft, setDraft] = useState(me.licenseNumber ?? "");
  const save = useSaveAction({ errorTo: "inline" });
  const dirty = normalizeLicenseInput(draft) !== saved.licenseNumber;

  // Re-render (regla (b)): árbol nuevo del server (se guardó el título, otra pestaña, refresh).
  const propHonorific = me.honorific;
  const propLicense = me.licenseNumber;
  const dirtyRef = useRef(dirty);
  dirtyRef.current = dirty;
  useEffect(() => {
    setSaved({ honorific: propHonorific, licenseNumber: propLicense });
    if (!dirtyRef.current) setDraft(propLicense ?? "");
  }, [propHonorific, propLicense]);

  useEffect(() => onDirtyChange(dirty), [dirty, onDirtyChange]);
  useEffect(() => () => onDirtyChange(false), [onDirtyChange]);

  const proposal = personLicense ? printedLicenseOf(personLicense) : null;
  const offersProposal = proposal !== null && normalizeLicenseInput(draft) !== proposal && !readOnly;

  const submit = async () => {
    if (!dirty || save.busy || readOnly) return;
    const next = { honorific: saved.honorific, licenseNumber: normalizeLicenseInput(draft) };
    const out = await save.run(() => updateOwnSignatureInfo(next), { key: "printed" });
    if (out.kind !== "ok") return;
    setSaved(next);
    setDraft(next.licenseNumber ?? "");
  };

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
      style={{ display: "grid", gap: 10, borderTop: "1px solid var(--navy-100)", paddingTop: 14 }}
      noValidate
      data-set-home="matricula.impresa"
      data-printed-license={saved.licenseNumber ? "set" : "empty"}
    >
      <div>
        <div style={sectionHead}>
          <h3 id={fieldId} style={{ margin: 0, fontSize: 13.5, fontWeight: 700, color: "var(--navy-900)" }}>
            {LICENSE_COPY.printedTitle}
          </h3>
          <ScopeTag scope="tuyo-aqui" />
        </div>
        <p style={{ ...intro, fontSize: 12.5 }}>{LICENSE_COPY.printedIntro}</p>
      </div>
      <div style={{ display: "flex", gap: 10, alignItems: "flex-end", flexWrap: "wrap", maxWidth: 680 }}>
        <div style={{ flex: "1 1 240px", minWidth: 0 }}>
          <FormField
            label={LICENSE_COPY.printedLabel}
            name="printedLicense"
            value={draft}
            onChange={(v) => {
              setDraft(v);
              save.markEdited("printed");
            }}
            hint={LICENSE_COPY.printedHint}
            disabled={readOnly || save.isBusy("printed")}
            autoComplete="off"
          />
        </div>
        {offersProposal && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            data-printed-use={proposal}
            title={LICENSE_COPY.printedUseHint}
            disabled={save.busy}
            onClick={() => {
              setDraft(proposal);
              save.markEdited("printed");
            }}
          >
            {LICENSE_COPY.printedUse(proposal)}
          </Button>
        )}
      </div>
      <div style={{ display: "flex", justifyContent: "flex-end", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
        {save.error && (
          <span role="alert" style={{ fontSize: 12.5, fontWeight: 600, color: "var(--danger-fg)" }}>
            {save.error}
          </span>
        )}
        {!readOnly && (
          <SaveButton
            type="submit"
            variant="primary"
            size="sm"
            dirty={dirty}
            busy={save.isBusy("printed")}
            justSaved={save.justSaved("printed")}
            label={LICENSE_COPY.save}
          />
        )}
      </div>
    </form>
  );
}

export function MiPerfilPanel({
  data,
  readOnly = false,
  onDirtyChange,
  fichas = null,
}: {
  data: ConfiguracionMiPerfilData;
  /**
   * Consultorio en modo lectura: el switch y la presentación (del consultorio) bloqueados; foto y matrícula (de la
   * persona) no.
   */
  readOnly?: boolean;
  /** La matrícula y la presentación son formularios en línea: su dirty sube al dirty-guard de la página. */
  onDirtyChange?: (dirty: boolean) => void;
  /**
   * GA SET-1 (Anexo D) / SET-2P: lo que era «Mis fichas» del que mira. Con él, la tarjeta «Matrícula» suma la impresa
   * («Cómo sale en tus fichas y en el turnero», D-SET-7). null = no tiene ficha de profesional en este consultorio.
   */
  fichas?: FichasPanelMe | null;
}) {
  const [licenseDirty, setLicenseDirty] = useState(false);
  const [printedDirty, setPrintedDirty] = useState(false);
  const [bioDirty, setBioDirty] = useState(false);
  const [personLicense, setPersonLicense] = useState<UserLicense | null>(data.attending?.license.license ?? null);
  useEffect(() => {
    onDirtyChange?.(licenseDirty || printedDirty || bioDirty);
  }, [licenseDirty, printedDirty, bioDirty, onDirtyChange]);
  useEffect(() => () => onDirtyChange?.(false), [onDirtyChange]);
  const attending = data.attending;

  return (
    <div style={{ display: "grid", gap: 14, minWidth: 0 }}>
      <div style={personRow}>
        <Section id="foto" scope="tuyo" title={PHOTO_COPY.section} introText={attending ? PHOTO_COPY.intro : MI_PERFIL_COPY.photoIntroStaff}>
          <PhotoSection
            initial={{ url: data.photo.url, showPublic: attending?.showPhotoPublic ?? false }}
            name={data.name}
            readOnly={readOnly}
            showPublicSwitch={attending !== null}
          />
        </Section>
        {attending && (
          <Section id="matricula" scope="tuyo" title={LICENSE_COPY.section} introText={LICENSE_COPY.intro}>
            <LicenseSection
              initial={attending.license}
              onDirtyChange={setLicenseDirty}
              onSaved={(v) => setPersonLicense(v.license)}
            />
            {fichas && (
              <PrintedLicenseForm
                me={fichas}
                personLicense={personLicense}
                readOnly={readOnly}
                onDirtyChange={setPrintedDirty}
              />
            )}
          </Section>
        )}
      </div>
      {attending && (
        <Section id="presentacion" scope="tuyo-aqui" title={SITE_BIO_COPY.section} introText={SITE_BIO_COPY.intro}>
          <SiteBioSection
            initial={(attending as AttendingWithBio).bio ?? null}
            readOnly={readOnly}
            onDirtyChange={setBioDirty}
          />
        </Section>
      )}
    </div>
  );
}
