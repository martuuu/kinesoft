# Lo que depende del entorno y del plan

Qué se oculta del manual (y de la app) cuando una función está apagada, y cuándo se prende. Regla del manual: **`requiere` apagado ⇒ el artículo (o el bloque, o el paso) no existe**; `modulo` y `vertical` no ocultan, se publican con un aviso («Desde el plan …», «Kinesiología»). Nunca se escribe un precio ni el nombre de un plan a mano: salen del catálogo.

Los nombres de la columna **requiere** son los de `AYUDA_REQUIERE` del diseño (`wip-20/ga-ayu-design.md`, §1.2). La condición es la que evalúa el código (`lib/env.ts` y, para el directorio y la supresión, sus propios módulos); cambiar un flag en Vercel necesita **redeploy**.

## 1. Flags de entorno

| requiere | Variable | Valores | Cómo se lee | Estado de producción hoy | Fuente |
|---|---|---|---|---|---|
| `whatsapp` | `WHATSAPP_MODE` | `off` (default), `fake`, `sandbox`, `live` | `whatsappMode() !== "off"` | Apagado (`off`): el push sale con WhatsApp apagado | `lib/env.ts:831-838` |
| `mercadoPago` | `MP_CONNECT_MODE` | `off` (default), `fake`, `sandbox`, `live` | `mpConnectMode() !== "off"` | Apagado (`off`) salvo la ventana de QA en sandbox | `lib/env.ts:870-875` |
| `suscripcion` | `SAAS_BILLING_MODE` | `off` (default), `manual`, `mp` | `saasBillingMode() !== "off"` | Apagado (`off`) | `lib/env.ts:794-798` |
| `suscripcionMp` | `SAAS_BILLING_MODE` | solo `mp` | `saasMpActive()` | Apagado: queda `off` | `lib/env.ts:804-806` |
| `portalCodigo` | `PORTAL_AUTH_MODE` | `link` (default), `otp` | `portalAuthMode() === "otp"` | `link` | `lib/env.ts:912-914` |
| `tv` | `REALTIME_DRIVER` | `off` (default), `local`, `supabase` | `REALTIME_DRIVER === "supabase"` | Apagado, según el comentario del código («con el flag apagado, que es prod hoy») | `lib/env.ts:63` ; `lib/marketing/segmentos.ts:29` |
| `directorio` | `DIRECTORY_MODE` | `off` (default), `preview`, `public` | `directoryMode() === "public"` | Apagado (`off`) | `lib/directory-mode.ts:22-25` |
| `avisosPush` | `WEB_PUSH_VAPID_PUBLIC_KEY`, `WEB_PUSH_VAPID_PRIVATE_KEY`, `WEB_PUSH_VAPID_SUBJECT` | las tres juntas, con forma válida | `webPushVapid() !== null` | TODO(manual): confirmar en Vercel que las tres están cargadas | `lib/env.ts:935-943` |
| `supresionRegistros` | **No es una variable**: constante de código `TENANT_RECORD_ERASURE_ENABLED` | `false` / `true` | `TENANT_RECORD_ERASURE_ENABLED` | `false` | `lib/legal.ts:33` |

Otras variables que no son un `requiere` pero cambian lo que ve la gente: `SIGNUP_MODE` (`open` por defecto o `assisted`: con `assisted`, `/signup` pide escribirnos y el servidor no crea consultorios nuevos; unirse por invitación sigue andando) en `lib/env.ts:136-144,782-784`, y `NEXT_PUBLIC_GA_ID` (medición del sitio público).

## 2. Qué se oculta con cada flag apagado

