# Manual de Consultorio Online

Esta carpeta es el manual de software de Consultorio Online: qué hace la app, pantalla por pantalla, y cómo se usa. Está en Markdown, fuera del build de la app, para que se pueda leer, revisar y corregir sin tocar código.

## Para qué sirve

- **Es la fuente de la ayuda de la app.** La ayuda pública (`/ayuda`) y la del portal se arman a partir de estos archivos: AYU los convierte a `lib/ayuda/`. Los slugs y los títulos de abajo son el contrato (`wip-20/ga-ayu-design.md` §2); lo que se corrige acá se corrige allá.
- **FAQ.** Las preguntas frecuentes están en [`_faq.md`](_faq.md).
- **Tutoriales por rol.** «Empezar a usar Consultorio Online» ([`primeros-pasos.md`](primeros-pasos.md)) y cada artículo marcan qué le toca a cada rol (Titular, Profesional, Secretaría, Facturación y Paciente).
- **Manual de acceso rápido.** [`_por-rol.md`](_por-rol.md) lista, para cada rol, lo más consultado primero y después todos los artículos por área.
- **Lo que se apaga con cada función.** [`_requiere.md`](_requiere.md) dice qué se oculta cuando una función del entorno (Mercado Pago, WhatsApp, pantallas, directorio, avisos, suscripción, supresión) está apagada.
- **Checklist de QA de la salida a prod.** Está en `.docs/QA.md`, sección «Salida a prod GA · 26-nov». El manual y ese checklist usan los mismos textos.

## Las 8 áreas

El estado de cada archivo está en su cabecera (`estado: relevado | parcial | indice`). Para ver el estado de todos juntos y cuántos `TODO(manual)` quedan, corré `node scripts/manual-build.mjs --estado`.

| # | Área | Archivo | Qué cubre |
|---|---|---|---|
| 01 | Primeros pasos y equipo | [`primeros-pasos.md`](primeros-pasos.md) | Alta del consultorio, onboarding, dirección pública, invitaciones, roles, co-titular, datos, sedes y salas |
| 02 | Agenda y recepción | [`agenda.md`](agenda.md) | Turnos, bloqueos, vistas, «Llegó», horarios y reglas |
| 03 | Pacientes e historia clínica | [`pacientes.md`](pacientes.md) | Altas, importación, historia clínica, fichas, archivos, archivados |
| 04 | Planes y ejercicios | [`planes-y-ejercicios.md`](planes-y-ejercicios.md) | Planes de tratamiento, seguimiento, biblioteca de ejercicios |
| 05 | Cobros y caja | [`cobros.md`](cobros.md) | Caja, copago, Mercado Pago, reintegros, cargo por ausencia, reportes |
| 06 | Turnero y sitio | [`turnero-y-sitio.md`](turnero-y-sitio.md) | Turnero online, sitio web, avisos por WhatsApp |
| 07 | Portal del paciente | [`portal.md`](portal.md) | Lo que ve y hace el paciente, y cómo invitarlo |
| 08 | Cuenta y seguridad | [`cuenta.md`](cuenta.md) | Mi perfil, verificación en dos pasos, contraseña, avisos, apariencia, plan y facturación, exportación, soporte |

Artículos que se escribieron fuera de los 84 del diseño (a la espera de que AYU sume su slug a `AYUDA_SLUGS`):

- `primeros-pasos/crear-tu-consultorio` · Crear tu cuenta y tu consultorio.
- `primeros-pasos/armar-tu-consultorio-paso-a-paso` · Armar tu consultorio paso a paso.
- `primeros-pasos/elegir-la-direccion-publica` · Elegir la dirección pública de tu consultorio.
- `cuenta/cerrar-las-otras-sesiones` · Cerrar la sesión en los otros dispositivos.

Lugares nuevos que esos artículos necesitan en `lib/ayuda/lugares.ts` (el rótulo sale del código, no se escribe a mano):

| Clave | Rótulo | Ruta | Evidencia |
|---|---|---|---|
| `publico:alta` | «Creá tu consultorio» | `/signup` | `components/screens/signup-screen.tsx:101` |
| `app:onboarding` | «Pasos del alta» | `/onboarding` | `components/onboarding/onboarding-shell.tsx:59` |
| `app:perfil-publico` | «Mi perfil público» | `/cuenta/perfil-publico` | `app/cuenta/perfil-publico/page.tsx:15` |

