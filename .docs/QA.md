# KineSoft — QA manual vigente

> Checklist de verificación humana versionado (ver [TESTING.md](TESTING.md)). **Corte del 22-oct-2026** (cierre de
> T6+T7): las rondas viejas (Ronda 1 a Tanda B, 874 ítems) están **textuales** en [QA-HISTORICO.md](QA-HISTORICO.md);
> lo crítico que sigue valiendo de ellas está resumido en el §2.
>
> **Orden:** §1 QA de producción por plan → §2 P0 (lo que no puede fallar) → §3 lo vigente de T3 a PP, F2, BC1, F1, DEC,
> HCR (BC2), BC3, BC4, CZ, CF6a, CF6b, CF6c, CF6d, GA C6, GA C7 y GA WA2 → al final, **«Salida a prod GA · 26-nov»**. Marcá cada ítem ✅/❌. **Un 🔴 P0 en ❌ frena el pase a prod.** Desde el reset del 29/30-oct
> **prod tiene un cliente vivo**: lo de prod se prueba en consultorios de QA propios, nunca creando ni moviendo turnos en
> el del cliente.
>
> **Estado (30-nov):** el push único M36 → M42d **salió el 29-nov**. El hotfix post-deploy del 29/30-nov (**M42e** `hf_pasaporte`, pendiente en prod) se prueba con [«Hotfix post-deploy (29/30-nov)»](#hotfix-29nov), abajo, antes de la «Salida a prod GA».
>
> **Estado (26-nov):** todo hasta CZ está **en prod desde el 16-nov** (push único M25…M33b, 63 migraciones). Lo que sigue es
> el **push único M36 → M42d** (diez migraciones; guía en [RUNBOOK «Push de la salida a prod del 26-nov»](MIGRACIONES-RUNBOOK.md#push-ga-26nov)):
> **CF6a, CF6b, CF6c y CF6d** (humo §36.8 y §37.7) y **GA** (corridas 1-7 y la tanda WA2: «GA C6», «GA C7» y «GA WA2», abajo).
> Todo eso se prueba en prod **recién después del push**, en consultorios de QA propios y **nunca en TMP**: la lista para
> correr en prod, con la ruta, la acción y el texto esperado, es la de **«Salida a prod GA · 26-nov»** (al final). Falta además
> el humo de «CZ» y de las listas de MB2 a BC4 en prod. Pendientes de consola que condicionan la QA: Mercado Pago y WhatsApp
> en sandbox (ventanas acotadas, [EXTERNAL-CONFIG §0.26](EXTERNAL-CONFIG.md#salida-ga-26nov)) y GA4, que sale apagado hasta los legales v2.

## Cómo se corre

- **Local, siempre con `npm run dev:local`** (= `dev:mpfake` = `dev:wafake`, `scripts/dev-mp-fake.mjs`): `next dev` con
  la base del Docker (:5433), `TZ=UTC`, Mercado Pago falso (`MP_CONNECT_MODE=fake`, cobro de la suscripción
  `SAAS_BILLING_MODE=mp`) y Meta falso (`WHATSAPP_MODE=fake`); no lee `.env*` y no arranca si la base no es local
  (`scripts/lib/dev-mp-fake-env.mjs:92-123`). Entra el actor demo (sin Supabase): lo multi-rol se prueba en el E2E
  (GoTrue falso) o con un login real local.
  - Paneles de los simuladores: `http://localhost:3000/api/mp/fake/panel` (Mercado Pago) y
    `http://localhost:3000/api/whatsapp/fake/panel` (Meta). Plataforma → Sistema linkea el de MP.
  - **Nunca `npm run dev` pelado** contra algo que no sea el Docker (desde INF-DEV se niega a arrancar contra un
    Supabase remoto) y nunca un Preview que comparta la base de prod (H6).
- **Fechas siempre con `TZ=UTC`** (`dev:local` ya la fija): en AR-local los bugs de timezone no se ven.
- **Prod: solo el §1, el «CF», el «CF2», el «CF3», el «CF3b», el «MB2», el «PP», el «BC1», el «F1», el «DEC», el «HCR», el «BC3» y la «Salida a prod GA · 26-nov»** (dispositivos reales; el «HCR» y el «BC3» con los usuarios de TMP: el «HCR» solo mirando y sobre sus propios pacientes; el «BC3» mirando en TMP y escribiendo en el consultorio de QA), después del push y del postcheck, con los consultorios de `scripts/qa-tenants.ts` (o
  uno de QA propio). Nada más del QA se corre contra prod, y nada sobre el consultorio del cliente.
- Antes de marcar algo como manual, mirá la columna de cobertura: si dice **QA-M** (integración
  `tests/integration/plan-routing-matrix.test.ts`) o **QA-E** / **E2E** (Playwright, `tests/e2e/*.spec.ts`), ya corre
  en el gate; a mano conviene igual una pasada visual, pero no es lo que hay que priorizar.

### Qué falta automatizar (todo esto es manual hoy)

- Pestañas de **Configuración por rol** (`visibleConfigTabs`, `components/configuracion/controls.tsx:126-158`): QA-M lo
  deja fuera de alcance (cabecera del test) y no hay E2E.
- **Estados `--state`** sobre los consultorios QA reales (QA-M los prueba con consultorios efímeros; QA-E solo
  «solo lectura»). Suspendido con `/suspendido` y el export del titular: solo integración.
- **TV real** (Smart TV, Chromecast / Fire TV, Chrome `--kiosk`): legibilidad a distancia, wake lock, recarga de las
  04:00 AR, sonido. El E2E (`tv.spec.ts`) cubre vincular, llamar, sin apellido y desvincular en Chromium.
- **WhatsApp**: el recordatorio de las 18:00 por el cron (lo cubre el diagnóstico S1-S13, no el E2E), la respuesta a un
  horario viejo, calidad / `PARTNER_REMOVED`, Plataforma → WhatsApp, y `sandbox`/`live` con Meta real.
- **Suscripción**: transferencia, débito rechazado, bajada programada, reactivar, cancelar el débito pendiente,
  ajustes y re-anclaje de Plataforma y los mails (el E2E `subscription.spec.ts` cubre débito, débito aprobado, pagar con
  MP, baja + deshacer y subida con proporcional).
- Lo que solo existe en prod: realtime de Supabase, Resend, OAuth real (Google/Facebook), Sentry, PWA instalada, iOS
  Safari real, CSP enforced con tráfico real.

---

## §1 · QA de producción por plan (después del push)

### 1.0 Preparación

- Lo corre **Martin** (el agente nunca corre scripts de datos). Uso literal de la cabecera de `scripts/qa-tenants.ts`:
  ```
  QA_EMAIL_BASE=… QA_PASSWORD=… KINESOFT_CONFIRM_PROD=<ref> \
    npx dotenv -e .env.prod.local -- npx tsx --conditions=react-server scripts/qa-tenants.ts --target prod --sample-data
  … scripts/qa-tenants.ts --target prod --state qa-individual-kinesiologia read-only
  … scripts/qa-tenants.ts --target prod --cleanup
  ```
  (`npm run qa:tenants` es el mismo CLI sin el `dotenv`.) Imprime **una vez** la tabla de accesos; la contraseña de
  todas las cuentas es la de `QA_PASSWORD` (≥ 12 caracteres) y nunca se imprime.
- Crea **8 consultorios** `qa-<plan>-<vertical>` (`qa-individual-general` … `qa-libre-kinesiologia`), con nombre
  «QA <Plan> · <General|Kinesiología>», **ACTIVE**, turnero prendido y todos los profesionales en el turnero
  (`scripts/lib/qa-tenants-core.ts:192-203`, `:336-349`).
- Equipo por plan (`scripts/lib/qa-tenants-core.ts:71-83`), emails `<local>+<slug>-<tag>@<dominio>`:

  | Plan | Personas (tag) |
  |---|---|
  | Individual | Titular (`titular`, atiende) |
  | Consultorio | Titular · Administración (`admin`, con «Configuración» y «Planes y pagos») · Secretaría (`secretaria`) · Profesional 1 y 2 (`prof1`, `prof2`) = **5, el cupo justo** |
  | Clínica | lo mismo + Facturación (`facturacion`) = 6, y salas «Consultorio 1» y «Consultorio 2» |
  | Libre | igual que Clínica + cupos a medida 12 usuarios / 8 profesionales / 4 no clínicos (`:50`) |

- **Titular no clínico:** el script no lo arma (el Titular nace atendiendo, `lib/tenant-bootstrap.ts:203`). Lo cubre
  QA-M (`OWNER_NOCLIN`); a mano: Configuración → Usuarios → «Atiendo pacientes» apagado (pide la 2FA).
- **Modos de prod en el primer deploy** (brief §26.7): `MP_CONNECT_MODE=off`, `WHATSAPP_MODE=off`,
  `SAAS_BILLING_MODE=off`, `TENANT_ACCESS_ENFORCEMENT` vacío (= `banner`). Consecuencias para este §1:
  - **no aparece «Cobros»** en ningún menú (`lib/nav.ts:140-142`; con `sandbox`/`live` aparece para Titular, Admin,
    Secretaría y Facturación) y `/cobros` redirige a `/dashboard` (QA-M);
  - no aparecen las pestañas «Cobros online» ni «WhatsApp» (`components/configuracion/controls.tsx:134-136`);
  - con `banner`, los estados vencidos **solo muestran la banda** y se puede escribir; la suspensión **sí** corta
    (`lib/tenant-access.ts:126-130`). Para ver «solo lectura» de verdad hace falta `enforce` (decisión de Martin).

### 1.1 Oráculo (de dónde sale cada fila)

- Módulos (`modulesFor` y `baseModules` de `lib/tenant-modules.ts`, con las listas `CORE`, `ALL_PLANS`, `KINE_ALL`,
  `KINE_CONSULTORIO_UP`, `CONSULTORIO_UP` y `CLINICA_UP`): **núcleo** en todos (Agenda, Pacientes,
  Facturación, Obras sociales, Historia clínica) · **Kinesiología en todos los planes**: Reportes, Planes, Sesiones,
  Diagnóstico, Evaluaciones (módulo; la EVA salió de la UI en CF), Ejercicios · **Kine desde Consultorio**: plantillas, favoritos y el catálogo global
  de ejercicios · **desde Consultorio, en las dos verticales**: Salas (GA WEB-0E) · **Clínica y Libre, en las dos
  verticales**: Sala de espera · el turnero es un switch.
- Menú (`lib/nav.ts:64-118`), en este orden: Inicio · Agenda · Sala de espera (módulo + `agenda.reception`) ·
  Pacientes · Planes · Diagnóstico · Seguimiento · Ejercicios · Terapia Manual · Cobros (`billing.collect` + cobros
  online) · Configuración (`tenant.admin`). **Desde CF (decisión 7, `lib/nav.ts:87-123`)** Planes, Diagnóstico,
  Seguimiento, Ejercicios y Terapia Manual piden `clinical.read`: Secretaría, Facturación y un Titular/Admin **que no
  atiende** no los ven y la URL los manda a `/dashboard`. Ojo: `qa-tenants` crea como «atiende» solo al Profesional
  (`scripts/lib/qa-tenants-core.ts:217`); si una tarjeta de abajo le lista esas entradas al Titular o al Admin y el menú
  real no las tiene, es por esto (anotalo, no es un bug).
- Capacidades (`lib/capabilities.ts`, `MATRIX`): Profesional y Secretaría tienen `agenda.reception`; Facturación no
  (no ve «Sala de espera» y `/sala` la manda a `/agenda`, `app/(app)/sala/page.tsx:50`). Solo Titular y Admin (con
  «Configuración») ven «Configuración» en el menú; cualquier miembro abre `/configuracion` y ve al menos «Soporte»
  (`components/configuracion/controls.tsx:150-151`).
- Cupos (`lib/saas-plans-logic.ts:28-33`): Individual 1 usuario · Consultorio 5 de cualquier tipo · Clínica 10 ·
  Libre sin tope salvo override (los overrides solo valen en Libre, `:43-50`). Una invitación pendiente ocupa lugar.

### 1.2 Muros y redirecciones (copy literal)

| Caso | Qué pasa | Copy / destino |
|---|---|---|
| Módulo de un plan **mayor** (hoy: `/sala` en Individual y Consultorio, las dos verticales) | Muro, la URL queda en `/sala` (`lib/module-wall.ts:59-63`) | eyebrow «Plan Clínica» (`components/ui/access-wall.tsx:94`); título «Sala de espera está en el plan Clínica» (`:20-23`) |
| … con `account.billing` (Titular; Admin del script) | Upsell con salida | «Cambiá de plan para usarlo en tu consultorio.» + «Ver planes» → `/configuracion?tab=plan` + «Volver al inicio» (`:105-111`) |
| … sin `account.billing` (Secretaría, Profesional) | Upsell sin compra | «Pedile a quien administra la cuenta que cambie de plan.» + «Volver al inicio» (`:117-121`) |
| Módulo que **no existe en la vertical** (General: `/planes`, `/diagnostico`, `/seguimiento`, `/biblioteca`, `/terapia-manual`) | Redirect a `/dashboard`, sin upsell (`lib/module-wall.ts:59-60`) | — |
| `/reportes` (cualquiera) | Redirect a `/dashboard` (`app/(app)/reportes/page.tsx:10`) | — |
| Módulo **deshabilitado a mano** por Plataforma | Muro sin upsell (`lib/module-wall.ts:58`) | eyebrow «Módulo no habilitado» (`access-wall.tsx:62`); título «Sala de espera no está habilitado» (`:30-35`); «Este módulo no está habilitado para tu consultorio. Si lo necesitás, escribinos desde Soporte.» (`lib/tenant-modules.ts:283-284`) + «Escribir a Soporte» |
| Facturación en `/sala` (Clínica/Libre) | Redirect a `/agenda` (`app/(app)/sala/page.tsx:50`) | — |
| Action sin el módulo (por ejemplo, plantillas en Individual Kine) | `ForbiddenError` con el copy del módulo | «Las plantillas de plan están disponibles desde el plan Consultorio.» · «Los favoritos están disponibles desde el plan Consultorio.» · «El catálogo de ejercicios de la plataforma está disponible desde el plan Consultorio.» (`lib/tenant-modules.ts:277-279`) |
| Sala sin el plan, desde una action | `ForbiddenError` | «La sala de espera viene con los planes Clínica y Libre. El plan se cambia en Configuración → Plan y uso.» (`lib/tenant-modules.ts:267`) |

### 1.3 Tarjetas por consultorio × rol

> En cada rol: entrá con su cuenta, recorré el menú, escribí a mano las URLs bloqueadas y probá una escritura simple
> (crear un turno o un paciente). Cobertura: **QA-M** cubre menú, muros y `/tv` de **todas** las combinaciones;
> **QA-E** cubre las marcadas. Lo que no dice nada es solo manual.

**`qa-individual-general`** (1 persona)
- [ ] **Titular** — Menú: Inicio · Agenda · Pacientes · Configuración (QA-M literal 8). `/sala` → muro «Sala de
  espera está en el plan Clínica» con «Ver planes». `/planes`, `/diagnostico`, `/seguimiento`, `/biblioteca`,
  `/terapia-manual`, `/reportes` → `/dashboard` (QA-M; QA-E en Consultorio General). Perfil del paciente con
  «Historia clínica» y sin Planes, Sesiones ni EVA (QA-E en General). Configuración sin «Diagnósticos».
- [ ] **Cupo:** Configuración → Usuarios: «Cupo lleno» (`components/configuracion/panels/users-panel.tsx:129`);
  «Invitar usuario» → «No quedan lugares en el plan para sumar a alguien con este rol. Liberá un lugar o cambiá de plan
  en «Plan y uso».» y «Crear invitación» deshabilitado (`:867-871`; QA-E en Individual Kine).

**`qa-individual-kinesiologia`** (1 persona)
- [ ] **Titular** — Menú: Inicio · Agenda · Pacientes · Planes · Diagnóstico · Seguimiento · Ejercicios · Terapia
  Manual · Configuración (QA-E: sin «Sala de espera»). `/sala` → muro con «Ver planes» (QA-E, QA-M literal 1).
  `/planes`, `/seguimiento`, `/diagnostico`, `/biblioteca`, `/terapia-manual` abren (QA-M literal 4).
- [ ] Biblioteca sin el catálogo global; Planes → Plantillas muestra solo el aviso del plan, sin «Nueva plantilla»
  (PL-F); un favorito o una plantilla por action → el copy de `lib/tenant-modules.ts:277-279`.
- [ ] **Cupo:** igual que Individual General (QA-E).

**`qa-consultorio-general`** (5 personas)
- [ ] **Titular** — Menú: Inicio · Agenda · Pacientes · Configuración. `/sala` → muro con «Ver planes»; módulos Kine
  → `/dashboard` (QA-E: Diagnóstico ausente, URLs a `/dashboard`).
- [ ] **Administración** — mismo menú que el Titular; `/sala` → muro **con** «Ver planes» (tiene «Planes y pagos»).
  No ve la HC (no atiende): perfil del paciente sin «Historia clínica».
- [ ] **Secretaría** — Menú: Inicio · Agenda · Pacientes (sin Configuración). `/sala` → muro con «Pedile a quien
  administra la cuenta que cambie de plan.» (QA-M literal 6). Perfil del paciente: solo Datos, Turnos y Facturación
  (QA-E); cobra un turno eligiendo el medio (QA-E). `/configuracion` abre solo «Soporte».
- [ ] **Profesional 1** — Menú: Inicio · Agenda · Pacientes. `/sala` → muro sin «Ver planes». `/configuracion` →
  «Mis fichas» y «Soporte».
- [ ] **Cupo:** 5 de 5 → «Cupo lleno»; invitar a cualquiera → mismo aviso; por el server: «Tu plan tiene 5 usuarios y
  están ocupados (5 contando invitaciones pendientes). Para sumar a otro profesional, liberá un lugar o cambiá de plan
  en Configuración → Plan y uso.» (`lib/team-internal.ts:465-479`; QA-M: el 6.º bloqueado).

**`qa-consultorio-kinesiologia`** (5 personas)
- [ ] **Titular** y **Administración** — Menú: Inicio · Agenda · Pacientes · Planes · Diagnóstico · Seguimiento ·
  Ejercicios · Terapia Manual · Configuración. `/sala` → muro con «Ver planes» (QA-M literal 6 para el Admin).
  Biblioteca con el catálogo global; plantillas y favoritos habilitados.
- [ ] **Secretaría** — Menú: Inicio · Agenda · Pacientes (CF: sin Planes, Diagnóstico, Seguimiento, Ejercicios ni
  Terapia Manual; esas URLs → `/dashboard`). Sin HC. `/sala` → muro sin «Ver planes» (QA-M literal 6).
- [ ] **Profesional 1 y 2** — Menú: Inicio · Agenda · Pacientes · Planes · Diagnóstico · Seguimiento · Ejercicios ·
  Terapia Manual; HC solo de sus pacientes (o compartidos).
- [ ] **Cupo:** igual que Consultorio General.

**`qa-clinica-general`** (6 personas, 2 salas)
- [ ] **Titular** — Menú: Inicio · Agenda · Sala de espera · Pacientes · Configuración. `/sala` abre (QA-M literal 3);
  «Pantallas» visible en `/sala`. Agenda con «Por sala» y filtro de salas.
- [ ] **Administración** — igual que el Titular, sin HC.
- [ ] **Secretaría** — Menú: Inicio · Agenda · Sala de espera · Pacientes. `/sala` abre con «Pantallas» (tiene
  `agenda.operateAll`).
- [ ] **Profesional 1** — Menú: Inicio · Agenda · Sala de espera · Pacientes. `/sala` abre **sin** «Pantallas».
- [ ] **Facturación** — Menú: Inicio · Agenda · Pacientes (sin Sala de espera ni Configuración, QA-M). `/sala` →
  `/agenda`. Perfil del paciente sin HC; no aprueba pedidos del portal.
- [ ] **Cupo:** 6 de 10; con 4 invitaciones pendientes la 5.ª ya rebota (QA-M: el 11.º bloqueado). Anular una
  invitación libera el lugar.

**`qa-clinica-kinesiologia`** (6 personas, 2 salas)
- [ ] **Titular** / **Administración** — Menú completo: Inicio · Agenda · Sala de espera · Pacientes · Planes ·
  Diagnóstico · Seguimiento · Ejercicios · Terapia Manual · Configuración. `/sala` + «Pantallas» abre su drawer (QA-E).
- [ ] **Secretaría** y **Profesional** — Menú sin Configuración; Sala de espera sí; la Secretaría además sin las
  entradas clínicas (CF). `/tv` vinculada desde este consultorio muestra la sala (QA-M: `/tv` «paired» en Clínica).
- [ ] **Facturación** — Menú: Inicio · Agenda · Pacientes (CF: sin las entradas clínicas; sin Cobros con
  `MP_CONNECT_MODE=off`). `/sala` → `/agenda`.
- [ ] **Cupo:** igual que Clínica General.

**`qa-libre-general`** y **`qa-libre-kinesiologia`** (6 personas, 2 salas, cupos a medida)
- [ ] Menús y muros iguales a Clínica de su vertical (QA-M). Libre General: `/planes` y `/biblioteca` → `/dashboard`
  (QA-M literal 5). `/sala` abre también para la Secretaría (QA-M literal 3).
- [ ] **Titular** → Configuración → «Plan y uso»: cupos «a medida»; «Cambiar de plan» no está: «Consultanos» abre
  Soporte con el mensaje prellenado (PL-3a); por action, «Tu consultorio tiene cupos a medida: escribinos para cambiar
  el plan.» (PL-Z).
- [ ] **Cupo por tipo:** no clínicos 3 de 4 (Administración, Secretaría, Facturación): invitar 1 Secretaría entra; la
  siguiente rebota con «Tu plan tiene 4 lugares para Secretaría o administración y están ocupados (…)»
  (`lib/team-internal.ts:451-479`; QA-M: rige el override de Libre, y un override fuera de Libre es inerte).

### 1.4 Overrides de Plataforma (sobre un consultorio QA)

- [ ] `qa-consultorio-kinesiologia` → Plataforma → Suscripción → «Módulos» → habilitar **Sala de espera** a mano
  (pide 2FA): recargar → «Sala de espera» en el menú, `/sala` abre y una TV se puede vincular (QA-M).
- [ ] Deshabilitarla → muro «Sala de espera no está habilitado» con «Escribir a Soporte» y la TV queda en «Pantalla en
  pausa» (QA-M). Volver al estado del plan.
- [ ] `qa-clinica-general` → habilitar Diagnóstico: el núcleo y lo que no existe en la vertical tienen candado; un
  General nunca abre Kine (QA-M: un grant de Kine a un General no abre nada).

### 1.5 Estados de acceso con `--state` (de a un consultorio; volver con `active`)

> `qaStatePatch` (`scripts/lib/qa-tenants-core.ts:398-417`); cálculo en `lib/tenant-access.ts:69-101` (gracia de la
> prueba 7 días, de impago 10). Banda: `components/layout/access-banner.tsx`. «member» = Secretaría, Profesional y
> Facturación: su banda termina en «Avisale al titular del consultorio.» (`:36`, `:50`); el Titular y el Admin ven el
> contacto de soporte. **Siempre:** la HC se sigue leyendo (Ley 26.529) y el Titular puede bajar el export.

- [ ] `trial` (prueba de 14 días más): sin banda (faltan más de 7 días; la banda arranca con «Te quedan N días de
  prueba.» en los últimos 7, `:62-71`). Todo escribe.
- [ ] `trial-expired` (vencida hace 3 días, en gracia): banda «Tu prueba terminó. Te quedan 5 días antes de que el
  consultorio pase a modo lectura» (`:72-80`). **Escribe** (modo `grace`, `lib/tenant-access.ts:85`).
- [ ] `read-only` (vencida hace 10 días) **con `banner`**: banda «Tu prueba terminó. Pronto el consultorio va a pasar a
  modo lectura» (`access-banner.tsx:100`) y escribe igual (QA-E con `banner`).
- [ ] `read-only` **con `enforce`**: banda «Tu consultorio está en modo lectura: podés consultar todo, pero no cargar ni
  modificar datos.» (`:94`); crear un paciente o un turno → «Tu consultorio está en modo lectura: podés consultar todo,
  pero no cargar ni modificar datos. Para reactivarlo, el titular del consultorio tiene que escribirle al equipo de
  KineSoft.» (`lib/tenant-access.ts:142-143`), nunca «Ocurrió un error»; la HC y las fichas se leen (QA-E con
  `enforce`; QA-M).
- [ ] `past-due` (impago desde hoy): banda «Tenés un pago pendiente. Te quedan 11 días antes de que el consultorio
  pase a modo lectura» (`access-banner.tsx:81-89`). Escribe. Pasados 10 días (QA-M) → solo lectura con `enforce`, o
  «Tu suscripción no está activa. Pronto el consultorio va a pasar a modo lectura» con `banner` (`:103`).
- [ ] `suspended` (corta también con `banner`): cada miembro cae en `/suspendido` con «Consultorio suspendido» · «QA
  <Plan> · <Vertical> está suspendido» · «Mientras esté suspendido no se puede entrar a la agenda ni a los
  pacientes…» (`app/suspendido/page.tsx:56-62`). El Titular ve «Descargar el export de mis datos» (`:85`) y baja la HC
  (QA-M); el resto ve «avisale al titular del consultorio.». El turnero dice «no disponible» y una TV vinculada pasa a
  «Pantalla en pausa» (`components/tv/tv-pair-screen.tsx:141`, `:33-34`).
- [ ] `active`: todo vuelve sin recargar más que una vez; la TV se reconecta sola.
- [ ] Al terminar: `--cleanup` borra los 8 consultorios y sus cuentas QA (solo slugs `qa-`).

---

## §2 · P0 (lo que no puede fallar)

> Ítems críticos de las rondas viejas que siguen valiendo, **resumidos**; el texto original (y los pasos completos)
> está en [QA-HISTORICO.md](QA-HISTORICO.md) bajo la ronda que dice cada ítem. Criterio: plata, HC/PHI,
> RLS/aislamiento, concurrencia de turnos, auth/2FA, bloqueos por plan y timezone. Además, todo lo marcado
> **🔴 P0** en el §3 (T3, T4, T5, T6, T7) también es P0. En local con `npm run dev:local`, salvo lo marcado «prod».

### Turnos y concurrencia
- [ ] Dos turnos del mismo paciente el mismo día a horas distintas → confirmación suave; quedan **los dos** al recargar. Tres veces seguidas: el conteo sube de a uno *(Ronda 6)*.
- [ ] Mismo paciente, **mismo instante** → error terminal «movelo unos minutos», no ofrece confirmar y no pisa el existente *(Ronda 6, Ronda 10)*.
- [ ] Reprogramar un turno sobre otro del mismo paciente → aviso de solape; los dos siguen existiendo *(Ronda 6)*.
- [ ] Doble clic en «Guardar» (también con red lenta) → **un** turno, ni cero ni dos *(Ronda 1, Ronda 6)*.
- [ ] Sobreturno legítimo: A y B a las 10:00 con el mismo profesional → dos turnos *(Ronda 6)*.
- [ ] Cancelar un turno y volver a dar ese horario → deja (el cancelado no bloquea ni revive) *(Ronda 6, A2b-S-pub)*.
- [ ] «Varias sesiones»: el preflight muestra por fecha libre / sobreturno / duplicado **antes** de escribir y lo creado coincide con lo que dijo *(Ronda 10)*.
- [ ] Turnero: dos reservas simultáneas en un cupo 1 → entra una sola *(B-pre)*.
- [ ] Turnero con el DNI de un paciente existente y **otro** email → la ficha queda intacta y el turno trae la nota de datos distintos *(A2b-S-pub)*.
- [ ] Candado de todo el equipo con «cancelar turnos» → los turnos con cobro registrado **quedan** (aviso) y el resto se cancela *(B-pre)*.
- [ ] Dos profesionales en la misma sala a la misma hora → celda 2/1 y «Agendar igual», sin `[SOBRETURNO]` *(SR)*.
- [ ] Bloqueo de una sala → solo esa columna rayada; la agenda de los profesionales no cambia *(SR)*.
- [ ] Agenda en vivo: la Secretaria mueve un turno que el profesional tiene abierto → se ve en la posición nueva y guardar con datos viejos dice «El turno cambió en otra sesión» *(SV)*.
- [ ] Mover un turno «en sala» o «llamado» a otro día → en el día nuevo queda «por llegar» *(SV)*.
- [ ] Editar el mismo paciente u horario en dos pestañas → la segunda recibe el aviso de conflicto, sin pisar *(A2a-S08, B-pre)*.
- [ ] Planes: con el editor abierto, ocupar un horario en otra pestaña → aviso y filas marcadas al confirmar; cantidad y precio con CAS (10→12, bajar a 8, precio con turnos cobrados) y la segunda pestaña recibe stale *(Planes P3)*.
- [ ] Modal de turno nuevo con varios profesionales y sin filtro → arranca en «Elegí un profesional» *(IAM-4b)*.
- [ ] Cambiar de consultorio con el selector y crear un turno enseguida → queda en el nuevo; dos pestañas con dos consultorios → cada acción en el suyo *(PF2)*.
- [ ] Deshabilitar a un miembro desde otra sesión → su próxima acción ya no entra *(PF2)*.

### Timezone (con `TZ=UTC`)
- [ ] Clic en una franja vacía de la vista Día (día con y sin turnos) → el modal precarga **ese** día y **esa** hora *(Ronda 1, Ronda 9)*.
- [ ] Turnero: el horario de las 08:00 queda a las 08:00 AR en la agenda *(Ronda 1)*.
- [ ] Un turno a las 13:30 cae en la fila de las 13:30 en Día y en Semana *(Ronda 10)*.
- [ ] Dashboard: un turno de las 22:00 AR de hoy cuenta como de hoy *(Ronda 1)*.
- [ ] Crear un plan a las 22:30 AR → la sesión 1 cae hoy *(Planes P0)*.
- [ ] Cobrar un copago hoy → aparece en Semana y Mes; un cobro del domingo 23:30 AR cuenta en esa semana *(Planes P3)*.
- [ ] Turno a las 23:30 AR → se ve a las 23:30 y «continúa» al día siguiente *(SR)*.
- [ ] Turnero un sábado a la noche → muestra lunes a viernes de la semana siguiente *(Tanda A, TP-1)*.

### Plata
- [ ] Un turno con un pago de Mercado Pago o con copago cobrado a mano no se borra («tiene un cobro registrado… cancelalo») *(Ronda 2, A2a-S06)*.
- [ ] Editar solo el N.º de afiliado conserva el copago propio; cambiar la obra social con copago propio avisa el monto y, si cancelás, no guarda nada *(A2a-S08)*.
- [ ] «1.500,50» y «1500.5» → $ 1.500,50; «abc» bloquea Guardar; copago de $ 50 se acepta *(A2b-S-cfg)*.
- [ ] Editar precio o copago de un servicio → solo cambia lo que se cobra en turnos sin cobrar (aviso de ES2b) *(A2b-S-cfg)*.
- [ ] Turno cobrado y después cambio de cobertura del paciente → el monto cobrado no cambia *(Planes P2)*.
- [ ] Turno cancelado o ausente con copago cobrado → aparece en Facturación (agrupada y sin agrupar) y suma en «percibido» *(SR)*.
- [ ] Ingresos por rol: Titular y Facturación ven todo el consultorio; un Profesional «Tus ingresos del mes» (dos profesionales seguidos, cada uno lo suyo); la Secretaria sin widget *(SR, IAM-4a)*.
- [ ] Turnero sin `TURNERO_CHECKOUT`: «Confirmar turno», «Lo pagás en el consultorio», «¡Turno reservado!»; nunca manda a Mercado Pago; aviso de turno nuevo una sola vez *(Tanda A, TP-0)*.
- [ ] Un pago de Mercado Pago sobre un turno ya cancelado → sigue cancelado y llega el aviso para revisar la devolución *(A2b-S-pub)*.
- [ ] Suscripción: un pago a cuenta + el cron diario dejan pagado el cargo nuevo; un pago mayor que lo que falta deja el excedente a cuenta *(PL-Z)*.
- [ ] Portal → Estado de cuenta: un REFUNDED no suma deuda; montos con `formatARS` y fechas AR *(ES4)*.
- [ ] Plan Individual no crea un plan con plantilla, ni por RPC *(Planes P3)*.

### Historia clínica y PHI
- [ ] Profesional con acceso básico (paciente ajeno): el drawer del turno no ofrece editar, reprogramar, estado ni borrar, y el ICS no trae notas, título ni descripción *(A2a-S06)*.
- [ ] Secretaria: reprograma, cambia estado, cancela y crea turnos de un paciente en básico **sin ver ni pisar** título, descripción ni notas *(Planes P0)*.
- [ ] Secretaria da de alta un paciente desde el modal del turno → queda a cargo del profesional del turno y ella no ve su HC *(Planes P0)*.
- [ ] Secretaria: nunca nivel «full» de pacientes sin asignar ni sesiones abiertas de ellos en Seguimiento *(IAM-4a)*.
- [ ] Secretaria, Facturación, Admin y Titular que no atiende: ningún texto de HC (perfil, drawer, Recepción, Seguimiento) y `/pacientes/<id>/imprimir` → 404 *(EV2; QA-E cubre Secretaría)*.
- [ ] Profesional sin acceso al paciente → no ve ninguna ficha ni evolución *(EV2)*.
- [ ] Titular que atiende, a cargo y «Todo el consultorio»: ven los datos del paciente pero **ninguna** ficha, archivo, diagnóstico ni nota de otro profesional salvo que se la compartan *(BC2, QA «HCR»)*.
- [ ] Portal del paciente y ⌘K: ninguna evolución; el portal sin notas de sesión *(EV2, Planes P0)*.
- [ ] `/sala` nunca muestra título de diagnóstico, notas ni título del plan, tampoco tras un cambio en vivo (la respuesta de `listSalaBookings` no trae `title`/`notes`/`description`) *(SV)*.
- [ ] Perfil administrativo de la Secretaria: turnos y facturación por plan **sin títulos** de plan *(Planes P3)*.
- [ ] ICS exportado por la Secretaria → sin título, descripción ni notas *(Planes P0)*.
- [ ] Turnero logueado con un email que tiene ficha en **otro** consultorio → no precarga DNI, nacimiento, cobertura ni emergencia *(EV0)*.
- [ ] Un usuario del equipo que entra al portal de pacientes ve «sin fichas» *(A3b-S-auth)*.
- [ ] Export CSV con un paciente llamado `=1+1` → en Excel es texto, no fórmula *(A2b-S-vis)*.
- [ ] Export del consultorio: JSON con manifest (pacientes, turnos, HC, cobros), **sin** tokens, ips, rutas de archivos ni payload de MP; Admin, Secretaria y soporte → 403; con la 2FA pendiente → 401 *(BO, PL-Z)*.
- [ ] Como soporte: sin HC, sin exports (403), sin sala en vivo; Configuración escribe y la agenda, pacientes y cobros no («Entraste como soporte: acá solo podés mirar.») *(BO)*.
- [ ] Mails y avisos sin PHI: Sentry sin emails, DNI ni tokens (📡 con DSN) *(A3b-S-obs)*.

### RLS y aislamiento
- [ ] La app entera con `kinesoft_app` (RLS): agenda, pacientes, sesiones, dashboard, configuración y turnero sin «permission denied» ni listas vacías sospechosas *(Ronda 4)*.
- [ ] Dos consultorios en el Docker: desde A, ningún dato de B en listados, búsqueda global ni por URL con un id de B (404/403) *(Ronda 4)*.
- [ ] Superficies sin login (turnero, webhook de MP, portal) andan por el canal service *(Ronda 4)*.
- [ ] Búsqueda de pacientes y obras sociales con «%» y «_» → solo literal (no trae a todos ni vincula «O_DE» a OSDE) *(EV1)*.
- [ ] `npm run test:integration` y `:owner` en verde, y `npm run guard:isolation` *(Ronda 4, Ronda 11; gate)*.

### Auth, 2FA e identidad
- [ ] ✉️ Signup → mail → abrirlo en el celular → `/onboarding`; recargar a mitad del alta retoma el paso *(A3c)*.
- [ ] ✉️ Signup con un email ya registrado (o de un paciente con portal) → la misma pantalla «Revisá tu email» y llega «Ya tenés una cuenta», nunca un error que delate la cuenta *(A3c, IAM)*.
- [ ] ✉️ Olvidé mi contraseña → `/reset` sin la actual; link reusado o vencido → «El link venció o ya se usó» *(A3c, IAM)*.
- [ ] ✉️ Invitación: mail con la marca, botón al dominio real (nunca localhost ni `#access_token`); sin sesión → «Activar tu cuenta» → entra solo a ese consultorio *(IAM)*.
- [ ] Link de invitación abierto con la sesión de otro email → «Esta invitación es para otro email: cerrá sesión» *(IAM)*.
- [ ] La Secretaria no aparece como profesional en la agenda, el turnero ni «primer hueco libre» *(IAM, IAM-4a)*.
- [ ] Con 2+ consultorios: después de cada login «¿A qué consultorio querés entrar?»; aceptar una invitación de B no rompe A; sin consultorio usable → `/sin-acceso`, nunca un bucle *(IAM-3a)*.
- [ ] Portal con magic link: llega el mail y entra; un email que no es de ningún paciente → **el mismo mensaje** y no llega nada *(IAM-3c)*.
- [ ] Suspender el acceso de un miembro: no entra más a ese consultorio ni aparece en la agenda; «Reactivar» lo devuelve. «Mandar link para nueva contraseña»: quien lo pidió nunca ve el link *(IAM-4c)*.
- [ ] `/api/auth/sign-in?next=//evil.com` (y `next=@evil.com`) → `/dashboard`; `/login?error=<texto>` → mensaje genérico *(A3b-S-auth)*.
- [ ] Cookies `sb-…` HttpOnly (y Secure en prod) *(A3b-S-auth)*.
- [ ] 11 logins malos seguidos → mensaje de demasiados intentos *(A3a-S-rl)*.
- [ ] 2FA: activar con app y con email (sin el código en el asunto); 10 códigos de recuperación una sola vez; login con app, email y recuperación vuelve al `next`; código vencido o 5 intentos → pide otro *(PL-2)*.
- [ ] Apagar la 2FA, cambiar de plan, permisos, «Atiendo pacientes» y transferir la titularidad piden step-up; sin 2FA, ofrecen activarla *(PL-2, PL-3, PL-Z)*.
- [ ] «Cerrar sesión» borra `kine_2fa` y `kine_stepup` *(PL-2)*.
- [ ] «Mantenerme conectado» destildado → cerrar el navegador del todo → pide login; tildado sigue logueado *(Tanda B)*.
- [ ] Facebook sin compartir el email → `/login?error=oauth_no_email`, sin perfil creado *(PL-2e)*.
- [ ] Un ADMIN sin «Configuración» no entra a Configuración ni por URL; con ella, sigue sin HC y no puede sumar a alguien que atiende («Solo el titular o un profesional del consultorio pueden sumar a alguien que atiende.») *(PL-1, PL-Z)*.

### Plataforma y superadmin
- [ ] Un usuario de consultorio (aun OWNER) no ve «Plataforma» y `/plataforma` le da 404; sin sesión → `/login` *(Ronda 7, EV0, BO)*.
- [ ] Superadmin sin consultorio propio entra a `/plataforma` *(BO)*.
- [ ] «Entrar como soporte» (motivo ≥ 10) → banda fija y mail al titular; queda en «Accesos de soporte» *(BO)*.
- [ ] MFA `enforce`: sin factor → configurar; con factor y sesión nueva → verificar; acción de riesgo pasados 10 min pide el código *(BO)*.
- [ ] Un superadmin no resetea la 2FA de otro superadmin *(PL-Z)*.
- [ ] `SUPERADMIN_2FA_BYPASS`: banda de pausa; cambiar o apagar la 2FA y sumar un TOTP siguen pidiendo el código; fecha a más de 30 días u otro usuario → no hay pausa *(Tanda A, HF-3)*.
- [ ] Editar la suscripción desde dos pestañas → «Otro cambio se guardó antes. Recargá y revisá.» sin pisar *(EV0)*.
- [ ] `/plataforma/sistema` sin ningún valor de secreto (en pantalla ni en el HTML); «Últimos mails que no salieron» solo con el dominio del destinatario *(BO, Tanda B)*.

### Bloqueos por plan y ciclo de vida
- [ ] Todo el §1 (menús, muros, cupos y estados) en local antes del push, con consultorios propios o los del E2E.
- [ ] «Suspender» desde Plataforma: los miembros caen en `/suspendido`, el turnero dice «no disponible» y un pago de MP en curso **concilia igual** *(BO)*.
- [ ] Con `enforce` y solo lectura: guardar en Servicios, Sedes, Horarios, Salas, Obras sociales, Equipo, General, Diagnóstico, ejercicios, plantillas y favoritos muestra el aviso de solo lectura, no «Ocurrió un error»; leer la HC funciona *(BO, EV1)*.
- [ ] Bajar de Clínica a Consultorio con 7 usuarios → hay que elegir **exactamente** quiénes pierden el acceso; «Pasar a Consultorio» apagado hasta que la cuenta cierra *(PL-3a)*.
- [ ] Bajar de Clínica a Consultorio: se pierden Recepción, «Llamar» y la TV, pero **las salas siguen** («Por sala», sala por franja); bajar a Individual: las salas «duermen» («Llegó» sigue) y al volver reaparecen con sus franjas *(PL-2f, GA WEB-0E)*.
- [ ] Consultorio (General y Kine) sin salas cargadas: Configuración › Sedes muestra «Salas» con el estado vacío y «Nueva sala» (sin aviso de plan); la agenda no muestra «Por sala» ni filtro de sala hasta cargar una; `/sala` sigue con el muro «… en el plan Clínica»; /precios muestra «Salas» en Consultorio y «Sala de espera» en Clínica *(GA WEB-0E)*.
- [ ] Consultorio CON salas de cuando fue Clínica (dormidas hasta WEB-0E): antes del push, `pre.WEB.dormantRooms` lo lista con sus salas, franjas, turnos futuros y bloqueos con sala (WARN, no frena); después del push «Por sala» y la sala por franja reaparecen y los turnos nuevos estampan la sala; con «Salas» en «Deshabilitado a mano» desde Plataforma siguen dormidas *(GA WEB-0 ZF)*.
- [ ] Antes de pushear la rama de GA (`refactor-landing-social-manual`): `db:prod:precheck -- --pre`, bloque `WEB`: **`pre.WEB.reservedSlugs` PASS** (ningún consultorio ni alias con `funcionalidades`, `precios`, `seguridad`, `ayuda` o `para`; con FAIL, [RUNBOOK «GA · WEB-0»](MIGRACIONES-RUNBOOK.md#ga-web0)). Después del push, el alta y el renombre desde Plataforma rechazan esos cinco slugs *(GA WEB-0 A)*.
- [ ] Turnos online apagados → `/c/<slug>/booking` «Turnos online no disponibles» con el contacto y `noindex`; la página de estado de un turno ya reservado sigue andando *(EV0)*.

### Realtime y Recepción
- [ ] prod · Plan Consultorio en Chrome y en la PWA instalada: la agenda dice «En vivo» y un cambio desde otra cuenta llega en < 2 s; sin «En vivo» se actualiza cada ~60 s *(Tanda A, HF-1; hasta CF nunca anduvo en prod: ver «CF»)*.
- [ ] prod · `/plataforma/sistema`: huella del secreto de realtime (8 caracteres, nunca el valor) igual a la de `scripts/realtime-verify.ts` *(Tanda A, HF-1)*.
- [ ] «Llegó» desde el drawer en Individual y Consultorio (turno de hoy) con «Deshacer»; en Consultorio no hay «Llamar» *(Tanda A, HF-2c)*.
- [ ] Clínica: «Llegó» → el profesional ve el aviso en < 2 s; «Llamar» desde `/sala` mueve la card sin recargar en la otra pestaña *(SV)*.
- [ ] Network Offline 30 s → «Sin conexión en vivo · se actualiza cada 60 s» y vuelve a «En vivo»; con `REALTIME_DRIVER=off`, nada de indicador ni toasts *(SV)*.

### Operación y prod
- [ ] prod · Un Preview no migra (`skip migrate (VERCEL_ENV=preview)`) y Production sí *(Ronda 11 · A0)*.
- [ ] Los seeds abortan contra una base que no es local («es solo LOCAL») *(Ronda 11 · A0)*.
- [ ] `MAINTENANCE_MODE=on` → `/mantenimiento` con 503, `/api/*` 503, `/api/health` 200 con `maintenance: true`, el webhook de MP sigue *(BO)*.
- [ ] Crons sin `CRON_SECRET` → 401 (503 en Production); con el secreto, una sola vez por etapa *(BO)*.
- [ ] prod · `curl -I` → `Strict-Transport-Security`; a un Preview no *(A3b-S-obs)*.

### Cubierto por E2E (no hace falta repetirlo a mano salvo una pasada visual)
- «Llegó» de Recepción y WhatsApp manual con el celular normalizado (`recepcion.spec.ts`) ·
  cobro manual con medio (`cobro.spec.ts`) · alta de paciente (`pacientes.spec.ts`) · plan con sus turnos
  (`plan.spec.ts`) · portal con el turno de mañana (`portal.spec.ts`) · turnero de 5 días sin cobro (`turnero.spec.ts`)
  · tickets, legales, inactividad y marca de PV (`tickets`, `legal`, `idle`, `brand.spec.ts`) · fichas: alta a 390, edición en 24 h, enmienda, anulación, PDF/Word, respaldo, importar .docx y compartir
  (`fichas*.spec.ts`, `ficha-*.spec.ts`) · turnero con seña y REQUIRED, link de pago y «Mi Mercado Pago»
  (`turnero-cobro`, `payment-link`, `mp-connect`) · matriz por plan (`plans-matrix.spec.ts`) · TV, WhatsApp y
  suscripción (§3).

---

## §3 · Vigente por tanda (T3 a T7, PV, CF, CF2, CF3, CF4, CF5a, CF5b, CF5c y MB2)

## T3 · Agenda, Secretaria, cobros y módulos (19-oct-2026)

> T3a..T3e (`fd5e6af`..`d25c5a7`) + fixers de T3-Z. **Con migración M12** (`agenda_secretaria_config`, solo en local:
> probar contra el Docker local o un preview con M12). Plan §23.13; hallazgos en [AUDIT «Ronda T3»](AUDIT.md). **🔴 P0** =
> plata o permisos: no se pasa a prod con uno en ❌. Fechas con `TZ=UTC`. Usuarios: Titular, Admin (sin agenda),
> Secretaria (con y sin «Configuración»), Facturación, Profesional (con y sin «Configuración»).

### 🔴 P0 · Cobros (C-AS2)
- [ ] 🔴 P0 **Secretaria** en `/sala` → «Cobrar» → «Registrar cobro»: elige **Efectivo** → «Marcar pagado · $ …» (el copago entero). La fila queda «Pagado · Efectivo»; en Facturación figura con medio y quién cobró.
- [ ] 🔴 P0 **Secretaria** desde la **ficha** del paciente → pestaña «Facturación» → cobra un turno en efectivo. Lo mismo desde el drawer del turno («Cobrar» → «Pagado · Efectivo · Deshacer cobro»).
- [ ] 🔴 P0 Sin elegir medio el botón no cobra («Elegí cómo pagó.»). Re-marcar con otro medio cambia solo el medio; «Deshacer cobro» pide confirmación y deja el turno por cobrar sin medio.
- [ ] 🔴 P0 **Profesional** cobra sus turnos; en el turno de **otro** profesional no ve «Cobrar» (y el server lo rechaza).
- [ ] 🔴 P0 La **Secretaria no confirma** el pago de obra social (solo Titular, Admin o Facturación).
- [ ] 🔴 P0 Un turno pagado por **Mercado Pago** no se desmarca ni se le cambia el medio: «Este turno se pagó por Mercado Pago: el cobro no se cambia a mano.»
- [ ] **Admin** y **Facturación** cobran desde `/sala` y Facturación igual que la Secretaria.
- [ ] 🔴 P0 El modal «Registrar cobro» dice **a quién se imputa** en los tres lugares (drawer de la agenda, `/sala` y Facturación de la ficha): «Se imputa a {Profesional}» con el nombre (nunca un email), también con un solo profesional; la descripción ya no repite el profesional (T3-Y).

### 🔴 P0 · Permisos (C-AS1)
- [ ] 🔴 P0 **Admin cambia el plan** desde Suscripción: pide el código de 2FA (step-up) y ve la facturación de la suscripción. Si el Titular le saca «Planes y pagos», deja de verla.
- [ ] 🔴 P0 **Secretaria con «Configuración»** maneja servicios, obras sociales, horarios, sedes, salas y topes, pero **no ve** el switch del turnero (del consultorio ni de profesionales), Directorio, «quién ve la HC», datos del consultorio, Usuarios, diagnósticos propios ni «Terminar acceso» de soporte. Lo mismo Facturación con «Configuración».
- [ ] 🔴 P0 **Profesional con «Configuración»** sí ve y usa todo lo delicado.
- [ ] 🔴 P0 **Secretaria** edita teléfono, email, DNI y cobertura del paciente («Editar datos»); **no** ve ni manda notas ni diagnóstico. Facturación no edita datos.
- [ ] 🔴 P0 Secretaria **carga, cambia y vacía** el email de cualquier ficha (con o sin portal vinculado) desde «Editar datos»: se guarda en minúsculas (T3-Y revierte el bloqueo de T3-Z A1, decisión de Martin 19-oct).
- [ ] 🔴 P0 Facturación no aprueba ni rechaza pedidos del portal (no ve los botones).
- [ ] 🔴 P0 Export CSV de pacientes como **Facturación**: sin email ni teléfono; como Secretaria, con contactos (fix T3-Z M1).
- [ ] Secretaria da de alta un paciente en `/pacientes` con «Profesional a cargo» obligatorio.
- [ ] Titular → Configuración → Accesos de soporte → «Terminar acceso» (con confirmación): la fila dice «Lo terminó el consultorio» y el superadmin cae en su próxima acción.

### 🔴 P0 · Módulos desde Plataforma
- [ ] 🔴 P0 Plataforma → consultorio → Suscripción → «Módulos»: deshabilitar a mano un módulo (por ejemplo, Planes) pide 2FA; el consultorio ve el muro «Módulo no habilitado» y el ítem desaparece del menú (recargar). El núcleo tiene candado. Sacar Planes ofrece sacar Sesiones y Plantillas juntos.
- [ ] Habilitar a mano un módulo que el plan no trae: aparece. La fila «Precio» muestra «a medida» con link a Facturación.

### Tope de turnos por intervalo (C-AS3)
- [ ] 🔴 P0 Configuración: «Máximo de turnos por profesional: **2 cada 15** min». En el modal: el **2.º** turno a las 10:00 muestra el aviso «Ya hay 1 turno de {Profesional} a las 10:00» sin pedir confirmación; el **3.º** pide «Cargar como sobreturno» y queda con el chip «Sobreturno».
- [ ] Profesional con «Sin tope» y con tope propio: manda el suyo sobre el del consultorio.
- [ ] Turnero: con el tope lleno ese horario **no se ofrece**. Paso del turnero: servicio de 30' ofrece cada 30, de 50' cada 60.
- [ ] Lote/serie: «{n} fechas llegan al tope» + «Agendar igual esas fechas». Drawer, Turnos y plan-card avisan y permiten sobreturno.

### Agenda en 15'
- [ ] Configuración → granularidad **15**: Día y Semana muestran filas de 15' (Semana legible, con el conteo en la celda). Un usuario que nunca tocó el zoom ve la grilla del consultorio; el que eligió zoom conserva el suyo.
- [ ] Duraciones de servicios de 15 en 15 (servicios, editor por profesional y onboarding); uno viejo de 50 se ve «50 min (actual)».

### Filtro por obra social
- [ ] Agenda `?os=` → **OSDE**: solo turnos de pacientes con OSDE vigente; «Particular» incluye sin cobertura y texto libre sin vincular. Como profesional sin acceso a la cobertura de algunos turnos: «{n} turnos no se muestran con este filtro…».
- [ ] `/pacientes` filtra por la obra social **vigente** (no por una cobertura vieja).

### Ocupación
- [ ] Agenda → «Más opciones» → **Ocupación**: «Lo que pasó» (4/8/12 semanas) y «Lo que viene» (1/2/4) con número en cada celda y «x de tope». Secretaria/Titular ven todos; un profesional, solo lo suyo.
- [ ] A **390**: lista por día, sin scroll horizontal, targets de 44. A **1366×768**: la tabla entra sin scroll horizontal.
- [ ] Un turno a las 23:30 AR cae en su día y hora AR (probar con `TZ=UTC`).

## T4 · Fichas clínicas (19-oct-2026)

> T3-Y (`59b6181`) + T4a..T4e + fixers ZF1..ZF5 de T4-Z (`5d07636`..`a2d1dcd`). **Con migración M14** (`fichas_clinicas`,
> solo en local: probar contra el Docker local). `TZ=UTC npm run dev`, a **390**, **1024×768** y **1366×768**. Plan §24.12
> (Anexo C) + revisores de T4-Z; hallazgos en [AUDIT «Ronda T4»](AUDIT.md). **🔴 P0** = PHI o portal: no se pasa a prod
> con uno en ❌. Usuarios: Titular que atiende, Profesional, Secretaria, un paciente con portal y otro sin portal ni email.
> Sin Storage local, el PDF compartido queda como `stub:` y el portal lo re-renderiza desde la foto.

### 🔴 P0 · PHI y portal
- [ ] 🔴 P0 **Compartir sin portal** (paciente sin cuenta): el diálogo no promete mail ni portal; tras compartir dice «Listo: la ficha quedó compartida. El paciente todavía no tiene portal.» y ofrece «Invitar al portal». **Sin email** cargado: no aparece la casilla de aviso y se ve el aviso de falta de email antes de confirmar.
- [ ] 🔴 P0 **Compartir con portal:** el diálogo muestra el email de la cuenta **enmascarado** (`j***@gmail.com`), nunca completo (M-3 ★). El paciente lo ve en «Documentos». El mail dice solo «Tenés un documento nuevo de {Consultorio} en tu portal»: sin título, tipo ni texto de la ficha.
- [ ] 🔴 P0 Editar la ficha compartida → chip «Compartida · desactualizada» → «Compartir la versión actual» → el portal muestra la nueva. «Dejar de compartir» → desaparece del portal.
- [ ] 🔴 P0 **Anular** una ficha compartida (el diálogo avisa «…al anularla, deja de verla en su portal») → desaparece del portal. **Anular una enmienda** de una ficha compartida → el diálogo avisa «Esta enmienda va en el documento compartido con el paciente: al anularla, deja de verlo en su portal…» y el documento de la raíz desaparece del portal (M-1 ★); volver a compartir la raíz lo muestra sin la enmienda anulada.
- [ ] 🔴 P0 **Portal a 390** (QA 14): lista, vista y descarga del PDF; el id de un documento de **otro** paciente (o revocado) da 404. Forzar errores de descarga: 429 (bajar muchos seguidos), 503 y 500 vuelven a la página con un aviso claro (`role="alert"`), nunca una página en blanco.
- [ ] 🔴 P0 La Secretaria, Facturación, un Admin que no atiende y el soporte **no** ven la HC ni «Compartir con el paciente» ni las descargas (las rutas dan 403/404).
- [ ] 🔴 P0 En DevTools → Network, importando Word: **ningún** request lleva el .docx (QA 8).

### Historia clínica y composer
- [ ] **QA 1.** Un profesional abre un paciente: «Historia clínica» es la primera pestaña y está activa (`?tab=hc` también). **A 1024×768 y 1366×768** el composer compacto (editor de 4 filas que crece hasta 10; tipo, turno y fecha en una fila; «Agregar título y diagnósticos» plegado) y la **primera tarjeta** entran sin scroll. A 390 la barra «Nueva ficha» queda a mano y muestra el turno de hoy.
- [ ] **QA 2.** Slow 4G: escribir antes de que cargue el editor y no perder nada. Atajos, «Insertar estructura» + Ctrl+Z (un solo paso), pegar desde Word (colores, tabla, link): solo queda el formato permitido. «Sin formato» vuelve al textarea.
- [ ] **QA 3.** Ir a Resumen y a Agenda y volver: el borrador sigue (punto en la pestaña). Recargar: el navegador avisa. Descartar pide confirmación.
- [ ] **QA 4.** Turno de las **23:30 AR** preseleccionado (con `TZ=UTC`); «Sin turno»; la fecha sigue al turno. Guardar: fecha AR, títulos, diagnósticos y «Lic. … · MN …».
- [ ] **QA 5.** Diagnósticos: favoritos primero; crear uno propio inline; atribución «CIE-11 © OMS · CC BY-ND 3.0 IGO» visible; cambiar el principal; casilla «Usar como diagnóstico activo del paciente» destildada y, tildada, el Resumen se actualiza. Sin catálogo cargado: «El catálogo CIE-11 todavía no está cargado» y funcionan propios, kine y texto libre.
- [ ] La **hora del hero** del perfil sale en 24 h (sin «p. m.») y la consola no muestra errores de hidratación (#425/#422).

### PDF, Word y respaldo
- [ ] **QA 6.** PDF: membrete, logo, firma del **autor**, código de verificación, URI CIE-11 junto al código y `≤ → ñ` bien. Word abre en Word y en LibreOffice con las **fechas** correctas. HC completa en PDF; si es demasiado pesada: «Usá «Imprimir historia clínica»».
- [ ] **QA 9.** Carpeta de respaldo en Chrome: elegir (con la casilla «Esta computadora la uso solo yo»), guardar, editar (sobrescribe), anular. **Cerrar y reabrir el navegador**: el permiso se vuelve a pedir dentro de «Guardar en la carpeta» y guarda. Sin carpeta elegida, «Guardar» descarga. Safari y Firefox: descarga común.

### Importar Word, entradas y Configuración
- [ ] **QA 8.** Importar 3 .docx (uno de > 20.000 caracteres → «Dividir en N fichas»; uno con imágenes → aviso; uno con fecha por `lastModified`). Hay que tildar «Revisé las fechas» para importar; quedan con «Carga tardía» / «Importada» y la fecha correcta en `TZ=UTC`.
- [ ] **QA 10.** El drawer de la agenda, el toast «Atendido» y Seguimiento abren el mismo formulario de ficha.
- [ ] **QA 11.** Configuración: radio «¿Quién ve la historia clínica…?» con el copy nuevo y confirmación al ampliar a «Todos»; error y «Guardando…» dentro de la tarjeta. Logo del consultorio (General, solo con lo delicado). «Mis fichas» visible para un profesional sin delegaciones: honorífico, matrícula, firma, carpeta, diagnósticos propios (renombrar/archivar). Botones de 44 a 390.

### Archivos y accesibilidad
- [ ] **QA 12.** Archivos: uno de **20 MB** con barra de progreso y «Archivo subido»; cancelar a mitad no deja nada; un **.exe renombrado a .pdf** se rechaza («El contenido del archivo no coincide con su tipo…»). Error de la lista ≠ lista vacía («No pudimos cargar los archivos» + «Reintentar»).
- [ ] **QA 13.** Solo teclado + VoiceOver/NVDA: toolbar (Alt+F10, roving), combobox de diagnósticos (opción activa visible, live region), chips («Quitar: …», «Favorito: …»), menú «⋯» (el foco vuelve al botón), contador de caracteres («Te pasaste por {n} caracteres»); `prefers-reduced-motion`.

## T5 · Cobros online con Mercado Pago (22-oct-2026)

> T4-Y (`6f56c03`) + T5a..T5f + TP-ZF de T5-Z (`a31337c`..`92c600c`). **Con migración M18** (`turnero_cobros_mp`, solo en
> local: probar contra el Docker local). **Siempre con `npm run dev:mpfake`** (MP falso, `TZ=UTC`, nunca lee `.env*`;
> panel del simulador en `/api/mp/fake/panel`, linkeado desde Plataforma → Sistema), **nunca** `npm run dev` pelado (toma
> Supabase de `.env`, que puede ser prod: AUDIT `tp3j dev-pelado-supabase-env`). A **390**, **1024×768** y **1366×768**.
> Plan §25.14 (Anexo C) + revisores de T5-Z; hallazgos en [AUDIT «Ronda T5»](AUDIT.md). `dev:mpfake` entra con el actor
> demo: los puntos multi-rol (2, 10, 13) se cubren en el E2E con el GoTrue falso; a mano, con un login real local si lo
> tenés. **🔴 P0** = plata o secretos: no se pasa a prod con uno en ❌.

### 🔴 P0 · Plata
- [ ] 🔴 P0 **QA 1.** El profesional conecta la cuenta fake desde «Mi Mercado Pago» (Configuración o menú de cuenta) →
  «Conectada» + badge «Simulador local» → prende «Permitir que la Secretaría y los administradores generen links de pago
  a mi cuenta».
- [ ] 🔴 P0 **QA 2.** El Titular prende «Cobros online» en REQUIRED + valor del turno (pide confirmación al pasar a
  REQUIRED). La Secretaría con «Configuración» no ve la pestaña, ni con `?tab=cobros-online`.
- [ ] 🔴 P0 **QA 3.** Turnero → simulador → «Simular pago aprobado» → «¡Turno confirmado!» + comprobante. «Pagado MP» en
  Día, Semana, Lista y Por profesional **sin cambio de fondo**. El comprobante del drawer tiene la fecha AR. Otra pestaña
  con la agenda se actualiza sola.
- [ ] 🔴 P0 **QA 4.** REQUIRED rechazado → `/failed`. El hold muestra «Pendiente de pago». Aprobar una preferencia vencida →
  aviso «reserva vencida».
- [ ] 🔴 P0 **QA 5.** OPTIONAL con seña del 30 %: dos opciones sin preselección y la seña en el resumen → «Pagar ahora» →
  aprobado → «Seña pagada / Por cobrar». En /sala la Secretaría cobra el resto en efectivo. **Ingresos = seña + resto.**
  Facturación sin doble conteo.
- [ ] 🔴 P0 **Cobro a mano anula lo vivo (T5-Z M2/M3).** OPTIONAL «Pagar ahora» sin pagar → la Secretaría marca «Pagado» en
  el drawer → el checkout del turnero ya no deja pagar. Cancelar (o «Ausente») un turno con link activo → `/pagar` dice
  «ya no está disponible».
- [ ] 🔴 P0 **Seña reintegrada después del cobro a mano (T5-Z M1):** seña aprobada → cobrar el resto en efectivo →
  «Simular reintegro» de la seña → Ingresos sigue en seña − reintegro + resto (no suma el copago entero). Facturación del
  paciente todavía muestra percibido de más en este caso (pendiente, AUDIT).
- [ ] 🔴 P0 **QA 8.** Link desde el drawer por lo que falta → pago → «Pagado por Mercado Pago», sin «Deshacer» ni
  «Cobrar».
- [ ] 🔴 P0 Simulador «Simular con otro monto» → el cobro **no** pasa a PAID y llega el aviso «Pago con monto distinto».
  Reenviar el mismo pago (panel) → nada cambia (replay).

### Links de pago y `/pagar`
- [ ] **QA 7.** Link desde la ficha, sin turno → WhatsApp, email (sin concepto ni datos clínicos) y Copiar → ventana
  privada a **390** → `/pagar` sin datos del paciente (ver el HTML: el nombre no aparece) → aprobado → «¡Pago recibido!»
  → Facturación y /cobros.
- [ ] **QA 12.** Desconectar la cuenta → los links activos quedan anulados → `/pagar` dice «ya no está disponible».
- [ ] `/cobros`: filtros en la URL (tipo, estado, período, profesional), tabla desde 768 y cards a 390; copiar, reenviar,
  anular y comprobante. Con `MP_CONNECT_MODE=off` (lo cubre `tp3g-cobros`; a mano, en prod después del deploy con `off`) `/cobros` redirige
  y no aparece en el nav, ni «Mi Mercado Pago» ni «Cobros online».

### Reintegros, cuentas y avisos
- [ ] **QA 6.** OPTIONAL «Reservar y pagar en el consultorio» → «¡Turno reservado!». «Pagar ahora» rechazado → «tu turno
  quedó reservado».
- [ ] **QA 9.** «Simular reintegro» → «Reintegrado por Mercado Pago». Cancelar un turno con seña → la confirmación (drawer,
  Turnos y candado) muestra el aviso de reintegro.
- [ ] 🔴 P0 **QA 10.** El Titular conecta la cuenta del consultorio con 2FA (app y email) → el Admin ve el estado sin
  botones → «Usar la cuenta del consultorio» → un profesional sin cuenta cobra con la del consultorio.
- [ ] **QA 11.** «Forzar reconexión» (panel del simulador) → campana «Reconectá tu Mercado Pago» y estado del panel → el
  turnero de ese profesional reserva sin cobro.
- [ ] **QA 13.** Un profesional sin delegaciones ve «Mi Mercado Pago» y nada de «Cobros online».
- [ ] **Particular en $ 0 (T5-Z A1):** con el copago de Particular en $ 0, Configuración → «Cobros online» avisa; el turnero
  cotiza el precio del servicio pero el resultado avisa que no se cobró online (decisión pendiente, AUDIT).

### Accesibilidad y guardas
- [ ] **QA 14.** Teclado + lector de pantalla: radios del turnero, foco del drawer del link, regiones en vivo de `/pagar`
  («procesando» → «pagado»); `prefers-reduced-motion`.
- [ ] 🔴 P0 **QA 15.** `next build && next start` con `MP_CONNECT_MODE=fake` y `VERCEL_ENV=production` → el boot falla. Sin
  fake → `/api/mp/fake/*` da 404. (En una copia **sin** `.env*`: regla de FC-4i.)

### T4-Y · aviso al paciente de una ficha anulada
- [ ] 🔴 P0 Anular una ficha compartida (y, aparte, una **enmienda** de una ficha compartida) con el paciente con portal
  vinculado → el documento se revoca (desaparece de «Documentos») y en Mailpit llega «{Consultorio} actualizó un documento
  de tu portal»: «…ya no está disponible porque fue modificado. Si lo necesitás, pedíselo nuevamente al consultorio.»
  **Sin** título, fecha ni motivo de anulación. Pasado el tope de 3 avisos por hora por paciente (compartido con
  compartir) se anula igual, sin mail.


## T7 · Pantalla de la sala de espera (TV) (22-oct-2026)

> TV-1a..TV-I + TV-E (`cf2ea06`) + ZF3. **Con migración M17** (`reception_displays`, solo en local). `npm run dev:local`
> en un consultorio **Clínica o Libre** (o con «Sala de espera» habilitada a mano desde Plataforma). La TV va en **otro
> navegador o una ventana privada** (la cookie `kine_tv` vive en `/tv`). Con el driver `local` la TV se actualiza por
> polling de 15 s. Lo automatizado: `tests/e2e/tv.spec.ts` (vincular, llamar con nombre corto, sin apellido,
> desvincular, CSP y manifest) y QA-M (`/tv` por plan). **🔴 P0** = PHI en pantalla o una TV que muestra otro consultorio.

### Vincular
- [ ] `/sala` → **«Pantallas»** (en Tablero y en Lista y panel / Flujo) solo para Titular, Admin y Secretaría
  (`agenda.operateAll`, `components/sala/displays/displays-button.tsx:12`); un Profesional no lo ve.
- [ ] Drawer «Pantallas» → «Agregar pantalla»: Nombre (placeholder «TV de la recepción»), sede («Todas las sedes»),
  «Cómo se llama al paciente» («Nombre y apellido abreviado» · Ej.: «María G.» / «Hora del turno» · Ej.: «Turno de las
  10:30». No se ve ningún nombre.), tema Oscuro, «Link de YouTube» (opcional), «Disposición», «Durante el llamado»,
  «Arrancar sin sonido» y el aviso «Los derechos de exhibición del video son del consultorio (SADAIC / AADI-CAPIF si
  hay música).» (`components/sala/displays/display-form.tsx:34-64`). Cerrar con cambios → «¿Descartar los cambios?».
- [ ] «Agregar y generar código» → tarjeta «En la TV, abrí esta dirección en el navegador:» + «Cargá este código:»
  (`ABCD-EFGH`) + «Lo mostramos una sola vez: si cerrás, vas a tener que generar otro.»; «Copiar» → «Código copiado.»
  (`components/sala/displays/pairing-code-card.tsx:21-29`). Chip «Esperando el código».
- [ ] En la TV: `/tv` → «Vinculá esta pantalla» → código → «Vincular» → «Te damos la bienvenida.»
  (`components/tv/tv-screen.tsx:328`). El chip del drawer pasa a «En línea».
- [ ] 🔴 P0 **Un solo uso:** el mismo código en otra ventana, uno mal tipeado o uno de hace más de 10 min → «El código no
  es válido o venció. Pedí uno nuevo en Sala de espera → Pantallas.» (`lib/reception-displays-types.ts:52`). En el
  drawer, el vencido dice «El código venció. Generá uno nuevo.» con «Generar uno nuevo».
- [ ] Muchos intentos seguidos desde la TV → se frena (10 cada 10 min por IP) con el mismo mensaje.
- [ ] Tope: la 11.ª pantalla viva o un nombre repetido → error en el drawer.

### Lo que muestra (feed)
- [ ] 🔴 P0 **Sin PHI:** marcar «Llegó» en la agenda → aparece en «Próximos» con el **nombre corto** («María G.»);
  nunca el apellido completo, DNI, teléfono, servicio ni notas. DevTools → Network en la TV: el feed no trae
  `lastName`, ids ni el servicio (`tv.spec.ts` lo afirma sobre el body). Con «Hora del turno»: «Turno de las 10:30».
- [ ] «Llamar» desde `/sala` → región «Llamado» con el nombre en grande (no se corta: se achica) y el destino: «Pasá al
  consultorio 2.» / «Pasá a {sala}.» / «Te espera {profesional}.» / «Acercate a recepción.»
  (`components/tv/tv-screen.tsx:70-77`); suena el chime si el sonido está activo.
- [ ] El llamado queda hasta 10 min y pasa a recientes (3 de la última hora). Sin nadie: «Nadie más esperando.» y
  «Todavía no hubo llamados.» (`:361`, `:383`). Contador «N esperando».
- [ ] Una TV con sede elegida muestra solo esa sede (la principal incluye los turnos sin sede).

### Video y sonido
- [ ] Link de YouTube: video, lista, vivo (`/live/…`) y vivo del canal (`channel/UC…/live`) se aceptan con vista previa
  silenciada. «Ese link no es de YouTube. Pegá un link de youtube.com o youtu.be.», «No reconocemos ese link de
  YouTube…» y, con `@handle/live`, «Pegá el link del video en vivo (youtube.com/live/…) o del canal
  (youtube.com/channel/UC…)» (`lib/youtube.ts:34-38`).
- [ ] «Video al costado» (SIDE): recuadro + «Próximos». «Video grande cuando no hay llamados» (HERO_IDLE): el video
  ocupa el centro y un llamado lo interrumpe ~15 s.
- [ ] «Durante el llamado»: **bajar el volumen** (DUCK, 12 s desde el último llamado), **ocultar el video** (oculta solo
  el recuadro) o **seguir igual** (`display-form.tsx:54`).
- [ ] Con sonido: overlay «Tocá OK para activar el sonido»; con «Arrancar sin sonido», arranca mudo hasta el toque.
- [ ] Un video que falla (privado o borrado) → el recuadro se oculta y reintenta cada 5 min (cada 2 si es un vivo);
  la sala sigue.

### Kiosco, accesibilidad y bloqueos
- [ ] Cursor oculto a los 3 s sin mover el mouse; la pantalla no se apaga (wake lock, se re-pide al volver a la
  pestaña). Recarga sola a las 04:00 AR (opcional: largo de probar).
- [ ] `prefers-reduced-motion`: el llamado aparece sin animación y se lee completo (`components/tv/tv.module.css`).
- [ ] Indicador del pie «En vivo» / «Reconectando…»; sin red, la TV no queda en blanco (`error.tsx` recarga a los 30 s).
- [ ] 🔴 P0 **Desvincular:** drawer → «Desvincular» → «La pantalla deja de mostrar la sala. Para volver a usarla hay que
  vincularla de nuevo.» → toast ««{nombre}» quedó desvinculada.» → en ≤ 15 s la TV vuelve a «Vinculá esta pantalla»
  con «Esta pantalla se desvinculó desde Sala de espera. Para volver a usarla, generá un código nuevo.»
  (`components/sala/displays/displays-drawer.tsx:50`, `:71`; `components/tv/tv-pair-screen.tsx:32`; E2E).
- [ ] 🔴 P0 Consultorio suspendido o sin Sala de espera (revoke de Plataforma o bajar de plan) → «Pantalla en pausa» ·
  «La sala de espera de este consultorio no está disponible en este momento. Cuando vuelva a estarlo, la pantalla se
  reconecta sola.» (`components/tv/tv-pair-screen.tsx:33-34`, `:141`); al volver, se reconecta sin código.
- [ ] Consola de la TV sin violaciones de CSP (enforced solo en `/tv`); `/tv` no indexable.
- [ ] prod · Spike en una TV real (Smart TV, Chromecast / Fire TV o Chrome `--kiosk`) a 1080p: legible a 3 m.

## T6 · WhatsApp del consultorio (22-oct-2026)

> WA-P1..WA-U6 + WA-E (`2c040b1`) + ZF2/ZF3. **Con migración M15** (`whatsapp_messaging`, solo en local). **Todo con
> `npm run dev:wafake`** (= `dev:local`, `WHATSAPP_MODE=fake`): Meta falso, panel en `/api/whatsapp/fake/panel`
> («Responder como el paciente», plantillas, calidad). En prod queda `off` hasta que Meta apruebe. Lo automatizado:
> `tests/e2e/whatsapp.spec.ts` (conectar, consentimiento en el alta, turno agendado → «Leído», recordatorio →
> «Confirmó», «No puedo ir» → campana, BAJA, compartir ficha, turnero a 390, desconectar). **🔴 P0** = mandar algo sin
> consentimiento o con datos de salud.

### Conectar y plantillas
- [ ] Configuración → **WhatsApp** (Titular o quien tiene lo delicado; Secretaría no la ve,
  `components/configuracion/controls.tsx:136`): «Simulador local: la ventana es un Meta falso y no se conecta ningún
  número real.» → «Conectar» (pide el código de la 2FA) → ventana «Simulador de Meta (solo desarrollo)» → «Conectar
  número de prueba» → «Conectado». Si el navegador bloquea la ventana: «Abrir el simulador de Meta»
  (`components/configuracion/panels/whatsapp-panel.tsx:84-93`).
- [ ] Solo el Titular conecta o desconecta: el resto lee «Solo el titular de la cuenta conecta o desconecta el WhatsApp
  del consultorio.».
- [ ] Plantillas: 5, de «En revisión de Meta» a «Aprobada» en segundos (recargar). Rechazar una desde el panel →
  «Rechazada» y sus envíos no salen («La plantilla todavía no está aprobada por Meta.», `lib/whatsapp/copy.ts:81`).
- [ ] Checklist «Cargá un medio de pago en Meta: cada aviso entregado tiene un costo que cobra Meta, no nosotros.»
  (`lib/whatsapp/copy.ts:143`). «Mensaje de prueba» llega al panel.

### Consentimiento
- [ ] 🔴 P0 Alta de paciente con celular: la casilla «El paciente acepta recibir avisos de sus turnos por WhatsApp»
  (`lib/whatsapp/copy.ts:144`) arranca **destildada**; sin tildarla, no sale ningún aviso («El paciente todavía no
  aceptó recibir avisos por WhatsApp.»). Tildada → consentimiento anclado a ese número (E2E).
- [ ] Cambiar el celular de un paciente con consentimiento → «El celular cambió desde que el paciente aceptó: hay que
  volver a pedirle el consentimiento.» (`:80`). Un fijo → «El teléfono cargado no es un celular válido.» (`:79`).
- [ ] Turnero a **390**: casilla «Quiero recibir avisos de mis turnos por WhatsApp» destildada, con el texto «Vas a
  recibir por WhatsApp avisos de tus turnos (cuando se agendan, se reprograman y el día anterior) desde el número del
  consultorio. Los mensajes no incluyen datos de salud. Podés darte de baja cuando quieras respondiendo BAJA.»
  (`components/booking/wizard/data-step.tsx:32-33`); tildada, el resultado dice «Te vamos a avisar por WhatsApp.»
  (`components/booking/booking-result.tsx:40`). Sin scroll horizontal (E2E).
- [ ] El turnero **no revierte** una BAJA ni re-ancla el consentimiento de otro paciente con el mismo número (ZF2).
- [ ] Portal → card «Avisos por WhatsApp» con la cuenta activa (aunque los avisos automáticos estén apagados): «Quiero
  recibir avisos de mis turnos por WhatsApp» → «Listo: te vamos a avisar por WhatsApp.»; darse de baja → «Dejás de
  recibir avisos…» → «Listo: no te vamos a mandar más avisos por WhatsApp.»
  (`components/portal/whatsapp-consent-card.tsx:35-50`).

### Avisos y respuestas
- [ ] Turno de mañana con un paciente con consentimiento → sale solo «Turno agendado»; el drawer → región «WhatsApp» →
  «Historial de WhatsApp» llega a «Entregado» y «Leído» (E2E). Moverlo → «Turno reprogramado».
- [ ] Recordatorio de las 18:00 AR (con `CRON_SECRET` en `.env.local`):
  `curl -H "Authorization: Bearer $CRON_SECRET" localhost:3000/api/cron/whatsapp` → «Recordatorio» de los turnos de
  mañana con origen «Programado»; correrlo otra vez no duplica (`app/api/cron/whatsapp/route.ts`).
- [ ] «Enviar recordatorio por WhatsApp» a mano → sale «Enviado a mano»; repetirlo enseguida → «Ya se mandó un
  recordatorio hace poco. Probá de nuevo en unos minutos.»; con menos de 1 h para el turno no sale («Faltaba menos de
  una hora para el turno.») (`lib/whatsapp/copy.ts:91`, `:137-138`).
- [ ] Panel → «Confirmo» → badge «Confirmó» en la agenda (lector: «El paciente confirmó el turno por WhatsApp»), sin
  sonido (E2E).
- [ ] Panel → «No puedo ir» → badge «Pidió cancelar» y campana «{Nombre Apellido} avisó que no puede ir»
  (`lib/whatsapp/reply-internal.ts:272-273`); el turno **sigue agendado** (no se cancela solo, E2E). «Descartar
  aviso» lo saca. Responder a un horario viejo → «El paciente respondió a un horario anterior.».
- [ ] 🔴 P0 Panel → **BAJA** → «Editar paciente» dice «Se dio de baja por WhatsApp el dd/mm» (E2E); los mensajes en cola
  a ese número se cancelan y ningún aviso nuevo sale («El paciente pidió no recibir avisos por WhatsApp.»). Una madre
  con dos hijos pacientes con el mismo número: la BAJA corta a los dos, solo en este consultorio.
- [ ] **ALTA** → vuelve el consentimiento solo a quienes estaban en BAJA con ese número; un número sin consentimiento
  previo no queda habilitado por escribir ALTA.
- [ ] Mensaje libre del paciente → respuesta automática («Respuesta automática»). Ningún mensaje lleva datos de salud;
  el pie dice «Respondé BAJA para no recibir más avisos.» (`lib/whatsapp/templates.ts:17`).

### Compartir ficha, Plataforma y apagado
- [ ] Ficha → «Compartir con el paciente» → «Enviar también por WhatsApp» → «Compartir» queda deshabilitado hasta
  tildar «El paciente pidió recibirlo por WhatsApp»; el resultado muestra la línea de WhatsApp (enviado o en cola) y en
  el panel sale el documento (E2E).
- [ ] «Desconectar WhatsApp» → «¿Desconectar el WhatsApp del consultorio?» con «Se dejan de mandar avisos y se cancelan
  los mensajes en cola. El número sigue registrado en Meta y lo podés volver a conectar.» → vuelve a «Conectá…» (E2E).
- [ ] Panel → «Mandar aviso de calidad» → la calidad se actualiza en Configuración → WhatsApp. Si Meta quita la cuenta
  (`PARTNER_REMOVED`, lo cubre la integración de WA-S3) → «Hay que volver a conectar» con «Volver a conectar».
- [ ] Plataforma → WhatsApp: modo, variables presentes (nunca el valor), cuentas, plantillas y mensajes de 7 días por
  consultorio, **sin teléfonos**.
- [ ] 🔴 P0 **Modo `off`** (prod hoy; en local, `WHATSAPP_MODE` sin setear): sin pestaña WhatsApp, sin casilla
  en el paciente, el turnero ni el portal, sin región WhatsApp en el drawer y el cron responde `skipped: "off"` sin
  tocar la base (`lib/whatsapp/active-internal.ts:29-30`, `components/configuracion/controls.tsx:136`).

## T6 · Suscripción con Mercado Pago (22-oct-2026)

> MPS-K..MPS-4b + MPS-E (`21f3b20`) + ZF1/ZF3. **Con migración M16** (`saas_mp_subscriptions`, solo en local). **Todo con
> `npm run dev:mpfake`** (`SAAS_BILLING_MODE=mp`, MP falso; panel en `/api/mp/fake/panel`). Como Titular (o alguien con
> «Planes y pagos»). `dev:local` deja `SAAS_BILLING_TRANSFER_INFO` vacío: para probar Transferencia, cargala a mano
> antes de arrancar. Copy en `lib/saas-billing-view.ts:356-384`. Lo automatizado: `tests/e2e/subscription.spec.ts`
> (débito, débito aprobado, pagar con MP, baja y deshacer, subida con proporcional). **🔴 P0** = plata.

### Cómo pagás
- [ ] Configuración → Facturación (`?tab=facturacion`): «Suscripción» y «Cómo pagás» con «Débito automático con Mercado
  Pago» («Se debita el 4 de cada mes. Tu tarjeta la cargás en Mercado Pago, no acá.»), «Mercado Pago cada mes» («Te
  avisamos el 4 y pagás hasta el 9.») y, solo con datos para transferir, «Transferencia».
- [ ] 🔴 P0 Sin `SAAS_BILLING_TRANSFER_INFO`, «Transferencia» **no se ofrece** y no hay «Informar pago» (ZF3,
  `lib/saas-billing-view.ts:396-398`). Con la variable: «Transferí a:» con los datos y «Informar pago» con comprobante.
- [ ] Débito bloqueado desde Plataforma → el consultorio no ve la opción de débito.

### Débito automático
- [ ] 🔴 P0 Elegir el débito → «Email de tu cuenta de Mercado Pago» → MP falso → «Autorizar débito (tarjeta de prueba)» →
  vuelve con «Listo: el débito automático quedó activo.» y la banda «Débito activo · m***@… · próximo débito 4/12 por
  $ X»; el email completo **nunca** aparece (E2E).
- [ ] «Cancelar y volver» en el MP falso → banda «Falta autorizar el débito en Mercado Pago» con «Continuar en Mercado
  Pago» y «Cancelar» → «Listo: cancelaste la autorización del débito.» (ZF3,
  `components/configuracion/panels/billing-subscription-section.tsx:218`).
- [ ] 🔴 P0 Panel → «Simular débito aprobado» → el cargo del período queda «Pagado» (E2E). «Simular débito rechazado» →
  «No pudimos debitar $ X. Pagalo antes del 9/12 para no perder el acceso.» (`lib/saas-billing-view.ts:433`);
  «Simular reintento aprobado» lo salda sin cobrar dos veces.
- [ ] «Cambiar tarjeta» y «Dejar de usar el débito»; con el débito en pausa: «El débito está en pausa: este mes no se
  debita nada.»; plan sin precio: «Tu plan todavía no tiene precio: el débito se activa cuando lo carguemos.».

### Pagar con Mercado Pago y día 4
- [ ] 🔴 P0 Cargo «Vencido» → «Pagar con Mercado Pago» → «Simular pago aprobado» → vuelve a Facturación con «Recibimos tu
  pago. Puede tardar unos minutos en verse acá.» → «Pagado» y la suscripción activa (E2E). Rechazado → «Mercado Pago
  no aprobó el pago. Probá de nuevo o elegí otra forma de pago.».
- [ ] 🔴 P0 Día 4 (con `TZ=UTC`): `curl -H "Authorization: Bearer $CRON_SECRET" localhost:3000/api/cron/daily` crea el
  cargo del período con vencimiento el 9; repetirlo no duplica cargos ni mails.

### Cambiar de plan, baja y reactivar
- [ ] 🔴 P0 **Subida:** Plan y uso → «Cambiar de plan» → Consultorio → «Pasás a Consultorio hoy. En el cargo del 4/12 se
  suman $ X por los N días que quedan.» → «Pasar a Consultorio» → «Listo: ahora tenés el plan Consultorio» (E2E,
  `lib/saas-billing-view.ts:499-502`). Los módulos nuevos aparecen al recargar.
- [ ] **Bajada programada:** Clínica → Consultorio → «Tu plan pasa a Consultorio el 4/12. Hasta ese día seguís con
  Clínica y nadie pierde el acceso. Si sumás usuarios antes, la bajada no se aplica y te avisamos.» → toast «Listo: tu
  plan pasa a Consultorio el 4/12» (`:504-508`; `plan-change-drawer.tsx:255-256`). «Anular el cambio de plan» la
  deshace.
- [ ] 🔴 P0 **Baja a fin de período:** «Dar de baja la suscripción» → «¿Dar de baja la suscripción?» («Vas a tener
  acceso completo hasta el 4/12. Después el consultorio queda en solo lectura.» + «El débito se pausa ahora.» si hay
  débito) → banda «Pediste la baja: tenés acceso completo hasta el 4/12…» → «Deshacer baja» → «Listo: deshiciste la
  baja.» (E2E). Con la baja pendiente, cambiar de plan → «Tenés una baja programada: deshacela para cambiar de plan.».
- [ ] 🔴 P0 **Reactivar:** suscripción dada de baja → «Tu suscripción está dada de baja: el consultorio quedó en solo
  lectura.» → «Reactivar suscripción» → «Listo: reactivaste la suscripción.», **sin doble cobro** del período (ZF1).
- [ ] Mails en Mailpit: débito activo, débito rechazado, baja y cambio de plan; sin datos de tarjeta.

### Plataforma
- [ ] Plataforma → consultorio → Facturación → «Suscripción y cobro»: «Cómo paga», «Débito automático» (Permitido /
  Bloqueado / Activo), «Próximo débito», «Última sincronización» y «Consultar en Mercado Pago».
- [ ] «Bloquear débito» / «Permitir débito» con confirmación → toast «Débito automático bloqueado / permitido»
  (`components/plataforma/billing/subscription-mp-card.tsx:194`, `:324-341`).
- [ ] 🔴 P0 «Sumar saldo a favor» y «Sumar cargo extra» con descripción («La ve el consultorio en el detalle de su
  cargo.»): el consultorio lo ve en el detalle del próximo cargo; «Anular cargo» pide la palabra.
- [ ] 🔴 P0 «Re-anclar al 4» → vista previa → «Consultorio re-anclado al 4»; uno que ya cobra el 4: «Ya cobra el 4: no hay
  nada que re-anclar.» (`components/plataforma/billing/ledger-dialogs.tsx:483`, `:537-547`). El re-anclaje no
  reactiva un débito bloqueado (ZF1).
- [ ] «Bajada programada.» → «Anular bajada»; «Baja programada.» → «Deshacer baja» («Baja deshecha»).

## PV · Antes de vender (27-oct-2026)

Plan §27, commits `f9099b1`..`dcec562`, **con migración M19** (`support_tickets`, solo local). Diseño en ARCHITECTURE
ADR-030 / ADR-031; hallazgos en [AUDIT «Ronda PV»](AUDIT.md#ronda-pv). Los E2E `tickets`, `legal`, `idle` y
`brand.spec.ts` cubren el camino feliz: esto es lo que piden ojos. Mails en Mailpit (`localhost:8025`).

### 🔴 P0 · Tickets (`/contacto` → Plataforma «Tickets»)
- [ ] Anónimo: `/contacto`, `?motivo=precio` («Pedinos el precio»), `?motivo=plan-libre`, `?motivo=alta`,
  `?motivo=privacidad` → form de lead → «Volver al inicio» sin el form debajo (sin doble envío). Un `?motivo=cuenta` o
  `?motivo=onboarding` anónimo **no** abre un ticket «Cuenta desactivada» / «Alta en curso»: el origen queda «Web · contacto».
- [ ] Con consultorio usable: `/contacto?motivo=plan` redirige a Configuración → Soporte con el borrador del motivo.
- [ ] Titular de un consultorio **suspendido**, usuario con **cuenta desactivada** y usuario **en alta** (sin
  consultorio): `/contacto` muestra el form con su email (no se puede cambiar) y «Volver»; el ticket sale con la
  identidad de la sesión. Paciente del portal sin membresías → form de lead.
- [ ] Más de 5 tickets por día con el mismo usuario → error de tope; dos envíos simultáneos no pasan el tope.
- [ ] `/plataforma/mensajes` dice «Tickets»: el ticket aparece en **Nuevos** con su **origen** y la tarjeta de contacto;
  un lead del formulario web dice «Identidad: Sin verificar».
- [ ] «Tomar» → **En curso** con tu nombre; otro superadmin que toma el mismo ve que ya está tomado.
- [ ] Nota interna → aparece en la lista; el consultorio **no** la ve en su Soporte ni en su export de auditoría.
- [ ] Responder (también toma) → el consultorio ve la respuesta; «Marcar resuelto» con confirmación → **Resuelto**;
  «Reabrir» → vuelve a **En curso**. Filtro por origen y por etapa; el consultorio sigue viendo Abierta / Cerrada.
- [ ] Con Resend apagado el ticket igual queda creado.

### 🔴 P0 · Legales (casilla «Acepto los Términos y condiciones y la Política de privacidad.»)
- [ ] Alta por email: sin tildar no avanza («Para seguir, aceptá los Términos y la Política de privacidad.»).
- [ ] Alta con Google: la casilla aparece en el paso del onboarding que crea el consultorio.
- [ ] Invitación: activar (cuenta nueva) y aceptar con sesión (cuenta existente sin aceptación) piden la casilla.
- [ ] Alta asistida desde Plataforma: el titular nuevo hace `/reset` → **`/aceptar-terminos`** → `/dashboard`; sin tildar
  vuelve con el error.
- [ ] Gate de la app (LG-G): un usuario sin aceptación (p. ej. entró por «Olvidé mi contraseña» o el reenvío del link)
  que abre `/agenda` cae en `/aceptar-terminos`; tilda → vuelve a `/agenda`; «Cerrar sesión» funciona desde ahí.
- [ ] Cuenta → Seguridad muestra «Aceptaste los Términos y la Política de privacidad».
- [ ] `/terminos` y `/privacidad` a 390 y a 1366; links en el pie de AuthShell, landing, portal, turnero y directorio
  (abren en pestaña nueva desde la casilla). Sin `LEGAL_ENTITY` no aparece ninguna línea «CUIT: …».

### 🔴 P0 · Cierre por inactividad (ingresar con «Mantenerme conectado» **destildado**)
- [ ] **Verificar a ojo en Chrome y Safari que el aviso «¿Seguís ahí?» se VE (opaco, con fondo)**: el E2E lo afirma
  con el reloj falso de Playwright, que no deja terminar el fade de framer (la opacidad no se puede afirmar ahí).
- [ ] 14 min sin tocar nada → «¿Seguís ahí?» con la cuenta regresiva; «Seguir conectado» lo cierra y reinicia.
- [ ] Dejar vencer → «Tu sesión se cerró por inactividad» → `/login?reason=idle` con «Cerramos tu sesión por
  inactividad. Ingresá de nuevo para seguir.» (arriba de los botones sociales); al volver a entrar, vuelve al path.
- [ ] Dos pestañas: usar una mantiene viva la otra; cuando una cierra, la otra también.
- [ ] Cerrar Chrome con «Continuar donde lo dejaste», esperar > 16 min y reabrir → login, **sin** datos de pacientes en
  la pantalla ni en el HTML (también en `/cuenta` y `/plataforma`).
- [ ] Con la sesión vencida, `GET /api/pacientes/export` y `/api/agenda/export` → **401**.
- [ ] Con «Mantenerme conectado» tildado no aparece nunca el aviso. `/tv` y el portal no se cierran.

### Marca «Consultorio Online»
- [ ] Sidebar y MobileBar a 360 px: logo Sello C sin cortes; topbar (a 1366 desborda desde antes: backlog ZB M7).
- [ ] Landing a 1024: cabecera sin partir links ni CTA; login a 1366×768 sin scroll y pie legal sin «·» sueltos.
- [ ] Pestañas: «Agenda · Consultorio Online» (sin marca duplicada). Manifest (`/manifest.webmanifest`, `short_name`
  «Consultorio»), ícono de PWA instalada y `/apple-icon`; vista previa OG al pegar el link en WhatsApp.
- [ ] Mails en Mailpit: remitente «<Consultorio> vía Consultorio Online» y pie sin «kinesiología y osteopatía».
- [ ] 2FA nueva sale como «Consultorio Online»; una ya enrolada sigue con el nombre viejo y sus códigos funcionan.

### `/pacientes` paginado (con más de 50 pacientes)
- [ ] 50 por página, `?page=`, indicador arriba y paginación abajo; el total es de todo el directorio (las pastillas de
  plan salieron en CF2).
- [ ] Orden (próximo turno, última visita) estable entre páginas; filtro de obra social (`?os=`) pagina sobre lo filtrado.
- [ ] Secretaría ve la proyección admin paginada igual; una búsqueda nueva vuelve a la página 1.
- [ ] El export CSV trae **todos**, no solo la página.

### Plata y webhook
- [ ] Montos con centavos solo cuando no son cero ($ 1.500,50; $ 1.500). Proporcional de una subida de plan con centavos.
- [ ] Webhook de MP con body de más de 64 KiB → **413** (`curl -X POST --data-binary @grande.json`); uno normal sigue 200.
- [ ] Débito cancelado desde MP (simulador) → mail «débito cancelado» en Mailpit.


## CF · Feedback del primer cliente (30-oct-2026)

Plan §28, **con migración M20** (`cf_agenda_rules`; en prod antes del push, [RUNBOOK «M20 en prod»](MIGRACIONES-RUNBOOK.md)).
Diseño en ARCHITECTURE ADR-032; hallazgos en [AUDIT «Ronda CF»](AUDIT.md#ronda-cf). **En prod, después del deploy**, con
un consultorio de QA propio (Kine, con dos profesionales y dos servicios cada uno, turnero prendido), nunca creando
turnos en el del cliente. Cada pantalla a **1366×768** y a **390** (Chrome mobile o la PWA). Los E2E `cf-*` cubren el
camino feliz en local.

### 🔴 P0 · Un profesional no atiende servicios distintos a la vez
- [ ] Con el interruptor apagado (default): turno de Kinesiología 10:00-11:00 del Prof. 1; nuevo turno de **otro
  servicio** del Prof. 1 a las 10:30 con **otro paciente** → el selector marca ese horario como ocupado por otro servicio
  y al guardar sale el aviso «<Prof. 1> está atendiendo «Kinesiología» en ese horario.» **sin escribir nada**.
- [ ] Desde el aviso, forzar → el turno queda como **sobreturno** (marca de sobreturno en la agenda).
- [ ] Mismo servicio a la misma hora → entra hasta el cupo del servicio, como antes. Mismo **paciente** con otro servicio
  seguido o pisado → sin aviso de «otro servicio».
- [ ] Mover o alargar un turno existente hasta pisar uno de otro servicio → mismo aviso.
- [ ] Configuración → Profesionales → Prof. 1 → Horarios → «Reglas de la agenda de <nombre>» → tildar «Atiende servicios
  distintos a la vez» → Guardar reglas (salir sin guardar avisa) → el alta de 10:30 entra sin aviso.
- [ ] Turnero público con el interruptor apagado: el servicio B **no ofrece** 10:00 ni 10:30 del Prof. 1 (el día figura
  como completo si no queda nada); con el interruptor prendido, sí.

### Pasos y hora manual
- [ ] Configuración → General → «Reglas de la agenda»: horarios cada 30 → en el modal del turno el selector dice
  «Horarios cada 30 min» y ofrece :00 y :30. Un profesional con paso propio de 15 → ofrece de a 15 solo para él.
- [ ] Paso del turnero en 60 (o automático) → `/c/<slug>/booking` ofrece de a 60 (automático = según la duración).
- [ ] Hora manual: el link «¿Otro horario?» del selector lleva el foco a «Hora»; cargar 10:10 a mano guarda 10:10. A 1366
  y a 390 «Duración» queda alineada con «Hora» aunque se vea la ayuda.

### Anticipación del turnero
- [ ] «Reglas de la agenda» → anticipación 2 días (también probar horas y semanas) → el turnero no ofrece nada antes de
  pasado mañana, dice «Los turnos online se piden con al menos 2 días de anticipación.» una sola vez y arranca la
  ventana en el primer día posible. Con 1 hora o vacío, no aparece el texto.
- [ ] Un servicio del profesional con anticipación propia (0 incluido) le gana a la del consultorio.

### Formulario del turnero
- [ ] Kine: «Diagnóstico» obligatorio y arriba (sin él no confirma y dice qué falta); fecha de nacimiento **opcional**
  (vacía → la reserva entra). General: «Motivo de consulta» obligatorio. Nombre, apellido, DNI, email y teléfono siguen
  obligatorios.

### 🔴 P0 · Bloquear varios días
- [ ] Agenda → «Bloquear días» → «Hasta el día (opcional)»: vacaciones de lunes a viernes con un turno el **martes** →
  la vista previa lista el turno del martes; confirmar → los 5 días bloqueados y el diálogo muestra «Listo» (no vuelve
  al formulario).
- [ ] Abrir un día del rango → quitar **solo ese día** → los otros siguen bloqueados.
- [ ] «Quitar todo el bloqueo (…)» → se liberan todos los días del rango.
- [ ] Turnero: los días bloqueados no se ofrecen (y vuelven al quitar el bloqueo). Más de 31 días → error claro.

### Menú por rol, EVA y Diagnóstico
- [ ] **Secretaría** (y Facturación): sin Diagnóstico, Planes, Ejercicios, Seguimiento ni Terapia manual en el menú, en
  la barra de mobile ni en ⌘K; abrir `/planes`, `/diagnostico`, `/biblioteca`, `/seguimiento` o `/terapia-manual` →
  `/dashboard`. El Profesional los sigue viendo.
- [ ] EVA fuera: el perfil no tiene la pestaña de evolución ni la tarjeta de EVA en Resumen; Seguimiento sin EVA pre/post
  ni curva; el portal sin check-in; la HC sin la línea «EVA a → b»; landing, precios y «Plan y uso» sin «Diagnóstico» ni
  «Evaluaciones» como beneficio.
- [ ] `/diagnostico` → «Diagnóstico · Próximamente» con «Volver al inicio».

### Notificaciones y realtime
- [ ] Con más de 4 avisos: el panel muestra más de 4, se nota que hay más (pie con cuántos, desvanecido) y «Ver
  anteriores» trae los anteriores. Alta de un paciente por la Secretaría → le llega al Titular.
- [ ] Apariencia «Barra lateral»: la campana está en la barra lateral (se abre con teclado y Escape vuelve al botón); a
  390 la campana está en la barra de arriba. Nunca dos campanas en el dashboard.
- [ ] **«En vivo» en la PWA instalada y en Chrome**: la agenda dice «En vivo» y un turno creado desde otra cuenta aparece
  en < 2 s. Si dice «Versión nueva» sin haber deployado, o «error del servidor», pegá el diagnóstico del indicador.

### Mail, favicon y detalles
- [ ] Perfil del paciente → invitar al portal con Resend mal configurado (o un email inválido) → el error dice el
  motivo (no culpa siempre al proveedor) y muestra el link del portal para copiar; Titular/Admin ven el motivo técnico.
- [ ] Favicon: borrar la caché del sitio (o ventana privada) → la pestaña muestra el sello C; `/favicon.ico` responde.
  La PWA reinstalada muestra el ícono nuevo.
- [ ] Configuración → Servicios: el campo de precio (MoneyInput) tiene el mismo alto y borde que los demás, con el «$»
  adentro y foco visible, a 1366 y a 390.
- [ ] Fichas y HC: debajo de «Podés editar hasta…» se lee «Después se puede editar, pero queda como enmienda.»

## CF2 · Feedback de los clientes, 2.ª ronda (02-nov-2026)

Plan §29, **con migración M21** (`cf2_profesional_caja`; en prod antes del push, M20 antes si falta, [RUNBOOK «M21 en
prod»](MIGRACIONES-RUNBOOK.md)). Diseño en ARCHITECTURE ADR-033 (caja y reparto) y ADR-034 (avisos); hallazgos en
[AUDIT «Ronda CF2»](AUDIT.md#ronda-cf2). **En prod, después del deploy**, con un consultorio de QA propio (plan Clínica,
2 sedes, Titular que atiende + 2 profesionales + Secretaria, turnero prendido), nunca sobre el del cliente. Cada pantalla
a **1366×768** y a **390**. Los E2E `cf2-*` cubren el camino feliz en local (sin push).

### Agenda: de quién es, Semana y Mes
- [ ] Profesional entra a `/agenda` → título «Tu agenda · <nombre>» y la fecha como subtítulo; Secretaria → «Todos los
  profesionales (N)». Elegir 1, 2 y 3+ chips → «Agenda de …», «… y …», «3 profesionales: …» (3+: primer nombre +
  inicial del apellido). Consultorio con un solo profesional: sin cambios.
- [ ] Elegir profesionales, ir a Pacientes y volver a `/agenda` (sin `?pros=`) → la selección sigue. Un link con
  `?pros=` le gana. «Por sala» ignora la selección sin borrarla. A 390 los chips scrollean horizontal.
- [ ] Semana: **un solo** encabezado (la tira, sticky al scrollear), alineado con las columnas, «hoy» con anillo, el
  candado del día en la tira (bloquear/desbloquear desde ahí). Clic en el día → vista Día de ese día.
- [ ] Segmento «Mes» (`?view=month`): cantidad de turnos por día de los profesionales elegidos, iniciales, estado
  bloqueado / parcial / sin atención (con glifo, también a 390). ‹ › mueven un mes; clic en un día → Día. Sin nombres de
  pacientes; filtros de OS y sala ocultos. El conteo de un día = el de la vista Día con la misma sede.
- [ ] Mes en vivo: crear un turno desde otra cuenta → la celda suma sin recargar.

### 🔴 P0 · Cobro visible, Recepción y `/sala`
- [ ] Secretaria cobra un copago en efectivo desde el drawer → la tarjeta de la agenda (Día, Semana, Lista) muestra
  «Pagado · Efectivo» en < 2 s en otra pestaña. Un atendido o llegado que debe → «Por cobrar». Un online retenido →
  «Retenido» (en Semana compacta, glifo distinto del de «Por cobrar»).
- [ ] El Profesional ve el tag solo en **sus** turnos; la Secretaria, en todos.
- [ ] Recepción: columna «Cobro», chip «Por cobrar · N · $X» (visible y deshabilitado en 0) → «Cobrar» abre el modal
  con medio de pago; cobrado → la fila cambia y el chip baja. También en un día que no es hoy.
- [ ] `/sala` Tablero: «Por cobrar · N · $X» en el header (mismo número y total que el chip de Recepción, incluye a los
  que llegaron y no terminaron) → drawer → cobrar. Lista y Flujo con «Llamados» y el tag «Pagado · medio» junto al
  estado. Abrir el turno desde `/sala` → `/agenda?…&open=<id>` con el drawer abierto.
- [ ] Con 2 sedes: selector «Sede» en `/sala` (compartido con la agenda); «Todas las sedes» muestra todo. «¿Otro día? →
  Recepción» lleva a la agenda en Recepción.
- [ ] **1366×768 y una pantalla de ≤ 800 de alto:** el header del Tablero en una fila en orden (título → segmentado →
  buscador → cobro → Sede → link → Pantallas), sin desbordar ni dejar el buscador en 0; < 1280 el link se oculta.

### Pacientes
- [ ] Sin la columna «Plan activo» ni las pastillas «Con plan / Sin plan» (para nadie); el plan sigue en la ficha.
- [ ] Columna «Kinesiólogo» (General: «Profesional»): el a cargo primero con la marca «a cargo», «+N» con el resto
  (tooltip con todos). Un paciente con turno próximo con otro profesional lo suma.
- [ ] **Secretaria** ve «Última visita» y «Estado» (Activo / Inactivo) con valores, sin notas ni planes. «Último
  diagnóstico» oculto sin `clinical.read`.
- [ ] «Última visita» = el último turno pasado no cancelado, ausente ni pendiente (sin marcar «Atendido» igual cuenta);
  el filtro «Última visita desde/hasta» y el orden dan lo mismo que la columna.
- [ ] Profesional con acceso básico a un paciente ajeno: ve el a cargo y los de turno próximo, no «Última visita» ni
  «Estado».

### 🔴 P0 · Caja e Inicio
- [ ] Titular: nav «Caja» → `/caja` Día y Mes por profesional (Copagos, Online, Obra social, Total, Destina, Recibe,
  Neto), «Por medio de pago» y «Reparto vigente» en Día. Los totales del Mes = el widget de Ingresos del Inicio.
- [ ] Secretaria con Mercado Pago apagado: «Caja» está en el nav; `/caja` solo hoy, **sin** columna de OS ni Mes. Inicio:
  tarjeta «Cobrado hoy» (por profesional, «destina $X», total, hora) → «Ver caja». El widget de Ingresos sigue oculto.
- [ ] Profesional: solo su fila y lo que recibe, Día y Mes; ningún bruto de otro profesional (mirar el HTML).
- [ ] Un cobro a las 23:30 AR cae en ese día (no en el siguiente). `/caja` no deja ir al futuro.
- [ ] A 390: tarjeta por profesional; controles del período de 44 px.

### 🔴 P0 · Reparto con cambio de regla a mitad del día
- [ ] Configuración → Profesionales → Prof. B → «Reparto»: 20 % a A sobre copagos + online → «Guardar desde ahora».
  Cobrar un copago de B a las 10:00. A las 15:00 cambiar a 25 % sobre las 3 fuentes; cobrar otro → en `/caja` el de las
  10:00 queda al 20 % y el nuevo al 25 %. Σ Neto = Σ Total al centavo.
- [ ] Historial con las dos reglas; «Recibe de» en A (solo lectura). «Dejar de destinar» cierra la vigente.
- [ ] Quien recibe no puede destinar (se explica); no hay regla a sí mismo. Dos pestañas guardando a la vez → una entra y
  la otra dice «Cambió mientras lo editabas».
- [ ] Soporte de Plataforma: no ve la subpestaña ni `/caja`.

### Suspender a un receptor
- [ ] Con la regla B → A vigente, suspender a A desde Equipo → la regla queda cerrada en ese instante (historial); los
  cobros de B posteriores ya no descuentan. Reactivar a A **no** la reabre. Lo mismo al quitarlo del equipo o pasarlo a
  Secretaria. (Hoy el editor y la caja no explican el porqué: backlog «cf2 aviso-receptor-inactivo».)

### Mi agenda y avisos
- [ ] Profesional → Configuración → «Mi agenda»: switch del turnero propio, anticipación propia (le gana al consultorio,
  pierde contra la del servicio), teléfono con consentimiento, «Avisarme por mail». Clic en el texto del switch lo cambia.
- [ ] Reservar un turno online con el mail prendido → llega «Nuevo turno online: <día> <hora>» con «Juan P.», duración y
  sede, sin servicio; «Ver en la agenda» abre ese día. Un turno cargado por el staff **no** manda nada (solo la campana).
- [ ] La campana del Titular muestra el turno online en < 2 s (antes llegaba en el polling siguiente).
- [ ] **Push** (con las claves VAPID en Vercel), en cada uno: **Android Chrome**, **Chrome y Edge de escritorio** y
  **iPhone con la app instalada** (Safari → Compartir → Agregar a inicio, abrir desde el ícono):
  - [ ] «Activar en este dispositivo» pide el permiso **recién ahí**; queda en la lista de dispositivos («Chrome en
    Android», etc.). En iPhone sin instalar, dice que hay que instalar la app.
  - [ ] «Probar notificación» llega; más de 3 en 5 min → aviso de espera.
  - [ ] Reserva online → notificación «Nuevo turno online · <día> · <hora> · <Consultorio>», **sin** el nombre del
    paciente en la pantalla bloqueada; tocarla abre la agenda de ese día (o enfoca la pestaña abierta).
  - [ ] «Quitar» un dispositivo → deja de recibir. Cerrar sesión en ese navegador → su dispositivo desaparece de la lista;
    los otros siguen.
  - [ ] Permiso denegado en el navegador → la tarjeta lo explica, sin botón roto.

### Turnero: contacto dentro de la anticipación
- [ ] Profesional con anticipación de 1 día, teléfono y consentimiento prendidos, y lugar libre **hoy** dentro de esa
  ventana → el turnero (con ese profesional elegido) muestra «¿Necesitás un turno antes?» con «WhatsApp» (principal, abre
  `wa.me` en otra pestaña con el texto) y «Llamar» (`tel:`).
- [ ] Sin lugar libre hoy, en otro día, con «cualquier profesional» o con el contacto apagado → no aparece. El número no
  está en el HTML de la página (viene por action).
- [ ] El Titular, desde Profesionales → Horarios, solo puede ocultarlo; volver a mostrarlo lo hace el profesional.

## CF3 · Precio por profesional, Mi agenda, compartir y sede (04-nov-2026)

Plan §30, **con migración M22** (`cf3_precios_sede`; en prod antes del push, [RUNBOOK «M22 en prod»](MIGRACIONES-RUNBOOK.md)).
Diseño en ARCHITECTURE ADR-035 (precio por profesional) y ADR-036 (sede digital); hallazgos en [AUDIT «Ronda
CF3»](AUDIT.md#ronda-cf3). En local con `npm run dev:local`; **en prod, después del deploy**, con un consultorio de QA propio
(Titular que atiende + otro profesional + Secretaria, turnero prendido, una OS con copago y la fila «Particular»), nunca
sobre el de TMP. Cada pantalla a **1366×768** y a **390**.

### 🔴 P0 · Dos profesionales, precios distintos
- [ ] En «Mi agenda», el Titular carga $ 20 000 y el otro profesional $ 15 000 en el mismo servicio. Configuración →
  Servicios / Profesionales muestra la columna de precio de cada uno (vacío = hereda).
- [ ] Agenda (Día, Semana, Lista): un turno particular de cada uno muestra su precio; uno con OS real y copago, el copago de
  la OS (no el precio del profesional); uno con OS sin copago cargado, el precio del profesional.
- [ ] Modal de turno: elegir paciente particular y cambiar de profesional → el preview cambia de $ 20 000 a $ 15 000 con la
  fuente «precio del profesional».
- [ ] Turnero: paso de servicio con el profesional elegido → su precio; con «Cualquier profesional» → sin precio, y en el
  resumen el del profesional que tocó.
- [ ] Link de pago a nombre de un paciente particular del segundo profesional → $ 15 000. Cobrar desde el drawer → se
  congela $ 15 000; cambiar después el precio en «Mi agenda» no mueve ese cobro.
- [ ] Reasignar un turno sin cobrar del Titular al otro → pasa a $ 15 000; ya cobrado, no cambia.
- [ ] Turno sin paciente (invitado): la agenda y el Inicio muestran lo mismo que después se cobra.
- [ ] «Mostrar el precio en el turnero» apagado en uno: el turnero no lo muestra (mirar el HTML: ni el número ni el precio
  del servicio si es el mismo), y con cobro online el monto aparece en la pantalla antes de Mercado Pago.

### Paciente con obra social en el turnero
- [ ] Profesional con «WhatsApp para pacientes con obra social» prendido (pide aceptar el consentimiento nuevo) → paciente
  que elige su OS: sin precio, «Consultá tu cobertura con {Profesional}» + botón de WhatsApp que abre `wa.me` con el texto.
  El número no está en el HTML (viene al tocar).
- [ ] Con el switch apagado, o tocando muchas veces seguidas (rate limit): «Consultá tu cobertura con el consultorio» +
  teléfono del consultorio, sin nombrar al profesional y sin dos textos a la vez.
- [ ] Borrar el teléfono en «Mi agenda» con el switch prendido → el switch se apaga solo.

### Profesional sin «Configuración» en «Mi agenda»
- [ ] Entra a Configuración → cae en «Mi agenda» (no en Soporte). No ve General, Sedes, Profesionales ni Servicios.
- [ ] Ve las 5 secciones en orden: Servicios y precios · Días y horarios · Vacaciones y días especiales · Turnero online ·
  Avisos.
- [ ] «Nuevo servicio» → crea uno propio (Drawer con dirty-guard); aparece en su turnero, **no** en el de otro profesional;
  un solo precio editable. Los del consultorio: habilitar, precio, duración y público/privado, sin poder editarlos.
- [ ] Cambiar días y horarios de la semana; un horario que choca de sala con otro profesional → rechazo con copy claro.
- [ ] Cargar vacaciones (rango de días) → la agenda y el turnero las respetan. Un rango inválido → mensaje, no error 500.
- [ ] No puede cambiar la capacidad, la anticipación ni el horizonte del servicio (siguen en Configuración del Titular).
- [ ] Tarjeta «Turnero online» → «Tu link para sacar turno» con «Copiar» y «Compartir por WhatsApp»; abrirlo → «Turnos con
  {Nombre}» y «Ver otros profesionales». Con su switch apagado o el turnero del consultorio cerrado: deshabilitado con el
  motivo.
- [ ] El Titular (también atiende) ve «Mi agenda» además de las pestañas del consultorio; en Profesionales, el link de cada
  uno. La Secretaria no ve «Mi agenda».

### Secretaria compartiendo desde el perfil
- [ ] Perfil de un paciente → ícono de WhatsApp en el teléfono: abrir chat, llamar, copiar, recordatorio del próximo turno
  (con el nombre del consultorio), próximos turnos (hasta 5), link del turnero (solo si está abierto), link de pago (con
  cobros online y permiso de cobro). Sin datos clínicos en ningún texto.
- [ ] El próximo turno saltea ausentes y cancelados. La invitación al portal solo aparece con acceso full.
- [ ] Pestaña Turnos: «Compartir por WhatsApp» y «Copiar» por fila, con teclado (flechas, Esc devuelve el foco).
- [ ] Paciente sin celular válido → el menú lo explica. Acceso básico → contacto oculto («en sus datos»).
- [ ] A 390: botones de 44 px.

### Titular en «Sitio web» y `/tmp`
- [ ] Configuración → «Sitio web»: prender, frase (contador ≤ 120), descripción (≤ 800), teléfono y WhatsApp públicos;
  «Ver mi sitio» abre `/<slug>`. Con dos pestañas, la segunda en guardar avisa que cambió.
- [ ] `/tmp` (en el QA, `/<slug del consultorio QA>`): logo, nombre, frase, descripción, «Sacar turno», profesionales con
  especialidad, matrícula, servicios y precio (solo de quien lo muestra), «Sacar turno con X» → turnero con él elegido,
  horarios, «Quién atiende cada día», sede con «Ver en el mapa», obras sociales y contacto del consultorio. Nunca el
  WhatsApp ni el email de un profesional (mirar el HTML).
- [ ] `/TMP` → 308 a `/tmp`. Un slug inexistente → 404 de la sede (no 500). Sitio apagado → 404. `/caja`, `/cobros`,
  `/pagar`, `/contacto` siguen siendo lo de siempre.
- [ ] Subir otro logo en General → a los ≤ 10 min la sede muestra el nuevo. Cambiar el nombre o un precio → idem.
- [ ] `/robots.txt` no bloquea `/tmp` ni un slug como `tvsalud`; con el sitio prendido, `/sitemap.xml` lo lista.
  `/consultorios/<slug>` apunta a la sede (canonical).
- [ ] Plataforma → consultorio → prender/apagar el sitio; soporte no puede publicarlo.
- [ ] A 390 y 1366: una sola columna legible en mobile, nav sin anclas a secciones vacías, «Ver en el mapa» de 44 px.


## CF3b · Marca TMP, servicios, co-titular, matrícula y foto (05-nov-2026)

Decisiones y pedidos de Martin del 05-nov, **con migraciones M23** (`cf3_co_titular`) **y M24** (`cf3_practitioner_photo`),
en prod desde el 05-nov con M22 ([RUNBOOK «M23 en prod» y «M24 en prod»](MIGRACIONES-RUNBOOK.md)). Diseño en
ARCHITECTURE ADR-036 (encabezado y logo público), ADR-037 (co-titular y matrícula) y ADR-038 (foto y marca); hallazgos en
[AUDIT «Ronda CF3b»](AUDIT.md#ronda-cf3b). En local con `npm run dev:local` y un consultorio de QA (Titular que atiende +
otro profesional + Secretaria, turnero y «Sitio web» prendidos, con logo). **En prod**, la paleta de TMP es una activación
(se asigna sobre TMP y se mira sin tocar turnos); el resto, en un consultorio de QA propio. Cada pantalla a **1366×768** y
a **390**.

### Tema TMP
- [ ] Plataforma → el consultorio → Ciclo de vida → colores del sitio y del turnero → «TMP (de marca)» → pide
  confirmación → guarda. En prod, después del deploy, esto se hace sobre **TMP** (es la activación de la marca).
- [ ] La sede `/<slug>` y el turnero `/c/<slug>/booking` quedan en azul marino y turquesa: botones, avisos, turno
  elegido, sombras (ningún celeste fijo de los de antes). El fondo general del turnero no cambia (C-F1).
- [ ] Apariencia (miembro de ese consultorio) ofrece «TMP» además de las cuatro de siempre; elegirla pinta la app.
  «Ajustes» la muestra marcada. En otro consultorio del mismo usuario no aparece y se ve «Celeste».
- [ ] Configuración → «Sitio web»: las cuatro generales + «TMP». Elegir otra y «Guardar» → confirmación que avisa que
  volver a TMP lo hace soporte; cancelar no guarda. Un consultorio sin la paleta asignada no ve «TMP».

### Logo en la app
- [ ] Con logo cargado (General): se ve en el selector del sidebar (abierto y contraído), la barra móvil (con la marca
  del producto en una baldosa al lado), el menú de cuenta y `/elegir-consultorio`. Sin logo: las iniciales de siempre.
- [ ] Cambiar el logo → al recargar se ve el nuevo en todos lados. Abrir `/api/consultorio/logo?t=<otro tenant>` →
  404 (no distingue «no existe» de «no es tuyo»); sin sesión → 401.

### Encabezado de la sede
- [ ] `/<slug>`: foto de consultorio de fondo con el velo en el color del consultorio, el logo grande, nombre, frase y
  «Sacar turno». La foto se mueve despacio y los puntos flotan; con «reducir movimiento» del sistema no se mueve nada y
  se ve completo.
- [ ] Compartir `/<slug>` por WhatsApp (o un validador de OG): la tarjeta trae la foto con el nombre del consultorio.
- [ ] A 390 el encabezado no tapa el texto y no hay salto al cargar la foto.

### Servicios con «Para todo el consultorio»
- [ ] Configuración → Servicios → «Nuevo servicio» (Titular que atiende): el checkbox «Para todo el consultorio»
  viene marcado; marcado → queda del consultorio, habilitado y en el turnero para todos. Desmarcado → aparece el
  selector con uno mismo elegido.
- [ ] «Mi agenda» → «Nuevo servicio» (profesional sin «Configuración»): el checkbox viene desmarcado → queda suyo.
  Marcado → la fila dice «Del consultorio», ya no lo puede editar ni borrar; los colegas lo tienen habilitado para la
  agenda pero **no** en su turnero hasta que lo publiquen.
- [ ] Con 30 servicios propios: el checkbox queda marcado y fijo (solo puede crear del consultorio).

### Co-titular
- [ ] Titular principal → Configuración → Usuarios → otro profesional activo: switch «Co-titular» con el texto de qué
  puede y qué no, y su matrícula (o «sin matrícula») → pide el código de 2FA → badge «Co-titular». A una Secretaria o a
  un Administrador/a no se le ofrece.
- [ ] El co-titular entra: ve Configuración como el Titular (equipo, servicios, sedes, «Sitio web», export de datos) y
  todo el consultorio en agenda, pacientes e Inicio. **No** ve «Plan y uso» ni «Facturación», no puede delegar «Planes y
  pagos», no recibe los mails de cobro de la plataforma y donde un módulo falta lee «Pedile al titular…».
- [ ] Sobre el principal: no puede cambiarle el rol, los permisos ni suspenderlo (fila bloqueada con el motivo), no
  transfiere la titularidad, no da ni saca «Co-titular» (tampoco a sí mismo). Puede delegar «Configuración» a los demás.
- [ ] Reparto: una regla donde destina el principal no la puede crear ni cerrar (rechazo con copy); las demás sí.
- [ ] Quitar «Co-titular» → vuelve a Profesional con lo que tenía; «Planes y pagos» no reaparece. Cambiarle el rol a un
  co-titular (lo hace solo el principal) le saca la marca sin error.
- [ ] Con el consultorio suspendido, el co-titular también ve «Descargar el export de mis datos» en `/suspendido`.

### Matrícula
- [ ] «Mi agenda» → «Matrícula»: «Sin matrícula» esconde los campos; MN pide número; MP pide número y provincia. Un
  número con símbolos raros → error en el campo. Guardar → toast; vaciar → la borra.
- [ ] `/cuenta/seguridad` → actividad: «Cambiaste tu matrícula» / «Borraste tu matrícula». No aparece en la sede ni en
  el turnero.

### Foto
- [ ] «Mi agenda» → «Tu foto»: subir una foto de teléfono grande → se reduce y se ve en el avatar de la barra superior,
  la barra móvil y el menú de cuenta. Un PNG con fondo transparente queda recortado sobre blanco. Un PDF o un archivo
  renombrado → mensaje claro.
- [ ] El switch «Mostrar mi foto en el turnero y en el sitio del consultorio» está deshabilitado sin foto. Prendido →
  en el turnero (elegir profesional) y en las tarjetas de la sede sale la foto en el marco blanco con la sombra en el
  color del consultorio y el logo chico abajo a la derecha. Apagado → iniciales en el mismo marco.
- [ ] Apagar el switch o borrar la foto: a lo sumo en un día deja de verse en una URL ya abierta; una página recargada
  ya no la pide. Con foto en dos consultorios, el switch es por consultorio.
- [ ] `/cuenta/seguridad` → actividad: «Cambiaste tu foto» / «Borraste tu foto». Una foto con GPS en el EXIF: la descargada desde
  `/api/public/pro-photo/…` no lo trae.

## CF4 · Bug del guardado, Mercado Pago listo, avisos push y «Profesional» (09-nov-2026)

**Con migración M25** (`cf4_version_servicios_avisos`, sola y antes del push: [RUNBOOK «M25 en prod»](MIGRACIONES-RUNBOOK.md)).
Diseño en ARCHITECTURE ADR-039 (avisos push) y «Pasarela de pago de 15 min»; hallazgos en
[AUDIT «Ronda CF4»](AUDIT.md#ronda-cf4). En local con `npm run dev:local` (y `npm run dev:mpfake` para la pasarela) y un
consultorio de QA con Titular que atiende + otro profesional + Secretaria. **En prod**, en un consultorio de QA propio.
Cada pantalla a **1366×768** y a **390**.

### 🔴 P0 · El botón «colgado» (el bug del profesional, en Windows)
- [ ] En una PC con **Windows** (Chrome o Edge), como profesional sin «Configuración»: Mi agenda → «Tu anticipación del
  turnero» → cambiar y «Guardar anticipación» → «Guardado ✓» junto al botón; sin cambios el botón dice «Sin cambios»,
  con el cursor de «no se puede» (círculo tachado), **nunca** la flecha con el círculo de «cargando».
- [ ] Mientras guarda: «Guardando…» con el cursor de «cargando». Con el teclado (Tab + Enter) el foco no se pierde al
  guardar. Lo mismo en el tope y las reglas de Mi agenda.
- [ ] Si el profesional dice que el botón quedaba en «Guardando…» y nunca volvía, pedirle una captura (es otra cosa).

### 🔴 P0 · Servicio pisado entre dos pestañas
- [ ] Dos pestañas (o dos personas) en Configuración → Servicios con el mismo servicio: cambiar el precio en la A y
  guardar; después cambiar la duración en la B y guardar → «Alguien más cambió este servicio. Recargamos los datos para
  que no se pise.» y la lista se recarga con lo de la A. Borrar desde la B con la versión vieja → mismo aviso, no borra.
- [ ] Lo mismo con el precio propio del profesional en Mi agenda → «Servicios y precios».

### Estado público del turno
- [ ] Una reserva del turnero: la página de resultado y el poller muestran iniciales, servicio y hora.
- [ ] `/api/booking/<id>/status` con el id de un turno **cargado por el staff** → 404, igual que un id inexistente o
  con forma rara.

### 🔴 P0 · Pasarela de 15 min (con MP falso en local; en prod, recién con `MP_CONNECT_MODE=sandbox`)
- [ ] Cobros online en **Obligatorio**: reservar → MP → pagar dentro de los 15 min → volver a `/ok` → «¡Turno
  reservado!» aunque el webhook no haya llegado (lo confirma `/ok` consultando el pago).
- [ ] Rechazar el pago → `/failed`: «Te quedan N min para pagar» + «Intentar de nuevo» reabre el pago de la **misma**
  reserva; pagar → confirmado.
- [ ] Dejar pasar los 15 min → «Se terminó el tiempo para pagar» → «Elegir otro horario». La reserva **no** aparece en la
  agenda, Mes, Inicio, ficha, lista de Pacientes, ⌘K, portal ni ICS. La ficha del paciente sí quedó creada.
- [ ] Entre el minuto 15 y el 25 nadie más puede tomar ese horario en el turnero; después del 25, sí.
- [ ] Ese mismo paciente llama y la Secretaria le carga el turno en ese horario → se crea sin «ya tiene un turno».
- [ ] Pago aprobado fuera de término (el MP falso lo permite) → no hay turno; aviso «Pago recibido fuera de término: no
  se asignó turno…» al Titular, la agenda, el profesional y quien hizo el link; el cobro figura en Cobros.
- [ ] Modos Apagado y Opcional: igual que antes.

### Avisos por rol (con VAPID cargadas; ver [EXTERNAL-CONFIG §0.17](EXTERNAL-CONFIG.md#push-cf2))
- [ ] Profesional, Titular y Secretaria: Configuración → **Avisos** → «Activar en este dispositivo» → «Probar
  notificación». Los 4 interruptores están prendidos de entrada.
- [ ] La Secretaria carga un turno para el profesional P → a P le llega «Turno nuevo para vos · …» en **todos** sus
  dispositivos; a la Secretaria no. Una serie de 10 → **un** aviso «Te agendaron 10 turnos».
- [ ] Cancelar o mover ese turno → «Se canceló…» / «Se movió un turno tuyo · … → …». El candado del día → un aviso.
- [ ] Recepción marca «Llegó» → «Llegó tu paciente · Turno de las HH:MM». «Llamar» y «En atención» no avisan.
- [ ] Paciente nuevo cargado por la Secretaria → al profesional a cargo y al Titular; desde el turnero → solo al Titular.
- [ ] Ningún aviso muestra el nombre del paciente ni el servicio. Apagar un interruptor → ese evento deja de llegar.
- [ ] Sin VAPID: la tarjeta de eventos no aparece y un Titular que no atiende no ve la pestaña.

### Menú, «Profesional» y Mi agenda
- [ ] Diagnóstico no está en el menú, la barra inferior, «Más» ni ⌘K; `/diagnostico` lleva al Inicio. Configuración →
  Diagnósticos y el diagnóstico del paciente siguen.
- [ ] «Profesional» (no «Kinesiólogo») en Usuarios, invitación y su mail, Pacientes (columna y tarjeta), «Profesional
  asignado», Obras sociales, Plataforma y el selector de consultorio. Sigue «Kinesiología» como vertical y disciplina.
- [ ] Todo miembro ve «Configuración» y cae en su pestaña (Mi agenda el profesional; Avisos o Soporte el resto). «Mi
  agenda» en el menú de cuenta de quien atiende.
- [ ] Mi agenda: «Servicios y precios» primero; foto y matrícula al final en «Tu perfil». Sin servicios → un solo
  «Crear mi primer servicio». El aviso de la agenda «sin servicios» lleva al propio profesional a
  `?tab=mi-agenda#servicios` (baja a la sección) y a quien configura, a Profesionales.

### Plataforma → Sistema → Base de datos
- [ ] Muestra el rol de la app y del canal service (`current_user` y BYPASSRLS), sin secretos. Hoy en prod: aviso «La
  RLS no protege la app» (y, si falta, el de `DATABASE_URL_SERVICE`). Después del cambio de [DEPLOYMENT §1](DEPLOYMENT.md):
  «app: kinesoft_app · RLS aplicada» y «service: kinesoft_service · BYPASSRLS».

## CF5a · Guardado que responde y Mercado Pago sin huecos (10-nov-2026)

**Con migración M26** (`cf5_cobros_imputacion`, antes del push y en un horario sin turnero activo:
[RUNBOOK «M26 en prod»](MIGRACIONES-RUNBOOK.md)). Diseño en ARCHITECTURE ADR-040 y «Núcleo del guardado»; hallazgos en
[AUDIT «Ronda CF5»](AUDIT.md#ronda-cf5). **Primero en local** con `npm run dev:mpfake` (= `dev:local`, `TZ=UTC`, panel del
MP falso en `http://localhost:3000/api/mp/fake/panel`) y un consultorio de QA con Titular que atiende + otro profesional +
Secretaria, cuenta de Mercado Pago del profesional **y** del consultorio. **Después en sandbox** (`MP_CONNECT_MODE=sandbox`,
con el scope `write` en la app OAuth y S12-S16 del diagnóstico en verde), nunca en el consultorio del cliente. Cada pantalla
a **1366×768** y a **390**.

### 🔴 P0 · Imputar un pago a otro turno
- [ ] Armá un cobro sin turno: link de pago de un turno pagado en el MP falso y después cancelá ese turno (o un pago fuera
  de término, como en «CF4»). En Cobros la fila dice «Sin turno asignado» y en la ficha del paciente → Facturación el
  turno cancelado figura pagado por Mercado Pago.
- [ ] **Exacto:** «Imputar a un turno» → el drawer «Imputar el pago a otro turno» lista solo turnos confirmados o realizados, impagos, del **mismo
  paciente y profesional** → elegir uno que deba lo mismo → confirmar → el turno destino queda «Pagado · Mercado Pago», el
  origen vuelve a «Por cobrar» y en **Caja** el ingreso aparece una sola vez, en el turno destino.
- [ ] **Parcial:** imputar un pago de $3.000 a un turno de $10.000 → el destino muestra «Seña pagada · $3.000» y «Por cobrar ·
  $7.000»; «Cobrar» cobra el resto. Un pago mayor a lo que debe ningún turno no se puede imputar: «reintegralo».
- [ ] Un turno de otro profesional u otro paciente no aparece. La Secretaria imputa; el mensaje para reintegrar le dice
  quién lo hace («lo hace quien tiene la cuenta de Mercado Pago, desde Cobros»), no «reintegralo».
- [ ] Una imputación no se deshace. **Sabido (fila 37):** si el turno destino de una imputación parcial se cancela
  después, ese pago solo sale reintegrando.
- [ ] La imputación se ve en el comprobante y en «Links de pago» del paciente (no en la fila del turno: fila 33).

### 🔴 P0 · Reintegrar
- [ ] **Profesional** con su cuenta: Cobros → «Reintegrar» → confirmar → «Reintegro en curso» y al rato «Reintegrado»;
  **un** aviso «Reintegro registrado» para el Titular y la Secretaria. No pide 2FA.
- [ ] **Titular** con la cuenta **del consultorio**: «Reintegrar» → aparece «Confirmá que sos vos» (2FA). Cancelar → sin
  toast de error y el cobro sigue «Pagado». Confirmar → reintegra. Lo mismo desde Facturación y desde el turno.
- [ ] La Secretaria y otro profesional ven «Lo reintegra…» sin botón. Doble clic en «Reintegrar» → un solo reintegro.
- [ ] Con la cuenta caída o sin scope `write` (sandbox) → el mensaje manda a hacerlo desde Mercado Pago o a reconectar.

### 🔴 P0 · Bloquear con una reserva pagándose
- [ ] Cobros online en **Obligatorio**: desde el turnero reservar y quedarse en el checkout del MP falso sin pagar.
- [ ] En la agenda, «Bloquear horario» sobre ese horario → **antes** de bloquear aparece el aviso de reservas online
  pagándose, con el foco en «Volver». «Volver» no bloquea nada. «Bloquear igual» bloquea y anula la reserva.
- [ ] Repetir con el **candado** del día y con un **día cerrado** (Configuración → profesional → Excepciones: «Guardar
  igual»; al borrar una excepción que deja regir un cierre: «Borrar igual»).
- [ ] El paciente que vuelve al checkout no puede pagar; en el resultado ve «El profesional bloqueó ese horario. Elegí
  otro.». En Cobros el link figura «Horario bloqueado».
- [ ] Un bloqueo de **sala** no anula reservas.

### 🔴 P0 · Reintento sin cobro duplicado
- [ ] Rechazar el pago → `/failed` → «Intentar de nuevo» (ahora es un botón) → vuelve al checkout de la **misma** reserva →
  pagar → «¡Turno reservado!».
- [ ] Abrir el checkout en **dos pestañas** y aprobar en las dos → un solo turno; el segundo pago se reintegra solo
  (Cobros: «Duplicado reintegrado») con un aviso «Pago duplicado».
- [ ] Pagar en una pestaña y tocar «Intentar de nuevo» en otra → no abre un segundo checkout: muestra el turno reservado.
- [ ] Un pago «pendiente» que vuelve por `/failed` muestra «Procesando», no «Volver a reservar».

### Aviso «Reconectá tu Mercado Pago»
- [ ] Panel del MP falso → «Forzar reconexión» del profesional → tocar algo que use la cuenta (reintegrar, armar un link
  o un pago del turnero) → **un** aviso «Reconectá tu Mercado Pago» en la campana (no uno por intento) y la cuenta figura
  «a reconectar». Reconectar → vuelve a cobrar.

### Inicio por rol
- [ ] **Secretaria:** «Hola, María» (su nombre, sin «Lic.»); «Hoy hay N sesiones…» con números de **todo** el
  consultorio; sin «Pacientes con plan en curso» ni «Planes en curso» / «Cerca del alta» (tampoco en «+ Agregar» ni en
  «Ajustes»). Profesional: «Hoy tenés N…» con lo suyo.
- [ ] Un turno confirmado de hoy que ya pasó cuenta como realizado; un cancelado no cuenta como ausente.
- [ ] «Próximos turnos»: subtítulo «Desde ahora»; hoy solo la hora, mañana «Mañana 09:00», otro día «jue 13/11 09:00»;
  vacío «No hay turnos próximos.».
- [ ] Fijar indicadores → «Guardar» → toast «Indicadores guardados»; con la red cortada (DevTools → Offline) → aviso de
  conexión, **nunca** «Algo salió mal».

### Guardado y links
- [ ] Con la red cortada, guardar en cualquier pantalla tocada en CF5a (imputar, reintegrar, bloqueo, excepción,
  indicadores, recordatorio de altas, menú rápido de recientes) → «No pudimos conectar. Revisá la conexión…» y la pantalla
  sigue ahí. El botón dice «Guardando…» apenas se toca; doble clic no manda dos veces.
- [ ] En Configuración, un link a otra pestaña (los que ya existan) cambia de pestaña sin recargar, pregunta si hay
  cambios sin guardar y deja el foco y la vista en el destino. Para quien no puede abrir esa pestaña, el texto va sin link.
- [ ] Drawer de imputar abierto desde el turno → Esc cierra **solo** el de imputar (con su «¿Cerrar igual?» si elegiste
  algo); el del turno queda.

## CF5b · El resto del guardado, área por área (10-nov-2026)

**Sin migración.** Va con CF5a (M26) en el mismo push. Diseño en ARCHITECTURE «Núcleo del guardado» (tres variantes);
hallazgos en [AUDIT «Ronda CF5»](AUDIT.md#ronda-cf5). En local con `npm run dev:local` (`TZ=UTC`), un consultorio de QA
con Titular que atiende + otro profesional + Secretaria. Cada pantalla a **1366×768** y a **390**. «Red cortada» =
DevTools → Network → **Offline** justo antes de tocar el botón.

### 🔴 P0 · La ficha recarga planes y saldos (el bug pedido)
- [ ] Paciente con un plan en curso → Ficha → **Turnos** → cambiar un turno a «Atendido» → sin recargar la página, el plan
  suma la sesión y el saldo cambia; toast con el estado nuevo.
- [ ] Borrar un turno del plan desde la misma pestaña → el plan y el saldo se actualizan solos.

### 🔴 P0 · Red cortada no tira la pantalla
- [ ] Con la red cortada, guardar en cada área: drawer del turno (estado, recepción, reprogramar, detalles, sala,
  borrar), alta de turno y de bloqueo, editar paciente y archivar en lote, HC / Seguimiento («Guardar anotaciones»,
  «Registrar sesión»), Configuración (General, obras sociales, servicios, sedes, salas, equipo, pagos, Mercado Pago,
  WhatsApp, marca, sitio, fichas, avisos, soporte, Profesionales, Mi agenda), Planes, biblioteca, Sala, Cobros, Caja,
  Tweaks → «No pudimos conectar. Revisá la conexión…» y la pantalla sigue ahí. **Nunca** «Algo salió mal».
- [ ] Lo mismo en las superficies livianas: turnero público (reservar), portal del paciente, `/invite`, onboarding y
  alta / login. El paciente no pierde el formulario.
- [ ] Plataforma (superadmin): suspender un consultorio, editar un catálogo → con red cortada, aviso de conexión;
  cancelar la re-verificación → sin aviso rojo.

### Carga al instante, solo en el botón tocado
- [ ] En el drawer del turno, tocar «Atendido» → solo ese botón dice «Guardando…»; «Ausente», «Cancelar» y «Archivar
  turno» (antes «Eliminar», BC4) siguen con su texto. Doble clic → un solo cambio.
- [ ] En un editor en línea (matrícula, sitio web, descripción, anticipación, cobros online): sin cambios el botón dice
  «Sin cambios»; al guardar, «Guardando…» y después «Guardado ✓» en el propio botón, **sin** toast (fila 54). Enter con
  «Sin cambios» no manda nada.
- [ ] Drawer o modal que se cierra al guardar (editar paciente, servicio, obra social, plan) → toast. Borrar, archivar o
  un lote → toast («3 pacientes archivados»). Toggle optimista (un switch) → sin toast al acertar; con la red cortada
  vuelve atrás y avisa.
- [ ] Cancelar la 2FA en Usuarios, plan, Facturación, Mercado Pago del consultorio y WhatsApp → sin aviso rojo, nada
  cambia.
- [ ] Plantillas (fichas): archivar o borrar → el toast sale cuando la fila ya no está.

### Links en lugar de separadores
- [ ] No queda ningún «Configuración → …» ni «… › …» de ruta en la app: los hints son links («habilitalo en
  Profesionales de Configuración»). Las flechas de antes → después, rangos y «A→Z» siguen.
- [ ] En Configuración con un cambio sin guardar, tocar un link a otra pestaña → pregunta «¿Salir sin guardar?»; con
  «Quedarme» no se mueve. Sin cambios, cambia de pestaña sin recargar y deja el foco y la vista en el destino
  (`#funciones` en General, `#accesos` en Soporte, `#horarios` / `#excepciones` en Profesionales).
- [ ] La Secretaria (sin acceso a esa pestaña) ve el texto sin link.
- [ ] Candado del día con una reserva online pagándose → «Mantener» → el resumen nombra la reserva anulada una vez.

### Mails sin flechas, con link
- [ ] Con el mail falso local, disparar: turno online nuevo (al profesional), un mail de cobro de la suscripción, uno de
  plan / uso y una respuesta de soporte → ninguno dice «Configuración → …»: el lugar va en texto («Facturación, en
  Configuración») y el botón abre esa misma pantalla (link absoluto, funciona desde el celular). «Nuevo turno online»
  trae además «Configurar mis avisos».
- [ ] Términos y privacidad: solo cambió cómo se nombra el camino; nadie tiene que volver a aceptar (fila 59).

## CF5c · Mes con «Turnos» y «Carga» (10-nov-2026)

**Sin migración.** Diseño en ARCHITECTURE ADR-041; hallazgos en [AUDIT «Ronda CF5»](AUDIT.md#ronda-cf5). Consultorio de
QA con 3+ profesionales, un tope «N turnos cada X min» en uno, un día cerrado, un bloqueo parcial, ausentes, un
sobreturno, un invitado y una reserva del turnero en pasarela. Probar a **1366×768**, **1024×768**, **390** y **360**.

### 🔴 P0 · Nombres (PHI)
- [ ] Mes → «Turnos»: cada celda muestra hasta 3 «10:30 Martina G.» (2 en densidad compacta) y «+N más». **Nunca** el
  apellido completo; en DevTools → Network, la respuesta del Mes tampoco lo trae.
- [ ] Facturación y la Secretaria ven los nombres (ven la Semana). Un invitado «Pérez, Juan» sale «Juan P.»; uno de una
  sola palabra sale tal cual (fila 76).
- [ ] **Nombre de pila compuesto** (fila 78, regla de Martin del 10-nov): un paciente «María José» «González» se ve
  «María José G.» en el Mes, la Sala (tablero, escritorio y anuncio «Pase …»), el toast de llegada o llamado, la
  pantalla TV y el mail «Nuevo turno online» del profesional. Antes salía «María J.». Uno con apellido «de la Torre»
  sale «… T.», nunca «… d.».
- [ ] **TV, dos nombres cortos iguales:** con «María González» y «María Gómez» el mismo día (una llamada y otra
  esperando), la pantalla muestra «María G. · 10:00» y «María G. · 10:30» (la hora del turno). Con nombres distintos
  no aparece la hora.

### Turnos
- [ ] Los turnos son de los profesionales elegidos en el filtro; con más de uno visible, cada línea lleva las iniciales
  del profesional. Cambiar la selección → la celda cambia; «+N» = turnos del día − los que se ven.
- [ ] Ocultar «Ausentes» → salen de la lista y del «+N». La reserva en pasarela se ve como pendiente y el sobreturno
  marcado (se ve y se oye con lector).
- [ ] Desktop: clic en la celda → Día de ese día (un solo tab stop por día; flechas, Home/End y Enter en la grilla).

### Carga
- [ ] Mes → «Carga»: cada día con «62 %» visible y un color de 5 niveles; leyenda en texto; columna de semana («sem 46 ·
  62 % ocupado», solo días visibles) y total del mes (solo días del mes).
- [ ] El profesional con tope: 2 turnos que empiezan en el mismo intervalo con tope 2 = ese intervalo lleno; sin tope, se
  mide por tiempo. Un sobreturno o un turno fuera de horario no sube el % por encima de 100: aparece «▲».
- [ ] Día cerrado o bloqueado entero → sin %, con su glifo, y no entra en la semana ni en el total.
- [ ] Ausentes cuentan en la carga; cancelados no.

### Modo y mobile
- [ ] Elegir «Carga», recargar la página → sigue en «Carga» (también en otra PC con el mismo usuario).
- [ ] A 390 y 360: entran las 7 columnas; tocar un día lo elige y abajo aparece su lista completa (Turnos) o el detalle de
  la carga. Tocar un turno → Día con el drawer de ese turno abierto; cerrarlo y volver al Mes → otro turno abre bien.
- [ ] Con otro usuario moviendo un turno en paralelo: el panel del día se actualiza sin parpadear ni perder el foco.
- [ ] Cortar la red y cambiar de modo → la grilla muestra el error con «Reintentar»; volver la red y reintentar anda.
- [ ] El toggle «Turnos | Carga» mide 44 px en el celular.

### Paletas y movimiento
- [ ] «Apariencia» (menú de perfil) con paleta **violet** y **coral**: el «%» se lee en los 5 niveles del Mes y en
  **Ocupación** (también su lista mobile).
- [ ] Sistema con movimiento reducido: cambiar de modo y de mes sin animación, con el estado final completo.

## MB2 · Mobile completo: celular, tablet y PCs de recepción (10/11-nov-2026)

**Sin migración.** Diseño en ARCHITECTURE ADR-042 (modo tablet), ADR-045 (instalación y marca) y C-CAL; hallazgos y
decisiones en [AUDIT «Ronda MB2+PP»](AUDIT.md#ronda-mb2-pp). El E2E ya cubre 360/390, 1024×695 forzado y 1024/1366 ×
625/695 en Chromium (`mb2-*`). Esto es lo que **solo se ve en dispositivos reales**. Se corre en prod con el push de MB2
(plan §33.7), que va después del Bloque C, porque la instalación queda atada al dominio real. Consultorio de QA (nunca
el del cliente) con 3 profesionales, la Secretaria, turnos de hoy con gente en la sala y un día bloqueado esta semana.

**Antes de empezar:**
- La PWA, la guía y los avisos quedan atados al origen. Instalá desde **`https://www.consultorio-online.com`**: fuera
  del host canónico la guía no se abre sola, y `kinesoft.vercel.app` todavía no redirige
  ([EXTERNAL-CONFIG §2](EXTERNAL-CONFIG.md)).
- Confirmá el navegador de las PCs de los consultorios: hace falta Chrome/Edge ≥ 105 o Safari ≥ 16, por `:has()` y
  `:where()`.

### 🔴 P0 · iPhone real (Safari)
- [ ] Primer ingreso (sin instalar): a los ~3 s se abre sola la guía «Instalá Consultorio Online», en la pestaña
  «iPhone y iPad» marcada «Tu equipo» y centrada. Seguí los pasos: Compartir → «Agregar a inicio» → «Agregar». La app abre
  sin barra del navegador y con el ícono propio. Recargar o volver a entrar no la vuelve a abrir.
- [ ] Dentro de la app instalada, la guía no se abre sola, y «Instalar la app» no aparece en «Más» ni en Configuración ›
  Avisos.
- [ ] **Barra inferior con el teclado:** abrir el buscador o un campo de «Nuevo paciente». Con el teclado arriba se van
  la barra y el FAB, y al cerrarlo vuelven. Nada queda tapado ni flotando en el medio.
- [ ] **Barra flotante, oculta al scrollear** (default): bajar en la agenda la esconde y subir un poco la trae. La
  última fila se alcanza. Con «Reducir movimiento» del sistema, la barra nunca se oculta.
- [ ] **Pie de «Nuevo turno»:** pantalla completa. «Crear turno» queda fijo abajo, por encima del área del gesto de
  inicio, también con el teclado abierto en «Notas».
- [ ] **«Agregar a mi calendario» → «Apple / otro calendario» con la app instalada** (fila 30): se abre el diálogo
  «Agregar al Calendario» y, al cerrarlo, se puede volver a la app. Si queda una pantalla sin salida, anotarlo: el
  arreglo es `inline` o pestaña nueva en la route.
- [ ] «Agregar a mi calendario» → «Google Calendar»: abre el evento prellenado con «Nombre A. · Servicio», la sede con
  su dirección y el link a la agenda de ese día.
- [ ] Avisos: con la app instalada, Configuración › Avisos deja suscribir el dispositivo. En Safari sin instalar dice
  que en iPhone los avisos funcionan solo con la app instalada.

### Android real (Chrome)
- [ ] Primer ingreso: la guía se abre sola con el botón «Instalar» y el diálogo nativo instala la app. Después de
  instalarla, «Instalar la app» desaparece.
- [ ] «Ahora no» cierra la guía, que no vuelve sola; se reencuentra en «Más».
- [ ] Barra, teclado y pie de «Nuevo turno», igual que en iPhone.
- [ ] «Apple / otro calendario» baja el `.ics` y lo abre el calendario del teléfono.

### Agenda y fichas en el celular
- [ ] Agenda del día a 360/390: **una sola fila** de controles («Hoy», selector de día con la cantidad de turnos,
  «Profesionales (n)», «⋯») y el primer turno arriba, sin tira de días.
- [ ] El selector de día muestra el calendario con los días **bloqueados** rayados y con candado.
- [ ] «⋯» trae la vista (Día, Semana, Mes, Lista, Recepción), «Por día / Por profesional», bloquear el día y la leyenda
  con los fondos de estado.
- [ ] **Ficha rápida:** perfil del paciente → «Nueva ficha». Abre un texto plano con el chip del turno de hoy y «Guardar
  ficha» fijo. Escribir y guardar: la ficha aparece en Evoluciones con el texto. «Más datos» muestra tipo, título,
  diagnósticos y fecha; «Dar formato» abre el editor con formato y conserva lo escrito.
- [ ] Celular en horizontal: «Nueva ficha» abre el editor completo (decisión 56 pendiente: confirmar que está bien).

### PC de recepción con el modo tablet
- [ ] **PC con pantalla de 1024×768:** a los ~5 s quieto aparece «Tu pantalla es chica: probá el diseño tablet…».
  «Probar» aplica el riel al instante, sin recargar, con «Deshacer»; «Ahora no» no vuelve a sugerirlo en esa PC. En una
  PC de 1920 no aparece.
- [ ] Con el modo tablet: riel de 64 con el logo del consultorio arriba y ⌘K, campana y avatar abajo; sin topbar.
  Recepción en cards (2 columnas) con el botón del próximo estado y «⋯». Agenda con la toolbar en una fila. Drawers sin
  tapar el riel. Todo se toca con el dedo si la pantalla es táctil.
- [ ] **Riel con «Más» a 1024×625 forzado** (la ventana del navegador de un monitor 1024×768 con barra de favoritos), con
  la Titular de Kinesiología: las secciones que no entran pasan a «Más» al pie del riel, y «Más» abre la hoja con
  «Caja» y «Cobros». Agrandar la ventana devuelve las secciones al riel. El Tab recorre el riel en el orden en que se ve.
- [ ] **PC de 1280×1024** con el modo tablet: Recepción con ≥ 8 filas a la vista y sin scroll horizontal; agenda Día
  con al menos 6 h a la vista.
- [ ] Apariencia → «Diseño de pantalla: automático» vuelve al escritorio. La elección es **de esa PC**: en el celular o
  en otra PC del mismo usuario no cambia.
- [ ] Sin el modo tablet a 1366×768: el topbar no se parte en dos filas (lo que no entra va a «Más ▾») y «Nuevo turno»
  muestra los horarios y «Crear turno» sin scrollear el panel.

### Mac
- [ ] **Safari → Archivo → «Agregar al Dock»:** la guía (pestaña «Mac (Safari)») explica el camino. La app del Dock abre sin la
  barra de Safari y con el logo del consultorio en el shell.
- [ ] Chrome en Mac o Windows: «Instalar» abre el diálogo nativo.

### Marca y logo
- [ ] Consultorio con logo: el logo se ve en el riel, el topbar y la barra del celular, sin saltos al cargar. Sin logo,
  la marca de la plataforma. El menú de cuenta y el selector de consultorio no repiten el logo del activo.
- [ ] Un logo horizontal en el riel de 40×40 y un logo JPG con fondo blanco: anotar cómo se ven (Bloque C,
  `mb2c logo-cuadrado` y `mb2c logo-fondo-blanco`).

## PP · Portal del paciente (11/12-nov-2026)

**Con migraciones M27 + M28.** Diseño en ARCHITECTURE ADR-043 (identidad), ADR-044 (autogestión y cobro por plan) y
ADR-045 (PWA del portal); hallazgos en [AUDIT «PP ✅»](AUDIT.md#pp-cierre). El E2E ya cubre el ingreso con código
(GoTrue falso, 6 y 8 dígitos), el invitado punta a punta con reintegro, el plan con Caja (`pp-e2e-a`, `pp-e2e-b`) y la
matriz C-PP5. Esto es lo que **solo se ve en dispositivos reales o con Mercado Pago sandbox**. Va en prod después del
push de PP y del `--post`, en un consultorio de QA (nunca en TMP), primero con `PORTAL_AUTH_MODE=link` y después con
`otp` ([EXTERNAL-CONFIG §0.20](EXTERNAL-CONFIG.md#pp)). Un paciente de QA con email propio, vinculado a uno y después a
dos consultorios.

### 🔴 P0 · iPhone real (Safari)
- [ ] **Instalar la PWA del consultorio:** con un solo consultorio vinculado, entrar a `/portal/c/<slug>` → Compartir →
  «Agregar a inicio». El ícono y el nombre son los **del consultorio** (logo o iniciales con su paleta), no los de la
  plataforma, y abre sin barra del navegador en el Inicio del consultorio.
- [ ] Con **dos** consultorios vinculados, la app que se ofrece es la del hub (`/portal`), no la de cada consultorio
  (D-PP-16).
- [ ] **Entrar con código** (con `otp`): el mail «Tu código para ingresar al portal de pacientes» llega con la marca de la plataforma y el código **no**
  está en el asunto. En «Revisá tu email» el teclado numérico se abre solo y iOS sugiere el código del mail; al tocar la
  sugerencia entra sin apretar «Ingresar». Con 8 dígitos tipeados a mano también entra; con 6 o 7, «Ingresar».
- [ ] En la PWA instalada, la pantalla de ingreso muestra **el código primero** (D-PP-23).
- [ ] **OAuth en standalone:** desde la PWA instalada, ingresar con Google y con Facebook vuelve a la app con la sesión
  abierta (no se queda en Safari).
- [ ] **Push:** Ajustes → activar avisos (en Safari sin instalar dice que hay que instalarla). Desde el staff, mover un
  turno del paciente: llega un aviso con el nombre del consultorio y la fecha y hora, **sin** servicio ni profesional,
  con el ícono del consultorio. Tocarlo abre ese turno.
- [ ] «Agregar al calendario» → Apple: se abre «Agregar al Calendario» y se puede volver a la app.

### Ingreso, incorporación y vínculo
- [ ] `/portal` sin sesión, en `link` y en `otp`. Pegar «482 913» (con espacio) entra. Código equivocado: «Código
  incorrecto o vencido». «Reenviar» se habilita a los 60 s. La pista «Si trabajás en un consultorio, usá otro email…»
  sale una sola vez.
- [ ] Un email del equipo o del superadmin recibe la misma respuesta que cualquiera y **nunca** un código.
- [ ] Incorporación: sin la casilla de Términos no avanza; «Usar otra cuenta» cierra la sesión y vuelve al ingreso.
  Bienvenida con 0, 1 y 2 consultorios y con un pedido de vínculo pendiente; iniciales con la paleta del consultorio.
- [ ] Hub: saluda con el nombre de la incorporación; avatar con 2 iniciales y riel con nombre y apellido.
- [ ] `/portal/vincular` vigente, vencido (con WhatsApp del consultorio), de otro email, con cuenta del equipo y con
  superadmin.
- [ ] Mail «Tenés un documento nuevo» abierto sin sesión → ingreso → vuelve a **Documentos** de ese consultorio. Con el
  slug viejo del consultorio, el link abre la misma pantalla con el slug nuevo.

### Turnos: cancelar, avisar, reprogramar (Mercado Pago sandbox)
- [ ] Configuración › General › «Portal del paciente» (Titular): con los dos plazos apagados, aviso amarillo; elegir
  24 h / 12 h cambia «qué ve el paciente» antes de guardar. La Secretaria no ve la tarjeta.
- [ ] Turno suelto con seña pagada, dentro del plazo: «Cancelar» muestra el monto exacto del reintegro; confirmar →
  turno cancelado y la tarjeta «Reintegro hecho $ X» (o «en curso»). En Cobros del staff, el reintegro con `via` portal.
  Repetir la cancelación no hace otro reintegro.
- [ ] Fuera del plazo, y en un turno de plan: «Avisar que no puedo ir» → suena la campana del staff; el turno no se
  cancela. Con los plazos apagados: «Escribile al consultorio» con WhatsApp y teléfono.
- [ ] «Cambiar día y horario»: muestra cuántos cambios quedan; «Continuar» queda fijo abajo; el turno es el mismo (la
  seña sigue). Al tercer intento: agotado → WhatsApp. El mail nuevo trae el link nuevo y el viejo dice «este link ya no
  vale».

### Invitado (sin cuenta)
- [ ] Turnero con solo celular → «Guardá este link» + copiar. Con email → «Te mandamos un email…» solo si salió. Logo
  del consultorio arriba y crédito en texto abajo; el resultado (`ok`/`pending`/`failed`) con la paleta del consultorio
  y hora en 24 h.
- [ ] El link de gestión abre el turno **sin** DNI, teléfono, email completo, cobertura ni otros turnos. Cancelar,
  reprogramar y pagar la seña desde ahí. «Crear mi cuenta» con el mismo email → la ficha queda vinculada sin pedido al
  consultorio.

### Pagar turno y plan
- [ ] Pagos con plan en modo TOTAL, BOTH y PER_BOOKING (modo del consultorio y override del plan); turno con seña y
  resto; un pago en proceso; consultorio suspendido; política OFF (contacto). «Volver a <Consultorio>» desde `/pagar`
  (paciente → Pagos; invitado → gestión).
- [ ] **Pagar el plan** (staff: plan con precio → «Pagos del plan» → «Link de pago del plan», o el paciente desde Pagos):
  con el simulador o sandbox, los turnos del plan pasan a «Pagado con el plan». /cobros «Ver turnos cubiertos».
- [ ] Plan cobrado con la cuenta de un profesional A y sesiones atendidas por B: `/caja` del mes del pago (entra una
  vez, en la fila de la cuenta que cobró) y del mes de la sesión («A transferir a B» / «A recibir de A»).
- [ ] «Reintegrar» un pago del plan con sesiones realizadas sale deshabilitado antes de la 2FA.
- [ ] Inicio del consultorio con plan y deuda: «Tu tratamiento» y «Te falta pagar»; sin cobro online, el detalle dice
  «Valor del turno $ X · Lo pagás en el consultorio».

### Perfil, ajustes y 404
- [ ] Perfil: datos con y sin switches por consultorio; 5 domicilios («Quitá uno»); quitar el principal (sube el más
  viejo); CUIT con verificador mal; DNI con Monotributista. «Eliminar mi cuenta»: desde BC4 da de baja en el acto
  (ver QA «BC4»); `/privacidad#eliminar-cuenta` existe.
- [ ] Ajustes: aviso del mismo día con un consultorio que lo manda; barra fija/flotante y ocultar (recargar); cerrar
  sesión en todos lados.
- [ ] `/portal/xyz` → 404 del portal (no el del staff); `/portal/c/<slug>/xyz` → 404 dentro del consultorio.
- [ ] 360/390/768/1024 y reduced motion: sin scroll horizontal; a 1024, riel lateral; a 360 «Tratamiento» entero.

## F2 · «Lo paga la obra social» (12-nov-2026)

**Sin migración.** Nota en ARCHITECTURE «F2»; bordes en [AUDIT «Ronda F2»](AUDIT.md#ronda-f2). Local con
`npm run dev:local`, o en prod en un consultorio de QA con el push. Un paciente con OS del catálogo con arancel > 0 y
copago > 0, y un turno suelto UNPAID:

- [ ] 1. Agenda › turno › «Cobrar»: aparece «¿No lo paga el paciente?» + chip «Obra social». Elegirlo vacía el medio; el
  botón dice «Pasar a la obra social» y la nota «No entra plata…». Elegir un medio apaga el chip.
- [ ] 2. Confirmar: toast «Listo: lo cubre la obra social…»; la fila Copago dice «$ 0 · Lo cubre la obra social» +
  «Cobrar al paciente»; el tag de la agenda deja de decir «Por cobrar» (al refrescar o por realtime).
- [ ] 3. Recepción (modo de la agenda) y `/sala` › «Cobrar»: lo mismo; la fila sale del chip o carril «Por cobrar» al
  instante.
- [ ] 4. Facturación del paciente: el copago dice «Lo cubre la obra social» + «Cobrar al paciente»; la OS sigue
  «Pendiente» (y «Confirmar» para Facturación/Titular). «Pendiente de cobro» baja el copago.
- [ ] 5. «Cobrar al paciente»: el monto arranca con el copago que tenía; editarlo (p. ej. 1.500,50) → «Cobrar al paciente
  $ 1.500,50» → el turno vuelve a «Por cobrar» con ese monto. 0 o vacío: «Ingresá un monto mayor a $ 0.».
- [ ] 6. OS sin arancel (Configuración › Obras sociales en $ 0): en Facturación › «Cobrar» se ve el aviso amarillo con
  el link «Obras sociales de Configuración». En la agenda (el cable no trae el arancel) el chip aparece y, al confirmar,
  el aviso queda en el modal con el link.
- [ ] 7. No aparece en: Particular, sin cobertura, turno de plan, cobrado, con seña o link de MP, cancelado/ausente,
  profesional sobre un turno ajeno. Con la OS ya confirmada no aparece «Obra social», sí «Cobrar al paciente».
- [ ] 8. Doble clic en «Pasar a la obra social» / «Cobrar al paciente $ X»: un solo cambio (botón «Guardando…»).
- [ ] 9. Mobile (360): chip y botones a 44 px; los botones del modal se apilan.
- [ ] **Borde conocido (F2R-1):** pasar un turno a la OS y después cambiarle el paciente a uno Particular. Anotar que el
  turno queda sin «Por cobrar» y sin «Cobrar al paciente» (límite de esta versión; lo cierra 4B en el Bloque C).

## BC1 · Importar pacientes y Reportes (12/13-nov-2026)

**Con migración M30** (`bc_import_pacientes`). Diseño en ARCHITECTURE ADR-047 (Importar) y ADR-049 (Reportes);
hallazgos y defaults a confirmar en [AUDIT «Ronda BC1»](AUDIT.md#ronda-bc1). El E2E ya cubre el punta a punta del import,
NEEDS_REVIEW, retomar, deshacer con un turno, el gate por rol, la ficha y `/reportes` × General/Kine × Titular /
Profesional / Secretaria + Excel (`imp-importar`, `rep-reportes`). Esto es la pasada humana. Local con `npm run dev:local`
y un login real local (multi-rol), o en prod después del push y del `--post`, **en un consultorio de QA, nunca en TMP**
(salvo el ensayo y el import real del final, que se hacen con Martin).

**Solo datos sintéticos.** Nunca los archivos de `.docs/*.csv` / `*.xlsx` (datos reales de pacientes). El archivo de
prueba sale del generador del repo (6.231 filas con las mismas proporciones que el export real, todas inventadas):

```bash
npx tsx -e 'import {generateSynthImport,toDrappCsv} from "./tests/fixtures/patient-import/synth"; import {writeFileSync} from "node:fs"; writeFileSync("/tmp/synth-drapp.csv", toDrappCsv(generateSynthImport().rows))'
```

Para la planilla genérica: abrir ese CSV en Excel, dejar 20 filas, renombrar los encabezados a «Col1, Col2…» y guardar
como .xlsx.

### 🔴 P0 · Importar de punta a punta (Titular)
- [ ] Pacientes → «Importar pacientes» (botón de la cabecera, no en el nav) → «Cómo funciona» se entiende. Subir
  `/tmp/synth-drapp.csv`: sube en el acto, reconoce drapp y va directo a la vista previa (sin paso de columnas).
- [ ] Vista previa: pestañas Nuevos · Unificados · Completar vacíos (campo por campo, sin «Id del sistema anterior») ·
  Reactivar · Conflictos · Errores y advertencias, con conteos; 50 por página. Con conflictos sin decidir, «Importar» está
  bloqueado y la barra dice cuántos faltan con «Ver conflictos».
- [ ] «Aceptar sugerencias» decide todos; un conflicto decidido a mano («Quedarse con este», «Crear sin DNI», «Separar»)
  se guarda al tocar y sobrevive a recargar. Doble clic: un solo cambio.
- [ ] Obras sociales: «Vincular» a una existente, «Crear vinculada a <obra del catálogo>» (aviso de copago $ 0) y
  «Dejar como texto». Asignación: un profesional o «Consultorio común».
- [ ] «Importar» pide confirmación → barra «Importando… N %» → «Qué se importó» con «Hasta el <fecha>» para deshacer y
  «Descargar reporte». Los totales de la barra antes de importar coinciden con «Qué se importó» (nuevos + conflictos
  decididos).
- [ ] El reporte CSV abre bien en Excel (tildes correctas) y **no** tiene nombres, DNI, teléfonos ni emails: fila, id del
  sistema anterior, resultado, motivos y campos completados.
- [ ] Ninguna campana ni push por paciente durante el import.

### Planilla genérica, topes y gate
- [ ] La planilla .xlsx con «Col1, Col2…» pide columnas y muestra hasta 3 ejemplos por columna; Nombre y Apellido son
  obligatorios; «No importar» deja una columna afuera.
- [ ] Un archivo de más de 4 MB, un .txt o un .xlsx roto: mensaje claro, sin pantalla de error. Siete subidas en una hora:
  la séptima avisa el límite.
- [ ] Recargar a mitad de «Importando…» y de un deshacer: `/pacientes/importar` ofrece «Retomar» y termina sin duplicar.
- [ ] Con un borrador abierto, otra pestaña no puede empezar otro import; «Descartar importación» lo libera.
- [ ] Co-titular: importa igual que el Titular. Administrador/a o Profesional **con** «Configuración», Secretaria y
  Facturación: no ven el botón; `/pacientes/importar` dice «Solo el titular o un co-titular…»; un link a un lote los
  devuelve a Pacientes. Soporte de Plataforma: tampoco (default IMP-UP-1, revertible).

### Deshacer y reimportar
- [ ] Antes de deshacer, darle un turno a uno de los importados comunes: queda asignado al profesional del turno (el
  primer turno lo asigna) y la actividad de la ficha lo dice.
- [ ] Editar a mano otro importado (p. ej. el email).
- [ ] «Deshacer importación» pide confirmación → «Qué se deshizo»: los no modificados pasan a Archivados con «Import
  deshecho»; «Se mantuvieron» lista al del turno («Tiene turnos») y al editado («Se modificó después de importarlo»), sin
  contar dos veces al mismo paciente. Los «Completar vacíos» no se revierten.
- [ ] La ficha de un «Import deshecho»: chip gris «Import deshecho», «Reactivar» visible y **sin** «Agregar turno».
- [ ] Con otro lote abierto (subir un archivo y dejarlo en borrador), el lote confirmado no ofrece «Deshacer»: dice «Hay
  otra importación abierta…» con «Ir a la importación abierta».
- [ ] Reimportar el mismo CSV: los «Import deshecho» aparecen en «Reactivar» (no como nuevos ni duplicados) y al
  confirmar vuelven a la lista.
- [ ] Pasados 7 días (o con un lote viejo de QA), «Deshacer» ya no está y, después de la purga, el reporte ya no se
  descarga.

### Pacientes: filtros, asignar en lote y ficha
- [ ] `/pacientes?origen=importados`, `?dni=falta` y `?asignado=comun`: la lista se acota, el panel de filtros **no** se
  abre solo y los filtros activos se ven como chips al lado del botón. Chip «Falta DNI» en las filas sin DNI.
- [ ] «Asignar a…» en lote (escritorio): elegir varios → un profesional o «Consultorio común» → la columna cambia y la
  actividad dice «Asignado en lote…». Más de 200: no deja. A 1024 con modo tablet y en el celular no está (ZB-24): se
  reasigna de a uno con el «⋯».
- [ ] Alta y edición de paciente (Titular y Secretaria): «Sexo» (Sin especificar / Femenino / Masculino / X / Prefiero
  no decir), «Otros teléfonos» y «Otros emails» (hasta 5; lo escrito sin tocar «Agregar» se guarda igual). Dos pacientes
  con el **mismo** teléfono o email se guardan (familias). El mismo DNI con y sin puntos: «Ya existe un paciente con ese
  DNI en este consultorio (puede estar en Archivados).».
- [ ] Ficha: Sexo al final de los datos, otros contactos con `tel:` / `mailto:`; «Prefiero no decir» no se muestra. La
  pestaña «Datos» de la Secretaria muestra Sexo, otros contactos y «Falta DNI».
- [ ] Turnero con el celular de un familiar ya cargado: crea la ficha nueva con ese celular (no la deja afuera).

### Reportes por rol y Excel
- [ ] Titular: «Ingresos y caja» (sin pacientes archivados, el total coincide con `/caja` e Ingresos del mismo mes, con
  señas online, pagos online, cobrado en el consultorio y obras sociales; con archivados, ver «DEC»), «Turnos y ausentismo», «Pacientes» y «Por cobrar y obras sociales». Mes,
  trimestre, año y rango (> 366 días avisa el recorte); las flechas y el selector de profesional; la comparación con el
  período anterior («+12%», «Sin datos antes», ausentismo en puntos).
- [ ] Profesional: «Tus números» (su plata y su reparto, montos sin cortar) y «Consultorio» sin plata ni nombres de
  colegas. Secretaria: sin «Ingresos y caja»; «Por cobrar» en conteos. Facturación: todo con plata.
- [ ] Los pacientes importados **no** cuentan como «nuevos» del mes; un paciente archivado no aparece en las listas.
- [ ] «Descargar Excel» (Titular, Profesional, Secretaria): abre en Excel y en Numbers; una hoja por bloque; montos como
  número con «$», fechas como fecha; la Secretaria sin hoja de plata. Cinco descargas en un minuto: la sexta avisa.
- [ ] Un consultorio en solo lectura (suscripción vencida) igual baja el Excel.
- [ ] Revocar «Reportes» desde Plataforma: desaparece del nav y `/reportes` muestra el muro.
- [ ] 390 y 1024: sin scroll horizontal; «Miércoles» entero; el mes se elige con un desplegable en castellano (también
  en Safari de escritorio); la tabla de obras sociales scrollea y se puede enfocar.

### Prod (después del push de BC1, plan §34.7)
- [ ] **Ensayo:** en el consultorio de TMP, con Martin, subir el CSV real (no el XLSX: no trae el id de drapp) y mirar la
  vista previa; esperado ~4.615 DNI distintos, ~150 conflictos y ~900 «Falta DNI». **«Descartar»** (solo tocó staging).
- [ ] **Import real** con el Titular de TMP: conteos, 10 pacientes revisados a mano y el reporte guardado. Deshacer
  disponible 7 días.

## F1 · Ejercicios con fotos 4:5, galería y compartir (13-nov-2026)

**Con migración M31** (`bc_ejercicios`) y el bucket `exercise-media` listo antes ([EXTERNAL-CONFIG §0.21](EXTERNAL-CONFIG.md#f1)).
Diseño en ARCHITECTURE ADR-051; hallazgos, defaults D-EJ y decisiones en [AUDIT «Ronda F1»](AUDIT.md#ronda-f1). El E2E
(`ej-ejercicios`, `@390` y `@tablet`) ya cubre crear con 3 fotos, recortar con el teclado, ordenar, epígrafe, borrar,
compartir con peso y descanso, copiar y WhatsApp, `/e/` anónimo con headers, OG y 404 idéntico, impresión en Chromium,
portal, regenerar, desactivar y quitar. Esto es la pasada humana, **sobre todo en dispositivos reales** (el Storage del
fake no firma: las fotos de verdad se ven solo con Supabase). En prod, en un consultorio de QA, nunca en TMP.

### 🔴 P0 · Crear un ejercicio propio con fotos
- [ ] **Celular (iPhone y Android):** Biblioteca → «Nuevo ejercicio» con video de YouTube, peso 2,5 kg y descanso 60 s →
  «Listo» → «Agregar fotos» abre el editor solo. Elegir 3 fotos de la galería **y** una sacada con la cámara en el
  momento: entran centradas en la bandeja; un HEIC del iPhone llega como JPEG (el selector lo convierte) o avisa claro.
- [ ] **Recorte:** tocar una foto → arrastrar para encuadrar, **pellizcar** para acercar y el slider de zoom (fácil de
  agarrar con el dedo). El texto de ayuda dice «pellizcá» en el celular y «rueda o + / −» en la compu.
- [ ] **Compu (Chrome y Safari):** lo mismo con mouse y teclado (flechas, `+`, `−`, `0`). Una foto apaisada se recorta a
  4:5; una de menos de 480 px de ancho avisa «No sirve» con el nombre del archivo.
- [ ] Suben de a una con su progreso; el Drawer **no** se cierra con la primera; cerrar (X, Esc o fondo) con fotos en la
  bandeja pide confirmación; «Guardar cambios» con fotos sin subir avisa «Tenés N fotos sin subir…».
- [ ] **Reordenar** con el asa (arrastre con el dedo en la grilla de 3 y con el mouse) y con «Antes / Después»; la
  animación acompaña y con «Reducir movimiento» del sistema el cambio es instantáneo.
- [ ] **Epígrafe** (opcional, hasta 140): sin «Paso 1:» (el número lo pone la galería). Borrar una foto pide
  confirmación. Recargar: orden y epígrafes persisten. Once fotos: la undécima no entra.
- [ ] **Detalle:** galería arriba (4:5 exacto, el vecino asoma en el celular, puntos y «Paso n de N»), video debajo,
  chips «2,5 kg», «Descanso 60 s» y «Propio». Lightbox: abre, swipe entre pasos, pinch-zoom nativo, Esc o la X cierran.
- [ ] **Editar** nombre, video, peso y descanso → se guarda; con otra pestaña que guardó antes, avisa «cambió…» sin pisar.
  **Archivar** pide confirmación y lo saca de la grilla. La Secretaria no ve «Nuevo ejercicio», «Editar» ni «Agregar
  fotos» (decisión 3, DEC).

### 🔴 P0 · Compartir con el paciente
- [ ] Ficha del paciente → Ejercicios → compartir el propio: peso y descanso **precargados** del ejercicio; cambiarlos a
  5 kg / 90 s («1 min 30 s»). El cajón queda en «Compartir» con el aviso de que el link muestra la indicación.
- [ ] **Copiar link** (también en Safari), **Enviar por WhatsApp** (abre WhatsApp al celular del paciente con «Hola
  {nombre}, te comparto el ejercicio…»; sin celular, WhatsApp sin destinatario), **Compartir…** (hoja nativa del celular;
  en la compu no aparece), **Abrir** e **Imprimir**.
- [ ] **Imprimir** desde el cajón: abre `/e/<code>` en otra pestaña y lanza la impresión sola (en **iOS Safari** puede
  pedir un toque: si no imprime, queda la página con su botón). En el papel salen **todas** las fotos (también las de los
  costados, en **Safari y Firefox**), sin flechas ni puntos, y recargar no vuelve a imprimir.
- [ ] **Vista previa en WhatsApp:** pegar el link en un chat → imagen con la primera foto (ver «DEC»), «{ejercicio} ·
  {consultorio}» y una descripción **sin** el nombre del paciente ni la frecuencia.
- [ ] **Regenerar link:** el viejo da «Este ejercicio ya no está disponible» en el acto y el nuevo anda. **Desactivar
  link:** lo apaga. **Quitar** el compartido avisa que el link deja de andar y lo apaga.

### Link público `/e/<code>` y portal
- [ ] Sin sesión, en el celular: consultorio, ejercicio, galería, «Cuánto hacer» (5 kg · Descanso 1 min 30 s), video y
  «Cómo se hace»; ni nombre del paciente ni del profesional. A 390 sin scroll horizontal.
- [ ] Un código inventado, uno con un carácter de menos y uno revocado muestran **exactamente la misma** página.
- [ ] **Archivar la ficha del paciente** → su `/e/<code>` da la misma página de no disponible; **restaurarla** lo revive.
- [ ] Portal del paciente (`/portal/c/<slug>/ejercicios`): miniatura 4:5 con «3 fotos»; el detalle muestra galería →
  título → chips de peso y descanso → video → pasos. Al quitar el compartido desaparece del portal.
- [ ] Un ejercicio **global** compartido por link muestra la media del catálogo (aceptado, EJ-PUB-H1).

## DEC · Decisiones de Martin del 13-nov (sin migración)

Sobre BC1 y F1, en el mismo push. Detalle en [AUDIT «Ronda F1»](AUDIT.md#f1-dec) y [«Ronda BC1»](AUDIT.md#bc1-dec). Sin
build ni E2E en las sesiones: lo visual se mira acá (y en el gate DEC-ZG).

### 🔴 P0 · Vista previa del link y colores del consultorio (celular real)
- [ ] Subir una foto a un ejercicio propio → compartir el link por WhatsApp (iPhone Safari y Android Chrome): la vista
  previa trae **la foto** (con nombres y colores si es lisa; si no, la foto sola sobre su fondo desenfocado) y el título
  «{ejercicio} · {consultorio}». **Reordenar** las fotos y volver a compartir (link nuevo o chat nuevo): usa la nueva
  primera.
- [ ] Un ejercicio **sin fotos** → vista previa «mockup» prolija con el nombre del ejercicio, el consultorio y sus colores.
- [ ] `/e/<code>` en un consultorio con paleta coral, violeta o tmp: fondo y botones con sus colores, texto legible; un
  código inventado sigue mostrando la página genérica (sin colores del consultorio).
- [ ] iPhone: elegir 8-10 fotos juntas en el editor; ninguna falla por memoria (DEC-REV-5).

### Galería, alta y selects
- [ ] Galería (biblioteca, portal y `/e/`), con mouse y con el dedo: en la primera foto «anterior» se ve apagada y no hace
  nada, en la última «siguiente» igual; en el lightbox lo mismo y tocar la flecha apagada no lo cierra; con una sola foto no
  hay flechas. Con Enter en «siguiente» hasta el final, el foco no se pierde.
- [ ] Secretaria (y Facturación): en `/biblioteca` y `/terapia-manual` no aparece «Nuevo ejercicio»/«Nueva maniobra», ni en
  el estado vacío. Titular, Profesional y co-titular siguen creando.
- [ ] Selects y búsquedas a 1440, 1024 y 390: el chevron queda a ~16 px del borde derecho (14 en los chicos) y el texto
  largo se corta antes; la ✕ de las búsquedas y el ojo de la contraseña con aire. A 360 px, las filas con fecha + dos
  selects de hora (bloqueos, horarios) no se rompen (DEC-SEL-H1).

### Import y Reportes
- [ ] Deshacer un import: confirmación, motivos y reporte CSV dicen «modificado» («Se modificó después de importarlo»,
  «Se modificó su obra social»); en ningún lado «tocado».
- [ ] `/reportes` (Titular), con un paciente archivado que cobró en el mes: «Ingresos y caja» da menos que `/caja` Mes
  por exactamente esos cobros y dice «No incluye lo cobrado a pacientes archivados (Caja sí lo cuenta).»; el Excel lo
  dice en el encabezado de «Ingresos y caja». Restaurar al paciente: vuelve a contar.

## HCR · Historia clínica por registro (BC2, 13/14-nov-2026)

**Con migración M32** (`bc_hc_por_registro`): va después de M31, fuera del horario del turnero, con el mensaje a TMP
**antes** y deploy → `--post` → push en la misma ventana ([RUNBOOK «M32 en prod»](MIGRACIONES-RUNBOOK.md)). Modelo en
ARCHITECTURE ADR-046 y [SECURITY §1.1](SECURITY.md); hallazgos y decisiones en [AUDIT «Ronda BC2»](AUDIT.md#ronda-bc2).
Lo cubren ya la matriz de 15 actores con centinelas (`tests/integration/hcr-*`, 3 roles) y el E2E `hcr-registro`
(compartir una ficha y cortarla, «Quién la ve», Titular que atiende y Titular sin agenda, suplente pendiente y confirmar,
custodia con 2FA, a 390): esto es la pasada humana **con los usuarios reales de TMP**, el día siguiente al deploy.

**Cómo, sin tocar datos de pacientes que no corresponda:** cada persona entra con **su** login, en su compu o celular,
con Martin al lado. Lo que solo **mira** se hace sobre pacientes reales. Lo que **escribe** (compartir, confirmar,
transferir) lo hace el profesional sobre **sus** pacientes como uso normal y se deshace al final («Dejar de compartir»;
un grant revocado queda en el historial, no se borra); la custodia y lo que no sea uso normal se prueba en el
consultorio de QA (`scripts/qa-tenants.ts`) con los mismos roles. Nunca crear ni mover turnos en TMP. Roles: **P1** y
**P2** (dos profesionales con pacientes y fichas propias), **Titular** (atiende), **co-titular** (si TMP lo tiene),
**Secretaria**, **suplente** (alguien que atiende sesiones de un plan de P1) y, para la custodia, un profesional que ya
no atiende (en QA).

### 🔴 P0 · Nadie ve lo que no es suyo
- [ ] **P2** abre un paciente de P1 que también atiende (tiene turno con él): ve datos y turnos, en «Historia clínica»
  solo sus fichas (o «Todavía no tenés fichas de este paciente ni te compartieron ninguna.»); **ninguna** ficha, archivo,
  diagnóstico ni nota de P1. En Resumen, «Mi diagnóstico» es el suyo; los de P1 no aparecen.
- [ ] **Titular** (y **co-titular**): en un paciente de P1, ve datos, cobertura y turnos, pero **no** las fichas, archivos,
  diagnóstico ni notas de P1. La pestaña «Historia clínica» no muestra un número que delate fichas ajenas. «Descargar
  historia clínica (PDF)» trae solo lo suyo.
- [ ] **Titular**: en la agenda y en el drawer de un turno de P1, sin título, descripción ni notas de ese turno; en
  Seguimiento de un plan de P1, la tarjeta «Las notas del plan las ve y las escribe el equipo del plan.», sin texto.
- [ ] **Secretaria**: perfil administrativo sin «Compartir mi historia clínica con…» y con «La historia clínica la
  escribe cada profesional que lo atiende y no se ve desde acá.»; agenda, Recepción y drawer sin texto clínico;
  Actividad del paciente sin «Ficha cargada» ni «Compartió su historia clínica».
- [ ] **P1**, **P2** y **Titular** en Actividad de un paciente compartido: solo ven los eventos de fichas que ven.
- [ ] **Lo que ya estaba compartido sigue:** quien tenía un paciente compartido antes del deploy ve la HC **del profesional
  a cargo** de ese paciente (y no la de otros autores). Si TMP usaba «Todo el consultorio», ahora ve los datos de todos,
  no la HC.

### 🔴 P0 · Compartir y dejar de compartir
- [ ] **P1**, en una ficha suya: «Quién la ve: Solo yo» → «Compartida con…» → elige a **P2** → la línea dice «Compartida
  con <P2>». **P2** (recargando) ve **esa** ficha con «Compartida con vos» y ninguna otra de P1.
- [ ] **P1** → «Quién la ve» → «Dejar de compartir» (confirma antes) → **P2** recarga y la ficha desapareció.
- [ ] **P1**, en el paciente: «Compartir mi historia clínica con…» → **P2** → P2 ve todas las fichas, archivos y el
  diagnóstico de P1 de ese paciente, también una ficha nueva que P1 cargue después. **P2** no puede enmendar ni anular
  las de P1 (no le aparece el menú). «Dejar de compartir» pregunta dos veces (el atajo y, aparte, lo compartido uno por
  uno) y corta lo elegido. P2 recibe el aviso «Te compartieron un paciente».
- [ ] **P1** sube un archivo con «Compartida con… P2»: P2 lo ve con «Cargado por <P1>». P1 ya no puede eliminarlo («Se
  compartió: queda en la historia clínica»), aun después de dejar de compartirlo.
- [ ] En la lista de destinatarios no aparecen la Secretaria, Facturación ni el Titular que no atiende.
- [ ] A 390 (celular de P1): el panel «Compartir mi historia clínica con…» se lee entero y «Dejar de compartir» se toca;
  en la ficha rápida, «Más datos · Quién la ve: Solo yo».

### Plan compartido y suplente
- [ ] **P1** (responsable de un plan) → «Seguir el plan con…» → elige a **P2** → «Equipo del plan» muestra a los dos; P2
  ve y escribe las notas del plan y de las sesiones.
- [ ] El **suplente** carga notas, dolor y esfuerzo en **su** sesión del plan de P1: queda «Pendiente de confirmar»; no ve
  las otras sesiones clínicas ni las notas del plan.
- [ ] **P1** abre esa sesión en Seguimiento: «La cargó <suplente>, que no es del equipo del plan. Revisá lo que cargó y
  confirmalo.» → «Confirmar» → el tag desaparece. En la línea de tiempo del perfil también se ve «Pendiente de confirmar»
  hasta confirmar.
- [ ] **Titular** (no es del equipo): ve el plan (sesiones, fechas, cuota, saldo, título) y lo gestiona, pero no las
  notas; si intenta editar el nombre, el campo de notas no aparece.

### Custodia (consultorio de QA)
- [ ] **Titular** con 2FA → Configuración → Usuarios → «Historia clínica de quien ya no atiende»: ve solo conteos del que
  se fue (suspendido); «Pasa a» = P2 → «Transferir historia clínica» pide confirmar y el código de 2FA. El Titular sigue
  sin ver el contenido.
- [ ] **P2** ve las fichas del que se fue, como custodio puede anular y enmendarlas, y la ficha indica que la ve por custodia.
- [ ] **Reactivar** al que se fue: el confirm avisa «Si su historia clínica quedó a cargo de otro profesional, vuelve a ser
  solo suya.»; después, P2 ya no ve sus fichas. Lo mismo con el cambio de rol a Profesional y con «Atiendo pacientes» =
  sí del Titular («…vuelve a ser solo tuya.»).
- [ ] Sin 2FA, la tarjeta pide activarla; la Secretaria no ve la tarjeta.

### Turnos (consultorio de QA), Configuración y export
- [ ] **P2** crea un turno para un paciente de P1: el título se autocompleta con el diagnóstico **de P2** (o vacío), nunca
  con el de P1. Un turno nuevo para otro profesional no muestra campos de texto.
- [ ] **Titular** intenta cambiar el paciente de un turno de P1 con texto: «Este turno tiene datos clínicos: pedile al
  profesional que lo cambie».
- [ ] Configuración → General: «¿Quién ve los datos de cada paciente?» con «Todo el consultorio ve los datos de los
  pacientes. La historia clínica es siempre de quien la escribe.»; ampliar pide confirmación.
- [ ] Configuración → Exportar (Titular con 2FA): el JSON trae toda la HC, de todos los profesionales, más permisos,
  resúmenes y confirmaciones; los ejercicios compartidos sin el código del link. Pasado el tiempo de inactividad, la
  descarga no sale.
- [ ] Portal del paciente: igual que antes (solo «Documentos» compartidos).

## BC3 · Cargos por ausencia, plazos y seña por profesional, regla del portal, Reportes+ y 4B (14-nov-2026)

**Con migración M33** (`bc_cargos_ausencia`). Va después de M32, fuera del horario del turnero y con
`pre.M33.liveHolds` = 0. El orden es `--pre` → backup → deploy → `--post --f2-deferred=<n>` → push → mensaje a TMP
([RUNBOOK «M33 en prod»](MIGRACIONES-RUNBOOK.md)). El modelo está en ARCHITECTURE ADR-048 (con las enmiendas de
ADR-040/044 y la nota de ADR-033). Los hallazgos y decisiones están en [AUDIT «Ronda BC3»](AUDIT.md#ronda-bc3).

Ya corren en el gate:
- la suite `aus-*` (integración, 3 roles: rastro, multa, cargo, la mayor, `feePrompt`, plata, MP, portal, carreras, 4B,
  Reportes+ y ataques de ZA);
- el E2E `aus-staff` / `aus-portal` / `aus-4b` (`[AUS-E2E1..6]`, MP falso).

Esto es la pasada humana **con los usuarios reales de TMP**, el día siguiente al push. Cubre lo que el E2E no ve: el
realtime real (AUS-E2E-H2), el mail y WhatsApp reales, y el celular del paciente.

**Cómo, sin tocar datos que no corresponda.** La multa nace **apagada** (D-AUS-22), así que nada cambia en TMP hasta que
alguien la prende.
- En **TMP** solo se **mira**: Configuración, «Mi agenda», el aviso del turnero y Reportes. Cada profesional configura
  lo suyo como uso normal y con Martin al lado.
- Todo lo que **escribe** (marcar Ausente, cancelar tarde, cobrar, perdonar, generar, pagar, cancelar desde el portal,
  4B) se hace en el **consultorio de QA** (`scripts/qa-tenants.ts`), con los mismos roles, con MP en sandbox o el modo
  que tenga prod, y con un paciente de prueba con email propio.
- Nunca crear, mover ni cerrar turnos en TMP.

Roles:
- **Titular**;
- **P1** (profesional con MP conectado);
- **P2** (profesional sin override);
- **Secretaria**;
- **paciente** con cuenta del portal;
- **invitado** (reserva del turnero sin cuenta, con el link de gestión).

### 🔴 P0 · Staff marca Ausente y contesta
- [ ] (QA) La multa del consultorio está prendida: fija $5.000, por ausente y por tardía, con link de MP. P1 marca
  **Ausente** un turno CONFIRMED suyo desde el drawer. **Después** de guardar sale «¿Cobrar cargo por ausencia de
  $ 5.000?» con «Queda como deuda del paciente…». Con «Cobrar», el toast dice el cargo y la sección «Cargo por ausencia»
  del turno queda «Por cobrar».
- [ ] Mismo flujo con un turno que tenía seña de $3.000 pagada por MP: la línea dice «Se descuenta la seña de $ 3.000:
  quedan $ 2.000». El cargo queda por $2.000 y en Caja no entra plata nueva por la parte de la seña. Con una multa ≤ la
  seña, el cargo nace «Cobrado» con la seña y la línea dice que la seña queda retenida.
- [ ] Cerrar el diálogo con Esc o tocando afuera = «No cobrar»: el turno queda Ausente sin cargo, y la sección ofrece «Sin
  cargo. Podés generar uno de $X hasta el <fecha>».
- [ ] Cancelar un turno **a tiempo** no pregunta. Cancelarlo **tarde** (dentro del plazo) sí pregunta. Un turno de plan,
  uno de invitado o uno que no estaba CONFIRMED nunca preguntan.
- [ ] El paciente recibe el **mail** del cargo (sin servicio, profesional ni diagnóstico) con el link. Abrir el link:
  `/pagar/…` muestra el consultorio y el concepto «Cargo por ausencia del turno del …», **sin** «A nombre de <P1>».

### 🔴 P0 · Secretaria
- [ ] La Secretaria marca «Ausente» en Recepción. Contesta el mismo diálogo, también con «No cobrar».
- [ ] Con un cargo pendiente, Recepción muestra el chip **«Debe $X»** en la fila (escritorio) y en la card (tablet y
  celular). «Por cobrar» lo cuenta una vez por paciente, y la sección «Ausentes» plegada dice «· Debe $X». En /sala
  aparece en «Lista y panel» y en «Flujo», con el panel «Por cobrar». La grilla de `/agenda` **no** lo muestra.
- [ ] Tocar el chip abre el cobro: pide el medio de pago y el botón dice «Cobrar $ 5.000». Al cobrar desaparece el chip,
  y Caja y Reportes (a) lo muestran en la fila de **P1**.
- [ ] La Secretaria ve «Registrar cobro», «Reenviar link» y «Copiar link», pero **no** «Perdonar» ni «Generar cargo».
  Si intenta «Deshacer Ausente» sobre un cargo que no creó ella: «solo el profesional del turno o el Titular pueden
  reactivarlo». Si el cargo lo creó ella (error de dedo), puede deshacerlo.

### Perdonar, generar, anular y reactivar
- [ ] P1 (o el Titular) **perdona** un cargo pendiente: el confirm explica qué pasa con la seña y el cargo queda
  «Perdonado». La seña vuelve a poder imputarse o reintegrarse desde Cobros.
- [ ] P1 **genera** un cargo en un Ausente sin cargo dentro de los 30 días. Pasados los 30 días ya no se ofrece.
- [ ] Un cargo cobrado a mano → «Anular cobro» → vuelve a «Por cobrar». Reactivar el turno con el cargo cobrado se
  rechaza con «Anulá el cobro del cargo antes de reactivar». Con el cargo pendiente, reactivar lo perdona solo.
- [ ] Facturación del paciente: la línea del cargo bajo el copago y «Cargos percibidos» en el resumen. Sobre una seña
  retenida por el cargo **no** se ofrece «Imputar o reintegrar», y un turno cancelado o ausente no muestra «Por cobrar» del
  copago.

### 🔴 P0 · Link y pago
- [ ] El paciente paga el link del mail con MP. **Sin recargar**, la sección del turno pasa a «Cobrado · Mercado Pago» por
  realtime (Supabase real). Caja lo muestra en «Pagos online». Cobros lo rotula «Cargo por ausencia» / «Cargo del turno».
- [ ] Portal › Pagos del paciente: sección «Cargos» con «Pagar», y «Te falta pagar» incluye el cargo. Si solo hay
  cargos, no aparece el desglose de una fila. «Pagar» abre MP y, al volver, el cargo queda pagado.
- [ ] Pagar el mismo cargo dos veces (por el link y por el portal): el segundo pago deja una campana al dueño de la
  cuenta y no se reintegra solo. El reintegro de MP del pago del cargo lo deja «Perdonado» (reintegrado).
- [ ] «Reenviar link» desde la sección da un link nuevo, y el anterior deja de servir.

### 🔴 P0 · Portal: cancelar tarde con y sin penalidad
- [ ] **Sin seña ni multa**, a menos del plazo: el detalle del turno **no** tiene botón de cancelar. Muestra el mensaje
  armado («Hola, necesito cancelar mi turno del …», sin servicio ni profesional), «Copiar mensaje», un solo WhatsApp que
  abre con el mensaje y el teléfono. Lo mismo para el invitado por el link de gestión.
- [ ] **Con seña y/o multa**, a menos del plazo: «Cancelar igual». La hoja dice «Perdés la seña de $X», «se te cobra un
  cargo de $Y» y «En total, $Z». Al confirmar:
  - el turno queda cancelado sin reintegro;
  - el cargo se crea solo y la isla dice «Te quedó un cargo de $X: lo podés pagar en Pagos», con «Ir a Pagos»;
  - el invitado lee «el consultorio te dice cómo pagarlo».
  Al recargar, el bloque del cancelado ya no nombra el cargo (ZG-2), pero Pagos sí lo muestra.
- [ ] **A tiempo:** cancela y la seña se reintegra sola, como antes.
- [ ] Turno de **plan**: sigue con «Avisar que no puedo ir», sin cancelar.
- [ ] El **Inicio** del portal con un cargo pendiente: dice «Tenés un cargo pendiente de $X para pagar.» con link a
  Pagos (ZB-13, resuelto en CZ; ítem 7 de QA «CZ»).
- [ ] Del lado del staff: el turno cancelado tarde por el paciente queda con el cargo y la campana de la cancelación.

### Configuración y «Mi agenda» (en TMP solo mirar; editar en QA)
- [ ] Configuración › General: «Portal del paciente» explica la regla nueva (Cancelar igual / WhatsApp; Avisar solo en
  planes; los plazos pueden ser por profesional). Debajo están «Cargo por ausencia» (nace apagado; fijo o %, por ausente
  y/o tardía, link de MP solo con cobros online, «si lo apagás, tampoco se cobra en los turnos ya dados») y «Por
  profesional» (resumen + «Personalizar»).
- [ ] «Así lo ve el paciente» dice «Ese cargo incluye la seña: no se suman» cuando hay seña y multa.
- [ ] «Mi agenda» de P1: sección «Cancelaciones, seña y cargo por ausencia» después de «Turnero online». P1 elige
  «Propio» para el plazo, la seña o la multa y guarda. Con «Usar el del consultorio», hereda. A 390, los radios y el select
  («Opcional» / «Obligatoria») se leen bien. Un profesional REQUIRED sin MP conectado ve el aviso.
- [ ] El turnero de P1 muestra **su** aviso (plazo, seña y multa; el % en pesos si el precio es público). En un servicio
  sin pago online, no promete la seña. Lo mismo en `/ok`, el mail de confirmación, el detalle del portal y el link de
  gestión.

### Reportes
- [ ] (b) «Cancelaciones tardías» con «Se registran desde <fecha>» (o «—» sin rastro), y la columna «Tardías» por
  profesional.
- [ ] (a) «Cargos por ausencia» es un desglose (a mano / MP / con seña) que **no** suma al total. Σ (a) = Caja = Ingresos.
- [ ] (d) «Cargos por ausencia pendientes» por antigüedad, con el hint «sin lo que ya cubrió la seña».
- [ ] El Profesional ve solo su plata y sus cargos. La Secretaria ve conteos, sin montos. El Excel trae las mismas filas.

### 4B · obra social que paga distinto (consultorio de QA)
- [ ] Recepción pasa el copago de un paciente con OS a «Obra social». El Titular (`billing.manage`) → drawer «Lo cubre la
  obra social» → «Confirmar pago de la obra social». El modal muestra «Esperado $X: arancel $A + copago que tomó la obra
  social $C».
- [ ] Escribir menos que lo esperado → «Cobrar la diferencia al paciente ($D)» sale tildada → confirmar → el turno queda
  «Por cobrar» $D. Cobrarlo en Recepción: Caja = OS pagada + D.
- [ ] Destildada → la OS queda confirmada y la diferencia no se cobra. Si el paciente ya debía una diferencia anterior,
  el modal avisa «El copago pendiente del paciente pasa a $Y».
- [ ] Facturación: «Confirmar» abre el mismo modal; «Desconfirmar» pregunta si había monto y lo borra. Reportes (d):
  «Pendiente de la OS» suma el copago que tomó la OS.

## BC4 · Archivados: en la app nada se borra en duro (14-nov-2026)

**Con migraciones M34** (`bc_archivados`, aditiva) **y M35** (`bc_archivados_unicos`, 4 únicos pasan a parciales de
vivos). Van juntas, después de M33, fuera del horario del turnero y con `pre.M35.collisions` = 0. El orden es `--pre` →
backup → deploy → `--post` → push → mensaje a TMP ([RUNBOOK «M34+M35 en prod»](MIGRACIONES-RUNBOOK.md)). El modelo está
en ARCHITECTURE ADR-050. Los hallazgos y decisiones están en [AUDIT «Ronda BC4»](AUDIT.md#ronda-bc4).

Ya corren en el gate:
- la suite `arc-*` (integración, 3 roles: M34/M35, núcleo, cada área, permisos, choques, cuenta del paciente y los
  ataques de ZA) y el guard estático `arc-no-hard-delete`;
- el E2E `arc-archivados` (`[ARC-E2E1..7]` + `[ARC-E2E6b]`, con la cuenta del portal y Plataforma con el GoTrue falso).

Esto es la pasada humana **con los usuarios reales de TMP**, el día siguiente al push. Cubre lo que el E2E no ve: el ban y
la revocación de sesiones en Supabase real, el mail de la baja, el celular del paciente y la densidad de la pestaña con
datos reales.

**Cómo, sin tocar datos que no corresponda.** Archivar se restaura, pero archivar un turno **vivo lo cancela y avisa**.
- En **TMP**, con los usuarios reales y Martin al lado, se archiva y se restaura **solo lo creado para la prueba**: un
  servicio «QA BC4», una obra social «QA BC4», una excepción futura, una plantilla, un ejercicio propio y un archivo de
  prueba en un paciente de prueba. Nunca un turno real, un miembro real ni la cuenta de un paciente real.
- Turnos, equipo, choques y la cuenta del portal se prueban en el **consultorio de QA** (`scripts/qa-tenants.ts`), con
  los mismos roles y un paciente de prueba con email propio.

Roles:
- **Titular**;
- **P1** y **P2** (profesionales);
- **Secretaria**;
- **paciente** con cuenta del portal (consultorio de QA);
- **superadmin** con 2FA (Plataforma).

### 🔴 P0 · La pestaña y los permisos
- [ ] Configuración › «Archivados» (antes de «Soporte»): «Lo que se archiva no se borra: queda acá y lo podés restaurar
  cuando quieras.». Chips con contador (los de 0 no salen), «Cargar más» a los 50, cada fila con «Archivado el dd/mm por
  X» y [Restaurar] o el motivo debajo.
- [ ] Titular: ve todos los tipos salvo los **archivos de otros profesionales** (C-HCR2). P1: sus turnos, sus archivos,
  sus servicios propios y sus excepciones. Secretaria: turnos de todos y bloqueos. Facturación: no ve la pestaña.
- [ ] «Pacientes archivados» es un link a `/pacientes?filter=archived` (no hay lista propia).
- [ ] Como soporte (superadmin «Entrar como soporte»): la lista se ve **sin** [Restaurar], con la línea que lo explica.
- [ ] A 390: elegir un chip lleva a la lista; sin scroll horizontal. A 1024 con modo tablet, los botones no se cortan.

### 🔴 P0 · Turnos (consultorio de QA)
- [ ] Drawer de un turno CONFIRMED → «Eliminar turno» (antes «Archivar turno», HF-ARC 29-nov): el confirm dice que **se cancela, con los mismos avisos que al
  cancelarlo**, y que si se restaura vuelve cancelado. En `/agenda` el toast **no** trae [Deshacer]. El turno desaparece
  de la agenda, el Mes, la ficha, el portal del paciente y Reportes.
- [ ] Configuración › Archivados › Turnos › [Restaurar]: «Quedó cancelado: si hace falta, reactivalo desde la agenda.».
  En la agenda aparece **Cancelado**; reactivarlo es la acción de siempre.
- [ ] Perfil › Turnos de un turno ya **cancelado** → «Eliminar» (antes «Archivar», HF-ARC) con [Deshacer] en el toast; [Deshacer] lo devuelve. Uno
  vivo, sin [Deshacer].
- [ ] Un turno con cobro, cargo, evolución o de plan **no** se archiva (mismo mensaje que antes al eliminar).
- [ ] La Secretaria elimina (archiva) turnos de cualquiera. P1 no ve «Eliminar turno» en un turno de P2.
- [ ] Abrir por link o `.ics` un turno archivado: staff «Este turno está en Archivados»; paciente «Este turno fue
  cancelado.».

### Archivos, servicios, obras sociales y catálogos (en TMP, solo lo de prueba)
- [ ] Perfil › Archivos: «Archivar» (texto, sin «×»). El pie «Archivados (n)» lo lista al abrir y [Restaurar] lo
  devuelve. Archivado no se descarga. Un archivo **compartido** también se archiva y quien lo recibió deja de verlo hasta
  restaurarlo.
- [ ] Servicio «QA BC4» con un turno futuro: el confirm dice «Tiene 1 turno futuro: siguen en la agenda.» (el botón dice
  «Revisando…» mientras cuenta). El turno lo sigue mostrando; «Nuevo turno», el turnero, Planes y Plantillas no lo
  ofrecen. Restaurar lo devuelve.
- [ ] Obra social «QA BC4»: archivada queda inactiva. «Particular» no tiene «Archivar». Dar de alta otra «QA BC4» → «Ya
  existe en Archivados: restaurala» con [Restaurar]. Con una viva y una archivada del mismo nombre, el alta dice «Ya
  existe…» (sin [Restaurar]) y restaurar la archivada da «Ya hay una obra social activa con ese nombre…».
- [ ] Diagnóstico personalizado (Configuración › Diagnósticos) y diagnóstico propio (Mis fichas): chips distintos, cada
  fila dice de dónde viene. Restaurar uno con el nombre de otro vivo → «Ya hay un diagnóstico propio activo con ese
  nombre.».
- [ ] Plantilla: «Archivar» con [Deshacer]. Biblioteca: archivar un ejercicio propio dice que se restaura desde Archivados
  (chip «Ejercicios y maniobras»).
- [ ] Excepción futura: archivarla reabre el día; restaurarla vuelve a cerrarlo. Una vencida: «Ya pasó: no hace falta
  restaurarlo.». Otra viva el mismo día: «Ya hay otra excepción ese día: editala.».
- [ ] Bloqueo quitado: aparece en Archivados y se restaura por grupo (solo los días futuros).

### Seguimiento y compartidos
- [ ] /seguimiento: un ejercicio marcado «Hecho» o con nota no tiene «×» y dice «Con registro: no se quita. Marcalo con
  Skip y agregá otro.». Uno pendiente sin nota se quita.
- [ ] Perfil › ejercicios compartidos: «Quitar» avisa que queda en «Compartidos antes»; «Volver a compartir» crea uno
  nuevo (con «Enviar» en el toast).

### 🔴 P0 · Equipo (consultorio de QA)
- [ ] Configuración › Usuarios › «Archivar» un profesional sin turnos futuros (busy «Archivando…»): deja de entrar y
  libera el lugar. Con turnos futuros o pacientes asignados, rechazo con el conteo. El Titular nunca se archiva.
- [ ] Archivados › Equipo › [Restaurar]: pide confirm («Vuelve a entrar… sin «Co-titular» ni delegaciones, y ocupa un lugar
  del plan»). Sin lugar en el plan, el copy del cupo debajo de la fila. Restaurado entra con su rol, sin «Co-titular».
- [ ] Reinvitar por email a alguien archivado reusa su fila y lo desarchiva.
- [ ] Plataforma › consultorio › equipo › «Archivar»: «X pasó a Archivados del consultorio.».

### 🔴 P0 · Cuenta del paciente (consultorio de QA) y Plataforma
- [ ] Portal › Ajustes › «Eliminar mi cuenta» → hoja «¿Dar de baja tu cuenta?» → casilla → «Dar de baja mi cuenta»: se ve
  «Diste de baja tu cuenta y cerramos tu sesión…» con el link al formulario de privacidad; «Ir al inicio» cierra la
  sesión. Llega el mail de la baja.
- [ ] En **otro dispositivo** con la misma cuenta abierta: la sesión deja de servir (revocación global + ban). Pedir un
  código con ese email: no entra.
- [ ] Del lado del consultorio: la ficha queda, desvinculada del portal; el historial dice que se desvinculó.
- [ ] Una cuenta que también es del equipo de un consultorio: la baja se rechaza con copy.
- [ ] Plataforma › Usuarios › la cuenta: tag «Cuenta archivada», [Restaurar cuenta] primero, sin «Habilitar» ni la línea
  roja «Deshabilitado el…». Pide 2FA (step-up). El toast dice cuántas fichas re-vinculó y cuántas no (plural correcto).
  El paciente vuelve a entrar y ve sus turnos y domicilios.
- [ ] Domicilios: «Quitar» uno en Perfil › Domicilios (el pie dice «Los que quites quedan en Ajustes.»). Ajustes ›
  «Domicilios quitados» › [Restaurar]: «Listo: volvió a tus domicilios.» queda visible aunque haya sido el último.
- [ ] `/privacidad#eliminar-cuenta` describe la baja inmediata y la recuperación por el formulario (la URL de Meta no
  cambió).

### Import y DNI
- [ ] Alta manual con el DNI de un paciente **archivado**: entra (los archivados no ocupan el DNI). Restaurar el archivado
  con otro vivo del mismo DNI: «Hay otro paciente activo con ese DNI. Unificalos o cambiá el DNI antes de restaurar.».
- [ ] Alta con el DNI de un vivo: «Ya existe un paciente con ese DNI en este consultorio.» (sin «puede estar en
  Archivados»). El panel de «Import deshecho» dice que se restaura desde Archivados (INT-W2-H1, corregido).

## CZ · Cierre del Bloque C y push único (15-nov-2026)

> En prod desde el 16-nov (push único M25…M33b).

**Con migración M33b** (`bc_guardas_import_autor`, aditiva, última del push único M25 → M35 + M33b). El orden y los
mensajes a TMP están en [RUNBOOK «Push único del Bloque C»](MIGRACIONES-RUNBOOK.md); hallazgos y decisiones en
[AUDIT «Ronda CZ»](AUDIT.md#ronda-cz).

Ya corren en el gate: la integración `cz-*` en los 3 roles (M33b, export con step-up, soporte, HC, plata, servicio
archivado y los ataques de ZA), la unit y render `cz-*`, y la E2E completa (297 + 9 skip).

Esto es la lista de **lo delicado** del push (plan §35.7). Va dos veces: **de punta a punta en local** antes del push
(ítems 1-11 contra el Docker, con el MP falso) y como **humo post-push** (P5, ≈ 30-40 min, un usuario de cada rol). En
prod, todo en el consultorio de QA o con datos creados para la prueba; nunca turnos ni pacientes reales de TMP.

| # | Qué | Probar | Intentar romperlo (lo esperado) |
|---|---|---|---|
| 1 | M30 DNI normalizado / contactos no únicos | Alta de un paciente nuevo | Alta con el DNI de otro escrito «12.345.678» → rechazo. Dos pacientes con el mismo teléfono → se acepta |
| 2 | M35 únicos de vivos | Archivar un paciente de prueba | Crear otro con su DNI → se acepta. Restaurar el archivado → choque con copy claro |
| 3 | M32 HC por registro | Profesional A carga una ficha | B no la ve. El Titular sin agenda no ve HC. Compartir con B → la ve. Revocar → deja de verla |
| 4 | Export completo (CZ) | Titular con 2FA → pide el código → baja el zip | Sin 2FA → no exporta. Pegar la URL de la ruta directo sin step-up → 403 |
| 5 | M33 multa y pregunta | Prender la multa en un profesional de prueba y marcar Ausente | Con la multa apagada no hay pregunta. Copago cobrado a mano → aparece la línea «El copago ya está cobrado.» Cerrar el diálogo = «No cobrar» |
| 6 | Cancelación tardía del portal | Turno de prueba dentro del plazo, sin seña ni multa | No hay botón: lleva a WhatsApp con el número formateado. Con multa → «Cancelar igual» → cargo creado → recargar el turno → la pérdida sigue a la vista |
| 7 | Inicio del portal | Paciente con un cargo pendiente | «Tenés un cargo pendiente de $X para pagar.» Perdonarlo (o cobrarlo a mano) → desaparece del Inicio y de Pagos |
| 8 | M34 archivar turno | Archivar un turno futuro | El paciente recibe push (con VAPID) o, si no, mail. Turno con plata o HC → no deja archivar |
| 9 | Servicio archivado | Archivar un servicio | Un turno nuevo con ese servicio → no se ofrece. Reprogramar un turno que ya lo tenía → anda y dice «· archivado» |
| 10 | Soporte | Entrar como soporte a TMP | Archivar un miembro → solo lectura, sin cambios |
| 11 | M33b | Después del ensayo de import: deshacer | Dar un turno a un paciente de esa importación deshecha (agenda, Planes) → rechazo con copy. El turnero **no** rechaza: reactiva la ficha y reserva (D-IMP-2); el genérico solo sale en la carrera |
| 12 | Reportes ≠ Caja | Paciente archivado que pagó en el mes | Reportes muestra menos que Caja e Inicio, con el aviso (es lo decidido) |
| 13 | Plan con seña (CF5-13) | Plan con un turno con seña sin pagar | El saldo del plan y el del portal cuentan la seña hasta reintegrarla o imputarla |
| 14 | `/agenda` y avisos en vivo | Secretaria con 2 profesionales | Mover un turno en una pestaña → se actualiza en la otra. La carga se ve normal |
| 15 | F2R-1 | Pasar a la OS y después cambiar a Particular | El turno queda «Por cobrar» |
| 16 | Superadmin en la PWA ([CZ-SA]) | Instalar la app con el usuario superadmin (sin consultorio) y abrirla | Abre en Plataforma, no en el alta. Entrar a `/onboarding` a mano → arriba a la derecha «Ir a Plataforma» → vuelve. Un Titular común no ve el botón |

### Detalle de lo nuevo de CZ
- [ ] **Export (ítem 4), las 4 puntas:** Configuración → Exportar sin 2FA (el aviso «configurala» con link a Seguridad),
  con 2FA sin código (pide el código; el modal dice «Te pedimos el código por seguridad clínica…»), con código (baja), y
  lo mismo en `/suspendido` (el código se pide en línea, debajo del botón). Pegar `/api/consultorio/export` en otra
  pestaña sin código → 403. Como soporte → 403.
- [ ] **Aviso de HC ajena:** P1 abre un paciente con fichas de P2 no compartidas: «Este paciente tiene historia clínica
  con otros profesionales. Si la necesitás, pediles que te la compartan.». No dice quién ni cuántas. Sin fichas ajenas,
  no aparece.
- [ ] **Suplente en planes:** P2 carga una sesión del plan de P1 → en la tarjeta del plan de P1 «1 sesión de suplente para
  confirmar» y en Seguimiento el Tag «Pendiente de confirmar». P2 y la Secretaria no ven la marca. Confirmar → se apaga.
- [ ] **CZ-HCU-H4 (foco):** «Compartida con…» sin tildar a nadie → no guarda, sale «Elegí al menos un profesional.» y el
  foco queda en la primera casilla. En la ficha inline, en la rápida y en un archivo.
- [ ] **Fichas y Actividad:** el chip dice «Con el paciente» (no «Compartida»). La pestaña Archivos no aparece para la
  Secretaria ni el Titular sin agenda. En la Actividad, «Imprimió / descargó la historia clínica» solo aparece para
  quien lo hizo; vacía, «Sin movimientos que puedas ver.».
- [ ] **Seña reintegrada por el panel de MP** (sandbox): la sección del cargo dice «La seña de $X se reintegró desde
  Mercado Pago el dd/mm: el cargo no cambió.» y la campana sigue llegando.
- [ ] **/sala › Lista:** el chip «Por cobrar» cuenta también a quien debe solo un cargo; un turno con copago y cargo
  cuenta una vez.
- [ ] **Importar › «Consultorio común»:** el texto explica que el primer turno los asigna y, si ya sabés de quién son,
  que elijas «Un profesional»; el panel «Importado» lo dice en pasado, sin la acción.


## CF6a · Ejercicios por profesional, guardas, «Restaurar miembro», historial de la multa y cargos en Reportes (17-nov-2026)

**Con migraciones M36** (`cf6_guardas`) **y M37** (`cf6_ejercicios_autor`), aditivas, solo en local: salen con el push único
de CF6 al final de CF6c ([RUNBOOK «M36 en prod» y «M37 en prod»](MIGRACIONES-RUNBOOK.md)). El modelo está en
ARCHITECTURE «CF6a» (ADR-053); hallazgos y decisiones en [AUDIT «Ronda CF6a»](AUDIT.md#ronda-cf6a).

Ya corren en el gate: la integración `cf6-*` en los 3 roles (M36, M37, CZP, ejercicios por viewer, fotos, plantillas,
Archivados, export, RM, MH, RC), el guard `cf6-exercise-read-guard`, los render `cf6-*`, las E2E `[CF6-EJP-E2E1..4]` +
`[E2E1b]` y `[CF6-MHRC-E2E1..3]`, y `[CF6-EJP-PERF1..5]`.

Esto es la pasada humana **de punta a punta en local** antes del push de CF6 (contra el Docker, `npm run dev:local`, con un
login real por rol) y, después del push, el humo del §36.8 del plan en el consultorio de QA (en TMP solo mirar, sobre
ejercicios creados para la prueba). Roles: **Titular**, **Co-titular**, **Profesional A** (autora), **Profesional B**,
**Secretaria**, **superadmin** con 2FA.

**Para el mensaje a TMP antes de la ventana** (sale de `pre.M37.authors`): desde el push, editar, archivar, restaurar y
cargar fotos a un ejercicio propio es **solo de quien lo creó**; un Profesional deja de poder cargarle fotos a un propio
**sin autor** (el Titular sí, W2-REV-7 / EJP-IMG-D2); «Solo yo» es opcional al crear o editar; todo lo que existe queda
«Todo el consultorio».

### 🔴 P0 · «Cómo intentar romperlo» (Anexo A, §A.8)
- [ ] **(1)** A crea uno «Solo yo». B lo busca en la biblioteca, en ⌘K, por la URL del detalle, en favoritos y con
  «Del consultorio» / «Mis ejercicios»: no aparece. Por URL ve **el mismo** «No encontramos lo que buscás» que con un slug
  inventado (no «Algo salió mal»; EJP-E2E-H1). Ni el nombre ni el slug están en el HTML.
- [ ] **(2)** B llama por RPC (devtools) a `addSessionExercise`, `shareExercise`, `updateOwnExercise` y `addExerciseImage`
  con el id de A: todas rechazan y ninguna confirma que existe (mismo error que con un id inventado).
- [ ] **(3)** A lo usa en un plan que B sigue («Seguir el plan con…»): B lo ve en la sesión, le cambia la dosis y no lo
  puede agregar a otra sesión.
- [ ] **(4)** A lo comparte con el paciente: el portal y `/e/<code>` lo muestran. B toca «Volver a compartir» en un
  compartido revocado: «Ese ejercicio es privado de A. Pedile que lo pase a «Todo el consultorio» para poder usarlo.». Con
  A fuera del equipo: «Ese ejercicio era privado de alguien que ya no está. Pedile al Titular…».
- [ ] **(5)** A arma una plantilla con él. B (con «Configuración» delegada; sin ella solo ve «Ver», EJP-E2E-D1) la abre:
  «Ejercicio privado» con el chip «Privado de A» y la aclaración «1 ejercicio es privado: no lo ves, pero se conserva al
  guardar.». Renombra y guarda: el ejercicio sigue (A lo ve). Quitarlo pide confirmación; cancelar lo deja (EJP-U3-H1).
  B aplica la plantilla a un paciente: toast «La plantilla tenía 1 ejercicio privado de A: no se cargó.».
- [ ] **(6)** B tiene uno de A en favoritos; A lo pasa a «Solo yo» (confirmación «¿Dejarlo solo para vos?…»): desaparece
  de los favoritos de B y vuelve cuando A lo reabre.
- [ ] **(7)** Se archiva a A en el equipo: B lee «Quien lo creó ya no está en el consultorio. Lo administran el Titular y
  el Co-titular.» sin «Editar»; el Titular lo edita y, en un «Solo yo» de A, ve «Solo yo» marcado y **deshabilitado** con
  «Lo eligió quien lo creó, que ya no está en el consultorio. Podés pasarlo a «Todo el consultorio»; después no vas a
  poder volver a «Solo yo».»; lo pasa a «Todo el consultorio» sin confirmación y B lo ve «Del consultorio». Se restaura a A
  desde Plataforma: A vuelve a editarlo y el Titular queda otra vez en solo lectura.
- [ ] **(8)** Dos sesiones abiertas (A y B), mismo slug: cada uno ve lo suyo (sin cache cruzado). Recargar varias veces.
- [ ] **(9)** SQL local (psql en el Docker, en `BEGIN … ROLLBACK`): `DELETE FROM "PatientFile"` → P0001; borrar el paciente
  pasa y se lleva el adjunto. Reabrir (CANCELLED → CONFIRMED, NO_SHOW → PENDING) un turno de una ficha `import_undo` → P0001
  `import-undone`; cerrarlo (NO_SHOW → CANCELLED) pasa.
- [ ] **(10)** Plataforma › consultorio › equipo › card «Archivados»: restaurar con el cupo lleno (sale el motivo en lugar
  del botón), con la cuenta deshabilitada en Usuarios («Su cuenta está deshabilitada en la plataforma…») y con una
  invitación pendiente al mismo email (se anula y no cuenta doble). Doble clic: una sola restauración. Vuelve con su rol,
  sin delegaciones ni «Co-titular». A 390 el botón «Restaurar» se toca cómodo (44 px).
- [ ] **(11)** Plan **sin turnos** para un paciente archivado a mano → «Ese paciente está archivado. Restauralo antes de
  armarle un plan.»; para un «Import deshecho» → «Ese paciente está en Archivados (importación deshecha). Restauralo antes
  de armarle un plan.». Lo mismo desde Diagnóstico, sin caso clínico creado.
- [ ] **(12)** `--pre` y `--post` locales con M36 y M37 aplicadas (`--post` 152 PASS); el `--pre` con `pg_dump` 17 en el
  `PATH`.

### Biblioteca, roles y copy
- [ ] Alta: «¿Quién lo ve?» arranca en «Todo el consultorio»; los hints son «Lo ve todo el equipo en la biblioteca y lo
  puede sumar a sus planes.» y «El resto del equipo no lo ve en la biblioteca ni lo puede sumar a sus planes. El Titular y
  el Co-titular lo ven igual.». Crear «Solo yo» no pide confirmación.
- [ ] Chips: A ve lo suyo con «Mío» (+ «Solo yo» si corresponde); B ve lo de A «Del consultorio»; el Titular ve el privado
  de A con «Del consultorio» + «Privado de A» (ZB-4: decide Martin si queda un solo chip). Un global dice «Catálogo».
- [ ] Píldoras: «Mis ejercicios» (`?mine=1`) trae los creados por mí; «Del consultorio» (`?priv=1`) todos los propios que
  veo (un link viejo con `?priv=1` muestra lo mismo que antes). La Secretaria no ve «Mis ejercicios». Repetir en
  /terapia-manual con maniobras.
- [ ] B abre un «Todo el consultorio» de A: lo ve y lo usa, sin «Editar», «Archivar» ni «Agregar fotos», con «Solo quien
  creó este ejercicio puede editarlo, archivarlo o restaurarlo.».
- [ ] Un ejercicio viejo **sin autor**: el Profesional no le edita ni le carga fotos; el Titular sí (EJP-IMG-D2).
- [ ] En `/biblioteca`, tocar la tarjeta abre la **vista rápida** (sin chips de audiencia ni el motivo de solo lectura); el
  detalle se abre por «Ver ficha completa» o por URL (EJP-E2E-H3).
- [ ] Archivados › «Ejercicios y maniobras»: el Profesional ve solo los suyos (contador incluido); el Titular ve todos y,
  en los de A, «Lo restaura quien lo creó (A).» sin [Restaurar].
- [ ] A 390, una tarjeta con «Maniobra · 2 fotos · Del consultorio · Privado de <nombre largo>» envuelve sin scroll
  horizontal.
- [ ] Exportar datos (Titular con 2FA): el archivo trae los «Solo yo» de cada Profesional con `audience: "AUTHOR"` y su
  `createdById` (EJP-EXP-H2; la pantalla no lo aclara).

### Historial de la multa (MH-U-H1)
- [ ] Configuración › General › Cargo por ausencia › «Ver cambios»: antes de tocar, la pestaña Red **no** muestra el chunk
  ni la action; al abrir, un pedido. La vigente arriba con «Vigente» (lime), «hasta hoy»; las viejas debajo con «Creado por
  X · Cerrado por Y». Sin controles. «Ocultar cambios» la cierra; reabrir vuelve a pedir.
- [ ] «Mi agenda» de un Profesional **sin** «Configuración» con cargo propio: su versión arriba; la del consultorio con «Del
  consultorio» y sin «Creado por»; si rige la propia, la del consultorio dice «Sigue vigente en el consultorio, pero acá
  rige el propio.».
- [ ] Una versión que no llegó a regir (cambiada dos veces seguidas): borde punteado y «No llegó a aplicarse a ningún
  turno.».
- [ ] Con más de 30 cambios: «Se muestran los últimos 30 cambios» (30 del profesional + 30 del consultorio).
- [ ] Cortar la red y tocar «Ver cambios» (chunk caído): el aviso trae «Probar de nuevo», que reintenta sin cerrar.
- [ ] A 390, un nombre largo parte dentro de su renglón.

### Cargos por profesional en Reportes (RC-U-H1, W2-REV-6)
- [ ] Consultorio con dos profesionales y cargos (uno sin cargos), como Titular: «Turnos por profesional» con la columna
  «Cargos» («3 generados · 2 cobrados»), vacía para quien no tuvo; «Cobrado por profesional» con «Cargos cobrados» y la
  aclaración «Los cargos cobrados (a mano y por Mercado Pago) ya están dentro de «Cobrado».». Sin cargos **cobrados** en el
  período, (a) no muestra la columna aunque haya generados.
- [ ] A 390: en la tarjeta apilada, «Cargos  3 generados · 2 cobrados»; la de quien no tuvo cargos no muestra el rótulo solo.
- [ ] Secretaria: la columna «Cargos» con conteos, sin «Cobrado por profesional», «Ingresos y caja» ni montos. Profesional:
  «Tus números», sin filas de colegas.
- [ ] Excel de Ingresos: después de las 5 filas de «Cargos por ausencia» vienen 5 por profesional («Cargos por ausencia ·
  <nombre>»). Sumar la columna «Importe» entera cuenta los cargos dos veces (está el aviso; va en la nota de cambios).
- [ ] Precios (landing): Individual muestra «Reportes de ingresos, turnos y pacientes, exportables a Excel» después de
  cobros, en las dos verticales; Individual Kine tiene 8 bullets.

## CF6b · Seña y multa propias del plan (18-nov-2026)

**Con migración M38** (`cf6_plan_sena_multa`), aditiva, solo en local: sale con el push único de CF6 al final de CF6c,
tercera ([RUNBOOK «M38 en prod»](MIGRACIONES-RUNBOOK.md)). El modelo está en ARCHITECTURE «CF6b» (ADR-052); hallazgos y lo
que decide Martin en [AUDIT «Ronda CF6b»](AUDIT.md#ronda-cf6b).

Ya corren en el gate: la integración `cf6-psm-*` en los 3 roles (M38, regla, seña a mano, MP, cargo de plan, Caja,
ciclo de vida, portal), los guards `cf6-psm-join-guard` y `cf6-psm-plan-rule-writers`, los render `cf6-psm-*`, las E2E
`[CF6-PSM-E2E1..5]` y `[CF6-PSM-PERF1..8]`. **Fuera de la E2E** (van a mano): el mail del cargo de plan (Resend apagado en
la suite), el link «Seña del plan» del equipo, la Secretaria, la doble pestaña y cancelar el plan con seña.

Esto es la pasada humana **de punta a punta en local** antes del push de CF6 (Docker, `npm run dev:local` con el MP falso,
login real por rol) y, después del push, los ítems 10-14 del §36.8 en el consultorio de QA (en TMP, solo mirar: los planes
de TMP quedan sin regla). Roles: **Titular**, **Profesional A** (responsable), **Profesional B**, **Secretaria**, paciente
del portal.

**Para el mensaje a TMP antes de la ventana** (sale de `pre.M38.planBookingDeposits`): la seña y la multa del plan nacen
apagadas y se configuran en Configuración › General › «Planes: seña y multa» y en «Mi agenda»; los planes de hoy no cambian
(solo se les puede aplicar la multa con «Aplicar la regla vigente»); desde el push un turno de plan no ofrece seña por turno
(lo ya pagado sigue contando y un link vivo se puede pagar hasta vencer).

### 🔴 P0 · «Cómo intentar romperlo» (Anexo B, §B.6)
- [ ] **(1)** Configuración › General: seña del 20 % y multa del 100 % (Ausente y tarde). Profesional B con regla propia
  **apagada** en «Mi agenda» (NONE/NONE: «Planes: sin seña ni multa» en «Por profesional»). Un plan de A y uno de B: el de A
  nace con la seña y la línea del alta la dice; el de B, sin seña ni multa.
- [ ] **(2)** Plan de $100.000 en 10 sesiones de A: «Seña pendiente: $ 20.000» en la card y en el panel. «Cobrar seña» en
  efectivo (sin medio: «Elegí cómo pagó.»): turnos 1 y 2 dicen **«Pagado con el plan»** en el drawer y en Facturación (no
  «Mercado Pago», sin «Deshacer»); Caja suma $ 20.000 **una vez**; el saldo dice Pagado $ 20.000 / Falta pagar $ 80.000.
- [ ] **(3)** Seña de $ 25.000 (otro plan igual): el tercer turno queda cubierto en parte ($ 5.000). Cobrar el resto en
  efectivo: Caja suma $ 5.000 por ese turno, no $ 10.000; el turno dice «Pagado · Efectivo» con «Deshacer».
- [ ] **(4)** «Anular cobro» con la sesión 1 realizada: «La seña ya se usó en sesiones realizadas: no se puede anular» y nada
  cambia. Sin realizadas: `useConfirm` primero («Volver» no escribe); los turnos vuelven a «por cobrar», la seña a
  pendiente y Caja ya no la muestra.
- [ ] **(5)** Doble clic en «Cobrar $X» y la misma seña cobrada desde dos pestañas: una sola fila PAID; la otra pestaña ve
  «La seña cambió mientras la mirabas: ya actualizamos el panel.» y el panel se relee.
- [ ] **(6)** Ausente en un turno de plan con regla: «¿Cobrar cargo por ausencia de $X?» con «Se suma a lo que debe del plan:
  se lo cobrás en Recepción.». «Cobrar»: el toast dice la línea de la sesión **y** «Se registró el cargo por ausencia de
  $X.»; chip «Debe $X» en Recepción; el saldo muestra «Debe del plan» = Falta pagar + $X y «Cargos por ausencia pendientes:
  $X. Se cobran desde el turno, en la agenda.»; «Falta pagar» no cambia. Reabrir el drawer: la sección del cargo está
  (cobrar, anular, perdonar, link). Reactivar el turno: el cargo queda perdonado. «Perdonar» un cargo de plan dice solo «El
  paciente ya no lo debe.».
- [ ] **(7)** Ausente en un turno de un plan viejo (sin foto) o de un plan **cancelado dejando los turnos** / finalizado /
  archivado: no pregunta y no hay «Generar cargo» (D-INT-W2-1).
- [ ] **(8)** Cambiar la regla del consultorio después de crear el plan: el plan sigue con la suya (la seña no cambia; la
  multa cotiza con la vieja).
- [ ] **(9)** Cancelar un plan con la seña pendiente: la seña queda «perdonada al cerrar el plan». Con la seña pagada y una
  sesión hecha: lo asignado a futuros vuelve al crédito y el resto queda «a favor». Finalizar un plan con la seña pendiente:
  la seña **sigue pendiente** (W2-REV-7, decide Martin).
- [ ] **(10)** Portal a 390: Inicio con «Tenés que pagar la seña de tu plan: $ 20.000.» aparte de «Te falta pagar»; Pagos con
  «Seña del plan» y «Pagar la seña» (con MP) o «Se paga en el consultorio» (sin MP o sin cuenta); con solo la seña pendiente,
  el estado de cuenta dice «Seña pendiente». Un turno de plan **no** ofrece seña por turno; el cargo de plan aparece una
  vez, en «Cargos». «Pagar la seña» con el MP falso → «¡Pago recibido!» → el portal deja de pedirla y el panel dice «Seña
  pagada con Mercado Pago».
- [ ] **(11)** Link de seña del equipo («Otro monto») en un turno de plan: el drawer no lo ofrece; por RPC, el rechazo con
  el copy de C-PSM7.
- [ ] **(12)** Sacar del plan un turno con cargo: «Este turno tiene un cargo por ausencia: para sacarlo del plan, perdoná el
  cargo (si ya está cobrado, anulá antes el cobro).». Adoptar a un plan un turno con cargo: rechazo.
- [ ] **(13)** Reportes (a): Σ = Caja = Ingresos con la seña a mano y un cargo; archivar al paciente: sale de Reportes y queda
  en Caja.
- [ ] **(14)** Secretaria: cobra la seña (con el medio) pero no ve «Perdonar seña» ni «Aplicar la regla vigente»; en el saldo
  del plan ve la seña y los cargos (PSM-PAYR-D6); en Reportes, conteos de cargos y nunca montos.
- [ ] **(15)** Todo lo de arriba a 390 px y con `prefers-reduced-motion`: el estado final se ve completo sin animación; los
  botones del panel del plan y de la tarjeta se tocan cómodos (44 px).
- [ ] **(16)** `--pre` y `--post` locales con M36, M37 y M38 aplicadas (`--post` 164 PASS); el `--pre` con `pg_dump` 17 en el
  `PATH`.

### Seña: bordes y decisiones con default
- [ ] **D-INT-W1-1:** plan de 10 × $ 10.000 con 9 cobradas y seña de $ 15.000: «Cobrar seña» da «Al plan le falta pagar menos
  que la seña: perdoná la seña y, si falta algo, cobralo como pago del plan.» con «Perdonar seña» al lado; perdonar la deja
  «perdonada» y no se puede volver a pedir.
- [ ] «Perdonar seña» pide `useConfirm` rojo y el botón dice «Perdonando…»; perdonar anula el link de la seña si había uno
  (pagarlo después ya no la salda).
- [ ] **ZB-5:** con el «Link de pago del plan» vivo, abrir «Link de la seña» avisa «Hay un link de pago del plan vivo: al
  generar el de la seña, ese se anula.» y al revés; la fila dice «Link de la seña vivo por $X · vence …».
- [ ] **ZB-14:** con un pago del plan en proceso en MP, el portal dice «Tenés un pago del plan en proceso en Mercado Pago:
  cuando se acredite, cubre la seña.» (no «Se paga en el consultorio»).
- [ ] **ZA-3 (decide Martin):** link del saldo reemplazado por el de la seña y el paciente paga el viejo: la seña queda
  pagada por ese cobro; si se reintegra como duplicado, la seña queda «reintegrada» y no se vuelve a pedir.
- [ ] Una seña FIJA mayor que el total del plan: la línea del alta dice «…, sin pasar del total del plan.» y la seña nace por
  el total.

### Configuración y «Aplicar la regla vigente»
- [ ] «Planes: seña y multa» en General (debajo de «Cargo por ausencia») y en «Mi agenda» del profesional; «Usar la del
  consultorio» vuelve a la del consultorio. Sin cobros online no aparece «Cobrar por Mercado Pago»; con cobros online y sin
  cuenta con qué cobrar, el aviso dice que el portal va a mostrar «Se paga en el consultorio». El error de un monto
  inválido sale una sola vez.
- [ ] Un consultorio sin regla no ve el recuadro «Seña y cargo por ausencia» en el alta del plan.
- [ ] Plan viejo (sin regla) de A, con la regla de multa prendida: A o el Titular ven «Aplicar la regla vigente»; B (con
  `plans.manage`, no responsable) **no** lo ve. Confirmar con `useConfirm` («Volver» no escribe); después un Ausente
  pregunta y **no** nace seña. Si otro cambia la regla mientras se confirma: «La regla de los planes cambió mientras
  confirmabas. Revisá el monto y volvé a aplicarla.». Con la regla cobrando un solo motivo, el texto dice igual «falta o se
  cancela tarde» (ZB-18, decide Martin).

### Mail del cargo de plan (a mano, Resend falso o `EmailLog`)
- [ ] El mail del cargo de un turno de plan suma «Se suma a lo que debés de tu plan.» entre el encabezado y cómo pagar; sin
  título del plan, servicio ni profesional. El de un turno suelto sale igual que antes.

### Humo post-push en prod (§36.8, ítems 10-14; consultorio de QA, nunca TMP)
- [ ] **10.** Regla 20 %, plan de $100.000: cobrar la seña en efectivo → turnos 1 y 2 «Pagado con el plan»; Caja suma
  $20.000 una sola vez; doble clic = una fila.
- [ ] **11.** Anular la seña con una sesión realizada cubierta → rechazo; sin realizadas, los turnos vuelven a «por cobrar».
- [ ] **12.** Ausente en un turno de plan con regla → pregunta con monto; «Cobrar» → «Debe $X»; reactivar el turno lo perdona.
- [ ] **13.** Ausente en un plan sin regla → no pregunta; «Aplicar la regla vigente» → después sí; no genera seña.
- [ ] **14.** Link de seña del equipo o «Pagar seña» del portal en un turno de plan → no se ofrece.

## CF6c · Supresión a pedido y legales (18-nov-2026)

**Con migración M39** (`cf6_supresion`), aditiva, solo en local: sale con el push único de CF6, cuarta y última
([RUNBOOK «M39 en prod»](MIGRACIONES-RUNBOOK.md)). El modelo está en ARCHITECTURE «CF6c» (ADR-054 y legales L1-L7), la
seguridad en SECURITY §35; hallazgos y lo que decide Martin en [AUDIT «Ronda CF6c»](AUDIT.md#ronda-cf6c). Flags:
`TENANT_RECORD_ERASURE_ENABLED = false` (se suprime **solo la cuenta**; ninguna ficha se borra), `LEGAL_VERSION =
"2026-10-31"`, `LEGAL_NEXT.status = "draft"`.

Ya corren en el gate: la integración `cf6-sup-*` y `cf6-leg-*` en los 3 roles (M39, alcance, link, ejecución, Plataforma,
portal, aviso, gate, estado de Legales), el guard `arc-no-hard-delete` con el bloque ERASURE y `cf6-sup-guard`, los render
`cf6-sup-*` / `cf6-leg-*`, y las E2E `[CF6-SUP-E2E1..10]` y `[CF6-LEG-E1..E8]`. **Fuera de la E2E** (van a mano): Supabase
Auth real (el GoTrue falso ignora el ban y el borrado y conserva el id, SUP-E2E-H3), la constancia que sale de verdad (en
la E2E queda `skipped`, ZG-2), los mails reales, dos superadmins a la vez, el camino `announced` del aviso (lo cubre la
integración) y el residuo fuera de la base.

Esto es la pasada humana **de punta a punta en local** antes del push de CF6 (Docker, `npm run dev:local`, login real por
rol, Mailpit o Resend de prueba para leer los mails, `PLATFORM_INBOX_EMAIL` con una casilla de prueba) y, después del push,
los ítems 15-18 del §36.8 en el consultorio de QA. Roles: **superadmin** (con 2FA), **paciente del portal** (una cuenta con
fichas en dos o tres consultorios de QA), **Titular** de cada consultorio, una cuenta que también es **Secretaría**. Nunca
con pacientes ni cuentas de TMP.

**Para el mensaje a TMP antes de la ventana** (sale de `pre.M39.info`): desde el push, un paciente puede pedir la supresión
de su cuenta del portal (desde «Eliminar mi cuenta» o por el formulario de privacidad); el consultorio recibe un aviso en la
campana cuando se ejecuta; ninguna ficha del consultorio se borra hasta los Términos nuevos; nadie tiene que volver a
aceptar los legales.

### 🔴 P0 · «Cómo intentar romperlo» (SUP, Anexo C §C.7)
- [ ] **(1)** `/contacto?motivo=privacidad` con el email de **otra** persona: en el ticket, «Buscar la cuenta» con ese email
  → «No encontramos…» y la plantilla «Sin cuenta: escribile a tu consultorio» se pega en el cuadro. Con el email de la
  cuenta: «Pedir confirmación al titular» manda el link **solo** a la casilla de la cuenta (no a la del ticket). Sin
  confirmar no hay «Suprimir», tampoco al recargar.
- [ ] **(2)** Abrir el link en un previsualizador (o con `curl`, solo GET): el pedido no cambia. Los headers dicen
  `Referrer-Policy: no-referrer` y `X-Robots-Tag: noindex, nofollow`.
- [ ] **(3)** El link dos veces, vencido (72 h; en local, mover `confirmExpiresAt`), con el `r` de otro pedido o con el
  token cortado: el **mismo** texto neutro («Este link no sirve…, desde el formulario de privacidad.»). 10 intentos fallidos
  cierran el pedido «sin confirmar». Un cuarto envío del link se rechaza; dos envíos seguidos, «esperá un minuto».
- [ ] **(4)** Cuenta con tres consultorios (A nunca atendida, B con una evolución, C con una seña): «Ver alcance» muestra
  por consultorio «Se conserva» y el motivo (A con «…el borrado de fichas todavía no está habilitado», B «Tiene fichas
  clínicas», C con plata), **sin** nombre ni DNI en la tarjeta ni en el HTML. Después de «Suprimir», el resultado y el mail
  coinciden con la vista previa.
- [ ] **(5)** Con la vista previa abierta, cargar una evolución (o un turno pasado) en A y tocar «Suprimir»: «El alcance
  cambió desde la vista previa: revisalo de nuevo», 0 cambios (cuenta sin archivar, ficha vinculada).
- [ ] **(6)** Doble clic en «Suprimir» y dos superadmins a la vez (dos navegadores): una sola supresión; el segundo ve el
  resultado ya ejecutado. «Suprimir» con el diálogo abierto todavía **no** dice «Suprimiendo…» (ZB-6); «Volver» no manda
  nada.
- [ ] **(7)** Cuenta que también es Secretaría de un consultorio (o fue profesional): al vincular, el pedido nace cerrado
  «cuenta del equipo» con la plantilla 5 del Anexo D; desde el portal, con la casilla tildada, «Esta cuenta también se usó
  en el equipo de un consultorio…» y, destildando, la baja de BC4 pasa.
- [ ] **(8)** Después de la supresión: ingresar al portal con el mismo email con **Supabase Auth real** (no el GoTrue falso)
  crea una cuenta **nueva y vacía** (id nuevo en `UserProfile`; SUP-E2E-H3) y no ve ninguna ficha; el Titular de A ve la
  campana «Un paciente pidió la supresión de sus datos» con link y el texto «…por ahora solo podés archivarla.»; las fichas
  siguen en cada consultorio, desvinculadas del portal.
- [ ] **(9)** Buscar nombre, DNI y email del suprimido en Pacientes (las fichas siguen: es lo esperado con el flag
  apagado), Plataforma › Usuarios (no está), Plataforma › Mensajes (el ticket dice «Titular suprimido» y los mensajes
  «[Mensaje suprimido a pedido del titular]»), Actividad y la campana.
- [ ] **(10)** Cortar la red a Supabase Auth después de «Suprimir»: el resultado dice «Falta borrar el acceso» con
  «Reintentar limpieza»; con la red de vuelta, el reintento lo sella sin reenviar el mail. Con la bandeja caída, «Falta
  mandar la constancia…» y el reintento la manda **una vez** (ZA-3).
- [ ] **(11)** Plataforma › Usuarios: «Archivar cuenta del portal» (confirm, step-up) → toast «Cuenta archivada» y «Se
  desvinculó N fichas del portal» → «Restaurar cuenta» → vuelve todo. Con una cuenta deshabilitada antes, el confirm lo avisa.
- [ ] **(12)** Deshacer un import que incluía una ficha suprimida: no falla (con el flag apagado no se borra ninguna; se
  repite después del push B).
- [ ] **(13)** Portal a 390: «Eliminar mi cuenta» → tildar «Además quiero que supriman mis datos» limpia «Entiendo…»; el
  botón dice «Dar de baja y suprimir»; el final dice «También registramos tu pedido de supresión…». Con un pedido abierto
  por Plataforma para esa cuenta, sale «Ya teníamos tu pedido…» y la tarjeta del ticket pasa a «confirmado desde su sesión
  del portal» (INT-W2-D1). Doble envío desde dos pestañas: un solo pedido.
- [ ] **(14)** Un cierre en carrera con «Suprimir» (otro superadmin cierra el pedido mientras se ejecuta): no se suprime; la
  cuenta queda archivada por Plataforma y se restaura desde Usuarios (ZA-5). Al cerrar un pedido CONFIRMED por link,
  avisarle al titular por el ticket (ZA-10).
- [ ] **(15)** En **producción** (Vercel Production), sin `PLATFORM_INBOX_EMAIL`, «Suprimir» se niega con «Falta configurar la
  bandeja de Plataforma…» y no toca nada (ZA-3). Se prueba con la variable seteada antes de la primera supresión real.

### 🔴 P0 · Legales (LEG, Anexo C §C.7)
- [ ] `/terminos/proxima` y `/privacidad/proxima` → 404 (borrador); `/terminos` y `/privacidad` sin cartel ni label de la v2.
- [ ] Plataforma › Legales (superadmin): «Legales» en el menú, aviso en «borrador» sin botones, «Borrado de fichas: Apagado»,
  historial con la versión inicial. Las dos vistas previas dicen «Borrador · no vigente» y el label de la versión 2, nunca
  «Versión 1 · vigente». El Titular recibe 404.
- [ ] Simular `announced` **en local** (vigencia a 10 días): la card dice que el aviso tiene que salir al menos 15 días
  antes y no hay botón. A 30 días: «Enviar aviso» → confirm → progreso «Mandando… enviados: X · fallidos: Y · quedan: Z»
  hasta «Aviso completo»; dos pestañas a la vez = un mail por persona; cortar un mail y usar «Reintentar los fallidos» antes
  y después de 10 minutos. Con fallidos, «Se intentó con todos…» y **no** «Aviso completo» (LEG-NOTICE-D3). El superadmin
  sin membresía no recibe el aviso; el equipo lee el párrafo «Si sos del equipo de un consultorio…».
- [ ] Simular el bump en local (sin commitear): equipo y portal aceptan **una sola vez**; un paciente con versión vieja
  abre un link directo a un turno (`?desde=mail`) → pasa por «Actualizamos los Términos…» y vuelve al turno; «¿No estás de
  acuerdo con la versión nueva?» abre la hoja de baja sin aceptar (INT-W2-D2). `LEGAL_VERSION` con fecha futura → falla
  `[CF6-LEG-K2]`.

### Mails (a mano, Mailpit o Resend de prueba)
- [ ] Confirmación: va a la casilla de la cuenta, vence a las 72 h y no lleva nombre ni consultorio.
- [ ] Resultado: con el flag apagado, los consultorios en el párrafo «En estos consultorios tu ficha no tiene historia
  clínica ni registros de cobro, pero todavía no la podemos borrar: se conserva hasta que habilitemos el borrado y le
  avisamos a tu consultorio.» (C-SUP12 enmendado por ZB-2, decisión de Martin del 18-nov, hecho en CF6d); un consultorio
  que conserva por HC o cobros, nombrado con su motivo.
- [ ] Constancia a `PLATFORM_INBOX_EMAIL`: «Supresión ejecutada · pedido <id>» con identidad, «Confirmado», «Ejecutado» y la
  mención de «Repetir supresiones después de un restore», **sin** email ni nombre del titular (ZG-2: en la E2E queda
  `skipped`).

### Residuo fuera de la base (anotar, va al informe del abogado, A4)
- [ ] Casilla de soporte (`PLATFORM_INBOX_EMAIL`): el aviso de un pedido nuevo desde el portal trae nombre y email del
  titular. Resend: los mails enviados. Logs del server y Sentry: solo ids y enums de `privacy.*`.

### Humo post-push en prod (§36.8, ítems 15-18; consultorio de QA, nunca TMP)
- [ ] **15.** Pedido por `/contacto?motivo=privacidad` con el email de otra persona → el link va a la casilla de la cuenta;
  sin confirmación no hay «Suprimir».
- [ ] **16.** Cuenta de QA con una ficha con HC y otra sin nada → «Suprimir»: se borra la cuenta; las fichas quedan (borrado
  de fichas apagado) y el mail lo explica.
- [ ] **17.** Ingresar con el mismo email → cuenta nueva y vacía; el nombre no aparece en Tickets ni en Usuarios.
- [ ] **18.** `/terminos/proxima` → 404 mientras el texto está en borrador; nadie tiene que volver a aceptar.

## CF6d · QA y feedback del cliente antes del push único (18-nov-2026)

Plan §37.7 (lo que entra al humo después del push, en el consultorio de QA, nunca en TMP) más lo que sumaron las sesiones.
Hallazgos y decisiones en [AUDIT «Ronda CF6d»](AUDIT.md#ronda-cf6d). Lo cubierto por E2E está marcado; el humo en prod sigue
(la nota y la re-subida con datos reales). Probar en el celular (390) y en la compu (1366).

### Cómo probarlo y cómo intentar romperlo (§37.7)
- [ ] **1. Nota al importar** (E2E `[CF6D-E2E1]`). Nota en 2 filas y confirmar → aparece en «Nota del consultorio» del
  perfil con «Editada por <quien importó> · dd/mm». **No** aparece en el portal, la agenda, el drawer del turno, Recepción
  ni Reportes; el CSV del reporte dice solo «Con nota: Sí». Otro profesional la edita → «Editada por <él>».
- [ ] **2. No importar** (E2E). «No importar» en 3 filas (el botón está en la fila, no en el detalle) → la barra dice «… · 3
  no se importan» y no los cuenta como nuevos; el reporte los dice **«Marcado «No importar»»** (C-QF-IMP9; §37.1 decía «No
  importado», W1-REV-6); ninguna ficha cambió. El paso de columnas dice «Ignorar columna» (ya no «No importar»).
- [ ] **3. Ya importados** (E2E `[CF6D-E2E2]`). Subir dos veces el mismo archivo (el primero confirmado) → el segundo avisa
  de entrada «N pacientes de este archivo ya se importaron (el dd/mm/aaaa)…», pestaña «Ya importados» con «No importar»
  marcado; «Completar vacíos» completa sin pisar (fecha cargada intacta). Sin «Volver a incluir» en esa pestaña.
- [ ] **4. Obras sociales** (E2E). «Aplicar a todas: Dejar como texto» con confirmación → una sola llamada; cambiar una
  después → queda; recargar conserva todo. Con una obra social **archivada** en el consultorio, no aparece en ningún select
  (`[CF6D-INT3-1]`).
- [ ] **5. Mi perfil** (E2E `cf6d-ui`). Titular que **no** atiende, en la PWA: «Más» → «Mi perfil» → «Subir foto» → aparece
  en el avatar. Si atiende y la publica, aparece en el turnero y la sede. En la compu, probar los **dos** chromes: barra
  lateral (Inicio → avatar → «Mi perfil») y barra superior (Apariencia → «Barra superior» → menú de cuenta → «Mi perfil»: el
  menú queda **encima** del contenido y recibe el clic). La Secretaria ve «Mi perfil» sin el switch del turnero ni la
  matrícula. «Mi agenda» termina en «Tu foto y tu matrícula están en Mi perfil.» (link). En la compu, entrando por el menú,
  la pestaña activa no queda tapada por el degradé del borde. Verificar en TMP si la cuenta del Titular es `clinical = false`
  (por eso no encontraba la foto, §37.1 ítem 4).
- [ ] **6. Sede y turnero a 390** (E2E `[CF6D-E2E6/7]`). `/<slug>`: 2 profesionales por fila, mismas alturas, botón al pie
  alineado; 4 por fila en la compu (3 con «modo tablet» forzado). Turnero: header en 2 líneas como mucho, sin cápsula
  gigante; horario en una línea con «…» (completo al pasar el mouse); sin el eyebrow que repetía el nombre; stepper «Paso 1
  de 4 · Profesional» sin cortar; profesionales de a 2 con la foto arriba; «MN 12345» nunca partido. Comparar contra
  `error.jpeg`. La barra fija de la sede ya no deja ver el texto del hero por debajo.
- [ ] **7. Alta del portal** (E2E `[CF6D-E2E3/4]`). Invitación de un paciente cargado → nombre, apellido, DNI y celular
  precargados y editables; confirmar sin ningún error intermedio (ni «Algo falló al guardar» de 1 segundo); doble clic = un
  solo envío. Igual en la re-aceptación de legales. Además (QF-PORT): una cuenta con **dos** consultorios entrando por el hub
  → no precarga; por el link de un turno de uno de ellos → precarga la de ese consultorio. Una ficha con el mismo email pero
  **sin** vínculo → solo el nombre de Google.
- [ ] **8. Seña y plan.** Finalizar un plan con seña pendiente → la seña queda perdonada y el portal deja de pedirla; el link
  de «Seña del plan» que estaba vivo queda anulado (Cobros) y su preferencia de MP vencida. Lo mismo al cancelar y al
  archivar. Reactivar el plan finalizado no vuelve a pedir la seña. El link del saldo no se toca.
- [ ] **9. Locks** (integración `npm run test:integration -- cf6d-lk`, ≈ 30 s, solo). Crear plan ∥ primer turno de un
  importado común (20 rondas en el Docker) → sin 40P01.

### La «Nota del consultorio» en el perfil (QF-PAT, QF-UP)
- [ ] La Secretaria escribe una nota → «Editada por <ella> · dd/mm»; la borra («Borrar nota» → confirm) → «Borrada por <ella>».
- [ ] Dos pestañas con la misma nota: la segunda guarda → «Alguien cambió la nota mientras la editabas…» con «Recargar»,
  que muestra «Última versión» **sin** perder lo escrito; el próximo «Guardar» la reemplaza.
- [ ] Sesión de soporte: la ve, sin «Editar» («Soporte solo puede ver la nota.» si fuerza la action). Solo lectura (plan
  vencido): igual. Un profesional con acceso `basic`: la ve y la edita, entre los datos y el «Próximo turno».
- [ ] Contador «n / 2.000»; una nota de 2.000 entra; pegar más de 2.000 → «La nota puede tener hasta 2.000 caracteres…».
  Rótulo del campo «Nota del consultorio»; «Cancelar» cierra directo; Esc / fondo / X con cambios preguntan.
- [ ] Pestaña Actividad: «Nota del consultorio actualizada», **sin** el texto.
- [ ] A 390: el bloque ocupa la fila entera al final del hero; «Editar» ≥ 44 px; sin scroll horizontal. Una nota de ~1.500
  caracteres empuja las pestañas (ZB-2 de CF6d, decide Martin: recorte «Ver toda» en una tanda de pulido).
- [ ] Una Secretaria sin nombre que edita → «Editada por Usuario sin nombre · dd/mm» (no «Profesional sin nombre»).
- [ ] Export completo del consultorio: `officeNote` + sello en `patients` (y en ningún otro archivo).
- [ ] Una ficha archivada: la nota se puede editar (QF-PAT-H4).

### Import: nota por fila y casos borde (QF-UR, QF-UC, QF-COMMIT, QF-STG)
- [ ] Importar un paciente que ya tiene nota del consultorio con otra nota en la fila → la ficha conserva la suya («Editada
  por» no cambia); el reporte trae el motivo «La ficha ya tenía una nota del consultorio: no la cambiamos.» y «Con nota: Sí».
  El Drawer de esa fila avisa «Ya tiene una nota del consultorio: la tuya no la reemplaza».
- [ ] Una fila en «No importar» (o un «Ya importado») con nota → el Drawer avisa que la nota llega a la ficha solo si lo
  volvés a incluir / elegís «Completar vacíos»; confirmar sin incluirlo no escribe la nota.
- [ ] Guardar una nota y enseguida «No importar» en otra fila → sin «Alguien más cambió esta importación».
- [ ] «Completar vacíos» en un ya importado con nota y ficha sin nota → la barra lo cuenta en «completan vacíos» (no «sin
  cambios»), igual que el resultado.
- [ ] La nota nunca se ofrece en una fila con error ni confirmando; el texto no se ve en la tabla (solo «Con nota»).
- [ ] Deshacer un import con notas: un alta intacta se archiva con su nota; una ficha que ya existía conserva la nota (el
  confirm lo dice).

### Supresión (QF-SUP, con el flag prendido **solo en local**)
- [ ] Mail de resultado con el flag apagado: el texto nuevo de ZB-2 (arriba, en «CF6c»).
- [ ] Una ficha que vino en la fila 1 de una planilla sin encabezado (su nombre, DNI o email en el «encabezado») → la
  supresión deja el lote con el paso de mapeo vacío, el reporte sin encabezado y el nombre del archivo vacío; un lote cuyo
  nombre de archivo es «pacientes-de-<nombre>.csv» pierde solo el nombre. Otra persona con el mismo nombre de pila: intacto.

### Plataforma y UI de CF6a/b/c ajustada (QF-UIX)
- [ ] Titular abre /biblioteca con un «Solo yo» de un colega → **un solo** chip «Creado por <nombre>»; una plantilla con ese
  ejercicio sigue diciendo «Privado de <nombre>».
- [ ] Plataforma › consultorio › Equipo › Archivar → el confirm nombra las tres vueltas («… si lo restauran ahí, si lo
  restaurás desde acá o si lo invitás de nuevo.»).
- [ ] Plan sin foto con regla de solo Ausente → «Aplicar la regla vigente» dice «si el paciente falta a una sesión…»; solo
  cancelación tardía → «si se cancela tarde…»; con los dos, el literal.
- [ ] Legales (local, `announced` simulado) con un aviso cortado a la mitad y la vigencia a < 15 días → «Seguir mandando»
  con el confirm de los < 15 días y la tarjeta sin contradicciones («la vigencia prevista (el …) está a menos de 15 días…»);
  sin reservas, sigue sin botón.
- [ ] Estando en /configuracion (PWA), «Más» → «Ayuda y soporte» cambia de pestaña (QF-PRF-H1).

### Logs (ZA-1, local)
- [ ] Forzar un 23514 sobre `Patient` (un CHECK) y un 23505 del DNI: en el log del server y en el evento de Sentry (si hay
  DSN de prueba) aparece el código y el nombre del constraint, **nunca** «Failing row contains (…)» con datos ni el DNI de
  «Key (…)=(…)».

## GA C6 · Oferta configurable y sitio del consultorio en niveles (21-nov-2026)

Corrida 6 de GA (M41, M42, M42b; ADR-056). Hallazgos y defaults en [AUDIT «Ronda GA · corrida 6»](AUDIT.md#ronda-ga-c6).
Cubierto por E2E: `[GA-OFE-E2E1..4]` y `[GA-SIT-E2E1..8]`. A mano, en Chrome con ventana y en Safari/WebKit (con sesión:
el script de WebKit no logró loguearse), a 390 y a 1728. Nunca en TMP; en prod, en el consultorio de QA.

### Oferta en Plataforma › Precios (OFE)
- [ ] Recién migrado (con M42d, WA2): 15 %, Sitio $ 149.000, precios de lista y etapa «anual» prendida (ver «GA WA2»).
- [ ] Apagar «Mostrar pago anual y oferta»: `/precios` y la home pasan a «lista» (precios por mes, sin «Pagar mensual» ni
  oferta); volver a prenderla: el Drawer avisa qué falta para cobrar el año y vuelve a «anual» (precio equivalente grande,
  regular chico sin tachar) *(E2E2)*.
- [ ] Cambiar el precio del Sitio → `/precios` y la home lo muestran *(E2E1)*. Con `$ 0` no deja guardar.
- [ ] Programar el % anual para mañana: hoy no cambia y aparece como próximo; programar otro para la misma fecha → el
  próximo es el último. Aplicar uno «ya» del mismo tipo → el programado desaparece (no vuelve mañana) *(C6-ZA-1)*.
- [ ] Días de prueba: Individual en 7 → `/signup` dice 7 *(E2E4)*; volver a 30. Consultorio y Clínica en 0.
- [ ] Historial: cada cambio queda con quién y cuándo; no se puede editar ni borrar.

### Sitio del consultorio (SIT)
- [ ] **Clásico:** un consultorio publicado antes de M42 se ve idéntico a antes; guardar en el editor no lo cambia *(E2E6)*.
- [ ] **Base:** «Centrada» y «Partida» (con la imagen lateral) a 390 y a 1728 *(E2E1)*; sin JS y con movimiento reducido
  se lee entero *(E2E8)*.
- [ ] **Sitio «Precisa»:** con otorgamiento de Plataforma; sin obras sociales no hay sección de coberturas; «Ingresar»
  lleva a `/portal/c/<slug>` y solo aparece con el turnero abierto.
- [ ] Bonificado por el pago anual: a Individual vuelve a Base con todo guardado; de vuelta a Consultorio, igual que antes
  *(E2E3)*. Con la bonificación en pausa, «Recuperar mi Sitio» lleva a la suscripción *(C6-ZA-9)*.
- [ ] Solo lectura con `enforce`: el sitio sigue en su estilo, sin «Sacar turno» *(E2E4)*. Suspendido o dado de baja por
  Plataforma: 404, y en Plataforma no figura como «pago pendiente» *(C6-ZA-10)*.
- [ ] OG: compartir `/<slug>` en WhatsApp en Base, «Precisa» y clásico: cada uno con su imagen.

### Editor en Configuración › «Sitio web»
- [ ] Clásico: no ofrece Secciones, Instagram ni indicaciones *(C6-ZA-5)*. Servicios cuelga de Profesionales; Horarios
  avisa que sin Profesionales queda el resumen *(C6-ZA-6)*. Ningún texto promete fotos ni tres estilos *(C6-ZA-3)*.
- [ ] Subir y quitar la imagen de Base «Partida» (JPEG, tope del server); quitar no deja nada colgado en la página.
- [ ] Dirty-guard del Drawer, «Guardando…» al instante, sin doble envío.

### Pedido del Sitio y bandeja por tema
- [ ] «Pedir el Sitio» → ticket en Plataforma › Tickets con el tema «Pedido del Sitio»; el panel dice «Pedido enviado».
  Bloqueado en solo lectura. «Bonificado con el pago anual» solo con la oferta vigente para el plan *(C6-ZA-4)*.
- [ ] Plataforma cierra el ticket sin otorgar → el panel deja de decir «Pedido enviado» y se puede pedir otra vez
  *(C6-ZA-2)*.
- [ ] `/contacto?motivo=sitio-pro` → ticket LEAD con tema «Sitio PRO»; el filtro «Tema» de Tickets separa los dos.

### Plataforma › Sitios
- [ ] Otorgar el Sitio con motivo → el consultorio pasa a «Precisa» *(E2E2)*; revocar → vuelve a Base. La auditoría lleva
  solo el largo del motivo *(C6-ZA-7)*. La tarjeta del Sitio está en la pestaña Suscripción del consultorio.
- [ ] «Para revisar» lista las bonificaciones en pausa por pago, baja o plan (no las suspendidas por Plataforma).

### `/consultorios` y presentación del profesional
- [ ] Prender «Aparecer en la página de consultorios» (Titular, con confirmación) → aparece con nombre, logo, ciudad y los
  dos accesos, sin teléfonos, mails ni nombres de profesionales; Plataforma lo oculta con motivo → desaparece y el
  consultorio ve el motivo *(E2E7)*.
- [ ] Con menos de 3 listados la página tiene `noindex` y no está en el sitemap; con 3 o más, sí. Vacía: «Estamos sumando
  los primeros consultorios.»
- [ ] Buscador y filtro por tipo con JS; sin JS, la lista completa.
- [ ] `/consultorios/<slug>` (directorio): el canónico apunta a `/<slug>` solo si la sede está en Sitio *(C6-ZA-8)*.
- [ ] Presentación del profesional en el sitio: el texto respeta el largo del CHECK; la foto solo si el estilo la pinta
  («Precisa» no) *(C6-ZA-11)*.

## GA C7 · Configuración por secciones y seguridad de la cuenta (21-nov-2026)

Corrida 7 de GA (SET + MKT-3, sin migración nueva; usa M42b; ADR-061). Hallazgos y defaults en
[AUDIT «Ronda GA · corrida 7»](AUDIT.md#ronda-ga-c7). Cubierto por E2E: `[GA-SET-E2E-2..5b]`, `[GA-SET-E2E-7]` y
`[GA-SET-SEG-1..3]` (`-6`/`-6b`, el email de punta a punta, en fixme). A mano en Chrome con ventana, a 390 y a 1728; WebKit
con sesión recién en staging (sobre http las cookies `Secure` no quedan). Nunca en TMP; en prod, en el consultorio de QA.

### Barra por rol
- [ ] **Compu:** barra lateral con las 8 secciones; cada rol (Titular, Co-titular, Profesional, Secretaría con y sin
  «Configuración», Facturación) ve solo sus pestañas; sin `?tab=` entra en su inicial (`general` → `mi-agenda` → `agenda`).
  Teclado: Tab recorre la barra, Enter abre y el foco queda en la pestaña *(E2E3)*.
- [ ] **Celular:** sin `?tab=` muestra la lista, sin ninguna marcada *(C7-QA-6)*; entrar → «‹ Configuración» vuelve a la
  lista; con cambios sin guardar, el dirty-guard frena la vuelta *(E2E2)*.
- [ ] Links viejos (`?tab=mis-fichas`, `?tab=soporte#accesos`, `?tab=general#funciones`, `?tab=general#portal-paciente`)
  llegan a su pestaña nueva; la Secretaría con `?tab=general` cae en su inicial *(E2E4)*. Una sesión de soporte con
  `?tab=seguridad` va a `/cuenta/seguridad`.

### Buscador «¿Dónde cambio…?»
- [ ] Buscar «contraseña», «logo», «seña», «turnero», «WhatsApp»: cada resultado abre su pestaña y baja al ancla; solo
  ofrece lo que el rol ve. El índice baja en el primer foco del campo, no con la página.

### Hogares únicos, contacto y ficha
- [ ] Cada opción se edita en un solo lugar; las otras puertas muestran el estado con un enlace (matrícula, firma, turnero
  propio y de otros, plazos, seña, logo, avisos de la sala).
- [ ] Contacto del consultorio (teléfono, WhatsApp, email) en «Datos del consultorio»: guardar y verlo en el sitio, el
  turnero y «Mis datos» del portal. «Sitio web» lo muestra como resumen con enlace.
- [ ] «Datos del consultorio»: cambiar de pestaña con el nombre a medio tipear pide confirmar *(C7-QA-5)*.
- [ ] Ficha del profesional: lo guardado en Mi agenda (Servicios, Horarios, Excepciones, Turnero, Cancelaciones y cobros)
  se ve igual en Profesionales › esa persona, y al revés.
- [ ] Menús de cuenta (barra superior y lateral): «Turnero online · Aparecés / No aparecés» lleva a Mi agenda › Turnero;
  «Indicadores de Inicio» (antes «Ajustes») elige solo los indicadores; la paleta está en Apariencia.

### Cobros y avisos
- [ ] Cobros: «Política» (plazos, seña, cargo por ausencia, planes) y «Mercado Pago del consultorio»; el interruptor «Usar
  la cuenta del consultorio para los profesionales sin Mercado Pago» está en la seña.
- [ ] Avisos (Mi cuenta): push por evento, avisos de la sala y «Dispositivos de Avisos»; el menú «Vista» de la agenda
  muestra el estado con enlace.

### Seguridad con dos dispositivos (A = este, B = otro navegador)
- [ ] Cambiar la contraseña en A (con la actual mal: «La contraseña actual no es correcta.»): A sigue, B se corta en el
  próximo clic y va al login; se entra con la nueva y no con la vieja *(E2E5, E2E5b)*. Llega el mail «Cambiaste tu
  contraseña».
- [ ] Con 2FA: pide el código antes del cambio y después A sigue verificada *(SEG-2)*. Con app de autenticación y sesión que
  entró por código de email: cierra todas y el login dice «Cambiaste tu contraseña. Entrá de nuevo.».
- [ ] «Cerrar sesión en los otros dispositivos»: confirma, A sigue y B se corta en el acto *(SEG-1)*; la tarjeta avisa que
  los avisos al celular siguen y enlaza a «Dispositivos de Avisos». Actividad: un solo renglón «Cerraste las otras
  sesiones» (no aparece por cada cambio de contraseña) *(C7-ZA-5)*.
- [ ] `?tab=seguridad#sesiones` y `#dos-pasos` bajan al ancla cuando el panel termina de cargar *(SEG-3)*.

### Confirmación de email
- [ ] Pedir el cambio: «Te mandamos un link a j***@… Vence en una hora.», mail al nuevo con el link y aviso al actual. Con
  un email tomado, la pantalla dice lo mismo (no lo delata) y el buzón pedido recibe «No cambió nada».
- [ ] Abrir el link sin sesión → login y vuelve *(E2E7)*; confirmar → todas las sesiones se cierran, al login con «Listo.
  Entrá con tu email nuevo.»; el viejo no entra; el link usado o vencido da el mensaje único. Mails a los dos buzones.
- [ ] Cuenta de Google: «Entrás con Google…», sin «Cambiar email»; paciente del portal: «escribinos»; Auth caído: «No
  pudimos ver tu cuenta» con «Reintentar» *(C7-ZA-1)*.

### Portal «Mi cuenta» y «Mis datos»
- [ ] Hub: barra «Inicio · Consultorios · Mi cuenta»; `/portal/perfil` con Mis datos, Avisos, App, Legales y Cuenta (email
  solo lectura, cerrar sesión, en todos lados, eliminar). `/portal/ajustes` redirige a `#cuenta`.
- [ ] Dentro de un consultorio: «Mis datos en <consultorio>» con «Pedir un cambio», WhatsApp, contacto del consultorio y
  «Cerrar sesión» (también desde la PWA instalada del consultorio).

## GA WA2 · WhatsApp v2, teléfonos, modal «Nuevo turno», precios y `/condiciones` (25-nov-2026)

Tanda pre-push WA2 de GA (M42c y M42d; ADR-062). Hallazgos, defaults y preguntas en
[AUDIT «Ronda GA · WA2»](AUDIT.md#ronda-ga-wa2). Cubierto por E2E: `[GA-WA2-E2E1..7]` (`tests/e2e/ga-wa2.spec.ts`) y
`[GA-BK-E2E1..2]` (`ga-bk-nuevo-turno.spec.ts`), más `npm run diagnose:whatsapp` con el simulador (S1..S13 del alta clásica y S14..S19 de la coexistencia, 19 ✓; contra Meta real, `--sandbox` y `--sandbox --coexistence`, §0.13 de EXTERNAL-CONFIG). A mano en Chrome
con ventana (puerto ≥ 3200), a 390, 1366×695 y 1728; WhatsApp siempre con el Meta falso (`npm run dev:local`), nunca contra
Meta real. Nunca en TMP; en prod, en el consultorio de QA.

### Modal «Nuevo turno» (BK)
- [ ] **Desde el botón:** profesional → la lista de servicios nunca queda vacía («Servicios de X» arriba, «De otros
  profesionales» abajo con quién lo atiende); cambiar de profesional no borra el servicio *(E2E1)*.
- [ ] Sin servicio, fecha y hora quedan plegadas («Se habilita al elegir el servicio»); con servicio, la tira de días marca
  los que tienen libres y los horarios dependen del servicio. Teclado: flechas recorren la tira de días *(ZB)*.
- [ ] Par profesional-servicio inválido → tarjeta + selector «cualquiera»; elegir un horario fija al profesional *(E2E2)*.
- [ ] «¿Otro horario?» despliega la hora manual (D-BK-1); con un par inválido no deja guardar con un error claro. «Bloquear
  horario» desde el botón arranca a las 09:00.
- [ ] **Desde una celda de la agenda:** la fecha y la hora vienen de la celda y el servicio se elige igual primero.
- [ ] Con un solo profesional en todo el consultorio, viene elegido; con más, no (D-BK-2). Un servicio que nadie atiende:
  «Ningún profesional lo atiende todavía».
- [ ] Paciente nuevo en línea: el texto legal de WhatsApp topado a 3 renglones con scroll; las validaciones saltan
  **antes** de crear el paciente (un error de horario no deja un paciente suelto). A 1366×695 con el alta abierta, los
  horarios piden scroll (conocido).

### `PhoneInput` en cada superficie (TEL)
- [ ] Alta de paciente (drawer y modal), «Editar paciente» y otros teléfonos; turnero (Celular y emergencia); portal
  (incorporación, «Mis datos», pedido de cambio); Configuración › Datos del consultorio (Teléfono y WhatsApp), Sedes, Mi
  agenda; onboarding (los dos teléfonos y la sede); Plataforma › consultorio; landing (contacto) y ticket de sesión; prueba de
  WhatsApp.
- [ ] En cada uno: adorno «+54», teclado telefónico en el celular, formato nacional al salir y «Se guarda como +54 9 …» con
  «WhatsApp ✓». Un fijo donde se pide celular da error; en un campo libre, «Es un fijo: no sirve para WhatsApp».
- [ ] «Falta el código de área» con 8 dígitos; el error de «incompleto» aparece al salir del campo (en el celular, el del
  fijo al instante). Un número ambiguo de 10 dígitos muestra el interruptor Celular / Fijo; con un celular o un fijo ya
  guardado, no *(ZB)*.
- [ ] Extranjero con «+598…»: «Número del exterior», apto para WhatsApp (no en Mi agenda › contacto ni en el import).
- [ ] Un teléfono viejo mal guardado se muestra con un aviso, no bloquea, y no viaja si no se toca (D-TEL-4). En el
  onboarding, uno viejo ilegible obliga a corregirlo para avanzar.
- [ ] Mostrar: perfil y lista de pacientes con `+54 9 11 2345-6789`; los links de WhatsApp (turno no disponible,
  directorio, «Compartir») abren `wa.me/549…`.

### WhatsApp del consultorio (Configuración › WhatsApp, con el fake)
- [ ] Conectar con step-up; con `WHATSAPP_SIGNUP_FEATURE` aparece «Usar el número que ya tengo en la app WhatsApp Business»
  (coexistencia): el popup termina sin PIN y la cuenta queda ACTIVE con la marca de coexistencia. «Volver a conectar» repite
  la coexistencia si la tenía.
- [ ] Plantillas «n/7» (con las dos de cancelación) y checklist de medio de pago. Prueba: «Se guarda como …» antes de enviar.
- [ ] Respuesta automática en Drawer: variables `{consultorio}`, `{telefono}`, `{email}`, `{turnero}`; más de 600
  caracteres o una variable desconocida da error. Con coexistencia nace apagada.
- [ ] Tarjeta «Avisos por WhatsApp activados por defecto» (Titular o co-titular): prender pide aceptar la declaración; la ve
  solo con el modo ≠ off.
- [ ] Lista «Números de los profesionales»: estado y `…6789`, nunca el número entero; desconectar uno con step-up *(E2E7)*.

### Mi WhatsApp (pestaña personal, `?tab=mi-whatsapp`)
- [ ] Un profesional conecta su número con coexistencia (step-up) → ACTIVE; respuesta y switches sin step-up *(E2E1)*. Con
  la cuenta del consultorio ACTIVE, el texto dice que los avisos salen por el del consultorio y el suyo queda de respaldo.
- [ ] No aparece en sesión de soporte ni para quien no es profesional; Mi agenda solo enlaza (hogar único).
- [ ] Desconectar: el texto explica cómo cortarlo también en la app (WhatsApp Business › Configuración › Cuenta ›
  Plataforma comercial). En el simulador, «PARTNER_REMOVED desde la app» la deja desconectada.

### Remitente, avisos y respuestas (con el fake)
- [ ] Sin cuenta del consultorio: el aviso de un turno sale por el número del profesional del turno; con la del consultorio
  ACTIVE, por la del consultorio.
- [ ] Recordatorio de las 18:00 → «Confirmo» en el simulador → la agenda muestra «Confirmó» *(E2E5)*. Ese turno no recibe el
  mail/push de las 08:00.
- [ ] **Cancelación:** el equipo cancela un turno que el paciente conocía → «Turno cancelado» *(E2E6)*; una serie entera →
  un solo «se cancelaron N»; en un replan, primero la cancelación y después «tenés N turnos» *(ZA-1, ZA-3)*. No sale si
  cancela el paciente (portal o link), si se archiva, si el turno ya pasó o si se creó y canceló sin aviso previo.
- [ ] Un profesional suspendido o archivado deja de enviar aunque su cuenta siga conectada *(ZA-2)*.
- [ ] Texto libre al número → la respuesta propia, una vez cada 24 h; desde otro número del consultorio, no responde.
  BAJA por un número revoca en todo el consultorio.

### Consentimiento por defecto
- [ ] Con el default prendido: alta del staff, modal con paciente nuevo, turnero y portal muestran la casilla **tildada con
  el texto legal a la vista** *(E2E3, E2E4)*; se puede destildar. «Editar paciente» no la pretilda (muestra la pista).
- [ ] Un paciente con BAJA nunca aparece pretildado. Tildada sin celular (o con un fijo): el alta sigue sin registrar
  consentimiento. El texto nuevo dice «se cancelan» y «o del profesional que te atiende».

### Plataforma › WhatsApp
- [ ] Una fila por cuenta (consultorio o profesional con iniciales), con coexistencia, estado, calidad y plantillas; sin
  teléfonos completos. «Forzar desconexión» pide motivo; «Resincronizar plantillas» completa las que falten.

### Precios, `/condiciones` y botones del pie (PRC, LEGC)
- [ ] `/precios` y la home: Individual $ 23.400, Consultorio $ 78.900, Clínica $ 136.900 (montos del 29-nov); etapa anual con el
  precio equivalente grande ($ 19.890 / $ 67.065 / $ 116.365) y el 15 %, Sitio bonificado y «hasta el 31 de marzo de 2027»; «Pagar mensual» muestra los de lista.
- [ ] `/signup` y `/condiciones` dicen 30 días de prueba en Individual. Plataforma › Precios › historial: las filas de M42d
  como «Script o cron».
- [ ] `/condiciones` (precios leídos del catálogo, arrepentimiento, baja) a 390 y a 1728.
- [ ] Pie de toda página pública: «Botón de arrepentimiento» y «Darme de baja» → formulario sin login, mensaje ya escrito,
  número de pedido en pantalla; el ticket llega a Plataforma › Tickets con el tema «Arrepentimiento» o «Baja». Con sesión
  abierta tampoco pide nada.

## <a id="hotfix-29nov"></a>Hotfix post-deploy (29/30-nov-2026): pasaporte, turnero, mails, agenda, sitio, «Eliminar» y «No mostrar»

Checklist del hotfix de AUDIT [«Ronda GA · hotfix post-deploy»](AUDIT.md#ronda-ga-hf) (sesiones `HF-*`, tests `[HF-*]`). Se corre
**después de aplicar M42e en prod** ([RUNBOOK «M42e en prod»](MIGRACIONES-RUNBOOK.md#m42e)) y del deploy del código, en un
**consultorio de QA propio y nunca en TMP**; con dos usuarios de QA (Titular o profesional, y Secretaría) y, para el portal, un
paciente de QA con cuenta. Texto esperado = literal del código (archivo entre paréntesis). Fecha: ____ · Quién: ____ · Consultorio de QA: ____

### Pasaporte opcional (HF-PASS)

- [ ] **Alta del staff.** Pacientes › «Nuevo paciente» (cajón «Cargar paciente», `components/patients/new-patient-drawer.tsx:194,208`):
  entre «DNI» y «Nacimiento» hay «Pasaporte (opcional)» (`lib/passport.ts:28`). Cargá `ab 123456` → el paciente se crea y el
  hero dice «… · Pasaporte AB 123456» (mayúsculas, `components/patients/profile/hero.tsx:1128`). Sin pasaporte: se crea igual, sin esa línea.
- [ ] **Inválido.** Con `a1` (o 31 caracteres) el campo dice «Revisá el pasaporte: de 3 a 30 letras o números.» y no se crea
  nada (`lib/passport.ts:25`).
- [ ] **Editar.** «Editar» (profesional) y «Editar datos» (Secretaría, `edit-patient-drawer.tsx:673-679`) muestran el pasaporte; cambiarlo
  lo guarda; **vaciarlo lo borra**; abrir y guardar sin tocarlo no lo cambia. El DNI no se toca.
- [ ] **Modal «Nuevo turno».** Agenda › «Nuevo turno» › Paciente › «Nuevo paciente»: «Pasaporte (opcional)» al lado del DNI
  (`components/agenda/booking-modal/patient-section.tsx:94-101`); el alta en línea sigue entrando en una pantalla de recepción justa.
- [ ] **Portal, incorporación.** Una cuenta nueva ve «Pasaporte (opcional)» junto al DNI en «Completá tus datos»
  (`components/portal/auth/onboarding-form.tsx:124-127`); sin pasaporte avanza igual.
- [ ] **Portal, «Mi cuenta».** «Datos personales» tiene «Pasaporte (opcional)» (`components/portal/profile/details-form.tsx:123-129`,
  `profile-copy.ts:30,33`); vacío lo borra; inválido da el mismo copy. No cambia ninguna ficha de un consultorio directo.
- [ ] **Pedido al consultorio.** «Mandar el cambio a tus consultorios» con un pasaporte nuevo: cada consultorio ve el pedido con
  «pasaporte» y, al aprobarlo, llega a la ficha (a diferencia del DNI, que no viaja) (`lib/portal-pending-changes.ts:29-77,281`).
- [ ] **Se ve y se exporta.** El pasaporte de la ficha aparece en «Perfil» del consultorio del paciente en el portal y en el
  export completo del consultorio (columna `passport`, `lib/tenant-export-logic.ts:123-124`). **No** está en el CSV de pacientes
  ni en la vista de imprimir (afuera a propósito).

### Turnero y gestión del turno (HF-TRN)

- [ ] **«Continuar» pegado al pie.** En el link del turnero del consultorio de QA (Configuración › Turnero › «Copiar link») a 390 px, en «Profesional», «Servicio» y «Fecha y
  hora» la barra con «Continuar» queda pegada abajo mientras la tarjeta sigue más abajo; en «Tus datos» no es pegada
  (`components/booking/public-booking-wizard.tsx:624-628`, `public-booking.module.css:201`).
- [ ] **Extranjeros.** En «Tus datos», «Celular» muestra «+54» como **botón** con la ayuda «¿Número del exterior? Tocá «+54» o
  escribilo con + y el código del país.» (`components/ui/phone-input-logic.ts:43-47`); tocarlo pasa a «+» y acepta `+598 …`. En
  el resto de la app (Pacientes) el «+54» sigue siendo adorno.
- [ ] **Alineación.** «Celular» y «Email» quedan alineados arriba (la ayuda del celular no baja al email).
- [ ] **«Más datos».** El pliegue dice «Más datos: obra social, afiliado, etc. (opcional)» (`components/booking/wizard/data-step.tsx:75-78`);
  con algo precargado arranca abierto.
- [ ] **Pasaporte en el turnero.** «Pasaporte (opcional)» junto al DNI, con «Si sos de otro país.» (`data-step.tsx:267-283`); el DNI
  **sigue obligatorio**. Con un valor inválido, al salir del campo dice «Revisá el pasaporte: de 3 a 30 letras o números.» y
  «Confirmar turno» queda apagado. Reservar con un DNI **nuevo** y pasaporte `ab123` → la ficha nueva lo guarda como `AB123`.
- [ ] **DNI de una ficha existente.** Reservar con el DNI de un paciente ya cargado y otro pasaporte: **la ficha no cambia** y la
  nota del turno dice «Pasaporte declarado online: …» (`lib/public-booking-internal.ts:592-593`); con el mismo pasaporte, sin nota.
- [ ] **Gestión del turno (invitado).** Cancelar desde el link → arriba «Turno cancelado» (`role="status"`, `components/booking/manage/status-card.tsx:18`)
  con «Cancelaste el turno. Le avisamos al consultorio.» (`components/portal/clinic/clinic-copy.ts:51`) y «Sacar otro turno»; reprogramar → «Turno reprogramado» con «Nuevo día y
  horario: <día>, <hora>, con <profesional>.» (`status-card.tsx:20`, `components/booking/manage/guest-booking.tsx:113,235`).

### Mails al email tipeado (HF-MAIL)

- [ ] **Ficha sin email.** En el consultorio de QA, cargá un paciente con DNI y **sin email**. En el turnero, sacá un turno con ese
  DNI, un celular y un email tuyo: el resultado dice «Te mandamos un email con los datos del turno.» (`components/booking/booking-result.tsx:70`)
  y **llega el mail de turno confirmado a ese email**, saludando con el nombre que tipeaste y **sin** el botón «Crear mi cuenta».
  La ficha del paciente **sigue sin email** (H4).
- [ ] **Reprogramar y cancelar.** Desde el link de gestión de ese turno, reprogramar y cancelar mandan sus mails al mismo email tipeado.
- [ ] **Controles.** Con DNI de una ficha **con** otro email, los mails van al email de la ficha, nunca al tipeado; un paciente con
  cuenta recibe en el email de su cuenta; un turno hecho por el equipo desde la agenda **no** usa el email tipeado (afuera a propósito).

### Agenda: tarjetas y «No mostrar» (HF-AG, HF-HIDE)

- [ ] **Sin «1 de 1».** Agenda › «Por profesional» con **un solo** profesional: los turnos no muestran «1 de 1» ni suman una línea; en
  una franja con cupo > 1 sí dice «2 de 3» y en un sobreturno «2 de 1» (`components/agenda/grid/slot-cell.tsx:112`).
- [ ] **Ancho de las tarjetas.** Con un profesional a pantalla ancha (≥ 760 px de celda): 1 turno ocupa 1/3, 2 van 50/50, 3 van
  33/33/33 y 4 o más, 25 % c/u (de a 4 por fila); con varias columnas angostas, las cards apiladas de siempre
  (`slot-cell.module.css:1-20,66-110`). Probar también «Por sala».
- [ ] **X «No mostrar».** Un turno **cancelado** muestra una «×» en su tarjeta (tooltip «No mostrar», nombre «No mostrar en la
  agenda», `components/agenda/grid/hide-cancelled.tsx:19`) en Día, Por profesional, Por sala, Semana (y su modal) y Lista; un turno
  vivo no. Tocarla pregunta «¿Ocultar este turno cancelado de la agenda? Lo seguís viendo en la ficha del paciente.»
  (`hide-cancelled-run.tsx:10-16`); «Ocultar» → «Listo, ya no aparece en la agenda.» y el turno desaparece de la agenda.
- [ ] **Sigue en el resto.** El turno oculto sigue en la ficha del paciente › Turnos (como cancelado), en Archivados si estaba, y en
  Reportes y Caja. Tocar la «×» no abre el detalle del turno.
- [ ] **Vuelve solo.** Desde la ficha, reactivar el turno → vuelve a la agenda. Cancelarlo **otra vez** → se ve de nuevo (con su «×»).
  Facturación y un profesional sin relación con el paciente **no** ven la «×» (`lib/agenda-hide-internal.ts:66`).

### Eliminar turno y paciente (HF-ARC)

- [ ] **Turno, Secretaría.** Como Secretaría, abrí el turno de **otro** profesional: el drawer trae «Eliminar turno»
  (`components/agenda/booking-drawer/status-actions.tsx:149`); el confirm dice «¿Eliminar este turno?» con el botón «Eliminar»
  (`status-actions.tsx:83-85`), mientras guarda «Eliminando…». Un turno vivo se cancela con los mismos avisos y queda en
  Configuración › Archivados (se restaura **cancelado**). El perfil › Turnos dice «Eliminar» en el menú de la fila
  (`components/patients/profile/views/turnos-view.tsx:177-181`).
- [ ] **Paciente, Secretaría y Titular sin agenda.** En el perfil de un paciente (rama administrativa) está «Eliminar paciente»; en
  Pacientes, el menú «⋯» de la fila tiene «Eliminar paciente». Confirma «¿Eliminar este paciente?» con «<nombre> va a los pacientes
  archivados: deja de aparecer en el listado y lo podés reactivar desde Pacientes, en «Ver archivados». Sus datos, los turnos, la
  historia clínica y el historial se conservan. Si usaba el portal, se desvincula su cuenta.» (`components/patients/patient-archive-flow.tsx:26-38`).
  Con el módulo `planes` pregunta primero qué hacer con los planes vivos (ese cuadro todavía dice «Archivar paciente» / «Archivar»: pendiente, AUDIT D-HF-3). Aviso «Paciente archivado»; «Reactivar paciente» lo devuelve.
- [ ] **Quién no.** Facturación **no** ve «Eliminar paciente» y, si lo fuerza, el server dice «Tu rol no archiva pacientes.»; un
  profesional ve el botón solo en sus pacientes (`lib/patients.ts:192-204`). El co-titular y el profesional que atiende siguen pudiendo.
- [ ] **Lista de pacientes.** La columna «Profesional» ya no dice «(a cargo)»; el menú de la fila **pregunta antes** de archivar.
  Nada se borra: el paciente sigue en «Ver archivados» y en Configuración › Archivados.
- [ ] **Los otros tipos no cambian.** Archivos, servicios, obras sociales, equipo y sedes siguen diciendo «Archivar» / «Restaurar».

### Nota del consultorio (HF-NOTE)

- [ ] **Sin nota.** El hero de un paciente sin nota **no** muestra recuadro: «Agregar nota» está en la fila de acciones, al lado de
  «Agregar turno» (también en el celular, fuera del «⋯») (`components/patients/profile/office-note.tsx:245`, `hero.tsx:539`).
- [ ] **Con nota.** Una nota corta se ve en un recuadro discreto con «Editar»; una de 140 caracteres o más, o con un salto de línea,
  se recorta a **2 renglones** con «Ver todo» (despliega ahí mismo) y «Ver menos» (`office-note.tsx:191-196,54-57`).
- [ ] **Drawer.** El cajón no repite el título arriba del campo (un lector de pantalla igual lee «Nota del consultorio»), el pie va
  alineado como el de «Editar paciente» y el campo mide unos 7 renglones y crece. Soporte y el modo lectura ven la nota entera con «Ver todo».

### Precios y sitio (HF-WEB)

- [ ] **Interruptor de precios.** En `/precios` y en la home, el interruptor dice «Pago anualizado» (por defecto, con el mensual
  equivalente en grande) y, prendido, «Pago mensual» con los precios de lista $ 23.400 / $ 78.900 / $ 136.900
  (`components/marketing/pricing/pricing-section.tsx:91,93`). Con la etapa «lista» no hay interruptor.
- [ ] **Tarjetas de profesionales del sitio.** En `/<slug>` de un Sitio **clásico** y de uno «Precisa»: tarjetas de superficie lisa
  (borde fino neutro, sin degradé ni sombra), con la **foto** a sangre en el tercio de arriba, o las iniciales si el profesional no
  la tiene o no la publica; «Precisa» sí muestra la foto del profesional (`lib/clinic-site-logic.ts:474-481`), pero **no** pinta
  portada ni galería. Un profesional solo no se estira a todo el ancho. En «Semana» las franjas son renglones sin fondo teñido.

### Cierre del hotfix

- [ ] Todo en ✅, con M42e aplicada **antes** del deploy y `--post` en PASS (`post.M42e.columns`, `post.M42e.checks`).
- [ ] Hallazgos nuevos → AUDIT («Ronda GA · hotfix post-deploy»), con bloque A/B/C/D/E.

## <a id="salida-ga-26nov"></a>Salida a prod GA · 26-nov (checklist de QA manual en prod)

Salida a producción del push único **M36 → M42d** (CF6 + CF6d + GA + WA2), plan §14.7 de `…-nifty-flask.md`. Se corre
**después del push, del `--post` y del paso D** ([RUNBOOK «Push de la salida a prod del 26-nov»](MIGRACIONES-RUNBOOK.md#push-ga-26nov)),
siempre en **consultorios de QA propios** (el alta abierta permite crearlos; `scripts/qa-tenants.ts` o uno creado a mano con un
email descartable) y **nunca en TMP**. Reglas del 26-nov: `SIGNUP_MODE=open`; GA4 apagado (`NEXT_PUBLIC_GA_ID` vacía);
`SAAS_BILLING_MODE=off` siempre; Mercado Pago y WhatsApp en **sandbox**, en ventanas acotadas (D-GO-1 y D-GO-2,
[EXTERNAL-CONFIG §0.26](EXTERNAL-CONFIG.md#salida-ga-26nov)). Marcá cada casilla con fecha; un ❌ en alta, portal o Caja frena
abrir el alta a más gente. Texto esperado = literal del código (archivo entre paréntesis); `[verificar en pantalla]` = no se
pudo sacar del código y hay que leerlo en la pantalla real. Fecha de la corrida: ____ · Quién: ____ · Consultorio de QA: ____

### 0 · Precios en `/precios` y la home (M42d, montos del 29-nov)

- [ ] **Pagando el año (el modo por defecto):** en grande Individual $ 19.890, Consultorio $ 67.065 y Clínica $ 116.365 por mes;
  «Pagando el año: $ 238.680 / $ 804.780 / $ 1.396.380 en un pago» y «Precio regular: $ 23.400 / $ 78.900 / $ 136.900 por mes»;
  Sitio bonificado en Consultorio y Clínica, «hasta el 31 de marzo de 2027». «Pagar mensual» muestra $ 23.400 / $ 78.900 /
  $ 136.900. La home (teaser) con los mismos montos. Plataforma › Precios › historial: las 3 filas de precio de M42d como
  «Script o cron», con la nota «Precio de lista inicial (M42d, decisión de Martin del 29-nov)».

### 1 · Alta del consultorio (`SIGNUP_MODE=open`)

- [ ] **`/signup`, vista:** título «Creá tu consultorio»; bajada «Plan Individual con 30 días gratis. No te pedimos medio de
  pago.»; primer punto «30 días gratis, sin medio de pago.»; botones «Continuar con Google» (y Facebook si está prendido) y
  separador «o con tu email»; campos «Nombre y apellido», «Email», «Contraseña»; pie «¿Ya tenés cuenta? Ingresá»
  (`components/screens/signup-screen.tsx`, `components/screens/auth-feedback.ts:143`).
- [ ] **Casilla legal obligatoria:** la casilla dice «Acepto los Términos y condiciones y la Política de privacidad.» y viene
  **sin tildar** (`components/legal/legal-accept.tsx:59`). Con «Crear cuenta» sin tildarla: no envía (el navegador la marca como
  obligatoria) y, si llega al server, «Para seguir, aceptá los Términos y la Política de privacidad.» (`lib/legal.ts:63`).
- [ ] **Alta con email:** tildar, «Crear cuenta» (en curso: «Creando tu cuenta…») → pantalla «Revisá tu email» con «Te mandamos
  un email para confirmar tu cuenta.», «Lo enviamos a <email>…» y el botón «Reenviar el email» (`signup-screen.tsx:262-285`,
  `lib/auth.ts:70`).
- [ ] **Mail de confirmación, abierto en el celular:** asunto «Confirmá tu email para Consultorio Online», título «Confirmá
  tu email», botón «Confirmar mi email» (`lib/email/templates.ts:428-434`). El link abre `/onboarding` logueado, sin pedir
  contraseña de nuevo.
- [ ] **Email ya registrado:** repetir el alta con el mismo email → **la misma pantalla** «Revisá tu email» con el mismo
  mensaje (no revela que la cuenta existe) y, en el buzón, el mail «Ya tenés una cuenta en Consultorio Online» con título
  «Ya tenés una cuenta» (`templates.ts:481`).
- [ ] **Alta con Google:** en el paso 1 (junto al botón «Continuar con Google») se lee «Si continuás con Google, aceptás los
  Términos y la Política de privacidad.» (`components/auth/social-buttons.tsx:70`: el alta social acepta con esta nota, no con
  la casilla). Termina en `/onboarding` con la cuenta ya verificada.
- [ ] **`/onboarding`, el recorrido** (pasos con su eyebrow «Paso N · …»; la numeración exacta, [verificar en pantalla]):
  - **Consultorio:** «Contanos de tu consultorio»; campos «Nombre del consultorio», «Teléfono», «WhatsApp», «Email público»;
    «Tipo de consultorio» con «Kinesiología y osteopatía» y «Clínica general (otras especialidades)»; «¿Atendés pacientes?» con
    «Sí, atiendo» y «No, organizo el consultorio»; botón «Crear consultorio» (`steps-basic.tsx:172-322`).
  - **Sede:** «¿Dónde atendés?» (o «¿Dónde queda el consultorio?» si no atiende), botón «Guardar y seguir».
  - **Horario:** «¿En qué horario abre el consultorio?».
  - **Tu horario** (solo si atiende): «¿Qué días atendés vos?».
  - **Servicios:** «¿Qué servicios ofrecés?»; la duración se elige **de a 15 min** (grilla de `lib/service-durations.ts`), «Seguir».
  - **Obras sociales:** «¿Con qué obras sociales trabajás?»; «Particular» ya creada, con «Pacientes sin obra social» y el campo
    «Precio particular»; botón «Seguir» o «Seguir solo con Particular».
  - **Equipo:** «Equipo (opcional)», «¿Trabajás con más gente?» (o «¿Quiénes atienden?» si no atiende); invitar a un email
    descartable → fila «<email> · <rol> · pendiente»; botón «Seguir» (sin invitar, «Ahora no»).
  - **Listo:** «Tu consultorio está listo», con el resumen (Consultorio, Sede, Horario del consultorio, Tu horario, Servicios,
    Obras sociales, Equipo) y «Editar» / «Completar» por fila; botón «Ir a mi agenda» (o «Ir al panel» si no atiende).
- [ ] **Dirección pública (paso Consultorio, «Tu dirección»)**, con 3 casos:
  - **Libre:** «Libre. La página de tu consultorio va a estar en <host>/<slug>».
  - **Tomada** (probar con el slug de otro consultorio de QA): «<host>/<slug>: Esa dirección ya la usa otro consultorio. Elegí
    otra.» y chips «Libres:» con 2-3 sugerencias que se pueden tocar.
  - **Reservada** (probar `precios`, `ayuda`, `kinesiologia`): «Esa dirección está reservada para una página del sitio. Elegí
    otra.» con sugerencias (`lib/onboarding-logic.ts:141-145`). Una forma inválida: «Usá de 3 a 40 letras, números o guiones.»
- [ ] **«Tu consultorio está listo» → `/agenda`** (o `/dashboard` si no atiende) con el botón «Ir a mi agenda».
- [ ] **Plan y uso del Titular que atiende:** Configuración → «Plan y uso»: estado «En prueba» y «Te quedan 30 días de prueba
  (hasta el <fecha>).» (`lib/tenant-plan-usage-logic.ts:78-135`; puede decir 29 el mismo día según la hora). Plan **Individual**
  [verificar en pantalla el nombre del plan].
- [ ] **Repetir el alta con «No, organizo el consultorio»** (otro email descartable): en el paso Consultorio, la ayuda dice
  «Si no atendés, arrancás con la prueba del plan Consultorio para sumar a quienes atienden.»
  (`steps-basic.tsx:61-69`). Al terminar: Configuración → «Plan y uso» en **plan Consultorio con la prueba de 30 días** (los días
  de la fila Individual, A1 del plan §14.3, `[GA-GO-ALTA1..2]`): «En prueba» y «Te quedan 30 días de prueba…». **Un ❌ acá
  (estado «Activa» sin fin, o 0 días) frena abrir el alta**: es Consultorio gratis sin fin.

### 2 · Primer uso (consultorio de QA, primer día)

- [ ] **Turnero apagado:** una cuenta nueva no atiende turnos online. Configuración → «Turnero y portal» → tarjeta «Turnero del
  consultorio» → interruptor «Turnos online»: prenderlo (se muestra el link público y el texto «Tus pacientes reservan solos desde
  un link público.», `general-panel.tsx:1016-1043`). Los profesionales que quieras ofrecer, con «Aparece en el turnero online» en
  «Profesionales». Abrir el link en una ventana privada: el turnero abre.
- [ ] **Modal «Nuevo turno»** (agenda → «Nuevo turno»): servicio → días con libres → horas; «¿Otro horario?» despliega la hora manual;
  probar a **1366 px** y a **390 px** (sin desborde; a 1366×695 con el alta de paciente abierta los horarios piden scroll, conocido).
  Detalle en «GA WA2 › Modal Nuevo turno (BK)» arriba.
- [ ] **Teléfonos (`PhoneInput`) en el alta de paciente:** un celular argentino («11 5555-1234» → «Se guarda como +54 9 11 5555-1234»
  y «WhatsApp ✓»); un fijo («11 4555-1234» → «Es un fijo: no sirve para WhatsApp» donde se pide celular); un extranjero («+598 …» →
  «Número del exterior»). Detalle en «GA WA2 › PhoneInput en cada superficie (TEL)».

### 3 · Portal del paciente (`PORTAL_AUTH_MODE=link`, el default)

Con un paciente de QA que tenga **un email tuyo descartable**.

- [ ] **Invitar:** perfil del paciente → botón «Enviar al portal» (si ya tiene cuenta, «Reenviar portal»; mientras envía,
  «Enviando…») (`components/patients/profile/hero.tsx:622`). Mail con asunto «<consultorio> te dio acceso a tu portal de
  paciente», título «Tu portal de paciente» y botón «Entrar a mi portal» (más el segundo link si venció el primero:
  `lib/email/templates.ts:355-381`).
- [ ] **`/portal/vincular`:** la pantalla dice «<consultorio> te invita a su portal de pacientes», con los beneficios («Ver tus
  turnos, cambiarlos o cancelarlos»…), el botón **«Aceptar invitación»** (en curso «Vinculando…»), «No soy yo · usar otra cuenta» y
  «La invitación vence el <fecha>» (`app/(portal)/portal/vincular/page.tsx:174-181`). *(El plan lo llamaba «Vincular»: el rótulo
  real es «Aceptar invitación».)*
- [ ] **Ingreso por link y incorporación:** primer ingreso sin Términos aceptados → `/portal/incorporacion`: «Completá tus datos»,
  «Es una sola vez…», campos «Nombre», «Apellido», «Celular» y la casilla «Acepto los Términos y condiciones y la Política de
  privacidad.» (`app/(portal)/portal/incorporacion/page.tsx:110`, `components/portal/auth/onboarding-form.tsx:103-135`). Los datos
  vienen precargados tal como los cargó el consultorio. Después → `/portal/bienvenida`: «¡Listo, <nombre>!» y «Encontramos tus
  turnos en este consultorio. Desde ahora los ves acá.» (`bienvenida/page.tsx:67-75`).
- [ ] **Hub y consultorio:** `/portal` (hub, marca de la plataforma) y `/portal/c/<slug>` (solo la marca del consultorio). El botón
  «Sacar turno» abre el turnero con los datos del paciente.
- [ ] **Sacar turno** respetando los plazos del portal (cargados antes en «Turnero y portal»): el turno aparece en «Mis turnos».
- [ ] **Cambiar día y horario** (detalle del turno → «Cambiar día y horario»): «Elegí otro día», «Elegí un horario», «Mismo
  servicio y profesional. Te quedan N cambios para este turno.», «Confirmá el cambio» (Antes / Ahora), «Confirmar cambio» →
  «Listo, cambiamos tu turno». Al agotar los cambios: «Ya hiciste los cambios que se pueden hacer desde acá. Escribile al
  consultorio.» (`lib/portal-self-service-copy.ts:113-146`, `:294`).
- [ ] **Cancelar con plazo:** «Cancelar turno» → «¿Cancelar tu turno?» → «Sí, cancelar turno» / «No, mantener el turno» →
  «Cancelaste el turno. Le avisamos al consultorio.» (`portal-self-service-copy.ts:44-66`).
- [ ] **Cancelar sin plazo:** con seña o cargo configurado, «Cancelar igual» → «¿Cancelar igual?» con «Ya pasó el plazo para
  cancelar sin costo.» y lo que se pierde; sin seña ni cargo, «Escribile al consultorio» con «Copiar mensaje» / «Mensaje copiado»
  (`portal-self-service-copy.ts:88-102`).
- [ ] **Documento compartido:** desde la ficha, compartir un documento con el paciente → mail «Tenés un documento nuevo de
  <consultorio> en tu portal» (botón «Ver mis documentos») → el PDF abre en el portal. **Anular** el documento desde la ficha: desaparece
  del portal y llega el mail «<consultorio> actualizó un documento de tu portal» (título «Documento no disponible», botón «Ir a mis
  documentos») (`templates.ts:759`, `:789`).
- [ ] **Ejercicios y `/e/<code>`:** un ejercicio compartido llega al portal; el link corto `/e/<code>` abre sin sesión
  [verificar en pantalla el título de la página].
- [ ] **Pedido de cambio de celular:** «Mis datos» → pedir el cambio: se ve «11 xxxx-xxxx» (formato nacional), nunca el `+549…`
  crudo.
- [ ] **Mi cuenta → «Cerrar sesión en todos lados»** (`components/portal/profile/profile-copy.ts:17,116`): cierra también otra
  pestaña o navegador abierto con la misma cuenta; al volver a entrar pide el link.
- [ ] **Invitado del turnero → «Creá tu cuenta» → `/portal/reclamar`:** sacar un turno en el turnero **sin** cuenta; en la pantalla
  del resultado, «Creá tu cuenta» («Podés seguir tus turnos, cancelarlos, modificar datos y tener un seguimiento con tu
  profesional.») y el botón «Crear mi cuenta» (`components/booking/result-extras.tsx:37-39`). Al terminar, la ficha queda
  vinculada y el turno aparece en «Mis turnos».
- [ ] **PWA en un iPhone real:** Safari → Compartir → «Añadir a pantalla de inicio»; abre en pantalla completa con el icono del
  consultorio (`manifest.webmanifest` del portal); entrar, cerrar y volver a abrir sin perder la sesión.

### 4 · Caja (sin Mercado Pago)

- [ ] **Cobro a mano:** en un turno realizado (drawer del turno o `/sala`), «Registrar cobro» con «Importe» y el medio de pago
  elegido a mano (sin preselección) → «Marcar pagado · $…» (`components/scenes/cobro.tsx:28`). El cobro entra en `/caja`.
- [ ] **`/caja`** («Caja»): «Cobrado hoy» por profesional, «Por medio de pago» y «Reparto vigente» (con un reparto cargado en
  Mi agenda: el profesional que destina ve «Destina» y el que recibe, «Recibe»; `components/caja/caja-view.tsx:33-52`). El total
  coincide con lo cobrado.
- [ ] **Cargo por ausencia cobrado a mano:** marcar un turno «Ausente» con la multa prendida → «¿Cobrar cargo por ausencia de $X?» →
  «Cobrar cargo por ausencia» / «Cobrar $X» (`components/billing/fee-collect-modal.tsx:48-54`); el chip «Debe $X» desaparece y el
  cobro entra una sola vez en `/caja`.

### 5 · Mercado Pago sandbox (ventana acotada, D-GO-1)

**Ventana:** avisar antes a TMP; el sandbox es **global** (no hay lista de consultorios). Al terminar se vuelve a `off`.

- [ ] **Consola de Mercado Pago** (EXTERNAL-CONFIG §0.12): app con OAuth + PKCE, scopes `offline_access read write`, redirect
  `/api/mp/oauth/callback`, webhook de Pagos a `/api/webhooks/mercadopago`, 3 usuarios de prueba (cuáles y para qué, en EXTERNAL-CONFIG §0.12).
- [ ] **Vercel › Production:** `MP_CONNECT_MODE=sandbox`, `MP_OAUTH_CLIENT_ID`, `MP_OAUTH_CLIENT_SECRET`, `MP_CONNECT_WEBHOOK_SECRET`
  (`SECRET_BOX_KEYS` ya cargada) → **redeploy**. `SAAS_BILLING_MODE` **sigue en `off`**.
- [ ] **Diagnóstico:** `npm run diagnose:mp-connect -- --sandbox …` S1..S16 en verde (los argumentos, en EXTERNAL-CONFIG §0.12).
- [ ] **Conectar:** Configuración → «Mi Mercado Pago» (profesional) y «Mercado Pago del consultorio» (Titular) → «Conectar
  Mercado Pago» (pide la verificación en dos pasos) → autorizar con el usuario vendedor de prueba → cuenta «Conectada» con la
  insignia «Cuenta de prueba» (`lib/online-payments-copy.ts:225-247`).
- [ ] **Turnero con cobro Obligatorio** (Configuración → «Cancelaciones, seña y ausencias» o la ficha del profesional → «Seña
  online» → «Cobro» = «Obligatoria»: «El turno se confirma solo si paga.»):
  - **Pago aprobado** (comprador de prueba): vuelve a «¡Turno confirmado!» con «Recibimos tu pago. Abajo tenés los detalles y el
    comprobante.» (`components/booking/booking-result.tsx:130-140`).
  - **Pago rechazado:** «El pago no se completó» con «Te quedan N min para pagar» y «Intentar de nuevo»
    (`booking-result.tsx:199-202`).
  - **A los 15 min sin pagar:** «Se terminó el tiempo para pagar» con «Ya no tenés el horario reservado. Elegí otro para
    reservar.» y «Elegir otro horario».
- [ ] **Turnero con cobro Opcional** (con seña): el paso de pago ofrece «Reservar y pagar en el consultorio» y «Pagar ahora con
  Mercado Pago» **sin preselección** (`components/booking/wizard/payment-choice.tsx:29-30`); «Pagar ahora» rechazado → «El pago no se
  completó» con «No te preocupes: tu turno quedó reservado y lo pagás en el consultorio.»
- [ ] **Link de pago desde el turno:** drawer del turno → «Generar link de pago» (luego «Copiar», «WhatsApp», «Enviar link de
  pago», «Anular») → abrir `/pagar/<token>` en una ventana privada y pagar con el comprador de prueba → `/pagar` dice «¡Pago
  recibido!» → en la agenda el turno
  muestra «Pagado por Mercado Pago» (`lib/online-payments-copy.ts:143-153`).
- [ ] **Reintegrar:** desde `/cobros`, «Reintegrar» → «¿Reintegrar $X?» → «Reintegrar» → el turno pasa a «Reintegrado por Mercado
  Pago» (`online-payments-copy.ts:336-338`, `:144`).
- [ ] **Cobros y Caja:** el cobro sale en `/cobros` y **una sola vez** en `/caja`.
- [ ] **Plataforma › Sistema:** muestra el último webhook recibido.
- [ ] **Cerrar la ventana:** `MP_CONNECT_MODE=off` + redeploy; Configuración › «Mercado Pago del consultorio» deja de ofrecer
  conectar y el turnero reserva sin cobro online.

### 6 · WhatsApp sandbox (después de los pasos 1-5 de Meta, EXTERNAL-CONFIG §0.13)

Con la app de Meta en modo desarrollo (solo los testers completan el alta) y en un consultorio de QA (D-GO-2).

- [ ] **Vercel › Production:** `WHATSAPP_MODE=sandbox`, `WHATSAPP_APP_ID`, `WHATSAPP_APP_SECRET`, `WHATSAPP_CONFIG_ID`,
  `WHATSAPP_WEBHOOK_VERIFY_TOKEN` (≥ 32 caracteres) y `WHATSAPP_SIGNUP_FEATURE=whatsapp_business_app_onboarding` → **redeploy**.
- [ ] **Diagnóstico de supuestos S1..S19:** `npm run diagnose:whatsapp -- --sandbox …` (S1..S13: alta clásica, plantillas, envío, webhook
  firmado y `PARTNER_REMOVED`) y la corrida `--sandbox --coexistence` (S14..S19: popup de coexistencia sin `/register`, número ya en
  la Cloud API, plantillas con las 7, desconexión desde la app). Todo en verde antes de conectar un número. Los argumentos, en
  `scripts/diagnose-whatsapp.ts:59-65` y EXTERNAL-CONFIG §0.13.
- [ ] **Configuración › «WhatsApp»:** «Conectá el WhatsApp del consultorio» → «Conectar» (step-up de 2FA; popup de Meta) →
  «Conectamos el WhatsApp del consultorio.»; «Plantillas de mensajes» **n/7** aprobadas (con las dos de cancelación; mientras
  Meta revisa, «En revisión de Meta»); «Enviar un mensaje de prueba» → «Enviar prueba» → «Mandamos el mensaje de prueba…»
  (`components/configuracion/panels/whatsapp-panel-logic.ts:57-116`).
- [ ] **«Mi WhatsApp» con coexistencia** (`?tab=mi-whatsapp`): «Conectar mi WhatsApp» con la opción «Usar el número que ya tengo en
  la app WhatsApp Business» → insignia «También en la app» y la «Respuesta automática» **apagada** («La respuesta automática arranca
  apagada: los mensajes los leés vos en la app.») (`lib/whatsapp/copy.ts:193-199`, `my-whatsapp-panel.tsx:72-108`).
- [ ] **«Avisos por WhatsApp activados por defecto»** (Titular o co-titular): «Activar por defecto» pide tildar «Acepto la
  declaración» — «Confirmo que el consultorio le informa a cada paciente, al cargarlo, que va a recibir avisos de sus turnos por
  WhatsApp y que puede darse de baja respondiendo BAJA.»; sin tildar, «Para activarlo tenés que aceptar la declaración.»
  (`lib/whatsapp/copy.ts:171-188`).
- [ ] **Alta de paciente con la casilla tildada:** la casilla viene tildada con el texto a la vista («Vas a recibir por WhatsApp
  avisos de tus turnos (cuando se agendan, se reprograman, se cancelan y el día anterior) desde el número del consultorio o del
  profesional que te atiende. Los mensajes no incluyen datos de salud. Podés darte de baja cuando quieras respondiendo BAJA.») y se
  puede destildar (`lib/whatsapp/copy.ts` `WA_CONSENT_TEXT`).
- [ ] **Turnero a 390 px:** la casilla pretildada con el mismo texto; un teléfono fijo da error.
- [ ] **Turno agendado → aviso:** en el drawer del turno, «Historial de WhatsApp»: «Turno agendado» pasa de «Enviado» a
  «Entregado» y «Leído» (`WA_MESSAGE_STATUS_LABEL`).
- [ ] **El equipo cancela un turno que el paciente conocía:** sale «Turno cancelado» en el historial.
- [ ] **Recordatorio manual:** «Enviar recordatorio por WhatsApp» → el paciente toca «Confirmo» → en la tarjeta del turno el badge
  «Confirmó». Un segundo envío enseguida: «Ya se mandó un recordatorio hace poco. Probá de nuevo en unos minutos.»
- [ ] **BAJA:** el paciente responde BAJA → en su ficha «Se dio de baja por WhatsApp» y no sale ningún aviso más
  (`components/patients/whatsapp-consent-field.tsx:195`).
- [ ] **Respuesta automática editada:** las variables `{consultorio}`, `{telefono}`, `{email}`, `{turnero}`; «Así la ve el
  paciente» (vista previa); «Usar el texto de siempre» la restaura (`lib/whatsapp/copy.ts:225-246`).
- [ ] **El Titular desconecta el número de un profesional:** «Desconectar el número de este profesional» con la confirmación
  «Se dejan de mandar avisos desde ese número y se cancelan sus mensajes en cola…» (`WA_PRACTITIONER_ACCOUNT_COPY`).
- [ ] **Plataforma › WhatsApp:** una fila por cuenta (consultorio o profesional) y «Resincronizar plantillas» completa las que
  falten.
- [ ] **Recordatorio de las 18:00 por cron:** se mira **al día siguiente** (un turno agendado para pasado mañana con la casilla
  aceptada recibe el recordatorio a las 18:00 AR del día anterior).
- [ ] **Si se termina la QA sin Meta en verde:** `WHATSAPP_MODE=off` + redeploy.

### 7 · Suscripción (MPS): no se prueba en prod

- [ ] Con `SAAS_BILLING_MODE=off`, Configuración → «Facturación» muestra «Plan <plan> · …» y, si está en prueba, «Estás en la
  prueba hasta el <fecha>: hasta entonces no se cobra nada.» y **«Todavía no estamos cobrando desde la app.»**
  (`components/configuracion/panels/billing-panel.tsx:54,164`). No aparece ningún botón de «Dar de baja la suscripción» ni de débito.
- [ ] La suscripción con Mercado Pago (`suscripcionMp`) se prueba solo con el E2E del Mercado Pago falso (ya verde), hasta BIL o staging
  (D-GO-1). Queda documentada en el manual con `requiere: suscripcionMp`.

### Cierre de la checklist

- [ ] Los puntos 1 a 4 en ✅ (alta, primer uso, portal y Caja) y el 7. Los puntos 5 y 6, en ✅ o con `MP_CONNECT_MODE=off` /
  `WHATSAPP_MODE=off` ya restaurados y anotado por qué.
- [ ] Hallazgos nuevos → AUDIT («Ronda GA · salida a prod (26-nov)»), con bloque A/B/C/D/E.

> La misma información, para los usuarios, vive en el manual: [`.docs/manual/`](manual/) (un archivo por área; la descarga del
> completo es `npm run manual:build`).
