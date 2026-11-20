/**
 * BO0 (M7 platform_backoffice): el guard de aislamiento (`scripts/guard-tenant-isolation.mjs`) suma las
 * categorías SERVICE_ONLY (ENABLE + FORCE, cero policies) y TENANT_READONLY (solo policy SELECT por tenant).
 *
 * Se corre el script REAL (node, como `npm run guard:isolation`) contra un repo de juguete en un tmpdir
 * (`GUARD_ISOLATION_ROOT`): schema.prisma con los modelos y una cadena de migraciones mínima que incluye el
 * REVOKE guardado de M2 (si falta, el guard falla por otra razón). Cada caso cambia UNA cosa y afirma el
 * exit code y el motivo. El primer caso es el control: con el repo de juguete «sano», pasa.
 *
 * Lo que tiene que seguir siendo cierto (contrato de la sesión BO0):
 *   · acepta PlatformAuditEvent/TenantSlugAlias sin policies y SupportSession con solo SELECT;
 *   · sigue fallando ante una tabla con tenantId SIN policy que no esté en ninguna categoría;
 *   · falla si una SERVICE_ONLY gana una policy o pierde FORCE, o si la TENANT_READONLY gana una de escritura.
 *
 * PL-0 (M8 pl_accounts_billing) suma modelos a las tres categorías (el guard exige que cada uno exista en el
 * schema, así que el repo de juguete los declara con su RLS): GLOBAL_READONLY `SaasPlanConfig`; SERVICE_ONLY
 * `SaasPlanPriceChange` y las de 2FA (sin tenantId); TENANT_READONLY `SaasSubscription`/`SaasCharge`/`SaasPayment`.
 * TP-M (M18 turnero_cobros_mp) suma SERVICE_ONLY `MpCredential` (tokens sellados) y TENANT_READONLY `MpAccount`.
 * MIG (T6+T7, X0): M15 suma SERVICE_ONLY `WhatsAppCredential` y TENANT_READONLY `WhatsApp{Account,Template,Message,
 * Inbound}`; M16 suma TENANT_READONLY `SaasAdjustment`. `ReceptionDisplay` (M17) queda en la categoría por defecto.
 * TK-M (M19 support_tickets) suma SERVICE_ONLY `SupportTicketNote` (notas internas de Plataforma, sin tenantId).
 * MIG (CF2, M21 cf2_profesional_caja) suma SERVICE_ONLY `PushSubscription` (dispositivos de push web por usuario, sin
 * tenantId); `PractitionerRevenueShare` queda en la categoría por defecto (policy de tenant).
 * PP-MIG (M27 pp_portal_paciente) suma SERVICE_ONLY `PatientUserProfile`, `PatientUserAddress` y `PortalOtpChallenge`
 * (cuenta del paciente por usuario y contadores del código, sin tenantId); `PatientExerciseShare` y `PortalLinkRequest`
 * quedan en la categoría por defecto (policy de tenant).
 * PP-MIG2 (M28 pp_cobro_plan) suma `OnlineChargeAllocation` en la categoría por defecto (la escriben el webhook por el
 * canal service y las actions con runWithRls): sin su policy de tenant, el guard falla; no va en SERVICE_ONLY ni en
 * TENANT_READONLY.
 * SUP-MIG (CF6 M39 cf6_supresion, P0C-4/P0C-5) suma SERVICE_ONLY `PatientErasureRequest` (constancia del pedido de
 * supresión, de la cuenta y del ticket LEAD de privacidad, sin tenantId): 14 → 15.
 */
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const SCRIPT = join(process.cwd(), "scripts/guard-tenant-isolation.mjs");

// MIG (M15/M16): modelos con tenantId del repo de juguete (su RLS va en M15/M16 de abajo).
const WA_M16_MODELS = [
  "WhatsAppAccount",
  "WhatsAppCredential",
  "WhatsAppTemplate",
  "WhatsAppMessage",
  "WhatsAppInbound",
  "SaasAdjustment",
];

