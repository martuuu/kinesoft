/**
 * P4-C (ES4, brief §3.5): DTO de «Mis datos» del portal. Tipos puros.
 *
 * `pending` lleva solo los NOMBRES de los campos con una solicitud de cambio abierta (`changedFieldNames` de
 * `lib/portal-pending-changes.ts`), nunca los valores pedidos: el perfil muestra «Pediste cambiar tu teléfono» y lo que
 * vale es lo que el consultorio apruebe.
 */
import type {
  PortalPendingAddressT,
  PortalPendingChangeField,
  PortalPendingChangesT,
} from "@/lib/portal-pending-changes";

export type PortalProfileDTO = {
  email: string;
  fullName: string | null;
  tenants: {
    slug: string;
    name: string;
    patientName: string;
    /** Turnero público abierto (`turneroPublico`): habilita «Reservar turno». */
    canBook: boolean;
  }[];
  pending: { slug: string; fields: string[]; /** ISO 8601. */ updatedAt: string }[];
};

/**
 * S24d: estado del form «Pedir un cambio» (`useFormState`, anda sin JS). En error vuelven los valores tipeados para
 * re-llenar el form (sin JS la página se re-renderiza con este estado y los inputs arrancan de `values`).
 */
export type PortalProfileFormState =
  | null
  | { status: "sent"; slug: string; fields: string[]; at: number }
  | {
      status: "error";
      slug: string;
      error: string;
      values: Record<string, string>;
      /** ES4-Z (b): error por grupo (`phone`, `email`, `emergencyContact`, `coverage`), debajo de su campo. */
      fieldErrors?: Record<string, string[]>;
    };

/** S24d: estado del «Cerrar sesión en todos lados» (`signOut({ scope: "global" })`). Si sale bien, redirige. */
export type PortalSignOutState = null | { status: "error"; error: string };

/** Nombres de campo en castellano para el aviso de pedidos abiertos (sin valores). */
export const PORTAL_PROFILE_FIELD_LABELS: Record<string, string> = {
  phone: "teléfono",
  email: "email",
  emergencyContact: "contacto de emergencia",
  coverage: "obra social",
  // PP (H-KACC-3): sin estos rótulos la campana diría «Desde el portal: address».
  dateOfBirth: "fecha de nacimiento",
  address: "domicilio",
  passport: "pasaporte",
};

/**
 * PP-ACC (W2, plan §33 §5.1 «Perfil» del consultorio): lo que el paciente ve de SU ficha en ESTE consultorio y el pedido
 * de cambio abierto. Allow-list (C-PP6): datos administrativos de la ficha, nunca notas, diagnóstico ni HC.
 *
 * A diferencia de `PortalProfileDTO.pending` (solo nombres), acá el pedido trae los VALORES pedidos: son los del propio
 * paciente y la pantalla los muestra («Pediste cambiar tu celular a …»). Lo que vale en la ficha es lo que el
 * consultorio apruebe.
 */
export type PortalClinicProfileDTO = {
  slug: string;
  clinicName: string;
  /** Escrituras sin Actor abiertas (consultorio no suspendido): sin eso, «Pedir un cambio» no se ofrece. */
  canRequestChanges: boolean;
  patient: {
    firstName: string;
    lastName: string;
    /** El DNI de la ficha (lo cambia el consultorio: D-PP-12). */
    documentId: string | null;
    /** HF-PASS (M42e): pasaporte de la ficha (llega desde la cuenta con un pedido aprobado). Opcional en el tipo: fixtures viejos. */
    passport?: string | null;
    phone: string | null;
    email: string | null;
    /** «YYYY-MM-DD» (fecha de calendario). */
    dateOfBirth: string | null;
    coverage: { insurerName: string; planName: string | null; memberId: string | null } | null;
    address: PortalPendingAddressT | null;
    emergencyContact: { name: string; relation: string | null; phone: string } | null;
  };
  /** Pedido PENDING de la ficha (a lo sumo uno). null = no hay. */
  pending: { fields: PortalPendingChangeField[]; changes: PortalPendingChangesT; updatedAt: string } | null;
  /**
   * Domicilios VIVOS de la cuenta, para elegir cuál mandar en «Pedir un cambio» («Se cargan desde tu cuenta»): el
   * pedido manda `accountAddressId` y el server lee el domicilio de la cuenta (nunca uno armado por el cliente).
   */
  accountAddresses: { id: string; text: string; label: string | null; isPrimary: boolean }[];
};
