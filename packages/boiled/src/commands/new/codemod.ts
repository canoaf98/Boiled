import { assertKebabName, CLI, defineCommand } from '../../core/index.ts';
import { customCodemodTemplate } from '../../templates/codemod/codemod.ts';

export const commands = [
  defineCommand({
    name: 'new codemod',
    summary: 'Crea el esqueleto de un codemod propio con ts-morph.',
    usage: 'new codemod <nombre>',
    description:
      `Genera <codemodsDir>/<nombre>.ts: una función Codemod tipada y comentada, con un ejemplo que ya funciona ` +
      `(documenta el handler de cada lambda). Edítala y ejecútala con "${CLI} mod run --script".`,
    positionals: [
      { name: 'nombre', description: 'Nombre del codemod en kebab-case, p. ej. add-cors-headers.' },
    ],
    examples: [
      'new codemod add-cors-headers',
      'new codemod add-cors-headers --write',
      'mod run --script codemods/add-cors-headers.ts',
    ],
    writes: true,
    run(ctx) {
      const name = ctx.args.positional(0);
      assertKebabName(name, 'codemod'); // Valida ANTES de tocar nada.

      const ws = ctx.workspace();
      const plan = ctx.plan();
      const files = customCodemodTemplate(ws.config, name);
      for (const file of files) {
        plan.create(file.path, file.content); // Nunca sobrescribe sin --force.
      }
      const created = !plan.isEmpty();
      const code = ctx.finish(plan);

      if (ctx.common.write && created) {
        const script = files[0]?.path ?? '';
        ctx.out.print('\nSiguientes pasos:');
        ctx.out.print(`  1. Abre ${script} y cambia el ejemplo por tu transformación.`);
        ctx.out.print(`  2. yarn boiled mod run --script ${script}           (enseña el diff)`);
        ctx.out.print(`  3. yarn boiled mod run --script ${script} --write   (aplica)`);
      }
      return code;
    },
  }),
];
