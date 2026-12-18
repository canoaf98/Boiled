# Ejecuta las pruebas SOLO de las lambdas, webs y paquetes que cambiaron
# respecto a una rama base (por defecto, main).
#
#   scripts\test-changed.ps1                 # compara con main
#   scripts\test-changed.ps1 -List           # solo dice qué probaría
#   scripts\test-changed.ps1 develop         # compara con otra rama
#   scripts\test-changed.ps1 main --bail 1   # lo que sobra se pasa a vitest
#
# Cuenta como cambio: los commits de tu rama, lo que tienes sin confirmar y los
# archivos nuevos sin seguimiento. Funciona en el monorepo donde estés (usa la
# raíz de git del directorio actual), no solo en el de Boiled.
#
# Carpetas que contienen unidades (una subcarpeta por lambda, web o paquete).
# Cámbialas si tu boiled.config.json usa otros nombres:
#   scripts\test-changed.ps1 -UnitDirs services,apps,libs
#
# ¿"La ejecución de scripts está deshabilitada en este sistema"? Una sola vez:
#   Set-ExecutionPolicy -Scope CurrentUser RemoteSigned
[CmdletBinding(PositionalBinding = $false)]
param(
  [Parameter(Position = 0)]
  [string]$Base = 'main',
  [switch]$List,
  [string[]]$UnitDirs = @('lambdas', 'webs', 'packages'),
  [Parameter(ValueFromRemainingArguments = $true)]
  [string[]]$VitestArgs = @()
)

$root = git rev-parse --show-toplevel
if ($LASTEXITCODE -ne 0) { exit 2 }

# Push-Location + Pop-Location (en el finally): al terminar, tu terminal sigue
# en la carpeta donde estaba, aunque el script salga antes con "exit".
Push-Location $root
try {
  git rev-parse --verify --quiet $Base | Out-Null
  if ($LASTEXITCODE -ne 0) {
    [Console]::Error.WriteLine("No existe la rama o el commit `"$Base`".")
    exit 2
  }

  # merge-base = el commit donde tu rama se separó de la base. Comparar contra él
  # evita contar como "tuyos" los cambios que otros subieron a la base después.
  $fork = git merge-base $Base HEAD

  # 1) Archivos distintos entre ese commit y tu carpeta de trabajo.
  # 2) Archivos nuevos que git todavía no sigue (respetando .gitignore).
  $changed = @(git diff --name-only $fork) + @(git ls-files --others --exclude-standard)

  # De "lambdas/user-get/index.ts" nos quedamos con "lambdas/user-get".
  $units = @(
    $changed |
      ForEach-Object {
        $parts = $_ -split '/'
        if ($parts.Count -ge 3 -and $UnitDirs -contains $parts[0]) { "$($parts[0])/$($parts[1])" }
      } |
      Sort-Object -Unique |
      # Una unidad borrada ya no tiene carpeta: no hay nada que probar en ella.
      Where-Object { Test-Path -PathType Container $_ }
  )

  if ($units.Count -eq 0) {
    "Nada que probar: ninguna lambda, web o paquete cambió respecto a $Base."
    exit 0
  }

  if ($units.Count -eq 1) { "Cambió 1 unidad respecto a ${Base}:" } else { "Cambiaron $($units.Count) unidades respecto a ${Base}:" }
  $units | ForEach-Object { "  $_" }

  # Un cambio en un paquete compartido puede romper a quien lo usa.
  foreach ($unit in $units) {
    if ($unit -like 'packages/*') {
      [Console]::Error.WriteLine("Aviso: cambió $unit. Aquí solo se prueban sus propias pruebas; para probar también a quien lo usa, ejecuta `"yarn test`".")
    }
  }

  if ($List) { exit 0 }

  # Se llama a vitest con node, sin yarn: yarn pasa por cmd.exe, que corta las
  # líneas de comandos largas (y aquí puede haber 200 carpetas).
  $vitest = node -p "path.join(path.dirname(require.resolve('vitest/package.json')), 'vitest.mjs')" 2>$null
  if (-not $vitest) {
    [Console]::Error.WriteLine('No encuentro vitest. Ejecuta "yarn install" en la raíz del monorepo.')
    exit 1
  }

  # La barra final hace que "lambdas/user" no arrastre también a "lambdas/user-create".
  $filters = @($units | ForEach-Object { "$_/" })

  & node $vitest run @filters @VitestArgs
  exit $LASTEXITCODE
} finally {
  Pop-Location
}
