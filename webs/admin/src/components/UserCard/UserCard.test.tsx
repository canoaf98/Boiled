import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { UserCard } from './UserCard.tsx';

describe('UserCard', () => {
  it('se renderiza', () => {
    render(<UserCard name={'texto'} />);

    expect(screen.getByTestId('UserCard')).toBeInTheDocument();
  });
});
