# Contrato para implementar comandos de Boiled

Guía breve para quien sustituye un stub de `src/commands/` por código real.
Todos los ejemplos de esta guía existen, compilan y se prueban en
`src/testing/examples.ts` y `src/testing/examples.test.ts`.

## 1. Reglas del juego

1. **Tu archivo es tu stub** (p. ej. `src/commands/mod/wrap-handler.ts`) y su prueba al lado
   (`wrap-handler.test.ts`). Puedes crear archivos auxiliares junto a él.
2. **No se toca**: `package.json`, `yarn.lock`, `src/core/**`, `src/commands/index.ts`, `src/app.ts`,
   `src/cli.ts`, `src/testing/**` ni la configuración de la raíz. El registro ya conoce tu comando.
3. **El nombre del comando es definitivo** (`commands/index.test.ts` vigila los nombres y que `usage`
   empiece por el nombre). Las opciones se pueden AMPLIAR (nunca quitar ni renombrar) si se actualizan
   `usage`, la ayuda y las pruebas. Un posicional que admite varios valores se declara con
   `variadic: true` (solo el último) y se lee con `ctx.args.rest(i)`: `new lambda a b c`.
4. **Nunca** uses `process.cwd()`, `console.log`, `process.exit` ni `fs.writeFile` en un comando.
   Usa `ctx.cwd`, `ctx.out`, `return <código>` / `throw new UserError(...)` y el plan de cambios.
5. **Todo lo que escribe pasa por `ChangePlan`** y termina con `return ctx.finish(plan)`
   (o `ctx.finish(plan, { extra })` para sumar un informe propio al JSON de `--json`).
   Así obtienes gratis: dry-run por defecto, diff unificado, `--write`, `--force`, `--summary`,
   `--json`, conservación de LF/CRLF y la garantía de no salir de la raíz.
6. **Idempotencia**: ejecutar el comando dos veces con `--write` no cambia nada la segunda vez.
   El plan ignora los cambios que dejan el archivo igual, pero la transformación es cosa tuya
   (no añadas un import que ya existe, no envuelvas un handler ya envuelto…).
7. **Mensajes en español**, cortos y con tildes. Rutas siempre relativas a la raíz y con `/`.
8. Imports relativos **con extensión `.ts`**; `import type` para tipos; nada de `enum`,
   `namespace` ni propiedades de constructor (`erasableSyntaxOnly`). Sin `any`.

## 2. Anatomía de un comando

Cada módulo exporta `commands`, una lista de `defineCommand({...})`:

```ts
import { assertKebabName, defineCommand, lambdaTemplate, readRootVersions } from '../core/index.ts';

export const exampleScaffold = defineCommand({
  name: 'example scaffold',
  summary: 'Ejemplo: crea una lambda.',
  usage: 'example scaffold <nombre>',
  positionals: [{ name: 'nombre', description: 'Nombre en kebab-case.' }],
  writes: true,
  run(ctx) {
    const name = ctx.args.positional(0);
    assertKebabName(name, 'lambda'); // Valida ANTES de tocar nada.

    const ws = ctx.workspace();
    const plan = ctx.plan();
    for (const file of lambdaTemplate(ws.config, name, readRootVersions(ws.root))) {
      plan.create(file.path, file.content); // Nunca sobrescribe sin --force.
    }
    return ctx.finish(plan); // Dry-run o escritura, según --write.
  },
});

export const commands = [exampleScaffold];
```

`run` puede ser `async`. Devuelve el código de salida (`void` = 0).

### El contexto (`ctx: CommandContext`)

