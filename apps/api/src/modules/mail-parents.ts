/**
 * A cuál contesta cada correo de un hilo (docs/CORREO.md › Un hilo es un árbol). Lo dice cada buzón a su modo y sirve para saber qué es de
 * todos y qué va aparte (contracts/mail-tree.ts). `orphan`: contesta a uno que no está aquí, porque no me lo mandaron o ya lo borré.
 */
export interface Parent { parent: string | null; orphan: boolean }

const idsIn = (header: string | null | undefined): string[] => (header ?? '').slice(-20_000).match(/<[^<>\s]{1,500}>/g) ?? [];
/** Gmail: `In-Reply-To` nombra al que contesta y `References`, a todos los de antes, del más viejo al más nuevo. */
export function byHeaders(mails: readonly { id: string; internetId: string | null; inReplyTo: string | null; references?: string | null }[]): Map<string, Parent> {
  const at = new Map(mails.flatMap((m) => idsIn(m.internetId).slice(0, 1).map((i) => [i, m.id] as const)));
  return new Map(mails.map((m) => {
    const named = [...idsIn(m.inReplyTo), ...idsIn(m.references).reverse()], near = named.find((i) => at.has(i) && at.get(i) !== m.id);
    return [m.id, { parent: near ? at.get(near)! : null, orphan: named.length > 0 && !at.has(named[0]!) }];
  }));
}

/** El comienzo de `conversationIndex` es del hilo; cada respuesta le agrega 5 bytes al de su padre. */
const ROOT = 22, STEP = 5;
/** Outlook: `conversationIndex`. Quien contesta desde otro programa empieza uno nuevo, y de ese no se sabe. */
export function byIndex(mails: readonly { id: string; index: string | null | undefined }[]): Map<string, Parent> {
  const hex = (i: string | null | undefined) => (i ? Buffer.from(i, 'base64').toString('hex') : ''), at = new Map(mails.flatMap((m) => (m.index ? [[hex(m.index), m.id] as const] : [])));
  return new Map(mails.map((m) => {
    const own = hex(m.index);
    let parent: string | null = null, orphan = false;
    for (let n = own.length / 2 - STEP, first = true; n >= ROOT && !parent; n -= STEP, first = false) {
      parent = at.get(own.slice(0, n * 2)) ?? null;
      if (first) orphan = !parent;
    }
    return [m.id, { parent, orphan }];
  }));
}
