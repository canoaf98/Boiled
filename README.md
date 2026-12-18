# Boiled

Boiled es una caja de herramientas de terminal para mantener monorepos **lerna + yarn workspaces + TypeScript**
con muchas lambdas de Node y webs de React + Vite. Hace tres cosas:

1. **Crear** código a partir de plantillas (scaffolding): lambdas, funciones, componentes, webs.
2. **Buscar** por texto o por estructura del código (dónde se declara, se llama, se importa o se exporta algo).
3. **Cambiar en masa** (codemods): el mismo cambio en 150 lambdas con un solo comando.
   Y si el cambio no existe como comando, lo haces a mano en una y Boiled lo **replica** en las demás.

Está pensado para quien está aprendiendo a programar a mano: todo comando que escribe **primero enseña qué
cambiaría** (dry-run) y solo toca el disco cuando añades `--write`. Lo que genera es un boceto que compila y pasa
sus pruebas, con comentarios `TODO` donde va tu código.

Convención que Boiled espera: cada lambda vive en `lambdas/<nombre>/` con un `index.ts` que exporta `handler` y un
`index.test.ts` con todas sus pruebas (vitest). Los nombres de carpeta y archivo se pueden cambiar en
[`boiled.config.json`](#usar-boiled-en-otro-monorepo).

Más documentación:

- [docs/GUIA-TERMINAL.md](docs/GUIA-TERMINAL.md): recetas de Bash y PowerShell que se combinan con Boiled.
- [docs/CODEMODS.md](docs/CODEMODS.md): cómo escribir tu propio cambio en masa con ts-morph, y cómo leer y
  retocar los scripts que escribe `mod replicate`.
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

Detalle: yarn boiled list lambdas | webs | components | packages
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
Would remove yarn.lock
Removing lambdas/payment-refund/
Removing webs/store/src/components/PriceTag/
Removing yarn.lock
```

El tercero, `yarn.lock`, lo creó el `yarn install` del paso 5: tampoco estaba en el commit, así que para git es
un archivo nuevo más (`git status` lo enseña con `??`). No se pierde nada: `yarn install` lo vuelve a generar.
`node_modules` no aparece porque el `.gitignore` del demo lo ignora.

`git status --short` vuelve a salir vacío. Si ya habías hecho commit, `git revert --no-edit HEAD` crea un commit
nuevo que deshace el último.

> `git restore .` y `git clean -fd` borran trabajo sin confirmar y no tienen vuelta atrás. Úsalos solo cuando
> `git status` te enseñe únicamente cambios que quieres tirar.

Para seguir, vuelve a la carpeta de Boiled: `yarn boiled` solo existe aquí, no dentro del demo.

```bash
cd ../Boiled
```

### 7. Haz el cambio a mano en una y replícalo

Los codemods del paso 4 cubren cambios que alguien ya programó. Para todo lo demás no hace falta programar
nada: **haz el cambio a mano en una lambda** y deja que Boiled lo repita en las otras 149.

El demo está limpio tras el paso 6. Abre `../boiled-demo/lambdas/account-delete/index.ts` en tu editor y añade
tres líneas: un import y dos líneas al empezar el handler. No hagas commit. Así debe quedar el `git diff`:

```bash
git -C ../boiled-demo diff
```

```diff
@@ -1,3 +1,4 @@
+import { randomUUID } from 'node:crypto';
 import type { APIGatewayProxyEvent, APIGatewayProxyResult } from 'aws-lambda';
 import { jsonResponse } from '@boiled/shared';
 
@@ -5,6 +6,8 @@ type Handler = (event: APIGatewayProxyEvent) => Promise<APIGatewayProxyResult>;
 
 // Lambda "account-delete": constante con el tipo anotado.
 export const handler: Handler = async (event) => {
+  const requestId = randomUUID();
+  console.info('account-delete: inicio', requestId, event.path);
   const limit = Number(event.queryStringParameters?.limit ?? 10);
   return jsonResponse(200, { lambda: 'account-delete', limit });
 };
```

Ahora dile a Boiled cuál es el archivo de ejemplo. Como siempre, primero el dry-run, acotado a una lambda:

```bash
yarn boiled mod replicate --from lambdas/account-delete/index.ts --name add-request-id --filter "account-get" --root ../boiled-demo
```

```
Aprendido de lambdas/account-delete/index.ts (comparado con HEAD): 2 pasos (1 import, 1 por posición).
  Nombre del ejemplo: "account-delete" (1 aparición convertida en marcador).
Script guardado: codemods/add-request-id.ts
Patrón lambdas/*/index.ts: 149 archivos sin contar el ejemplo; 1 tras --filter.

~ modificar lambdas/account-get/index.ts
--- a/lambdas/account-get/index.ts
+++ b/lambdas/account-get/index.ts
@@ -1,7 +1,10 @@
 import type { APIGatewayProxyEvent, APIGatewayProxyResult } from 'aws-lambda';
 import { jsonResponse, withLogging } from '@boiled/shared';
+import { randomUUID } from 'node:crypto';
 
 // Lambda "account-get": el handler ya viene envuelto con withLogging.
 export const handler = withLogging(async (event: APIGatewayProxyEvent): Promise<APIGatewayProxyResult> => {
+  const requestId = randomUUID();
+  console.info('account-get: inicio', requestId, event.path);
   return jsonResponse(200, { lambda: 'account-get', resource: event.resource });
 });

Simulación (dry-run): 1 modificado. No se escribió nada.
Repite el comando con --write para aplicar los cambios.

Resultado en 1 destino: 1 se aplicaría, 0 ya aplicados, 0 no aplican.

Para aplicar: yarn boiled mod run --script codemods/add-request-id.ts --filter account-get --root ../boiled-demo --write
```

La última línea repite tu ejecución tal cual, con su `--filter` y su `--root`: copiarla aplica justo lo que
acabas de revisar, ni un archivo más.

Tres cosas que acaban de pasar:

- **El patrón de archivos salió de la ruta.** De `lambdas/account-delete/index.ts`, Boiled dedujo
  `lambdas/*/index.ts`: los 149 `index.ts` hermanos. El ejemplo nunca es destino.
- **El nombre se adaptó.** Tú escribiste `'account-delete: inicio'`; en `account-get` pone `'account-get: inicio'`.
- **Se guardó un script.** `../boiled-demo/codemods/add-request-id.ts` describe el cambio con datos legibles.
  Es lo único que se escribe en un dry-run (y solo si el comando termina bien).

`account-get` está escrita de otra forma que el ejemplo (viene envuelta con `withLogging`) y aun así recibió el
cambio en su sitio: «al principio del handler» se resuelve con el árbol del código, no con el texto de alrededor.

Aplica a todas y repite, para ver la idempotencia. La segunda vez se usa el script guardado: con `--root`,
`mod run` busca `codemods/add-request-id.ts` primero en ese monorepo (el demo), no en la carpeta de Boiled:

```bash
yarn boiled mod replicate --from lambdas/account-delete/index.ts --name add-request-id --root ../boiled-demo --write --summary
yarn boiled mod run --script codemods/add-request-id.ts --root ../boiled-demo --write
```

```
…
~ modificar lambdas/user-validate/index.ts

Hecho: 149 modificados.

Resultado en 149 destinos: 149 aplicados, 0 ya aplicados, 0 no aplican.

Comprueba el resultado con: yarn typecheck && yarn test   (y revisa el diff con git diff)
```

```
Patrón lambdas/*/index.ts: 149 archivos sin contar el ejemplo.

Sin cambios: todo estaba ya al día.

Resultado en 149 destinos: 0 aplicados, 149 ya aplicados, 0 no aplican.
```

Compruébalo como en el paso 5 (`cd ../boiled-demo`, `yarn install` si borraste `node_modules`, `yarn typecheck`
y `yarn test`): 160 archivos de pruebas y 235 pruebas en verde. Y se deshace igual que en el paso 6.

No siempre llega a todas. Un cambio dentro de una línea que cada lambda escribe distinto solo alcanza a las que
la tienen igual; el resto sale en la lista «no aplican» con su motivo y **no se toca**. La referencia de
[`mod replicate`](#mod-replicate) enseña ese caso y cómo retocar el script para llegar más lejos.

## Referencia de comandos

Cada comando tiene su ayuda: `yarn boiled <comando> --help`. `yarn boiled find --help` lista un grupo entero.
`yarn boiled help find text` es otra forma de pedir lo mismo, y `yarn boiled --version` (o `-v`) imprime la
versión.

> **Dónde se ejecutan los ejemplos.** Las salidas de esta referencia son las del monorepo de práctica del
> [recorrido](#recorrido-de-5-minutos) (150 lambdas en `../boiled-demo`). Para que te salga lo mismo, ejecútalos
> desde la carpeta de Boiled añadiendo `--root ../boiled-demo`:
>
> ```bash
> yarn boiled list lambdas --filter "user-*" --root ../boiled-demo
> ```
>
> Sin `--root`, `yarn boiled` actúa sobre el propio repositorio de Boiled (dos lambdas `user-*` de ejemplo), y
> la salida será otra. Dentro del demo no existe `yarn boiled`; allí se usa el atajo `boiled` de
> [Usar Boiled en otro monorepo](#usar-boiled-en-otro-monorepo), que no necesita `--root`.

### Opciones comunes

Valen para todos los comandos, con una excepción: `--filter` no tiene sentido en los que crean cosas por nombre
(`new …` y `demo seed`). Su ayuda no lo lista y, si lo pasas, avisan de que se ignora
(`Aviso: "new lambda" no usa --filter: crea lo que le pides por nombre. Se ignora.`).

| Opción | Qué hace |
| --- | --- |
| `--root <dir>` | Raíz del monorepo: la carpeta que tiene `lerna.json`. Sin ella se busca `lerna.json` hacia arriba desde el directorio actual. |
| `--filter <glob>` | Acota los objetivos por nombre o ruta. Se puede repetir (se suman). `"!glob"` excluye. |
| `--write` | Aplica los cambios. Sin ella, solo se simula (dry-run). |
| `--force` | Al crear, permite sobrescribir archivos que ya existen. |
| `--summary` | Solo la lista de archivos afectados, sin diffs. |
| `--json` | Salida en JSON para otros programas. |
| `-h`, `--help` | Ayuda. |

Formas de `--filter`: `"user-*"` (cualquier carpeta o archivo con ese nombre), `"lambdas/user-*"` (una carpeta y
todo su contenido), `"lambdas/**/index.ts"` (ruta completa), `"!*-list"` (excluir). Ponlo siempre entre comillas
para que la terminal no expanda el `*`.

Las rutas de `--filter` son relativas a la raíz del monorepo (no a la carpeta donde estés). Vale lo que escribe
el autocompletado con Tab: `lambdas/user-list/`, `./lambdas/user-list` o `.\lambdas\user-list\`, y también la
ruta absoluta de algo de dentro. Si un valor no coincide con ningún archivo, Boiled lo avisa por stderr
(`Aviso: --filter "…" no coincide con ningún archivo del monorepo.`) en vez de limitarse a decir "0 resultados".

`--root` tiene que apuntar a la raíz de verdad. Una carpeta que existe pero no tiene `lerna.json` es un error,
no un monorepo vacío (`demo seed` es la excepción: crea el monorepo):

```
$ yarn boiled list lambdas --root ../boiled-demo/lambdas
Error: El directorio de --root no es la raíz de un monorepo: en "C:/…/boiled-demo/lambdas" no hay lerna.json.
Pista: La raíz está más arriba: --root "C:/…/boiled-demo"
```

Muchos comandos aceptan `--target <conjunto>` para elegir sobre qué archivos actúan:

| Conjunto | Archivos |
| --- | --- |
| `handlers` | El `index.ts` de cada lambda |
| `tests` | El `index.test.ts` de cada lambda |
| `lambdas`, `webs`, `packages` | Todo el TypeScript de esas carpetas |
| `sources` | Los tres anteriores juntos |
| `package-json` | El `package.json` de cada lambda, web y paquete. Solo en `find text` y `mod replace-text` |

Los comandos que analizan TypeScript (`find function|call|import|export`, `mod rename-function`, los de imports
y `mod run`) no ofrecen `package-json`: en un JSON no hay código que analizar.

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

Nombres que no se aceptan (tampoco en `new web`): `dist`, `build` y `coverage`, porque Boiled, git y vitest
ignoran las carpetas que se llaman así y la lambda quedaría invisible para `find`, `mod` y las pruebas; y los
nombres de dispositivo de Windows (`con`, `prn`, `aux`, `nul`, `com1`…`com9`, `lpt1`…`lpt9`), que crean carpetas
que ni git ni el explorador saben manejar. Esto último vale para cualquier `new` (también `new component Aux`).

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
| `--props <lista>` | Props separadas por comas, `nombre:tipo`; con `?` es opcional. El nombre debe valer como variable (no `class`, `arguments`, `eval`…) y el tipo debe ser un tipo de TypeScript, sin valor por defecto ni comentarios. |
| `--dir <carpeta>` | Carpeta de componentes dentro de la web. Por defecto, `componentsDir` de la configuración. `list components` también los encuentra ahí. |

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

El tipo se copia tal cual a la interfaz, así que Boiled lo comprueba antes con el compilador de TypeScript. Un
valor por defecto no es parte del tipo: se escribe después, a mano, en el componente.

```
$ yarn boiled new component PriceTag --web store --props "currency:string = 'EUR'"
Error: El tipo de la prop "currency" no es un tipo de TypeScript válido: "string = 'EUR'" (';' expected.)
Pista: En --props solo va nombre:tipo. Un valor por defecto o un comentario se escriben después, a mano, en el componente.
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

`list lambdas` cuenta los `it`/`test` de cada una (también con alias: `import { it as caso } from 'vitest'`) y
delata las que no tienen ninguna (`10 lambdas, 13 pruebas, 1 sin pruebas.`). La columna PRUEBAS dice por qué:
`falta index.test.ts`, `index.test.ts vacío` o `index.test.ts sin ningún it/test`.

`list components` recorre `componentsDir` de cada web y, además, cualquier carpeta `<Nombre>/<Nombre>.tsx` del
resto de la web: es la forma que genera `new component --dir <carpeta>`. Con `--json`:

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
`dist`. Por defecto busca en `sources`. Entiende las clases Unicode, como ripgrep: `\p{Lu}` es una mayúscula y
`\p{L}` una letra, con tildes y eñes. Si un archivo empieza por BOM (frecuente en Windows), no cuenta como parte
de la primera línea: `^import` coincide y la columna es la del editor.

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
| `find function` | Dónde se **declara** una función: `function f`, `const f = () =>`, la envuelta `const f = withLogging(async () => …)` y los métodos de clase u objeto | `find function createId` |
| `find call` | Dónde se **llama**: `fn()` y `objeto.fn()`; con punto, esa expresión exacta | `find call console.log` |
| `find import` | Qué archivos dependen de un módulo, o de un símbolo importado: `import … from`, las reexportaciones (`export { a } from`, `export * from`: así salen los barriles), `import('…')` y `require('…')` | `find import node:crypto`, `find import withLogging` |
| `find export` | Qué archivos exportan un nombre, también por desestructuración (`export const { a, b } = …`); `default` para los `export default` | `find export handler` |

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
  También cuenta una variable o un parámetro **local** con el nombre nuevo que taparía a la función
  (`const json = …; return jsonResponse(200, json)` no se puede renombrar a `json`); el error da archivo y línea.
- Sigue el nombre en `const { nombre } = await import('…')` y en las claves de `vi.mock('…', () => ({ nombre: … }))`.
  Si junto a un import dinámico o un mock queda un uso que no sabe seguir (`m.nombre`, `vi.spyOn(m, 'nombre')`),
  avisa con archivo y línea para que lo revises a mano.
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
| `--named <nombres>` | Nombres entre llaves; separados por comas o repitiendo la opción. Admite alias: `"a as b"` o, más corto, `a:b`. |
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
`require("…")`, `vi.mock("…")`, `typeof import("…")` y `declare module "…"`. Con `--named` solo se mudan esos
nombres, tanto en los imports como en los `export { … } from`; si el archivo tiene un `vi.mock` del módulo antiguo,
avisa para que decidas a mano qué módulo hay que simular.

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
una `const`). Si ya está envuelto con esa función, no hace nada; también la reconoce importada con alias
(`withLogging as wl`) o por namespace (`shared.withLogging`), y reutiliza ese nombre en vez de añadir otro import.

