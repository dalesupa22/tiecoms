import { askMine, type BoardCardDTO, type BoardDTO, type MessageDTO, type PollDTO } from '@tiecoms/contracts';

/**
 * En vivo un mensaje llega igual para todos. Lo mío —qué voté y en qué voy con lo que me piden— se calcula con los nombres
 * que trae; si no los trae (voto secreto, grupo muy grande), se conserva lo que ya sabía este dispositivo.
 */
export function withOwn(m: MessageDTO, before: MessageDTO | undefined, meId: string | undefined): MessageDTO {
  if (!meId || (!m.poll && !m.ask)) return m;
  const out = { ...m };
  if (m.poll && m.poll.mine === undefined) {
    const named = m.poll.options.some((o) => o.voterIds);
    out.poll = { ...m.poll, mine: named ? m.poll.options.filter((o) => o.voterIds?.includes(meId)).map((o) => o.id) : before?.poll?.mine ?? [] };
  }
  if (m.ask && m.ask.mine === undefined) out.ask = { ...m.ask, mine: !m.ask.people && before?.ask ? before.ask.mine ?? null : askMine(m.ask, m.authorId, meId) };
  return out;
}

/** La encuesta como queda con mi voto, para mostrarla antes de que conteste el servidor. Si el resultado aún no sale, solo lo mío. */
export function pollAfterVote(poll: PollDTO, optionIds: string[], meId?: string): PollDTO {
  const had = poll.mine ?? [];
  return {
    ...poll, mine: optionIds, voters: Math.max(0, poll.voters + Number(optionIds.length > 0) - Number(had.length > 0)),
    options: poll.options.map((o) => ({
      ...o, votes: poll.hidden ? o.votes : Math.max(0, o.votes + Number(optionIds.includes(o.id)) - Number(had.includes(o.id))),
      ...(o.voterIds && meId ? { voterIds: optionIds.includes(o.id) ? [...new Set([...o.voterIds, meId])] : o.voterIds.filter((x) => x !== meId) } : {}),
    })),
  };
}

/**
 * Votar con varios toques seguidos. Cada toque lleva la lista completa: al servidor va uno a la vez y, de los que esperan, solo el
 * último (dos en camino podrían llegar en otro orden). Lo que conteste o falle uno que ya no es el último no se pinta.
 */
export class PollTurns {
  private going = new Map<string, { turn: number; want: string[]; sure: string[]; line: Promise<unknown> }>();
  /** Lo que acabo de tocar y el servidor aún no confirma. */
  want(id: string) { return this.going.get(id)?.want; }
  /** La encuesta que llega de la red, con ese toque encima. */
  over(id: string, poll: PollDTO, meId?: string): PollDTO { const ids = this.want(id); return ids ? pollAfterVote(poll, ids, meId) : poll; }
  /** `had`: mi voto de antes. `paint` lo muestra. Devuelve lo que contestó el servidor, o null si después hubo otro toque. */
  vote<T>(id: string, had: string[], ids: string[], paint: (ids: string[]) => void, send: () => Promise<T>): Promise<T | null> {
    const v = this.going.get(id) ?? { turn: 0, want: ids, sure: had, line: Promise.resolve() };
    const turn = ++v.turn, last = () => v.turn === turn && this.going.delete(id);
    v.want = ids;
    this.going.set(id, v);
    paint(ids);
    const mine = v.line.then(async () => {
      if (v.turn !== turn) return null;
      try { const r = await send(); v.sure = ids; return last() ? r : null; }
      catch (e) { if (!last()) return null; paint(v.sure); throw e; }
    });
    v.line = mine.catch(() => {});
    return mine;
  }
}

/** El tablero con la tarjeta ya movida: delante de `beforeId`, o al final de la columna. */
export function cardMoved(b: Pick<BoardDTO, 'cards' | 'columns'>, cardId: string, columnId: string, beforeId: string | null): BoardCardDTO[] {
  const card = b.cards.find((c) => c.id === cardId);
  if (!card || beforeId === cardId) return b.cards;
  const done = b.columns.find((c) => c.id === columnId)?.done ?? false;
  const moved = { ...card, columnId, doneAt: done ? card.doneAt ?? new Date().toISOString() : null };
  const rest = b.cards.filter((c) => c.id !== cardId);
  const at = beforeId ? rest.findIndex((c) => c.id === beforeId && c.columnId === columnId) : -1;
  return at < 0 ? [...rest, moved] : [...rest.slice(0, at), moved, ...rest.slice(at)];
}