### `whatsapp` (`WHATSAPP_MODE=off`)
- Artículos: `agenda/whatsapp-en-el-turno`, `turnero-y-sitio/avisos-por-whatsapp`; las preguntas `whatsapp-conectar`, `whatsapp-confirmo` y `whatsapp-baja` de `_faq.md`.
- Pasos y bloques: la casilla «El paciente acepta recibir avisos de sus turnos por WhatsApp» de `agenda/dar-un-turno` y `pacientes/alta-de-paciente`, la sección «Avisos por WhatsApp» de `pacientes/editar-datos-y-cobertura`, el aviso «Turno reprogramado» de `agenda/cambiar-un-turno`, el aviso «Turno cancelado» de `agenda/cancelar-un-turno` y la baja por WhatsApp de `portal/avisos-en-el-celular`.
- En la app: no existen las pestañas «WhatsApp» y «Mi WhatsApp» de Configuración, ni la sección «WhatsApp» del detalle del turno, ni la casilla del alta de paciente, del turnero y del portal; el cron de las 18:00 no manda nada. <!-- verif: lib/configuracion-page-loader.ts:1270-1284 ; lib/whatsapp/my-whatsapp-tab.ts:28-35 ; components/agenda/booking-drawer/whatsapp-section.tsx:70 ; components/portal/profile/clinic-contact.tsx:66 ; lib/whatsapp/reminders-internal.ts:53,155 -->
- `fake` nunca vale en Vercel (se lee como `off`) y `live` en Preview se lee como `off`. <!-- verif: lib/env.ts:826-838 -->
- Cuándo se prende: con la QA en sandbox de Meta (app en modo desarrollo, consultorio de QA) y, para `live`, con la verificación del negocio de Meta y los legales publicados (`.docs/EXTERNAL-CONFIG.md` §0.13). Decisión del 26-nov: WhatsApp sale apagado con el push. Al prenderlo, `agenda/whatsapp-en-el-turno` y las dos casillas vuelven a existir sin tocar el manual.

### `mercadoPago` (`MP_CONNECT_MODE=off`)
- Artículos: `cobros/conectar-mercado-pago`, `cobros/cobrar-una-sena-con-mercado-pago`, `cobros/reintegros`, `turnero-y-sitio/pago-obligatorio-15-minutos`, `portal/pagar-un-turno-una-sena-o-un-cargo`; la pregunta `mercado-pago-conectar` de `_faq.md`.
- Pasos y bloques: la nota de reintegro de `agenda/cancelar-un-turno`, el cobro por Mercado Pago de la seña y el cargo de `planes-y-ejercicios/sena-y-cargo-de-un-plan` («Cobrar por Mercado Pago»).
- En la app: `/cobros` redirige a Inicio y «Cobros» no está en el menú; no existen las pestañas «Mercado Pago del consultorio» y «Mi Mercado Pago»; la seña no se configura en «Cancelaciones, seña y ausencias». <!-- verif: app/(app)/cobros/page.tsx:32 ; lib/nav.ts:154-156,193 ; lib/configuracion-page-loader.ts:540,565-566,650-652 -->
- `fake` nunca vale en Vercel. <!-- verif: lib/env.ts:864-875 -->
- Cuándo se prende: en una ventana acotada de QA con `sandbox` (el sandbox de MP es global, con TMP avisado; al cerrar se vuelve a `off`) y, para cobros reales, con `live` (`.docs/EXTERNAL-CONFIG.md` §0.12, `npm run diagnose:mp-connect`). Decisión D-GO-1 del plan del 26-nov.

### `suscripcion` y `suscripcionMp` (`SAAS_BILLING_MODE`)
- Artículos y bloques: los pasos de pago de `cuenta/plan-uso-y-suscripcion` (`suscripcion`: «Informar pago» y comprobante; `suscripcionMp`: débito automático y pago con Mercado Pago de cada mes); la pregunta `como-pago` de `_faq.md`.
- En la app: con `off` el cron no genera cargos ni cambia estados, y Configuración › «Facturación» muestra el estado sin cobro; «Informar pago» solo se ofrece con el cobro prendido y con datos para transferir. <!-- verif: lib/saas-billing.ts:112-120 ; lib/saas-billing-internal.ts:23-27,108-112 -->
- Cuándo se prende: `manual` o `mp` cuando se decida empezar a cobrar la suscripción (`mp` genera cargos a todos los consultorios el día 4). Decisión D-GO-1: se queda en `off` hasta tener staging o la tanda BIL; Mercado Pago de la suscripción se prueba solo con el simulador.

### `portalCodigo` (`PORTAL_AUTH_MODE=link`)
- Artículos: `portal/no-me-llega-el-codigo`; la pregunta `portal-codigo` de `_faq.md`; la variante con código de `portal/entrar-sin-contrasena`.
- En la app: con `link` el código ni se ofrece ni se emite; el portal entra con un link por email. <!-- verif: lib/env.ts:905-914 ; lib/portal-auth-internal.ts:317 -->
- Cuándo se prende: cuando `scripts/diagnose-auth.ts` da verde S13 a S17 contra Supabase real (comentario del código en `lib/env.ts:362-364`).

