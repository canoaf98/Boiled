// Pruebas de las piezas sin dependencias del motor de réplicas: líneas,
// nombres, patrón de archivos y JSON.
import { describe, expect, it } from 'vitest';
import { applyJsonOps, learnJson, stringifyJson } from './json.ts';
import {
  compactLines,
  compileBlock,
  dedent,
  detectIndentUnit,
  fillWildcards,
  findBlock,
  hasText,
  joinLines,
  normalizeLine,
  reindent,
  splitLines,
} from './lines.ts';
import { createGeneralizer, hasReservedMarker, instantiateNames, mapReplicaFile, nameVariants, type NameVariants } from './names.ts';
import { alignTargets, displayTargets, expandTargets, hasControlChars, inferCreateTargets, inferTargets, partialSegment } from './pattern.ts';
import type { JsonOp, ReplicaFile } from './types.ts';

const variants = (name: string): NameVariants => {
  const result = nameVariants(name);
  if (result === undefined) throw new Error('sin palabras');
  return result;
};

describe('réplicas: líneas', () => {
  it('normaliza la sangría y los espacios seguidos', () => {
    expect(normalizeLine('\t  return   jsonResponse(200,  body);  ')).toBe('return jsonResponse(200, body);');
    expect(hasText('  });')).toBe(false);
    expect(hasText('  }); // fin')).toBe(true);
  });

  it('parte y une sin perder el salto final', () => {
    expect(splitLines('a\nb\n')).toEqual({ lines: ['a', 'b'], finalNewline: true });
    expect(splitLines('a\nb')).toEqual({ lines: ['a', 'b'], finalNewline: false });
    expect(splitLines('')).toEqual({ lines: [], finalNewline: false });
    for (const text of ['a\nb\n', 'a\nb', '', 'a\n\n\nb\n']) {
      const { lines, finalNewline } = splitLines(text);
      expect(joinLines(lines, finalNewline)).toBe(text);
    }
  });

  it('encuentra un bloque aunque cambien la sangría y las líneas en blanco', () => {
    const compact = compactLines(['function f() {', '', '\t\tconst a = 1;', '', '\t\treturn a;', '}']);
    expect(compact.index).toEqual([0, 2, 4, 5]);
    expect(findBlock(compileBlock(['  const a  =  1;', 'return a;']), compact).map((found) => found.pos)).toEqual([1]);
    expect(findBlock(compileBlock(['const a=1;', 'return a;']), compact)).toEqual([]);
    expect(findBlock(compileBlock(['  const a = 1;', '', '  return a;']), compact).map((found) => found.pos)).toEqual([1]);
    expect(findBlock(compileBlock([]), compact)).toEqual([]);
  });

  it('los comodines {{n}} capturan texto y son coherentes entre líneas', () => {
    const compact = compactLines([`  const id = getId( event );`, `  return jsonResponse(200, { id,  path:  'a  b' });`, '  log(id);']);
    const [found] = findBlock(compileBlock(['return jsonResponse({{1}});']), compact);
    expect(found?.pos).toBe(1);
    // Se captura del texto original: los espacios de dentro de una cadena no se pierden.
    expect(found?.captures.get('1')).toBe(`200, { id,  path:  'a  b' }`);
    expect(fillWildcards(`return jsonResponse({{1}}, headers);`, found?.captures ?? new Map())).toBe(
      `return jsonResponse(200, { id,  path:  'a  b' }, headers);`,
    );
    // El mismo número debe valer lo mismo en todas las líneas.
    expect(findBlock(compileBlock(['const {{1}} = getId( event );', 'return {{2}}', 'log({{1}});']), compact)).toHaveLength(1);
    expect(findBlock(compileBlock(['const {{1}} = getId( event );', 'return {{2}}', 'log({{2}});']), compact)).toEqual([]);
    // Y dentro de una misma línea.
    expect(findBlock(compileBlock(['{{1}}({{1}});']), compactLines(['log(log);'])).length).toBe(1);
    expect(findBlock(compileBlock(['{{1}}({{1}});']), compactLines(['log(id);'])).length).toBe(0);
  });

  it('detecta la unidad de sangría', () => {
    expect(detectIndentUnit(['a', '  b', '    c'])).toBe('  ');
    expect(detectIndentUnit(['a', '    b', '        c'])).toBe('    ');
    expect(detectIndentUnit(['a', '\tb'])).toBe('\t');
    expect(detectIndentUnit(['/**', ' * comentario', ' */', 'a'])).toBe('  ');
    expect(detectIndentUnit([])).toBe('  ');
  });

  it('recoloca las líneas nuevas con la sangría del destino', () => {
    const put = ['  try {', '    return x;', '  } catch {', '', '  }'];
    const same = reindent(put, { exampleLead: '  ', exampleUnit: '  ', targetLead: '      ', targetUnit: '  ' });
    expect(same).toEqual(['      try {', '        return x;', '      } catch {', '', '      }']);
    const tabs = reindent(put, { exampleLead: '  ', exampleUnit: '  ', targetLead: '\t', targetUnit: '\t' });
    expect(tabs).toEqual(['\ttry {', '\t\treturn x;', '\t} catch {', '', '\t}']);
    const four = reindent(put, { exampleLead: '  ', exampleUnit: '  ', targetLead: '    ', targetUnit: '    ' });
    expect(four).toEqual(['    try {', '        return x;', '    } catch {', '', '    }']);
    // Una línea MENOS sangrada que la de referencia sube de nivel.
    expect(reindent(['}'], { exampleLead: '  ', exampleUnit: '  ', targetLead: '\t\t', targetUnit: '\t' })).toEqual(['\t}']);
  });

  it('quita la sangría común', () => {
    expect(dedent(['    a', '', '      b', '    c'])).toEqual(['a', '', '  b', 'c']);
    expect(dedent(['', ''])).toEqual(['', '']);
  });
});