| Miembro | Para qué |
| --- | --- |
| `ctx.args` | Opciones y posicionales propios: `positional(0)`, `optionalPositional(0)`, `rest(0)`, `string('x')`, `requireString('x')`, `flag('x')`, `list('x')`, `csv('x')`, `integer('x')`, `has('x')`, `given('x')` (la escribió el usuario; un valor por defecto no cuenta). |
| `ctx.common` | Opciones transversales ya parseadas: `root`, `filter` (lista), `write`, `force`, `summary`, `json`. |
| `ctx.out` | `print(texto)` para personas (se calla con `--json`), `data(valor)` para `--json` (solo entonces), `warn`/`error` a stderr. Llama a `print` y `data` sin preguntar el modo. En el proceso real escribe con `pipeWriter` (`core/output.ts`): si el lector cierra la tubería (`boiled … \| head`), deja de escribir sin reventar y el comando sigue hasta el final (con `--write`, escribe igual). |
| `ctx.cwd` | Directorio desde el que se lanzó el comando. |
| `ctx.workspace()` | `{ root, config, abs(...), rel(...) }`. Busca `lerna.json` hacia arriba (o usa `--root`). Lanza `UserError` si no hay raíz. |
| `ctx.plan(root?)` | `ChangePlan` nuevo con `--force` ya aplicado. Por defecto sobre la raíz del monorepo. |
| `ctx.finish(plan, { extra, emptyMessage }?)` | Imprime el dry-run o aplica. Devuelve el código de salida. Con conflictos lanza `UserError` sin escribir nada. `extra` añade campos al JSON de `--json`. `emptyMessage` sustituye a «Sin cambios: todo estaba ya al día.» cuando esa frase no sería verdad (p. ej. hay destinos que no aplican). |

Las obligatorias (`required: true`), los `choices` y el número de posicionales ya se validan
antes de llamar a `run`.

## 3. Qué función de core usar

Todo se importa de `../core/index.ts` (o `../../core/index.ts`), salvo ts-morph.

| Necesito… | Uso |
| --- | --- |
| Fallar con un mensaje claro | `throw new UserError(msg, { hint })` (código 1) · `UsageError` (código 2) |
| Validar nombres | `assertKebabName` (lambdas, webs, codemods) · `assertPascalName` (componentes) · `assertCamelName` (funciones) · `assertIdentifier` · `assertSafeName` |
| Convertir nombres | `toKebabCase` · `toCamelCase` · `toPascalCase` · `splitWords` |
| Listar lo que hay | `discoverLambdas` · `discoverWebs` · `discoverPackages` · `discoverComponents` · `discoverUnits` (todas aceptan `{ filter }`) |
| Saber de qué lambda/web/paquete es un archivo | `unitOf(ws, ruta)` → `lambdas/user-create` |
| Encontrar un paquete/lambda/web por nombre o ruta | `findUnit(ws, ref, ['package', 'lambda'])` |
| Los archivos objetivo de un `mod`/`find` | `targetsFromContext(ctx, 'handlers')` (lee `--target` y `--filter`) o `resolveTargets(ws, kind, { filter })` |
| Otros archivos por glob | `globFiles(ws, ['**/*.json'], { filter: ctx.common.filter })` |
| Aplicar `--filter` a mano | `createFilter(ctx.common.filter)(rutaRelativa)` |
| Plantillas | `lambdaTemplate` (mínima) · `webTemplate` (con barril de componentes) · `componentTemplate` + `parseProps` · `addComponentExport` · `readRootVersions`. Las de `new lambda`, `new function` y `new codemod` viven en `src/templates/` |
| Leer un archivo | `plan.read(ruta)` (ve los cambios pendientes) |
| Crear (scaffolding) | `plan.create(ruta, contenido)` — conflicto si existe distinto; `{ ifExists: 'skip' }` lo salta |
| Modificar | `plan.update(ruta, (texto) => nuevo)` · `plan.modify(ruta, nuevo)` |
| Crear o actualizar un archivo generado | `plan.upsert(ruta, contenido)` |
| Borrar | `plan.delete(ruta)` |
| JSON | `parseJson(texto, etiqueta)` · `isRecord(valor)` |
| Analizar/transformar TypeScript | `openTsProject(plan, rutas)` de `../core/project.ts` |
| Tocar imports sin duplicarlos | `ensureNamedImport` · `ensureDefaultImport` · `removeImportDeclaration` · `isStillUsed` · `moduleScopeNames` de `../core/imports.ts` |
| Cargar un codemod propio | `loadCodemod(ruta, ctx.cwd)` + tipos `Codemod` / `CodemodApi` |
| Dar formato a la salida | `formatTable(filas, cabeceras?)` · `plural(n, 'archivo')` |

