/**
 * Paso "Profesional" del turnero público (B5.6): filtros opcionales de sede
 * y cobertura arriba, "Primer turno disponible" y la lista de profesionales
 * que pasan los filtros. La lógica de filtrado vive en
 * `lib/public-wizard-state.ts` (testeada); acá solo se pinta.
 *
 * Cobertura: solo filtra profesionales (`acceptedInsurerIds`). NUNCA muestra
 * montos de copago: en el turnero público no hay contexto para explicarlos.
 *
 * PH-U2 (CF3b, pedido de Martin del 05-nov): cada tarjeta lleva la foto del
 * profesional (`photoUrl`, solo con su opt-in `showPhotoPublic`; sin foto, sus
 * iniciales) en el marco de `PractitionerPhoto`, con el logo del consultorio en
 * la insignia cuando el payload lo trae (`logoUrl`). Es markup + CSS: no suma JS.
 */
import type { PublicClinic } from "@/lib/public-booking-types";
import type { TenantVertical } from "@prisma/client";
import {
  coverageOptions,
  filterPractitioners,
  formatLocationAddress,
  hasMultipleLocations,
  clinicLocations,
  type WizardFilters,
} from "@/lib/public-wizard-state";
import { IconClock } from "@/components/ui/icons";
import { PractitionerPhoto } from "@/components/ui/practitioner-photo";
import { EmptyBox, FieldLabel, StepHeader } from "./shared";
import s from "../public-booking.module.css";

export function PractitionerStep({
  clinic,
  filters,
  onFiltersChange,
  mode,
  value,
  onPick,
  onAny,
}: {
  /** `vertical` opcional (EV1-C2): sin ella, el copy de Kinesiología de siempre.
   *  `logoUrl` (PH-U2): logo del consultorio para la insignia de la foto; ausente/null = sin insignia. Handoff a PH-S:
   *  `PublicClinic.logoUrl` (hasta entonces el wizard no lo manda y la tarjeta sale sin insignia). */
  clinic: PublicClinic & { vertical?: TenantVertical | null; logoUrl?: string | null };
  filters: WizardFilters;
  onFiltersChange: (next: WizardFilters) => void;
  mode: "pick" | "any";
  value: string | null;
  onPick: (id: string) => void;
  onAny: () => void;
}) {
  const multiLoc = hasMultipleLocations(clinic);
  const coverages = coverageOptions(clinic);
  const pros = filterPractitioners(clinic, filters);
  const filtered = filters.insurerId !== null || filters.locationId !== null;
  const logoUrl = clinic.logoUrl ?? null;

  return (
    <>
      <StepHeader title="¿Con quién querés atenderte?" subtitle="Elegí un profesional o el primer turno libre." />

      {multiLoc && (
        <div role="group" aria-labelledby="booking-location-label">
          <FieldLabel>
            <span id="booking-location-label">¿En qué sede?</span>
          </FieldLabel>
          <div className={s.grid2}>
            <button
              type="button"
              aria-pressed={filters.locationId === null}
              onClick={() => onFiltersChange({ ...filters, locationId: null })}
              className={s.choice}
            >
              <div className={s.choiceTitle}>Me da igual</div>
              <div className={s.choiceSub}>Cualquier sede</div>
            </button>
            {clinicLocations(clinic).map((l) => {
              const addr = formatLocationAddress(l);
              return (
                <button
                  key={l.id}
                  type="button"
                  aria-pressed={filters.locationId === l.id}
                  onClick={() => onFiltersChange({ ...filters, locationId: l.id })}
                  className={s.choice}
                >
                  <div className={s.choiceTitle}>{l.name}</div>
                  {addr && <div className={s.choiceSub}>{addr}</div>}
                </button>
              );
            })}
          </div>
        </div>
      )}

      {coverages.length > 0 && (
        <div>
          <FieldLabel htmlFor="booking-coverage">¿Con qué cobertura venís? (opcional)</FieldLabel>
          <select
            id="booking-coverage"
            className={`k-input ${s.select}`}
            aria-describedby="booking-coverage-help"
            value={filters.insurerId ?? ""}
            onChange={(e) => onFiltersChange({ ...filters, insurerId: e.target.value || null })}
          >
            <option value="">Prefiero no decirlo</option>
            {coverages.map((i) => (
              <option key={i.id} value={i.id}>
                {i.name}
              </option>
            ))}
          </select>
          <p id="booking-coverage-help" className={s.help}>
            Te mostramos solo los profesionales que la aceptan.
          </p>
        </div>
      )}

      {pros.length === 0 ? (
        <EmptyBox>
          {filtered
            ? "Ningún profesional coincide con esa sede o cobertura. Probá con otra opción."
            : "Por ahora no hay profesionales con turnos online."}
        </EmptyBox>
      ) : (
        // CF6d (C-QF-PUB): grilla propia (no `.grid2`, que usan «Tus datos» y el filtro de sedes): 2 profesionales por
        // fila también en celular, con la foto arriba (antes 1 por fila con la foto al lado: a 390 px entraban dos por
        // pantalla). «Primer turno disponible» sigue arriba y a todo el ancho (`.wide`).
        <div className={s.proGrid}>
          {pros.length > 1 && (
            <button
              type="button"
              aria-pressed={mode === "any"}
              onClick={onAny}
              className={`${s.choice} ${s.wide}`}
            >
              <div className={s.choiceTitle}>
                <IconClock size={14} /> Primer turno disponible
              </div>
              <div className={s.choiceSub}>Con cualquier profesional. Te mostramos con quién antes de confirmar.</div>
            </button>
          )}
          {pros.map((p) => {
            // CF4 (PRO): sin especialidad cargada no se muestra nada (solo la matrícula, si hay). Antes Kinesiología
            // rellenaba «Kinesiología», falso para el osteópata del mismo consultorio (EV1-C2 ya lo sacaba en General).
            // CF6d Z (ZB-3): espacio duro (U+00A0) entre «MN» y el número: a 360/390 «MN» quedaba al final de una línea y
            // el número en la siguiente.
            const line = [p.specialty, p.licenseNumber ? `MN\u00a0${p.licenseNumber}` : null]
              .filter(Boolean)
              .join(" · ");
            return (
              <button
                key={p.id}
                type="button"
                aria-pressed={mode === "pick" && p.id === value}
                onClick={() => onPick(p.id)}
                className={`${s.choice} ${s.choiceRow} ${s.proChoice}`}
              >
                {/* Decorativa: el nombre es el texto del botón (el lector no lo repite). */}
                <PractitionerPhoto src={p.photoUrl ?? null} name={p.name} logoUrl={logoUrl} size={64} nameShown />
                <div className={s.choiceMain}>
                  <div className={s.choiceTitle}>{p.name}</div>
                  {line && <div className={s.choiceSub}>{line}</div>}
                  {p.yearsExp != null && <div className={s.choiceMeta}>{p.yearsExp} años de experiencia</div>}
                </div>
              </button>
            );
          })}
        </div>
      )}
    </>
  );
}
