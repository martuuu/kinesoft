# Preguntas frecuentes

Dos partes. La **A** son las preguntas comerciales de la home: la fuente es `faqItems()` en `components/landing/faq.tsx` y acá van **literales** (pregunta y respuesta tal cual; no se reescriben). La **B** son las preguntas nuevas por rol, con respuesta corta y el artículo del manual.

Formato de cada pregunta:

```
### <id> · <pregunta>
<!-- faq: roles=<…>; fuente=faqItems|nueva; requiere=<flag o ->; articulo=<área/slug> ; si-no-alcanza=<consultorio|soporte|-> -->
Respuesta corta.
Ver el paso a paso: (el link al artículo, con el token art)
```

Reglas: el `id` es un token (para GA4 `faq_open`), nunca el texto; los `id` de la B no repiten los de la A. «Si no alcanza» solo en las del paciente: cada respuesta cierra con su consultorio (turnos, pagos, salud) o con soporte de la app (cuenta e ingreso). Lo que depende de un flag lleva `requiere` y no se publica con el flag apagado (mirá `_requiere.md`).

---

## A · Las de la home (`faqItems()`, literales)

<!-- verif: components/landing/faq.tsx:39-108 -->

### tarjeta · ¿Necesito tarjeta para probar?
<!-- faq: roles=Titular; fuente=faqItems; requiere=-; articulo=cuenta/plan-uso-y-suscripcion; si-no-alcanza=- -->
Con días de prueba iguales en los tres planes: «No. Tenés {N} días gratis en cualquier plan y no te pedimos medio de pago.»
Sin días de prueba iguales (o sin ninguno): «No. Para crear tu cuenta no te pedimos medio de pago.»
Ver el paso a paso: [[art:cuenta/plan-uso-y-suscripcion]]

> info: La home usa la primera redacción solo cuando Individual, Consultorio y Clínica tienen los mismos días de prueba (`uniformTrialDays`). Hoy solo Individual tiene 30 días y los otros dos siguen en 0, así que la home muestra la segunda. <!-- verif: lib/saas-offer-logic.ts:235-246 ; prisma/migrations/20261127120000_ga_precios_lista_anual/migration.sql:5-6 -->

### otro-tipo · ¿Sirve si mi consultorio no es de kinesiología?
<!-- faq: roles=Titular; fuente=faqItems; requiere=-; articulo=primeros-pasos/tu-primer-dia; si-no-alcanza=- -->
Sí. Con el tipo Clínica general tenés agenda, turnos online, pacientes, historia clínica, cobros y reportes. El tipo Kinesiología y osteopatía suma planes de tratamiento, ejercicios y terapia manual.
Ver el paso a paso: [[art:primeros-pasos/tu-primer-dia]]

### reservar-turno · ¿Cómo reservan turno mis pacientes?
<!-- faq: roles=Titular,Secretaría; fuente=faqItems; requiere=-; articulo=turnero-y-sitio/que-ve-el-paciente-al-sacar-turno; si-no-alcanza=- -->
Desde el link de tu consultorio: eligen profesional, servicio y horario.
Ver el paso a paso: [[art:turnero-y-sitio/que-ve-el-paciente-al-sacar-turno]]

### quien-ve-historia · ¿Quién ve la historia clínica?
<!-- faq: roles=Titular,Profesional,Secretaría,Facturación; fuente=faqItems; requiere=-; articulo=pacientes/quien-ve-los-datos-de-cada-paciente; si-no-alcanza=- -->
Quien atiende. La secretaría y la administración manejan la agenda y los datos de contacto, sin entrar a la historia clínica.
Ver el paso a paso: [[art:pacientes/quien-ve-los-datos-de-cada-paciente]]

### importar-pacientes · ¿Puedo traer mis pacientes de otro sistema?
<!-- faq: roles=Titular; fuente=faqItems; requiere=-; articulo=pacientes/importar-pacientes; si-no-alcanza=- -->
Sí. Importás una planilla de Excel o CSV, revisás los datos antes de confirmar y, si hace falta, deshacés la importación.
Ver el paso a paso: [[art:pacientes/importar-pacientes]]