Los conjuntos de `--target` (`TargetKind`): `handlers`, `tests`, `lambdas`, `webs`, `packages`,
`sources` (los tres anteriores) y `package-json`. Declara la opción con `target: targetOption('handlers')`;
si tu comando analiza TypeScript, con `targetOption('handlers', CODE_TARGET_KINDS)` para no ofrecer `package-json`
(los stubs que la necesitan ya la tienen).

`--filter` acepta globs sobre rutas relativas: `user-*` (cualquier segmento), `lambdas/user-*`
(un directorio y todo su contenido), `lambdas/**/index.ts` (ruta completa), `!*.test.ts` (excluir).
Varios `--filter` se suman.

### Codemod de texto

```ts
run(ctx) {
  const from = ctx.args.requireString('from');
  const to = ctx.args.requireString('to');

  const plan = ctx.plan();
  for (const file of targetsFromContext(ctx, 'handlers')) {
    // update lee a través del plan y conserva el fin de línea del archivo.
    plan.update(file, (text) => text.replaceAll(from, to));
  }
  return ctx.finish(plan);
},
```

Ojo con CRLF: `plan.read` devuelve el texto tal cual está en disco. Si tu transformación depende
de los saltos de línea, normaliza con `toLf(texto)`; el plan devolverá el resultado al EOL original.

### Codemod con ts-morph

```ts
// ts-morph es pesado: se importa directamente, no desde core/index.ts.
import { openTsProject } from '../core/project.ts';

run(ctx) {
  const to = ctx.args.requireString('to');
  assertIdentifier(to, 'constante');

  const ws = ctx.workspace();
  const plan = ctx.plan();
  const ts = openTsProject(plan, targetsFromContext(ctx, 'handlers'));
  for (const file of ts.sourceFiles) {
    // Si ya se llama así no se encuentra el nombre viejo: idempotente.
    file.getVariableDeclaration(ws.config.handlerExport)?.rename(to);
  }
  ts.stage(); // Pasa al plan solo los archivos que cambiaron.
  return ctx.finish(plan);
},
```

- `ts.sourceFiles` va en el mismo orden que las rutas; `ts.relPath(file)` da la ruta relativa.
- **Nunca** llames a `project.save()` ni `sourceFile.save()`: se guarda con `ts.stage()`.
- El proyecto no resuelve paquetes (`@boiled/shared`, `react`…) y un import relativo solo se
  resuelve si apunta a un archivo YA cargado: `rename` alcanza a los archivos del proyecto y nunca
  sale de ellos (respeta `--filter` y `exclude`). Para un renombrado global, carga `sources`.
  `createTsProject({ inMemory: true, resolveImports: false })` aísla cada archivo del todo.
- `tsMorph` (el módulo entero: `SyntaxKind`, `Node`…) también se exporta desde `core/project.ts`.

### Comando de solo lectura

```ts
run(ctx) {
  const lambdas = discoverLambdas(ctx.workspace(), { filter: ctx.common.filter });
  if (lambdas.length === 0) {
    throw new UserError('No hay ninguna lambda que coincida.', { hint: 'Revisa el valor de --filter.' });
  }
  ctx.out.print(formatTable(lambdas.map((lambda) => [lambda.name, lambda.handlerPath])));
  ctx.out.print(`\n${plural(lambdas.length, 'lambda')}.`);
  ctx.out.data(lambdas.map((lambda) => ({ name: lambda.name, handler: lambda.handlerPath })));
},
```

Formato de los resultados de búsqueda (`commands/find/shared.ts`): `ruta:línea:columna: texto`, y en
`--json` una lista de objetos `{ file, line, column, text }`. Todos los `find` aceptan `--count`
(tabla por lambda, web o paquete) y `--context N`, y terminan con «N coincidencias en M archivos.».

### Codemods propios (`new codemod` ↔ `mod run`)

