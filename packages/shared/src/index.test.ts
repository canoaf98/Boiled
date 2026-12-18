import { describe, expect, it, vi } from 'vitest';
import {
  createApiEvent,
  errorResponse,
  HttpError,
  jsonResponse,
  parseJsonBody,
  withErrorHandling,
  withLogging,
} from './index.ts';

describe('jsonResponse', () => {
  it('serializa el cuerpo y añade la cabecera JSON', () => {
    const res = jsonResponse(201, { id: 7 });
    expect(res.statusCode).toBe(201);
    expect(JSON.parse(res.body)).toEqual({ id: 7 });
    expect(res.headers?.['content-type']).toContain('application/json');
  });

  it('permite añadir o reemplazar cabeceras', () => {
    const res = jsonResponse(200, {}, { 'x-traza': 'abc' });
    expect(res.headers?.['x-traza']).toBe('abc');
  });

  it('convierte undefined en null para que el cuerpo siempre sea JSON', () => {
    expect(jsonResponse(200, undefined).body).toBe('null');
  });
});

describe('errorResponse', () => {
  it('usa una forma única para los errores', () => {
    const res = errorResponse(404, 'No existe', { id: 1 });
    expect(JSON.parse(res.body)).toEqual({ error: { message: 'No existe', details: { id: 1 } } });
  });
});

describe('parseJsonBody', () => {
  it('devuelve undefined si no hay cuerpo', () => {
    expect(parseJsonBody(createApiEvent())).toBeUndefined();
  });

  it('parsea un cuerpo JSON', () => {
    expect(parseJsonBody<{ a: number }>(createApiEvent({ body: '{"a":1}' }))).toEqual({ a: 1 });
  });

  it('entiende cuerpos en base64', () => {
    const body = Buffer.from('{"a":2}').toString('base64');
    expect(parseJsonBody(createApiEvent({ body, isBase64Encoded: true }))).toEqual({ a: 2 });
  });

  it('lanza HttpError 400 si el JSON no es válido', () => {
    expect(() => parseJsonBody(createApiEvent({ body: '{no' }))).toThrowError(HttpError);
  });
});

describe('withLogging', () => {
  it('devuelve el mismo resultado y registra inicio y fin', async () => {
    const logger = { info: vi.fn(), error: vi.fn() };
    const handler = withLogging(async (n: number) => n * 2, { name: 'doble', logger });
    await expect(handler(21)).resolves.toBe(42);
    expect(logger.info).toHaveBeenCalledTimes(2);
    expect(logger.info.mock.calls[0]?.[0]).toBe('[doble] inicio');
    expect(logger.error).not.toHaveBeenCalled();
  });

  it('registra el error y lo vuelve a lanzar', async () => {
    const logger = { info: vi.fn(), error: vi.fn() };
    const handler = withLogging(
      async () => {
        throw new Error('falló');
      },
      { logger },
    );
    await expect(handler()).rejects.toThrow('falló');
    expect(logger.error).toHaveBeenCalledOnce();
  });
});

describe('withErrorHandling', () => {
  it('convierte HttpError en su respuesta', async () => {
    const handler = withErrorHandling(async () => {
      throw new HttpError(422, 'Dato no válido');
    });
    const res = await handler();
    expect(res.statusCode).toBe(422);
    expect(JSON.parse(res.body).error.message).toBe('Dato no válido');
  });

  it('responde 500 sin filtrar detalles ante errores inesperados', async () => {
    const handler = withErrorHandling(async () => {
      throw new Error('contraseña de la base de datos');
    });
    const res = await handler();
    expect(res.statusCode).toBe(500);
    expect(res.body).not.toContain('contraseña');
  });

  it('deja pasar las respuestas correctas', async () => {
    const handler = withErrorHandling(async () => jsonResponse(200, { ok: true }));
    expect((await handler()).statusCode).toBe(200);
  });
});