Una `function` se puede usar antes de declararla (*hoisting*); una `const`, no. Por eso, si el handler es una
`function` y el módulo la usa más arriba (`export const routes = { main: handler };`), el archivo se omite con un
aviso que dice la línea: mueve ese uso debajo de la función y repite.

En un archivo sin imports, el import nuevo va debajo de la cabecera: nunca por encima de `"use client"`,
`'use strict'`, `// @ts-nocheck` o el comentario de licencia (lo mismo vale para `mod add-import`).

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
título, no hace nada. Los `describe.skip`, `describe.todo` y `describe.each` no cuentan como primer `describe`: ahí
la prueba no se ejecutaría o se repetiría por cada caso.

Respeta cómo escribe cada archivo sus pruebas: `test(...)` si es lo que usa, el alias si importa
`it as spec`, y `vt.it(...)` si importa `* as vt`. Las líneas del cuerpo que continúan un template literal
(texto entre comillas invertidas que ocupa varias líneas) no se sangran, porque cambiaría el texto de la cadena.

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
Si un archivo mezcla LF y CRLF, cada línea que no cambia conserva el suyo (esto vale para todos los `mod`):
`--write` solo toca las líneas que enseña el diff. El BOM inicial de un archivo tampoco estorba: un patrón con
`^` llega a la primera línea y el archivo conserva su BOM. Igual que `find text`, entiende `\p{Lu}` y `\p{L}`.

