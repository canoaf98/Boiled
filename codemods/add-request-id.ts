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
//  - "targets" dice en qué archivos se repite el cambio. El archivo de ejemplo nunca se toca.
//  - Los pasos se aplican en orden. Las líneas se comparan sin mirar la sangría ni los espacios.
//  - "before" y "after" son las líneas vecinas: sirven de ancla y no cambian.
//  - En "find", "before" y "after" puedes escribir {{1}}, {{2}}… = "aquí puede ir cualquier cosa";
//    en "put", {{1}} repite lo que casó.
//  - El nombre del ejemplo ("account-delete") se cambió por marcadores; en cada destino valen su propio nombre:
//      {{name-kebab}} → order-list   {{nameCamel}} → orderList   {{NamePascal}} → OrderList
//      {{name_snake}} → order_list   {{NAME_CONST}} → ORDER_LIST
//  - Si un destino no encaja con seguridad (falta un ancla, o aparece dos veces), NO se toca
//    y sale en la lista "no aplica" con el motivo. Cómo retocar este archivo: docs/CODEMODS.md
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
