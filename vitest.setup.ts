// Preparación de las pruebas de React (*.test.tsx).
// 1) Añade a `expect` los matchers de DOM: toBeInTheDocument, toHaveTextContent…
import '@testing-library/jest-dom/vitest';
import { cleanup } from '@testing-library/react';
import { afterEach } from 'vitest';

// 2) Desmonta lo renderizado tras cada prueba para que no se mezclen entre sí.
afterEach(() => {
  cleanup();
});
