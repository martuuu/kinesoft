import { expect, test, type Page } from "@playwright/test";
import { ownerClient } from "../helpers/tenant-factory";
import {
  box,
  createMb2Tenant,
  deleteMb2Tenant,
  documentOverflow,
  gotoSettled,
  mb2Page,
  measured,
  type Mb2Tenant,
  type Mb2Viewport,
} from "./support/mb2";

/**
 * MB2-E2E (§33 §6, tests `@desk`) · escritorio chico SIN modo tablet: los números de C-MB2-D
 * (`wip-20/plan-33-mb2-pp.md` §4.1), en las PCs de recepción con monitor de 1024/1366 × 768 de pantalla, que dejan
 * 625-695 px útiles con la barra del navegador y la de tareas (MB-D12). Corre solo en el proyecto `desk-small`; cada test
 * fija su viewport (el del proyecto es 1024×625).
 *
 * Usuario: la Secretaria (todos los profesionales a la vez, AGENTS §5: su densidad es la que manda), salvo «Nuevo
 * turno», que abre la Titular con su propio profesional ya elegido.
 */

let fx: Mb2Tenant | null = null;

test.beforeAll(async () => {
  test.setTimeout(120_000);
  const db = ownerClient();
  try {
    fx = await createMb2Tenant(db);
  } finally {
    await db.$disconnect();
  }
});

test.afterAll(async () => {
  const db = ownerClient();
  try {
    await deleteMb2Tenant(db, fx);
  } finally {
    await db.$disconnect();
  }
});

const vp = (width: number, height: number): Mb2Viewport => ({ width, height });
const AGENDA_HEADER = 'main header[class*="agenda-toolbar_header"]';
const agenda = (view: string) => `/agenda?view=${view}&date=${fx!.today}`;

/**
 * Horas de la grilla del Día que se ven ENTERAS sin scrollear: suma de las franjas (de su rótulo al de la siguiente)
 * cuya fila entra completa en la parte visible del scroller de la grilla (y de la ventana).
 */
async function visibleDayHours(page: Page): Promise<number> {
  return page.evaluate(() => {
    const rows = Array.from(document.querySelectorAll<HTMLElement>('[class*="views_dayRow"]'));
    if (rows.length === 0) return -1;
    const scroller = rows[0].closest(".k-scroll") as HTMLElement | null;
    const sr = scroller?.getBoundingClientRect();
    const top = Math.max(0, sr?.top ?? 0);
    const bottom = Math.min(window.innerHeight, sr?.bottom ?? window.innerHeight);
    const minutes = (el: HTMLElement) => {
      const m = /(\d{1,2}):(\d{2})/.exec(el.querySelector('[class*="views_slotLabel"]')?.textContent ?? "");
      return m ? Number(m[1]) * 60 + Number(m[2]) : NaN;
    };
    let total = 0;
    rows.forEach((row, i) => {
      const r = row.getBoundingClientRect();
      if (r.top < top - 0.5 || r.bottom > bottom + 0.5) return;
      const next = rows[i + 1] ? minutes(rows[i + 1]) : minutes(row) + 60;
      const span = next - minutes(row);
      if (Number.isFinite(span) && span > 0) total += span;
    });
    return Math.round((total / 60) * 10) / 10;
  });
}

for (const size of [vp(1024, 625), vp(1366, 625), vp(1366, 695), vp(1280, 880)]) {
  test(`@desk [MB2-E2E-D1] encabezado de la agenda ≤ 120 px a ${size.width}×${size.height}`, async ({ browser }) => {
    const s = await mb2Page(browser, fx!.assistant, size);
    try {
      for (const view of ["timeline", "week", "reception"]) {
        await gotoSettled(s.page, agenda(view));
        const h = (await box(s.page, AGENDA_HEADER))!;
        measured(`header de agenda ${size.width}×${size.height} (${view}): ${h.height} px`);
        expect(h.height, `${view}`).toBeLessThanOrEqual(120);
      }
    } finally {
      await s.ctx.close();
    }
  });
}

for (const [size, min] of [
  [vp(1366, 625), 6],
  [vp(1024, 625), 5],
] as const) {
  test(`@desk [MB2-E2E-D2] Día: ≥ ${min} h a la vista a ${size.width}×${size.height}`, async ({ browser }) => {
    for (const u of [fx!.owner, fx!.assistant]) {
      const s = await mb2Page(browser, u, size);
      try {
        await gotoSettled(s.page, agenda("timeline"));
        const hours = await visibleDayHours(s.page);
        measured(`Día ${size.width}×${size.height} (${u === fx!.owner ? "Titular" : "Secretaria"}): ${hours} h a la vista`);
        expect(hours).toBeGreaterThanOrEqual(min);
      } finally {
        await s.ctx.close();
      }
    }
  });
}

