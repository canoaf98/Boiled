# Guía de terminal: buscar y cambiar en masa

Recetas de terminal que se combinan con Boiled. Cada una viene en **Bash** (Git Bash en Windows, o la terminal
de macOS y Linux) y en **PowerShell** (Windows PowerShell 5.1, el que trae Windows).

Todas se han ejecutado sobre un monorepo de práctica con 150 lambdas (`yarn boiled demo seed`, ver el
[recorrido del README](../README.md#recorrido-de-5-minutos)); las de yarn y lerna, sobre este repositorio. Las
salidas son reales, recortadas con `…`.

**Antes de empezar.** Las recetas se ejecutan *dentro* del monorepo y llaman a Boiled con un atajo `boiled`,
definido así (cambia la ruta por la de tu copia de Boiled):

```bash
# Bash
boiled() { /d/ruta/a/Boiled/scripts/boiled.sh "$@"; }
```

```powershell
# PowerShell
function boiled { & D:\ruta\a\Boiled\scripts\boiled.ps1 @args }
```

Desde la carpeta de Boiled, `yarn boiled … --root <monorepo>` hace lo mismo.

En PowerShell, la primera vez puede que el atajo falle con «No se puede cargar el archivo … porque la ejecución
de scripts está deshabilitada en este sistema». Es la política por defecto de Windows; se arregla una sola vez
(ver [la trampa](#powershell-no-deja-ejecutar-scripts-ps1)):

```powershell
Set-ExecutionPolicy -Scope CurrentUser RemoteSigned
```

Índice:

1. [¿Texto o estructura?](#1-texto-o-estructura)
2. [Buscar texto: rg y grep](#2-buscar-texto-rg-y-grep)
3. [Buscar con git grep](#3-buscar-con-git-grep)
4. [Listar y contar archivos](#4-listar-y-contar-archivos)
5. [Encadenar: xargs y ForEach-Object](#5-encadenar-xargs-y-foreach-object)
6. [Reemplazar: sed, PowerShell y replace-text](#6-reemplazar-sed-powershell-y-replace-text)
7. [yarn workspaces y lerna](#7-yarn-workspaces-y-lerna)
8. [Probar una lambda, o solo las que cambiaron](#8-probar-una-lambda-o-solo-las-que-cambiaron)
9. [Trampas de Windows](#trampas-de-windows)

## 1. ¿Texto o estructura?

Hay dos maneras de mirar el código, y elegir bien ahorra sustos.

- **Texto**: el archivo es una ristra de caracteres. `rg`, `grep`, `sed`, `boiled find text` y
  `boiled mod replace-text` trabajan así. Rápido y vale para cualquier archivo, pero no distingue una función de
  un comentario que la nombra.
- **Estructura (AST)**: el archivo se analiza como lo haría TypeScript y se obtiene un árbol: esto es una
  declaración, esto una llamada, esto un import. `boiled find function|call|import|export` y los `boiled mod`
  de imports, `rename-function` y `wrap-handler` trabajan así.

La diferencia, con números del monorepo de práctica. Tres preguntas que suenan igual:

```
$ boiled find text "handler" --target handlers        # la palabra, donde sea
175 coincidencias en 150 archivos.

$ boiled find function handler --target handlers      # funciones DECLARADAS con ese nombre
125 coincidencias en 125 archivos.

$ boiled find export handler                          # archivos que lo EXPORTAN
150 coincidencias en 150 archivos.
```

Las 175 incluyen comentarios (`// … el handler ya viene envuelto…`). Las 125 son las lambdas donde `handler` es
una función o una función flecha; en las otras 25 es el resultado de llamar a `withLogging(...)`. Las 150 son la
respuesta a «¿todas las lambdas exportan su handler?».

Y por qué importa al cambiar. Imagina que quieres renombrar algo llamado `path`:

```
$ boiled find text "\bpath\b" --filter "account-archive"
lambdas/account-archive/index.test.ts:7:48:     const res = await handler(createApiEvent({ path: '/account-archive' }));
lambdas/account-archive/index.test.ts:10:71:     expect(JSON.parse(res.body)).toEqual({ lambda: 'account-archive', path: '/account-archive' });
lambdas/account-archive/index.ts:6:57:   return jsonResponse(200, { lambda: 'account-archive', path: event.path });
lambdas/account-archive/index.ts:6:69:   return jsonResponse(200, { lambda: 'account-archive', path: event.path });

4 coincidencias en 2 archivos.
```

Un reemplazo de texto cambiaría las cuatro: claves de objetos y una propiedad del evento de AWS, y rompería las
lambdas. El comando por estructura sabe que ninguna es una función:

```
$ boiled mod rename-function --from path --to route --filter "account-archive"
Aviso: ninguna función "path" declarada en los 2 archivos objetivo. Revisa el nombre, --target y --filter (la declaración tiene que estar entre los objetivos).
Sin cambios: todo estaba ya al día.
```

| Usa **texto** cuando… | Usa **estructura** cuando… |
| --- | --- |
| Buscas cadenas, comentarios, `TODO`, mensajes de error | Buscas dónde se declara, llama, importa o exporta algo |
| El archivo no es TypeScript (JSON, Markdown, YAML) | El nombre es corto o común (`path`, `id`, `get`) |
| El patrón es inconfundible (`console\.log\(`) | El cambio depende de la forma del código (envolver un handler) |
| Quieres una respuesta en un segundo, aunque sobren resultados | Vas a renombrar: un falso positivo es un bug |

Regla práctica: **explora con texto, cambia con estructura**. Y si cambias con texto, que el patrón sea tan
específico que no pueda coincidir con otra cosa.

## 2. Buscar texto: rg y grep

[ripgrep](https://github.com/BurntSushi/ripgrep) (`rg`) es un `grep` más rápido que respeta `.gitignore`, así que
nunca entra en `node_modules`. Comprueba que lo tienes con `rg --version` (aquí, `ripgrep 14.1.1`); si no, tienes
`grep` en Bash, `Select-String` en PowerShell y `git grep` en los dos.

**Buscar con número de línea**

```bash
# Bash
rg -n "console\.log" lambdas
grep -rn --include="*.ts" "console\.log" lambdas      # sin rg
```

```powershell
# PowerShell
rg -n "console\.log" lambdas
Get-ChildItem lambdas -Recurse -Filter *.ts | Select-String -Pattern 'console\.log'     # sin rg
```

```
lambdas\account-export\index.ts:12:  console.log('account-export: petición recibida', event.httpMethod);
lambdas\account-create\index.ts:12:  console.log('account-create: petición recibida', event.httpMethod);
…
```

En Windows `rg` escribe las rutas con `\`. Para pasarlas a otro comando de Bash, ver la
[trampa de las barras](#rg-escribe-las-rutas-con-).

**Variantes útiles** (iguales en las dos terminales)

| Comando | Qué hace | Resultado en el demo |
| --- | --- | --- |
| `rg -l "console\.log" lambdas` | Solo los nombres de archivo | 25 archivos |
| `rg -c "jsonResponse" lambdas/cart-get` | Cuántas líneas coinciden por archivo | `index.ts:2` |
| `rg -w "handler" lambdas/cart-get` | Palabra completa (no `handlers`) | 4 líneas |
| `rg -t ts "TODO"` | Solo archivos TypeScript | |
| `rg -n -C 1 "randomUUID\(\)" lambdas/cart-archive` | Una línea de contexto antes y después | 3 líneas |
| `rg --files-without-match "withLogging" -g "index.ts" lambdas` | Archivos que **no** lo contienen | 125 archivos |

Contar resultados:

```bash
rg -l "console\.log" lambdas | wc -l          # Bash → 25
```

```powershell
(rg -l "console\.log" lambdas | Measure-Object).Count     # PowerShell → 25
```

**Sin rg en PowerShell**: `Select-String` hace lo mismo, más despacio.

```powershell
# Archivos que contienen withLogging (-List se queda con la primera coincidencia de cada archivo)
(Get-ChildItem lambdas -Recurse -Filter index.ts | Select-String -Pattern 'withLogging' -List).Count    # → 25

# Con contexto
Get-ChildItem lambdas/cart-archive -Filter *.ts | Select-String -Pattern 'randomUUID\(\)' -Context 1
```

```
  lambdas\cart-archive\index.ts:6:function createId(): string {
> lambdas\cart-archive\index.ts:7:  return randomUUID();
  lambdas\cart-archive\index.ts:8:}
```

**Lo mismo con Boiled**: `boiled find text "console\.log"`. Aporta la columna, `--filter`, `--target` (solo
handlers, solo pruebas…), `--count` por lambda y `--json`. `rg` es más rápido y busca en cualquier archivo.

## 3. Buscar con git grep

`git grep` busca solo en los archivos que git sigue: ignora `node_modules` sin configurar nada, está instalado
donde haya git y **escribe las rutas con `/` también en Windows**, lo que lo hace ideal para encadenar. Los
comandos son idénticos en Bash y PowerShell.

```bash
git grep -n "withLogging" -- "lambdas/cart-*/index.ts"
```

```
lambdas/cart-update/index.ts:2:import { jsonResponse, withLogging } from '@boiled/shared';
lambdas/cart-update/index.ts:4:// Lambda "cart-update": el handler ya viene envuelto con withLogging.
lambdas/cart-update/index.ts:5:export const handler = withLogging(async (event: APIGatewayProxyEvent): Promise<APIGatewayProxyResult> => {
lambdas/cart-validate/index.ts:2:import { jsonResponse, withLogging } from '@boiled/shared';
…
```

Lo que va después de `--` son las rutas donde buscar; admite `*`. Entre comillas, para que lo interprete git y
no la terminal.

| Comando | Qué hace | Resultado en el demo |
| --- | --- | --- |
| `git grep -l "console\.log" -- lambdas` | Solo nombres de archivo | 25 archivos |
| `git grep -L "withLogging" -- "lambdas/*/index.ts"` | Archivos que **no** lo contienen | 125 archivos |
| `git grep -c "it(" -- "lambdas/cart-*/index.test.ts"` | Coincidencias por archivo | `cart-archive/index.test.ts:1`, `cart-create/index.test.ts:2`… |
| `git grep -n -e "console\.log" --and -e "httpMethod" -- lambdas` | Líneas con las dos cosas | 25 líneas |

Limitación: no ve los archivos nuevos que aún no has añadido con `git add`.

## 4. Listar y contar archivos

**¿Cuántas lambdas hay? ¿Cuántas tienen pruebas?**

```bash
# Bash
ls lambdas | wc -l                                 # 150 carpetas
find lambdas -name "index.test.ts" | wc -l         # 150 archivos de pruebas
git ls-files "lambdas/*/index.ts" | wc -l          # 150 handlers seguidos por git
git ls-files "*.tsx" | wc -l                       # 22 archivos de React
```

```powershell
# PowerShell
(Get-ChildItem lambdas -Directory).Count                           # 150
(Get-ChildItem lambdas -Recurse -Filter index.test.ts).Count       # 150
(git ls-files "lambdas/*/index.ts").Count                          # 150
(git ls-files "*.tsx").Count                                       # 22
```

`git ls-files` lista lo que git sigue; es la forma más simple de no contar `node_modules`.

**Lambdas agrupadas por prefijo**

```bash
ls lambdas | cut -d- -f1 | sort | uniq -c
```

```powershell
Get-ChildItem lambdas -Directory | Group-Object { ($_.Name -split '-')[0] } | Select-Object Count, Name
```

```
     10 account
     10 cart
     10 coupon
     10 customer
…
```

**Lambdas sin archivo de pruebas**

```bash
for d in lambdas/*/; do [ -f "${d}index.test.ts" ] || echo "$d"; done
```

```powershell
Get-ChildItem lambdas -Directory | Where-Object { -not (Test-Path (Join-Path $_.FullName 'index.test.ts')) } | ForEach-Object Name
```

Tras borrar a propósito una prueba, la versión de Bash imprime `lambdas/cart-get/`. Boiled lo dice mejor, porque
además cuenta las pruebas que hay dentro de cada archivo:

```
$ boiled list lambdas --filter "cart-*"
…
cart-update    lambdas/cart-update    1 prueba
cart-validate  lambdas/cart-validate  1 prueba

10 lambdas, 13 pruebas, 1 sin pruebas.
```

**Los handlers más largos** (candidatos a partir en funciones)

```bash
find lambdas -name "index.ts" | xargs wc -l | sort -n | tail -3
```

```powershell
Get-ChildItem lambdas -Recurse -Filter index.ts |
  ForEach-Object { [pscustomobject]@{ Lines = (Get-Content $_.FullName).Count; File = Resolve-Path -Relative $_.FullName } } |
  Sort-Object Lines | Select-Object -Last 2
```

```
   19 lambdas/user-update/index.ts
   19 lambdas/user-validate/index.ts
 1625 total
```

## 5. Encadenar: xargs y ForEach-Object

La idea que más rinde en la terminal: **un comando produce una lista y otro hace algo con cada elemento**. En
Bash eso es `|` más `xargs`; en PowerShell, `|` más `ForEach-Object`.

**Hacer algo con cada archivo encontrado**

```bash
# Bash: líneas totales de los archivos que usan console.log
git grep -l "console\.log" -- lambdas | xargs -r wc -l | tail -1
```

```powershell
# PowerShell
(git grep -l "console\.log" -- lambdas | ForEach-Object { (Get-Content $_).Count } | Measure-Object -Sum).Sum
```

```
  350 total
```

`xargs` recoge las líneas que le llegan y las pone como argumentos del comando. **Escribe siempre `xargs -r`**:
sin `-r`, si no llega nada, ejecuta el comando igualmente sin argumentos, y eso puede ser justo lo contrario de
lo que querías (`vitest run` sin argumentos ejecuta *todas* las pruebas).

**De archivos a lambdas**

```bash
git grep -l "console\.log" -- lambdas | xargs -r -n 1 dirname | sort -u
```

```powershell
git grep -l "console\.log" -- lambdas | ForEach-Object { Split-Path $_ -Parent } | Sort-Object -Unique
```

```
lambdas/account-create
lambdas/account-export
lambdas/cart-archive
…
```

`-n 1` hace que `xargs` llame a `dirname` una vez por archivo. PowerShell devuelve las rutas con `\`.

**Ejecutar las pruebas de las lambdas que contienen algo**

```bash
git grep -l "console\.log" -- lambdas | xargs -r -n 1 dirname | sort -u | sed 's#$#/#' | xargs -r yarn vitest run
```

```powershell
$dirs = git grep -l "console\.log" -- lambdas | ForEach-Object { (Split-Path $_ -Parent).Replace('\', '/') + '/' } | Sort-Object -Unique
if ($dirs) { yarn vitest run @dirs }
```

```
 Test Files  25 passed (25)
      Tests  25 passed (25)
```

El `sed 's#$#/#'` añade una `/` al final de cada carpeta: vitest filtra por «la ruta contiene», y sin la barra
`lambdas/user` arrastraría también a `lambdas/user-create`. El `if ($dirs)` de PowerShell es su `xargs -r`.

**Usar la salida `--json` de Boiled**

`--json` da datos limpios para filtrar. En Bash se leen con Node (ya lo tienes instalado); en PowerShell, con
`ConvertFrom-Json`.

```bash
# Bash: lambdas con una sola prueba
boiled list lambdas --json | node -e "
  const lambdas = JSON.parse(require('fs').readFileSync(0, 'utf8'));
  for (const l of lambdas.filter((l) => l.tests === 1)) console.log(l.name);"
```

```powershell
# PowerShell
(boiled list lambdas --json | Out-String | ConvertFrom-Json) | Where-Object tests -eq 1 | ForEach-Object name
```

```
account-archive
account-create
account-export
…
```

```powershell
# PowerShell: en cuántos archivos distintos se llama a console.log → 25
((boiled find call console.log --json | Out-String | ConvertFrom-Json).file | Sort-Object -Unique).Count
```

En PowerShell 5.1 hacen falta las dos cosas: `Out-String` (junta las líneas en un texto antes de convertir) y
los paréntesis (reparten la lista elemento a elemento). Sin ellas el filtro no devuelve nada, y sin error.

Cada elemento de `list lambdas --json` trae `name`, `packageName`, `dir`, `handler`, `test`, `hasTest` y `tests`;
los de `find`, `file`, `line`, `column` y `text`.

**Repetir un comando con una lista de nombres**

```bash
for name in billing-get billing-list; do echo "-> $name"; done
```

```powershell
'billing-get', 'billing-list' | ForEach-Object { "-> $_" }
```

Para crear lambdas no hace falta el bucle: `boiled new lambda billing-get billing-list` o `--from-file`.

## 6. Reemplazar: sed, PowerShell y replace-text

Tres maneras de cambiar `console.log(` por `console.info(` en muchos archivos. La tercera es la que recomiendo;
las otras dos conviene conocerlas porque están en todas partes.

### Bash: sed

Primero mira qué cambiaría. `sed -n '…p'` solo **imprime** las líneas que cambian, sin tocar nada:

```bash
git grep -l "console\.log(" -- lambdas | xargs -r sed -n 's/console\.log(/console.info(/p'
```

```
  console.info('account-create: petición recibida', event.httpMethod);
  console.info('account-export: petición recibida', event.httpMethod);
…
```

Después, `-i` modifica los archivos en el sitio:

```bash
git grep -l "console\.log(" -- lambdas | xargs -r sed -i 's/console\.log(/console.info(/'
```

Anatomía de `s/A/B/`: sustituye la primera aparición de A por B en cada línea (`s/A/B/g` para todas). En la
sintaxis básica de `sed`, `(` es un paréntesis literal y `\.` un punto literal.

**Cuidado en Git Bash: `sed -i` convierte CRLF en LF.** Un archivo con fin de línea de Windows sale con el de
Unix, y `git diff` marca *todas* sus líneas como cambiadas. Comprobado sobre un archivo de dos líneas:

```
$ printf 'console.log(1)\r\nfin\r\n' > crlf.ts
$ sed -i 's/console\.log(/console.info(/' crlf.ts
$ od -c crlf.ts
0000000   c   o   n   s   o   l   e   .   i   n   f   o   (   1   )  \n
0000020   f   i   n  \n
```

Con `sed -i -b` (modo binario) los `\r\n` se conservan.

### PowerShell: -replace

Vista previa, sin escribir:

```powershell
git grep -l "console\.log(" -- lambdas | ForEach-Object {
  Select-String -Path $_ -Pattern 'console\.log\(' | ForEach-Object { $_.Line -replace 'console\.log\(', 'console.info(' }
}
```

Para escribir, lee y escribe el archivo entero con las funciones de .NET, que respetan el contenido tal cual:

```powershell
$utf8 = New-Object System.Text.UTF8Encoding $false     # UTF-8 sin BOM
Get-ChildItem lambdas -Recurse -Filter *.ts |
  Where-Object { Select-String -Path $_.FullName -Pattern 'console\.log\(' -Quiet } |
  ForEach-Object {
    $text = [IO.File]::ReadAllText($_.FullName)
    [IO.File]::WriteAllText($_.FullName, ($text -replace 'console\.log\(', 'console.info('), $utf8)
    Resolve-Path -Relative $_.FullName
  }
```

```
.\cart-archive\index.ts
.\cart-list\index.ts
```

`-replace` usa expresiones regulares de .NET: aquí sí hay que escapar el paréntesis (`\(`).

**Cuidado: no uses `Get-Content | Set-Content` para esto en Windows PowerShell 5.1.** Es la receta que sale en
todas las búsquedas y estropea los archivos de dos maneras, las dos comprobadas:

```powershell
(Get-Content archivo.ts) -replace 'a', 'b' | Set-Content archivo.ts
```

```
  console.debug('cart-list: peticiÃ³n recibida', event.httpMethod);
```

Lee el UTF-8 como si fuera ANSI y destroza las tildes. Y añadir `-Encoding UTF8` a los dos comandos arregla las
tildes, pero mete una marca BOM al principio del archivo y convierte todos los LF en CRLF.

### Boiled: mod replace-text

```
$ boiled mod replace-text --pattern "console\.log\(" --replacement "console.info(" --target handlers --summary
…
~ modificar lambdas/ticket-export/index.ts
~ modificar lambdas/user-delete/index.ts

Simulación (dry-run): 25 modificados. No se escribió nada.
Repite el comando con --write para aplicar los cambios.
```

| | `sed -i` | PowerShell | `boiled mod replace-text` |
| --- | --- | --- | --- |
| Vista previa | Otra orden distinta (`sed -n '…p'`) | Otra orden distinta | La misma orden, sin `--write`, con diff |
| Fin de línea | Git Bash pasa CRLF a LF | Depende de cómo escribas | Conserva el de cada archivo |
| Codificación | Conserva los bytes | Fácil de romper | UTF-8 |
| Elegir archivos | A mano (`git grep -l … \| xargs`) | A mano | `--target`, `--filter`, `--glob`; respeta `exclude` |
| Sintaxis del patrón | Regex básica de POSIX | Regex de .NET | Regex de JavaScript |
| `node_modules`, `yarn.lock` | Los toca si se los pasas | Los toca si se los pasas | Nunca |

Si el reemplazo usa grupos capturados, `$1` va entre comillas simples (`--replacement 'v2/$1'`): entre dobles,
Bash y PowerShell lo sustituyen por nada antes de que llegue a Boiled
([trampa](#1-entre-comillas-dobles-desaparece)).

Los tres son reemplazos de **texto**. Para renombrar una función, `boiled mod rename-function`
([sección 1](#1-texto-o-estructura)).

### Boiled: mod replicate

Cuando el cambio no cabe en una expresión regular (varias líneas, un import más unas líneas en el handler, una
clave de `package.json`), no hace falta escribirla: haz el cambio a mano en **un** archivo y deja que Boiled lo
repita en sus hermanos.

```bash
git diff -- lambdas/account-delete/index.ts     # 1. mira qué va a aprender: SOLO debe salir tu cambio
boiled mod replicate --from lambdas/account-delete/index.ts --name add-request-id --summary     # 2. dry-run
boiled mod replicate --from lambdas/account-delete/index.ts --name add-request-id --write       # 3. aplica
```

```
Aprendido de lambdas/account-delete/index.ts (comparado con HEAD): 2 pasos (1 import, 1 por posición).
  Nombre del ejemplo: "account-delete" (1 aparición convertida en marcador).
Script guardado: codemods/add-request-id.ts
Patrón lambdas/*/index.ts: 149 archivos sin contar el ejemplo.
…
Resultado en 149 destinos: 149 se aplicarían, 0 ya aplicados, 0 no aplican.
```

Tres detalles de terminal:

- **El paso 1 importa.** `mod replicate` aprende todo lo que `git diff` enseña de ese archivo. Si hay cambios
  viejos sin confirmar mezclados con el nuevo, se replican también. Haz commit de lo anterior antes.
- **`--to` va entre comillas.** `--to "lambdas/*/index.ts"`: sin ellas, Bash sustituye el `*` por la lista de
  archivos antes de que Boiled lo vea.
- **`--from` se repite**, no se separa con comas: `--from lambdas/a/index.ts --from lambdas/a/index.test.ts`.
  Y es un archivo, no la carpeta de la lambda.
- **Para replicar solo en algunas lambdas, `--filter "order-*"`**, no `--to "lambdas/order-*/index.ts"`:
  con ese `--to` Boiled no sabe cómo se llama cada destino y, si el cambio lleva el nombre del ejemplo, se niega.
- **Se puede cortar con `| head`.** `boiled mod replicate --from … | head -20` enseña el principio y termina
  limpio. Ojo con `--write`: aunque cortes la salida, el comando sigue hasta el final y escribe todo.
- **La lista de «no aplican» sale cortada a 8 archivos por motivo.** Entera, uno por línea (lista para
  `grep` o para pegarla en un archivo): añade `--list-skipped`.
- **La pista «Para aplicar» se puede copiar tal cual.** Lleva el `--filter` y el `--root` con los que
  ejecutaste el dry-run, así que aplica lo mismo que acabas de revisar.
- **`--force` y `--replace-script` no son lo mismo.** `--replace-script` sustituye el script de `codemods/`
  cuando ya existe retocado o con otro cambio. `--force` sobrescribe archivos de destino que ya existen.

El script que deja en `codemods/` se vuelve a ejecutar con `boiled mod run --script codemods/add-request-id.ts`.
Referencia completa en el [README](../README.md#mod-replicate).

## 7. yarn workspaces y lerna

Un monorepo es un repositorio con muchos paquetes dentro. **yarn workspaces** los enlaza entre sí con una sola
instalación; **lerna** ejecuta un script en muchos de ellos a la vez. Los comandos son iguales en Bash y
PowerShell, y se ejecutan en la raíz del monorepo. Salidas de este repositorio:

**¿Qué paquetes hay?**

```bash
yarn lerna list --all
```

```
lerna notice cli v10.1.3
@boiled/lambda-order-list  (PRIVATE)
@boiled/lambda-user-create (PRIVATE)
@boiled/lambda-user-get    (PRIVATE)
@boiled/cli                (PRIVATE)
@boiled/shared             (PRIVATE)
@boiled/web-admin          (PRIVATE)
lerna success found 6 packages
```

`--all` es imprescindible aquí: sin él lerna oculta los paquetes privados (`"private": true`), que en un
monorepo de lambdas son todos, y responde «0 packages». Este repositorio tiene el atajo `yarn lerna:list`.

Con su carpeta y filtrando por nombre (`--scope` admite `*`):

```bash
yarn lerna list --all --long --scope "@boiled/lambda-*"
```

```
@boiled/lambda-order-list  v0.0.0 lambdas\order-list  (PRIVATE)
@boiled/lambda-user-create v0.0.0 lambdas\user-create (PRIVATE)
@boiled/lambda-user-get    v0.0.0 lambdas\user-get    (PRIVATE)
lerna success found 3 packages
```

`yarn workspaces info` da lo mismo en JSON, con las dependencias entre paquetes:

```
{
  "@boiled/cli": {
    "location": "packages/boiled",
    "workspaceDependencies": [],
    "mismatchedWorkspaceDependencies": []
  },
…
```

**Ejecutar un script en un paquete**

```bash
yarn workspace @boiled/lambda-user-get test
```

```
 Test Files  1 passed (1)
      Tests  2 passed (2)
```

Es lo mismo que entrar en `lambdas/user-get` y escribir `yarn test`, sin moverte de la raíz.

**Ejecutar un script en muchos paquetes**

```bash
yarn lerna run typecheck --scope "@boiled/lambda-user-*"
```

```
 Lerna (powered by Nx)   Running target typecheck for 2 projects:

- @boiled/lambda-user-create
- @boiled/lambda-user-get
…
 Lerna (powered by Nx)   Successfully ran target typecheck for 2 projects
```

`lerna run <script>` lo ejecuta en cada paquete que tenga ese script en su `package.json` y se salta los demás.
¿Falta el script en 150 lambdas? `boiled mod set-package-field --path scripts.lint --value "eslint ." --only lambdas`.

**Solo en lo que cambió respecto a una rama**

```bash
yarn lerna list --all --since main
yarn lerna run test --since main --scope "@boiled/lambda-*"
```

```
lerna info Looking for changed packages since main
…
 Lerna (powered by Nx)   Successfully ran target test for 3 projects
```

`--since main` se queda con los paquetes que tienen archivos distintos de `main` (confirmados o no), **y con los
que dependen de ellos**: con un cambio sin confirmar en `@boiled/shared`, `yarn lerna list --all --since HEAD`
devuelve también las tres lambdas, que lo usan. Por dentro hace `git diff --name-only <rama> -- <paquete>`, así que
un archivo nuevo no cuenta hasta que haces `git add`.

| Quiero… | Comando |
| --- | --- |
| Ver todos los paquetes | `yarn lerna list --all` |
| Un script en un paquete | `yarn workspace <paquete> <script>` |
| Un script en los que casen con un patrón | `yarn lerna run <script> --scope "<patrón>"` |
| Un script en lo que cambió | `yarn lerna run <script> --since main` |
| Enlazar un paquete recién creado | `yarn install` |

## 8. Probar una lambda, o solo las que cambiaron

`yarn test` ejecuta todo. Con 200 lambdas, mientras trabajas en una quieres algo más corto.

**Una lambda**

```bash
yarn vitest run lambdas/user-get/
```

```
 Test Files  1 passed (1)
      Tests  2 passed (2)
```

El argumento es un filtro por ruta: se ejecutan los archivos de prueba cuya ruta lo contiene. Termina siempre en
`/` (`lambdas/user-get/`), o `lambdas/user` ejecutaría también `lambdas/user-create`.

**Varias** (se ponen seguidas): `yarn vitest run lambdas/user-get/ lambdas/order-list/` → 2 archivos, 4 pruebas.

**Las pruebas cuyo título contiene un texto**

```bash
yarn vitest run lambdas/ -t "405"
```

```
 Test Files  3 passed (3)
      Tests  3 passed | 4 skipped (7)
```

**Solo las que cambiaron respecto a `main`**

Para eso está [`scripts/test-changed.sh`](../scripts/test-changed.sh) (y su gemelo `.ps1`): compara con `main`,
se queda con las carpetas de lambdas, webs y paquetes que tienen algún archivo distinto y ejecuta solo sus
pruebas. Cuenta también lo que aún no has confirmado y los archivos nuevos.

```bash
# Bash
scripts/test-changed.sh --list      # qué probaría
scripts/test-changed.sh             # lo prueba
```

```powershell
# PowerShell
scripts\test-changed.ps1 -List
scripts\test-changed.ps1
```

En el demo, tras envolver los handlers `user-*` y crear una lambda nueva, sin commit de por medio:

```
Cambiaron 10 unidades respecto a main:
  lambdas/payment-refund
  lambdas/user-archive
  lambdas/user-create
…
 Test Files  10 passed (10)
      Tests  17 passed (17)
   Duration  364ms
```

Ejecutar todas las del demo tarda unos 6,5 segundos. Otras formas de llamarlo:

| Comando | Qué hace |
| --- | --- |
| `scripts/test-changed.sh develop` | Compara con otra rama o commit (`HEAD`: solo lo que tienes sin confirmar) |
| `scripts/test-changed.sh main --bail 1` | Lo que sobra se pasa a vitest (`--bail 1`: para al primer fallo) |
| `UNIT_DIRS="services apps libs" scripts/test-changed.sh` | Otras carpetas (`-UnitDirs services,apps,libs` en PowerShell) |

Si entre lo que cambió hay un paquete compartido, avisa: solo ejecuta las pruebas *del paquete*, no las de quien
lo usa.

```
Aviso: cambió packages/shared. Aquí solo se prueban sus propias pruebas; para probar también a quien lo usa, ejecuta "yarn test".
```

Tres maneras de «probar lo que cambió», y en qué se diferencian:

| | Mira | Sigue dependencias | Cuenta lo no confirmado |
| --- | --- | --- | --- |
| `scripts/test-changed.sh` | Carpetas con archivos distintos | No (avisa) | Sí, también archivos nuevos |
| `yarn vitest run --changed main` | Los imports de cada prueba | Sí, archivo a archivo | Sí |
| `yarn lerna run test --since main` | Paquetes con archivos distintos | Sí, paquete a paquete | Sí, salvo archivos nuevos sin `git add` |

`vitest --changed` es el más fino, pero necesita analizar los imports de todo. El script es el más predecible:
la lista que imprime es exactamente lo que ejecuta.

## Trampas de Windows

Todas me las encontré al preparar esta guía.

### Git Bash convierte en rutas los argumentos que empiezan por `/`

Git Bash «ayuda» traduciendo rutas de Unix a rutas de Windows antes de llamar a un programa. Un patrón de
búsqueda que empieza por `/` no se libra:

```
$ yarn boiled find text "/account-get" --filter account-get
No se encontró el patrón "C:\/Program Files\/Git\/account-get" en 2 archivos.
```

Y `//` se queda en `/`: el patrón `"^// lambda "` llega como `"^/ lambda "`. Se desactiva para un comando
poniendo `MSYS_NO_PATHCONV=1` delante:

```
$ MSYS_NO_PATHCONV=1 yarn boiled find text "/account-get" --filter account-get
lambdas/account-get/index.test.ts:10:78:     expect(JSON.parse(res.body)).toEqual({ lambda: 'account-get', resource: '/account-get' });

2 coincidencias en 1 archivo.
```

Con esa variable puesta, las rutas absolutas hay que escribirlas al estilo Windows (`--root D:/proyectos/x`): una
ruta `/d/proyectos/x` ya no se traduce y falla con «El directorio de --root no existe: "D:/d/proyectos/x"». PowerShell no tiene este problema.

### `rg` escribe las rutas con `\`

En Bash la `\` es el carácter de escape, y `xargs` se la come. Pide barras normales, **con dos barras** (por la
trampa anterior):

```bash
rg -l --path-separator // "console\.log" lambdas | xargs -r wc -l
```

O usa `git grep -l`, que siempre escribe `/`.

### `yarn` pasa por `cmd.exe`

En Windows `yarn` es un archivo `.cmd`, y `cmd.exe` reinterpreta las comillas, `>`, `<` y `|` de los argumentos.
Las expresiones regulares normales entre comillas dobles pasan bien (`"console\.(log|info)"`,
`"^export const"`), pero un objeto JSON no:

```
$ yarn boiled mod set-package-field --path engines --value '{"node":">=22"}' --only packages
El sistema no puede encontrar la ruta especificada.
```

[`scripts/boiled.sh`](../scripts/boiled.sh) y [`scripts\boiled.ps1`](../scripts/boiled.ps1) llaman a Node
directamente, sin `cmd.exe`:

```
$ scripts/boiled.sh mod set-package-field --path engines --value '{"node":">=22"}' --only packages
…
+  "engines": {
+    "node": ">=22"
   }
```

### Windows PowerShell 5.1 quita las comillas dobles de dentro de un argumento

Al llamar a un programa externo, `'{"node":">=22"}'` llega como `{node:>=22}`. Hay que escaparlas con `\`:

```powershell
scripts\boiled.ps1 mod set-package-field --path engines --value '{\"node\":\">=22\"}' --only packages
```

Si se te olvida, Boiled avisa en vez de guardar basura en silencio:

```
Aviso: --value empieza como JSON pero no es JSON válido; se guardará como el texto "{node:>=22}". Puede que la terminal se haya comido las comillas: en PowerShell escribe '{\"a\":1}'.
```

### Windows PowerShell 5.1 elimina los argumentos vacíos

El caso típico es «borrar un texto»: reemplazarlo por nada. En PowerShell 5.1 el `""` no llega al programa, así
que Boiled ve `--replacement` sin valor (o se queda con la opción siguiente como valor):

```
PS> boiled mod replace-text --pattern "TODO: " --replacement "" --filter "cart-archive"
Error: El valor de --replacement empieza por "-" y es ambiguo.
Pista: Escríbelo pegado con "=": --replacement=-valor. Si querías un valor vacío (PowerShell quita los ""), escríbelo así: --replacement=
```

Escribe el valor vacío pegado con `=`, que funciona igual en Bash y en PowerShell:

```
PS> boiled mod replace-text --pattern "TODO: " --replacement= --filter "cart-archive"
…
Total: 1 reemplazo en 1 archivo.
```

### `$1` entre comillas dobles desaparece

`"fn-$1"` no llega a Boiled como lo escribiste: tanto Bash como PowerShell buscan una variable llamada `1`, no
la encuentran y dejan `fn-`. No hay error; el reemplazo se hace, pero con otro texto:

```
$ boiled mod replace-text --pattern "lambda-(\w+)" --replacement "fn-$1" --target package-json --filter "account-get"
…
-  "name": "@boiled/lambda-account-get",
+  "name": "@boiled/fn--get",
```

Entre comillas simples la terminal no toca nada, en las dos terminales:

```
$ boiled mod replace-text --pattern "lambda-(\w+)" --replacement 'fn-$1' --target package-json --filter "account-get"
…
+  "name": "@boiled/fn-account-get",
```

### PowerShell no deja ejecutar scripts `.ps1`

Windows trae la política de ejecución `Restricted`: ningún `.ps1` se puede ejecutar, tampoco
`scripts\boiled.ps1` ni `scripts\test-changed.ps1`.

```
& : No se puede cargar el archivo D:\…\scripts\boiled.ps1 porque la ejecución de scripts está deshabilitada en este sistema.
```

Míralo con `Get-ExecutionPolicy -List`. Para permitir tus scripts locales (los descargados de internet seguirán
pidiendo firma), una sola vez y sin permisos de administrador:

```powershell
Set-ExecutionPolicy -Scope CurrentUser RemoteSigned
```

O, sin cambiar la política, solo para una llamada:

```powershell
powershell -ExecutionPolicy Bypass -File D:\ruta\a\Boiled\scripts\boiled.ps1 list lambdas
```

### En PowerShell, cuidado con el nombre de tus funciones

PowerShell trae alias de una o dos letras (`h`, `r`, `rm`, `sc`, `mv`…) y **un alias gana a una función con el
mismo nombre**. Al preparar esta guía definí una función `h` y PowerShell siguió ejecutando `Get-History`.
Comprueba que el nombre está libre con `Get-Command <nombre>` (`boiled` lo está).

### Los `.sh` necesitan fin de línea LF

Un script de Bash guardado con CRLF falla con `$'\r': command not found`. El [`.gitattributes`](../.gitattributes)
de este repositorio obliga a git a dejar los `*.sh` siempre con LF, aunque clones en Windows.

### Resumen de las del capítulo 5 y 6

- `xargs` sin `-r` ejecuta el comando aunque no le llegue nada.
- `sed -i` en Git Bash convierte CRLF en LF; `sed -i -b` no.
- `Get-Content | Set-Content` en PowerShell 5.1 rompe las tildes, o añade BOM y CRLF.
- `ConvertFrom-Json` en PowerShell 5.1 necesita `Out-String` antes y paréntesis alrededor.
