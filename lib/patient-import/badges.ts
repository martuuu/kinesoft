// Marcas del import en la lista de pacientes, aparte de copy.ts: `/pacientes` (3 islas cliente) solo necesita esto, y
// traerlo de copy.ts arrastraba al bundle de la lista todo el copy de Importar + path-hints (REP-PERF: 158,3 → 154,9 kB).
export const IMPORT_BADGES = {
  missingDni: "Falta DNI",
  missingDniHint: "Este paciente se importó sin DNI. Completalo cuando puedas para evitar duplicados.",
  imported: "Importado",
  common: "Consultorio común",
  importUndone: "Import deshecho",
} as const;