### `tv` (`REALTIME_DRIVER` distinto de `supabase`)
- Artículos: `agenda/pantalla-de-la-sala-de-espera` (que además es del módulo `salaEspera`, planes Clínica y Libre).
- Cuándo se prende: con `REALTIME_DRIVER=supabase` y las claves de Supabase de producción cargadas: `SUPABASE_JWT_SECRET`, `SUPABASE_SERVICE_ROLE_KEY`, `NEXT_PUBLIC_SUPABASE_URL` y `NEXT_PUBLIC_SUPABASE_ANON_KEY` (`lib/env.ts:632-648`). Sin ese servicio la sala sigue andando, pero consultando cada tanto en vez de en vivo. TODO(manual): confirmar el estado real en producción antes de publicar el artículo.

### `directorio` (`DIRECTORY_MODE`)
- Artículos: `cuenta/mi-perfil-publico`; en Configuración, la pestaña «Directorio».
- `preview`: rutas vivas pero sin indexar y sin link en la landing; el manual lo trata como apagado (solo `public` lo publica). <!-- verif: lib/directory-mode.ts:5-10 -->

### `avisosPush` (sin las tres claves VAPID)
- Artículos: `cuenta/avisos-en-el-celular-y-la-compu`, `portal/avisos-en-el-celular`.
- En la app: la pestaña «Avisos» existe siempre para quien atiende y, con la tarjeta de la sala de espera, para quien opera la agenda; el Titular que no atiende solo la ve con las claves cargadas. <!-- verif: lib/configuracion-page-loader.ts:541-557 -->

### `supresionRegistros` (`TENANT_RECORD_ERASURE_ENABLED = false`)
- Artículos: el paso de supresión de las fichas en `portal/eliminar-mi-cuenta-y-supresion`; la pregunta `portal-eliminar-cuenta` de `_faq.md`.
- Mientras sea `false`, la casilla «Además quiero que supriman mis datos» suprime la cuenta del paciente (perfil, domicilios y facturación) pero **no** las fichas de los consultorios, que la ley les pide guardar. <!-- verif: components/portal/profile/profile-copy.ts:136-157 ; lib/patient-erasure-logic.ts:50 -->
- Cuándo se prende: es una constante de código, no una variable de Vercel: se cambia por commit en el push de «vigencia» de los legales (versión 2 de los Términos, 31-dic-2026), después del aviso de 15 días. <!-- verif: lib/legal.ts:25-33 -->

## 3. Módulos del plan y tipo de consultorio (no ocultan, avisan)

Estos no llevan `requiere`: el artículo se publica y el aviso dice desde qué plan existe. Plataforma puede darle o sacarle módulos a un consultorio, así que el aviso habla del plan de lista.

| Módulo | Desde | Qué cubre en el manual |
|---|---|---|
| `salas` | plan Consultorio, en las dos verticales | Sede y sala del modal de turno, «Por sala», `primeros-pasos/sedes-y-salas` |
| `salaEspera` | plan Clínica, en las dos verticales | «Llamar», vista «Recepción», `/sala`, `agenda/pantalla-de-la-sala-de-espera` |
| `planes`, `sesiones`, `diagnostico`, `evaluaciones`, `ejercicios` | todos los planes, **solo Kinesiología y osteopatía** | toda el área `planes-y-ejercicios` |
| `plantillas`, `favoritos`, `ejerciciosGlobales` | plan Consultorio, solo Kinesiología y osteopatía | plantillas de plan, favoritos y catálogo de la plataforma |
| `reportes` | todos los planes (Plataforma lo puede revocar) | `cobros/reportes` |
| `agenda`, `pacientes`, `facturacion`, `obrasSociales`, `evoluciones` | núcleo: todos | el resto del manual |

<!-- verif: lib/tenant-modules.ts:15-21,86-109 ; lib/tenant-modules.ts:309-313 -->

Excepción importante: «Llegó» y «En atención» desde el detalle del turno están en **todos** los planes; la sala de espera solo suma «Llamar», la vista «Recepción» y la pantalla. <!-- verif: components/agenda/booking-drawer/reception-actions.tsx:3-10 -->

## 4. Qué decide un `requiere` dentro de un artículo

- Un paso con `requiere` apagado se omite y los pasos se renumeran.
- Un artículo con `requiere` apagado no entra al índice, al buscador ni al sitemap: es un 404.
- Un `modulo` o `vertical` no cambia nada de lo anterior: el artículo se publica con su aviso.
- Nunca se escribe «Mercado Pago», «WhatsApp», «pantalla de la sala», «débito automático», «directorio» ni «avisos en el celular» en un artículo sin su `requiere` (regla C-AYU8 del diseño).
