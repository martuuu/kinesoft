/**
 * `bookingFieldAccess` (Planes E1, C8): un campo se escribe si y solo si se
 * puede leer. Caso por caso contra la regla de lectura de
 * `listAgendaBookings` (`showClinical` / `showNotes`), más el nivel `admin`
 * de PD-13, que no habilita nada.
 */
import { describe, it, expect } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { bookingFieldAccess, bookingPractitionerVisibleFor } from "@/lib/booking-field-access";
import type { PatientAccessLevel } from "@/lib/capabilities";

const ALL_RW = { title: "rw", description: "rw", notes: "rw" } as const;
const ALL_HIDDEN = { title: "hidden", description: "hidden", notes: "hidden" } as const;

// ZA-9 (cierre Z de BC2): `bookingPractitionerVisible` es obligatorio. Los casos de antes de BC2 son el turno PROPIO
// (`true`); el turno ajeno lo cubre [HCR-CAP4].
describe("bookingFieldAccess · turno con paciente", () => {
  it("clinical.read + full → los tres rw", () => {
    expect(bookingFieldAccess({ clinical: true, access: "full", hasPatient: true, bookingPractitionerVisible: true })).toEqual(ALL_RW);
  });

  it.each(["admin", "basic", "none"] as PatientAccessLevel[])("clinical.read + %s → los tres ocultos", (access) => {
    expect(bookingFieldAccess({ clinical: true, access, hasPatient: true, bookingPractitionerVisible: true })).toEqual(ALL_HIDDEN);
  });

  it.each(["full", "admin", "basic", "none"] as PatientAccessLevel[])(
    "sin clinical.read + %s → los tres ocultos (Secretaria con sharedPatientView incluida)",
    (access) => {
      expect(bookingFieldAccess({ clinical: false, access, hasPatient: true, bookingPractitionerVisible: true })).toEqual(ALL_HIDDEN);
    }
  );
});

describe("bookingFieldAccess · turno guest (sin paciente)", () => {
  it.each(["full", "admin", "basic", "none"] as PatientAccessLevel[])(
    "clinical.read (acceso %s, se ignora) → los tres rw",
    (access) => {
      expect(bookingFieldAccess({ clinical: true, access, hasPatient: false, bookingPractitionerVisible: true })).toEqual(ALL_RW);
    }
  );

  it.each(["full", "admin", "basic", "none"] as PatientAccessLevel[])(
    "sin clinical.read (acceso %s) → title/description ocultos, notas rw (administrativas)",
    (access) => {
      expect(bookingFieldAccess({ clinical: false, access, hasPatient: false, bookingPractitionerVisible: true })).toEqual({
        title: "hidden",
        description: "hidden",
        notes: "rw",
      });
    }
  );
});

describe("bookingFieldAccess · paridad con la lectura de listAgendaBookings", () => {
  // Copia literal de la regla de `lib/bookings.ts` (listAgendaBookings) para
  // los niveles que existen hoy. Si alguien cambia una de las dos, este test
  // obliga a decidir. (`admin` no existe todavía en esa lectura: S02p.)
  const readRule = (clinical: boolean, access: "full" | "basic" | "none", hasPatient: boolean) => {
    const showClinical = clinical && access !== "basic";
    const showNotes = access !== "basic" && (clinical || !hasPatient);
    return { showClinical, showNotes };
  };
  for (const clinical of [true, false]) {
    for (const hasPatient of [true, false]) {
      // listAgendaBookings: con paciente el acceso es full|basic; sin paciente es "none".
      const levels: Array<"full" | "basic" | "none"> = hasPatient ? ["full", "basic"] : ["none"];
      for (const access of levels) {
        it(`clinical=${clinical} patient=${hasPatient} access=${access}`, () => {
          const r = readRule(clinical, access, hasPatient);
          const w = bookingFieldAccess({ clinical, access, hasPatient, bookingPractitionerVisible: true });
          expect(w.title === "rw").toBe(r.showClinical);
          expect(w.description === "rw").toBe(r.showClinical);
          expect(w.notes === "rw").toBe(r.showNotes);
        });
      }
    }
  }
});