const SCHEMA = (extra = "") => `
model Tenant {
  id String @id
}
model Patient {
  id       String @id
  tenantId String
}
model PlatformAuditEvent {
  id       String  @id
  tenantId String?
}
model TenantSlugAlias {
  slug     String @id
  tenantId String
}
model SupportSession {
  id       String @id
  tenantId String
}
model SaasPlanPriceChange {
  id String @id
}
model TwoFactorChallenge {
  id String @id
}
model TwoFactorRecoveryCode {
  id String @id
}
model UserSecurityEvent {
  id       String  @id
  tenantId String?
}
model SaasSubscription {
  tenantId String @id
}
model SaasCharge {
  id       String @id
  tenantId String
}
model SaasPayment {
  id       String @id
  tenantId String
}
model ProfessionalPublicProfile {
  id     String @id
  userId String @unique
}
model MpAccount {
  id       String @id
  tenantId String
}
model MpCredential {
  id       String @id
  tenantId String
}
model SupportTicketNote {
  id       String @id
  threadId String
}
model PushSubscription {
  id     String @id
  userId String
}
model PractitionerRevenueShare {
  id       String @id
  tenantId String
}
model PatientUserProfile {
  userId String @id
}
model PatientUserAddress {
  id     String @id
  userId String
}
model PortalOtpChallenge {
  id       String @id
  emailKey String
}
model PatientExerciseShare {
  id       String @id
  tenantId String
}
model PortalLinkRequest {
  id       String @id
  tenantId String
}
model OnlineChargeAllocation {
  id       String @id
  tenantId String
}
model PatientErasureRequest {
  id       String @id
  threadId String
  userId   String
}
model SaasOfferChange {
  id   String @id
  kind String
}
model TenantSiteGrant {
  id       String @id
  tenantId String
}
${WA_M16_MODELS.map((m) => `model ${m} {\n  id       String @id\n  tenantId String\n}`).join("\n")}
${extra}
`;

// El bloque de M2 que el chequeo 3c exige encontrar en la cadena.
const M2_REVOKE = `
DO $$ DECLARE r text; BEGIN
  FOREACH r IN ARRAY ARRAY['anon','authenticated'] LOOP
    EXECUTE format('REVOKE ALL ON ALL TABLES IN SCHEMA public FROM %I', r);
    EXECUTE format('REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM %I', r);
    EXECUTE format('REVOKE ALL ON ALL ROUTINES IN SCHEMA public FROM %I', r);
    EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON TABLES FROM %I', r);
  END LOOP;
END $$;
`;

const BASE = `
ALTER TABLE "Patient" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "Patient" FORCE ROW LEVEL SECURITY;
CREATE POLICY "Patient_tenant_isolation" ON "Patient" USING ("tenantId" = app_current_tenant_id());
`;

const M7 = `
ALTER TABLE "PlatformAuditEvent" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "PlatformAuditEvent" FORCE ROW LEVEL SECURITY;
ALTER TABLE "TenantSlugAlias" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "TenantSlugAlias" FORCE ROW LEVEL SECURITY;
ALTER TABLE "SupportSession" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "SupportSession" FORCE ROW LEVEL SECURITY;
CREATE POLICY "SupportSession_tenant_read" ON "SupportSession"
  FOR SELECT USING ("tenantId" = app_current_tenant_id());
`;

// PL-0 (M8): SERVICE_ONLY sin policies y TENANT_READONLY con solo SELECT por tenant.
const M8_SERVICE_ONLY = ["SaasPlanPriceChange", "TwoFactorChallenge", "TwoFactorRecoveryCode", "UserSecurityEvent"];
const M8_TENANT_READONLY = ["SaasSubscription", "SaasCharge", "SaasPayment"];
const M8 = [
  ...M8_SERVICE_ONLY.map(
    (m) => `ALTER TABLE "${m}" ENABLE ROW LEVEL SECURITY;\nALTER TABLE "${m}" FORCE ROW LEVEL SECURITY;`
  ),
  ...M8_TENANT_READONLY.map(
    (m) => `ALTER TABLE "${m}" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "${m}" FORCE ROW LEVEL SECURITY;
CREATE POLICY "${m}_tenant_read" ON "${m}" FOR SELECT USING ("tenantId" = app_current_tenant_id());`
  ),
].join("\n");

// DIR-1 (M11 public_directory): perfil por persona, SERVICE_ONLY sin tenantId (como las tablas de 2FA de M8).
const M11 = `ALTER TABLE "ProfessionalPublicProfile" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "ProfessionalPublicProfile" FORCE ROW LEVEL SECURITY;`;

