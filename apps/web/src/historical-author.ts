import type { PersonDTO } from '@tiecoms/contracts';

/** Read-only author representation carried by an authorized event/message. */
export function historicalPerson(value: unknown, expectedId: string): PersonDTO | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const a = value as { id?: unknown; name?: unknown; kind?: unknown };
  if (a.id !== expectedId || a.kind !== 'agent' || typeof a.name !== 'string' || !a.name.trim()) return undefined;
  return { id: expectedId, name: a.name, kind: 'agent', orgId: null, title: null, area: null, guest: false, guestUntil: null };
}

/** Historical identities are for attribution only, never a DM recipient. */
export function mayContactAuthor(value: unknown, authorId: string): boolean {
  return !historicalPerson(value, authorId);
}
