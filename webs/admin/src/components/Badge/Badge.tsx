export interface BadgeProps {
  label: string;
  count?: number;
}

export function Badge({ label, count }: BadgeProps) {
  return <div data-testid="Badge">{label}</div>;
}