test("@desk [MB2-E2E-D3] Semana a 1024: caracteres del nombre a la vista (bug conocido acotado, < 12)", async ({ browser }) => {
  // HALLAZGO 10 (wip-20/mb2-hallazgos.md, W2 AG): en líneas con badges el nombre queda en 2-8 caracteres, hasta que
  // MB2-ZF lo resuelva (recomendación: nombre corto `lib/patient-short-name.ts` en la celda). [MB2-W3 revisor M3] No va
  // con `test.fail()`: ese aceptaba CUALQUIER falla (un selector que deja de matchear, un login caído) como «esperada».
  // Se afirma el bug al revés, con los controles positivos adelante; cuando se arregle, el último assert se invierte.
  const s = await mb2Page(browser, fx!.assistant, vp(1024, 625));
  try {
    await gotoSettled(s.page, agenda("week"));
    const chars = await s.page.evaluate(() =>
      Array.from(document.querySelectorAll<HTMLElement>('[data-week-line] [class*="views_wkName"]')).map((el) => {
        const text = el.firstChild;
        const len = el.textContent?.length ?? 0;
        if (!text || text.nodeType !== Node.TEXT_NODE || el.scrollWidth <= el.clientWidth + 0.5) return len;
        // Caracteres que entran antes del borde (menos la «…»): búsqueda binaria con un Range sobre el texto.
        const limit = el.getBoundingClientRect().right - 8;
        const range = document.createRange();
        let lo = 0;
        let hi = len;
        while (lo < hi) {
          const mid = Math.ceil((lo + hi) / 2);
          range.setStart(text, 0);
          range.setEnd(text, mid);
          if (range.getBoundingClientRect().right <= limit) lo = mid;
          else hi = mid - 1;
        }
        return lo;
      })
    );
    expect(chars.length, "la semana no pintó turnos en líneas").toBeGreaterThan(0);
    const min = Math.min(...chars);
    measured(`Semana 1024×625: caracteres del nombre a la vista min ${min} · todos ${chars.join(",")}`);
    expect(Number.isFinite(min)).toBe(true);
    expect(min, "BUG conocido (hallazgo 10): cuando llegue a 12, invertir a toBeGreaterThanOrEqual(12)").toBeLessThan(12);
  } finally {
    await s.ctx.close();
  }
});

for (const [size, min] of [
  [vp(1024, 625), 6],
  [vp(1024, 695), 8],
  [vp(1366, 625), 6],
  [vp(1366, 695), 8],
] as const) {
  test(`@desk [MB2-E2E-D4] Recepción a ${size.width}×${size.height}: ≥ ${min} filas, Acciones a la vista, sin scroll horizontal`, async ({ browser }) => {
    const s = await mb2Page(browser, fx!.assistant, size);
    try {
      await gotoSettled(s.page, agenda("reception"));
      await expect(s.page.locator("tr.rcp-row").first()).toBeVisible();
      const m = await s.page.evaluate(() => {
        const sc = document.querySelector<HTMLElement>(".rcp-scroll")!;
        const sr = sc.getBoundingClientRect();
        const top = Math.max(0, sr.top);
        const bottom = Math.min(window.innerHeight, sr.bottom);
        const right = Math.min(window.innerWidth, sr.right);
        const head = sc.querySelector("thead")?.getBoundingClientRect();
        const rows = Array.from(sc.querySelectorAll("tr.rcp-row")).filter((r) => {
          const b = r.getBoundingClientRect();
          return b.top >= Math.max(top, head?.bottom ?? 0) - 0.5 && b.bottom <= bottom + 0.5;
        }).length;
        const actionsHead = Array.from(sc.querySelectorAll("thead th")).pop()?.getBoundingClientRect();
        const firstActions = sc.querySelector("tr.rcp-row .rcp-actions")?.getBoundingClientRect();
        return {
          rows,
          scrollX: sc.scrollWidth - sc.clientWidth,
          actionsHeadRight: actionsHead ? actionsHead.right : Infinity,
          actionsRight: firstActions ? firstActions.right : Infinity,
          right,
        };
      });
      measured(`Recepción ${size.width}×${size.height} (Secretaria): ${m.rows} filas enteras; scroll X de la tabla ${m.scrollX}`);
      expect(m.rows).toBeGreaterThanOrEqual(min);
      expect(m.scrollX, "la tabla scrollea a lo ancho").toBeLessThanOrEqual(0);
      expect(m.actionsHeadRight, "la columna Acciones queda cortada").toBeLessThanOrEqual(m.right + 0.5);
      expect(m.actionsRight, "los botones de Acciones quedan cortados").toBeLessThanOrEqual(m.right + 0.5);
      expect((await documentOverflow(s.page)).x).toBe(0);
    } finally {
      await s.ctx.close();
    }
  });
}