describe('réplicas: nombres', () => {
  it('calcula las cinco variantes', () => {
    expect(variants('user-create')).toEqual({
      kebab: 'user-create',
      camel: 'userCreate',
      pascal: 'UserCreate',
      snake: 'user_create',
      constant: 'USER_CREATE',
    });
    expect(variants('UserCard').kebab).toBe('user-card');
    expect(nameVariants('---')).toBeUndefined();
  });

  it('generaliza las cinco variantes y las instancia con otro nombre', () => {
    const generalize = createGeneralizer(variants('user-create'));
    const text = `// user-create: userCreate(), UserCreateInput, user_create, USER_CREATE_TABLE, @boiled/lambda-user-create, getUserCreate`;
    const marked = generalize(text);
    expect(marked).toBe(
      '// {{name-kebab}}: {{nameCamel}}(), {{NamePascal}}Input, {{name_snake}}, {{NAME_CONST}}_TABLE, @boiled/lambda-{{name-kebab}}, get{{NamePascal}}',
    );
    expect(generalize.count()).toBe(7);
    expect(instantiateNames(marked, variants('order-list'))).toBe(
      '// order-list: orderList(), OrderListInput, order_list, ORDER_LIST_TABLE, @boiled/lambda-order-list, getOrderList',
    );
    // Ida y vuelta exacta con el propio nombre.
    expect(instantiateNames(marked, variants('user-create'))).toBe(text);
  });

  it('respeta los límites de palabra', () => {
    const generalize = createGeneralizer(variants('user-create'));
    for (const text of ['superuser-created', 'UserCreated', 'XUserCreate', 'userCreated', 'myuserCreate', 'user_created', 'USER_CREATED']) {
      expect(generalize(text), text).toBe(text);
    }
    expect(generalize.count()).toBe(0);
  });

  it('con un nombre de una palabra, la minúscula es kebab salvo que siga una mayúscula', () => {
    const generalize = createGeneralizer(variants('Badge'));
    expect(generalize(`<div className="badge" data-testid="Badge">{badgeCount} BADGE BadgeProps badges</div>`)).toBe(
      `<div className="{{name-kebab}}" data-testid="{{NamePascal}}">{{{nameCamel}}Count} {{NAME_CONST}} {{NamePascal}}Props badges</div>`,
    );
    expect(instantiateNames('{{name-kebab}} {{NamePascal}}Props {{nameCamel}}Count', variants('UserCard'))).toBe(
      'user-card UserCardProps userCardCount',
    );
  });

  it('no confunde el JSX style={{ }} con un marcador', () => {
    expect(instantiateNames('<div style={{ padding: 4 }} />', variants('order-list'))).toBe('<div style={{ padding: 4 }} />');
    expect(hasReservedMarker('<div style={{ padding: 4 }} />')).toBe(false);
    expect(hasReservedMarker('x {{name-kebab}}')).toBe(true);
    expect(hasReservedMarker('x {{12}}')).toBe(true);
  });

  it('mapReplicaFile transforma el contenido y deja ruta, patrón y sangría', () => {
    const file: ReplicaFile = {
      example: 'lambdas/user-create/index.ts',
      targets: 'lambdas/{name}/index.ts',
      indent: '  ',
      steps: [
        { kind: 'import', module: './user-create.ts', named: ['userCreate'] },
        { kind: 'insert', in: 'UserCreateProps', at: 'end', put: ['user-create'], needs: ['userCreate'] },
        { kind: 'replace', before: ['user-create'], find: ['a user-create'], put: ['b'], after: ['c'] },
      ],
    };
    const mapped = mapReplicaFile(file, createGeneralizer(variants('user-create')));
    expect(mapped.example).toBe(file.example);
    expect(mapped.targets).toBe(file.targets);
    expect(mapped.steps).toEqual([
      { kind: 'import', module: './{{name-kebab}}.ts', named: ['{{nameCamel}}'] },
      { kind: 'insert', in: '{{NamePascal}}Props', at: 'end', put: ['{{name-kebab}}'], needs: ['{{nameCamel}}'] },
      { kind: 'replace', before: ['{{name-kebab}}'], find: ['a {{name-kebab}}'], put: ['b'], after: ['c'] },
    ]);
    const json = mapReplicaFile(
      { example: 'a', targets: 'b', json: [{ op: 'set', path: ['scripts', 'user-create'], value: { a: ['user-create'] }, was: 'USER_CREATE', afterKey: 'x' }] },
      createGeneralizer(variants('user-create')),
    );
    expect(json.json).toEqual([
      { op: 'set', path: ['scripts', '{{name-kebab}}'], value: { a: ['{{name-kebab}}'] }, was: '{{NAME_CONST}}', afterKey: 'x' },
    ]);
  });
});