// GLOBAL_READONLY (B-pre M-cat + PL-0 SaasPlanConfig) exige sus modelos: se declaran sin tenantId con su policy SELECT.
// FC-0 (M14): + DiagnosisCode (CIE-11 MMS, global, solo lectura para la app).
// GA M41 (C6-MIG): + SaasOfferConfig (la oferta vigente, una fila, sin datos de consultorios).
const CATALOG = ["Specialty", "Practice", "PracticeSpecialty", "Payer", "CatalogImportRun", "SaasPlanConfig", "DiagnosisCode", "SaasOfferConfig"];
const CATALOG_SCHEMA = CATALOG.map((m) => `model ${m} {\n  id String @id\n}`).join("\n");
const CATALOG_SQL = CATALOG.map(
  (m) => `ALTER TABLE "${m}" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "${m}" FORCE ROW LEVEL SECURITY;
CREATE POLICY "${m}_read" ON "${m}" FOR SELECT USING (true);`
).join("\n");

// TP-M (M18 turnero_cobros_mp): la cuenta de Mercado Pago la LEE el consultorio (TENANT_READONLY: la escriben solo el
// callback OAuth, desconectar, la delegación y el cron por el canal service) y los tokens sellados no los ve nadie más
// que el canal service (SERVICE_ONLY, cero policies).
const M18_SERVICE_ONLY = ["MpCredential"];
const M18_TENANT_READONLY = ["MpAccount"];
const M18 = [
  ...M18_SERVICE_ONLY.map(
    (m) => `ALTER TABLE "${m}" ENABLE ROW LEVEL SECURITY;\nALTER TABLE "${m}" FORCE ROW LEVEL SECURITY;`
  ),
  ...M18_TENANT_READONLY.map(
    (m) => `ALTER TABLE "${m}" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "${m}" FORCE ROW LEVEL SECURITY;
CREATE POLICY "${m}_tenant_read" ON "${m}" FOR SELECT USING ("tenantId" = app_current_tenant_id());`
  ),
].join("\n");

// MIG (M15 whatsapp_messaging + M16 saas_mp_subscriptions): la cola, las plantillas, la cuenta y los entrantes de
// WhatsApp y los ajustes de la suscripción los LEE el consultorio y los escribe solo el canal service; el token de
// sistema y el PIN sellados no los ve nadie más que el canal service.
const M15_SERVICE_ONLY = ["WhatsAppCredential"];
const M15_TENANT_READONLY = ["WhatsAppAccount", "WhatsAppTemplate", "WhatsAppMessage", "WhatsAppInbound"];
const M16_TENANT_READONLY = ["SaasAdjustment"];
const readonlySql = (m: string) => `ALTER TABLE "${m}" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "${m}" FORCE ROW LEVEL SECURITY;
CREATE POLICY "${m}_tenant_read" ON "${m}" FOR SELECT USING ("tenantId" = app_current_tenant_id());`;
const M15 = [
  ...M15_SERVICE_ONLY.map((m) => `ALTER TABLE "${m}" ENABLE ROW LEVEL SECURITY; ALTER TABLE "${m}" FORCE ROW LEVEL SECURITY;`),
  ...M15_TENANT_READONLY.map(readonlySql),
].join("\n");
const M16 = M16_TENANT_READONLY.map(readonlySql).join("\n");

// TK-M (M19 support_tickets): las notas internas de un ticket no las ve la app con ningún GUC (SERVICE_ONLY).
const M19 = `ALTER TABLE "SupportTicketNote" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "SupportTicketNote" FORCE ROW LEVEL SECURITY;`;

// MIG (CF2, M21): los dispositivos de push no los ve la app con ningún GUC (SERVICE_ONLY); el reparto va con la
// policy de tenant normal.
const M21 = `ALTER TABLE "PushSubscription" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "PushSubscription" FORCE ROW LEVEL SECURITY;
ALTER TABLE "PractitionerRevenueShare" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "PractitionerRevenueShare" FORCE ROW LEVEL SECURITY;
CREATE POLICY "PractitionerRevenueShare_tenant_isolation" ON "PractitionerRevenueShare"
  USING ("tenantId" = app_current_tenant_id()) WITH CHECK ("tenantId" = app_current_tenant_id());`;

