import { historicalPerson } from './historical-author.ts';

/** A badge is derived only from the scoped historical identity, never a name. */
export function historicalAuthorLabel(language: string): string {
  return language.toLowerCase().startsWith('en') ? 'Historical author' : 'Autor histórico';
}
export function HistoricalAuthorBadge({ value, authorId, language }: { value: unknown; authorId: string; language: string }) {
  if (!historicalPerson(value, authorId)) return null;
  return <span className="small muted historical-author-badge" data-testid="historical-author-badge">{historicalAuthorLabel(language)}</span>;
}

type HistoricalRolesValue = {
  ownerId?: string;
  assigneeIds?: string[];
  reviewRequestedBy?: string;
  claimedBy?: string;
  actors: { id: string; name: string; kind: 'agent' }[];
};
/** Read-only source roles. They never become live assignments or actions. */
export function HistoricalRoles({ value, language, fallback }: { value: HistoricalRolesValue; language: string; fallback: (id: string) => string }) {
  if (!value.actors.length) return null;
  const english = language.toLowerCase().startsWith('en');
  const label = (es: string, en: string) => english ? en : es;
  const name = (id: string) => value.actors.find((a) => a.id === id)?.name ?? fallback(id);
  return <div className="small muted" data-testid="historical-nonoperative">
    {value.ownerId && <div>{label('Titular histórico', 'Historical owner')}: {name(value.ownerId)}</div>}
    {!!value.assigneeIds?.length && <div>{label('Responsables históricos', 'Historical assignees')}: {value.assigneeIds.map(name).join(', ')}</div>}
    {value.reviewRequestedBy && <div>{label('Revisión solicitada por (histórico)', 'Review requested by (historical)')}: {name(value.reviewRequestedBy)}</div>}
    {value.claimedBy && <div>{label('Reserva histórica de trabajo', 'Historical work claim')}: {name(value.claimedBy)}</div>}
  </div>;
}
