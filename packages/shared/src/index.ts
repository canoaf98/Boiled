// API pública de @boiled/shared: helpers pequeños para escribir lambdas.
export { errorResponse, HttpError, jsonResponse, parseJsonBody } from './http.ts';
export { withErrorHandling, withLogging } from './wrappers.ts';
export type { AsyncHandler, Logger, WithLoggingOptions } from './wrappers.ts';
export { createApiEvent } from './testing.ts';
