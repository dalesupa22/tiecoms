/** CH125 Tableros de una comunidad (docs/CH125-COMUNIDADES-Y-RESPUESTAS.md): columnas con tarjetas, como cartelera o como trabajo en equipo. */
import { beforeAll, describe, expect, it } from 'vitest';
import type { BoardCardDetailDTO, BoardCardDTO, BoardDTO } from '@tiecoms/contracts';
import { boot, colleague, fails, live, ok, signup, type Actor } from './social-help.ts';

let ana: Actor, beto: Actor, caro: Actor, otto: Actor, com: string;
beforeAll(async () => {
  ana = await signup('Ana');
  [beto, caro] = [await colleague(ana, 'Beto'), await colleague(ana, 'Caro')];
  otto = await signup('Otto');
  com = (await ok(ana, '/communities', { name: 'Gremio', memberIds: [beto.id, caro.id] })).id;
});
const COLUMNS = [{ name: 'Busco', color: '#2563EB' }, { name: 'Ofrezco', color: '#0F766E' }, { name: 'Resuelto', color: '#6B7280', done: true }];
const make = async (extra: object = {}) => (await ok(ana, `/communities/${com}/boards`, { name: 'Busco y ofrezco', icon: '🤝', columns: COLUMNS, ...extra })).boardId as string;
const get = (a: Actor, id: string) => ok<BoardDTO>(a, `/boards/${id}`);
const add = async (a: Actor, id: string, title: string, extra: object = {}): Promise<BoardCardDTO> => (await ok(a, `/boards/${id}/cards`, { title, ...extra })).card;
const move = (a: Actor, card: string, to: object) => ok(a, `/cards/${card}/move`, to);
const titles = async (id: string, column: number) => { const b = await get(ana, id); return b.cards.filter((k) => k.columnId === b.columns[column]!.id).map((k) => k.title); };

