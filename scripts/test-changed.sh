#!/usr/bin/env bash
# Ejecuta las pruebas SOLO de las lambdas, webs y paquetes que cambiaron
# respecto a una rama base (por defecto, main).
#
#   scripts/test-changed.sh                 # compara con main
#   scripts/test-changed.sh --list          # solo dice qué probaría
#   scripts/test-changed.sh develop         # compara con otra rama
#   scripts/test-changed.sh main --bail 1   # lo que sobra se pasa a vitest
#
# Cuenta como cambio: los commits de tu rama, lo que tienes sin confirmar y los
# archivos nuevos sin seguimiento. Funciona en el monorepo donde estés (usa la
# raíz de git del directorio actual), no solo en el de Boiled.
#
# Carpetas que contienen unidades (una subcarpeta por lambda, web o paquete).
# Cámbialas si tu boiled.config.json usa otros nombres:
#   UNIT_DIRS="services apps libs" scripts/test-changed.sh
set -euo pipefail

unit_dirs="${UNIT_DIRS:-lambdas webs packages}"
base="main"
list_only=0
vitest_args=()

for arg in "$@"; do
  case "$arg" in
    --list) list_only=1 ;;
    -h | --help)
      # Imprime la cabecera de este archivo como ayuda.
      sed -n '2,/^set -euo/p' "$0" | sed '$d' | sed 's/^# \{0,1\}//'
      exit 0
      ;;
    *)
      # El primer argumento que no empieza por "-" es la rama base.
      if [ "$base" = "main" ] && [ "${#vitest_args[@]}" -eq 0 ] && [ "${arg#-}" = "$arg" ]; then
        base="$arg"
      else
        vitest_args+=("$arg")
      fi
      ;;
  esac
done

root="$(git rev-parse --show-toplevel)"
cd "$root"

if ! git rev-parse --verify --quiet "$base" >/dev/null; then
  echo "No existe la rama o el commit \"$base\"." >&2
  exit 2
fi

# merge-base = el commit donde tu rama se separó de la base. Comparar contra él
# evita contar como "tuyos" los cambios que otros subieron a la base después.
fork="$(git merge-base "$base" HEAD)"

# 1) Archivos distintos entre ese commit y tu carpeta de trabajo.
# 2) Archivos nuevos que git todavía no sigue (respetando .gitignore).
changed="$(
  git diff --name-only "$fork"
  git ls-files --others --exclude-standard
)"

# De "lambdas/user-get/index.ts" nos quedamos con "lambdas/user-get".
units=()
while IFS= read -r unit; do
  # Una unidad borrada ya no tiene carpeta: no hay nada que probar en ella.
  [ -n "$unit" ] && [ -d "$unit" ] && units+=("$unit")
done < <(
  for dir in $unit_dirs; do
    printf '%s\n' "$changed" | grep -E "^$dir/[^/]+/" | cut -d/ -f1-2 || true
  done | sort -u
)

if [ "${#units[@]}" -eq 0 ]; then
  echo "Nada que probar: ninguna lambda, web o paquete cambió respecto a $base."
  exit 0
fi

if [ "${#units[@]}" -eq 1 ]; then
  echo "Cambió 1 unidad respecto a $base:"
else
  echo "Cambiaron ${#units[@]} unidades respecto a $base:"
fi
printf '  %s\n' "${units[@]}"

# Un cambio en un paquete compartido puede romper a quien lo usa.
for unit in "${units[@]}"; do
  case "$unit" in
    packages/*)
      echo "Aviso: cambió $unit. Aquí solo se prueban sus propias pruebas; para probar también a quien lo usa, ejecuta \"yarn test\"." >&2
      ;;
  esac
done

[ "$list_only" -eq 1 ] && exit 0

# Se llama a vitest con node, sin yarn: en Windows yarn pasa por cmd.exe, que
# corta las líneas de comandos largas (y aquí puede haber 200 carpetas).
vitest="$(node -p "path.join(path.dirname(require.resolve('vitest/package.json')), 'vitest.mjs')" 2>/dev/null || true)"
if [ -z "$vitest" ]; then
  echo "No encuentro vitest. Ejecuta \"yarn install\" en la raíz del monorepo." >&2
  exit 1
fi

# La barra final hace que "lambdas/user" no arrastre también a "lambdas/user-create".
filters=()
for unit in "${units[@]}"; do filters+=("$unit/"); done

exec node "$vitest" run "${filters[@]}" ${vitest_args[@]+"${vitest_args[@]}"}
