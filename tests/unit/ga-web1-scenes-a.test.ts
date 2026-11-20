/**
 * [GA-WEB-1A-n] WEB-1 · Escenas I (plan «GA» §5.2): contrato de las escenas del turnero, del portal y de los avisos
 * (`components/scenes/{turnero,portal,notification}.*`).
 *
 * Por qué existe: una escena es un dibujo del producto en la landing. El mock anterior se desincronizó (decía
 * «Atendido» donde la app dice «Hecho») y la landing tiene presupuesto cero de JS para esto. El test fija las dos
 * cosas: lo que la escena DICE sale del producto, y lo que la escena ES no puede crecer (sin cliente, sin links, sin
 * colores sueltos, sin reloj propio).
 *
 * Cómo se mira: el componente real con `renderToStaticMarkup` (entorno node, como los render tests) y los archivos
 * fuente por texto. Los CSS Modules llegan a vitest como un mapa de nombres, así que el CSS se lee del archivo.
 */
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { PortalScene } from "@/components/scenes/portal";
import { portalSceneView } from "@/components/scenes/portal.data";
import { MailScene, PushScene, PushToast } from "@/components/scenes/notification";
import { MAIL_COPIED, SCENE_WINDOWS, mailSceneView, pushSceneView } from "@/components/scenes/notification.data";
import { TurneroPickScene, TurneroScene } from "@/components/scenes/turnero";
import { PlanScene } from "@/components/scenes/plan";
import { planSceneView } from "@/components/scenes/plan.data";
import { SCENE_STORY, TURNERO_COPIED, turneroPickView, turneroSceneView } from "@/components/scenes/turnero.data";

import { RESULT_COPY, RESULT_MONEY_COPY, RESULT_OUTCOME_COPY } from "@/components/booking/booking-result";
import { HOME_COPY } from "@/components/portal/clinic/clinic-copy";
import { BRAND_NAME } from "@/lib/brand";
import { bookingPushPayload } from "@/lib/booking-pro-notify-logic";
import { DEMO_CLINIC, DEMO_DAY, DEMO_DEPOSIT_CENTS } from "@/lib/demo-data";
import { patientBookingConfirmedEmail } from "@/lib/email/templates-bookings";
import { formatARS } from "@/lib/format";
import { ONLINE_PAYMENT_NOTIFICATION_COPY } from "@/lib/online-payments-copy";
import { SELF_SERVICE_COPY } from "@/lib/portal-self-service-copy";
import { checkoutCopyFor, clinicInitials } from "@/lib/public-wizard-state";

const ROOT = process.cwd();
const read = (rel: string) => readFileSync(join(ROOT, rel), "utf8");

const TSX = ["components/scenes/turnero.tsx", "components/scenes/portal.tsx", "components/scenes/notification.tsx"];
const DATA = ["components/scenes/turnero.data.ts", "components/scenes/portal.data.ts", "components/scenes/notification.data.ts"];
const CSS = ["components/scenes/turnero.module.css", "components/scenes/portal.module.css", "components/scenes/notification.module.css"];

/** Sin comentarios: un comentario puede nombrar `href` o un hex para explicar por qué NO están. */
const stripJs = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");
const stripCss = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, "");

/** Todas las formas en que se monta cada escena. El nombre es el `data-scene` de la raíz. */
const SCENES: { name: string; el: () => ReactElement }[] = [
  { name: "turnero", el: () => createElement(TurneroScene) },
  { name: "turnero-pick", el: () => createElement(TurneroPickScene) },
  { name: "portal", el: () => createElement(PortalScene) },
  { name: "portal-phone", el: () => createElement(PortalScene, { framed: true }) },
  { name: "push", el: () => createElement(PushScene) },
  { name: "push-toast", el: () => createElement(PushToast) },
  { name: "mail", el: () => createElement(MailScene) },
];
const html = (name: string) => renderToStaticMarkup(SCENES.find((s) => s.name === name)!.el());

const decode = (s: string) =>
  s.replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
/** El texto que se lee, pieza por pieza (en orden de documento). */
const texts = (markup: string) =>
  markup
    .replace(/<[^>]+>/g, "\n")
    .split("\n")
    .map((t) => decode(t).trim())
    .filter(Boolean);

afterEach(() => {
  vi.useRealTimers();
});

