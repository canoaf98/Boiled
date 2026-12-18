import { assertKebabName, defineCommand, readRootVersions, webPackageName } from '../../core/index.ts';
import { missingWebVersions, reactWebTemplate } from '../../templates/react/web.ts';

export const commands = [
  defineCommand({
    name: 'new web',
    summary: 'Crea una web de React + Vite.',
    usage: 'new web <nombre>',
    description:
      'Genera <websDir>/<nombre>/ como app mínima de Vite + React + TypeScript: package.json (scripts dev, build, ' +
      'preview, typecheck y test), vite.config.ts, tsconfig.json, index.html y src/ (main.tsx, App.tsx, su prueba ' +
      'y la carpeta de componentes con su barril). Las versiones se copian del package.json de la raíz.',
    positionals: [
      { name: 'nombre', description: 'Nombre de la web en kebab-case, p. ej. admin.' },
    ],
    examples: [
      'new web admin',
      'new web admin --write',
      'new web mi-tienda --write --json',
    ],
    writes: true,
    run(ctx) {
      const name = ctx.args.positional(0);
      assertKebabName(name, 'web'); // Valida ANTES de tocar nada.

      const ws = ctx.workspace();
      const versions = readRootVersions(ws.root);
      const missing = missingWebVersions(versions);
      if (missing.length > 0) {
        // Sin versión en la raíz se usaría "*": funciona, pero yarn.lock cambiaría.
        ctx.out.warn(`Aviso: el package.json de la raíz no declara ${missing.join(', ')}; se usará la versión "*".`);
      }

      const plan = ctx.plan();
      for (const file of reactWebTemplate(ws.config, name, versions)) {
        plan.create(file.path, file.content); // Nunca sobrescribe sin --force.
      }
      const created = !plan.isEmpty();
      const code = ctx.finish(plan);

      if (ctx.common.write && created) {
        const pkg = webPackageName(ws.config, name);
        ctx.out.print('\nSiguientes pasos:');
        ctx.out.print('  yarn install                      enlaza el nuevo workspace');
        ctx.out.print(`  yarn workspace ${pkg} dev   arranca Vite`);
        ctx.out.print(`  yarn boiled new component Hola --web ${name} --write`);
      }
      return code;
    },
  }),
];
