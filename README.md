# Boiled

Boiled es una caja de herramientas de terminal para mantener monorepos **lerna + yarn workspaces + TypeScript**
con muchas lambdas de Node y webs de React + Vite. Hace tres cosas:

1. **Crear** código a partir de plantillas (scaffolding): lambdas, funciones, componentes, webs.
2. **Buscar** por texto o por estructura del código (dónde se declara, se llama, se importa o se exporta algo).
3. **Cambiar en masa** (codemods): el mismo cambio en 150 lambdas con un solo comando.

Está pensado para quien está aprendiendo a programar a mano: todo comando que escribe **primero enseña qué
cambiaría** (dry-run) y solo toca el disco cuando añades `--write`. Lo que genera es un boceto que compila y pasa
sus pruebas, con comentarios `TODO` donde va tu código.

Convención que Boiled espera: cada lambda vive en `lambdas/<nombre>/` con un `index.ts` que exporta `handler` y un
`index.test.ts` con todas sus pruebas (vitest). Los nombres de carpeta y archivo se pueden cambiar en
[`boiled.config.json`](#usar-boiled-en-otro-monorepo).

Más documentación:

- [docs/GUIA-TERMINAL.md](docs/GUIA-TERMINAL.md): recetas de Bash y PowerShell que se combinan con Boiled.
- [docs/CODEMODS.md](docs/CODEMODS.md): cómo escribir tu propio cambio en masa con ts-morph.
- [packages/boiled/CONTRATO.md](packages/boiled/CONTRATO.md): cómo está hecho el CLI por dentro.

Todas las salidas de este README son reales, recortadas con `…` donde se repiten.

## Requisitos

| Herramienta | Versión | Para qué |
| --- | --- | --- |
| Node.js | 22.22.2 o superior (probado con 24) | Ejecutar el CLI y las pruebas |
| yarn | 1.22 (classic) | Instalar dependencias y workspaces |
| git | cualquiera reciente | Revisar y deshacer los cambios en masa |
| ripgrep (`rg`) | opcional | Búsquedas rápidas de la [guía de terminal](docs/GUIA-TERMINAL.md) |

Funciona en Windows (Git Bash y PowerShell), macOS y Linux. Solo está probado en Windows 11.

## Instalación

```bash
git clone https://github.com/canoaf98/Boiled.git
cd Boiled
yarn install
yarn boiled --help
```

`yarn boiled` ejecuta el CLI directamente desde el TypeScript (con `tsx`); no hay nada que compilar.
`yarn check` pasa el comprobador de tipos y todas las pruebas del repositorio.

## Recorrido de 5 minutos

Vas a practicar sobre un monorepo de mentira con 150 lambdas, sin riesgo para nada real.

### 0. Genera el monorepo de práctica

```bash
yarn boiled demo seed --count 150 --dir ../boiled-demo --write --summary
```

```
…
+ crear     webs/store/src/components/Footer/index.ts

Hecho: 653 creados.
…
```

Conviértelo en un repositorio git: es lo que te deja revisar y deshacer cada cambio.

```bash
git -C ../boiled-demo init -b main
git -C ../boiled-demo add -A
git -C ../boiled-demo commit -q -m "demo: 150 lambdas"
```

Desde aquí, `--root ../boiled-demo` le dice a Boiled sobre qué monorepo actuar.

### 1. Crea una lambda

Sin `--write` solo se enseña lo que se crearía, con el contenido completo de cada archivo:

```bash
yarn boiled new lambda payment-refund --method POST --root ../boiled-demo
```

```
+ crear     lambdas/payment-refund/index.ts
--- /dev/null
+++ b/lambdas/payment-refund/index.ts
@@ -0,0 +1,36 @@
+import type { APIGatewayProxyEvent, APIGatewayProxyResult } from 'aws-lambda';
+import { HttpError, jsonResponse, parseJsonBody, withErrorHandling } from '@boiled/shared';
…
+    // TODO: escribe aquí la lógica de la lambda y devuelve su resultado.
+    const result = { lambda: 'payment-refund', input };
…
Simulación (dry-run): 4 creados. No se escribió nada.
Repite el comando con --write para aplicar los cambios.
```

Si te convence, repite con `--write` (`--summary` deja solo la lista de archivos):

```bash
yarn boiled new lambda payment-refund --method POST --root ../boiled-demo --write --summary
```

```
+ crear     lambdas/payment-refund/index.ts
+ crear     lambdas/payment-refund/index.test.ts
+ crear     lambdas/payment-refund/package.json
+ crear     lambdas/payment-refund/tsconfig.json

Hecho: 4 creados.
```

### 2. Crea un componente de React

```bash
yarn boiled new component PriceTag --web store --props "amount:number,currency?:string" --root ../boiled-demo --write --summary
```

```
+ crear     webs/store/src/components/PriceTag/PriceTag.tsx
+ crear     webs/store/src/components/PriceTag/PriceTag.test.tsx
+ crear     webs/store/src/components/PriceTag/index.ts
~ modificar webs/store/src/components/index.ts

Hecho: 3 creados, 1 modificado.

Para usarlo, importa desde:
  webs/store/src/components/index.ts  →  { PriceTag }
```

### 3. Busca

¿Qué hay en el monorepo?

```bash
yarn boiled list --root ../boiled-demo
```

```
Lambdas      151  228 pruebas, 0 sin pruebas
Webs         2    admin, store
Componentes  9
Paquetes     1    shared

Detalle: boiled list lambdas | webs | components | packages
```

¿Dónde se llama a `console.log`?

```bash
yarn boiled find call console.log --root ../boiled-demo
```

```
…
lambdas/ticket-create/index.ts:12:11:   console.log('ticket-create: petición recibida', event.httpMethod);
lambdas/ticket-export/index.ts:12:11:   console.log('ticket-export: petición recibida', event.httpMethod);
lambdas/user-delete/index.ts:12:11:   console.log('user-delete: petición recibida', event.httpMethod);

25 coincidencias en 25 archivos.
```

### 4. Cambia 150 lambdas de golpe

Objetivo: que todos los handlers conviertan sus errores en respuestas HTTP, envolviéndolos con `withErrorHandling`.

Primero el dry-run, acotado a unas pocas lambdas con `--filter` para leer el diff con calma:

```bash
yarn boiled mod wrap-handler --with withErrorHandling --from @boiled/shared --filter "account-*" --root ../boiled-demo
```

```
~ modificar lambdas/account-archive/index.ts
--- a/lambdas/account-archive/index.ts
+++ b/lambdas/account-archive/index.ts
@@ -1,7 +1,7 @@
 import type { APIGatewayProxyEvent, APIGatewayProxyResult } from 'aws-lambda';
-import { jsonResponse } from '@boiled/shared';
+import { jsonResponse, withErrorHandling } from '@boiled/shared';
 
 // Lambda "account-archive": constante con función flecha.
-export const handler = async (event: APIGatewayProxyEvent): Promise<APIGatewayProxyResult> => {
+export const handler = withErrorHandling(async (event: APIGatewayProxyEvent): Promise<APIGatewayProxyResult> => {
   return jsonResponse(200, { lambda: 'account-archive', path: event.path });
-};
+});
…
```

Fíjate en que no es un buscar-y-reemplazar: el demo tiene handlers escritos de seis formas distintas (función
flecha, `function`, con tipo anotado, ya envueltos con otra función…) y cada uno recibe el cambio que le toca.

Después, el dry-run de todo, en resumen:

```bash
yarn boiled mod wrap-handler --with withErrorHandling --from @boiled/shared --root ../boiled-demo --summary
```

```
…
~ modificar lambdas/user-validate/index.ts

Simulación (dry-run): 150 modificados. No se escribió nada.
Repite el comando con --write para aplicar los cambios.
```

Son 150 y no 151 porque `payment-refund`, recién creada, ya venía envuelta. Ahora sí, aplica:

```bash
yarn boiled mod wrap-handler --with withErrorHandling --from @boiled/shared --root ../boiled-demo --write --summary
```

```
…
Hecho: 150 modificados.
```

Si lo repites, no pasa nada. Los cambios en masa de Boiled son **idempotentes**:

```
Sin cambios: todo estaba ya al día.
```

### 5. Revisa con git

```bash
git -C ../boiled-demo status --short
git -C ../boiled-demo diff --stat
git -C ../boiled-demo diff lambdas/account-get/index.ts
```

```
 M lambdas/account-archive/index.ts
 M lambdas/account-create/index.ts
…
 lambdas/user-validate/index.ts         | 6 +++---
 webs/store/src/components/index.ts     | 1 +
 151 files changed, 451 insertions(+), 450 deletions(-)
```

```diff
-import { jsonResponse, withLogging } from '@boiled/shared';
+import { jsonResponse, withLogging, withErrorHandling } from '@boiled/shared';
 
 // Lambda "account-get": el handler ya viene envuelto con withLogging.
-export const handler = withLogging(async (event: APIGatewayProxyEvent): Promise<APIGatewayProxyResult> => {
+export const handler = withErrorHandling(withLogging(async (event: APIGatewayProxyEvent): Promise<APIGatewayProxyResult> => {
```

`git diff --stat` cuenta solo los archivos modificados; los nuevos (la lambda y el componente) salen en
`git status` con `??`.

Y comprueba que todo sigue funcionando. El demo es un monorepo completo: instala sus dependencias una vez
(unos 20 segundos con la caché de yarn llena) y ejecuta sus pruebas.

```bash
cd ../boiled-demo
yarn install
yarn test
```

```
 Test Files  162 passed (162)
      Tests  239 passed (239)
```

### 6. Deshaz con git

Nada de lo anterior está confirmado (no hay commit), así que se puede tirar entero. Dentro de `boiled-demo`:

```bash
git restore .     # devuelve los archivos modificados a su último commit
git clean -nd     # ENSEÑA qué archivos nuevos borraría (la n es de "no lo hagas")
git clean -fd     # los borra de verdad
```

```
Would remove lambdas/payment-refund/
Would remove webs/store/src/components/PriceTag/
Removing lambdas/payment-refund/
Removing webs/store/src/components/PriceTag/
```

`git status --short` vuelve a salir vacío. Si ya habías hecho commit, `git revert --no-edit HEAD` crea un commit
nuevo que deshace el último.

> `git restore .` y `git clean -fd` borran trabajo sin confirmar y no tienen vuelta atrás. Úsalos solo cuando
> `git status` te enseñe únicamente cambios que quieres tirar.

## Referencia de comandos

Cada comando tiene su ayuda: `yarn boiled <comando> --help`. `yarn boiled find --help` lista un grupo entero.

### Opciones comunes

Valen para todos los comandos.

| Opción | Qué hace |
| --- | --- |
| `--root <dir>` | Raíz del monorepo. Sin ella se busca `lerna.json` hacia arriba desde el directorio actual. |
| `--filter <glob>` | Acota los objetivos por nombre o ruta. Se puede repetir (se suman). `"!glob"` excluye. |
| `--write` | Aplica los cambios. Sin ella, solo se simula (dry-run). |
| `--force` | Al crear, permite sobrescribir archivos que ya existen. |
| `--summary` | Solo la lista de archivos afectados, sin diffs. |
| `--json` | Salida en JSON para otros programas. |
| `-h`, `--help` | Ayuda. |

Formas de `--filter`: `"user-*"` (cualquier carpeta o archivo con ese nombre), `"lambdas/user-*"` (una carpeta y
todo su contenido), `"lambdas/**/index.ts"` (ruta completa), `"!*-list"` (excluir). Ponlo siempre entre comillas
para que la terminal no expanda el `*`.

Muchos comandos aceptan `--target <conjunto>` para elegir sobre qué archivos actúan:

| Conjunto | Archivos |
| --- | --- |
| `handlers` | El `index.ts` de cada lambda |
| `tests` | El `index.test.ts` de cada lambda |
| `lambdas`, `webs`, `packages` | Todo el TypeScript de esas carpetas |
| `sources` | Los tres anteriores juntos |
| `package-json` | El `package.json` de cada lambda, web y paquete |

Códigos de salida: `0` correcto, `1` error de usuario o conflicto, `2` uso incorrecto (opción desconocida, nombre
inválido), `70` fallo interno.

```
$ yarn boiled new component userCard --web admin
Error: El nombre de componente "userCard" debe ir en PascalCase (cada palabra empieza en mayúscula).
Pista: Prueba con "UserCard".
```

### `new lambda`

```
yarn boiled new lambda <nombre...> [--method <método>] [--dir <dir>] [--from-file <archivo>]
```

Crea `lambdas/<nombre>/` con `index.ts` (exporta `handler`, envuelto en `withErrorHandling`), `index.test.ts`
(pruebas que ya pasan), `package.json` y `tsconfig.json`. El nombre va en kebab-case.

| Opción | Qué hace |
| --- | --- |
| `--method <método>` | `GET` (por defecto), `POST`, `PUT`, `PATCH` o `DELETE`. `POST`, `PUT` y `PATCH` leen el cuerpo JSON. |
| `--dir <dir>` | Carpeta donde se crean, relativa a la raíz. Por defecto, `lambdasDir` de la configuración. |
| `--from-file <archivo>` | Archivo con un nombre por línea (se ignoran las vacías y las que empiezan por `#`). |

Varias de una vez, desde un archivo y en otra carpeta:

```
$ yarn boiled new lambda --from-file nombres.txt --method DELETE --dir services --summary
Aviso: "services/*" no está en los workspaces del package.json raíz. Añádelo (y a vitest.config.ts) para que yarn y las pruebas vean estas lambdas.
+ crear     services/parcel-get/index.ts
+ crear     services/parcel-get/index.test.ts
…
Simulación (dry-run): 8 creados. No se escribió nada.
```

`--method` vale para todas las lambdas de la tanda. Si alguna ya existe, no se crea ninguna:

```
$ yarn boiled new lambda user-get --summary
! conflicto lambdas/user-get/index.ts (ya existe; usa --force para sobrescribirlo)
! conflicto lambdas/user-get/index.test.ts (ya existe; usa --force para sobrescribirlo)

Error: 2 archivos ya existen con otro contenido y no se sobrescribe sin permiso:
  - lambdas/user-get/index.ts
  - lambdas/user-get/index.test.ts
Pista: Usa --force para sobrescribir, o elige otro nombre.
```

### `new function`

```
yarn boiled new function <nombre> --in <paquete>
```

Crea `<nombre>.ts` (una función exportada y tipada) y `<nombre>.test.ts`. El nombre va en camelCase. `--in`
(obligatoria) es el destino: un paquete (va a su `src/`), una lambda (va a su carpeta) o un directorio. Si el
destino tiene un `index.ts` de barril, le añade el export.

```
$ yarn boiled new function formatDate --in shared --summary
+ crear     packages/shared/src/formatDate.ts
+ crear     packages/shared/src/formatDate.test.ts
~ modificar packages/shared/src/index.ts

Simulación (dry-run): 2 creados, 1 modificado. No se escribió nada.
```

En una lambda: `yarn boiled new function buildKey --in lambdas/cart-get` crea `lambdas/cart-get/buildKey.ts` y su
prueba.

### `new component`

```
yarn boiled new component <Nombre...> --web <web> [--props "a:string,b?:number"] [--dir <carpeta>]
```

Crea `<web>/src/components/<Nombre>/` con `<Nombre>.tsx`, `<Nombre>.test.tsx` (testing-library) e `index.ts`, y
añade el export al barril de componentes de la web. El nombre va en PascalCase.

| Opción | Qué hace |
| --- | --- |
| `--web <web>` | Obligatoria. Carpeta de la web de destino. |
| `--props <lista>` | Props separadas por comas, `nombre:tipo`; con `?` es opcional. |
| `--dir <carpeta>` | Carpeta de componentes dentro de la web. Por defecto, `componentsDir` de la configuración. |

Lo que genera `--props "amount:number,currency?:string"`:

```tsx
export interface PriceTagProps {
  amount: number;
  currency?: string;
}

export function PriceTag({ amount, currency }: PriceTagProps) {
  return <div data-testid="PriceTag">{amount}</div>;
}
```

Varios a la vez (con espacios o comas; todos reciben las mismas props) y en otra carpeta:

```
$ yarn boiled new component Avatar,Chip --web admin --dir src/ui --summary
+ crear     webs/admin/src/ui/Avatar/Avatar.tsx
+ crear     webs/admin/src/ui/Avatar/Avatar.test.tsx
+ crear     webs/admin/src/ui/Avatar/index.ts
+ crear     webs/admin/src/ui/Chip/Chip.tsx
…
```

### `new web`

```
yarn boiled new web <nombre>
```

Crea `webs/<nombre>/`, una app mínima de Vite + React + TypeScript. Las versiones de las dependencias se copian
del `package.json` de la raíz, así que `yarn.lock` no cambia.

```
$ yarn boiled new web backoffice --summary
+ crear     webs/backoffice/package.json
+ crear     webs/backoffice/tsconfig.json
+ crear     webs/backoffice/vite.config.ts
+ crear     webs/backoffice/index.html
+ crear     webs/backoffice/src/main.tsx
+ crear     webs/backoffice/src/App.tsx
+ crear     webs/backoffice/src/App.test.tsx
+ crear     webs/backoffice/src/vite-env.d.ts
+ crear     webs/backoffice/src/components/index.ts

Simulación (dry-run): 9 creados. No se escribió nada.
```

Después de crearla con `--write`: `yarn install` (enlaza el workspace nuevo) y
`yarn workspace @boiled/web-backoffice dev` para abrirla en el navegador o `… build` para compilarla.

### `new codemod`

```
yarn boiled new codemod <nombre>
```

Crea `codemods/<nombre>.ts`: el esqueleto comentado de un cambio en masa propio, con un ejemplo que ya funciona.
Se ejecuta con [`mod run`](#mod-run). Guía completa en [docs/CODEMODS.md](docs/CODEMODS.md).

```
$ yarn boiled new codemod document-handlers --write --summary
+ crear     codemods/document-handlers.ts

Hecho: 1 creado.

Siguientes pasos:
  1. Abre codemods/document-handlers.ts y cambia el ejemplo por tu transformación.
  2. yarn boiled mod run --script codemods/document-handlers.ts           (enseña el diff)
  3. yarn boiled mod run --script codemods/document-handlers.ts --write   (aplica)
```

### `list`

```
yarn boiled list [lambdas|webs|components|packages]
```

Sin argumento, un resumen de todo. Respeta `--filter` y `--json`.

```
$ yarn boiled list lambdas --filter "user-*"
LAMBDA         RUTA                   PRUEBAS
user-archive   lambdas/user-archive   2 pruebas
user-create    lambdas/user-create    1 prueba
…
user-validate  lambdas/user-validate  2 pruebas

10 lambdas, 16 pruebas, todas con pruebas.
```

`list lambdas` cuenta los `it`/`test` de cada una y delata las que no tienen ninguna
(`10 lambdas, 13 pruebas, 1 sin pruebas.`). Con `--json`:

```
$ yarn boiled list webs --json
[
  {
    "name": "admin",
    "packageName": "@boiled/web-admin",
    "dir": "webs/admin",
    "components": 4
  },
  …
]
```

### `find text`

```
yarn boiled find text <regex> [--ignore-case] [--context <N>] [--count] [--target <conjunto>]
```

Busca línea a línea con una expresión regular de JavaScript (sin las barras). Nunca entra en `node_modules` ni
`dist`. Por defecto busca en `sources`.

| Opción | Qué hace |
| --- | --- |
| `-i`, `--ignore-case` | No distingue mayúsculas de minúsculas. |
| `-C`, `--context <N>` | Enseña N líneas antes y después. |
| `--count` | En vez de cada coincidencia, cuántas hay por lambda, web o paquete. |
| `--target <conjunto>` | Sobre qué archivos buscar. |

```
$ yarn boiled find text "randomUUID\(\)" --filter cart-archive -C 1
lambdas/cart-archive/index.ts-6- function createId(): string {
lambdas/cart-archive/index.ts:7:10:   return randomUUID();
lambdas/cart-archive/index.ts-8- }

1 coincidencia en 1 archivo.
```

El formato es `ruta:línea:columna: texto`. Todos los `find` terminan con código 0 aunque no encuentren nada.

### `find function`, `find call`, `find import`, `find export`

```
yarn boiled find function <nombre>   [--count] [--context <N>] [--target <conjunto>]
yarn boiled find call <función>      [--count] [--context <N>] [--target <conjunto>]
yarn boiled find import <módulo>     [--count] [--context <N>] [--target <conjunto>]
yarn boiled find export <nombre>     [--count] [--context <N>] [--target <conjunto>]
```

No buscan texto: analizan el código (con ts-morph), así que no se confunden con comentarios ni con cadenas.
Las opciones son las de `find text`, menos `--ignore-case`.

| Comando | Encuentra | Ejemplo |
| --- | --- | --- |
| `find function` | Dónde se **declara** una función (`function f` o `const f = () =>`) | `find function createId` |
| `find call` | Dónde se **llama**: `fn()` y `objeto.fn()`; con punto, esa expresión exacta | `find call console.log` |
| `find import` | Qué archivos importan un módulo, o un símbolo importado | `find import node:crypto`, `find import withLogging` |
| `find export` | Qué archivos exportan un nombre; `default` para los `export default` | `find export handler` |

```
$ yarn boiled find function createId --filter "order-*"
lambdas/order-create/index.ts:6:10: function createId(): string {
lambdas/order-export/index.ts:6:10: function createId(): string {

2 coincidencias en 2 archivos.
```

```
$ yarn boiled find import node:crypto --count
…
lambdas/ticket-export         1              1
lambdas/user-delete           1              1

25 coincidencias en 25 archivos.
```

```
$ yarn boiled find export handler --filter "user-get" --json
[
  {
    "file": "lambdas/user-get/index.ts",
    "line": 5,
    "column": 23,
    "text": "export async function handler(event: APIGatewayProxyEvent): Promise<APIGatewayProxyResult> {"
  }
]
```

### `mod rename-function`

```
yarn boiled mod rename-function --from <nombre> --to <nombre> [--target <conjunto>]
```

Renombra la declaración, sus llamadas y sus imports/exports con nombre. Por defecto actúa sobre `sources`.

```
$ yarn boiled mod rename-function --from createId --to newId --filter "cart-archive"
~ modificar lambdas/cart-archive/index.ts
…
-function createId(): string {
+function newId(): string {
   return randomUUID();
 }
…
-  return jsonResponse(200, { lambda: 'cart-archive', id: createId(), method: event.httpMethod });
+  return jsonResponse(200, { lambda: 'cart-archive', id: newId(), method: event.httpMethod });
```

A tener en cuenta:

- **Solo alcanza a los archivos objetivo.** Para renombrar algo de un paquete compartido no uses `--filter`:
  `--from jsonResponse --to json` toca 151 archivos (el paquete y las 150 lambdas que lo usan).
- Si el nombre nuevo ya existe en algún archivo, falla sin tocar nada:
  `Error: No se puede renombrar "createId" a "randomUUID": "randomUUID" ya existe en el mismo ámbito en: …`
- Si no hay ninguna función con ese nombre, avisa y no cambia nada.

### `mod add-import`, `mod remove-import`, `mod replace-import`

```
yarn boiled mod add-import     --module <módulo> [--named <a,b>] [--default <nombre>] [--type-only] [--target <conjunto>]
yarn boiled mod remove-import  --module <módulo> [--named <a,b>] [--target <conjunto>]
yarn boiled mod replace-import --from <módulo> --to <módulo> [--named <a,b>] [--target <conjunto>]
```

| Opción | Qué hace |
| --- | --- |
| `--module <módulo>` | Módulo tal como aparece en el import (`@boiled/shared`, `./utils.ts`). |
| `--named <nombres>` | Nombres entre llaves; separados por comas o repitiendo la opción. Admite alias: `"a as b"`. |
| `--default <nombre>` | (`add-import`) Nombre del import por defecto. |
| `--type-only` | (`add-import`) Genera `import type`. |
| `--from`, `--to` | (`replace-import`) Módulo actual y módulo nuevo. |

`add-import` y `remove-import` actúan por defecto sobre `handlers`; `replace-import`, sobre `sources`.

**`add-import`** completa el import que ya exista en vez de duplicarlo:

```
$ yarn boiled mod add-import --module @boiled/shared --named withLogging --filter "cart-archive"
-import { jsonResponse } from '@boiled/shared';
+import { jsonResponse, withLogging } from '@boiled/shared';
```

Otras formas, con la línea que añaden:

| Comando | Resultado |
| --- | --- |
| `--module node:path --default path` | `import path from 'node:path';` |
| `--module aws-lambda --named Context --type-only` | añade `Context` al `import type { … } from 'aws-lambda'` |
| `--module @boiled/shared --named "errorResponse as fail"` | `import { jsonResponse, errorResponse as fail } from '@boiled/shared';` |
| `--module ./telemetry.ts` (sin nombres) | `import './telemetry.ts';` |

**`remove-import`** sin `--named` quita el import entero; con `--named`, solo esos nombres. Avisa si lo quitado se
sigue usando, **pero lo quita igualmente**: lee los avisos antes de añadir `--write`.

```
$ yarn boiled mod remove-import --module node:crypto --filter "cart-archive"
Aviso: lambdas/cart-archive/index.ts: "randomUUID" se sigue usando sin su import.
~ modificar lambdas/cart-archive/index.ts
…
-import { randomUUID } from 'node:crypto';
 import type { APIGatewayProxyEvent, APIGatewayProxyResult } from 'aws-lambda';
```

**`replace-import`** cambia el módulo y deja los símbolos como están. También reescribe `import("…")`,
`require("…")` y `vi.mock("…")`.

```
$ yarn boiled mod replace-import --from node:crypto --to crypto --filter cart-archive
-import { randomUUID } from 'node:crypto';
+import { randomUUID } from 'crypto';
```

Con `--named` solo se mudan esos nombres al módulo nuevo:

```
$ yarn boiled mod replace-import --from @boiled/shared --to @boiled/shared/testing --named createApiEvent --target tests --filter "cart-get"
 import { describe, expect, it } from 'vitest';
-import { createApiEvent } from '@boiled/shared';
 import { handler } from './index.ts';
+import { createApiEvent } from '@boiled/shared/testing';
```

### `mod wrap-handler`

```
yarn boiled mod wrap-handler --with <fn> --from <módulo> [--export <nombre>]
```

Convierte `export const handler = async (…) => {…}` en `export const handler = fn(async (…) => {…})` y añade el
import. Entiende también `export const handler: Tipo = …` y `export async function handler(…)` (que pasa a ser
una `const`). Si ya está envuelto con esa función, no hace nada.

| Opción | Qué hace |
| --- | --- |
| `--with <fn>` | Obligatoria. La función envoltorio, p. ej. `withLogging`. |
| `--from <módulo>` | Obligatoria. El módulo que la exporta. |
| `--export <nombre>` | Export a envolver. Por defecto, `handlerExport` de la configuración (`handler`). |

Ejemplo completo en el [paso 4 del recorrido](#4-cambia-150-lambdas-de-golpe). Así queda una `function`:

```diff
-export async function handler(event: APIGatewayProxyEvent): Promise<APIGatewayProxyResult> {
+export const handler = withErrorHandling(async function handler(event: APIGatewayProxyEvent): Promise<APIGatewayProxyResult> {
   console.log('account-create: petición recibida', event.httpMethod);
   return jsonResponse(200, { lambda: 'account-create', id: createId(), method: event.httpMethod });
-}
+});
```

### `mod add-test`

```
yarn boiled mod add-test --name "<título>" [--body "<código>" | --body-file <archivo>] [--describe "<título>"]
```

Añade un `it(...)` al final del primer `describe` del `index.test.ts` de cada lambda. Si ya hay una prueba con ese
título, no hace nada.

| Opción | Qué hace |
| --- | --- |
| `--name <título>` | Obligatoria. Título de la prueba. |
| `--body <código>` | Cuerpo de la prueba. Sin cuerpo se añade un `it.todo`, que vitest lista como pendiente. |
| `--body-file <archivo>` | Archivo con el cuerpo (cómodo si tiene varias líneas). |
| `--describe <título>` | `describe` donde va la prueba; si no existe, lo crea. |

```
$ yarn boiled mod add-test --name "rechaza peticiones sin autenticar" --filter "cart-get"
   });
+
+  it.todo('rechaza peticiones sin autenticar');
 });
```

Con cuerpo. Si usa `await`, la prueba se genera `async`; y si faltan `it`, `expect` o `vi` en el import de
vitest, los añade:

```
$ yarn boiled mod add-test --name "responde en JSON" --body-file cuerpo.txt --filter user-get
+  it('responde en JSON', async () => {
+    const res = await handler(createApiEvent());
+    expect(res.headers?.['content-type']).toContain('application/json');
+  });
```

Con `--describe "casos raros"`, si ese `describe` no existe:

```diff
+describe('casos raros', () => {
+  it.todo('caso límite');
+});
```

### `mod replace-text`

```
yarn boiled mod replace-text --pattern <regex> --replacement <txt> [--ignore-case] [--flags <banderas>] [--literal] [--target <conjunto>] [--glob <glob>]
```

Buscar y reemplazar con expresión regular en muchos archivos. Por defecto actúa sobre `sources`. Conserva el fin
de línea de cada archivo (LF o CRLF) y nunca toca binarios, `node_modules` ni `yarn.lock`.

| Opción | Qué hace |
| --- | --- |
| `--pattern <regex>` | Obligatoria. Expresión regular de JavaScript, sin las barras. |
| `--replacement <txt>` | Obligatoria. Admite `$1`, `$2`… Si empieza por `-`, escríbela con `=`: `--replacement=-1`. |
| `-i`, `--ignore-case` | No distingue mayúsculas de minúsculas. |
| `--flags <banderas>` | Banderas extra: `i`, `m`, `s`, `u`. La `g` (todas las coincidencias) va siempre. |
| `--literal` | Patrón y reemplazo se toman tal cual, sin expresión regular. |
| `--glob <glob>` | Elige archivos por glob en vez de `--target`; sirve para lo que no es TypeScript. Se puede repetir. |

```
$ yarn boiled mod replace-text --pattern "console\.log\(" --replacement "console.info(" --filter "cart-*"
Archivo                        Reemplazos
lambdas/cart-archive/index.ts  1 reemplazo
lambdas/cart-list/index.ts     1 reemplazo

Total: 2 reemplazos en 2 archivos.

~ modificar lambdas/cart-archive/index.ts
…
-  console.log('cart-archive: petición recibida', event.httpMethod);
+  console.info('cart-archive: petición recibida', event.httpMethod);
```

Texto literal en archivos Markdown:

```
$ yarn boiled mod replace-text --literal --pattern "yarn test" --replacement "yarn check" --glob "**/*.md"
Archivo    Reemplazos
README.md  1 reemplazo
```

### `mod set-package-field`

```
yarn boiled mod set-package-field --path <ruta.del.campo> (--value <valor> | --delete) [--only lambdas|webs|packages]
```

Fija o borra un campo en el `package.json` de cada lambda, web y paquete. Nunca toca el de la raíz.

| Opción | Qué hace |
| --- | --- |
| `--path <ruta>` | Obligatoria. Ruta con puntos: `scripts.build`. Un punto dentro de la clave se escapa: `exports.\./x`. |
| `--value <valor>` | Valor nuevo. Si es JSON válido (`true`, `3`, `{"a":1}`) se guarda como tal; si no, como texto. |
| `--delete` | Borra el campo. |
| `--only <tipo>` | Solo `lambdas`, `webs` o `packages`. |

```
$ yarn boiled mod set-package-field --path scripts.build --value "tsc -p tsconfig.json" --only lambdas --filter "cart-get"
   "scripts": {
     "typecheck": "tsc -p tsconfig.json --noEmit",
-    "test": "vitest run --root ../.. lambdas/cart-get/"
+    "test": "vitest run --root ../.. lambdas/cart-get/",
+    "build": "tsc -p tsconfig.json"
   },
```

Borrar un campo de las 150 lambdas: `yarn boiled mod set-package-field --path main --delete --only lambdas`.

A tener en cuenta:

- El archivo que cambia se reescribe con formato normalizado (conserva la sangría y el orden de las claves; las
  claves nuevas van al final de su objeto).
- Para guardar un número como texto: `--value '"22"'`.
- **Un valor con comillas dentro (un objeto JSON) no sobrevive a `yarn boiled` en Windows.** Usa el script
  directo, que no pasa por `cmd.exe`:

  ```bash
  scripts/boiled.sh mod set-package-field --path engines --value '{"node":">=22"}' --only packages
  ```

  En PowerShell, además, hay que escapar las comillas: `--value '{\"node\":\">=22\"}'`. Si las comillas se
  pierden por el camino, Boiled lo detecta y avisa:

  ```
  Aviso: --value empieza como JSON pero no es JSON válido; se guardará como el texto "{node:>=22}". Puede que la terminal se haya comido las comillas: en PowerShell escribe '{\"a\":1}'.
  ```

### `mod run`

```
yarn boiled mod run --script <archivo.ts> [--target <conjunto>] [--arg <valor>]...
```

Ejecuta un codemod propio (creado con [`new codemod`](#new-codemod)) una vez por archivo objetivo. Por defecto,
sobre `handlers`.

| Opción | Qué hace |
| --- | --- |
| `--script <archivo>` | Obligatoria. Ruta del script, relativa al directorio actual o a la raíz. |
| `--arg <valor>` | Valor que recibe el script en `args`. Se puede repetir. |
| `--target <conjunto>` | Sobre qué archivos actuar. |

```
$ yarn boiled mod run --script codemods/add-cors-headers.ts --arg "https://admin.example.com" --filter "account-get"
-  return jsonResponse(200, { lambda: 'account-get', resource: event.resource });
+  return jsonResponse(200, { lambda: 'account-get', resource: event.resource }, { 'access-control-allow-origin': 'https://admin.example.com' });
```

Si el script falla en un archivo, ese archivo no se toca, se sigue con los demás y el comando termina con
código 1. Los tres codemods de [`codemods/`](codemods) están explicados en [docs/CODEMODS.md](docs/CODEMODS.md).

### `demo seed`

```
yarn boiled demo seed [--count <n>] [--webs <m>] [--dir <dir>]
```

Genera un monorepo de práctica con lambdas escritas en seis estilos distintos, para que los codemods encuentren
casos variados.

| Opción | Qué hace |
| --- | --- |
| `--count <n>` | Cuántas lambdas (150 por defecto). |
| `--webs <m>` | Cuántas webs (2 en un monorepo nuevo, 0 en uno existente). |
| `--dir <dir>` | Carpeta del monorepo nuevo. Sin ella se usa una carpeta nueva del directorio temporal y se imprime su ruta. |

Si el destino ya es un monorepo, solo añade lo que falta. Con 150 lambdas ya creadas:

```
$ yarn boiled demo seed --count 152 --root ../boiled-demo --summary
+ crear     lambdas/inventory-create/index.ts
…
+ crear     lambdas/inventory-get/tsconfig.json

Simulación (dry-run): 8 creados. No se escribió nada.
```

El demo no incluye el CLI: se practica desde este repositorio con `--root`, como en el recorrido.

## Usar Boiled en otro monorepo

Boiled no se instala en el otro monorepo: se ejecuta desde su propia carpeta y se le dice dónde actuar.
Lo único que el otro monorepo necesita es un `lerna.json` en su raíz.

**Opción A: `--root`.** Desde la carpeta de Boiled:

```bash
yarn boiled list lambdas --root ../otro-monorepo
```

**Opción B: el script directo.** [`scripts/boiled.sh`](scripts/boiled.sh) y
[`scripts/boiled.ps1`](scripts/boiled.ps1) ejecutan el CLI conservando tu directorio actual, así que dentro del
otro monorepo no hace falta `--root` (Boiled busca `lerna.json` hacia arriba). Define un atajo en tu terminal:

```bash
# Git Bash (~/.bashrc)
boiled() { /d/ruta/a/Boiled/scripts/boiled.sh "$@"; }
```

```powershell
# PowerShell ($PROFILE)
function boiled { & D:\ruta\a\Boiled\scripts\boiled.ps1 @args }
```

```
$ cd ../otro-monorepo
$ boiled list
Lambdas      0  0 pruebas, 0 sin pruebas
Webs         0
Componentes  0
Paquetes     0
```

Fuera de un monorepo, el error lo dice claro:

```
Error: No se encontró lerna.json en "C:/Users/…/Temp" ni en sus directorios padre.
Pista: Ejecuta el comando dentro del monorepo o indica la raíz con --root <dir>.
```

### `boiled.config.json`

Si el otro monorepo no usa las carpetas `lambdas/`, `webs/` y `packages/`, crea un `boiled.config.json` en **su**
raíz. Todas las claves son opcionales; estos son los valores por defecto:

| Clave | Por defecto | Qué es |
| --- | --- | --- |
| `scope` | `@boiled` | Scope de npm de lo que se genera (`@boiled/lambda-<nombre>`) y del paquete compartido que importan las plantillas. |
| `lambdasDir` | `lambdas` | Carpeta con una subcarpeta por lambda. |
| `websDir` | `webs` | Carpeta con una subcarpeta por web. |
| `packagesDir` | `packages` | Carpeta de paquetes compartidos. |
| `codemodsDir` | `codemods` | Dónde crea los scripts `new codemod`. |
| `componentsDir` | `src/components` | Carpeta de componentes dentro de cada web. |
| `handlerFile` | `index.ts` | Archivo del handler de cada lambda. |
| `testFile` | `index.test.ts` | Archivo de pruebas de cada lambda. |
| `handlerExport` | `handler` | Nombre con el que cada lambda exporta su handler. |
| `exclude` | `[]` | Globs que las búsquedas y los cambios en masa nunca tocan. |

Ejemplo real, un monorepo con `services/`, `apps/` y `libs/`:

```json
{
  "scope": "@acme",
  "lambdasDir": "services",
  "websDir": "apps",
  "packagesDir": "libs",
  "handlerFile": "handler.ts",
  "testFile": "handler.test.ts",
  "handlerExport": "main",
  "exclude": ["services/legacy-*/**"]
}
```

```
$ boiled new lambda billing-get legacy-report --write --summary
+ crear     services/billing-get/handler.ts
+ crear     services/billing-get/handler.test.ts
…
Hecho: 8 creados.

$ boiled find export main
services/billing-get/handler.ts:14:14: export const main = withErrorHandling(

1 coincidencia en 1 archivo.
```

`legacy-report` existe y sale en `boiled list lambdas`, pero `find` y `mod` la saltan por el `exclude`.

Dos cosas que debes saber antes de generar código en otro monorepo:

- Las lambdas generadas importan `HttpError`, `jsonResponse`, `parseJsonBody`, `withErrorHandling` y
  `createApiEvent` de `<scope>/shared` (aquí, `@acme/shared`). Ese paquete tiene que existir allí y exportarlos;
  puedes copiar [`packages/shared`](packages/shared) como punto de partida.
- Las carpetas tienen que estar en los `workspaces` del `package.json` raíz y en la configuración de vitest.
  Boiled avisa si no lo están.

Buscar y cambiar en masa (`list`, `find`, `mod`) funciona sin ninguno de esos requisitos.

## Flujo seguro recomendado

Un cambio en masa toca cientos de archivos en un segundo. Este orden hace que equivocarse salga gratis:

1. **Parte de un árbol limpio y abre una rama.** Si `git status` está vacío antes de empezar, todo lo que
   aparezca después es obra del codemod y se puede tirar entero.

   ```bash
   git status --short            # no debe imprimir nada
   git switch -c feat/logging-en-user
   ```

2. **Dry-run.** Primero acotado con `--filter` para leer diffs; después completo con `--summary` para ver el
   alcance. Lee también los avisos.

   ```bash
   yarn boiled mod wrap-handler --with withLogging --from @boiled/shared --filter "user-*" --summary
   ```

   ```
   ~ modificar lambdas/user-archive/index.ts
   …
   Simulación (dry-run): 9 modificados. No se escribió nada.
   ```

3. **`--write`**, con exactamente el mismo comando.

4. **Revisa y prueba.** `git diff --stat` para el alcance y `git diff <archivo>` para un par de casos distintos.
   Después, las pruebas solo de lo que cambió (lo hace
   [`scripts/test-changed.sh`](scripts/test-changed.sh) o [`.ps1`](scripts/test-changed.ps1)) y el comprobador de
   tipos:

   ```bash
   scripts/test-changed.sh
   yarn typecheck
   ```

   ```
   Cambiaron 9 unidades respecto a main:
   …
    Test Files  9 passed (9)
         Tests  15 passed (15)
   ```

5. **Commit**, un cambio en masa por commit. Así se puede deshacer uno sin tocar los demás.

   ```bash
   git add -A
   git commit -m "feat(lambdas): envuelve los handlers user-* con withLogging"
   ```

Si algo no convence antes del commit: `git restore .` (y `git clean -fd` si se crearon archivos). Después del
commit: `git revert --no-edit HEAD`.

Los scripts de `scripts/` funcionan en cualquier monorepo con git, no solo en este. Llámalos por su ruta
completa desde donde estés.

## Trampas de la terminal en Windows

Son de la terminal, no de Boiled, pero muerden a todo el mundo. Detalle y soluciones en la
[guía de terminal](docs/GUIA-TERMINAL.md#trampas-de-windows).

| Síntoma | Causa | Solución |
| --- | --- | --- |
| `No se encontró el patrón "C:\/Program Files\/Git\/…"` | Git Bash convierte en ruta los argumentos que empiezan por `/` | `MSYS_NO_PATHCONV=1 yarn boiled find text "/api"` |
| Un `--value` con JSON llega roto o da «El sistema no puede encontrar la ruta especificada» | `yarn` pasa por `cmd.exe` | `scripts/boiled.sh` o `scripts\boiled.ps1` |
| En PowerShell un objeto JSON llega sin comillas | Windows PowerShell 5.1 las quita | `'{\"a\":1}'` |
| `--filter user-*` filtra otra cosa | Sin comillas, la terminal puede expandir el `*` antes de que llegue a Boiled | Comillas: `--filter "user-*"` |

## Desarrollo de Boiled

```bash
yarn typecheck      # comprobador de tipos de todo el repositorio
yarn test           # todas las pruebas (vitest)
yarn check          # las dos cosas
yarn lerna:list     # los paquetes del monorepo
```

Estructura:

```
packages/boiled/    el CLI (@boiled/cli): src/cli.ts, core/, commands/
packages/shared/    helpers de runtime para las lambdas (@boiled/shared)
lambdas/  webs/     ejemplos generados con el propio CLI
codemods/           codemods de ejemplo de docs/CODEMODS.md
scripts/            boiled.sh|ps1 y test-changed.sh|ps1
docs/               guías
```

Para añadir o cambiar un comando, lee antes [packages/boiled/CONTRATO.md](packages/boiled/CONTRATO.md).