El script exporta por defecto una función `Codemod`; `mod run` la carga y la llama:

```ts
import type { Codemod } from '@boiled/cli';

const addCors: Codemod = ({ sourceFile, relPath, out, args, imports, tsMorph }) => {
  // Modifica `sourceFile` en memoria. Boiled hace el diff y escribe.
};

export default addCors;
```

`mod run` resuelve los objetivos, abre el proyecto (`openTsProject(plan, files)`) y llama al codemod
**una vez por archivo** con el `CodemodApi`: `{ project, sourceFiles: [archivo], sourceFile, args, relPath,
workspace, plan, out, tsMorph, imports }`. `args` son los valores de `--arg`; `imports` son las ayudas
de `core/imports.ts`. Si el codemod falla en un archivo, ese archivo no se toca, se sigue con el resto y
el comando termina con código 1. El script solo debe usar `import type` (así funciona aunque viva fuera
del monorepo, como en las pruebas).

## 4. Convenciones del monorepo generado

- Lambda: `<lambdasDir>/<nombre>/` con `index.ts` (exporta `handler`), `index.test.ts`,
  `package.json` (`@boiled/lambda-<nombre>`, scripts `typecheck` y `test`) y `tsconfig.json`.
- Web: `<websDir>/<nombre>/` con `package.json` (`@boiled/web-<nombre>`, scripts `dev`, `build`,
  `preview`, `typecheck` y `test`), `vite.config.ts`, `index.html`, `src/main.tsx`, `src/App.tsx`,
  `src/App.test.tsx` y el barril `src/components/index.ts`.
- Componente: `<web>/src/components/<Nombre>/` con `<Nombre>.tsx`, `<Nombre>.test.tsx`, `index.ts`;
  `new component` añade su export al barril de la web si existe.
- Función: `<paquete>/src/<nombre>.ts` + `<nombre>.test.ts` (en una lambda, sin `src/`).
- Codemod: `codemods/<nombre>.ts`.
- Los nombres de directorio salen de `boiled.config.json` (`ws.config`): no los escribas a mano.
- `@boiled/shared` y `@boiled/cli` se resuelven al código fuente (alias en `tsconfig.base.json`
  y `vitest.config.ts`), así que lo generado compila y se prueba sin reinstalar. Las plantillas
  usan las versiones del `package.json` raíz: `yarn.lock` no cambia al añadir lambdas o webs.
- `boiled.config.json` → `exclude` lista globs que los cambios en masa nunca tocan
  (aquí, `packages/boiled/**`, para que el CLI no se modifique a sí mismo).

## 5. Cómo se prueba

Pruebas con vitest, junto al código. Usa siempre el monorepo temporal: **nunca** escribas en el repo.

```ts
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTempMonorepo, runCommand, type TempMonorepo } from '../../testing/index.ts';

let repo: TempMonorepo;
beforeEach(() => {
  repo = createTempMonorepo({ lambdas: ['order-list', 'user-create', 'user-delete'] });
});
afterEach(() => repo.cleanup());

describe('new lambda', () => {
  it('por defecto solo simula', async () => {
    const res = await runCommand(['new', 'lambda', 'pagos'], { cwd: repo.root });
    expect(res.code).toBe(0);
    expect(res.stdout).toContain('+ crear     lambdas/pagos/index.ts');
    expect(repo.exists('lambdas/pagos/index.ts')).toBe(false);
  });
});
```

- `createTempMonorepo({ lambdas: 150 })` crea `lambda-001`…`lambda-150`; `{ web: true }` añade la
  web `admin` con el componente `Hello`; `{ eol: '\r\n' }` lo genera todo en CRLF;
  `{ files: { 'ruta': 'contenido' } }` añade archivos; `{ config: {...} }` cambia la configuración.
- `repo.read/write/exists/path`, `repo.workspace`, `repo.lambdaNames`.
- `runCommand(argv, { cwd })` devuelve `{ code, stdout, stderr, json() }` y no lanza nunca.

Lista mínima de casos para un comando que escribe (todos están en `examples.test.ts`):