### cambiar-plan · ¿Puedo cambiar de plan?
<!-- faq: roles=Titular; fuente=faqItems; requiere=-; articulo=cuenta/plan-uso-y-suscripcion; si-no-alcanza=- -->
Sí. Si pasás a un plan con menos usuarios, elegís quiénes dejan de tener acceso. Nadie se borra.
Ver el paso a paso: [[art:cuenta/plan-uso-y-suscripcion]]

### mis-datos · ¿Puedo llevarme mis datos?
<!-- faq: roles=Titular; fuente=faqItems; requiere=-; articulo=cuenta/exportar-los-datos; si-no-alcanza=- -->
Sí. Desde Configuración exportás los datos de tu consultorio.
Ver el paso a paso: [[art:cuenta/exportar-los-datos]]

### como-pago · ¿Cómo pago?
<!-- faq: roles=Titular; fuente=faqItems; requiere=suscripcion; articulo=cuenta/plan-uso-y-suscripcion; si-no-alcanza=- -->
Solo se muestra con el cobro de la suscripción prendido (`SAAS_BILLING_MODE` distinto de `off`). Tiene tres redacciones, según el modo:
- Con pago manual: «Con un pago manual: pagás por transferencia u otro medio e informás el pago con su comprobante desde la pestaña Facturación de la Configuración.»
- Con Mercado Pago y datos para transferir: «Desde la pestaña Facturación de la Configuración elegís cómo pagás: débito automático o Mercado Pago cada mes, o transferencia informando el comprobante.»
- Con Mercado Pago y sin datos para transferir: «Desde la pestaña Facturación de la Configuración elegís cómo pagás: débito automático o Mercado Pago cada mes.»
Ver el paso a paso: [[art:cuenta/plan-uso-y-suscripcion]]

> info: `SAAS_BILLING_MODE` está en `off` en producción: hoy esta pregunta no se publica. <!-- verif: lib/env.ts:174-178 ; lib/env.ts:794-798 -->

---

## B · Nuevas, por rol

### crear-consultorio · ¿Cómo creo mi consultorio?
<!-- faq: roles=Titular; fuente=nueva; requiere=-; articulo=primeros-pasos/tu-primer-dia; si-no-alcanza=- -->
Entrás a «Creá tu consultorio», completás tus datos y aceptás los términos. Después, una guía de pasos te ayuda a cargar la sede, el horario, los servicios, las obras sociales y el equipo. <!-- verif: components/screens/signup-screen.tsx:95-101 -->
Ver el paso a paso: [[art:primeros-pasos/tu-primer-dia]]

> info: Con el alta cerrada (`SIGNUP_MODE=assisted`), el alta la hace el equipo y la pantalla pide escribirnos. Hoy el alta está abierta. <!-- verif: lib/env.ts:136-144,782-784 -->

### prueba-30-dias · ¿Cuánto dura la prueba gratis?
<!-- faq: roles=Titular; fuente=nueva; requiere=-; articulo=cuenta/plan-uso-y-suscripcion; si-no-alcanza=- -->
Al crear tu consultorio tenés 30 días de prueba, sin medio de pago. Se ve en «Plan y uso». <!-- verif: prisma/migrations/20261127120000_ga_precios_lista_anual/migration.sql:5,52 ; lib/path-hints.ts:97 -->
Ver el paso a paso: [[art:cuenta/plan-uso-y-suscripcion]]

TODO(manual): confirmar que el arreglo de alta (A1, `lib/onboarding.ts`) está aplicado antes de publicar esta respuesta: sin él, un consultorio que elige «No, organizo el consultorio» nace sin prueba. Los días salen del catálogo de planes: si Martin los cambia en Plataforma, esta respuesta cambia.

