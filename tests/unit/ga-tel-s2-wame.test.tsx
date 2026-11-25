/**
 * GA WA2 · TEL-S2: los dos `wa.me` que se armaban con los dígitos crudos (`booking-unavailable.tsx` y
 * `directory-copy.ts`) pasan a `waMeHref` de `lib/phone.ts`. Un «011 15 5555-5555» viejo (D-TEL-2: sin backfill) abría
 * `wa.me/01115…` = «el número no está en WhatsApp»; un fijo cargado como WhatsApp, igual. Se testea el símbolo real.
 */
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { BookingUnavailable } from "@/components/booking/booking-unavailable";
import { clinicContactChannels } from "@/components/directory/directory-copy";

const unavailable = (whatsapp: string | null) =>
  renderToStaticMarkup(
    <BookingUnavailable contact={{ name: "Consultorio Norte", phone: null, whatsapp, email: null }} />
  );

describe("[GA-TEL-S2] wa.me con E.164", () => {
  it("[GA-TEL-S2-7] turnero cerrado: crudo viejo → wa.me al E.164; fijo o basura → sin canal WhatsApp", () => {
    const html = unavailable("011 15 5555-5555");
    expect(html).toContain('href="https://wa.me/5491155555555"');
    expect(html).not.toContain("wa.me/011");
    expect(unavailable("+5491155555555")).toContain('href="https://wa.me/5491155555555"');
    expect(unavailable("+59899123456")).toContain('href="https://wa.me/59899123456"');
    expect(unavailable("0341 455-1234")).not.toContain("wa.me");
    expect(unavailable("viejo")).not.toContain("wa.me");
  });

  it("[GA-TEL-S2-8] directorio: mismo criterio y el teléfono se muestra formateado", () => {
    expect(clinicContactChannels({ phone: null, whatsapp: "011 15 5555-5555" })).toEqual([
      { label: "WhatsApp", value: "+54 9 11 5555-5555", href: "https://wa.me/5491155555555", external: true },
    ]);
    expect(clinicContactChannels({ phone: null, whatsapp: "+5493415551234" })[0]?.href).toBe("https://wa.me/5493415551234");
    expect(clinicContactChannels({ phone: "011 4555-1234", whatsapp: "011 4555-1234" }).map((c) => c.label)).toEqual(["Teléfono"]);
    expect(clinicContactChannels({ phone: null, whatsapp: "   " })).toEqual([]);
  });
});