for (const size of [vp(1024, 625), vp(1366, 625), vp(1366, 695)]) {
  test(`@desk [MB2-E2E-D5] el documento no scrollea en agenda, Recepción y sala a ${size.width}×${size.height}`, async ({ browser }) => {
    const s = await mb2Page(browser, fx!.assistant, size);
    try {
      for (const path of [agenda("timeline"), agenda("week"), agenda("reception"), "/sala"]) {
        await gotoSettled(s.page, path);
        const over = await documentOverflow(s.page);
        measured(`scroll del documento ${size.width}×${size.height} ${path}: y=${over.y} x=${over.x}`);
        expect(over, path).toEqual({ y: 0, x: 0 });
      }
    } finally {
      await s.ctx.close();
    }
  });
}

test("@desk [MB2-E2E-D6] «Nuevo turno» a 1366×695: horarios y «Crear turno» a la vista sin scrollear el panel", async ({ browser }) => {
  const size = vp(1366, 695);
  const s = await mb2Page(browser, fx!.owner, size);
  try {
    await gotoSettled(s.page, agenda("timeline"));
    await s.page.locator(AGENDA_HEADER).getByRole("button", { name: "Nuevo turno" }).filter({ visible: true }).first().click();
    const dialog = s.page.getByRole("dialog", { name: "Nuevo turno" });
    await expect(dialog).toBeVisible();
    // La Titular ya viene elegida como profesional; se elige su servicio y aparecen los horarios.
    await expect(dialog.locator('select[name="practitionerId"]')).not.toHaveValue("");
    const svc = dialog.locator('select[name="serviceId"]');
    const value = await svc.evaluate((el: HTMLSelectElement) => Array.from(el.options).find((o) => o.value && !o.disabled)?.value ?? "");
    expect(value, "la Titular no tiene servicios para elegir").not.toBe("");
    await svc.selectOption(value);
    const slots = dialog.locator('[class*="slotGroup"]').first();
    await expect(slots).toBeVisible();
    await s.page.waitForTimeout(400);

    const m = await dialog.evaluate((panel) => {
      const group = panel.querySelector('[class*="slotGroup"]')!;
      const firstSlot = group.querySelector('[role="radio"], button')!.getBoundingClientRect();
      const create = Array.from(panel.querySelectorAll("button")).find((b) => /^Crear turno/.test(b.textContent?.trim() ?? ""))!;
      const c = create.getBoundingClientRect();
      // El pie con «Crear turno» tapa el final del panel: lo visible del contenido termina donde arranca el pie.
      const foot = create.closest('[data-drawer-footer], [class*="foot"], footer')?.getBoundingClientRect();
      return {
        scrollTop: panel.scrollTop,
        slotBottom: firstSlot.bottom,
        visibleBottom: Math.min(window.innerHeight, foot ? foot.top : window.innerHeight),
        createBottom: c.bottom,
        createTop: c.top,
      };
    });
    measured(
      `Nuevo turno 1366×695: primera fila de horarios termina en y=${Math.round(m.slotBottom)} (visible hasta ${Math.round(m.visibleBottom)}), «Crear turno» ${Math.round(m.createTop)}-${Math.round(m.createBottom)}, scroll del panel ${m.scrollTop}`
    );
    expect(m.scrollTop).toBe(0);
    expect(m.slotBottom).toBeLessThanOrEqual(m.visibleBottom + 0.5);
    expect(m.createBottom).toBeLessThanOrEqual(size.height);
  } finally {
    await s.ctx.close();
  }
});

