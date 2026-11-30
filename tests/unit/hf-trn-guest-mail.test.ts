/**
 * HF-TRN (decisión de Martin del 29-nov): a quién le escribe el mail al paciente de un turno (`patientMailRecipient`). Lo
 * de punta a punta (turnero, reprogramar y cancelar con los símbolos reales) está en `tests/integration/hf-mail.test.ts`
 * `[HF-MAIL4]` / `[HF-MAIL5]`.
 */
import { describe, it, expect } from "vitest";
import { guestFirstName, patientMailRecipient } from "@/lib/booking-guest-mail";

describe("[HF-TRN-M] destinatario del mail al paciente", () => {
  it("[HF-TRN-M1] la cuenta manda, después la ficha; el tipeado nunca si hay alguno de los dos", () => {
    const base = { patientFirstName: "Ficha", guestEmail: "tipeado@x.com", guestName: "Tipeado Uno" };
    expect(patientMailRecipient({ ...base, accountEmail: "cuenta@x.com", patientEmail: "ficha@x.com" })).toEqual({
      to: "cuenta@x.com",
      firstName: "Ficha",
      viaGuest: false,
    });
    expect(patientMailRecipient({ ...base, patientEmail: "ficha@x.com" })).toEqual({ to: "ficha@x.com", firstName: "Ficha", viaGuest: false });
  });

  it("[HF-TRN-M2] ficha sin email y sin cuenta → el email tipeado, con el nombre TIPEADO y `viaGuest`", () => {
    expect(
      patientMailRecipient({ patientEmail: null, accountEmail: null, patientFirstName: "Ficha", guestEmail: " tipeado@x.com ", guestName: "María José Pérez" })
    ).toEqual({ to: "tipeado@x.com", firstName: "María", viaGuest: true });
    // Email vacío en la ficha cuenta como sin email.
    expect(patientMailRecipient({ patientEmail: "  ", patientFirstName: "Ficha", guestEmail: "t@x.com", guestName: null })).toEqual({
      to: "t@x.com",
      firstName: null,
      viaGuest: true,
    });
  });

  it("[HF-TRN-M3] sin ningún email → null (no hay mail)", () => {
    expect(patientMailRecipient({ patientEmail: null, patientFirstName: "Ficha", guestEmail: null, guestName: "X Y" })).toEqual({
      to: null,
      firstName: "Ficha",
      viaGuest: false,
    });
    expect(guestFirstName("  ")).toBeNull();
    expect(guestFirstName("Ana   Pérez")).toBe("Ana");
  });
});
