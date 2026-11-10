/**
 * Nombre corto del paciente (Martin, 10-nov): nombre de pila completo + inicial del apellido, para que nadie se
 * confunda cuando lo llaman. Fuente única `lib/patient-short-name.ts` (Sala, Recepción, avisos, TV y Mes).
 */
import { describe, expect, it } from "vitest";
import {
  disambiguateShortNames,
  givenWordsOf,
  shortNameFromParts,
  shortPatientName,
} from "@/lib/patient-short-name";
import { buildDisplayFeed, type DisplayFeedRow } from "@/lib/display-feed-state";
import { callAnnouncement } from "@/lib/sala-board-state";

describe("[CF5-SN1] nombre y apellido por separado", () => {
  it("nombre de pila completo + inicial del primer apellido", () => {
    expect(shortNameFromParts("María José", "González")).toBe("María José G.");
    expect(shortNameFromParts("María", "González Pérez")).toBe("María G.");
    expect(shortNameFromParts("Juan Carlos", "de la Torre")).toBe("Juan Carlos T.");
    expect(shortNameFromParts("María de los Ángeles", "Pérez")).toBe("María de los Ángeles P.");
    expect(shortNameFromParts("  Ana   Laura ", "  ruiz ")).toBe("Ana Laura R.");
  });

  it("partícula en minúscula no da inicial; apellido todo en minúscula igual da mayúscula", () => {
    expect(shortNameFromParts("Juan", "del Valle")).toBe("Juan V.");
    expect(shortNameFromParts("Juan", "de la torre")).toBe("Juan T.");
    expect(shortNameFromParts("Luis", "D'Angelo")).toBe("Luis D.");
    expect(shortNameFromParts("Ángel", "Ñúñez")).toBe("Ángel Ñ.");
  });

  it("sin nombre de pila: solo la inicial (el apellido nunca sale entero); sin apellido: el nombre", () => {
    expect(shortNameFromParts("", "González")).toBe("G.");
    expect(shortNameFromParts("María José", "")).toBe("María José");
    expect(shortNameFromParts("", "")).toBe("");
  });
});

describe("[CF5-SN2] nombre unido de la agenda + patientGivenWords", () => {
  it("con el corte del server, el nombre compuesto sale entero", () => {
    expect(shortPatientName({ patientName: "María José González", patientGivenWords: 2 })).toBe("María José G.");
    expect(shortPatientName({ patientName: "María de los Ángeles Pérez", patientGivenWords: 4 })).toBe("María de los Ángeles P.");
    expect(shortPatientName({ patientName: "María José", patientGivenWords: 2 })).toBe("María José");
  });

  it("0 = sin nombre de pila → solo la inicial", () => {
    expect(shortPatientName({ patientName: " González Pérez", patientGivenWords: 0 })).toBe("G.");
  });

  it("sin el dato (nombre de una palabra) vale la heurística de siempre", () => {
    expect(shortPatientName({ patientName: "María González" })).toBe("María G.");
    expect(shortPatientName("María González Pérez")).toBe("María G.");
    expect(shortPatientName("Juan del Valle")).toBe("Juan V.");
    expect(shortPatientName("Cher")).toBe("Cher");
    expect(shortPatientName("")).toBe("");
  });

  it("invitado «Apellido, Nombre» se da vuelta; una palabra queda tal cual", () => {
    expect(shortPatientName("Pérez, Juan")).toBe("Juan P.");
    expect(shortPatientName("Pérez")).toBe("Pérez");
  });

  it("givenWordsOf solo manda el dato cuando la heurística se equivocaría", () => {
    expect(givenWordsOf("María")).toBeUndefined();
    expect(givenWordsOf("María José")).toBe(2);
    expect(givenWordsOf("  ")).toBe(0);
  });

  it("el anuncio de la sala usa el nombre compuesto", () => {
    expect(callAnnouncement({ patientName: "María José González", patientGivenWords: 2 }, "Consultorio 2", null)).toBe(
      "Pase María José G. · Consultorio 2",
    );
  });
});

describe("[CF5-SN3] mismo nombre corto: se agrega la hora (TV)", () => {
  it("dos «María G.» llevan la hora; el resto queda igual", () => {
    const m = disambiguateShortNames([
      { key: "a", short: "María G.", time: "10:00" },
      { key: "b", short: "María G.", time: "10:30" },
      { key: "c", short: "Juan P.", time: "11:00" },
    ]);
    expect(m.get("a")).toBe("María G. · 10:00");
    expect(m.get("b")).toBe("María G. · 10:30");
    expect(m.get("c")).toBe("Juan P.");
  });

  it("en el feed de la TV: llamada y en espera con el mismo nombre corto no se confunden", () => {
    const NOW = new Date("2026-11-10T15:00:00.000Z");
    const base: DisplayFeedRow = {
      bookingId: "x",
      startTime: NOW,
      status: "CONFIRMED",
      patientName: null,
      guestName: null,
      arrivedAt: new Date(NOW.getTime() - 20 * 60_000),
      calledAt: null,
      attendingAt: null,
      room: null,
      practitioner: null,
    };
    const f = buildDisplayFeed(
      [
        { ...base, bookingId: "a", patientName: "María González", startTime: new Date("2026-11-10T13:00:00.000Z"), calledAt: new Date(NOW.getTime() - 60_000) },
        { ...base, bookingId: "b", patientName: "María Gómez", startTime: new Date("2026-11-10T13:30:00.000Z") },
        { ...base, bookingId: "c", patientName: "María José García", patientGivenWords: 2, startTime: new Date("2026-11-10T14:00:00.000Z") },
      ],
      { nameMode: "SHORT_NAME", now: NOW },
    );
    expect(f.hero?.label).toBe("María G. · 10:00");
    expect(f.waiting.map((w) => w.label)).toEqual(["María G. · 10:30", "María José G."]);
  });
});
