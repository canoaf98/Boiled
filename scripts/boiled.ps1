# Ejecuta el CLI de Boiled desde CUALQUIER carpeta, sin pasar por yarn.
#
#   D:\ruta\a\Boiled\scripts\boiled.ps1 list lambdas
#
# Qué aporta frente a "yarn boiled":
# - Conserva tu directorio actual, así que Boiled busca lerna.json hacia arriba
#   desde donde estás: dentro de OTRO monorepo no hace falta --root.
# - No pasa por cmd.exe (yarn es un .cmd), que estropea algunos argumentos.
#
# Ojo en Windows PowerShell 5.1: las comillas dobles DENTRO de un argumento se
# pierden al llamar a un programa. Escápalas: --value '{\"node\":\">=22\"}'
# Y los argumentos vacíos desaparecen: en vez de --replacement "" escribe --replacement=
#
# Si PowerShell dice "la ejecución de scripts está deshabilitada en este
# sistema" es la política por defecto de Windows, no un fallo de Boiled.
# Permite tus scripts locales una sola vez:
#   Set-ExecutionPolicy -Scope CurrentUser RemoteSigned
# o, sin cambiar nada, lanza solo este:
#   powershell -ExecutionPolicy Bypass -File D:\ruta\a\Boiled\scripts\boiled.ps1 list lambdas

# Carpeta de este script y, un nivel arriba, la raíz del repositorio de Boiled.
$boiledHome = Split-Path -Parent $PSScriptRoot

$tsxCli = Join-Path $boiledHome 'node_modules/tsx/dist/cli.mjs'
if (-not (Test-Path $tsxCli)) {
  [Console]::Error.WriteLine("No encuentro tsx en $boiledHome\node_modules. Ejecuta `"yarn install`" en el repositorio de Boiled.")
  exit 1
}

# @args reenvía todos los argumentos tal cual; el código de salida es el de Boiled.
& node $tsxCli (Join-Path $boiledHome 'packages/boiled/src/cli.ts') @args
exit $LASTEXITCODE