// PP-MIG (M27): la cuenta del paciente (perfil y domicilios) y los desafíos del código no los ve la app con ningún GUC
// (SERVICE_ONLY); los ejercicios compartidos y los pedidos de vínculo van con la policy de tenant normal.
const M27 = `ALTER TABLE "PatientUserProfile" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "PatientUserProfile" FORCE ROW LEVEL SECURITY;
ALTER TABLE "PatientUserAddress" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "PatientUserAddress" FORCE ROW LEVEL SECURITY;
ALTER TABLE "PortalOtpChallenge" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "PortalOtpChallenge" FORCE ROW LEVEL SECURITY;
ALTER TABLE "PatientExerciseShare" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "PatientExerciseShare" FORCE ROW LEVEL SECURITY;
CREATE POLICY "PatientExerciseShare_tenant_isolation" ON "PatientExerciseShare"
  USING ("tenantId" = app_current_tenant_id()) WITH CHECK ("tenantId" = app_current_tenant_id());
ALTER TABLE "PortalLinkRequest" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "PortalLinkRequest" FORCE ROW LEVEL SECURITY;
CREATE POLICY "PortalLinkRequest_tenant_isolation" ON "PortalLinkRequest"
  USING ("tenantId" = app_current_tenant_id()) WITH CHECK ("tenantId" = app_current_tenant_id());`;

// PP-MIG2 (M28): la asignación de los pagos del plan va con la policy de tenant normal.
const M28 = `ALTER TABLE "OnlineChargeAllocation" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "OnlineChargeAllocation" FORCE ROW LEVEL SECURITY;
CREATE POLICY "OnlineChargeAllocation_tenant_isolation" ON "OnlineChargeAllocation"
  USING ("tenantId" = app_current_tenant_id()) WITH CHECK ("tenantId" = app_current_tenant_id());`;

// SUP-MIG (CF6 M39): el pedido de supresión no lo ve la app con ningún GUC (SERVICE_ONLY, sin tenantId; P0C-5).
const M39 = `ALTER TABLE "PatientErasureRequest" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "PatientErasureRequest" FORCE ROW LEVEL SECURITY;  -- sin policies a propósito: SERVICE_ONLY`;

// GA corrida 6 (C6-MIG, M41 + M42): el historial de la oferta no lo ve la app (SERVICE_ONLY) y los otorgamientos del Sitio
// los LEE el consultorio pero los escribe solo el canal service (TENANT_READONLY: es plata, nadie se otorga el Sitio solo).
const M41_M42 = `ALTER TABLE "SaasOfferChange" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "SaasOfferChange" FORCE ROW LEVEL SECURITY;
ALTER TABLE "TenantSiteGrant" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "TenantSiteGrant" FORCE ROW LEVEL SECURITY;
CREATE POLICY "TenantSiteGrant_tenant_select" ON "TenantSiteGrant"
  FOR SELECT USING ("tenantId" = app_current_tenant_id());`;

let dirs: string[] = [];
afterEach(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
  dirs = [];
});

