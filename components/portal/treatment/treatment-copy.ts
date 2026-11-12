/**
 * [PP-UI-TRT] Copy de «Tratamiento» (prototipo PP0, voseo). El rótulo de la pestaña y el título de la page («Tratamiento»
 * o «Documentos») NO van acá: salen de `portalClinicNav` (`treatmentLabel`), la misma fuente que la barra.
 * «ficha» es solo la clínica: acá no se usa.
 */
export const TREATMENT_COPY = {
  planEyebrow: "Plan de tratamiento",
  planActive: "En curso",
  exercisesTitle: "Ejercicios",
  fromPlan: "De tu plan",
  shared: "Compartidos por tu profesional",
  seeAllExercises: "Ver por sesión",
  documentsTitle: "Documentos",
  docsListLabel: "Documentos compartidos",
  docSub: (day: string) => `PDF · ${day}`,
  docNew: "Nuevo",
  footTreatment: "Acá ves lo que tu profesional comparte con vos. Tu historia clínica la guarda el consultorio.",
  footDocuments:
    "Acá ves lo que tu profesional comparte con vos. Si te arman un plan o te comparten ejercicios, esta sección pasa a llamarse «Tratamiento».",
  noDocsTitle: "Todavía no hay documentos",
  noDocsText: (clinic: string) => `Cuando ${clinic} comparta un documento con vos, lo vas a ver acá.`,
  noDocsInline: "Todavía no te compartieron documentos.",
  noExercisesTitle: "Todavía no hay ejercicios",
  noExercisesText: "Cuando tu profesional te indique ejercicios para hacer en casa, los vas a ver acá.",
  exercisesLead: "Hacelos como te indicó tu profesional; si algo te duele, frená y consultale.",
  howTo: "Cómo se hace",
  videoOf: "Video:",
  fromPlanFoot: (title: string) => `Del plan «${title}»`,
  sharedFoot: (day: string) => `Te lo compartió tu profesional el ${day}`,
  safety: "Si algo te duele, frená y consultale a tu profesional.",
  signInText: "Iniciá sesión para ver tus ejercicios.",
  signInCta: "Entrar",
  download: "Descargar PDF",
  sharedOn: (day: string) => `Compartido el ${day}`,
  error: {
    title: "No pudimos cargar esta sección",
    text: "Es un problema nuestro, no de tu celular. Probá de nuevo en un momento.",
    retry: "Probar de nuevo",
    code: "Código:",
  },
  loading: "Cargando…",
} as const;
