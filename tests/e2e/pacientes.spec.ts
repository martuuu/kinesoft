import { expect, test } from "@playwright/test";
import { addInsurer, addPatient, ownerClient } from "../helpers/tenant-factory";
import { readFixture } from "./support/fixture";

test("alta de paciente: el Drawer crea la ficha y lleva a /pacientes/[id]", async ({ page }) => {
  const fx = readFixture();
  const dni = String(30_000_000 + (Date.now() % 9_000_000));
  await page.goto("/pacientes");
  await page.getByRole("button", { name: "Nuevo paciente" }).first().click();
  const drawer = page.getByRole("dialog");
  await expect(drawer.getByRole("heading", { name: "Cargar paciente" })).toBeVisible();
  await drawer.getByLabel("Nombre").fill("Julieta");
  await drawer.getByLabel("Apellido").fill("Alta E2E");
  await drawer.getByLabel("DNI").fill(dni);
  // BC1 ZG: exacto, porque IMP-UI4 sumó «Otros teléfonos» y «Agregar teléfono» al alta y el label por substring ya no es único.
  await drawer.getByLabel("Teléfono", { exact: true }).fill("1155550123");
  await drawer.getByRole("button", { name: "Crear paciente" }).click();

  await expect(page).toHaveURL(/\/pacientes\/[^/?]+/);
  await expect(page.getByRole("heading", { level: 1, name: "Julieta Alta E2E" })).toBeVisible();

  const db = ownerClient();
  try {
    const p = await db.patient.findFirst({ where: { tenantId: fx.tenantId, lastName: "Alta E2E" }, select: { id: true, documentId: true } });
    expect(p).not.toBeNull();
    expect(p!.documentId).toContain(dni);
    expect(page.url()).toContain(p!.id);
  } finally {
    await db.$disconnect();
  }
});

/**
 * [CF5-ZF6-E1] (revisión final FR-3, en prod desde PF1.1) · «Editar paciente» con copago propio: cambiar la obra social
 * pide confirmación con `useConfirm`. Mientras el drawer enviaba por `<form action={submit}>` (una transition async del
 * React canary), el `setState` que abre ese diálogo quedaba retenido por la propia transition, que esperaba la
 * respuesta: «Guardar cambios» no hacía nada y no había forma de cambiarle la obra social al paciente. Ahora envía por
 * `onSubmit`. Paciente e insurers propios (factory), para no tocar los de otras specs.
 */
test("[CF5-ZF6-E1] Editar paciente: cambiar la obra social con copago propio muestra el diálogo y guarda", async ({ page }) => {
  const fx = readFixture();
  const t = { tenantId: fx.tenantId, practitionerId: fx.practitionerId } as Parameters<typeof addPatient>[1];
  const s = Date.now() % 1_000_000;
  const nameA = `OS A ZF6 ${s}`;
  const nameB = `OS B ZF6 ${s}`;
  const db = ownerClient();
  let patientId: string;
  let insurerB: string;
  try {
    const insurerA = await addInsurer(db, t, { name: nameA, copagoCents: 300_000 });
    patientId = await addPatient(db, t, { firstName: "Olga", lastName: `Cobertura ZF6 ${s}` });
    await db.coverage.create({ data: { patientId, insurer: nameA, insurerId: insurerA, copagoCents: 600_000 } });
  } finally {
    await db.$disconnect();
  }

  // [CF5-ZF7] B se crea por la UI y no con la factory: «Editar paciente» lista las obras sociales con `listInsurers`
  // (`unstable_cache` por tag, 5 min). En la suite completa otra spec ya abrió un perfil y dejó el cache tibio, así que
  // las creadas directo en la base no aparecían en el selector (la spec pasaba sola y fallaba en la corrida entera).
  // `createInsurer` hace `revalidateTag(tags.insurers)`: la próxima lectura trae A (base) y B.
  await page.goto("/configuracion?tab=obras-sociales");
  await page.getByRole("button", { name: "Nueva obra social" }).click();
  const newInsurer = page.getByRole("dialog", { name: "Nueva obra social" });
  await newInsurer.getByLabel("Nombre").fill(nameB);
  await newInsurer.getByRole("button", { name: "Guardar", exact: true }).click();
  await expect(newInsurer).toBeHidden({ timeout: 15_000 });
  const dbB = ownerClient();
  try {
    insurerB = (await dbB.insurer.findFirstOrThrow({ where: { tenantId: fx.tenantId, name: nameB }, select: { id: true } })).id;
  } finally {
    await dbB.$disconnect();
  }

  await page.goto(`/pacientes/${patientId}`);
  await page.getByRole("button", { name: "Editar", exact: true }).click();
  const drawer = page.getByRole("dialog", { name: "Editar paciente" });
  await expect(drawer).toBeVisible();
  const coverageSelect = drawer.locator('select:has(option[value="particular"])');
  await coverageSelect.selectOption({ label: nameB });
  const save = drawer.getByRole("button", { name: "Guardar cambios" });
  const ask = page.getByRole("dialog", { name: "Cambiar la obra social" });

  // 1) Cancelar: el diálogo APARECE (antes no), se cierra, el drawer sigue abierto y no queda «Guardando…».
  await save.click();
  await expect(ask).toBeVisible();
  await expect(ask).toContainText("copago propio");
  await ask.getByRole("button", { name: "Cancelar" }).click();
  await expect(ask).toBeHidden();
  await expect(drawer).toBeVisible();
  await expect(drawer.getByRole("button", { name: "Guardando…" })).toHaveCount(0);
  const db2 = ownerClient();
  try {
    expect(await db2.coverage.findFirstOrThrow({ where: { patientId }, select: { insurerId: true, copagoCents: true } })).toMatchObject({
      copagoCents: 600_000,
    });
  } finally {
    await db2.$disconnect();
  }

  // 2) Confirmar: guarda, cierra el drawer y la cobertura queda en B sin copago propio.
  await save.click();
  await expect(ask).toBeVisible();
  await ask.getByRole("button", { name: "Cambiar y borrar el copago" }).click();
  await expect(drawer).toBeHidden({ timeout: 20_000 });
  const db3 = ownerClient();
  try {
    await expect
      .poll(async () => db3.coverage.findFirst({ where: { patientId }, select: { insurerId: true, copagoCents: true } }), { timeout: 15_000 })
      .toEqual({ insurerId: insurerB, copagoCents: null });
  } finally {
    await db3.$disconnect();
  }
});