function runGuard(p: {
  schemaExtra?: string;
  m7?: string;
  m18?: string;
  m15?: string;
  m16?: string;
  m19?: string;
  m21?: string;
  m27?: string;
  m28?: string;
  m39?: string;
  m41m42?: string;
  extraMigration?: string;
  /** Reescribe el schema de juguete ya armado (W0-REV-2: sacar un modelo SERVICE_ONLY). */
  schemaTransform?: (schema: string) => string;
}) {
  const root = mkdtempSync(join(tmpdir(), "guard-iso-"));
  dirs.push(root);
  mkdirSync(join(root, "lib"));
  mkdirSync(join(root, "app"));
  mkdirSync(join(root, "prisma/migrations"), { recursive: true });
  const schema = SCHEMA(`${CATALOG_SCHEMA}\n${p.schemaExtra ?? ""}`);
  writeFileSync(join(root, "prisma/schema.prisma"), p.schemaTransform ? p.schemaTransform(schema) : schema);
  const mig = (name: string, sql: string) => {
    mkdirSync(join(root, "prisma/migrations", name));
    writeFileSync(join(root, "prisma/migrations", name, "migration.sql"), sql);
  };
  mig("20260101000000_base", BASE + CATALOG_SQL + M2_REVOKE);
  mig("20261015120000_platform_backoffice", p.m7 ?? M7);
  mig("20261015180000_pl_accounts_billing", M8);
  mig("20261019120000_public_directory", M11);
  mig("20261022120000_turnero_cobros_mp", p.m18 ?? M18);
  mig("20261024120000_whatsapp_messaging", p.m15 ?? M15);
  mig("20261025120000_saas_mp_subscriptions", p.m16 ?? M16);
  mig("20261027120000_support_tickets", p.m19 ?? M19);
  mig("20261102120000_cf2_profesional_caja", p.m21 ?? M21);
  mig("20261111120000_pp_portal_paciente", p.m27 ?? M27);
  mig("20261111130000_pp_cobro_plan", p.m28 ?? M28);
  mig("20261121120000_cf6_supresion", p.m39 ?? M39);
  mig("20261124120000_ga_sitio_niveles", p.m41m42 ?? M41_M42);
  if (p.extraMigration) mig("20261016000000_extra", p.extraMigration);
  const r = spawnSync(process.execPath, [SCRIPT], {
    env: { ...process.env, GUARD_ISOLATION_ROOT: root, NO_COLOR: "1" },
    encoding: "utf8",
  });
  return { code: r.status, out: `${r.stdout}\n${r.stderr}` };
}

