import { describe, expect, it } from 'vitest';
import { createApiEvent } from '@boiled/shared';
import { handler } from './index.ts';

describe('order-list', () => {
  it('responde 200 con el resultado', async () => {
    const event = createApiEvent({ httpMethod: 'GET', queryStringParameters: { id: '1' } });

    const res = await handler(event);

    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body)).toEqual({ lambda: 'order-list', query: { id: '1' } });
  });

  it('responde 405 si el método no es GET', async () => {
    const res = await handler(createApiEvent({ httpMethod: 'POST' }));

    expect(res.statusCode).toBe(405);
    expect(JSON.parse(res.body).error.message).toContain('Método no permitido');
  });

  // TODO: añade una prueba por cada caso de tu lógica.
});