### descuento-anual · ¿Hay descuento si pago el año?
<!-- faq: roles=Titular; fuente=nueva; requiere=-; articulo=cuenta/plan-uso-y-suscripcion; si-no-alcanza=- -->
Sí: pagando el año por adelantado tenés 15 % de descuento sobre el precio mensual. En la página de precios se ve primero el mensual equivalente y, prendiendo el interruptor (que dice «Pago anualizado» y pasa a «Pago mensual»), el precio de lista. <!-- verif: prisma/migrations/20261123120000_ga_planes_oferta/migration.sql:35-37 ; components/marketing/pricing/pricing-section.tsx:24-26,91,93 -->
Ver el paso a paso: [[art:cuenta/plan-uso-y-suscripcion]]

TODO(manual): el 15 % es el valor de Plataforma › Precios (`annualDiscountPct`) y puede cambiar. Cuando haya lector del catálogo en la ayuda, que el número salga de ahí y no esté escrito.

### invitar-paciente-portal · ¿Cómo invito a un paciente al portal?
<!-- faq: roles=Titular,Profesional,Secretaría; fuente=nueva; requiere=-; articulo=portal/invitar-a-un-paciente; si-no-alcanza=- -->
Desde el perfil del paciente, con «Enviar al portal». Necesita un email cargado. El paciente recibe un mail y entra sin contraseña. <!-- verif: components/patients/profile/hero.tsx:168,619-622 -->
Ver el paso a paso: [[art:portal/invitar-a-un-paciente]]

### compartir-historia-colega · ¿Cómo comparto una historia clínica con otro profesional?
<!-- faq: roles=Titular,Profesional; fuente=nueva; requiere=-; articulo=pacientes/compartir-la-historia-clinica-con-un-colega; si-no-alcanza=- -->
En el perfil del paciente, con «Compartir mi historia clínica con…». También podés compartir una ficha suelta o un archivo con el selector «Quién la ve». <!-- verif: components/patients/share-patient-logic.ts:12 ; components/clinical-share/logic.ts:33 -->
Ver el paso a paso: [[art:pacientes/compartir-la-historia-clinica-con-un-colega]]

### ejercicios-paciente · ¿Cómo le doy ejercicios a un paciente?
<!-- faq: roles=Titular,Profesional; fuente=nueva; requiere=-; articulo=planes-y-ejercicios/compartir-ejercicios-con-un-paciente; si-no-alcanza=- -->
En el perfil del paciente, pestaña Resumen, en «Ejercicios compartidos», con «Compartir ejercicio». El paciente los ve en su portal y, si querés, por un link. Solo en consultorios de Kinesiología y osteopatía. <!-- verif: components/patients/profile/exercise-share-logic.ts:17,20 ; components/patients/patient-profile.tsx:713 -->
Ver el paso a paso: [[art:planes-y-ejercicios/compartir-ejercicios-con-un-paciente]]

### turno-servicio-no-atiende · ¿Qué hago si el profesional no atiende el servicio que quiero dar?
<!-- faq: roles=Titular,Profesional,Secretaría; fuente=nueva; requiere=-; articulo=agenda/dar-un-turno; si-no-alcanza=- -->
El modal te lo avisa con una tarjeta y te ofrece los horarios de quien sí lo atiende. Si querés que ese profesional lo atienda, habilitá el servicio en Profesionales; si no ves esa opción, pedíselo al Titular. <!-- verif: lib/booking-modal-state.ts:365-378 -->
Ver el paso a paso: [[art:agenda/dar-un-turno]]

### bloquear-dia · ¿Cómo bloqueo un día o unas vacaciones?
<!-- faq: roles=Titular,Profesional,Secretaría; fuente=nueva; requiere=-; articulo=agenda/bloquear-un-horario; si-no-alcanza=- -->
Con el candado «Bloquear días» de la agenda o con el modo «Bloquear horario» de «Nuevo turno». Podés elegir un rango de días. Los turnos que ya estaban no se cancelan solos. <!-- verif: lib/day-lock-state.ts:44-46 ; lib/booking-modal-state.ts:54 -->
Ver el paso a paso: [[art:agenda/bloquear-un-horario]]