describe("guard de aislamiento · SERVICE_ONLY / TENANT_READONLY (BO0)", () => {
  it("control: el repo de juguete con M7 tal cual pasa", () => {
    const r = runGuard({});
    expect(r.out).toContain("GLOBAL_READONLY (8): ENABLE + FORCE, SELECT-only policies");
    expect(r.out).toContain("SERVICE_ONLY (16): ENABLE + FORCE, zero policies. TENANT_READONLY (11)");
    expect(r.code).toBe(0);
  });

  it("[TP-M] MpAccount TENANT_READONLY y MpCredential SERVICE_ONLY en el guard", () => {
    const ok = runGuard({});
    expect(ok.out).toContain("SERVICE_ONLY (16): ENABLE + FORCE, zero policies. TENANT_READONLY (11)");
    expect(ok.code).toBe(0);
    // La app no escribe cuentas: una policy de escritura en MpAccount rompe el contrato.
    const w = runGuard({
      extraMigration: `CREATE POLICY "MpAccount_w" ON "MpAccount" FOR UPDATE USING ("tenantId" = app_current_tenant_id());`,
    });
    expect(w.code).toBe(1);
    expect(w.out).toMatch(/MpAccount: write policy "MpAccount_w" \(FOR UPDATE\)/);
    // Los tokens no los ve la app con ningún GUC: cualquier policy en MpCredential rompe el contrato.
    const r = runGuard({
      extraMigration: `CREATE POLICY "MpCredential_read" ON "MpCredential" FOR SELECT USING ("tenantId" = app_current_tenant_id());`,
    });
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/MpCredential: policy "MpCredential_read" \(FOR SELECT\)/);
    // Sin FORCE, el owner de la tabla la leería salteando RLS.
    const f = runGuard({ m18: M18.replace(`ALTER TABLE "MpCredential" FORCE ROW LEVEL SECURITY;`, "") });
    expect(f.code).toBe(1);
    expect(f.out).toMatch(/MpCredential: RLS not FORCEd/);
  });

  it("[WA-M] WhatsApp{Account,Template,Message,Inbound} y SaasAdjustment TENANT_READONLY; WhatsAppCredential SERVICE_ONLY", () => {
    const ok = runGuard({});
    expect(ok.out).toContain("SERVICE_ONLY (16): ENABLE + FORCE, zero policies. TENANT_READONLY (11)");
    expect(ok.code).toBe(0);
    // La app no encola ni marca mensajes: una policy de escritura en la cola rompe el contrato.
    const w = runGuard({
      extraMigration: `CREATE POLICY "WhatsAppMessage_w" ON "WhatsAppMessage" FOR INSERT WITH CHECK ("tenantId" = app_current_tenant_id());`,
    });
    expect(w.code).toBe(1);
    expect(w.out).toMatch(/WhatsAppMessage: write policy "WhatsAppMessage_w" \(FOR INSERT\)/);
    // Ni los ajustes de la suscripción (la app no se acredita saldo a favor).
    const a = runGuard({
      extraMigration: `CREATE POLICY "SaasAdjustment_w" ON "SaasAdjustment" USING ("tenantId" = app_current_tenant_id());`,
    });
    expect(a.code).toBe(1);
    expect(a.out).toMatch(/SaasAdjustment: write policy "SaasAdjustment_w" \(FOR ALL\)/);
    // El token de sistema de Meta no lo ve la app con ningún GUC.
    const r = runGuard({
      extraMigration: `CREATE POLICY "WhatsAppCredential_read" ON "WhatsAppCredential" FOR SELECT USING ("tenantId" = app_current_tenant_id());`,
    });
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/WhatsAppCredential: policy "WhatsAppCredential_read" \(FOR SELECT\)/);
    const f = runGuard({ m15: M15.replace(`ALTER TABLE "WhatsAppCredential" FORCE ROW LEVEL SECURITY;`, "") });
    expect(f.code).toBe(1);
    expect(f.out).toMatch(/WhatsAppCredential: RLS not FORCEd/);
  });

  it("[TK-M] SupportTicketNote SERVICE_ONLY: cualquier policy o la falta de FORCE rompe el contrato", () => {
    const ok = runGuard({});
    expect(ok.out).toContain("SERVICE_ONLY (16): ENABLE + FORCE, zero policies. TENANT_READONLY (11)");
    expect(ok.code).toBe(0);
    // Las notas internas no las ve el consultorio con ningún GUC: ni una policy de lectura.
    const r = runGuard({
      extraMigration: `CREATE POLICY "SupportTicketNote_read" ON "SupportTicketNote" FOR SELECT USING (true);`,
    });
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/SupportTicketNote: policy "SupportTicketNote_read" \(FOR SELECT\)/);
    const f = runGuard({ m19: M19.replace(`ALTER TABLE "SupportTicketNote" FORCE ROW LEVEL SECURITY;`, "") });
    expect(f.code).toBe(1);
    expect(f.out).toMatch(/SupportTicketNote: RLS not FORCEd/);
  });

  it("[CF2-MIG] PushSubscription SERVICE_ONLY; PractitionerRevenueShare sin policy de tenant rompe el guard", () => {
    const ok = runGuard({});
    expect(ok.out).toContain("SERVICE_ONLY (16): ENABLE + FORCE, zero policies. TENANT_READONLY (11)");
    expect(ok.code).toBe(0);
    // Los dispositivos de push no los ve la app con ningún GUC: ni una policy de lectura «por usuario».
    const r = runGuard({
      extraMigration: `CREATE POLICY "PushSubscription_read" ON "PushSubscription" FOR SELECT USING (true);`,
    });
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/PushSubscription: policy "PushSubscription_read" \(FOR SELECT\)/);
    const f = runGuard({ m21: M21.replace(`ALTER TABLE "PushSubscription" FORCE ROW LEVEL SECURITY;`, "") });
    expect(f.code).toBe(1);
    expect(f.out).toMatch(/PushSubscription: RLS not FORCEd/);
    // El reparto lleva tenantId y no está en ninguna categoría: sin su policy, el guard falla.
    const n = runGuard({ m21: M21.replace(/CREATE POLICY[\s\S]*$/, "") });
    expect(n.code).toBe(1);
    expect(n.out).toMatch(/NO RLS policy and are NOT allowlisted:\s+PractitionerRevenueShare/);
  });

  it("[PP-MIG] cuenta del paciente y desafíos del código SERVICE_ONLY; compartidos y pedidos de vínculo sin policy rompen el guard", () => {
    const ok = runGuard({});
    expect(ok.out).toContain("SERVICE_ONLY (16): ENABLE + FORCE, zero policies. TENANT_READONLY (11)");
    expect(ok.code).toBe(0);
    // El perfil (DNI, nacimiento, facturación) y los domicilios son de la PERSONA: ni una policy «por usuario».
    for (const t of ["PatientUserProfile", "PatientUserAddress", "PortalOtpChallenge"]) {
      const r = runGuard({ extraMigration: `CREATE POLICY "${t}_read" ON "${t}" FOR SELECT USING (true);` });
      expect(r.code, t).toBe(1);
      expect(r.out).toMatch(new RegExp(`${t}: policy "${t}_read" \\(FOR SELECT\\)`));
      const f = runGuard({ m27: M27.replace(`ALTER TABLE "${t}" FORCE ROW LEVEL SECURITY;`, "") });
      expect(f.code, `${t} sin FORCE`).toBe(1);
      expect(f.out).toMatch(new RegExp(`${t}: RLS not FORCEd`));
    }
    // Las dos por tenant no están en ninguna categoría: sin su policy, el guard falla.
    for (const t of ["PatientExerciseShare", "PortalLinkRequest"]) {
      const n = runGuard({ m27: M27.replace(new RegExp(`CREATE POLICY "${t}_tenant_isolation"[^;]*;`), "") });
      expect(n.code, t).toBe(1);
      expect(n.out).toMatch(new RegExp(`NO RLS policy and are NOT allowlisted:[\\s\\S]*${t}`));
    }
  });

  it("[PP-MIG2] OnlineChargeAllocation sin su policy de tenant (o sin ENABLE) rompe el guard; con ella pasa en la categoría por defecto", () => {
    const ok = runGuard({});
    expect(ok.out).toContain("SERVICE_ONLY (16): ENABLE + FORCE, zero policies. TENANT_READONLY (11)");
    expect(ok.code).toBe(0);
    const n = runGuard({ m28: M28.replace(/CREATE POLICY "OnlineChargeAllocation_tenant_isolation"[^;]*;/, "") });
    expect(n.code).toBe(1);
    expect(n.out).toMatch(/NO RLS policy and are NOT allowlisted:[\s\S]*OnlineChargeAllocation/);
    const e = runGuard({ m28: M28.replace(`ALTER TABLE "OnlineChargeAllocation" ENABLE ROW LEVEL SECURITY;`, "") });
    expect(e.code, "sin ENABLE").toBe(1);
  });

  it("[CF6-MIG39] PatientErasureRequest SERVICE_ONLY: cualquier policy, la falta de FORCE o sacarla del schema rompe el guard", () => {
    const ok = runGuard({});
    expect(ok.out).toContain("SERVICE_ONLY (16): ENABLE + FORCE, zero policies. TENANT_READONLY (11)");
    expect(ok.code).toBe(0);
    // El pedido guarda el hash del token y el resultado del borrado: ni una policy «por usuario» ni de lectura.
    const r = runGuard({
      extraMigration: `CREATE POLICY "PatientErasureRequest_read" ON "PatientErasureRequest" FOR SELECT USING (true);`,
    });
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/PatientErasureRequest: policy "PatientErasureRequest_read" \(FOR SELECT\)/);
    const f = runGuard({ m39: M39.replace(`ALTER TABLE "PatientErasureRequest" FORCE ROW LEVEL SECURITY;`, "") });
    expect(f.code).toBe(1);
    expect(f.out).toMatch(/PatientErasureRequest: RLS not FORCEd/);
    const e = runGuard({ m39: M39.replace(`ALTER TABLE "PatientErasureRequest" ENABLE ROW LEVEL SECURITY;`, "") });
    expect(e.code).toBe(1);
    expect(e.out).toMatch(/PatientErasureRequest: RLS not ENABLEd/);
    // W0-REV-2 (INT-W1): sin `model PatientErasureRequest` en el schema, el SERVICE_ONLY queda apuntando a nada y el guard
    // falla (si no, borrar el modelo dejaría la tabla sin vigilar sin que nadie se entere).
    const MODEL = `model PatientErasureRequest {\n  id       String @id\n  threadId String\n  userId   String\n}\n`;
    const m = runGuard({
      schemaTransform: (s) => {
        expect(s).toContain(MODEL);
        return s.replace(MODEL, "");
      },
    });
    expect(m.code).toBe(1);
    expect(m.out).toMatch(/PatientErasureRequest[^\n]*not a model in schema\.prisma/);
  });

  it("[PL-0] falla si una tabla de cobro gana una policy de escritura (la app no puede marcar un pago)", () => {
    const r = runGuard({
      extraMigration: `CREATE POLICY "SaasPayment_w" ON "SaasPayment" FOR INSERT WITH CHECK ("tenantId" = app_current_tenant_id());`,
    });
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/SaasPayment: write policy "SaasPayment_w" \(FOR INSERT\)/);
  });

  it("[PL-0] falla si una tabla de 2FA gana una policy", () => {
    const r = runGuard({
      extraMigration: `CREATE POLICY "TwoFactorChallenge_read" ON "TwoFactorChallenge" FOR SELECT USING (true);`,
    });
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/TwoFactorChallenge: policy "TwoFactorChallenge_read" \(FOR SELECT\)/);
  });

  it("[PL-0] falla si el catálogo de planes gana una policy de escritura", () => {
    const r = runGuard({
      extraMigration: `CREATE POLICY "SaasPlanConfig_w" ON "SaasPlanConfig" FOR UPDATE USING (true);`,
    });
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/SaasPlanConfig: write policy "SaasPlanConfig_w" \(FOR UPDATE\)/);
  });

  it("sigue fallando ante una tabla con tenantId SIN policy que no está en ninguna categoría", () => {
    const r = runGuard({ schemaExtra: "model Olvido {\n  id String @id\n  tenantId String\n}" });
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/carry tenantId but have NO RLS policy[\s\S]*Olvido/);
  });

  it("falla si una SERVICE_ONLY gana una policy", () => {
    const r = runGuard({
      extraMigration: `CREATE POLICY "TenantSlugAlias_read" ON "TenantSlugAlias" FOR SELECT USING (true);`,
    });
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/TenantSlugAlias: policy "TenantSlugAlias_read" \(FOR SELECT\)/);
  });

  it("falla si una SERVICE_ONLY no tiene FORCE", () => {
    const r = runGuard({ m7: M7.replace(`ALTER TABLE "PlatformAuditEvent" FORCE ROW LEVEL SECURITY;`, "") });
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/PlatformAuditEvent: RLS not FORCEd/);
  });

  it("falla si la TENANT_READONLY gana una policy de escritura", () => {
    const r = runGuard({
      extraMigration: `CREATE POLICY "SupportSession_w" ON "SupportSession" FOR INSERT WITH CHECK ("tenantId" = app_current_tenant_id());`,
    });
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/SupportSession: write policy "SupportSession_w" \(FOR INSERT\)/);
  });

  it("falla si la policy SELECT de la TENANT_READONLY no filtra por tenant", () => {
    const r = runGuard({
      m7: M7.replace(`FOR SELECT USING ("tenantId" = app_current_tenant_id())`, "FOR SELECT USING (true)"),
    });
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/SupportSession: no FOR SELECT policy on "tenantId" = app_current_tenant_id\(\)/);
  });
});

