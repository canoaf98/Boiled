export interface UserCardProps {
  name: string;
  email?: string;
}

export function UserCard({ name, email }: UserCardProps) {
  return <div data-testid="UserCard">{name}</div>;
}