describe('tableros', () => {
  it('los arma quien administra y los ve toda la comunidad', async () => {
    await fails(beto, 403, `/communities/${com}/boards`, { name: 'Mío', columns: COLUMNS });
    const id = await make({ description: 'Lo que cada empresa necesita y puede dar' });
    const seen = await get(beto, id);
    expect(seen).toMatchObject({ communityId: com, name: 'Busco y ofrezco', icon: '🤝', posting: 'members', shared: false, canManage: false, canPost: true, cards: [], open: 0, fresh: 0 });
    expect(seen.columns.map((x) => [x.name, x.done])).toEqual([['Busco', false], ['Ofrezco', false], ['Resuelto', true]]);
    expect((await boot(beto)).workspaces.find((w) => w.id === com)!.community!.boards).toContainEqual({ id, name: 'Busco y ofrezco', icon: '🤝', open: 0, fresh: 0 });
    await fails(otto, 404, `/boards/${id}`);
    await fails(otto, 404, `/boards/${id}/cards`, { title: 'Me cuelo' });
  });

  it('publicar: arriba lo más nuevo, con la empresa de quien publica, y a los demás les aparece como nuevo', async () => {
    const id = await make();
    const c = await live(caro);
    const uno = await add(beto, id, 'Busco proveedor de empaques', { body: 'Para 2.000 cajas al mes', link: 'https://ejemplo.com', tag: 'Compras', dueOn: '2027-02-01' });
    expect(uno).toMatchObject({ boardId: id, authorId: beto.id, org: expect.stringContaining('Ana SAS'), tag: 'Compras', dueOn: '2027-02-01', doneAt: null, interested: 0, iAmIn: false, comments: 0 });
    await c.wait((e) => e.type === 'board.updated' && e.boardId === id && e.cardId === uno.id && e.what === 'card');
    c.close();
    const b = await get(ana, id);
    await add(beto, id, 'Ofrezco bodega en Siberia', { columnId: b.columns[1]!.id });
    await add(caro, id, 'Busco contador');
    expect(await titles(id, 0)).toEqual(['Busco contador', 'Busco proveedor de empaques']);
    expect([(await get(ana, id)).fresh, (await get(beto, id)).fresh]).toEqual([3, 1]);
    await ok(ana, `/boards/${id}/seen`, {});
    expect(await get(ana, id)).toMatchObject({ fresh: 0, open: 3 });
    await fails(beto, 400, `/boards/${id}/cards`, { title: 'x', columnId: '00000000-0000-4000-8000-000000000000' });
    await fails(beto, 400, `/boards/${id}/cards`, { title: 'x', link: 'javascript:alert(1)' });
  });

  it('mover y ordenar; lo que llega a la última columna queda resuelto', async () => {
    const id = await make();
    const b = await get(ana, id);
    const [busco, ofrezco, listo] = b.columns.map((x) => x.id) as [string, string, string];
    const [a1, a2, a3] = [await add(beto, id, 'Uno'), await add(beto, id, 'Dos'), await add(beto, id, 'Tres')];
    expect(await titles(id, 0)).toEqual(['Tres', 'Dos', 'Uno']);
    await move(beto, a1.id, { columnId: busco, beforeId: a2.id });
    expect(await titles(id, 0)).toEqual(['Tres', 'Uno', 'Dos']);
    await move(beto, a3.id, { columnId: busco });
    expect(await titles(id, 0)).toEqual(['Uno', 'Dos', 'Tres']);
    // Muchos cambios en el mismo hueco no desordenan.
    for (let i = 0; i < 60; i++) await move(beto, i % 2 ? a1.id : a3.id, { columnId: busco, beforeId: a2.id });
    expect(await titles(id, 0)).toEqual(['Tres', 'Uno', 'Dos']);
    const done = (await move(beto, a2.id, { columnId: listo })).card as BoardCardDTO;
    expect(done).toMatchObject({ columnId: listo, doneAt: expect.any(String) });
    expect((await get(ana, id)).open).toBe(2);
    expect(((await move(beto, a2.id, { columnId: ofrezco })).card as BoardCardDTO).doneAt).toBeNull();
    // Quien no la publicó ni administra no la mueve ni la cambia.
    await fails(caro, 403, `/cards/${a2.id}/move`, { columnId: busco });
    await fails(caro, 403, `/cards/${a2.id}`, { title: 'Otra cosa' }, 'PATCH');
    await fails(caro, 403, `/cards/${a2.id}`, undefined, 'DELETE');
    await move(ana, a2.id, { columnId: busco });
    const otro = await make({ name: 'Otro' });
    await fails(ana, 400, `/cards/${a2.id}/move`, { columnId: (await get(ana, otro)).columns[0]!.id });
  });

  it('en uno de trabajo cualquiera mueve, y se le encarga a alguien de la comunidad', async () => {
    const id = await make({ name: 'Pendientes', shared: true });
    const k = await add(beto, id, 'Reservar el auditorio', { assigneeId: caro.id });
    await fails(beto, 400, `/boards/${id}/cards`, { title: 'x', assigneeId: otto.id });
    const b = await get(caro, id);
    expect(((await move(caro, k.id, { columnId: b.columns[2]!.id })).card as BoardCardDTO).doneAt).toBeTruthy();
    expect((await ok(caro, `/cards/${k.id}`, { title: 'Reservar el auditorio grande', assigneeId: null }, 'PATCH')).card).toMatchObject({ title: 'Reservar el auditorio grande', assigneeId: null });
    // Sigue firmada por quien la publicó, así que se dice quién más la cambió. Encargarla o moverla no es cambiar lo que dice.
    expect((await get(ana, id)).cards[0]).toMatchObject({ authorId: beto.id, editedBy: caro.id });
    expect((await ok(beto, `/cards/${k.id}`, { body: 'Para 40 personas' }, 'PATCH')).card.editedBy).toBeNull();
    expect((await ok(caro, `/cards/${k.id}`, { assigneeId: caro.id }, 'PATCH')).card.editedBy).toBeNull();
    // Quitarla sí es de quien la publicó o de quien administra.
    await fails(caro, 403, `/cards/${k.id}`, undefined, 'DELETE');
  });

  it('me interesa y comentarios: los nombres solo los ve quien publicó y quien administra', async () => {
    const id = await make();
    const k = await add(beto, id, 'Ofrezco descuento en hosting');
    const detail = (a: Actor) => ok<BoardCardDetailDTO>(a, `/cards/${k.id}`);
    expect((await ok(caro, `/cards/${k.id}/interest`, undefined, 'PUT')).card).toMatchObject({ interested: 1, iAmIn: true });
    await ok(caro, `/cards/${k.id}/interest`, undefined, 'PUT');
    await fails(beto, 400, `/cards/${k.id}/interest`, undefined, 'PUT');
    const said = (await ok(caro, `/cards/${k.id}/comments`, { body: '¿Sirve para dos empresas?' })).comment;
    expect(await detail(beto)).toMatchObject({ card: { interested: 1, iAmIn: false, comments: 1 }, interestedIds: [caro.id], comments: [{ id: said.id, authorId: caro.id }] });
    expect((await detail(caro)).interestedIds).toBeUndefined();
    expect((await detail(ana)).interestedIds).toEqual([caro.id]);
    expect((await ok(caro, `/cards/${k.id}/interest`, undefined, 'DELETE')).card).toMatchObject({ interested: 0, iAmIn: false });
    await fails(beto, 403, `/board-comments/${said.id}`, undefined, 'DELETE');
    await ok(caro, `/board-comments/${said.id}`, undefined, 'DELETE');
    expect((await detail(beto)).comments).toEqual([]);
    await fails(otto, 404, `/cards/${k.id}`);
  });

  it('quitar una tarjeta y deshacerlo; publicar solo quien administra', async () => {
    const id = await make({ name: 'Convocatorias', posting: 'admins' });
    expect(await get(beto, id)).toMatchObject({ canPost: false });
    await fails(beto, 403, `/boards/${id}/cards`, { title: 'La mía' });
    const k = await add(ana, id, 'Beca de innovación');
    await ok(ana, `/cards/${k.id}`, undefined, 'DELETE');
    await fails(beto, 404, `/cards/${k.id}`);
    expect((await get(beto, id)).cards).toEqual([]);
    await ok(ana, `/cards/${k.id}/restore`, {});
    expect((await get(beto, id)).cards).toHaveLength(1);
  });

  it('su autor deshace lo que él quitó, no lo que quitó quien administra', async () => {
    const id = await make();
    const k = await add(beto, id, 'Vendo mi escritorio');
    await ok(beto, `/cards/${k.id}`, undefined, 'DELETE');
    await ok(beto, `/cards/${k.id}/restore`, {});
    await ok(ana, `/cards/${k.id}`, undefined, 'DELETE');
    await fails(beto, 403, `/cards/${k.id}/restore`, {});
    expect((await get(beto, id)).cards).toEqual([]);
    await ok(ana, `/cards/${k.id}/restore`, {});
    expect((await get(beto, id)).cards).toHaveLength(1);
  });

  it('cambiar las columnas no pierde tarjetas, y cerrar el tablero lo quita de la lista', async () => {
    const id = await make();
    const b = await get(ana, id);
    const k = await add(beto, id, 'En Ofrezco', { columnId: b.columns[1]!.id });
    // Otra debajo, y una en la columna que se queda.
    for (const [title, column] of [['También en Ofrezco', 1], ['En Busco', 0]] as const) await move(ana, (await add(ana, id, title)).id, { columnId: b.columns[column]!.id });
    await fails(beto, 403, `/boards/${id}`, { name: 'x y z' }, 'PATCH');
    // Se quita «Ofrezco», se renombra la primera y se agrega una nueva antes de la última.
    await ok(ana, `/boards/${id}`, { columns: [{ id: b.columns[0]!.id, name: 'Todo', color: '#2563EB' }, { name: 'En conversación', color: '#C2410C' }, { id: b.columns[2]!.id, name: 'Cerrado', color: '#6B7280', done: true }] }, 'PATCH');
    const after = await get(ana, id);
    expect(after.columns.map((x) => x.name)).toEqual(['Todo', 'En conversación', 'Cerrado']);
    // Pasan al final de la primera, en el orden que traían, y se pueden seguir ordenando.
    expect(await titles(id, 0)).toEqual(['En Busco', 'En Ofrezco', 'También en Ofrezco']);
    await move(ana, after.cards.find((x) => x.title === 'También en Ofrezco')!.id, { columnId: b.columns[0]!.id, beforeId: k.id });
    expect(await titles(id, 0)).toEqual(['En Busco', 'También en Ofrezco', 'En Ofrezco']);
    await fails(ana, 400, `/boards/${id}`, { columns: [{ id: k.id, name: 'De otro lado', color: '#2563EB' }, { name: 'B', color: '#2563EB' }] }, 'PATCH');
    await ok(ana, `/boards/${id}`, { archived: true }, 'PATCH');
    await fails(beto, 404, `/boards/${id}`);
    expect((await boot(beto)).workspaces.find((w) => w.id === com)!.community!.boards!.some((x) => x.id === id)).toBe(false);
  });
});