### secretaria-historia · ¿La Secretaría puede ver la historia clínica?
<!-- faq: roles=Titular,Secretaría; fuente=nueva; requiere=-; articulo=pacientes/quien-ve-los-datos-de-cada-paciente; si-no-alcanza=- -->
No. La Secretaría y Facturación nunca ven la historia clínica; manejan la agenda y los datos de contacto y de cobertura. <!-- verif: components/configuracion/panels/fichas-settings-logic.ts:38-40 -->
Ver el paso a paso: [[art:pacientes/quien-ve-los-datos-de-cada-paciente]]

### telefono-fijo-exterior · ¿Cómo cargo un teléfono fijo o del exterior?
<!-- faq: roles=Titular,Profesional,Secretaría; fuente=nueva; requiere=-; articulo=pacientes/alta-de-paciente; si-no-alcanza=- -->
Escribilo en el campo «Teléfono»: sin +54 para un número argentino, con su código de país (por ejemplo, +598) para uno del exterior. Debajo dice cómo se guarda. Un fijo no sirve para los avisos por WhatsApp. <!-- verif: components/ui/phone-input-logic.ts:33-41 -->
Ver el paso a paso: [[art:pacientes/alta-de-paciente]]

### facturacion-turnos · ¿Facturación puede dar turnos?
<!-- faq: roles=Titular,Facturación; fuente=nueva; requiere=-; articulo=agenda/vistas-y-filtros-de-la-agenda; si-no-alcanza=- -->
No. Facturación mira la agenda y cobra; no carga ni cambia turnos. <!-- verif: lib/capabilities.ts:261 -->
Ver el paso a paso: [[art:agenda/vistas-y-filtros-de-la-agenda]]

### whatsapp-conectar · ¿Cómo hago para que mis pacientes reciban avisos por WhatsApp?
<!-- faq: roles=Titular; fuente=nueva; requiere=whatsapp; articulo=turnero-y-sitio/avisos-por-whatsapp; si-no-alcanza=- -->
El Titular conecta el número del consultorio en «WhatsApp». Los avisos salen solos solo para los pacientes que aceptaron recibirlos; el consentimiento se registra al cargar al paciente. <!-- verif: components/configuracion/panels/whatsapp-panel-logic.ts:58-60 ; components/patients/whatsapp-consent-field.tsx:40-42 -->
Ver el paso a paso: [[art:turnero-y-sitio/avisos-por-whatsapp]]

### whatsapp-confirmo · ¿Qué pasa cuando el paciente responde «No puedo ir»?
<!-- faq: roles=Titular,Profesional,Secretaría; fuente=nueva; requiere=whatsapp; articulo=agenda/whatsapp-en-el-turno; si-no-alcanza=- -->
El turno no se cancela solo: queda marcado «Pidió cancelar» y le llega un aviso al profesional y a quien opera la agenda, que decide si cancelan o reprograman. Con «Confirmo», el turno queda marcado «Confirmó». <!-- verif: lib/whatsapp/reply-internal.ts:323-330 ; lib/whatsapp/copy.ts:125-126 -->
Ver el paso a paso: [[art:agenda/whatsapp-en-el-turno]]

### mercado-pago-conectar · ¿Cómo cobro una seña con Mercado Pago?
<!-- faq: roles=Titular,Profesional; fuente=nueva; requiere=mercadoPago; articulo=cobros/cobrar-una-sena-con-mercado-pago; si-no-alcanza=- -->
Primero se conecta la cuenta de Mercado Pago: el consultorio en «Mercado Pago del consultorio» y cada profesional en «Mi Mercado Pago». Después elegís cuándo se pide el pago online en los turnos del turnero o con un link de pago. Si el paciente no paga a tiempo, el turno no se confirma: «Se terminó el tiempo para pagar». <!-- verif: lib/path-hints.ts:80,94 ; components/booking/booking-result.tsx:202 -->
Ver el paso a paso: [[art:cobros/cobrar-una-sena-con-mercado-pago]]