| Opción | Qué hace |
| --- | --- |
| `--pattern <regex>` | Obligatoria. Expresión regular de JavaScript, sin las barras. |
| `--replacement <txt>` | Obligatoria. Admite `$1`, `$2`…, **entre comillas simples**: `'v2/$1'`. Si empieza por `-`, escríbela con `=`: `--replacement=-1`. Para borrar el texto, vacía y con `=`: `--replacement=`. |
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

Los grupos capturados (`$1`) van entre comillas simples. Entre comillas dobles, tanto Bash como PowerShell
creen que `$1` es una variable suya, la sustituyen por nada y el reemplazo en masa escribe otra cosa sin avisar:

```
$ yarn boiled mod replace-text --pattern "lambda-(\w+)" --replacement 'fn-$1' --target package-json --filter "account-get"
…
-  "name": "@boiled/lambda-account-get",
+  "name": "@boiled/fn-account-get",
```

Con `--replacement "fn-$1"` el resultado habría sido `"@boiled/fn--get"`. Por eso se lee siempre el diff del
dry-run antes de `--write`.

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

### `mod replicate`

```
yarn boiled mod replicate --from <archivo>... [--base <ref> | --commit <sha>] [--to <glob>] [--name <nombre>] [--at <posición>] [--no-names] [--text-only] [--only-script] [--replace-script] [--list-skipped]
```

