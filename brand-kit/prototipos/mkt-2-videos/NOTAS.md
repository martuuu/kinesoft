# MKT-2 · Videos cortos: reels y promos — notas

19-nov-2026 · Plan «GA» §5.4. Prototipo para aprobar: **no hay ningún MP4 exportado** (en esta máquina no hay ffmpeg).
Todo lo demás (qué dice cada video, cómo se exporta, la música) está en [`video/README.md`](../../video/README.md).

## Qué hay

`index.html` muestra los diez videos reproduciéndose en loop, a tamaño de celular: los tres reels, cuatro promos 9:16 y
tres versiones 4:5 para el feed. Cada uno tiene pausa, barra, y `−½` / `+½` para moverse de a un pulso; debajo de la barra
están marcados los cortes (negro), los cambios adentro de un plano (gris) y las animaciones del logo (lima). «Mostrar
zona segura» dibuja la zona de texto y, en 9:16, la línea de los 340 px de abajo.

**Lo genera `video/_fuente/build.mjs`: no se edita a mano.** A diferencia de los otros prototipos no es un solo archivo:
cada marco carga su composición de `brand-kit/video/<video>.html` (si se mueve la carpeta, se mueven las dos). Solo sale
a internet por las tipografías. No tiene sonido.

## Qué hay que decidir

- Si el ritmo (un corte cada medio segundo o cada segundo, a 120 BPM) y el orden de los planos de cada reel están bien.
- Los textos: están cortados a mano en renglones; se cambian en `video/_fuente/videos.mjs`.
- La leyenda en 9:16: la banda llega hasta el pie y el texto va arriba, para que no lo tape la interfaz de Instagram.
  Ocupa un cuarto de la pantalla; lo valida el abogado.
- De dónde sale la música ([`video/README.md` §5](../../video/README.md)).

## Datos a completar (borde punteado)

Las fechas de inicio y de fin de la oferta, en la promo de la oferta (las dos versiones). El dominio
(`consultorio-online.com`) es el de los prototipos de LAB-4: aparece en el cierre A6, en el link de R1 y en la leyenda.

## Cómo se verificó

Playwright (Chromium) sobre `file://`: los diez videos en hojas de cuadros cada medio segundo, una pasada automática de
zonas seguras cada 0,25 s, y el prototipo a 1500 y a 390 px sin errores de consola ni scroll horizontal.
**No verificado:** Safari y Firefox, un celular de verdad, y los MP4.


## 25-nov · MKT-4: copy final

- Sin la dirección web debajo del logo: A6 (`logo-motion/build.mjs`, `WEB` vacía) y el cierre C2 de R3.
- **R1:** «desde tu sitio web», el plano del link pasa a «Ya viene integrado en todo tu consultorio» (En tu sitio web · En
  la app de tus pacientes · Y en tu bio o por WhatsApp) y cierra «Turnos online, en tu propia app.».
- **R3:** sin «Cada consultorio ve solo lo suyo»: el plano queda en «Cada persona, lo que su rol necesita».
- **Promo de la oferta:** sin $ ni %, «Abonás el año entero.» / «El sitio web queda bonificado.», fin 31-03-2027.
- Prueba, sitio y marca: sin cambios (ya estaban a 30 días y sin precio).
