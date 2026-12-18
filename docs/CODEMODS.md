# Escribir un codemod propio

Un **codemod** es un programa que modifica código. Los comandos `boiled mod …` son codemods ya hechos; cuando
ninguno hace lo que necesitas, escribes el tuyo en un archivo de TypeScript y Boiled se encarga de todo lo demás:
elegir los archivos, enseñar el diff, respetar el dry-run y escribir.

> **¿Seguro que necesitas escribirlo?** Si el cambio se puede hacer a mano en un archivo, prueba antes
> [`mod replicate`](../README.md#mod-replicate): aprende el cambio y escribe el script por ti. Cómo leer y
> retocar ese script está [más abajo](#réplicas-el-script-que-escribe-mod-replicate).

Esta guía va paso a paso y termina con tres ejemplos de dificultad creciente. Los tres están en
[`codemods/`](../codemods), compilan con el resto del repositorio y se han ejecutado sobre un monorepo de práctica
de 150 lambdas (`yarn boiled demo seed --count 150 --dir ../boiled-demo --write`, ver el
[recorrido del README](../README.md#recorrido-de-5-minutos)). Las salidas son reales, recortadas con `…`.

- [La idea: el código como árbol](#la-idea-el-código-como-árbol)
- [Paso a paso](#paso-a-paso)
- [Qué recibe tu función](#qué-recibe-tu-función)
- [Ejemplo 1: cambiar una llamada](#ejemplo-1-cambiar-una-llamada-log-to-info)
- [Ejemplo 2: añadir un argumento, con parámetros](#ejemplo-2-añadir-un-argumento-con-parámetros-add-cors-headers)
- [Ejemplo 3: cambiar la firma del handler](#ejemplo-3-cambiar-la-firma-del-handler-add-context-param)
- [Réplicas: el script que escribe `mod replicate`](#réplicas-el-script-que-escribe-mod-replicate)
- [Reglas para que un codemod sea de fiar](#reglas-para-que-un-codemod-sea-de-fiar)
- [Chuleta de ts-morph](#chuleta-de-ts-morph)

## La idea: el código como árbol

Para un buscar-y-reemplazar, esta línea es una ristra de caracteres:

```ts
console.log('hola', event.httpMethod);
```

Para TypeScript es un árbol (el **AST**, *árbol de sintaxis abstracta*):

```
ExpressionStatement
└─ CallExpression                    console.log('hola', event.httpMethod)
   ├─ PropertyAccessExpression       console.log        ← lo que se llama
   ├─ StringLiteral                  'hola'             ← argumento 1
   └─ PropertyAccessExpression       event.httpMethod   ← argumento 2
```

[ts-morph](https://ts-morph.com) es una librería que te deja recorrer y modificar ese árbol con métodos de nombre
legible: `call.getArguments()`, `fn.addParameter(...)`. Un codemod no dice «cambia este texto»; dice «en cada
*llamada* a `console.log`, cambia *lo que se llama*». Por eso no se confunde con un comentario que diga
`console.log` ni con otra función que se llame `myconsole.logger`.

Para ver el árbol de cualquier trozo de código, pégalo en [ts-ast-viewer.com](https://ts-ast-viewer.com). Los
nombres de la columna izquierda (`CallExpression`, `ArrowFunction`…) son los que usarás con `SyntaxKind`.

## Paso a paso

### 1. Crea el esqueleto

```bash
yarn boiled new codemod document-handlers --write --summary
```

```
+ crear     codemods/document-handlers.ts

Hecho: 1 creado.

Siguientes pasos:
  1. Abre codemods/document-handlers.ts y cambia el ejemplo por tu transformación.
  2. yarn boiled mod run --script codemods/document-handlers.ts           (enseña el diff)
  3. yarn boiled mod run --script codemods/document-handlers.ts --write   (aplica)
```

El nombre va en kebab-case, y si el archivo ya existe no se sobrescribe (por eso aquí no se llama como los ejemplos
de más abajo, que ya están en `codemods/`). La carpeta es `codemodsDir` de `boiled.config.json` (`codemods` por defecto).

### 2. Ejecútalo tal cual

El esqueleto no viene vacío: trae un ejemplo que funciona (añade un comentario JSDoc al handler que no lo tiene).
Ejecútalo antes de tocar nada, para ver el circuito completo:

```bash
yarn boiled mod run --script codemods/document-handlers.ts --filter "account-*" --root ../boiled-demo
```

```
…
 // Lambda "account-validate": declaración de función clásica.
+/** TODO: describe qué hace esta lambda. */
 export async function handler(event: APIGatewayProxyEvent): Promise<APIGatewayProxyResult> {
…
Simulación (dry-run): 10 modificados. No se escribió nada.
Repite el comando con --write para aplicar los cambios.
```

Qué ha pasado:

1. `mod run` eligió los archivos objetivo: por defecto, el `index.ts` de cada lambda (`--target handlers`),
   acotado por `--filter`.
2. Abrió cada uno con ts-morph y llamó a tu función **una vez por archivo**.
3. Tu función modificó el archivo **en memoria**.
4. Boiled comparó antes y después, y enseñó el diff. Sin `--write`, ahí se queda.

### 3. Escribe tu transformación

Sustituye el cuerpo del ejemplo por el tuyo. El ciclo de trabajo es corto: edita, ejecuta con un `--filter` que
deje dos o tres archivos, lee el diff, repite. Los tres ejemplos de abajo son eso mismo, ya terminado.

### 4. Dry-run completo, `--write`, y segunda pasada

```bash
yarn boiled mod run --script codemods/document-handlers.ts --root ../boiled-demo --summary     # alcance
yarn boiled mod run --script codemods/document-handlers.ts --root ../boiled-demo --write       # aplica
yarn boiled mod run --script codemods/document-handlers.ts --root ../boiled-demo --write       # debe decir "Sin cambios"
```

La segunda pasada con `--write` es la prueba de que tu codemod es idempotente. Después, el
[flujo seguro](../README.md#flujo-seguro-recomendado) de siempre: `git diff`, pruebas, commit.

### Opciones de `mod run`

| Opción | Qué hace |
| --- | --- |
| `--script <archivo>` | Obligatoria. Ruta del script, relativa al directorio actual o a la raíz del monorepo. Si existe en los dos sitios, con `--root` se ejecuta el de la raíz y sin él, el del directorio actual; si además son distintos, se avisa. `./` o `../` al principio: siempre desde el directorio actual. |
| `--target <conjunto>` | Qué archivos recibe: `handlers` (por defecto), `tests`, `lambdas`, `webs`, `packages`, `sources`. |
| `--arg <valor>` | Un valor para tu script; llega en `args`. Se puede repetir. |
| `--filter`, `--write`, `--summary`, `--json`, `--root` | Las [opciones comunes](../README.md#opciones-comunes). |

### ¿Dónde vive el script?

Donde quieras. Si lo guardas en el repositorio de Boiled (como los de esta guía), el editor conoce los tipos y
`yarn typecheck` lo revisa. Si lo guardas en otro monorepo, funciona igual, con una condición: **usa solo
`import type`**. Los tipos desaparecen al ejecutar, así que el script no necesita tener `@boiled/cli` ni
`ts-morph` instalados cerca; lo que necesita en ejecución (`tsMorph`, `imports`) se lo pasa Boiled como
argumento.

## Qué recibe tu función

El script exporta por defecto una función de tipo `Codemod`. Recibe un objeto del que coges lo que necesites:

```ts
import type { Codemod } from '@boiled/cli';

const codemod: Codemod = ({ sourceFile, relPath, out, args, workspace, imports, tsMorph }) => {
  // …
};

export default codemod;
```

| Propiedad | Qué es |
| --- | --- |
| `sourceFile` | El archivo de esta llamada, ya analizado. Aquí empieza todo. |
| `relPath(sourceFile)` | Su ruta relativa a la raíz, con `/`. Para los mensajes. |
| `out` | `out.print(…)` para informar y `out.warn(…)` para avisar. No uses `console.log`: rompería `--json`. |
| `args` | Los valores de `--arg`, en orden. `--arg 30 --arg x` → `['30', 'x']`. |
| `workspace` | `workspace.config` es la configuración (`handlerExport`, `lambdasDir`…); `workspace.root`, la raíz. |
| `tsMorph` | El módulo ts-morph entero: `tsMorph.SyntaxKind`, `tsMorph.Node`. |
| `imports` | Ayudas para tocar imports sin duplicarlos: `ensureNamedImport`, `ensureDefaultImport`… |
| `project`, `plan`, `sourceFiles` | Para casos avanzados: los demás archivos cargados, y cambios en archivos que no son TypeScript. |

Lo que **no** tienes que hacer: leer archivos, guardarlos, calcular diffs ni mirar si hay `--write`.

## Ejemplo 1: cambiar una llamada (`log-to-info`)

**Objetivo:** que todas las llamadas a `console.log(...)` pasen a ser `console.info(...)`.

Con texto también saldría (`mod replace-text --pattern "console\.log\("`); se empieza por aquí porque es el
codemod más pequeño posible y enseña la forma de todos. Archivo completo:
[`codemods/log-to-info.ts`](../codemods/log-to-info.ts).

```ts
 1  import type { Codemod } from '@boiled/cli';
 2
 3  const codemod: Codemod = ({ sourceFile, relPath, out, tsMorph }) => {
 4    const { SyntaxKind } = tsMorph;
 5
 6    const calls = sourceFile.getDescendantsOfKind(SyntaxKind.CallExpression);
 7
 8    let changed = 0;
 9    for (const call of calls) {
10      const callee = call.getExpression();
11      if (callee.getText() !== 'console.log') continue;
12
13      callee.replaceWithText('console.info');
14      changed += 1;
15    }
16
17    if (changed > 0) out.print(`${relPath(sourceFile)}: ${changed} console.log → console.info`);
18  };
19
20  export default codemod;
```

Línea a línea:

- **1.** `import type` trae solo el tipo `Codemod`. Con él, el editor te autocompleta todo lo que hay dentro de
  las llaves de la línea 3.
- **3.** La función. Entre llaves se eligen las piezas que hacen falta; aquí, cuatro.
- **4.** `SyntaxKind` es la lista de tipos de nodo del árbol. Se saca de `tsMorph` en vez de importarlo, por lo
  dicho arriba: el script no importa nada en ejecución.
- **6.** `getDescendantsOfKind` recorre el archivo entero, a cualquier profundidad, y devuelve todos los nodos de
  un tipo. `CallExpression` es una llamada a función: `f()`, `a.b()`, `new` no.
- **10.** En una llamada, la *expresión* es lo que va antes del paréntesis: en `console.log('hola')`, el nodo
  `console.log`.
- **11.** `getText()` devuelve el código de un nodo tal como está escrito. Si no es `console.log`, a por el
  siguiente. Esta comparación es exacta: `myconsole.log` o `console.logger` no pasan.
- **13.** El cambio. `replaceWithText` sustituye ese nodo (y solo ese) por código nuevo; los argumentos de la
  llamada ni se tocan.
- **17.** Un mensaje por archivo cambiado. Opcional, pero en un dry-run de 150 archivos se agradece.
- **20.** `mod run` busca el `export default`. Sin él: «debe exportar una función por defecto».

No hay ninguna comprobación de «¿ya está hecho?», y aun así es idempotente: tras el cambio no queda ningún
`console.log` que encontrar.

**Ejecución**

```
$ yarn boiled mod run --script codemods/log-to-info.ts --filter "account-*" --root ../boiled-demo
lambdas/account-create/index.ts: 1 console.log → console.info
lambdas/account-export/index.ts: 1 console.log → console.info
~ modificar lambdas/account-create/index.ts
--- a/lambdas/account-create/index.ts
+++ b/lambdas/account-create/index.ts
@@ -9,6 +9,6 @@
 
 // Lambda "account-create": función con un import de Node y un helper local.
 export async function handler(event: APIGatewayProxyEvent): Promise<APIGatewayProxyResult> {
-  console.log('account-create: petición recibida', event.httpMethod);
+  console.info('account-create: petición recibida', event.httpMethod);
   return jsonResponse(200, { lambda: 'account-create', id: createId(), method: event.httpMethod });
 }
…
Simulación (dry-run): 2 modificados. No se escribió nada.
```

Con `--write` sobre todo el demo: `Hecho: 25 modificados.` Y otra vez: `Sin cambios: todo estaba ya al día.`

## Ejemplo 2: añadir un argumento, con parámetros (`add-cors-headers`)

**Objetivo:** que cada `jsonResponse(estado, cuerpo)` lleve un tercer argumento con la cabecera CORS, y poder
elegir el origen permitido desde la terminal.

Esto ya no sale bien con texto: el segundo argumento es un objeto de forma libre, que puede ocupar varias líneas
y tener paréntesis dentro. En el árbol, «el final de la lista de argumentos» es un sitio exacto. Novedades:
leer `--arg`, inspeccionar argumentos y una idempotencia que hay que pensar. Archivo completo:
[`codemods/add-cors-headers.ts`](../codemods/add-cors-headers.ts).

```ts
 1  import type { Codemod } from '@boiled/cli';
 2
 3  const HEADER = 'access-control-allow-origin';
 4
 5  const codemod: Codemod = ({ sourceFile, relPath, out, args, tsMorph }) => {
 6    const { SyntaxKind } = tsMorph;
 7
 8    const origin = args[0] ?? '*';
 9    const quoted = `'${origin.replaceAll('\\', '\\\\').replaceAll("'", "\\'")}'`;
10    const headers = `{ '${HEADER}': ${quoted} }`;
11
12    for (const call of sourceFile.getDescendantsOfKind(SyntaxKind.CallExpression)) {
13      if (call.getExpression().getText() !== 'jsonResponse') continue;
14
15      const callArgs = call.getArguments();
16
17      if (callArgs.length === 2) {
18        call.addArgument(headers);
19        continue;
20      }
21
22      const third = callArgs[2];
23      if (third !== undefined && third.getText().includes(HEADER)) continue;
24
25      const line = call.getStartLineNumber();
26      out.warn(`Aviso: ${relPath(sourceFile)}:${line}: jsonResponse ya tiene cabeceras; añade "${HEADER}" a mano.`);
27    }
28  };
29
30  export default codemod;
```

Línea a línea (solo lo nuevo):

- **8.** `args` son los `--arg` de la terminal, siempre como texto. `?? '*'` pone el valor por defecto si no se
  pasó ninguno.
- **9.** Ese valor va a acabar *dentro de código*, entre comillas simples. Se escapan la barra invertida y la
  comilla para que un valor raro no pueda cerrar la cadena antes de tiempo. Regla general: lo que venga de fuera
  nunca se pega tal cual en el código que generas.
- **10.** El código del tercer argumento, como texto. ts-morph acepta texto en casi todos los métodos que añaden
  cosas.
- **12–13.** Igual que en el ejemplo 1: todas las llamadas, y de ellas las que son a `jsonResponse`.
- **15.** `getArguments()` devuelve los nodos de los argumentos, en orden.
- **17–20.** El caso normal: dos argumentos. `addArgument` añade uno al final y pone la coma.
- **22–23.** **Idempotencia.** En la segunda pasada todas las llamadas tienen ya tres argumentos. Si el tercero
  contiene nuestra cabecera, es obra nuestra (o está bien hecho a mano): no se toca.
- **25–26.** El caso que queda: alguien ya pasó cabeceras y no son las nuestras. Mezclar dos objetos a ciegas es
  jugársela, así que el codemod **avisa con archivo y línea** y sigue. Dejar a una persona el 2 % difícil es una
  decisión de diseño perfectamente válida.

**Ejecución**

```
$ yarn boiled mod run --script codemods/add-cors-headers.ts --filter "account-get" --root ../boiled-demo
~ modificar lambdas/account-get/index.ts
--- a/lambdas/account-get/index.ts
+++ b/lambdas/account-get/index.ts
@@ -3,5 +3,5 @@
 
 // Lambda "account-get": el handler ya viene envuelto con withLogging.
 export const handler = withLogging(async (event: APIGatewayProxyEvent): Promise<APIGatewayProxyResult> => {
-  return jsonResponse(200, { lambda: 'account-get', resource: event.resource });
+  return jsonResponse(200, { lambda: 'account-get', resource: event.resource }, { 'access-control-allow-origin': '*' });
 });

Simulación (dry-run): 1 modificado. No se escribió nada.
```

Con otro origen:

```
$ yarn boiled mod run --script codemods/add-cors-headers.ts --arg "https://admin.example.com" --filter "account-get" --root ../boiled-demo
…
+  return jsonResponse(200, { lambda: 'account-get', resource: event.resource }, { 'access-control-allow-origin': 'https://admin.example.com' });
```

Con `--write` sobre todo el demo: `Hecho: 150 modificados.` La segunda pasada, incluso pidiendo otro origen con
`--arg`, no cambia nada: `Sin cambios: todo estaba ya al día.` (Si de verdad quisieras *cambiar* el origen ya
puesto, eso sería otro codemod, o un `mod replace-text`.)

## Ejemplo 3: cambiar la firma del handler (`add-context-param`)

**Objetivo:** que cada handler reciba el segundo parámetro que le pasa AWS (`context`) y registre el
identificador de la petición nada más empezar. Pasar de esto:

```ts
export const handler = withLogging(async (event: APIGatewayProxyEvent): Promise<APIGatewayProxyResult> => {
  return jsonResponse(200, { … });
});
```

a esto:

```ts
export const handler = withLogging(async (event: APIGatewayProxyEvent, context?: Context): Promise<APIGatewayProxyResult> => {
  console.info('requestId', context?.awsRequestId);
  return jsonResponse(200, { … });
});
```

Son tres cambios coordinados en cada archivo (un parámetro, una sentencia y un import), y el handler puede estar
escrito de varias formas. Novedades: localizar una función sea cual sea su forma, modificar su firma y su
cuerpo, usar las ayudas de imports y **fallar bien** cuando un archivo no encaja. Archivo completo:
[`codemods/add-context-param.ts`](../codemods/add-context-param.ts).

```ts
 1  import type { Codemod } from '@boiled/cli';
 2  import type { ArrowFunction, FunctionDeclaration, FunctionExpression, Node as TsNode } from 'ts-morph';
 3
 4  type HandlerFunction = ArrowFunction | FunctionExpression | FunctionDeclaration;
 5
 6  const codemod: Codemod = ({ sourceFile, workspace, imports, tsMorph }) => {
 7    const { Node } = tsMorph;
 8    const handlerName = workspace.config.handlerExport;
 9
10    const unwrap = (node: TsNode | undefined): HandlerFunction | undefined => {
11      if (node === undefined) return undefined;
12      if (Node.isArrowFunction(node) || Node.isFunctionExpression(node)) return node;
13      if (Node.isCallExpression(node)) return unwrap(node.getArguments()[0]);
14      return undefined;
15    };
16
17    const declaration = sourceFile.getVariableDeclaration(handlerName);
18    const fn = sourceFile.getFunction(handlerName) ?? unwrap(declaration?.getInitializer());
19    if (fn === undefined) {
20      throw new Error(`no encuentro la función de "${handlerName}"`);
21    }
22
23    const parameters = fn.getParameters();
24    if (parameters.length >= 2) return;
25
26    if (parameters.length === 0) {
27      throw new Error('el handler no recibe el evento; añade los parámetros a mano');
28    }
29    if (declaration?.getTypeNode() !== undefined) {
30      throw new Error('el handler tiene un tipo anotado (const handler: Tipo = …); cambia ese tipo a mano');
31    }
32    const body = fn.getBody();
33    if (body === undefined || !Node.isBlock(body)) {
34      throw new Error('el handler no tiene un cuerpo entre llaves');
35    }
36
37    fn.addParameter({ name: 'context', type: 'Context', hasQuestionToken: true });
38    body.insertStatements(0, `console.info('requestId', context?.awsRequestId);`);
39
40    imports.ensureNamedImport(sourceFile, 'aws-lambda', { name: 'Context', alias: undefined }, true);
41  };
42
43  export default codemod;
```

Línea a línea:

- **2.** Más `import type`, ahora de ts-morph: son los tipos de los nodos, para anotar la función auxiliar.
  `Node as TsNode` le cambia el nombre al importarlo, porque en la línea 7 hay otro `Node`.
- **4.** Las tres formas de escribir una función en TypeScript: flecha (`() => {}`), expresión
  (`function () {}`) y declaración (`function handler() {}`). ts-morph las trata con los mismos métodos.
- **7.** `tsMorph.Node` trae las preguntas `Node.isXxx(nodo)`: «¿este nodo es una función flecha?». Además de
  responder, le dicen a TypeScript de qué tipo es el nodo dentro del `if`.
- **8.** El nombre del export sale de la configuración. Si un monorepo exporta `main` en vez de `handler`, el
  codemod sirve sin tocarlo.
- **10–15.** `unwrap` quita envoltorios. Es **recursiva** (se llama a sí misma): si el nodo es una función, ya
  está; si es una llamada como `withLogging(x)`, mira dentro de su primer argumento; y si ese es otra llamada,
  otra vez. Así da igual que el handler tenga cero, uno o tres envoltorios.
- **17.** `getVariableDeclaration('handler')` busca `const handler = …` en el archivo. Devuelve `undefined` si no
  existe.
- **18.** Las dos formas posibles: `getFunction` encuentra `function handler(…)`; si no hay (`??`), se desenvuelve
  el valor inicial de la constante. `declaration?.` evita el error si tampoco había constante.
- **19–21.** Ninguna de las dos: se lanza un error. Ahora se ve qué pasa con él.
- **23–24.** **Idempotencia, lo primero.** Si ya hay dos parámetros, el archivo está hecho y se sale sin tocar
  nada. Va antes que las demás comprobaciones para que un archivo ya arreglado nunca dé error.
- **26–35.** Los casos que el codemod no sabe resolver, cada uno con un mensaje que dice qué hacer. El del
  centro: en `const handler: Handler = async (event) => …`, la firma la manda el tipo `Handler`, y cambiarlo es
  otra operación.
- **37.** `addParameter` recibe una descripción del parámetro, no texto: nombre, tipo y `hasQuestionToken` (el
  `?` que lo hace opcional). Es opcional a propósito: las pruebas llaman `handler(event)` con un solo argumento y
  tienen que seguir compilando.
- **38.** `insertStatements(0, …)` inserta una sentencia en la posición 0 del cuerpo, es decir, la primera.
- **40.** `ensureNamedImport` añade `Context` al import de `aws-lambda` que ya exista, o crea uno; no duplica. El
  último `true` significa `import type`. **Va al final** porque insertar un import reescribe el principio del
  archivo e invalida los nodos que tenías guardados en variables (`fn`, `body`): usarlos después daría error.

**Qué pasa cuando tu función lanza un error**

```
$ yarn boiled mod run --script codemods/add-context-param.ts --filter "account-archive" --filter "account-get" --filter "account-delete" --root ../boiled-demo
Error en lambdas/account-delete/index.ts: el handler tiene un tipo anotado (const handler: Tipo = …); cambia ese tipo a mano
El codemod falló en 1 archivo de 3; esos no se tocan.
~ modificar lambdas/account-archive/index.ts
--- a/lambdas/account-archive/index.ts
+++ b/lambdas/account-archive/index.ts
@@ -1,7 +1,8 @@
-import type { APIGatewayProxyEvent, APIGatewayProxyResult } from 'aws-lambda';
+import type { APIGatewayProxyEvent, APIGatewayProxyResult, Context } from 'aws-lambda';
 import { jsonResponse } from '@boiled/shared';
 
 // Lambda "account-archive": constante con función flecha.
-export const handler = async (event: APIGatewayProxyEvent): Promise<APIGatewayProxyResult> => {
+export const handler = async (event: APIGatewayProxyEvent, context?: Context): Promise<APIGatewayProxyResult> => {
+  console.info('requestId', context?.awsRequestId);
   return jsonResponse(200, { lambda: 'account-archive', path: event.path });
 };
…
Simulación (dry-run): 2 modificados. No se escribió nada.
```

Boiled recoge el error, deja ese archivo **exactamente como estaba** (aunque tu función lo hubiera modificado a
medias), sigue con los demás y termina con código de salida 1, para que un script que lo llame se entere. Sobre
todo el demo:

```
$ yarn boiled mod run --script codemods/add-context-param.ts --root ../boiled-demo --write --summary
Error en lambdas/account-delete/index.ts: el handler tiene un tipo anotado (const handler: Tipo = …); cambia ese tipo a mano
Error en lambdas/cart-create/index.ts: el handler tiene un tipo anotado (const handler: Tipo = …); cambia ese tipo a mano
…
El codemod falló en 25 archivos de 150; esos no se tocan.
…
Hecho: 125 modificados.
```

125 automáticos y 25 a mano, con la lista exacta de cuáles son. En la segunda pasada los 125 ya no cambian y los
25 siguen avisando hasta que los arregles (o hasta que amplíes el codemod para ese caso).

**Comprobación final.** Con los tres codemods aplicados sobre el demo (150 archivos cambiados), el comprobador de
tipos no da errores y las pruebas pasan:

```
 Test Files  160 passed (160)
      Tests  235 passed (235)
```

## Réplicas: el script que escribe `mod replicate`

Antes de escribir un codemod, prueba el camino corto: haz el cambio a mano en un archivo y ejecuta
[`mod replicate`](../README.md#mod-replicate). Boiled escribe por ti un script en `codemods/`. Ese script se
llama **réplica**, y no se parece a los codemods de esta guía: no es una función, es un **objeto de datos** que
dice qué se busca y qué se pone. Lo ejecuta el mismo `mod run`, que distingue los dos tipos solo.

| | Codemod (`new codemod`) | Réplica (`mod replicate`) |
| --- | --- | --- |
| Qué es | Una función que recorre el árbol del código | Datos: pasos de buscar y poner |
| Quién lo escribe | Tú | Boiled, a partir de tu cambio a mano |
| Sobre qué archivos actúa | `--target` | Los que dice su campo `targets` |
| Hasta dónde llega | Donde llegue tu código | Los archivos que se parecen al ejemplo |
| `--target` y `--arg` | Sí | No: se ignoran con un aviso. Para acotar, `--filter` |

### Leer una réplica

Esta es la del [paso 7 del recorrido](../README.md#7-haz-el-cambio-a-mano-en-una-y-replícalo), tal como la
escribió Boiled. Está en [`codemods/add-request-id.ts`](../codemods/add-request-id.ts):

```ts
import type { Replica } from '@boiled/cli';

// Réplica "add-request-id": cambio aprendido de lambdas/account-delete/index.ts (comparado con HEAD).
// Generado con: yarn boiled mod replicate --from lambdas/account-delete/index.ts --name add-request-id
// Cambio: ef5a051ad91e (identifica la edición a mano de la que se aprendió; no lo toques)
// Huella: 40a862d9b6e3 (delata si alguien edita este archivo: "mod replicate" no pisa un script retocado, ni uno de otro cambio, sin --replace-script)
//
// Probar:  yarn boiled mod run --script codemods/add-request-id.ts
// Aplicar: yarn boiled mod run --script codemods/add-request-id.ts --write
// (desde la raíz del monorepo; desde otra carpeta, añade --root <ruta-del-monorepo>. Para acotar: --filter "<glob>")
//
// Cómo se lee:
//  …
const replica: Replica = {
  kind: 'replica',
  files: [
    {
      // Archivo que editaste a mano (nunca es destino).
      example: 'lambdas/account-delete/index.ts',
      // Dónde se repite. {name} es el segmento que da nombre a cada destino; "*" es cualquier otro.
      targets: 'lambdas/{name}/index.ts',
      // Sangría del ejemplo: sirve para recolocar las líneas nuevas en archivos con otra sangría.
      indent: '  ',
      steps: [
        // Paso 1: importar «randomUUID» de "node:crypto" (con el árbol de TypeScript: no lo duplica si ya está).
        {
          kind: 'import',
          module: 'node:crypto',
          named: ['randomUUID'],
        },
        // Paso 2: insertar líneas al principio de «handler» (por estructura: da igual el texto de alrededor).
        {
          kind: 'insert',
          // Dónde: la función, interfaz o describe con este nombre.
          in: 'handler',
          at: 'start',
          // Se inserta:
          put: [
            'const requestId = randomUUID();',
            "console.info('{{name-kebab}}: inicio', requestId, event.path);",
          ],
          // Nombres que usan las líneas nuevas: si alguno no existe en ese punto de un destino, no aplica.
          needs: ['randomUUID', 'event'],
        },
      ],
    },
  ],
};

export default replica;
```

De arriba abajo:

- **`targets`** es el patrón de archivos destino. `{name}` es el trozo de la ruta que da nombre a cada uno
  (`account-get`, `order-list`…); `*` es cualquier otro trozo. Para actuar sobre menos archivos, lo más simple
  es `--filter "order-*"` al ejecutar: no toques `targets` para eso. Si aun así lo estrechas a mano, recuerda
  que `{name}` es exactamente lo que se usa como nombre: con `'lambdas/order-{name}/index.ts'`, el nombre de
  `order-list` sería `list`, y un `{{name-kebab}}` del cambio valdría `list`, no `order-list`.
  El patrón es relativo a la raíz del monorepo y no puede salir de ella: con `..` o una ruta absoluta, el
  script se rechaza al cargarlo.
- **`{{name-kebab}}`** es un marcador: en cada destino vale su nombre. Hay cinco, uno por forma de escribirlo:

  | Marcador | En `order-list` vale |
  | --- | --- |
  | `{{name-kebab}}` | `order-list` |
  | `{{nameCamel}}` | `orderList` |
  | `{{NamePascal}}` | `OrderList` |
  | `{{name_snake}}` | `order_list` |
  | `{{NAME_CONST}}` | `ORDER_LIST` |

- **`steps`** son los pasos, en orden. En un archivo es todo o nada: si un paso no encaja, no se aplica ninguno.

Hay cinco tipos de paso (`kind`):

| `kind` | Qué hace | Campos |
| --- | --- | --- |
| `import` | Añade un import, o nombres a uno que ya existe. Con `remove: true`, lo quita si ya no se usa. | `module`, `named`, `default`, `typeOnly`, `remove` |
| `insert` con `at` | Inserta líneas en una posición de una función, interfaz o `describe`. | `put`, `in`, `at`, `needs` |
| `insert` con anclas | Inserta líneas entre dos líneas vecinas. | `put`, `before`, `after`, `atStart`, `atEnd` |
| `replace` | Cambia un bloque de líneas por otro. | `find`, `put`, `before`, `after` |
| `delete` | Borra un bloque de líneas. | `find`, `before`, `after`, `optional` |

Los dos primeros trabajan **por estructura**: usan el árbol del código, así que funcionan aunque el archivo
esté escrito de otra forma. Los tres últimos trabajan **por texto**: buscan líneas iguales a las del ejemplo.

Posiciones de `at`:

| `at` | Dónde |
| --- | --- |
| `'start'` | Primera línea del cuerpo de `in` |
| `'end'` | Última línea del cuerpo de `in` (o del archivo, sin `in`) |
| `'before-return'` | Justo antes del `return` final de `in` |
| `'after-imports'` | Detrás del último import del archivo (sin `in`) |

`in` es el nombre de una función, de una constante que guarda una función (también envuelta:
`withLogging(async () => {…})`), de una interfaz o de un tipo. `'describe'` es el `describe` del archivo si
solo hay uno; `'describe:título'` elige uno por su título.

Si `at` es una lista (`at: ['start', 'before-return']`), en el ejemplo esas posiciones eran el mismo sitio y
Boiled no supo cuál querías: solo se aplica donde coinciden. Deja una sola.

`needs` son los nombres que usan las líneas nuevas. Si en un destino alguno no existe en ese punto (una
variable que el ejemplo tenía y ese archivo no), el destino no se toca en vez de quedar sin compilar.

Lo contrario también se vigila, y no hace falta escribirlo en el script: Boiled lee los nombres que las líneas
de `put` **declaran** (`const requestId = …`, una función, un miembro de una interfaz) y, si el destino ya
declara ese nombre en el mismo ámbito, no lo toca. El motivo sale en la lista:
`las líneas nuevas declaran «id», que aquí ya existe en «handler»`. Dos `const id` en la misma función no
compilan (TS2451), y eso es peor que un «no aplica». Se calcula con las líneas tal como quedarán en cada
destino, así que sigue valiendo si retocas `put`.

### Cómo se comparan las líneas

- No cuentan la sangría, los espacios repetidos, las líneas en blanco ni el fin de línea (LF o CRLF).
- Sí cuenta todo lo demás, incluidas las comillas: `'a'` y `"a"` son líneas distintas.
- `before` y `after` son anclas: las líneas de justo encima y justo debajo. No cambian; sirven para encontrar
  el sitio y para no confundirlo con otro parecido.
- Si el bloque de `find` aparece dos veces y las anclas no lo distinguen, el destino no se toca
  («ancla ambigua»). Si no aparece, tampoco («ancla no encontrada»).
- Si el bloque aparece dos veces y las anclas eligen una, solo cambia esa. En la siguiente pasada, la otra
  **no** se toca: el cambio ya está hecho junto a sus anclas, así que el archivo cuenta como «ya aplicado».
  Una copia del bloque en otra función (un `legacyHandler`) se queda como estaba, pases el script las veces
  que lo pases.
- Un bloque sin letras ni números (`};`, `});`) no se reconoce por sí mismo: solo junto a sus anclas, tanto
  para cambiarlo como para darlo por hecho.
- Las líneas de `put` se escriben con la sangría del destino (tabuladores si usa tabuladores).

### Retocar una réplica para que llegue más lejos

Un paso de texto solo llega a los archivos que tienen las mismas líneas. Ejemplo real: en
`lambdas/account-archive/index.ts` se añadió una cabecera a la respuesta.

```diff
-  return jsonResponse(200, { lambda: 'account-archive', path: event.path });
+  return jsonResponse(200, { lambda: 'account-archive', path: event.path }, { 'cache-control': 'no-store' });
```

```
$ yarn boiled mod replicate --from lambdas/account-archive/index.ts --name no-store --summary
…
Resultado en 149 destinos: 24 se aplicarían, 0 ya aplicados, 125 no aplican.

No aplican (no se tocan; revísalos a mano):
  125 × ancla no encontrada: no está la línea «return jsonResponse(200, { lambda: '<nombre>', path: event.path });»
      lambdas/account-create/index.ts, lambdas/account-delete/index.ts, lambdas/account-export/index.ts, lambdas/account-get/index.ts, lambdas/account-import/index.ts, lambdas/account-search/index.ts, lambdas/account-update/index.ts, lambdas/account-validate/index.ts… y 117 más
  Lista cortada a 8 archivos por motivo. Para verla entera, uno por línea: repite con --list-skipped.
…
```

(Con `--list-skipped` salen los 125, uno por línea; vale igual en `mod run`.)

Solo 24 lambdas devuelven exactamente `{ lambda, path }`. El paso que escribió Boiled:

```ts
        // Paso 1: cambiar un bloque.
        {
          kind: 'replace',
          // Ancla: líneas de justo encima (no cambian).
          before: [
            '// Lambda "{{name-kebab}}": constante con función flecha.',
            'export const handler = async (event: APIGatewayProxyEvent): Promise<APIGatewayProxyResult> => {',
          ],
          // Se busca:
          find: [
            "  return jsonResponse(200, { lambda: '{{name-kebab}}', path: event.path });",
          ],
          // Se pone en su lugar:
          put: [
            "  return jsonResponse(200, { lambda: '{{name-kebab}}', path: event.path }, { 'cache-control': 'no-store' });",
          ],
          // Ancla: líneas de justo debajo (no cambian).
          after: [
            '};',
          ],
          // El ancla de abajo llega al final del archivo.
          atEnd: true,
        },
```

Lo que de verdad importa del cambio es «añade un tercer argumento a `jsonResponse`», sea cual sea el resto.
Eso se dice con un **comodín**: `{{1}}` en `find` significa «aquí puede ir cualquier cosa», y en `put` repite lo
que casó. Abre `codemods/no-store.ts`, quita las anclas (ya no hacen falta: cada handler tiene un solo
`return jsonResponse`) y deja el paso así:

```ts
        // Paso 1: cambiar un bloque.
        {
          kind: 'replace',
          // Se busca:
          find: [
            "  return jsonResponse({{1}});",
          ],
          // Se pone en su lugar:
          put: [
            "  return jsonResponse({{1}}, { 'cache-control': 'no-store' });",
          ],
        },
```

Ejecuta el script retocado. Primero una lambda de otro estilo, para leer el diff:

```
$ yarn boiled mod run --script codemods/no-store.ts --filter "account-validate"
Patrón lambdas/*/index.ts: 149 archivos sin contar el ejemplo; 1 tras --filter.

~ modificar lambdas/account-validate/index.ts
--- a/lambdas/account-validate/index.ts
+++ b/lambdas/account-validate/index.ts
@@ -4,5 +4,5 @@
 // Lambda "account-validate": declaración de función clásica.
 export async function handler(event: APIGatewayProxyEvent): Promise<APIGatewayProxyResult> {
   const id = event.pathParameters?.id ?? 'sin-id';
-  return jsonResponse(200, { lambda: 'account-validate', id });
+  return jsonResponse(200, { lambda: 'account-validate', id }, { 'cache-control': 'no-store' });
 }

Simulación (dry-run): 1 modificado. No se escribió nada.
…
$ yarn boiled mod run --script codemods/no-store.ts --write --summary
…
Hecho: 149 modificados.

Resultado en 149 destinos: 149 aplicados, 0 ya aplicados, 0 no aplican.
$ yarn boiled mod run --script codemods/no-store.ts --write --summary
…
Sin cambios: todo estaba ya al día.

Resultado en 149 destinos: 0 aplicados, 149 ya aplicados, 0 no aplican.
```

De 24 a 149, con las pruebas del demo en verde (`160 passed`, `235 passed`). Reglas de los comodines:

- Se escriben `{{1}}`, `{{2}}`… El mismo número debe valer lo mismo en todos los sitios donde aparece.
- Un comodín no cruza líneas: casa texto dentro de una sola.
- Con comodines el paso es menos estricto. Si en un archivo casa en dos sitios, sigue sin tocarse (ancla
  ambigua): devuelve alguna línea a `before` o `after` para distinguirlos.
- Un script retocado ya no se regenera solo. Si repites `mod replicate` con el mismo `--name`, Boiled se niega a
  pisarlo (lo sabe por la línea `Huella`), salvo con `--replace-script`. Tampoco pisa un script sin retocar
  que guarda **otro** cambio (línea `Cambio`): dos ediciones distintas del mismo ejemplo no comparten script
  por accidente. `--force` no sirve para esto: es para sobrescribir destinos al replicar un archivo nuevo.
- La pista «Para aplicar» del final repite el `--filter` y el `--root` con los que ejecutaste: si la copias,
  aplica lo mismo que acabas de ver en el dry-run. Las líneas `Probar` y `Aplicar` de la cabecera del script no
  llevan `--root` (el script se versiona y esa ruta es de tu máquina): valen desde la raíz del monorepo; desde
  otra carpeta, añade `--root`.
- `mod run` con una réplica termina con código 0 si algún destino recibe el cambio o ya lo tenía, y con 1 si
  no aplica en ninguno («Sin cambios: ningún destino recibiría el cambio.»).

Otros retoques útiles:

| Quiero… | Cambio en el script |
| --- | --- |
| Que un borrado no frene el resto si el bloque no está | `optional: true` en el paso `delete` |
| Elegir la posición de una inserción ambigua | Dejar un solo valor en `at` |
| Insertar aunque falte un nombre de `needs` | Quitar ese nombre de `needs` (bajo tu responsabilidad) |
| Tratar cada archivo por separado con varios `--from` | `together: false` |
| Menos destinos | Estrechar `targets`, o `--filter` al ejecutar |
| Usar el script en otro monorepo o rama, donde el ejemplo no tiene el cambio | `mod run … --include-example` (sin él, `mod run` avisa de que el ejemplo se queda sin el cambio) |
| Otro texto en las líneas nuevas | Editar `put` |

### Réplicas de JSON

Un `.json` no se trata como texto, sino clave a clave. Esta salió de añadir un script `lint`, cambiar el
script `test` y añadir `engines` en el `package.json` de una lambda:

```ts
      example: 'lambdas/account-archive/package.json',
      targets: 'lambdas/{name}/package.json',
      // Archivo JSON: se cambia clave a clave (no se pega texto).
      json: [
        // Añade "scripts.lint". Si un destino ya la tiene con otro valor, no se toca (quita "isNew" para imponerla).
        {
          op: 'set',
          path: ['scripts', 'lint'],
          value: 'eslint lambdas/{{name-kebab}}',
          isNew: true,
          afterKey: 'typecheck',
        },
        // Cambia "scripts.test", solo donde vale lo mismo que en el ejemplo ("was"; quítalo para imponer el valor).
        {
          op: 'set',
          path: ['scripts', 'test'],
          value: 'vitest run --root ../.. lambdas/{{name-kebab}}/ --passWithNoTests',
          was: 'vitest run --root ../.. lambdas/{{name-kebab}}/',
        },
        // Añade "engines". Si un destino ya la tiene con otro valor, no se toca (quita "isNew" para imponerla).
        { op: 'set', path: ['engines'], value: { node: '>=22' }, isNew: true, afterKey: 'devDependencies' },
      ],
```

| `op` | Qué hace | Cuándo no aplica |
| --- | --- | --- |
| `set` con `isNew` | Añade la clave, detrás de `afterKey` si existe | La clave ya existe con otro valor |
| `set` con `was` | Cambia el valor | El destino tiene un valor distinto de `was` |
| `set` sin ninguno de los dos | Impone el valor | Nunca |
| `delete` | Borra la clave | Con `was`: si el destino tiene otro valor |
| `add-item` / `remove-item` | Añade o quita un elemento de una lista | La clave no es una lista |

`was` es lo que protege a un destino que alguien ya personalizó: si su `scripts.test` no es el de serie, no se
le cambia y sale en «no aplica» con los dos valores. El archivo conserva su sangría y el orden de sus claves.

### Réplicas que crean un archivo

Si el archivo de `--from` es nuevo (no está en git), la réplica lo crea en cada carpeta hermana:

```ts
      example: 'lambdas/account-archive/README.md',
      targets: 'lambdas/{name}/README.md',
      // Archivo nuevo: se crea con estas líneas en cada directorio que casa con "targets".
      create: [
        '# {{name-kebab}}',
        '',
        'Lambda `{{nameCamel}}`. Pruebas: `yarn vitest run lambdas/{{name-kebab}}/`.',
        '',
      ],
```

Donde el archivo ya existe con otro contenido, no se pisa («no aplica»), salvo con `--force`. `--force` solo
habla de esos destinos; para sustituir el script está `--replace-script`.

### Cuándo dejar la réplica y escribir un codemod

Una réplica compara líneas; no entiende el código. Pasa a un codemod de los de esta guía cuando:

- el cambio depende de algo que hay que **calcular** en cada archivo (el número de argumentos, el tipo de una
  variable, si ya hay un `try`);
- cada archivo escribe la zona afectada de una forma distinta y ningún comodín la abarca;
- quieres que el cambio valga también para código que todavía no existe.

## Reglas para que un codemod sea de fiar

1. **Idempotente.** Antes de cambiar, comprueba si ya está cambiado. La prueba: dos pasadas con `--write`, y la
   segunda dice «Sin cambios».
2. **Preciso antes que completo.** Es mejor cubrir el 90 % de los archivos sin un solo error y avisar del resto,
   que cubrir el 100 % adivinando. `out.warn` para lo dudoso, `throw new Error(…)` para lo que no sabes hacer.
3. **Mensajes con archivo y con instrucción.** «`lambdas/x/index.ts:12`: añade la cabecera a mano» se puede
   resolver; «formato no soportado», no.
4. **Lo que viene de fuera no se pega en el código.** Escapa los `--arg` antes de meterlos en el texto que
   generas (ejemplo 2, línea 9).
5. **Los imports, al final.** Y en general: después de insertar o reemplazar texto, vuelve a pedir los nodos en
   vez de reutilizar variables antiguas.
6. **Nunca guardes tú.** Nada de `sourceFile.save()` ni `fs.writeFile`: te saltarías el dry-run.
7. **Solo `import type`.** Lo que necesites en ejecución viene en los argumentos.
8. **Prueba pequeño.** `--filter` con dos o tres archivos que representen formas distintas del código, y solo
   después todo el monorepo con `--summary`.
9. **Termina con las pruebas del monorepo.** Un diff bonito no demuestra que compile:
   `yarn typecheck` y `scripts/test-changed.sh`.

## Chuleta de ts-morph

Lo que más se usa. Todo parte de `sourceFile`; la referencia completa está en [ts-morph.com](https://ts-morph.com).

**Encontrar**

| Quiero… | Método |
| --- | --- |
| Una función declarada | `sourceFile.getFunction('nombre')` |
| Una constante | `sourceFile.getVariableDeclaration('nombre')` |
| La sentencia `export const x = …` entera | `sourceFile.getVariableStatement('nombre')` |
| Todos los nodos de un tipo, a cualquier profundidad | `sourceFile.getDescendantsOfKind(SyntaxKind.CallExpression)` |
| Los imports | `sourceFile.getImportDeclarations()` |
| El valor inicial de una constante | `declaration.getInitializer()` |

**Preguntar**

| Quiero… | Método |
| --- | --- |
| El código de un nodo, tal cual | `node.getText()` |
| Su número de línea | `node.getStartLineNumber()` |
| Saber de qué tipo es | `Node.isArrowFunction(node)`, `Node.isCallExpression(node)`, `Node.isBlock(node)`… |
| Lo que se llama y con qué | `call.getExpression()`, `call.getArguments()` |
| Parámetros y cuerpo de una función | `fn.getParameters()`, `fn.getBody()` |
| El tipo anotado de una constante | `declaration.getTypeNode()` |
| Si ya tiene JSDoc | `node.getJsDocs().length > 0` |

**Cambiar**

| Quiero… | Método |
| --- | --- |
| Sustituir un nodo por código | `node.replaceWithText('…')` |
| Añadir un argumento a una llamada | `call.addArgument('…')` |
| Añadir un parámetro | `fn.addParameter({ name, type, hasQuestionToken })` |
| Insertar una sentencia al principio de un cuerpo | `body.insertStatements(0, '…')` |
| Añadir un comentario JSDoc | `node.addJsDoc({ description: '…' })` |
| Garantizar un import | `imports.ensureNamedImport(sourceFile, 'módulo', { name: 'X', alias: undefined })` |

Todos estos métodos aparecen en los tres ejemplos de esta guía o en el esqueleto que genera `new codemod`.
