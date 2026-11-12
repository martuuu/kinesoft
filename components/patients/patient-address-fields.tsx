"use client";

/**
 * PP-STAFF2 (D-PP-13): bloque «Domicilio» de los formularios de paciente («Cargar paciente» y «Editar paciente» /
 * «Editar datos»). No controlado (`name` + `defaultValue`): el dirty-guard del drawer (`useFormDirty`) lo ve por el
 * FormData como al resto de los campos, y el submit lo lee con `addressFromForm`.
 *
 * Todo o nada (`Patient_address_check`): el texto de ayuda lo dice y el schema lo exige; el CP y el piso/depto son
 * opcionales. La provincia es una de las 24 (`AR_PROVINCES`, el mismo orden que el resto de los formularios).
 */
import { FormField } from "@/components/ui/form-field";
import { AR_PROVINCES } from "@/lib/ar-provinces";
import { ADDRESS_FORM_NAMES, PATIENT_ADDRESS_COPY } from "@/lib/patient-address";
import type { PortalPendingAddressT } from "@/lib/portal-pending-changes";
import { Grid2, Section } from "@/components/patients/profile/ui";

export const PROVINCE_OPTIONS: { value: string; label: string }[] = [
  { value: "", label: "Elegí la provincia" },
  ...AR_PROVINCES.map((p) => ({ value: p.code, label: p.name })),
];

export function PatientAddressFields({
  initial = null,
  fieldErrors = {},
}: {
  initial?: PortalPendingAddressT | null;
  /** Errores con el nombre del form (`addressLine`, …), de `validateAddressForm` o del server. */
  fieldErrors?: Record<string, string[] | undefined>;
}) {
  const err = (k: keyof typeof ADDRESS_FORM_NAMES) => fieldErrors[ADDRESS_FORM_NAMES[k]]?.[0];
  return (
    <Section title={PATIENT_ADDRESS_COPY.sectionTitle}>
      <p style={{ margin: 0, fontSize: 12, color: "var(--navy-500)" }}>{PATIENT_ADDRESS_COPY.sectionHint}</p>
      <Grid2>
        <FormField
          label="Calle y número"
          name={ADDRESS_FORM_NAMES.line}
          defaultValue={initial?.line ?? ""}
          autoComplete="address-line1"
          placeholder="Ej: Thames 1520"
          error={err("line")}
        />
        <FormField
          label="Piso / depto"
          name={ADDRESS_FORM_NAMES.unit}
          defaultValue={initial?.unit ?? ""}
          autoComplete="address-line2"
          placeholder="Ej: 4.° A"
          error={err("unit")}
        />
      </Grid2>
      <Grid2>
        <FormField
          label="Localidad"
          name={ADDRESS_FORM_NAMES.city}
          defaultValue={initial?.city ?? ""}
          autoComplete="address-level2"
          error={err("city")}
        />
        <FormField
          as="select"
          label="Provincia"
          name={ADDRESS_FORM_NAMES.provinceCode}
          defaultValue={initial?.provinceCode ?? ""}
          options={PROVINCE_OPTIONS}
          error={err("provinceCode")}
        />
      </Grid2>
      <Grid2>
        <FormField
          label="Código postal"
          name={ADDRESS_FORM_NAMES.postalCode}
          defaultValue={initial?.postalCode ?? ""}
          autoComplete="postal-code"
          placeholder="Ej: C1414 o 1414"
          error={err("postalCode")}
        />
      </Grid2>
    </Section>
  );
}
