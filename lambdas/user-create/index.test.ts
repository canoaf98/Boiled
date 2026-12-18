import { describe, expect, it } from 'vitest';
import { createApiEvent } from '@boiled/shared';
import { handler } from './index.ts';

describe('user-create', () => {
  it('responde 201 con el resultado', async () => {
    const event = createApiEvent({ httpMethod: 'POST', body: JSON.stringify({ id: 1 }) });

    const res = await handler(event);

    expect(res.statusCode).toBe(201);
    expect(JSON.parse(res.body)).toEqual({ lambda: 'user-create', input: { id: 1 } });
  });

  it('responde 400 si falta el cuerpo o no es JSON válido', async () => {
    const empty = await handler(createApiEvent({ httpMethod: 'POST' }));
    const broken = await handler(createApiEvent({ httpMethod: 'POST', body: '{no es json' }));

    expect(empty.statusCode).toBe(400);
    expect(broken.statusCode).toBe(400);
  });

  it('responde 405 si el método no es POST', async () => {
    const res = await handler(createApiEvent({ httpMethod: 'GET' }));

    expect(res.statusCode).toBe(405);
    expect(JSON.parse(res.body).error.message).toContain('Método no permitido');
  });

  // TODO: añade una prueba por cada caso de tu lógica.
});