describe('réplicas: patrón de archivos', () => {
  const lambda = (name: string): string[] => ['index.ts', 'index.test.ts', 'package.json'].map((file) => `lambdas/${name}/${file}`);
  const component = (web: string, name: string): string[] =>
    [`${name}.tsx`, `${name}.test.tsx`, 'index.ts'].map((file) => `webs/${web}/src/components/${name}/${file}`);
  const all = [
    'package.json',
    'packages/shared/package.json',
    'packages/shared/src/index.ts',
    ...lambda('user-create'),
    ...lambda('order-list'),
    ...lambda('user-get'),
    'webs/admin/package.json',
    'webs/store/package.json',
    'webs/admin/src/App.tsx',
    'webs/store/src/App.tsx',
    ...component('admin', 'Badge'),
    ...component('admin', 'Card'),
    ...component('store', 'Badge'),
    ...component('store', 'Header'),
    'webs/admin/src/components/Solo/Solo.tsx',
  ];

  it('el directorio de la lambda es el segmento que varía', () => {
    expect(inferTargets('lambdas/user-create/index.ts', all)).toEqual({ targets: 'lambdas/{name}/index.ts', name: 'user-create' });
    expect(displayTargets('lambdas/{name}/index.ts')).toBe('lambdas/*/index.ts');
  });

  it('no abre un segmento si al soltarlo no aparecen otros valores', () => {
    // packages/shared y webs/admin también tienen package.json, pero no "*/user-create/package.json".
    expect(inferTargets('lambdas/user-create/package.json', all)?.targets).toBe('lambdas/{name}/package.json');
    expect(inferTargets('webs/admin/src/App.tsx', all)).toEqual({ targets: 'webs/{name}/src/App.tsx', name: 'admin' });
  });

  it('el nombre del archivo varía junto con el de su carpeta, y la web también varía', () => {
    expect(inferTargets('webs/admin/src/components/Badge/Badge.tsx', all)).toEqual({
      targets: 'webs/*/src/components/{name}/{name}.tsx',
      name: 'Badge',
    });
    expect(inferTargets('webs/admin/src/components/Badge/Badge.test.tsx', all)?.targets).toBe(
      'webs/*/src/components/{name}/{name}.test.tsx',
    );
    // Card solo existe en admin: la web no varía, el componente sí.
    expect(inferTargets('webs/admin/src/components/Card/Card.tsx', all)?.targets).toBe('webs/admin/src/components/{name}/{name}.tsx');
    // El barril de un componente no lleva su nombre.
    expect(inferTargets('webs/admin/src/components/Badge/index.ts', all)?.targets).toBe('webs/*/src/components/{name}/index.ts');
  });

  it('sin hermanos no hay patrón', () => {
    expect(inferTargets('packages/shared/src/index.ts', all)).toBeUndefined();
    expect(inferTargets('package.json', all)).toBeUndefined();
  });

  it('expande destinos con {name} repetido, * y **', () => {
    const files = (pattern: string): string[] => expandTargets(pattern, all).map((match) => match.file);
    expect(files('lambdas/{name}/index.ts')).toEqual(['lambdas/user-create/index.ts', 'lambdas/order-list/index.ts', 'lambdas/user-get/index.ts']);
    expect(files('lambdas/user-*/index.ts')).toEqual(['lambdas/user-create/index.ts', 'lambdas/user-get/index.ts']);
    expect(files('webs/*/src/components/{name}/{name}.tsx')).toHaveLength(5);
    expect(files('webs/**/{name}.test.tsx')).toHaveLength(4);
    expect(files('**/package.json')).toHaveLength(7);
    const badge = expandTargets('webs/*/src/components/{name}/{name}.tsx', all).find((match) => match.file.includes('store') && match.name === 'Badge');
    expect(badge?.key).toBe('store\u0000Badge');
  });

  it('archivo nuevo: toma prestado el patrón de un vecino', () => {
    const withNew = [...all, 'lambdas/user-create/README.md'];
    expect(inferCreateTargets('lambdas/user-create/README.md', withNew)).toEqual({ targets: 'lambdas/{name}/README.md', name: 'user-create' });
    // En una carpeta nueva: sube hasta encontrar vecinos.
    expect(inferCreateTargets('lambdas/user-create/docs/uso.md', [...all, 'lambdas/user-create/docs/uso.md'])?.targets).toBe(
      'lambdas/{name}/docs/uso.md',
    );
    // Un archivo con el nombre del componente.
    expect(inferCreateTargets('webs/admin/src/components/Badge/Badge.css', [...all, 'webs/admin/src/components/Badge/Badge.css'])?.targets).toBe(
      'webs/*/src/components/{name}/{name}.css',
    );
    expect(inferCreateTargets('NOTAS.md', [...all, 'NOTAS.md'])).toBeUndefined();
  });

  it('archivo nuevo: los destinos son los directorios que casan, existan o no los archivos', () => {
    const targets = expandTargets('lambdas/{name}/docs/uso.md', all, { create: true });
    expect(targets.map((match) => [match.file, match.name])).toEqual([
      ['lambdas/order-list/docs/uso.md', 'order-list'],
      ['lambdas/user-create/docs/uso.md', 'user-create'],
      ['lambdas/user-get/docs/uso.md', 'user-get'],
    ]);
    expect(expandTargets('webs/*/src/components/{name}/{name}.css', all, { create: true })).toHaveLength(5);
    expect(expandTargets('docs/NOTAS.md', all, { create: true })).toEqual([{ file: 'docs/NOTAS.md', name: undefined, key: '' }]);
    expect(() => expandTargets('lambdas/{name}/*.md', all, { create: true })).toThrow(/archivo nuevo/);
    expect(() => expandTargets('docs/{name}.md', all, { create: true })).toThrow(/\{name\}/);
  });

  it('--to: el * de directorio más profundo es el nombre', () => {
    expect(alignTargets('lambdas/*/index.ts', 'lambdas/user-create/index.ts')).toEqual({ targets: 'lambdas/{name}/index.ts', name: 'user-create' });
    expect(alignTargets('.\\webs\\*\\src\\components\\*\\*.tsx', 'webs/admin/src/components/Badge/Badge.tsx')).toEqual({
      targets: 'webs/*/src/components/{name}/{name}.tsx',
      name: 'Badge',
    });
    expect(alignTargets('servicios/{name}/index.ts', 'lambdas/user-create/index.ts')).toEqual({
      targets: 'servicios/{name}/index.ts',
      name: 'user-create',
    });
    // Sin poder alinear: el patrón se usa tal cual y no hay nombre.
    expect(alignTargets('lambdas/order-*/index.ts', 'lambdas/user-create/index.ts')).toEqual({ targets: 'lambdas/order-*/index.ts', name: undefined });
    expect(alignTargets('**/index.ts', 'lambdas/user-create/index.ts').name).toBeUndefined();
  });

  it('--to con {name}: el nombre del ejemplo es lo que {name} vale en su ruta', () => {
    expect(alignTargets('lambdas/order-{name}/index.ts', 'lambdas/order-create/index.ts')).toEqual({ targets: 'lambdas/order-{name}/index.ts', name: 'create' });
    expect(alignTargets('**/{name}/index.ts', 'lambdas/user-create/index.ts').name).toBe('user-create');
    expect(alignTargets('webs/*/src/components/{name}/{name}.tsx', 'webs/admin/src/components/Badge/Badge.tsx').name).toBe('Badge');
    // El ejemplo no casa con el patrón: no se sabe (y no se inventa).
    expect(alignTargets('lambdas/order-{name}/index.ts', 'lambdas/user-create/index.ts').name).toBeUndefined();
  });

  it('partialSegment: el --filter equivalente a un --to parcial', () => {
    expect(partialSegment('lambdas/order-*/index.ts')).toBe('order-*');
    expect(partialSegment('lambdas/order-{name}/index.ts')).toBe('order-*');
    expect(partialSegment('.\\lambdas\\user-?et\\index.ts')).toBe('user-?et');
    expect(partialSegment('lambdas/*/index.ts')).toBeUndefined();
    expect(partialSegment('lambdas/{name}/**/*.ts')).toBeUndefined();
  });

  it('hasControlChars: saltos de línea, tabuladores y separadores Unicode', () => {
    for (const bad of ['a\nb', 'a\rb', 'a\tb', 'a\u0000b', 'a\u2028b', 'a\u2029b', 'a\u0085b', 'a\u007fb']) expect(hasControlChars(bad), JSON.stringify(bad)).toBe(true);
    for (const good of ['lambdas/*/index.ts', 'año/ñandú café.ts', 'HEAD~2', '']) expect(hasControlChars(good)).toBe(false);
  });
});