// ─── [HCR-CAP4..6] BC2 · K-CAP (C-HCR9): title/description/notes de un turno CON paciente son del profesional del turno ──
// `full` pasó a ser DATOS (C-HCR1): ya no alcanza para leer o pisar el texto de un turno ajeno. Se suma
// `bookingPractitionerVisible` = el actor es el profesional del turno, o tiene un AUTHOR/CUSTODY vivo de él sobre ese
// paciente (`bookingPractitionerVisibleFor`). Ni el rol (Titular), ni `sharedPatientView`, ni ser el a cargo suman.

describe("[HCR-CAP4] bookingFieldAccess · turno con paciente y bookingPractitionerVisible (C-HCR9)", () => {
  it("clinical.read + full + turno visible → los tres rw", () => {
    expect(bookingFieldAccess({ clinical: true, access: "full", hasPatient: true, bookingPractitionerVisible: true })).toEqual(ALL_RW);
  });

  it("clinical.read + full + turno de OTRO profesional sin AUTHOR/CUSTODY → los tres ocultos (Titular, a cargo, sharedPatientView)", () => {
    expect(bookingFieldAccess({ clinical: true, access: "full", hasPatient: true, bookingPractitionerVisible: false })).toEqual(ALL_HIDDEN);
  });

  it.each(["admin", "basic", "none"] as PatientAccessLevel[])("turno visible pero acceso %s → ocultos (la puerta de datos sigue)", (access) => {
    expect(bookingFieldAccess({ clinical: true, access, hasPatient: true, bookingPractitionerVisible: true })).toEqual(ALL_HIDDEN);
  });

  it.each(["full", "admin", "basic", "none"] as PatientAccessLevel[])("sin clinical.read (%s) → ocultos aunque el turno «sea visible»", (access) => {
    expect(bookingFieldAccess({ clinical: false, access, hasPatient: true, bookingPractitionerVisible: true })).toEqual(ALL_HIDDEN);
  });

  it("guest: bookingPractitionerVisible no cambia nada (no hay HC: las notas son del staff)", () => {
    for (const v of [true, false]) {
      expect(bookingFieldAccess({ clinical: true, access: "none", hasPatient: false, bookingPractitionerVisible: v })).toEqual(ALL_RW);
      expect(bookingFieldAccess({ clinical: false, access: "none", hasPatient: false, bookingPractitionerVisible: v })).toEqual({
        title: "hidden",
        description: "hidden",
        notes: "rw",
      });
    }
  });
});

describe("[HCR-CAP5] bookingPractitionerVisibleFor · el del turno ∪ AUTHOR/CUSTODY de él hacia el actor", () => {
  const none = new Set<string>();
  it("el profesional del turno lo ve", () => {
    expect(bookingPractitionerVisibleFor({ actorPractitionerId: "p1", bookingPractitionerId: "p1", sharedAuthorIds: none })).toBe(true);
  });

  it("con AUTHOR o CUSTODY vivo del profesional del turno hacia el actor lo ve", () => {
    expect(bookingPractitionerVisibleFor({ actorPractitionerId: "p2", bookingPractitionerId: "p1", sharedAuthorIds: new Set(["p1"]) })).toBe(true);
    expect(bookingPractitionerVisibleFor({ actorPractitionerId: "p2", bookingPractitionerId: "p1", sharedAuthorIds: ["p1"] })).toBe(true);
  });

  it("otro profesional sin grant de ESE autor → no (aunque tenga el de otro)", () => {
    expect(bookingPractitionerVisibleFor({ actorPractitionerId: "p2", bookingPractitionerId: "p1", sharedAuthorIds: none })).toBe(false);
    expect(bookingPractitionerVisibleFor({ actorPractitionerId: "p2", bookingPractitionerId: "p1", sharedAuthorIds: new Set(["p3"]) })).toBe(false);
  });

  it("actor sin profesional (Secretaria, Facturación, Titular sin agenda, soporte) → nunca, ni con un set que «matchee»", () => {
    expect(bookingPractitionerVisibleFor({ actorPractitionerId: null, bookingPractitionerId: "p1", sharedAuthorIds: new Set(["p1"]) })).toBe(false);
    expect(bookingPractitionerVisibleFor({ actorPractitionerId: null, bookingPractitionerId: null, sharedAuthorIds: none })).toBe(false);
    expect(bookingPractitionerVisibleFor({ actorPractitionerId: "", bookingPractitionerId: "", sharedAuthorIds: new Set([""]) })).toBe(false);
  });

  it("turno sin profesional (o vacío) → nunca (`null === null` no es «el mismo»)", () => {
    expect(bookingPractitionerVisibleFor({ actorPractitionerId: "p1", bookingPractitionerId: null, sharedAuthorIds: new Set(["p1"]) })).toBe(false);
    expect(bookingPractitionerVisibleFor({ actorPractitionerId: "p1", bookingPractitionerId: "", sharedAuthorIds: new Set([""]) })).toBe(false);
  });
});

