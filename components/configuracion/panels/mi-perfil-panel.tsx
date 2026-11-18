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
 * Foto y matrícula lado a lado desde ~900 px; abajo de eso (390) una sobre otra, como estaban en «Tu perfil».
 *
 * Modo lectura del consultorio: la foto y la matrícula son de la PERSONA (no se bloquean acá; decide la action); el
 * switch sí, porque es un dato del consultorio (`PhotoSection`).
 */
import { useEffect, useState } from "react";
import { Card } from "@/components/ui/card";
import { EyebrowLabel } from "@/components/ui/eyebrow";
import type { ConfiguracionMiPerfilData } from "@/lib/configuracion-page-loader";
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

export function MiPerfilPanel({
  data,
  readOnly = false,
  onDirtyChange,
}: {
  data: ConfiguracionMiPerfilData;
  /** Consultorio en modo lectura: el switch (del consultorio) bloqueado; foto y matrícula (de la persona) no. */
  readOnly?: boolean;
  /** La matrícula es un formulario en línea: su dirty sube al dirty-guard de la página. */
  onDirtyChange?: (dirty: boolean) => void;
}) {
  const [licenseDirty, setLicenseDirty] = useState(false);
  useEffect(() => {
    onDirtyChange?.(licenseDirty);
  }, [licenseDirty, onDirtyChange]);
  useEffect(() => () => onDirtyChange?.(false), [onDirtyChange]);
  const attending = data.attending;

  return (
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
  );
}