## Formato de un archivo de área

Todo archivo de área sigue este formato, igual en las 8 áreas. Un archivo por área; un `##` por artículo.

```
---
area: <slug>
titulo: <Nombre del área>
estado: relevado | parcial | indice
---
# <Nombre del área>

## <slug-del-articulo> · <Título en infinitivo>
<!-- meta: roles=Titular,Profesional; donde=<LugarKey de lib/path-hints.ts>; requiere=<flag o ->; modulo=<módulo o ->; vertical=<kine o ->; buscar=<palabras,separadas> -->

Párrafo corto que dice para qué sirve.

1. Abrí [[lugar:<LugarKey>]] y tocá [[ui:<rótulo exacto del botón>]]. <!-- verif: archivo:línea -->
2. …

> ojo: advertencia · > info: dato · > plan: «Desde el plan Consultorio» · > pedir: lo hace el Titular o soporte

captura: <area>-<slug>-<n> — <texto alternativo>
```

Reglas del formato:

- **Títulos en infinitivo** («Dar un turno desde la agenda»). Un paso por acción, máximo 8 pasos. Segunda persona, presente, voseo rioplatense.
- **Todo rótulo sale del código.** Cada `[[ui:…]]` y cada `[[lugar:…]]` se verifica con `<!-- verif: archivo:línea -->` en la misma línea. No se inventan botones.
- **Tokens.** `[[ui:<rótulo>]]` es un botón, campo o texto de la pantalla; `[[lugar:<clave>]]` es una pantalla o pestaña (las claves de `lib/path-hints.ts` y las de `lugares.ts`); `[[art:<área>/<slug>]]` es un link a otro artículo.
- **`requiere`** usa: `mercadoPago`, `whatsapp`, `tv`, `directorio`, `avisosPush`, `suscripcion`, `suscripcionMp`, `portalCodigo`, `supresionRegistros`. Un paso o una nota que depende de una de esas funciones, dentro de un artículo que sí existe sin ella, lleva además `<!-- requiere: <flag> -->` en su línea, y una nota `info` que dice cuándo aparece.
- **`modulo`** y **`vertical`** hacen que el artículo o el paso se publique con el aviso del plan o del tipo de consultorio. No se escribe el precio de ningún plan.
- **No se promete lo que está apagado.** Si algo depende de un flag, va `requiere=` y una nota `info`.
- **Sin datos reales.** Ni de pacientes ni del consultorio TMP. Ejemplos solo con datos ficticios.
- **Vocabulario fijo:** Secretaría, seña, link de pago, reintegro, «Caja» no es «Cobros», archivar y restaurar, «Documentos» del portal no es «Archivos». **«Eliminar» = archivar** para turnos y pacientes: así se llama el botón en pantalla («Eliminar turno», «Eliminar paciente»), pero nada se borra y se restaura desde Archivados; el resto de los tipos sigue «Archivar». «Pasaporte» es un dato aparte del DNI, siempre opcional. «No mostrar» (la × de un turno cancelado) oculta de la agenda: no es eliminar.
- **Artículo todavía sin relevar:** queda el `##` con su `meta` y una línea `TODO(manual): <qué falta>`.
- **Capturas.** `captura: <área>-<slug>-<n>` es la clave de la pantalla a capturar y su texto alternativo. El arnés de capturas las escribe como `<área>/<slug>/<nombre>`.
- **Comentarios ocultos.** `<!-- meta -->`, `<!-- verif -->`, `<!-- requiere -->` y `<!-- extra -->` los quita el manual completo. `extra` marca un artículo que no está en los 84 del diseño.

## Cómo generar el manual completo

Desde la raíz del repo:

```
npm run manual:build
```

Arma un solo Markdown con índice al principio en `.docs/manual/out/manual-completo.md` (la carpeta `out/` no se versiona). El orden es: este archivo, el acceso rápido por rol, las 8 áreas, las preguntas frecuentes y lo que se apaga con cada función. Los comentarios `<!-- verif -->` y `<!-- meta -->` se sacan, y los tokens `[[ui:…]]`, `[[lugar:…]]` y `[[art:…]]` se muestran con su texto. Si falta alguno de los archivos, el comando lo dice, no genera nada y sale con código 1. Con `--estado` imprime el estado de cada área y no genera el archivo.

El PDF queda para AYU.