### portal-entrar · ¿Cómo entro al portal?
<!-- faq: roles=Paciente; fuente=nueva; requiere=-; articulo=portal/entrar-sin-contrasena; si-no-alcanza=consultorio -->
Sin contraseña. Ponés tu email y te llega un link para entrar («Mandame un link para entrar»); si el portal de tu consultorio usa código, te llega un código de 6 dígitos. Si tu consultorio todavía no te invitó, pedile que te mande la invitación. <!-- verif: components/portal/auth/auth-copy.ts:28-31 ; lib/env.ts:365-370,912-914 -->
Ver el paso a paso: [[art:portal/entrar-sin-contrasena]]

### portal-codigo · ¿Qué hago si no me llega el código para entrar?
<!-- faq: roles=Paciente; fuente=nueva; requiere=portalCodigo; articulo=portal/no-me-llega-el-codigo; si-no-alcanza=soporte -->
Revisá Spam o Promociones. Podés pedir un nuevo código con «Reenviar código» o entrar con un link por email («Prefiero un link por email»). <!-- verif: components/portal/auth/auth-copy.ts:31,38,43 -->
Ver el paso a paso: [[art:portal/no-me-llega-el-codigo]]

### portal-turno-cancelar · ¿Cómo cancelo o cambio mi turno?
<!-- faq: roles=Paciente; fuente=nueva; requiere=-; articulo=portal/cancelar-o-cambiar-un-turno; si-no-alcanza=consultorio -->
Desde «Turnos» de tu portal. Los plazos para cancelar o cambiar los define tu consultorio: pasado el plazo, hablá con el consultorio. <!-- verif: lib/portal-nav.ts:152 ; lib/path-hints.ts:288-292 -->
Ver el paso a paso: [[art:portal/cancelar-o-cambiar-un-turno]]

### whatsapp-baja · ¿Cómo dejo de recibir avisos por WhatsApp?
<!-- faq: roles=Paciente; fuente=nueva; requiere=whatsapp; articulo=portal/avisos-en-el-celular; si-no-alcanza=consultorio -->
Respondé BAJA a cualquier mensaje del consultorio y no recibís más avisos. Si querés volver a recibirlos, respondé ALTA o pedíselo al consultorio. <!-- verif: lib/whatsapp/templates.ts:17 ; lib/whatsapp/reply-internal.ts:454-475 -->
Ver el paso a paso: [[art:portal/avisos-en-el-celular]]

TODO(manual): el artículo `portal/avisos-en-el-celular` habla de avisos push (`avisosPush`); la baja de WhatsApp debería vivir en `portal/corregir-mis-datos` o en un artículo propio. Definir con quien escribe `portal.md`.

### portal-eliminar-cuenta · ¿Cómo elimino mi cuenta o pido que borren mis datos?
<!-- faq: roles=Paciente; fuente=nueva; requiere=-; articulo=portal/eliminar-mi-cuenta-y-supresion; si-no-alcanza=soporte -->
En «Mi cuenta» tocás «Eliminar mi cuenta» y confirmás con «Dar de baja mi cuenta»: se cierra tu sesión y la cuenta queda archivada, no se borra. Si además querés que supriman tus datos, tildás «Además quiero que supriman mis datos». Tus fichas y tu historia clínica quedan en cada consultorio: la ley les pide guardarlas. <!-- verif: components/portal/profile/profile-copy.ts:118-157 -->
Ver el paso a paso: [[art:portal/eliminar-mi-cuenta-y-supresion]]

> info: Con la casilla de supresión se suprime la cuenta (perfil, domicilios y datos de facturación), nunca las fichas de los consultorios mientras `TENANT_RECORD_ERASURE_ENABLED` siga en `false`. Mirá `_requiere.md`. <!-- verif: components/portal/profile/profile-copy.ts:136-157 ; lib/legal.ts:33 -->
