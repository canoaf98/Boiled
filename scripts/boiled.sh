#!/usr/bin/env bash
# Ejecuta el CLI de Boiled desde CUALQUIER carpeta, sin pasar por yarn.
#
#   /ruta/a/Boiled/scripts/boiled.sh list lambdas
#
# Qué aporta frente a "yarn boiled":
# - Conserva tu directorio actual, así que Boiled busca lerna.json hacia arriba
#   desde donde estás: dentro de OTRO monorepo no hace falta --root.
# - En Windows no pasa por cmd.exe (yarn es un .cmd), que estropea argumentos
#   con comillas dentro, como --value '{"node":">=22"}'.
set -euo pipefail

# Carpeta de este script y, un nivel arriba, la raíz del repositorio de Boiled.
script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
boiled_home="$(dirname "$script_dir")"

# En Git Bash la ruta se pasa a formato Windows (D:/...). Así el script funciona
# también con MSYS_NO_PATHCONV=1, que hace falta cuando un argumento empieza por
# "/" (Git Bash lo convertiría en una ruta: "/api" → "C:/Program Files/Git/api").
if command -v cygpath >/dev/null 2>&1; then
  boiled_home="$(cygpath -m "$boiled_home")"
fi

tsx_cli="$boiled_home/node_modules/tsx/dist/cli.mjs"
if [ ! -f "$tsx_cli" ]; then
  echo "No encuentro tsx en $boiled_home/node_modules. Ejecuta \"yarn install\" en el repositorio de Boiled." >&2
  exit 1
fi

# exec sustituye este proceso por node: el código de salida es el de Boiled.
exec node "$tsx_cli" "$boiled_home/packages/boiled/src/cli.ts" "$@"