describe('réplicas: JSON', () => {
  const base = {
    name: '@boiled/lambda-user-create',
    main: 'index.ts',
    scripts: { typecheck: 'tsc --noEmit', test: 'vitest run' },
    files: ['a', 'b'],
  };

  it('aprende claves nuevas, cambiadas y borradas, y listas elemento a elemento', () => {
    const edited = {
      name: '@boiled/lambda-user-create',
      scripts: { typecheck: 'tsc --noEmit', lint: 'eslint .', test: 'vitest run --coverage' },
      engines: { node: '>=22' },
      files: ['b', 'c'],
    };
    expect(learnJson(base, edited)).toEqual([
      { op: 'set', path: ['scripts', 'lint'], value: 'eslint .', isNew: true, afterKey: 'typecheck' },
      { op: 'set', path: ['scripts', 'test'], value: 'vitest run --coverage', was: 'vitest run' },
      { op: 'set', path: ['engines'], value: { node: '>=22' }, isNew: true, afterKey: 'scripts' },
      { op: 'remove-item', path: ['files'], item: 'a' },
      { op: 'add-item', path: ['files'], item: 'c' },
      { op: 'delete', path: ['main'], was: 'index.ts' },
    ] satisfies JsonOp[]);
    // Una lista reordenada se fija entera.
    expect(learnJson({ files: ['a', 'b'] }, { files: ['b', 'a'] })).toEqual([{ op: 'set', path: ['files'], value: ['b', 'a'], was: ['a', 'b'] }]);
  });

  const text = `${JSON.stringify(base, null, 2)}\n`;
  const ops: JsonOp[] = [
    { op: 'set', path: ['scripts', 'lint'], value: 'eslint .', isNew: true, afterKey: 'typecheck' },
    { op: 'set', path: ['scripts', 'test'], value: 'vitest run --coverage', was: 'vitest run' },
    { op: 'delete', path: ['main'], was: 'index.ts' },
    { op: 'add-item', path: ['files'], item: 'c' },
  ];

  it('aplica conservando el orden y coloca la clave nueva detrás de afterKey', () => {
    const outcome = applyJsonOps(text, ops);
    expect(outcome.status).toBe('apply');
    expect(JSON.parse(outcome.text ?? '')).toEqual({
      name: '@boiled/lambda-user-create',
      scripts: { typecheck: 'tsc --noEmit', lint: 'eslint .', test: 'vitest run --coverage' },
      files: ['a', 'b', 'c'],
    });
    expect(Object.keys((JSON.parse(outcome.text ?? '') as { scripts: object }).scripts)).toEqual(['typecheck', 'lint', 'test']);
    expect(outcome.text?.endsWith('}\n')).toBe(true);
    // Segunda pasada: ya aplicado.
    expect(applyJsonOps(outcome.text ?? '', ops)).toEqual({ status: 'done', reasons: [], notes: [] });
  });

  it('no toca el archivo si una clave no vale lo que valía en el ejemplo', () => {
    const custom = text.replace('"vitest run"', '"vitest run --watch"');
    const outcome = applyJsonOps(custom, ops);
    expect(outcome.status).toBe('skip');
    expect(outcome.reasons).toEqual([`"scripts.test" vale "vitest run --watch" y en el ejemplo valía "vitest run"`]);
    expect(applyJsonOps(text, [{ op: 'set', path: ['name'], value: 'x', isNew: true }]).reasons[0]).toContain('ya existe con otro valor');
    expect(applyJsonOps(text, [{ op: 'set', path: ['nope'], value: 'x', was: 'y' }]).reasons[0]).toContain('no existe la clave "nope"');
    expect(applyJsonOps(text, [{ op: 'delete', path: ['main'], was: 'otro.ts' }]).reasons[0]).toContain('no se borra');
    expect(applyJsonOps(text, [{ op: 'add-item', path: ['name'], item: 'x' }]).reasons[0]).toContain('no es una lista');
    expect(applyJsonOps(text, [{ op: 'set', path: ['__proto__', 'x'], value: 1 }]).reasons[0]).toContain('__proto__');
    // Sin "was" ni "isNew", el valor se impone.
    expect(applyJsonOps(text, [{ op: 'set', path: ['name'], value: 'x' }]).status).toBe('apply');
    // Lo que ya no está, ya está borrado.
    expect(applyJsonOps(text, [{ op: 'delete', path: ['nope'] }, { op: 'remove-item', path: ['files'], item: 'z' }]).status).toBe('done');
  });

  it('rechaza lo que no es JSON (p. ej. un tsconfig con comentarios)', () => {
    expect(applyJsonOps('{\n  // comentario\n  "a": 1\n}\n', ops).reasons).toEqual(['el archivo no es JSON válido (¿tiene comentarios o comas finales?)']);
    expect(applyJsonOps('[1]', ops).status).toBe('skip');
  });

  it('conserva la sangría, el salto final y las listas en una línea', () => {
    const tabs = '{\n\t"extends": "../../tsconfig.base.json",\n\t"include": ["."]\n}';
    const outcome = applyJsonOps(tabs, [{ op: 'add-item', path: ['include'], item: '../types' }]);
    expect(outcome.text).toBe('{\n\t"extends": "../../tsconfig.base.json",\n\t"include": [".", "../types"]\n}');
    expect(stringifyJson({ a: [1, 2], b: { c: [] }, d: {} }, '    ', false)).toBe(JSON.stringify({ a: [1, 2], b: { c: [] }, d: {} }, null, 4));
    expect(stringifyJson({ a: ['x', { y: 1 }] }, '  ', true)).toBe(JSON.stringify({ a: ['x', { y: 1 }] }, null, 2));
  });
});
