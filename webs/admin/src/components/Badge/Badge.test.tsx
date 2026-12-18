import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { Badge } from './Badge.tsx';

describe('Badge', () => {
  it('se renderiza', () => {
    render(<Badge label={'texto'} />);

    expect(screen.getByTestId('Badge')).toBeInTheDocument();
  });
});