/**
 * GA WA2 · ZF2 (ZB-9 del cierre de WA2) · «Nuevo turno» a 1366×695 con el alta en línea abierta («Nuevo paciente») y el
 * consentimiento de WhatsApp por defecto prendido: el texto legal va a la vista (D-WA2-10) pero topado a 3 renglones con
 * scroll propio (`.inlineConsent` de `booking-modal.module.css`), la casilla arranca tildada y «Crear turno» sigue en
 * pantalla. Con el alta en línea abierta los horarios ya no entran sin scrollear (es lo que mide `[MB2-E2E-D6]` con el
 * paciente elegido): acá se fija que el texto legal no sume más de lo topado.
 *
 * Consultorio PROPIO (no el `fx` de arriba): la cuenta viva de WhatsApp se lee con `unstable_cache`
 * (`getLiveAccountsCached`) y el de arriba ya la tiene cacheada vacía por los otros tests. Cuenta del consultorio
 * `ACTIVE` en modo `fake` (el server de E2E corre con `WHATSAPP_MODE=fake`) y `waConsentDefault` prendido, sembrados
 * ANTES de la primera página.
 */
test.describe("@desk [GA-WA2-ZF2-9] alta en línea con el consentimiento por defecto", () => {
  let fw: Mb2Tenant | null = null;

  test.beforeAll(async () => {
    test.setTimeout(120_000);
    const db = ownerClient();
    try {
      fw = await createMb2Tenant(db);
      const metaId = () => String(Date.now()) + String(Math.floor(Math.random() * 1e6)).padStart(6, "0");
      await db.whatsAppAccount.create({
        data: {
          tenantId: fw.tenantId,
          mode: "fake",
          wabaId: metaId(),
          phoneNumberId: metaId(),
          status: "ACTIVE",
          setupStep: "DONE",
          connectedByUserId: fw.owner.id,
          connectedAt: new Date(),
        },
      });
      await db.tenant.update({
        where: { id: fw.tenantId },
        data: {
          waConsentDefault: true,
          waConsentDefaultAt: new Date(),
          waConsentDefaultByUserId: fw.owner.id,
          waConsentDefaultVersion: "wa-default-2026-11-v1",
        },
      });
    } finally {
      await db.$disconnect();
    }
  });

  test.afterAll(async () => {
    const db = ownerClient();
    try {
      if (fw) await db.whatsAppAccount.deleteMany({ where: { tenantId: fw.tenantId } });
      await deleteMb2Tenant(db, fw);
    } finally {
      await db.$disconnect();
    }
  });

  test("texto legal a la vista y topado, casilla tildada y «Crear turno» en pantalla", async ({ browser }) => {
    const size = vp(1366, 695);
    const s = await mb2Page(browser, fw!.owner, size);
    try {
      await gotoSettled(s.page, `/agenda?view=timeline&date=${fw!.today}`);
      await s.page.locator(AGENDA_HEADER).getByRole("button", { name: "Nuevo turno" }).filter({ visible: true }).first().click();
      const dialog = s.page.getByRole("dialog", { name: "Nuevo turno" });
      await expect(dialog).toBeVisible();
      await dialog.getByRole("switch", { name: "Nuevo paciente" }).click();
      const consent = dialog.locator("[data-wa-consent-default]");
      await expect(consent).toBeVisible();
      await expect(consent.locator('input[name="waConsent"]')).toBeChecked();
      const text = consent.locator("[data-wa-consent-text]");
      await expect(text).toBeVisible();

      const m = await dialog.evaluate((panel) => {
        const t = panel.querySelector<HTMLElement>("[data-wa-consent-text]")!;
        const lineHeight = parseFloat(getComputedStyle(t).lineHeight);
        const create = Array.from(panel.querySelectorAll("button")).find((b) => /^Crear turno/.test(b.textContent?.trim() ?? ""))!;
        return {
          textHeight: t.getBoundingClientRect().height,
          lineHeight,
          scrolls: t.scrollHeight > t.clientHeight,
          createBottom: create.getBoundingClientRect().bottom,
        };
      });
      measured(
        `Nuevo turno 1366×695 con alta en línea y consentimiento por defecto: texto legal ${Math.round(m.textHeight)} px (renglón ${m.lineHeight} px, scroll propio: ${m.scrolls}), «Crear turno» termina en y=${Math.round(m.createBottom)}`
      );
      // Tres renglones como mucho (+1 px de redondeo).
      expect(m.textHeight).toBeLessThanOrEqual(m.lineHeight * 3 + 1);
      expect(m.createBottom).toBeLessThanOrEqual(size.height);
    } finally {
      await s.ctx.close();
    }
  });
});
