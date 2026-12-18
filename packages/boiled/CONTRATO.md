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
| `ctx.args` | Opciones y posicionales propios: `positional(0)`, `optionalPositional(0)`, `rest(0)`, `string('x')`, `requireString('x')`, `flag('x')`, `list('x')`, `csv('x')`, `integer('x')`, `has('x')`. |
| `ctx.common` | Opciones transversales ya parseadas: `root`, `filter` (lista), `write`, `force`, `summary`, `json`. |
| `ctx.out` | `print(texto)` para personas (se calla con `--json`), `data(valor)` para `--json` (solo entonces), `warn`/`error` a stderr. Llama a `print` y `data` sin preguntar el modo. |
| `ctx.cwd` | Directorio desde el que se lanzó el comando. |
| `ctx.workspace()` | `{ root, config, abs(...), rel(...) }`. Busca `lerna.json` hacia arriba (o usa `--root`). Lanza `UserError` si no hay raíz. |
| `ctx.plan(root?)` | `ChangePlan` nuevo con `--force` ya aplicado. Por defecto sobre la raíz del monorepo. |
| `ctx.finish(plan, { extra }?)` | Imprime el dry-run o aplica. Devuelve el código de salida. Con conflictos lanza `UserError` sin escribir nada. `extra` añade campos al JSON de `--json`. |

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
