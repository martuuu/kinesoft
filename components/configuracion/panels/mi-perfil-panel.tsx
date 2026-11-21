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
 * Modo lectura del consultorio: la foto y la matrícula son de la PERSONA (no se bloquean acá; decide la action); el
 * switch sí, porque es un dato del consultorio (`PhotoSection`).
 */
import { useEffect, useId, useState } from "react";
import { Card } from "@/components/ui/card";
import { EyebrowLabel } from "@/components/ui/eyebrow";
import { FormField } from "@/components/ui/form-field";
import { SaveButton } from "@/components/ui/save-button";
import { useSaveAction } from "@/hooks/use-save-action";
import { setOwnSiteBio } from "@/lib/practitioner-self-settings";
import {
  SITE_BIO_COPY,
  SITE_BIO_MAX,
  normalizeSiteBio,
  parseSiteBio,
  siteBioLength,
} from "@/lib/practitioner-self-settings-schemas";
import type { ConfiguracionMiPerfilData } from "@/lib/configuracion-page-loader";
import type { FichasPanelMe } from "./fichas-panel";
import { USER_LICENSE_COPY as LICENSE_COPY } from "@/lib/user-license-logic";
import { LicenseSection } from "./license-section";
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

function Section({ id, title, introText, children }: { id: string; title: string; introText: string; children: React.ReactNode }) {
  return (
    <Card style={{ padding: 20, display: "grid", gap: 14, minWidth: 0 }} data-mi-perfil-section={id}>
      <div>
        <EyebrowLabel as="h2">{title}</EyebrowLabel>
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

export function MiPerfilPanel({
  data,
  readOnly = false,
  onDirtyChange,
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
   * GA SET-1 (Anexo D, precableado para 2-P): lo que era «Mis fichas» del que mira (la matrícula impresa, para proponer
   * «Usar MN 12345», D-SET-7). Todavía no se usa; null = no atiende o sin Evoluciones.
   */
  fichas?: FichasPanelMe | null;
}) {
  const [licenseDirty, setLicenseDirty] = useState(false);
  const [bioDirty, setBioDirty] = useState(false);
  useEffect(() => {
    onDirtyChange?.(licenseDirty || bioDirty);
  }, [licenseDirty, bioDirty, onDirtyChange]);
  useEffect(() => () => onDirtyChange?.(false), [onDirtyChange]);
  const attending = data.attending;

  return (
    <div style={{ display: "grid", gap: 14, minWidth: 0 }}>
      <div style={personRow}>
        <Section id="foto" title={PHOTO_COPY.section} introText={attending ? PHOTO_COPY.intro : MI_PERFIL_COPY.photoIntroStaff}>
          <PhotoSection
            initial={{ url: data.photo.url, showPublic: attending?.showPhotoPublic ?? false }}
            name={data.name}
            readOnly={readOnly}
            showPublicSwitch={attending !== null}
          />
        </Section>
        {attending && (
          <Section id="matricula" title={LICENSE_COPY.section} introText={LICENSE_COPY.intro}>
            <LicenseSection initial={attending.license} onDirtyChange={setLicenseDirty} />
          </Section>
        )}
      </div>
      {attending && (
        <Section id="presentacion" title={SITE_BIO_COPY.section} introText={SITE_BIO_COPY.intro}>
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
