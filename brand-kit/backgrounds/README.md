# Fondos de marca (PNG)

Los cuatro patrones aprobados (**Ondas de la C, Trama de puntos, Bruma con grano y Cadena de trazos**) en **Sky profundo,
Navy y App claro**, listos para usar de fondo en Canva, CapCut o un editor de video.

| Formato | Tamaño | Para qué |
|---|---|---|
| `--4x5` | 1080 × 1350 | Publicación del feed |
| `--9x16` | 1080 × 1920 | Reel e historia |
| `--16x9` | 1920 × 1080 | Portada de video, presentación, pantalla |

Nombre: `fondo-<patrón>--<color>--<formato>.png`, con `<patrón>` = `ondas`, `trama`, `bruma`, `cadena` y `<color>` = `sky`,
`navy`, `claro`. Son 36 archivos. `muestra.jpg` los muestra todos juntos.

- **Cada formato reubica las formas**: deja libre la zona del logo (arriba a la izquierda) y la del titular (abajo a la
  izquierda). No son recortes de una misma imagen.
- **La Bruma va sin el punto lima sólido** (§2c del plan): solo el difuminado.
- Sky y Navy son los principales. App claro es de apoyo: la Bruma en App claro es el fondo de las escenas de producto.
- Los patrones de reserva (Grilla de agenda, CO a escala y Retícula de sellos) no se exportaron a PNG: están como SVG en
  `prototipos/lab-2-patrones/assets/`.

## Cómo se regeneran

```
node brand-kit/backgrounds/build.mjs            # los 36 y la muestra
node brand-kit/backgrounds/build.mjs bruma      # solo un patrón
node brand-kit/backgrounds/build.mjs bruma sky  # un patrón en un color
```

Se corre desde la raíz del repo (usa el Playwright de ahí). No dibuja nada: llama a la función de la galería de LAB-2
(`LAB2.svg`, en `prototipos/lab-2-patrones/index.html`) y captura el resultado. Si cambia un patrón, se cambia allá.

## Por qué los PNG no están en git

Pesan unos 47 MB entre todos (la Bruma, por el grano, entre 2,4 y 3,8 MB cada una) y se regeneran con un comando: el
`.gitignore` de esta carpeta los deja afuera, igual que `brand-kit/out/`. En una copia nueva del repo hay que correr el
script una vez. Si se prefiere versionarlos, se borra ese `.gitignore`.
