#!/usr/bin/env bash
# PP-W5 (W5-EA-3 / W5-EB-2, filas 143 y 156 de pp-hallazgos): E2E del portal en modo CÓDIGO (`E2E_PORTAL_AUTH_MODE=otp`).
#
# Por qué un script y no una línea en package.json: el ingreso por código necesita DOS Node a la vez.
#   - El server (`tests/e2e/support/start-server.mjs`, que Playwright levanta con `node` y que arranca `next` con `npx`
#     del PATH) en Node >= 22: en Node 20 supabase-js tira al crear el cliente del canje (H-OTPP-2).
#   - Playwright en Node 20: Playwright 1.x no carga `playwright.config.ts` en Node 22 («import.meta outside a module»).
# Se resuelve poniendo el bin de Node 22 PRIMERO en el PATH (lo heredan dotenv, el webServer y `npx`) y corriendo el
# CLI de Playwright con el `node` de la 20 por path absoluto. Los paths dependen de cada máquina: se buscan acá (nunca
# hardcodeados) y, si falta alguna de las dos versiones, se falla con un mensaje claro.
#
# Uso:
#   npm run test:e2e:otp                       # pp-e2e-a, pp-e2e-b y pp-ui-auth
#   npm run test:e2e:otp -- pp-e2e-b           # otros specs / flags de Playwright (reemplazan la lista por defecto)
#   E2E_NODE22_BIN=/ruta/bin E2E_NODE20=/ruta/bin/node npm run test:e2e:otp   # forzar las versiones
#
# Igual que `npm run test:e2e`: carga `.env.local` (la DB del Docker; start-server.mjs se niega si no es localhost),
# buildea salvo `E2E_SKIP_BUILD=1` (solo sobre un `.next` de start-server.mjs) y respeta `E2E_APP_DIR`. Los locks
# `/tmp/kinesoft-build.lock` y `/tmp/kinesoft-e2e.lock` los toma quien lo corre (convención de los briefs).
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

major_of() { "$1" -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0; }

# Candidatos: la variable explícita, después las instalaciones de nvm (de la más nueva a la más vieja) y el node del PATH.
candidates() {
  local nvm_dir="${NVM_DIR:-$HOME/.nvm}"
  if [ -d "$nvm_dir/versions/node" ]; then
    ls -1 "$nvm_dir/versions/node" 2>/dev/null | sed 's/^v//' | sort -t. -k1,1nr -k2,2nr -k3,3nr \
      | while read -r v; do echo "$nvm_dir/versions/node/v$v/bin/node"; done
  fi
  command -v node 2>/dev/null || true
}

# Node para el SERVER: >= 22 (se prefiere la 22, la probada; si no hay, cualquier >= 22).
find_server_node() {
  if [ -n "${E2E_NODE22_BIN:-}" ]; then echo "$E2E_NODE22_BIN/node"; return; fi
  local n m fallback=""
  while read -r n; do
    [ -x "$n" ] || continue
    m="$(major_of "$n")"
    if [ "$m" = 22 ]; then echo "$n"; return; fi
    if [ "$m" -gt 22 ] && [ -z "$fallback" ]; then fallback="$n"; fi
  done < <(candidates)
  [ -n "$fallback" ] && echo "$fallback"
}

# Node para PLAYWRIGHT: la 20.
find_runner_node() {
  if [ -n "${E2E_NODE20:-}" ]; then echo "$E2E_NODE20"; return; fi
  local n
  while read -r n; do
    [ -x "$n" ] || continue
    if [ "$(major_of "$n")" = 20 ]; then echo "$n"; return; fi
  done < <(candidates)
}

SERVER_NODE="$(find_server_node || true)"
RUNNER_NODE="$(find_runner_node || true)"

if [ -z "$SERVER_NODE" ] || [ ! -x "$SERVER_NODE" ] || [ "$(major_of "$SERVER_NODE")" -lt 22 ]; then
  echo "e2e-otp: falta un Node >= 22 para el server (instalalo con 'nvm install 22' o pasá E2E_NODE22_BIN=<dir bin>)." >&2
  exit 1
fi
if [ -z "$RUNNER_NODE" ] || [ ! -x "$RUNNER_NODE" ] || [ "$(major_of "$RUNNER_NODE")" != 20 ]; then
  echo "e2e-otp: falta un Node 20 para Playwright (instalalo con 'nvm install 20' o pasá E2E_NODE20=<ruta a node>)." >&2
  exit 1
fi

echo "e2e-otp: server con Node $("$SERVER_NODE" -v) · Playwright con Node $("$RUNNER_NODE" -v)"

if [ "$#" -eq 0 ]; then set -- pp-e2e-a pp-e2e-b pp-ui-auth; fi

export PATH="$(dirname "$SERVER_NODE"):$PATH"
export E2E_PORTAL_AUTH_MODE=otp
exec "$ROOT/node_modules/.bin/dotenv" -e .env.local -- "$RUNNER_NODE" "$ROOT/node_modules/playwright/cli.js" test "$@"