describe("[GA-WEB-1A] escenas del turnero, del portal y de los avisos", () => {
  it("[GA-WEB-1A-1] sin `href` ni nada que se pueda enfocar o accionar", () => {
    for (const f of TSX) {
      const code = stripJs(read(f));
      expect(code, f).not.toMatch(/\bhref\b/);
      expect(code, f).not.toMatch(/from\s+["']next\/link["']/);
      // Ningún manejador de eventos: `onClick={…}`, `onChange={…}`.
      expect(code, f).not.toMatch(/\bon[A-Z]\w*\s*=/);
    }
    for (const s of SCENES) {
      const m = html(s.name);
      expect(m, s.name).not.toMatch(/\shref=/);
      expect(m, s.name).not.toMatch(/<(a|button|input|select|textarea|form|iframe|img|script|style|link)\b/);
      expect(m, s.name).not.toMatch(/\s(tabindex|contenteditable|on[a-z]+)=/);
    }
  });

  it('[GA-WEB-1A-2] componentes de servidor: sin `"use client"`, sin hooks y con `server-only`', () => {
    for (const f of [...TSX, ...DATA]) {
      const src = read(f);
      expect(src, f).not.toMatch(/^\s*["']use client["']/m);
      expect(stripJs(src), f).not.toMatch(/\buse(State|Effect|Ref|Memo|Callback|Reducer|Context|Id|LayoutEffect)\b/);
    }
    for (const f of TSX) expect(read(f).startsWith('import "server-only";'), f).toBe(true);
  });

  it("[GA-WEB-1A-3] sin hex ni colores literales: todo sale de los tokens de globals.css", () => {
    const HEX = /#[0-9a-fA-F]{3,8}\b/;
    const FUNC = /\b(rgb|rgba|hsl|hsla|hwb|lab|lch|oklab|oklch)\(/;
    for (const f of [...TSX, ...DATA]) {
      const code = stripJs(read(f));
      expect(code, f).not.toMatch(HEX);
      expect(code, f).not.toMatch(FUNC);
    }
    for (const f of CSS) {
      const css = stripCss(read(f));
      expect(css, f).not.toMatch(HEX);
      expect(css, f).not.toMatch(FUNC);
      // Las únicas fuentes: los tokens. Un `font-family` con nombre literal se saltea el self-hosting de next/font.
      for (const m of css.matchAll(/font-family:\s*([^;]+);/g)) expect(m[1], f).toMatch(/^var\(--font-(sans|mono)\)$/);
    }
    // El markup tampoco trae colores por `style` que no sean un token.
    for (const s of SCENES) {
      for (const m of html(s.name).matchAll(/style="([^"]*)"/g)) expect(m[1], s.name).toMatch(/^background:var\(--[a-z0-9-]+\)$/);
    }
  });

  it("[GA-WEB-1A-4] la raíz de cada escena es una sola, `aria-hidden` e `inert`", () => {
    for (const s of SCENES) {
      const m = html(s.name);
      const root = /^<div\b[^>]*>/.exec(m)?.[0] ?? "";
      expect(root, s.name).toContain('aria-hidden="true"');
      // El atributo tiene que SALIR en el HTML: React 18 lo descarta si llega como booleano (ver `INERT` en turnero.tsx).
      expect(root, s.name).toMatch(/\sinert(=""|\s|>)/);
      expect(root, s.name).toContain(`data-scene="${s.name}"`);
      // Una sola raíz: no hay hermanos sueltos afuera del árbol `aria-hidden`.
      expect(m.match(/data-scene=/g), s.name).toHaveLength(1);
      expect(m.endsWith("</div>"), s.name).toBe(true);
    }
  });

  it("[GA-WEB-1A-5] turnero: los rótulos son los del producto", () => {
    // 1 · Literales copiados de archivos `"use client"`: paridad contra el archivo real.
    expect(TURNERO_COPIED.resultTitle).toBe(RESULT_COPY.deposit.title);
    expect(TURNERO_COPIED.resultEmailSent).toBe(RESULT_OUTCOME_COPY.emailSent);
    const wizard = read("components/booking/public-booking-wizard.tsx");
    expect(wizard).toContain(`const STEPS = [${TURNERO_COPIED.steps.map((s) => JSON.stringify(s)).join(", ")}] as const;`);
    expect(wizard).toContain(`>${TURNERO_COPIED.summaryTitle}</h2>`);
    expect(wizard).toContain(`<Row label="${TURNERO_COPIED.rowPractitioner}"`);
    expect(wizard).toContain(`<Row label="${TURNERO_COPIED.rowWhen}"`);
    expect(read("components/booking/wizard/slot-window-step.tsx")).toContain(`<StepHeader title="${TURNERO_COPIED.slotTitle}"`);
    const practitioner = read("components/booking/wizard/practitioner-step.tsx");
    expect(practitioner).toContain(`<StepHeader title="${TURNERO_COPIED.practitionerTitle}"`);
    expect(practitioner).toContain(`/> ${TURNERO_COPIED.anyTitle}`);
    expect(practitioner).toContain(`>${TURNERO_COPIED.anySub}.`);
    // La pantalla de resultado usa las mismas dos filas.
    const result = read("components/booking/booking-result.tsx");
    expect(result).toContain(`<DetailRow label="${TURNERO_COPIED.rowPractitioner}"`);
    expect(result).toContain(`label="${TURNERO_COPIED.rowWhen}"`);
    // El `// claim-ok:` de la frase del mail apunta a la línea donde vive la frase real (que no se pudra).
    const claim = /claim-ok:\s*(\S+):(\d+)/.exec(read("components/scenes/turnero.data.ts"));
    expect(claim).not.toBeNull();
    expect(read(claim![1]).split("\n")[Number(claim![2]) - 1]).toContain(TURNERO_COPIED.resultEmailSent);

    // 2 · Lo que sale de módulos puros: el botón y la seña son los que da el producto con los datos de la historia.
    const v = turneroSceneView();
    const checkout = checkoutCopyFor({
      payment: { mode: "REQUIRED", quote: { amountCents: SCENE_STORY.depositCents, chargeKind: "DEPOSIT" }, cancellationNote: null },
      priceCents: SCENE_STORY.service.priceCents,
    });
    expect(checkout.online).toBe(true);
    expect(v.cta).toBe(checkout.cta);
    expect(v.result.rows.at(-1)).toEqual({ label: RESULT_MONEY_COPY.depositPaid, value: formatARS(SCENE_STORY.depositCents) });
    expect(v.steps).toHaveLength(TURNERO_COPIED.steps.length);
    expect(v.steps.indexOf("on")).toBe(TURNERO_COPIED.steps.indexOf("Fecha y hora"));

    // 3 · Y eso es lo que se pinta.
    const t = texts(html("turnero"));
    for (const label of [v.title, v.summary.title, v.summary.practitioner.label, v.summary.when.label, v.cta, v.result.title, v.result.lead])
      expect(t).toContain(label);
    expect(t).toContain(RESULT_MONEY_COPY.depositPaid);
    const pick = texts(html("turnero-pick"));
    for (const label of [TURNERO_COPIED.practitionerTitle, TURNERO_COPIED.anyTitle, TURNERO_COPIED.anySub]) expect(pick).toContain(label);
    // El link que se muestra es el del turnero real del consultorio de la demo.
    expect(turneroPickView().link).toBe(`${SCENE_STORY.siteHost}/c/${DEMO_CLINIC.slug}/booking`);
  });

  it("[GA-WEB-1A-6] avisos: el push y el mail dicen lo que el producto manda, y callan lo que el producto calla", () => {
    const c = SCENE_STORY;
    const patient = `${c.patient.firstName} ${c.patient.lastName}`;

    // Push de la reserva: el payload del envío real, sin el paciente ni el servicio (se lee en la pantalla bloqueada).
    const push = bookingPushPayload({ tenantName: c.clinic.name, scheduledFor: c.booking });
    const v = pushSceneView();
    expect(v.notices[0]).toEqual({ key: "booking", title: push.title, body: push.body });
    expect(v.notices[0].body).not.toContain(c.patient.lastName);
    expect(v.notices[0].body).not.toContain(c.service.name);
    expect(v.app).toBe(BRAND_NAME);
    // La seña: título de la campana (`lib/mp-connect/consume.ts`). `deposit={false}` la saca.
    expect(v.notices[1].title).toBe(ONLINE_PAYMENT_NOTIFICATION_COPY.depositTitle(formatARS(c.depositCents)));
    const lock = texts(html("push"));
    expect(lock).toEqual(expect.arrayContaining([push.title, push.body, v.notices[1].title, v.clock]));
    const alone = texts(renderToStaticMarkup(createElement(PushScene, { deposit: false })));
    expect(alone).toContain(push.title);
    expect(alone).not.toContain(v.notices[1].title);
    // El aviso suelto es el de la reserva.
    expect(texts(html("push-toast"))).toEqual([BRAND_NAME, v.ago, push.title, push.body]);

    // Mail: cada texto de la escena está en el mail real, generado con los mismos datos.
    const real = patientBookingConfirmedEmail({
      clinic: { name: c.clinic.name },
      patientFirstName: c.patient.firstName,
      practitionerName: c.julia.name,
      scheduledFor: c.booking,
      durationMin: c.service.durationMin,
      locationName: null,
      locationAddress: null,
      manageUrl: `https://${c.siteHost}/booking/demo/gestionar`,
      icsUrl: null,
      signupUrl: null,
      deposit: { paidCents: c.depositCents, remainingCents: c.service.priceCents - c.depositCents },
      windows: { ...SCENE_WINDOWS, refundOnCancel: true },
    });
    const m = mailSceneView();
    expect(real.text).toContain(m.title);
    expect(real.text).toContain(m.policy);
    expect(real.text).toContain(`${m.cta}:`);
    expect(real.text).toContain(MAIL_COPIED.depositPaid(formatARS(c.depositCents)));
    expect(real.text).toContain(`Profesional: ${c.julia.name}.`);
    // «Jueves 19 de noviembre · 10:30 a 11:15» ↔ «Día y hora: jueves 19 de noviembre, 10:30 a 11:15».
    expect(real.text.toLowerCase()).toContain(m.box.main.toLowerCase().replace(" · ", ", "));
    const mail = texts(html("mail"));
    for (const label of [m.title, m.box.main, m.box.sub, m.policy, m.cta, c.clinic.name, `para ${patient}`]) expect(mail).toContain(label);
    // El mail real no nombra el servicio (C-PP6): la escena tampoco.
    expect(real.text).not.toContain(c.service.name);
    expect(mail.join(" ")).not.toContain(c.service.name);
  });

  it("[GA-WEB-1A-7] portal: saludo, próximo turno y accesos con el copy del Inicio real", () => {
    const v = portalSceneView();
    expect(v.greeting).toBe(HOME_COPY.greeting(SCENE_STORY.patient.firstName));
    expect(v.next.label).toBe(HOME_COPY.next);
    expect([v.next.primary, v.next.secondary]).toEqual([SELF_SERVICE_COPY.actions.reschedule, HOME_COPY.see]);
    // Sin plan ni ejercicios, la tercera entrada es «Documentos» (lo decide `portalClinicNav`, no la escena).
    expect(v.quick).toEqual([HOME_COPY.book, HOME_COPY.myBookings, "Documentos", HOME_COPY.payments]);
    for (const name of ["portal", "portal-phone"]) {
      expect(texts(html(name))).toEqual([
        DEMO_CLINIC.initials,
        DEMO_CLINIC.name,
        v.greeting,
        v.next.label,
        v.next.when,
        v.next.meta,
        v.next.primary,
        v.next.secondary,
        ...v.quick,
      ]);
    }
  });

  it("[GA-WEB-1A-8] render estable: no depende del reloj ni cambia entre dos renders", () => {
    const first = SCENES.map((s) => html(s.name));
    // Otro «hoy»: si una escena leyera el reloj, «Jueves 19 de noviembre» pasaría a llevar año o a decir «Hoy».
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2031-03-03T03:03:03.000Z"));
    expect(SCENES.map((s) => html(s.name))).toEqual(first);
    vi.setSystemTime(new Date("2026-11-19T13:00:00.000Z"));
    expect(SCENES.map((s) => html(s.name))).toEqual(first);

    // Lo que se lee (fechas en hora de Argentina; la suite corre en TZ=UTC y en TZ=AR con el mismo resultado).
    expect(texts(html("turnero"))).toEqual([
      "CA",
      "Consultorio Almagro",
      "Elegí día y horario",
      "Lic. Julia Paredes · Primera consulta",
      "Jue 19",
      "Vie 20",
      "Lun 23",
      "09:00",
      "09:30",
      "10:30",
      "11:15",
      "15:00",
      "16:30",
      "Tu turno",
      "Profesional",
      "Lic. Julia Paredes",
      "Fecha y hora",
      "Jue 19 nov, 10:30",
      "Pagar y reservar",
      "¡Turno confirmado!",
      "Te mandamos un email con los datos del turno.", // claim-ok: components/booking/booking-result.tsx:70
      "Profesional",
      "Lic. Julia Paredes",
      "Fecha y hora",
      "Jue 19 nov, 10:30",
      "Seña pagada",
      formatARS(600_000),
    ]);
    expect(texts(html("portal"))).toContain("Jueves 19 de noviembre, 10:30");
    expect(texts(html("push"))).toEqual(expect.arrayContaining(["08:11", "jueves 19 de noviembre", "jue 19/11 · 10:30 · Consultorio Almagro"]));
    expect(texts(html("mail"))).toContain("Jueves 19 de noviembre · 10:30 a 11:15");
  });

  it("[GA-WEB-1A-9] movimiento: las piezas leen `--p` y el reloj es el de la base (ningún `animation` propio)", () => {
    for (const f of CSS) {
      const css = stripCss(read(f));
      // Sin reloj propio: ni animaciones ni transiciones. Una escena con su `@keyframes` no se queda quieta cuando ya
      // estaba a la vista (`data-inview="0"`) ni comparte reloj con la de al lado.
      expect(css, f).not.toMatch(/@keyframes|\banimation(-[a-z-]+)?\s*:|\btransition(-[a-z-]+)?\s*:|@property/);
      // Toda lectura de `--p` trae el 1 de respaldo: sin la variable, la escena se ve terminada.
      for (const m of css.matchAll(/var\(--p\b[^)]*\)/g)) expect(m[0], f).toBe("var(--p, 1)");
    }
    expect(stripCss(read(CSS[0]))).toContain("var(--p, 1)");
    expect(stripCss(read(CSS[2]))).toContain("var(--p, 1)");

    const rootOf = (el: ReactElement) => /^<div\b[^>]*>/.exec(renderToStaticMarkup(el))![0];
    // Por defecto la isla la tiene que encontrar (`data-play`); `off` y las escenas quietas no piden reloj.
    for (const C of [TurneroScene, PushScene, MailScene]) {
      expect(rootOf(createElement(C))).toContain('data-play=""');
      expect(rootOf(createElement(C, { run: "off" }))).not.toContain("data-play");
      // `load` corre sola al montar: no espera a la isla.
      expect(rootOf(createElement(C, { run: "load" }))).not.toContain("data-play");
      expect(rootOf(createElement(C, { run: "load" }))).not.toBe(rootOf(createElement(C, { run: "off" })));
      // Corrida 4b (API unificada con `agenda.tsx` y `kit-b.tsx`): el modo efectivo va en `data-run`.
      for (const run of ["view", "load", "off"] as const) expect(rootOf(createElement(C, { run }))).toContain(`data-run="${run}"`);
    }
    for (const el of [createElement(TurneroPickScene), createElement(PortalScene), createElement(PortalScene, { framed: true }), createElement(PushToast)]) {
      expect(rootOf(el)).not.toContain("data-play");
      expect(rootOf(el)).toContain('data-run="off"');
    }
    // La clase de quien la monta llega a la raíz en todos los modos.
    for (const run of ["view", "load", "off"] as const)
      expect(rootOf(createElement(TurneroScene, { run, className: "de-afuera" }))).toMatch(/class="[^"]*\bde-afuera\b/);
  });

  it("[GA-WEB-1A-10] medidas: todo en `--sc-u`, para que quien la monta la escale", () => {
    for (const f of CSS) {
      const css = stripCss(read(f));
      // Los únicos `px` permitidos: el respaldo de `--sc-u` y el radio de píldora.
      const loose = css.replace(/var\(--sc-u, 1px\)/g, "").replace(/\b999px\b/g, "");
      expect(loose.match(/-?[\d.]+px\b/g) ?? [], f).toEqual([]);
      // Tampoco otras unidades de largo. `em` solo en `letter-spacing`, que tiene que seguir a la letra.
      expect(loose.replace(/letter-spacing:[^;]+;/g, ""), f).not.toMatch(/-?[\d.]+(rem|em|vw|vh|cqw|pt)\b/);
      for (const m of css.matchAll(/var\(--sc-u\b[^)]*\)/g)) expect(m[0], f).toBe("var(--sc-u, 1px)");
    }
  });

  it("[GA-WEB-1A-12] las clases que comparten elemento con la raíz no pisan a `.scene` (el orden entre módulos no está garantizado)", () => {
    const props = (file: string, cls: string) => {
      const block = new RegExp(`(?:^|\\n)\\.${cls} \\{([^}]*)\\}`).exec(stripCss(read(file)))?.[1];
      expect(block, `${file} .${cls}`).toBeTruthy();
      return [...block!.matchAll(/(?:^|;|\n)\s*([a-z-]+)\s*:/g)].map((m) => m[1]);
    };
    const scene = props(CSS[0], "scene");
    expect(scene).toEqual(expect.arrayContaining(["color", "font-family", "font-size", "line-height"]));
    for (const [file, cls] of [
      [CSS[0], "phone"],
      [CSS[0], "card"],
      [CSS[1], "loose"],
      [CSS[2], "lock"],
      [CSS[2], "mailRoot"],
    ] as const)
      expect(props(file, cls).filter((p) => scene.includes(p)), `${file} .${cls}`).toEqual([]);
  });

  it("[GA-WEB-1A-11] la historia sale del elenco único (`lib/demo-data.ts`) y es coherente", () => {
    const c = SCENE_STORY;
    expect(c.clinic).toBe(DEMO_CLINIC);
    expect(clinicInitials(c.clinic.name)).toBe(c.clinic.initials);
    expect(c.depositCents).toBe(DEMO_DEPOSIT_CENTS);
    expect(c.depositCents).toBeLessThan(c.service.priceCents);
    expect(c.booking.toISOString()).toBe(`${DEMO_DAY}T13:30:00.000Z`);
    // El horario que se elige es uno de los que se ofrecen, y uno solo.
    const v = turneroSceneView();
    expect(v.slots.filter((s) => s.picked).map((s) => s.time)).toEqual(["10:30"]);
    expect(v.days.filter((d) => d.on).map((d) => d.label)).toEqual(["Jue 19"]);
    expect(turneroPickView().slots.filter((s) => s.picked)).toHaveLength(1);
    // El portal mira el turno desde antes (ver `portalNow`): no es «Hoy».
    expect(c.portalNow.getTime()).toBeLessThan(c.booking.getTime());
    // Las tres escenas hablan del mismo consultorio y del mismo turno.
    expect(portalSceneView().clinic).toEqual(v.clinic);
    expect(mailSceneView().clinic).toEqual(v.clinic);
  });
});

describe("[GA-INT5-DEP] variante sin seña (deploy con los cobros online apagados)", () => {
  const seña = /seña/i;
  const amount = formatARS(DEMO_DEPOSIT_CENTS).replace(/\s/g, " ");
  const plain = (el: ReactElement) => renderToStaticMarkup(el).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

  it("turnero: el botón es el que el producto pone sin cobro y la confirmación no muestra la seña", () => {
    const v = turneroSceneView({ deposit: false });
    expect(v.cta).toBe(checkoutCopyFor({ payment: null, priceCents: SCENE_STORY.service.priceCents }).cta);
    expect(v.cta).not.toBe(turneroSceneView().cta);
    expect(v.result.rows.map((r) => r.label)).toEqual([TURNERO_COPIED.rowPractitioner, TURNERO_COPIED.rowWhen]);
    const t = plain(createElement(TurneroScene, { deposit: false }));
    expect(t).not.toMatch(seña);
    expect(t).not.toContain(amount);
    // Default: con la seña, como antes.
    expect(plain(createElement(TurneroScene))).toContain(amount);
  });

  it("mail: la tarjeta del turno sin la seña", () => {
    expect(mailSceneView({ deposit: false }).box.sub).toBe(SCENE_STORY.julia.name);
    expect(plain(createElement(MailScene, { deposit: false }))).not.toMatch(seña);
    expect(plain(createElement(MailScene))).toMatch(seña);
  });

  it("plan: sin la seña del plan pagada online", () => {
    const tag = planSceneView().deposit;
    expect(renderToStaticMarkup(createElement(PlanScene))).toContain(tag.replace(/\s/g, " ").split(" ")[0]);
    expect(plain(createElement(PlanScene, { deposit: false }))).not.toMatch(seña);
  });

  it("las páginas pasan el flag: home (día y roles), /funcionalidades y /para/*", () => {
    const src = (f: string) => readFileSync(join(process.cwd(), f), "utf8");
    expect(src("components/marketing/home/day.tsx")).toMatch(/<TurneroScene run="off" deposit=\{flags\.onlinePayments\}/);
    expect(src("components/marketing/home/day.tsx")).toMatch(/<MailScene run="off" deposit=\{flags\.onlinePayments\}/);
    expect(src("components/marketing/home/roles.tsx")).toMatch(/<MailScene run="off" deposit=\{flags\.onlinePayments\}/);
    const fun = src("components/marketing/features/scene-slot.tsx");
    for (const c of ["TurneroScene", "MailScene", "PlanScene"]) expect(fun, c).toMatch(new RegExp(`<${c}[^>]*deposit=\\{flags\\.onlinePayments\\}`));
    expect(src("components/marketing/segments/scene-slot.tsx")).toMatch(/<PlanScene soft deposit=\{deposit\}/);
  });
});