// [HCR-CAP6] Ratchet de cableado. `bookingPractitionerVisible` es OPCIONAL solo durante la transición W1 → W3: sin él
// rige la regla vieja (`full` alcanza), que deja leer y pisar el texto de un turno ajeno. Cada llamador lo tiene que
// pasar (R-AG: bookings ×2, bookings-core ×2, bookings-export-internal; R-PAT: patients-profile-internal; U-AG: booking-modal).
// El número solo baja; en 0, el que lo deja en 0 da vuelta CAP6b y vuelve el campo obligatorio (Z).
// BC2 W2 (R-AG, 13-nov): 7 → 2 (cableados bookings ×2, bookings-core ×2 y bookings-export-internal; R-AG suma además la
// regla de ESCRITURA de `clinicalWritable` en bookings.ts). Quedan R-PAT (patients-profile-internal) y U-AG (W3).
// BC2 W3 (U-AG, 13-nov): 2 → 0 (R-PAT ya lo cableó en W2; U-AG cablea el alta de `components/agenda/booking-modal`).
// BC2 Z (ZF1, ZA-9): en 0 el campo pasó a OBLIGATORIO (`tsc` frena a un llamador nuevo sin él). El ratchet queda como
// segunda red (p. ej. un llamador que lo pasa por spread de un objeto sin tipar).
const UNWIRED_BASELINE = 0;

function scan(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name.startsWith(".")) continue;
    const full = join(dir, name);
    if (statSync(full).isDirectory()) scan(full, out);
    else if (/\.(ts|tsx)$/.test(name)) out.push(full);
  }
  return out;
}

/** Llamadas `bookingFieldAccess(` (no la definición) sin `bookingPractitionerVisible` dentro de sus paréntesis. */
function unwiredCalls(): string[] {
  const root = process.cwd();
  const files = ["lib", "app", "components"].flatMap((d) => scan(join(root, d)));
  const out: string[] = [];
  for (const f of files) {
    const src = readFileSync(f, "utf8");
    const re = /bookingFieldAccess\(/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(src))) {
      if (/function\s+$/.test(src.slice(Math.max(0, m.index - 20), m.index))) continue;
      let depth = 0;
      let i = m.index + "bookingFieldAccess".length;
      for (; i < src.length; i++) {
        if (src[i] === "(") depth++;
        else if (src[i] === ")" && --depth === 0) break;
      }
      const args = src.slice(m.index, i + 1);
      if (!args.includes("bookingPractitionerVisible")) {
        out.push(`${relative(root, f)}:${src.slice(0, m.index).split("\n").length}`);
      }
    }
  }
  return out;
}

describe("[HCR-CAP6] bookingFieldAccess · todo llamador pasa bookingPractitionerVisible (C-HCR9)", () => {
  it(`[HCR-CAP6] ratchet: llamadores sin cablear ≤ ${UNWIRED_BASELINE} (solo baja)`, () => {
    const u = unwiredCalls();
    expect(u.length, u.join("\n")).toBeLessThanOrEqual(UNWIRED_BASELINE);
  });

  it("[HCR-CAP6b] ningún llamador sin cablear (lo da vuelta quien deja el ratchet en 0; después el campo pasa a obligatorio)", () => {
    expect(unwiredCalls()).toEqual([]);
  });
});