1. Sin `--write` no cambia nada en disco y la salida muestra el diff.
2. Con `--write` aplica el cambio.
3. Segunda ejecución con `--write`: «Sin cambios» (idempotencia).
4. `--filter` acota los objetivos.
5. `--json` produce JSON válido.
6. Conserva CRLF.
7. Argumentos inválidos → código de salida distinto de 0 y mensaje en stderr.
8. (Scaffolding) No sobrescribe archivos existentes sin `--force`.

Antes de entregar, desde la raíz:

```
yarn typecheck
yarn test
yarn boiled <tu comando> --help
```

Para ejecutar solo tus pruebas: `yarn vitest run packages/boiled/src/commands/mod/wrap-handler`.

## 6. Códigos de salida

| Código | Significado | Cómo |
| --- | --- | --- |
| 0 | Correcto | `return` / `return ctx.finish(plan)` |
| 1 | Error de usuario o conflicto | `throw new UserError(...)` |
| 2 | Uso incorrecto | `throw new UsageError(...)` (los `assert*Name` ya lo hacen) |
| 3 | No implementado | `throw new NotImplementedError(nombre)` (los stubs) |
| 70 | Bug | Cualquier otra excepción |

## 7. `mod replicate`: diseño y contrato de las réplicas

`mod replicate` aprende un cambio hecho a mano en un archivo (su diferencia con git) y lo repite en los
archivos hermanos. Su resultado principal es un script declarativo, la **réplica**, que `mod run` vuelve a
ejecutar. El uso está en el README y en `docs/CODEMODS.md`; aquí va el porqué y lo que no se puede romper.

### La decisión

Se evaluaron tres diseños sobre el mismo demo de 150 lambdas:

| Diseño | Idea | Lo bueno | Lo malo |
| --- | --- | --- | --- |
| Texto | Hunks del diff con líneas vecinas como ancla | Script legible; nunca rompe un destino | Solo llega a los archivos que se parecen al ejemplo |
| AST | Rutas y operaciones sobre el árbol de TypeScript | Llega a todos los estilos | Script ilegible; cuando generaliza de más, rompe destinos sin avisar |
| Híbrido | Texto, más estructura donde es segura | Buen alcance y script legible | Dos mecanismos que explicar |

Se eligió **el motor de texto como base, con injertos de estructura solo donde son seguros por
construcción**. Los motivos, por orden de peso:

1. **Quien lo usa está aprendiendo a programar.** El script tiene que poder leerse y retocarse sin saber qué
   es un AST: «se busca esto, se pone esto, entre estas líneas». Un script de rutas de árbol no cumple R3.
2. **«Nunca adivina» pesa más que el alcance.** Un destino sin tocar se ve en la lista y se arregla; un destino
   mal tocado entre 150 no se ve. El texto anclado falla hacia «no aplica»; la generalización por AST falla
   hacia «aplicado mal».
3. **El alcance que le faltaba al texto se concentra en pocos casos**, y esos sí tienen una respuesta
   estructural que no puede equivocarse: imports, «al principio / al final / antes del return de una función
   con nombre», miembros de una interfaz, casos de un `describe` y claves de JSON. Con eso, los cambios más
   comunes llegan a los seis estilos de handler; el resto se queda en texto y lo dice.

Qué se tomó de cada uno:

- **Del texto**: hunks con hasta dos líneas de ancla por lado, comparación que ignora sangría, espacios y fin
  de línea, todo o nada por archivo, y la autocomprobación al aprender (la réplica aplicada a la versión
  antigua del ejemplo debe dar exactamente la nueva; si no, se baja a solo texto, y si tampoco, se aborta).
- **Del híbrido**: los pasos `import` (reutilizan `core/imports.ts`), las inserciones por posición (`in` +
  `at`) con `needs` y con la comprobación de que no redeclaran un nombre del ámbito destino (se calcula al
  aplicar, leyendo `put`; no es un campo del script), las operaciones de JSON, la creación de archivos y los comodines `{{1}}` para retocar a
  mano.
