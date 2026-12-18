import {
  assertPascalName,
  componentTemplate,
  defineCommand,
  detectEol,
  findUnit,
  UsageError,
} from '../../core/index.ts';
import { addBarrelExport, normalizeComponentsDir, parseComponentProps } from '../../templates/react/component.ts';
import { barrelPath } from '../../templates/react/web.ts';

/** Junta los nombres (`UserCard UserList` o `"UserCard,UserList"`), los valida y rechaza repetidos. */
function parseNames(values: readonly string[]): string[] {
  const names = values.flatMap((text) => text.split(',')).map((name) => name.trim());
  if (names.some((name) => name === '')) {
    throw new UsageError(
      `Sobra una coma en los nombres: "${values.join(' ')}".`,
      'Ejemplo: new component UserCard UserList --web admin',
    );
  }
  for (const name of names) assertPascalName(name, 'componente');
  const repeated = names.find((name, index) => names.indexOf(name) !== index);
  if (repeated !== undefined) throw new UsageError(`El componente "${repeated}" está repetido.`);
  return names;
}

export const commands = [
  defineCommand({
    name: 'new component',
    summary: 'Crea un componente funcional de React con su prueba.',
    usage: `new component <Nombre...> --web <web> [--props "a:string,b?:number"] [--dir <carpeta>]`,
    description:
      'Genera <web>/<componentsDir>/<Nombre>/ con <Nombre>.tsx (componente funcional con sus props tipadas), ' +
      '<Nombre>.test.tsx (testing-library) e index.ts. Si la carpeta de componentes tiene un index.ts, le añade ' +
      'el export. Para crear varios a la vez, escribe varios nombres (con espacios o comas): todos reciben las mismas props.',
    positionals: [
      { name: 'Nombre', description: 'Nombre en PascalCase, p. ej. UserCard.', variadic: true },
    ],
    options: {
      web: { type: 'string', description: 'Web de destino (nombre de su carpeta).', required: true, valueName: 'web' },
      props: { type: 'string', description: 'Props separadas por comas: nombre:tipo; añade ? si es opcional.', valueName: 'lista' },
      dir: {
        type: 'string',
        description:
          'Carpeta de componentes dentro de la web. Por defecto, componentsDir de boiled.config.json. ' +
          '"list components" también encuentra los que crees en otra carpeta.',
        valueName: 'carpeta',
      },
    },
    examples: [
      'new component UserCard --web admin',
      `new component UserCard --web admin --props "name:string,age?:number" --write`,
      'new component Header Footer --web admin --write',
      'new component Chart --web admin --dir src/widgets --write',
    ],
    writes: true,
    run(ctx) {
      // Valida ANTES de tocar nada.
      const names = parseNames([ctx.args.positional(0), ...ctx.args.rest(1)]);
      const props = parseComponentProps(ctx.args.string('props'));
      const dirOption = ctx.args.string('dir');

      const ws = ctx.workspace();
      const componentsDir = dirOption === undefined ? ws.config.componentsDir : normalizeComponentsDir(dirOption);
      const config = { ...ws.config, componentsDir };
      const web = findUnit(ws, ctx.args.requireString('web'), ['web']);

      const plan = ctx.plan();
      // Los archivos nuevos siguen el fin de línea de la web (LF o CRLF).
      const eol = detectEol(plan.read(`${web.relDir}/package.json`) ?? '');
      for (const name of names) {
        for (const file of componentTemplate(config, web.relDir, name, props)) {
          plan.create(file.path, file.content, { eol }); // Nunca sobrescribe sin --force.
        }
      }

      // El barril es opcional: solo se actualiza si la web ya tiene uno.
      const barrel = barrelPath(web.relDir, componentsDir);
      if (plan.exists(barrel)) {
        plan.update(barrel, (text) => names.reduce(addBarrelExport, text));
      }

      const created = !plan.isEmpty();
      const code = ctx.finish(plan);
      if (ctx.common.write && created) {
        // Con barril basta un import; sin él, cada componente se importa de su carpeta.
        const base = `${web.relDir}/${componentsDir}`;
        ctx.out.print('\nPara usarlo, importa desde:');
        if (plan.exists(barrel)) {
          ctx.out.print(`  ${base}/index.ts  →  { ${names.join(', ')} }`);
        } else {
          for (const name of names) ctx.out.print(`  ${base}/${name}/index.ts  →  { ${name} }`);
        }
      }
      return code;
    },
  }),
];
