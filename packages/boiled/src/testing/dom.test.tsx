// Comprueba que el entorno de pruebas de React funciona: jsdom, JSX,
// @testing-library/react y los matchers de jest-dom. Si esta prueba falla,
// el problema está en vitest.config.ts o vitest.setup.ts, no en tu componente.
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, it } from 'vitest';

function Counter({ label }: { label: string }) {
  const [count, setCount] = useState(0);
  return (
    <button type="button" onClick={() => setCount(count + 1)}>
      {label}: {count}
    </button>
  );
}

describe('entorno DOM', () => {
  it('renderiza un componente y responde a eventos', async () => {
    render(<Counter label="Clics" />);
    const button = screen.getByRole('button');
    expect(button).toHaveTextContent('Clics: 0');

    await userEvent.click(button);
    expect(button).toHaveTextContent('Clics: 1');
  });

  it('cada prueba empieza con el documento limpio', () => {
    expect(document.body).toBeEmptyDOMElement();
  });
});