- **Del AST**: solo dos reglas. Si en el ejemplo dos posiciones coinciden (`start` y `before-return`), se
  guardan las dos y el destino debe cumplir ambas; y el resultado de cada archivo de código se vuelve a
  analizar: si deja de ser TypeScript bien formado, no se escribe.

Lo que se descartó a propósito: inferir comodines automáticamente, generalizar expresiones («cualquier
llamada a `jsonResponse`») y casar por similitud. Todo eso adivina.

### Módulos

Todo vive en `src/core/replicate/` (el comando, `src/commands/mod/replicate.ts`, solo orquesta):

| Archivo | Responsabilidad |
| --- | --- |
| `types.ts` | El formato de la réplica (`Replica`, `ReplicaFile`, `ReplicaStep`, `JsonOp`). Se exporta desde `@boiled/cli` |
| `git.ts` | Leer el antes y el después de un archivo (`HEAD`, `--base`, `--commit`). Solo lectura |
| `pattern.ts` | Deducir y expandir el patrón de destinos (`{name}`, `*`) |
| `names.ts` | Las cinco variantes del nombre y sus marcadores |
| `lines.ts` | Normalizar y comparar líneas, comodines, sangría |
| `learn.ts` | Diff → pasos, con autocomprobación |
| `text-steps.ts`, `structure.ts`, `json.ts` | Aplicar un paso de texto, de estructura o de JSON |
| `apply.ts` | `applyReplicaFile`: **el único motor**; decide `apply`, `done` o `skip` para un archivo |
| `run.ts` | `runReplica`: expande destinos, llama al motor, monta el plan y el informe |
| `render.ts`, `validate.ts` | Escribir la réplica como script y validarla al cargarla |

### Lo que no se puede romper

1. **Un solo motor.** `mod replicate` no aplica nada por su cuenta: construye la réplica en memoria y llama a
   `runReplica`, lo mismo que hace `mod run` con el script guardado. Si alguna vez dan resultados distintos,
   es un bug (lo vigila la prueba «el script guardado… da exactamente el mismo resultado»).
2. **Tres estados y ninguno más.** Cada destino es `apply`, `done` o `skip`, y todo `skip` lleva un motivo
   concreto en español. Ante la duda (falta un ancla, aparece dos veces, falta un nombre de `needs`, las
   líneas nuevas declaran un nombre que el ámbito ya tiene), `skip`.
3. **Todo o nada por archivo**, y con `together: true` (varios `--from`), por destino: si un archivo de una
   lambda no aplica, los demás de esa lambda tampoco se tocan.
4. **Idempotencia.** Antes de buscar lo que hay que cambiar se comprueba si el resultado ya está: la segunda
   pasada da `done` en todo y no escribe ni un byte. Vale también con el bloque repetido: si `put` ya está
   junto a las anclas del paso (o, en un borrado, las anclas ya están juntas) y ninguna aparición restante de
   `find` tiene esas anclas, el paso es `done`; las demás apariciones son sitios que el ejemplo nunca tocó.
   Un `put` sin letras ni números (`});`) solo cuenta como hecho junto a sus anclas.
5. **El ejemplo nunca es destino**, salvo que se pida con `mod run --include-example`. Aun así se mira: si
   existe y el motor no lo da por `done` (otro monorepo, otra rama), `runReplica` lo avisa por stderr y lo
   lista en `examples` del JSON. No dejar atrás un archivo en silencio pesa más que la regla.
6. **La réplica solo contiene datos** y un `import type`. Así funciona en un monorepo que no tiene
   `@boiled/cli` instalado, y validarla al cargar (`validate.ts`) basta para saber qué va a hacer.
7. **Código de salida**: 0 si algún destino es `apply` o `done`; 1 si no hay destinos o todos son `skip`.
   Con algún `skip` y nada que escribir no se dice «todo estaba ya al día»: `runReplica` pasa su propio
   `emptyMessage` a `ctx.finish`.
8. **Los destinos están dentro de la raíz.** `unsafeTargetsReason` (`pattern.ts`) rechaza `..`, las rutas
   absolutas y los caracteres de control (un salto de línea) en tres sitios: `--to` (error de uso, antes de aprender), `parseReplica` (script retocado) y
   `expandTargets` (por si acaso).