describe("guard de aislamiento · GA corrida 6 (M41 / M42)", () => {
  it("[GA-SIT-MIG10] SaasOfferChange SERVICE_ONLY y TenantSiteGrant TENANT_READONLY: una policy de escritura o la falta de FORCE rompen el guard", () => {
    const ok = runGuard({});
    expect(ok.code, ok.out).toBe(0);
    expect(ok.out).toContain("SERVICE_ONLY (16): ENABLE + FORCE, zero policies. TENANT_READONLY (11)");
    const w = runGuard({ extraMigration: `CREATE POLICY "TenantSiteGrant_w" ON "TenantSiteGrant" FOR INSERT WITH CHECK ("tenantId" = app_current_tenant_id());` });
    expect(w.code).toBe(1);
    expect(w.out).toMatch(/TenantSiteGrant[^\n]*write policy "TenantSiteGrant_w"/);
    const pol = runGuard({ extraMigration: `CREATE POLICY "SaasOfferChange_read" ON "SaasOfferChange" FOR SELECT USING (true);` });
    expect(pol.code).toBe(1);
    expect(pol.out).toMatch(/SaasOfferChange: policy "SaasOfferChange_read"/);
    const f = runGuard({ m41m42: M41_M42.replace(`ALTER TABLE "TenantSiteGrant" FORCE ROW LEVEL SECURITY;`, "") });
    expect(f.code).toBe(1);
    expect(f.out).toMatch(/TenantSiteGrant: RLS not FORCEd/);
  });
});
