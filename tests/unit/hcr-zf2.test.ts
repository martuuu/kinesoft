/**
 * [HCR-ZB*] / [HCR-ZA2-UI] · BC2 cierre Z, ZF2 (UI). Lo que corrigió ZF2 a partir de la revisión visual (ZB) y de la de
 * seguridad (ZA) que no tiene un render test propio: copys puros y cableado en el fuente (sin clics, como el resto de
 * la suite de render).
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { CLINICAL_SHARE_COPY, sharedWithNamesLabel } from "@/components/clinical-share/logic";
import { FICHA_VISIBILITY_COPY } from "@/components/fichas/ficha-visibility-logic";
import { HC_HOME_COPY } from "@/components/fichas/fichas-copy";
import { revokeRecordsConfirmCopy } from "@/components/patients/share-patient-logic";
import { HC_VISIBILITY_COPY } from "@/components/configuracion/panels/fichas-settings-logic";

const src = (rel: string) => readFileSync(rel, "utf8");

describe("[HCR-ZB4] estados vacíos que no mienten con HC ajena oculta", () => {
  it("[HCR-ZB4] la HC, el Resumen y la impresión dicen lo que es cierto siempre (sin delatar si hay HC de otros)", () => {
    expect(HC_HOME_COPY.empty).toBe("Todavía no tenés fichas de este paciente ni te compartieron ninguna.");
    expect(src("components/patients/profile/views/resumen-view.tsx")).toContain("Todavía no tenés fichas de este paciente.");
    expect(src("components/patients/profile/views/resumen-view.tsx")).not.toContain("Todavía no hay fichas.");
    expect(src("app/(app)/pacientes/[id]/imprimir/print-view.tsx")).not.toContain("Todavía no hay fichas cargadas");
  });
});

describe("[HCR-ZB6] «Compartida con» dice con quién", () => {
  it("[HCR-ZB6] hasta 3 nombres enteros; más, los dos primeros y «N más»; concuerda con el registro", () => {
    expect(sharedWithNamesLabel(["Ana"])).toBe("Compartida con Ana");
    expect(sharedWithNamesLabel(["Ana", "Beto", "Caro"])).toBe("Compartida con Ana, Beto y Caro");
    expect(sharedWithNamesLabel(["Ana", "Beto", "Caro", "Dan"])).toBe("Compartida con Ana, Beto y 2 más");
    expect(sharedWithNamesLabel(["Ana"], "FILE")).toBe("Compartido con Ana");
  });
});

describe("[HCR-ZB7] copy del selector y del atajo", () => {
  it("[HCR-ZB7] el hint concuerda (ficha «la ven», archivo «lo ven») y el atajo dice quién también la ve", () => {
    expect(CLINICAL_SHARE_COPY.sharedHint("NOTE")).toBe("Elegí con quién. La ven mientras no dejes de compartirla.");
    expect(CLINICAL_SHARE_COPY.sharedHint("FILE")).toBe("Elegí con quién. Lo ven mientras no dejes de compartirlo.");
    expect(src("components/clinical-share/visibility-selector.tsx")).toContain("CLINICAL_SHARE_COPY.sharedHint(subject)");
    expect(FICHA_VISIBILITY_COPY.viaAuthorHint(["Sara Suplente"])).toBe(
      "Sara Suplente también la ve: le compartiste toda tu historia clínica de este paciente."
    );
    expect(FICHA_VISIBILITY_COPY.viaAuthorHint(["Ana", "Beto"])).toBe(
      "Ana y Beto también la ven: les compartiste toda tu historia clínica de este paciente."
    );
  });
});

describe("[HCR-ZB8] ficha rápida: «Más datos» dice quién la ve", () => {
  it("[HCR-ZB8] al crear, el pliegue muestra el valor del selector; «Más datos» no se parte", () => {
    const form = src("components/fichas/ficha-form.tsx");
    expect(form).toMatch(/mode\.type === "create"\s*\?\s*`\$\{VIS_COPY\.legend\}: \$\{visibilitySummary\(visibility, grants\.view\?\.recipients \?\? \[\]\)\}`/);
    expect(src("components/fichas/ficha-form.module.css")).toMatch(/\.foldBtn > span:first-child \{[^}]*white-space: nowrap/);
  });
});

describe("[HCR-ZB11..19] copys", () => {
  it("[HCR-ZB11] el PDF por paciente no dice «completa» (trae lo visible, C-HCR8)", () => {
    expect(HC_HOME_COPY.downloadRecord).toBe("Descargar historia clínica (PDF)");
    expect(HC_HOME_COPY.downloadRecordTitle).toBe("Lo tuyo y lo que te compartieron");
    expect(src("components/fichas/hc-header-actions.tsx")).toContain("title={HC_HOME_COPY.downloadRecordTitle}");
  });
  it("[HCR-ZB12] la vista administrativa ya no dice que la HC la carga «el profesional a cargo»", () => {
    const p = src("components/patients/patient-profile.tsx");
    expect(p).not.toContain("Las notas y el diagnóstico los carga el profesional a cargo.");
    expect(p).toContain("La historia clínica la escribe cada profesional que lo atiende y no se ve desde acá.");
  });
  it("[HCR-ZB13] Actividad sin «HC» suelto", () => {
    expect(src("components/patients/activity-view.tsx")).toContain("todo cambio sobre la historia clínica queda registrado.");
  });
  it("[HCR-ZB14] el 2.º confirm de «Dejar de compartir» concuerda en número", () => {
    const one = revokeRecordsConfirmCopy({ practitionerId: "p", name: "Ana", author: true, records: 1 });
    const three = revokeRecordsConfirmCopy({ practitionerId: "p", name: "Ana", author: true, records: 3 });
    expect(one?.message).toBe("Además le compartiste 1 ficha o archivo suelto. Si no lo incluís, lo va a seguir viendo.");
    expect(three?.message).toBe("Además le compartiste 3 fichas o archivos sueltos. Si no los incluís, los va a seguir viendo.");
  });
  it("[HCR-ZB17] lo compartido conmigo dice «Compartida con vos» (el autor ya está en la tarjeta)", () => {
    expect(FICHA_VISIBILITY_COPY.sharedBy).toBe("Compartida con vos");
  });
  it("[HCR-ZB18] Configuración: el radio sin ambigüedad y «Secretaria» (el rol, no la oficina)", () => {
    expect(HC_VISIBILITY_COPY.visibilityRoles).toBe(
      "La historia clínica no depende de esta opción: cada profesional ve la que escribió y la que le compartieron. Vale también para el Titular. La Secretaria y Facturación nunca ven la historia clínica."
    );
    expect(src("components/configuracion/panels/users-panel.tsx")).not.toContain("Secretaría");
  });
  it("[HCR-ZB20] el select «Pasa a» de la custodia no ocupa todo el ancho en escritorio", () => {
    expect(src("components/configuracion/panels/custody-transfer-card.tsx")).toContain('maxWidth: "min(100%, 360px)"');
  });
});

describe("[HCR-ZB15] el panel «Compartir mi historia clínica con…» no deja escapar el foco", () => {
  it("[HCR-ZB15] Tab fuera del panel lo cierra (salvo con un confirm abierto) y el foco vuelve al panel tras un confirm", () => {
    const p = src("components/patients/share-patient-panel.tsx");
    expect(p).toMatch(/onBlur=\{\(e\) => \{[\s\S]*?if \(confirming\.current\) return;[\s\S]*?onClose\(\{ restoreFocus: false \}\)/);
    expect(p).toMatch(/finally \{\s*confirming\.current = false;[\s\S]*?panelRef\.current\?\.focus\(\);/);
  });
});

describe("[HCR-ZA2-UI] «Reactivar» avisa que la custodia de su HC se corta", () => {
  it("[HCR-ZA2-UI] el confirm de reactivar a alguien que atiende suma el aviso, antes de cualquier await", () => {
    const u = src("components/configuracion/panels/users-panel.tsx");
    expect(u).toContain('export const REACTIVATE_CUSTODY_NOTE = "Si su historia clínica quedó a cargo de otro profesional, vuelve a ser solo suya.";');
    const fn = u.slice(u.indexOf("const reactivate = async () => {"), u.indexOf("const sendReset = async () => {"));
    expect(fn).toMatch(/^const reactivate = async \(\) => \{\s*const ok = await confirm\(\{/);
    expect(fn).toContain("${attends ? ` ${REACTIVATE_CUSTODY_NOTE}` : \"\"}");
  });
});

describe("[HCR-ZA2-UI-b] cambio de rol y «Atiendo pacientes» avisan lo mismo que «Reactivar» (ZG)", () => {
  it("[HCR-ZA2-UI-b] pasar a Profesional sin atender y prender «Atiendo pacientes» suman el aviso en el confirm", () => {
    const u = src("components/configuracion/panels/users-panel.tsx");
    const role = u.slice(u.indexOf("const changeRole = async (role: Role) => {"), u.indexOf("const toggleAttends = async () => {"));
    expect(role).toContain('const custody = role === "PRACTITIONER" && !attends ? ` ${REACTIVATE_CUSTODY_NOTE}` : "";');
    expect(role).toContain("${coOwnerLoss}${custody}`");
    // Antes del primer await (ratchet cf5-confirm-before-await): el aviso va en el mensaje del confirm.
    expect(role.indexOf("const custody")).toBeLessThan(role.indexOf("await confirm("));
    const att = u.slice(u.indexOf("const toggleAttends = async () => {"), u.indexOf("const setGrant = async"));
    expect(u).toContain('export const ATTENDS_CUSTODY_NOTE = "Si tu historia clínica quedó a cargo de otro profesional, vuelve a ser solo tuya.";');
    expect(att).toContain("${ATTENDS_CUSTODY_NOTE}");
    expect(att.indexOf("ATTENDS_CUSTODY_NOTE")).toBeLessThan(att.indexOf("void run("));
  });
});