9. **La pista final se puede copiar.** «Para aplicar: …» lleva el `--filter` y el `--root` de la ejecución
   (`scopeArgs`): aplica lo mismo que se acaba de revisar.
10. **Nada de lo que escribe el usuario sale de un comentario del script.** Cada línea de la cabecera pasa
    por `commentLine` (`render.ts`), que escapa saltos de línea y caracteres de control; además `--from`,
    `--to`, `--base` y `--commit` los rechazan como error de uso. Una réplica se carga con `import()`: una
    cabecera rota sería código que se ejecuta.
11. **Los nombres no se adivinan.** Si `--to` no deja saber cuánto vale `{name}` en el ejemplo y el cambio
    contiene el nombre del ejemplo, `mod replicate` termina con error y propone `--filter`, `{name}` o
    `--no-names`. Nunca copia el nombre de un archivo dentro de otro con código 0.
12. **La lista de `skip` se puede ver entera.** El texto la corta a 8 archivos por motivo y lo dice;
    `--list-skipped` (en `mod replicate` y `mod run`) la imprime completa, un archivo por línea.
13. **Qué script se ejecuta** lo decide `resolveScriptPath` (en `commands/mod/run.ts`), no el azar: con `--root`
    explícito se busca primero en la raíz y después en el directorio actual; sin `--root`, al revés; una ruta
    absoluta o que empieza por `./` o `../` no se busca en dos sitios. Si existe en ambos con contenido distinto,
    `mod run` avisa por stderr de cuál ejecuta. La pista "Para aplicar" de `mod replicate` debe llevar siempre a
    SU script: si sin `--root` el directorio actual lo tapa con otro de la misma ruta, imprime la ruta con `../`.

### Dos excepciones a las reglas de este contrato

- **El script se guarda aunque no haya `--write`.** Es la única escritura de Boiled en un dry-run. Motivo: el
  script es lo que la persona viene a buscar (R3) y el siguiente paso natural es abrirlo; los destinos, que
  es lo delicado, siguen sin tocarse hasta `--write`. Se escribe con un `ChangePlan` aparte, y solo cuando
  los destinos ya están calculados y validados (`onReady` de `runReplica`): un comando que termina en error
  no deja ni pisa ningún script. Un script existente solo se regenera sin preguntar si nadie lo ha editado
  (línea `Huella`) **y** viene de la misma edición a mano (línea `Cambio`: huella de la ruta, el antes y el
  después de cada ejemplo). Si no, hace falta `--replace-script` u otro `--name`. `--force` no interviene:
  significa lo mismo que en el resto del CLI, sobrescribir archivos de destino que ya existen, y mezclar los
  dos sentidos hacía que regenerar un script pisara destinos.
- **Esta función sí tocó `src/core/`** (regla 2 de la sección 1): `core/replicate/**` es nuevo,
  `core/codemod.ts` ganó `loadScript` (distingue codemod de réplica) y `core/index.ts` exporta los tipos.
  `src/testing/git.ts` añade `initGitRepo`, `commitAll` y `gitIn` para las pruebas que necesitan git; solo
  actúan dentro del monorepo temporal.

### Cómo se prueba

- `core/replicate/basics.test.ts`: líneas, nombres, patrón y JSON, sin disco.
- `core/replicate/engine.test.ts`: aprender y aplicar sobre los seis estilos de handler de `demo seed`,
  pruebas, componentes `.tsx`, JSON y archivos nuevos; el script generado (ida y vuelta: escrito, cargado desde
  disco e igual al original) y su validación.
- `commands/mod/replicate.test.ts`: el comando con `createTempMonorepo` y git real en el directorio temporal.
- `scale.test.ts`: tres archivos de ejemplo replicados en 199 lambdas.

Una prueba que edita un script y lo vuelve a ejecutar en el mismo proceso debe guardarlo **con otro nombre**:
`import()` recuerda cada archivo que ya cargó.