Aprende un cambio que hiciste **a mano en un archivo** y lo repite en sus archivos hermanos. Es el comando para
cuando ningún otro `mod …` hace lo que necesitas y no quieres escribir un codemod.

1. Edita un archivo de ejemplo y **no hagas commit**. El cambio es la diferencia entre el archivo y su versión
   en git (`HEAD`).
2. `yarn boiled mod replicate --from <ese archivo>`: Boiled aprende el cambio, deduce el patrón de archivos
   hermanos, **guarda un script** en `codemods/` y enseña el diff de cada destino.
3. Repite con `--write` para aplicar. O abre el script, retócalo y ejecútalo con [`mod run`](#mod-run).

| Opción | Qué hace |
| --- | --- |
| `--from <archivo>` | Obligatoria. El archivo que editaste. Se puede repetir: `index.ts` e `index.test.ts` van juntos. |
| `--base <ref>` | Compara con otra referencia de git en vez de `HEAD` (una rama, `HEAD~2`…). |
| `--commit <sha>` | Toma el cambio que hizo ese commit en el ejemplo, en vez del cambio sin confirmar. |
| `--to <glob>` | Patrón de destinos en vez del deducido. `{name}` marca el segmento que da nombre a cada destino: `"servicios/{name}/handler.ts"`. Para replicar solo en algunos hermanos se usa `--filter`, no `--to`. |
| `--name <nombre>` | Nombre del script (kebab-case). Por defecto, `replica-<ejemplo>-<archivo>`. |
| `--at <posición>` | Desempata una inserción ambigua: `start`, `end`, `before-return` o `after-imports`. |
| `--no-names` | No adapta el nombre del ejemplo: el texto se copia tal cual. |
| `--text-only` | Aprende todo como texto con anclas, sin pasos por estructura. |
| `--only-script` | Solo guarda el script; no calcula ni toca destinos. |
| `--replace-script` | Sustituye el script si ya existe retocado a mano o con otro cambio. No afecta a los destinos. |
| `--list-skipped` | Lista **todos** los destinos que no aplican, uno por línea (sin cortar a 8 por motivo). |

`--filter` acota los destinos, igual que en el resto de comandos. `--from` no distingue mayúsculas de
minúsculas: `lambdas/Account-Delete/index.ts` se resuelve al archivo real, `lambdas/account-delete/index.ts`.
`--to` es siempre relativo a la raíz y no puede salir de ella (ni `..` ni rutas absolutas). `--from` es un
archivo, no una carpeta:

```
$ yarn boiled mod replicate --from lambdas/account-delete
Error: --from debe ser un archivo, no una carpeta: "lambdas/account-delete".
Pista: Pasa el archivo que editaste a mano, p. ej. --from lambdas/account-delete/index.ts
```

**El patrón de archivos.** Sale de la ruta del ejemplo: los segmentos que cambian de un hermano a otro se
convierten en `*`. `lambdas/account-delete/index.ts` da `lambdas/*/index.ts`;
`webs/admin/src/components/Badge/Badge.tsx` da `webs/*/src/components/*/*.tsx`, donde el nombre del archivo va
ligado al de su carpeta (`UserCard/UserCard.tsx` casa, `UserCard/index.ts` no). El comando imprime el patrón y
cuántos archivos casan antes de hacer nada.

**El nombre.** El nombre propio del ejemplo se sustituye en cada destino por el suyo, en cinco escrituras:
`account-delete`, `accountDelete`, `AccountDelete`, `account_delete` y `ACCOUNT_DELETE`.

**Solo en algunos hermanos: `--filter`, no `--to`.** Para replicar solo en las lambdas `order-*`, deja el
patrón deducido y añade `--filter "order-*"`. Un `--to "lambdas/order-*/index.ts"` no dice qué parte de la
ruta es el nombre de cada destino. Si el cambio lleva el nombre del ejemplo, Boiled se niega en vez de copiar
`account-delete` dentro de las demás lambdas:

```
$ yarn boiled mod replicate --from lambdas/account-delete/index.ts --name add-request-id --to "lambdas/order-*/index.ts"
Error: --to "lambdas/order-*/index.ts" no dice cómo se llama cada destino, y el cambio lleva el nombre del ejemplo ("account-delete", 1 vez): copiado tal cual, "account-delete" quedaría escrito en los demás archivos.
Pista: Para replicar solo en parte de los hermanos: quita --to (el patrón deducido es lambdas/*/index.ts) y acota con --filter "order-*".
       Para decir cuál es el nombre: marca con {name} el segmento entero que nombra a cada destino, p. ej. --to "servicios/{name}/handler.ts".
       Para copiar el texto tal cual, sin cambiar nombres: añade --no-names.
```

Si el cambio no lleva el nombre del ejemplo, ese mismo `--to` funciona sin más: no hay nada que adaptar.

**El script.** Se guarda también en el dry-run: es el resultado principal del comando. Es un archivo de datos
comentado en español (qué se busca, qué se pone, con qué anclas), no un programa. Si el comando falla (el patrón
no casa con nada, el filtro no deja ningún destino), no se guarda ni se pisa ningún script. Cómo leerlo y
retocarlo: [docs/CODEMODS.md](docs/CODEMODS.md#réplicas-el-script-que-escribe-mod-replicate).

**Si el script ya existe.** Repetir el comando sobre la misma edición (con `--write`, con otro `--at`, `--to`
o `--no-names`) actualiza su script sin preguntar. En dos casos no lo pisa y termina con código 1:

- **lo retocaste a mano** (lo delata la línea `Huella` de su cabecera), o
- **guarda otro cambio**: se aprendió de una edición distinta a la de ahora (línea `Cambio`). Pasa al hacer un
  segundo cambio en el mismo ejemplo con el mismo `--name`, o con el nombre por defecto.

```
Error: El script "codemods/add-request-id.ts" ya existe y guarda OTRO cambio (se aprendió de una edición distinta a la de ahora). No se sobrescribe.
Pista: Para ejecutar el que ya tienes: yarn boiled mod run --script codemods/add-request-id.ts
       Para guardar este cambio aparte: añade --name <otro-nombre>. Para sustituirlo: añade --replace-script.
```

`--replace-script` solo sustituye el script. **`--force` es otra cosa**: al replicar un archivo nuevo,
sobrescribe los destinos que ya existen con otro contenido. Son dos opciones separadas a propósito, para que
regenerar un script nunca pise archivos del monorepo.

**Cada destino acaba en uno de tres estados:**

| Estado | Significa |
| --- | --- |
| se aplicaría / aplicado | El cambio encaja sin dudas. |
| ya aplicado | El destino ya tiene el cambio. Por eso repetir el comando no cambia nada. |
| no aplica | No encaja con seguridad. **No se toca**, y se dice por qué. |

Boiled nunca adivina. Si en un destino falta la línea que cambiaste, o aparece dos veces, ese destino queda
intacto y sale en la lista. En un archivo es todo o nada: si un paso de tres no encaja, no se aplica ninguno.

```
$ yarn boiled mod replicate --from lambdas/account-archive/index.ts --name no-store --summary
Aprendido de lambdas/account-archive/index.ts (comparado con HEAD): 1 paso (1 por anclas de texto).
  Nombre del ejemplo: "account-archive" (3 apariciones convertidas en marcadores).
Script guardado: codemods/no-store.ts
Patrón lambdas/*/index.ts: 149 archivos sin contar el ejemplo.
…
Simulación (dry-run): 24 modificados. No se escribió nada.
Repite el comando con --write para aplicar los cambios.

Resultado en 149 destinos: 24 se aplicarían, 0 ya aplicados, 125 no aplican.

No aplican (no se tocan; revísalos a mano):
  125 × ancla no encontrada: no está la línea «return jsonResponse(200, { lambda: '<nombre>', path: event.path });»
      lambdas/account-create/index.ts, lambdas/account-delete/index.ts, lambdas/account-export/index.ts, lambdas/account-get/index.ts, lambdas/account-import/index.ts, lambdas/account-search/index.ts, lambdas/account-update/index.ts, lambdas/account-validate/index.ts… y 117 más
  Lista cortada a 8 archivos por motivo. Para verla entera, uno por línea: repite con --list-skipped.

Para aplicar: yarn boiled mod run --script codemods/no-store.ts --write
```

Para revisar a mano los que no aplican hace falta la lista entera. `--list-skipped` la da con un archivo por
línea (vale también en `mod run`); con `--json` están en `results`, los de `"status": "skip"`:

```
$ yarn boiled mod run --script codemods/no-store.ts --summary --list-skipped
…
No aplican (no se tocan; revísalos a mano):
  125 × ancla no encontrada: no está la línea «return jsonResponse(200, { lambda: '<nombre>', path: event.path });»
      lambdas/account-create/index.ts
      lambdas/account-delete/index.ts
      lambdas/account-export/index.ts
      …
```

**Código de salida.** `0` si al menos un destino recibe el cambio o ya lo tenía, aunque otros no apliquen (como
arriba: 24 sí, 125 no). `1` si no aplica en **ninguno**; entonces no hay nada que escribir y lo dice así:

```
$ yarn boiled mod replicate --from lambdas/account-archive/README.md --name rd --summary --filter "user-g*"
Aprendido de lambdas/account-archive/README.md (no existe en HEAD: es un archivo nuevo): archivo nuevo (1 línea).
  Nombre del ejemplo: "account-archive" (no aparece en el cambio: se copia igual en todos los destinos).
Script guardado: codemods/rd.ts
Patrón lambdas/*/README.md: 149 destinos sin contar el ejemplo; 1 tras --filter.

Sin cambios: ningún destino recibiría el cambio.

Resultado en 1 destino: 0 se aplicarían, 0 ya aplicados, 1 no aplica.

No aplica (no se toca; revísalo a mano):
  1 × el archivo ya existe con otro contenido (con --force se sobrescribe)
      lambdas/user-get/README.md
El cambio no aplica en ningún destino: no se tocó nada.
```

También sale con `1` si el comando falla (el patrón no casa con nada, el script ya existe retocado…) y con `2`
si está mal escrito. `mod run` con una réplica usa los mismos códigos.

Entre los motivos de «no aplica» hay dos que evitan romper un destino en silencio: `las líneas nuevas usan «x»,
que aquí no existe` y `las líneas nuevas declaran «id», que aquí ya existe en «handler»` (insertar un segundo
`const id` dejaría el archivo sin compilar).

Ese cambio tocaba la línea del `return`, y solo 24 lambdas la escriben igual que el ejemplo. Con dos líneas
retocadas en el script llega a las 149: está paso a paso en
[docs/CODEMODS.md](docs/CODEMODS.md#retocar-una-réplica-para-que-llegue-más-lejos).

**Qué cambios aprende y hasta dónde llegan.** Medido sobre el demo de 150 lambdas: cada cambio se hizo a mano
en un archivo, se replicó con `--write`, y después pasaron `tsc --noEmit` y las pruebas del demo. La segunda
pasada no cambió nada en ningún caso.

| Cambio hecho a mano | Cómo se aprende | Destinos | Aplicados | Ya aplicados | No aplican |
| --- | --- | ---: | ---: | ---: | ---: |
| Un import y dos líneas al empezar el handler (`--at start`) | Estructura | 149 | 149 | 0 | 0 |
| Un `it(...)` nuevo al final del `describe` | Estructura | 149 | 149 | 0 | 0 |
| Claves de `package.json` (añadir, cambiar) | JSON, clave a clave | 149 | 149 | 0 | 0 |
| Una clave nueva en `tsconfig.json` | JSON, clave a clave | 149 | 149 | 0 | 0 |
| Un archivo nuevo (`README.md`) | Archivo entero | 149 | 149 | 0 | 0 |
| Una prop nueva en la interfaz de un componente `.tsx` | Estructura | 7 | 6 | 0 | 1 |
| Modificar una línea del cuerpo del handler | Texto con anclas | 149 | 24 | 0 | 125 |
| Borrar una línea | Texto con anclas | 149 | 24 | 125 | 0 |
| Dos bloques: cambiar un comentario e insertar un `if` | Texto + estructura | 149 | 24 | 0 | 125 |
| Handler y su prueba a la vez (dos `--from`) | Texto con anclas | 298 | 48 | 0 | 250 |

El demo alterna seis estilos de handler. Lo que se aprende **por estructura** (imports, líneas al principio o
al final de una función, miembros de una interfaz, casos de un `describe`) y **por claves de JSON** llega a
todos los estilos. Lo que se aprende **como texto** solo llega a los archivos que tienen las mismas líneas que
el ejemplo: aquí, las 24 lambdas de su mismo estilo. En el borrado, las 125 restantes cuentan como «ya
aplicado» porque nunca tuvieron la línea: no hay nada que borrar.

**Posiciones ambiguas.** Si el handler del ejemplo solo tiene un `return`, «al principio» y «antes del return»
son el mismo sitio, y Boiled no puede saber cuál querías. Lo avisa y solo toca los destinos donde coinciden:

```
$ yarn boiled mod replicate --from lambdas/account-archive/index.ts --name request-id --summary
Aprendido de lambdas/account-archive/index.ts (comparado con HEAD): 2 pasos (1 import, 1 por posición).
Aviso: en lambdas/account-archive/index.ts, «al principio» (start) y «antes del return final» (before-return) de handler son el mismo sitio. Donde no coincidan, el destino no se toca. Para elegir una, repite con --at start (o edita "at" en el script).
…
Resultado en 149 destinos: 49 se aplicarían, 0 ya aplicados, 100 no aplican.

No aplican (no se tocan; revísalos a mano):
  100 × paso 2: posición ambigua: en el ejemplo «al principio» y «antes del return final» eran el mismo sitio y aquí no; deja una sola en "at"
…
```

Con `--at start`, el mismo comando da `149 se aplicarían, 0 ya aplicados, 0 no aplican`.

**Varios archivos a la vez.** Con varios `--from`, los archivos de un mismo destino van juntos: si el handler de
una lambda no aplica, su prueba tampoco se toca. Así no queda una prueba que espera un cambio que no se hizo.

**Limitaciones, sin adornos:**

- **No entiende el código, solo lo compara.** Un cambio dentro de una línea que cada archivo escribe distinto
  no llega a los archivos distintos. Los verás en «no aplican»; para ellos, retoca el script con un comodín
  `{{1}}`, usa otro `mod …` o escribe un codemod.
- **Compara con `HEAD` entero.** Si el ejemplo tiene otros cambios sin confirmar, también se aprenden. Haz
  commit de lo anterior, o usa `--commit`.
- **Los imports nuevos van detrás del último import**, no donde tú los pusiste.
- **Un bloque sin letras ni números** (cambiar `};` por `});` al envolver un handler a mano) solo se reconoce
  por sus líneas vecinas: llega a los archivos que las tienen iguales y el resto queda en «no aplican». Para
  envolver handlers escritos de formas distintas está [`mod wrap-handler`](#mod-wrap-handler).
- **Las posiciones por estructura solo valen para lo que está en el primer nivel del archivo**: funciones,
  constantes con una función, interfaces, tipos y `describe`. Una línea nueva dentro de un `if` o de un `it`
  concreto se aprende como texto.
- **Los JSON con comentarios** (un `tsconfig.json` con `//`) no se pueden tratar clave a clave: se aprenden
  como texto. Al cambiar claves, las listas cortas se conservan en una línea, pero cualquier otro formato
  particular del archivo se pierde.
- **Los nombres de una sola palabra** (`Badge`) se adaptan con menos seguridad: cualquier `badge` suelto del
  cambio se toma por el nombre. El comando lo avisa; revisa los marcadores del script.
- **No comprueba que el resultado compile ni que las pruebas pasen.** Solo que siga siendo TypeScript bien
  formado. Ejecuta `yarn typecheck && yarn test` después de cada `--write`.
- **Necesita git.** El cambio se saca de comparar con un commit.
- **El script se escribe aunque no pases `--write`.** Es la única excepción a «el dry-run no escribe nada».

### `mod run`

```
yarn boiled mod run --script <archivo.ts> [--target <conjunto>] [--arg <valor>]... [--include-example] [--list-skipped]
```

Ejecuta un codemod propio (creado con [`new codemod`](#new-codemod)) una vez por archivo objetivo. Por defecto,
sobre `handlers`.

También ejecuta las **réplicas** que guarda [`mod replicate`](#mod-replicate). Una réplica trae sus propios
destinos, así que con ella `--target` y `--arg` se ignoran (con un aviso si los pasas); `--filter` sí acota.

El archivo de ejemplo de una réplica no es destino: lo editaste tú a mano. Pero si ejecutas el script en otro
monorepo (`--root`) o en una rama donde ese archivo **no** tiene el cambio, `mod run` lo avisa en vez de
dejarlo atrás en silencio, y `--include-example` lo trata como un destino más:

```
Aviso: el archivo de ejemplo (lambdas/account-delete/index.ts) no es destino y no se toca, pero aquí no tiene el cambio que describe el script (¿otro monorepo u otra rama?). Para tratarlo como un destino más: yarn boiled mod run --script codemods/add-request-id.ts --include-example
```

**¿Qué archivo es `--script codemods/x.ts`?** La ruta vale desde el directorio actual o desde la raíz del
monorepo. Si existe en los dos sitios (pasa al trabajar desde el clon de Boiled con `--root ../boiled-demo`:
los dos tienen carpeta `codemods/`), el orden es fijo: **con `--root` manda la raíz** (el script va con el
monorepo sobre el que trabajas) y sin `--root`, el directorio actual. Una ruta que empieza por `./` o `../`
es siempre desde el directorio actual. Y si los dos archivos tienen contenido distinto, `mod run` lo avisa:

```
Aviso: "codemods/add-request-id.ts" existe en la raíz del monorepo y en el directorio actual, con contenido distinto. Se ejecuta el que está en la raíz del monorepo: C:/proyectos/boiled-demo/codemods/add-request-id.ts
       Para ejecutar el otro: --script C:/proyectos/Boiled/codemods/add-request-id.ts
```

| Opción | Qué hace |
| --- | --- |
| `--script <archivo>` | Obligatoria. Ruta del script, relativa al directorio actual o a la raíz (con `--root`, primero la raíz). |
| `--arg <valor>` | Valor que recibe el script en `args`. Se puede repetir. |
| `--target <conjunto>` | Sobre qué archivos actuar. |
| `--include-example` | Solo réplicas: el archivo de ejemplo también es destino. |
| `--list-skipped` | Solo réplicas: lista todos los destinos que no aplican, uno por línea. |

```
$ yarn boiled mod run --script codemods/add-cors-headers.ts --arg "https://admin.example.com" --filter "account-get"
-  return jsonResponse(200, { lambda: 'account-get', resource: event.resource });
+  return jsonResponse(200, { lambda: 'account-get', resource: event.resource }, { 'access-control-allow-origin': 'https://admin.example.com' });
```

Si el script falla en un archivo, ese archivo no se toca, se sigue con los demás y el comando termina con
código 1. Los tres codemods de [`codemods/`](codemods) y la réplica de ejemplo
(`add-request-id.ts`) están explicados en [docs/CODEMODS.md](docs/CODEMODS.md).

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

En PowerShell hace falta un paso previo, una sola vez. Windows viene con la ejecución de scripts desactivada
(política `Restricted`), y cualquier `.ps1` falla con «No se puede cargar el archivo … porque la ejecución de
scripts está deshabilitada en este sistema». Permite los scripts locales para tu usuario:

```powershell
Set-ExecutionPolicy -Scope CurrentUser RemoteSigned
```

Si no quieres cambiar la política, lanza cada script con ella desactivada solo para esa llamada:
`powershell -ExecutionPolicy Bypass -File D:\ruta\a\Boiled\scripts\boiled.ps1 list lambdas`.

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

   (Salidas del monorepo de práctica: desde la carpeta de Boiled, añade `--root ../boiled-demo`; dentro del
   demo, usa el atajo `boiled` en vez de `yarn boiled`.)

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
| Un reemplazo con `$1` pierde el grupo capturado (`fn--get` en vez de `fn-account-get`) | Entre comillas dobles, Bash y PowerShell sustituyen `$1` por nada | Comillas simples: `--replacement 'fn-$1'` |
| `--replacement ""` da «le falta su valor» o «empieza por "-" y es ambiguo» | Windows PowerShell 5.1 no pasa los argumentos vacíos | Con `=`: `--replacement=` |
| «No se puede cargar el archivo …\boiled.ps1 porque la ejecución de scripts está deshabilitada en este sistema» | La política de ejecución por defecto de Windows (`Restricted`) | Una vez: `Set-ExecutionPolicy -Scope CurrentUser RemoteSigned` |
| `--filter user-*` filtra otra cosa | Sin comillas, la terminal puede expandir el `*` antes de que llegue a Boiled | Comillas: `--filter "user-*"` |
| `La ruta "…" pasa por un enlace (symlink o junction) que apunta fuera del directorio de trabajo` | Una carpeta del monorepo es un enlace a otro sitio del disco; Boiled no lee ni escribe fuera de la raíz | Copia la carpeta dentro del monorepo o quita el enlace |
| `El nombre de lambda "con" está reservado por Windows` | `con`, `nul`, `aux`, `prn`, `com1`… son dispositivos: una carpeta con ese nombre rompe `git add` | Elige otro nombre |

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
