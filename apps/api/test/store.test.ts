/** CH125 Compras de una comunidad (docs/CH125-COMUNIDADES-Y-RESPUESTAS.md): la cuota que deja al día, entradas con cupos y pagos. El API local corre con TEST_PAYMENTS. */
import { beforeAll, describe, expect, it } from 'vitest';
import type { CheckInDTO, OrderDTO, StoreDTO, StoreItemDTO, StorePeopleDTO } from '@tiecoms/contracts';
import { boot, call, colleague, fails, live, localDb, mail, messages, ok, phone, signup, type Actor } from './social-help.ts';

// Ana organiza (con Beto de su empresa). Caro y Dani son de otra; Otto, de una tercera. Zoe no está.
const SELLER = { name: 'Gremio de Registro', taxId: '900.000.000-0', address: 'Calle 1 # 2-3, Bogotá', phone: '601 000 0000', email: 'gremio@ejemplo.com', returns: '' };
let ana: Actor, beto: Actor, caro: Actor, dani: Actor, otto: Actor, zoe: Actor, com: string, avisos: string;
/** Con `payNote` se paga por fuera, como en producción; sin instrucciones, el API de pruebas usa el pago de prueba. */
const community = async (who: Actor[], name = 'Gremio', payNote?: string) => {
  const c = await ok(ana, '/communities', { name, memberIds: [beto.id] });
  const token = String((await ok(ana, `/communities/${c.id}/invite`, {})).url).split('/').pop()!;
  for (const a of who) await ok(a, `/invitations/${token}/accept`, {});
  await ok(ana, `/communities/${c.id}/store/settings`, { seller: SELLER, payNote }, 'PUT');
  return c as { id: string; announcementsId: string };
};
beforeAll(async () => {
  [ana, caro, otto, zoe] = [await signup('Ana'), await signup('Caro'), await signup('Otto'), await signup('Zoe')];
  [beto, dani] = [await colleague(ana, 'Beto'), await colleague(caro, 'Dani')];
  ({ id: com, announcementsId: avisos } = await community([caro, dani, otto]));
});
const COP = (n: number) => n * 100;
const YEAR = new Date().getFullYear() + 1;
const soon = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString();
const get = (a: Actor, id = com) => ok<StoreDTO>(a, `/communities/${id}/store`);
const sell = async (extra: object, id = com) => (await ok(ana, `/communities/${id}/store/items`, { kind: 'product', name: 'Camiseta', price: COP(50_000), ...extra })).itemId as string;
const fee = (extra: object = {}, id = com) => sell({ kind: 'fee', name: `Cuota ${YEAR}`, price: COP(630_000), per: 'company', validUntil: `${YEAR}-12-31`, ...extra }, id);
const item = async (a: Actor, itemId: string, id = com): Promise<StoreItemDTO | undefined> => (await get(a, id)).items.find((i) => i.id === itemId);
const buy = async (a: Actor, itemId: string, extra: object = {}): Promise<OrderDTO> => (await ok(a, `/store/items/${itemId}/orders`, extra)).order;
const pay = (a: Actor, orderId: string, approve = true) => ok<{ order: OrderDTO; declined: boolean }>(a, `/store/orders/${orderId}/pay-test`, { approve });
const people = (itemId: string) => ok<StorePeopleDTO>(ana, `/store/items/${itemId}/people`);
const sent = async (a: Actor, orderId: string, yes = true): Promise<OrderDTO> => (await ok(a, `/store/orders/${orderId}/sent`, { sent: yes })).order;
const sql = async (text: string, args: unknown[]) => (await (await import('../src/db.ts')).pool.query(text, args)).rows;
const late = (orderId: string) => sql("UPDATE store_orders SET expires_at = now() - interval '1 minute' WHERE id = $1", [orderId]);
const jobs = async (orderId: string) => (await sql("SELECT payload->>'what' AS what FROM jobs WHERE kind = 'push.store' AND payload->>'orderId' = $1 ORDER BY created_at", [orderId])).map((j: any) => j.what);
const info = async (a: Actor, id = com) => (await boot(a)).workspaces.find((w) => w.id === id)!.community!.store;

describe('la cuota', () => {
  it('sin cuota nadie está atrasado; con ella se ve quién la debe, y quien organiza no se cobra a sí mismo', async () => {
    const c = (await community([caro, dani, otto], 'Con cuota')).id;
    expect((await get(caro, c)).standing).toBeNull();
    expect([await info(caro, c), await info(ana, c)]).toEqual([null, { items: 0, due: 0, waiting: 0 }]);
    const id = await fee({}, c);
    expect(await get(caro, c)).toMatchObject({ canManage: false, payWith: 'test', standing: { active: false, until: null, itemId: id, amount: COP(630_000), currency: 'COP', per: 'company' } });
    expect(await info(caro, c)).toEqual({ items: 1, due: 1 });
    expect((await get(beto, c)).standing).toMatchObject({ active: true, until: `${YEAR}-12-31`, itemId: null });
    expect((await info(beto, c))!.due).toBe(0);
    await fails(beto, 409, `/store/items/${id}/orders`, {});
  });

  it('la paga una persona y queda al día toda su empresa; otra empresa sigue debiendo', async () => {
    const c = (await community([caro, dani, otto], 'Por empresa')).id;
    const id = await fee({}, c);
    const cena = await sell({ kind: 'ticket', name: 'Cena', price: COP(120_000), memberPrice: COP(80_000), startsAt: soon(10) }, c);
    const taller = await sell({ name: 'Taller', price: 0, onlyActive: true }, c);
    expect([(await item(caro, cena, c))!.myPrice, (await item(caro, taller, c))!.state]).toEqual([COP(120_000), 'need_fee']);
    expect((await fails(caro, 409, `/store/items/${taller}/orders`, {})).error.details).toEqual({ reason: 'need_fee' });
    const [d, o] = [await live(dani), await live(otto)];
    const mine = await buy(caro, id, { invoice: { name: 'Caro SAS', taxId: '900123456-1', email: 'facturas@ejemplo.com' } });
    expect(mine).toMatchObject({ status: 'pending', payWith: 'test', number: 1, qty: 1, total: COP(630_000), org: expect.stringContaining('Caro SAS'), code: null });
    expect((await pay(caro, mine.id)).order).toMatchObject({ status: 'paid', paidAt: expect.any(String), expiresAt: null });
    // A su compañera se le quita el aviso sin recargar; a la otra empresa no le llega nada.
    await d.wait((e) => e.type === 'store.updated' && e.communityId === c);
    expect(o.events.some((e: any) => e.type === 'store.updated')).toBe(false);
    d.close(); o.close();
    for (const a of [caro, dani]) {
      expect((await get(a, c)).standing).toMatchObject({ active: true, until: `${YEAR}-12-31` });
      expect([(await item(a, cena, c))!.myPrice, (await item(a, taller, c))!.state, (await item(a, id, c))!.mine]).toEqual([COP(80_000), 'open', 1]);
      expect((await info(a, c))!.due).toBe(0);
    }
    expect((await get(otto, c)).standing).toMatchObject({ active: false });
    expect((await fails(dani, 409, `/store/items/${id}/orders`, {})).error.message).toContain('ya está al día');
    // La compra y los datos de factura los ve quien la hizo y quien administra; su compañera, que la empresa está al día.
    expect((await get(dani, c)).orders).toEqual([]);
    // Con pagos ya no se cambia quién la paga: lo de una empresa pasaría a ser de una sola persona.
    expect((await fails(ana, 409, `/store/items/${id}`, { per: 'person' }, 'PATCH')).error.details).toEqual({ reason: 'has_sales' });
    await ok(ana, `/store/items/${id}`, { per: 'company', description: 'Para todo el año' }, 'PATCH');
    const list = await people(id);
    expect(list).toMatchObject({ paid: 1, owing: 1, item: { stats: { sold: 1, total: COP(630_000), waiting: 0 } } });
    expect(list.people.map((p) => [p.name.split(' ')[0], p.order?.status ?? null, p.order?.invoice?.taxId ?? null])).toEqual([['Caro', 'paid', '900123456-1'], ['Otto', null, null]]);
  });

  it('por persona, cada quien la suya; una del año que viene se puede adelantar', async () => {
    const c = (await community([caro, dani], 'Por persona')).id;
    const id = await fee({ per: 'person', price: COP(100_000) }, c);
    await pay(caro, (await buy(caro, id)).id);
    expect([(await get(caro, c)).standing!.active, (await get(dani, c)).standing!.active, (await get(beto, c)).standing!.active]).toEqual([true, false, false]);
    expect(await people(id)).toMatchObject({ paid: 1, owing: 3 });
    const next = await fee({ name: 'La siguiente', per: 'person', validUntil: `${YEAR + 1}-12-31` }, c);
    expect((await get(caro, c)).standing).toMatchObject({ active: true, until: `${YEAR}-12-31`, itemId: next });
    await pay(caro, (await buy(caro, next)).id);
    expect((await get(caro, c)).standing).toMatchObject({ until: `${YEAR + 1}-12-31`, itemId: null });
  });

  it('recordar: solo a quien la debe, y una vez al día', async () => {
    const c = (await community([caro, dani, otto], 'Recordar')).id;
    const id = await fee({}, c);
    await pay(caro, (await buy(caro, id)).id);
    await fails(caro, 403, `/store/items/${id}/remind`, {});
    const first = (await ok(ana, `/store/items/${id}/remind`, {})).reminded;
    expect(first).toEqual([otto.orgId]);
    expect((await ok(ana, `/store/items/${id}/remind`, {})).reminded).toEqual([]);
    expect((await people(id)).people.find((p) => p.key === otto.orgId)!.remindedAt).toBeTruthy();
    if (localDb) {
      const { pool } = await import('../src/db.ts');
      const { pushStore } = await import('../src/modules/push.ts');
      for (const a of [otto, caro]) await phone(a, `tienda-${a.id}`);
      const { rows } = await pool.query("SELECT payload FROM jobs WHERE kind = 'push.store' AND payload->>'itemId' = $1", [id]);
      expect(rows.map((r) => r.payload)).toEqual([{ what: 'remind', itemId: id, keys: [otto.orgId] }]);
      expect(await pushStore({ what: 'remind', itemId: id, keys: [otto.orgId, caro.orgId] })).toBe(1);
    }
    await fails(ana, 400, `/store/items/${await sell({}, c)}/remind`, {});
  });
});

describe('entradas y cupos', () => {
  it('gratis queda lista de una vez, con su código, y se marca al llegar', async () => {
    const id = await sell({ kind: 'ticket', name: 'Charla', price: 0, startsAt: soon(3), place: 'Auditorio', capacity: 10 });
    const o = await buy(caro, id);
    expect(o).toMatchObject({ status: 'paid', payWith: 'free', total: 0, code: expect.stringMatching(/^[A-HJ-NP-Z2-9]{8}$/), checkedInAt: null });
    expect(await item(otto, id)).toMatchObject({ left: 9, mine: 0 });
    expect((await fails(caro, 409, `/store/items/${id}/orders`, {})).error.message).toContain('Ya tienes');
    const at = `/communities/${com}/store/check-in`;
    await fails(caro, 403, at, { code: o.code });
    await fails(ana, 404, at, { code: 'ZZZZZZZZ' });
    // Se puede escribir en minúsculas y con espacios.
    const come = await ok(ana, at, { code: `${o.code!.slice(0, 4)} ${o.code!.slice(4)}`.toLowerCase() });
    expect(come).toMatchObject({ already: false, order: { userId: caro.id, checkedInAt: expect.any(String) } });
    expect((await ok(ana, at, { code: o.code })).already).toBe(true);
  });

  it('el último cupo es de una sola persona, aunque lo pidan a la vez', async () => {
    const id = await sell({ kind: 'ticket', name: 'Taller chico', price: COP(20_000), startsAt: soon(5), capacity: 2 });
    const all = await Promise.all([beto, caro, dani, otto].map((a) => call(`/store/items/${id}/orders`, { token: a.token, body: {} })));
    expect(all.map((r) => r.status).sort()).toEqual([200, 200, 409, 409]);
    const no = all.find((r) => r.status === 409)!;
    expect(no.json.error).toMatchObject({ message: 'Se agotaron', details: { reason: 'sold_out' } });
    const yes = all.map((r, i) => ({ r, a: [beto, caro, dani, otto][i]! })).filter((x) => x.r.status === 200);
    const out = [beto, caro, dani, otto].find((a) => !yes.some((y) => y.a === a))!;
    expect(await item(out, id)).toMatchObject({ left: 0, state: 'sold_out' });
    // A quien lo tiene apartado no le sale agotado.
    expect(await item(yes[0]!.a, id)).toMatchObject({ state: 'open', pending: { status: 'pending' } });
    // Quien se arrepiente suelta el cupo.
    await fails(yes[0]!.a, 404, `/store/orders/${yes[1]!.r.json.order.id}/cancel`, {});
    await ok(yes[0]!.a, `/store/orders/${yes[0]!.r.json.order.id}/cancel`, {});
    expect(await item(out, id)).toMatchObject({ left: 1, state: 'open' });
    await buy(out, id);
    // Y si se le pasa el tiempo sin pagar, también.
    if (localDb) {
      const { pool } = await import('../src/db.ts');
      await pool.query("UPDATE store_orders SET expires_at = now() - interval '1 minute' WHERE id = $1", [yes[1]!.r.json.order.id]);
      expect(await item(yes[1]!.a, id)).toMatchObject({ left: 1, pending: null });
      await fails(yes[1]!.a, 409, `/store/orders/${yes[1]!.r.json.order.id}/pay-test`, { approve: true });
      expect((await buy(yes[1]!.a, id)).id).not.toBe(yes[1]!.r.json.order.id);
    }
  });

  it('pago rechazado, varios por persona y retomar lo que quedó sin pagar', async () => {
    const id = await sell({ name: 'Gorra', price: COP(35_000), maxEach: 3, capacity: 10 });
    const one = await buy(caro, id, { qty: 2 });
    expect(one).toMatchObject({ qty: 2, unitPrice: COP(35_000), total: COP(70_000) });
    expect((await pay(caro, one.id, false))).toMatchObject({ declined: true, order: { status: 'pending' } });
    // Volver a tocar «Comprar» sigue con la misma; con otra cantidad, es otra y la primera queda sin efecto.
    expect((await buy(caro, id, { qty: 2 })).id).toBe(one.id);
    const three = await buy(caro, id, { qty: 3 });
    expect(three.id).not.toBe(one.id);
    await fails(caro, 409, `/store/orders/${one.id}/pay-test`, { approve: true });
    await fails(dani, 404, `/store/orders/${three.id}/pay-test`, { approve: true });
    await pay(caro, three.id);
    // Pagar dos veces lo mismo no cobra dos veces.
    expect((await pay(caro, three.id)).order).toMatchObject({ id: three.id, status: 'paid' });
    await fails(caro, 409, `/store/items/${id}/orders`, {});
    expect(await item(caro, id)).toMatchObject({ mine: 3, left: 7 });
    // Cambiar el precio no toca lo vendido.
    await ok(ana, `/store/items/${id}`, { price: COP(40_000) }, 'PATCH');
    expect((await get(caro)).orders.find((o) => o.id === three.id)).toMatchObject({ total: COP(105_000) });
    expect((await buy(dani, id)).unitPrice).toBe(COP(40_000));
  });
});

describe('quien administra', () => {
  it('confirma lo que se pagó por fuera, registra a quien no lo pidió y anota devoluciones', async () => {
    const id = await sell({ kind: 'ticket', name: 'Foro', price: COP(90_000), startsAt: soon(20), capacity: 3 });
    const o = await buy(caro, id);
    await fails(caro, 403, `/store/orders/${o.id}/confirm`, {});
    await fails(beto, 404, `/store/orders/${o.id}/confirm`, {});
    const paid = (await ok(ana, `/store/orders/${o.id}/confirm`, { note: 'Transferencia 4411' })).order;
    expect(paid).toMatchObject({ status: 'paid', payWith: 'manual', confirmedBy: ana.id, note: 'Transferencia 4411', code: expect.any(String) });
    // La nota es de quien administra: a quien compró no le llega.
    expect((await get(caro)).orders.find((x) => x.id === o.id)).not.toHaveProperty('note');
    const reg = (await ok(ana, `/store/items/${id}/payments`, { userId: otto.id, note: 'Efectivo' })).order;
    expect(reg).toMatchObject({ userId: otto.id, status: 'paid', number: expect.any(Number) });
    expect((await get(otto)).orders[0]).toMatchObject({ id: reg.id, status: 'paid' });
    await fails(ana, 404, `/store/items/${id}/payments`, { userId: zoe.id });
    expect(await item(dani, id)).toMatchObject({ left: 1 });
    const back = (await ok(ana, `/store/orders/${reg.id}/refund`, { note: 'No pudo ir' })).order;
    expect(back).toMatchObject({ status: 'refunded', paidAt: expect.any(String) });
    expect(await item(dani, id)).toMatchObject({ left: 2 });
    await fails(ana, 409, `/communities/${com}/store/check-in`, { code: reg.code });
    expect((await people(id)).item.stats).toEqual({ sold: 1, total: COP(90_000), waiting: 0 });
    expect((await ok(ana, `/store/orders/${o.id}/invoice`, { sent: true })).order.invoiceSentAt).toBeTruthy();
  });

  it('nadie más ve quién compró; y desde afuera no existe', async () => {
    const id = await sell({ name: 'Libro' });
    const o = await buy(caro, id, { invoice: { name: 'Caro', taxId: '1020304050', email: mail('Caro') } });
    await pay(caro, o.id);
    expect(JSON.stringify(await get(dani))).not.toContain(o.id);
    expect((await get(dani)).items.every((i) => i.stats === undefined)).toBe(true);
    await fails(dani, 403, `/store/items/${id}/people`);
    for (const [path, body, method] of [[`/communities/${com}/store`], [`/store/items/${id}/orders`, {}], [`/store/orders/${o.id}/cancel`, {}], [`/store/items/${id}/people`], [`/store/items/${id}`, { price: 1 }, 'PATCH']] as [string, object?, string?][]) await fails(zoe, 404, path, body, method);
    await fails(dani, 403, `/communities/${com}/store/items`, { kind: 'product', name: 'Mío', price: 1 });
    await fails(dani, 403, `/communities/${com}/store/settings`, { payNote: 'A mi cuenta' }, 'PUT');
  });

  it('nada con precio sin decir quién vende; y cada compra guarda a quién se le compró', async () => {
    const c = (await ok(ana, '/communities', { name: 'Sin vendedor', memberIds: [beto.id] })).id as string, path = `/communities/${c}/store`;
    expect((await get(beto, c)).seller).toBeNull();
    expect((await fails(ana, 409, `${path}/items`, { kind: 'product', name: 'Camiseta', price: COP(50_000) })).error.details).toEqual({ reason: 'need_seller' });
    // Lo gratis no necesita vendedor, hasta que se le pone precio.
    const id = await sell({ name: 'Guía', price: 0 }, c);
    expect(await buy(beto, id)).toMatchObject({ status: 'paid', seller: null });
    await fails(ana, 409, `/store/items/${id}`, { price: COP(20_000) }, 'PATCH');
    for (const x of [{ ...SELLER, phone: '' }, { ...SELLER, email: 'no es' }, { ...SELLER, address: undefined }, { ...SELLER, taxId: '1' }]) await fails(ana, 400, `${path}/settings`, { seller: x }, 'PUT');
    await fails(beto, 403, `${path}/settings`, { seller: SELLER }, 'PUT');
    await ok(ana, `${path}/settings`, { seller: SELLER, payNote: 'Transferencia' }, 'PUT');
    await ok(ana, `/store/items/${id}`, { price: COP(20_000), maxEach: 5 }, 'PATCH');
    // Donde dicen cómo pagarles se paga por fuera, también en local.
    expect(await get(beto, c)).toMatchObject({ seller: SELLER, payNote: 'Transferencia', payWith: 'manual' });
    const o = await buy(beto, id);
    expect(o.seller).toEqual(SELLER);
    // Cambiar solo una cosa no borra la otra, y lo ya comprado conserva a quien vendió.
    await ok(ana, `${path}/settings`, { seller: { ...SELLER, name: 'Otro nombre' } }, 'PUT');
    expect(await get(beto, c)).toMatchObject({ seller: { name: 'Otro nombre' }, payNote: 'Transferencia', orders: [{ id: o.id, seller: { name: SELLER.name } }, { seller: null }] });
  });

  it('avisa en el grupo de avisos con el enlace; lo vendido se pausa, y solo se quita lo que nadie ha pagado', async () => {
    const id = await sell({ kind: 'ticket', name: 'Cena de fin de año', price: COP(120_000), startsAt: `${YEAR}-01-16T00:00:00.000Z`, place: 'Club El Nogal', announce: true });
    const said = (await messages(caro, avisos)).at(-1)!;
    expect(said.authorId).toBe(ana.id);
    expect(said.body).toContain('🎟️ Cena de fin de año · $\u00a0120.000');
    expect(said.body).toContain('Club El Nogal');
    expect(said.body).toContain(`/comunidad/${com}/tienda/${id}`);
    const o = await buy(caro, id);
    await pay(caro, o.id);
    const pend = await buy(dani, id);
    await ok(ana, `/store/items/${id}`, { paused: true }, 'PATCH');
    // Deja de verse, salvo para quien ya la compró o la está pagando.
    expect([(await item(dani, id))!.state, await item(otto, id), (await item(ana, id))!.state]).toEqual(['paused', undefined, 'paused']);
    await fails(otto, 409, `/store/items/${id}/orders`, {});
    // Con alguien que ya pagó no se puede quitar: se perdería la lista de quién compró. Tampoco si se le devolvió.
    const no = async () => expect((await fails(ana, 409, `/store/items/${id}`, { archived: true }, 'PATCH')).error.details).toEqual({ reason: 'has_sales' });
    await no();
    expect((await people(id)).people.map((p) => p.userId)).toContain(caro.id);
    await ok(ana, `/store/orders/${o.id}/refund`, { note: '' });
    await no();
    expect((await get(caro)).orders.find((x) => x.id === o.id)).toMatchObject({ status: 'refunded', itemName: 'Cena de fin de año' });
    const other = await sell({ name: 'Por error' }), left = await buy(dani, other);
    await ok(ana, `/store/items/${other}`, { archived: true }, 'PATCH');
    expect(await item(ana, other)).toBeUndefined();
    await fails(dani, 409, `/store/orders/${left.id}/pay-test`, { approve: true });
    await ok(dani, `/store/orders/${pend.id}/cancel`, {});
  });

  it('lo que no cuadra no se publica', async () => {
    const no = (extra: object) => fails(ana, 400, `/communities/${com}/store/items`, { kind: 'product', name: 'Algo', price: COP(1000), ...extra });
    await no({ kind: 'fee' });
    await no({ kind: 'fee', per: 'person', validUntil: '2020-01-01' });
    await no({ kind: 'ticket' });
    await no({ kind: 'ticket', startsAt: soon(2), endsAt: soon(1) });
    await no({ memberPrice: COP(2000) });
    await no({ price: -1 });
    await no({ price: 10.5 });
  });

  it('en producción no hay pago de prueba, aunque no hayan escrito cómo pagarles', async () => {
    if (!localDb) return;
    // Este proceso no tiene TEST_PAYMENTS: es el mismo código como corre en producción.
    const store = await import('../src/modules/store.ts');
    const id = await sell({ name: 'Por fuera', price: COP(10_000) });
    expect((await store.get(caro.id, com)).payWith).toBe('manual');
    const { order } = await store.order(caro.id, id, { qty: 1, takeOver: false });
    expect(order).toMatchObject({ status: 'pending', payWith: 'manual', sentAt: null });
    await expect(store.payTest(caro.id, order.id, true)).rejects.toMatchObject({ status: 404 });
    await fails(caro, 409, `/store/orders/${order.id}/pay-test`, { approve: true });
  });
});

describe('pagar por fuera', () => {
  let fuera: string;
  beforeAll(async () => { fuera = (await community([caro, dani, otto], 'Por fuera', 'Transferencia a la cuenta del gremio')).id; });
  const cupo = (extra: object = {}) => sell({ kind: 'ticket', name: 'Almuerzo', price: COP(60_000), startsAt: soon(20), capacity: 1, ...extra }, fuera);
  const near = (at: string | null, days: number) => Math.abs(new Date(at!).getTime() - Date.now() - days * 86_400_000) < 60_000;

  it('«Ya pagué» guarda el cupo hasta que contesten; mientras tanto ni se vence ni se borra de un toque', async () => {
    const id = await cupo(), before = (await info(ana, fuera))!.waiting!;
    const o = await buy(caro, id);
    expect(o).toMatchObject({ status: 'pending', payWith: 'manual', sentAt: null });
    expect(near(o.expiresAt, 3)).toBe(true);
    // Pedirla no es haber pagado: a quien administra todavía no le toca nada. Y volver a tocar «Comprar» no alarga el plazo.
    expect((await info(ana, fuera))!.waiting).toBe(before);
    expect((await buy(caro, id)).expiresAt).toBe(o.expiresAt);
    await fails(dani, 404, `/store/orders/${o.id}/sent`, { sent: true });
    await fails(ana, 403, `/store/orders/${o.id}/sent`, { sent: true });
    expect(await sent(caro, o.id)).toMatchObject({ id: o.id, status: 'pending', sentAt: expect.any(String), expiresAt: null });
    expect([(await info(ana, fuera))!.waiting, (await people(id)).item.stats!.waiting]).toEqual([before + 1, 1]);
    expect(await info(caro, fuera)).not.toHaveProperty('waiting');
    if (localDb) {
      await sql("UPDATE store_orders SET created_at = now() - interval '40 days', sent_at = now() - interval '39 days' WHERE id = $1", [o.id]);
      expect(await jobs(o.id)).toEqual(['sent']);
    }
    expect((await fails(otto, 409, `/store/items/${id}/orders`, {})).error.details).toEqual({ reason: 'sold_out' });
    expect((await fails(caro, 409, `/store/items/${id}/orders`, {})).error.details).toEqual({ reason: 'sent', number: o.number });
    expect((await fails(caro, 409, `/store/orders/${o.id}/cancel`, {})).error.details).toEqual({ reason: 'said_paid' });
    // Con una plata en camino tampoco se quita lo que se vende.
    expect((await fails(ana, 409, `/store/items/${id}`, { archived: true }, 'PATCH')).error.details).toEqual({ reason: 'has_waiting', waiting: 1 });
    // Se equivocó de botón.
    expect(await sent(caro, o.id, false)).toMatchObject({ sentAt: null, expiresAt: expect.any(String) });
    await sent(caro, o.id);
    expect((await ok(ana, `/store/orders/${o.id}/confirm`, {})).order).toMatchObject({ status: 'paid', sentAt: null, code: expect.any(String) });
    expect(await sent(caro, o.id)).toMatchObject({ status: 'paid' });
  });

  it('«No llegó»: quien compró lo ve y le avisan; lo que deja uno mismo no estorba', async () => {
    const id = await cupo({ capacity: 5 });
    const o = await sent(caro, (await buy(caro, id)).id);
    await ok(ana, `/store/orders/${o.id}/cancel`, {});
    expect((await get(caro, fuera)).orders.find((x) => x.id === o.id)).toMatchObject({ status: 'cancelled', total: COP(60_000) });
    expect((await fails(caro, 409, `/store/orders/${o.id}/sent`, { sent: true })).error.details).toEqual({ reason: 'order_closed' });
    if (localDb) expect(await jobs(o.id)).toEqual(['sent', 'cancelled']);
    const mine = await buy(caro, id);
    await ok(caro, `/store/orders/${mine.id}/cancel`, {});
    expect((await get(caro, fuera)).orders.some((x) => x.id === mine.id)).toBe(false);
    if (localDb) expect(await jobs(mine.id)).toEqual([]);
  });

  it('se venció y ya había transferido: la compra sigue ahí para decirlo, y quien administra decide', async () => {
    if (!localDb) return;
    const id = await cupo(), o = await buy(caro, id);
    await late(o.id);
    expect((await get(caro, fuera)).orders.find((x) => x.id === o.id)).toMatchObject({ status: 'expired', number: o.number });
    expect((await people(id)).people.map((p) => [p.userId, p.order!.status])).toEqual([[caro.id, 'expired']]);
    // Volver a comprarla la revive con su número: es el que puso en la transferencia.
    expect(await buy(caro, id)).toMatchObject({ id: o.id, number: o.number, status: 'pending' });
    await late(o.id);
    const other = await buy(otto, id);
    expect(await sent(caro, o.id)).toMatchObject({ status: 'pending', sentAt: expect.any(String) });
    expect((await fails(ana, 409, `/store/orders/${o.id}/confirm`, {})).error.details).toEqual({ reason: 'no_room', canForce: true });
    expect((await ok(ana, `/store/orders/${o.id}/confirm`, { force: true })).order.status).toBe('paid');
    expect((await item(otto, id, fuera))!.pending!.id).toBe(other.id);
    // Si compró otra cantidad, la vencida ya no cuenta.
    const more = await sell({ name: 'Libro', price: COP(30_000), maxEach: 3 }, fuera), one = await buy(dani, more);
    await late(one.id);
    const two = await buy(dani, more, { qty: 2 });
    expect((await get(dani, fuera)).orders.filter((x) => x.itemId === more).map((x) => x.id)).toEqual([two.id]);
    await fails(dani, 409, `/store/orders/${one.id}/sent`, { sent: true });
  });

  it('el plazo no pasa de cuando cierra la venta ni de cuando empieza el evento, pero da dos horas para transferir', async () => {
    const at = soon(1), closes = soon(0.5);
    expect((await buy(caro, await cupo({ startsAt: at }))).expiresAt).toBe(at);
    expect((await buy(caro, await cupo({ closesAt: closes }))).expiresAt).toBe(closes);
    expect(near((await buy(caro, await cupo({ startsAt: soon(0.5 / 24) }))).expiresAt, 2 / 24)).toBe(true);
  });

  it('cambiar la cantidad no alarga el plazo', async () => {
    const id = await cupo({ capacity: 10, maxEach: 5 }), o = await buy(caro, id, { qty: 4 });
    if (localDb) await sql("UPDATE store_orders SET expires_at = now() + interval '3 hours' WHERE id = $1", [o.id]);
    const until = (await get(caro, fuera)).orders.find((x) => x.id === o.id)!.expiresAt;
    const two = await buy(caro, id, { qty: 2 });
    expect([two.id === o.id, two.qty, two.expiresAt]).toEqual([false, 2, until]);
  });

  it('de lo que ya se quitó de la tienda no se puede decir «Ya pagué»: nadie lo vería', async () => {
    if (!localDb) return;
    const id = await cupo(), o = await buy(caro, id);
    await late(o.id);
    await ok(ana, `/store/items/${id}`, { archived: true }, 'PATCH');
    expect((await fails(caro, 409, `/store/orders/${o.id}/sent`, { sent: true })).error.details).toEqual({ reason: 'order_closed' });
  });

  it('lo comprado sigue a la mano cuando ya no está a la venta', async () => {
    const c = (await community([caro, otto], 'Ya pasó', 'Transferencia')).id;
    const id = await sell({ kind: 'ticket', name: 'Foro', price: COP(10_000), startsAt: soon(2) }, c), o = await buy(caro, id);
    await ok(ana, `/store/orders/${o.id}/confirm`, {});
    await ok(ana, `/store/items/${id}`, { paused: true }, 'PATCH');
    expect(await item(caro, id, c)).toMatchObject({ state: 'paused', mine: 1 });
    expect(await item(otto, id, c)).toBeUndefined();
    expect([await info(caro, c), await info(otto, c), await info(ana, c)]).toEqual([{ items: 0, due: 0, mine: 1 }, null, { items: 0, due: 0, waiting: 0, all: 1 }]);
    if (!localDb) return;
    // Al otro día del evento también.
    await ok(ana, `/store/items/${id}`, { paused: false }, 'PATCH');
    await sql("UPDATE store_items SET starts_at = now() - interval '1 day' WHERE id = $1", [id]);
    expect([(await item(caro, id, c))!.state, (await get(caro, c)).orders[0]!.code, (await info(caro, c))!.mine, (await info(ana, c))!.all]).toEqual(['closed', expect.any(String), 1, 1]);
  });

  it('registrar dos veces el mismo pago, pasarse del tope o dejar entrar a quien no está al día: se pregunta antes', async () => {
    const id = await sell({ kind: 'ticket', name: 'Cena', price: COP(60_000), startsAt: soon(20), capacity: 2 }, fuera), path = `/store/items/${id}/payments`;
    // Lo que tenía pedido es esto mismo: conserva el número.
    const o = await buy(caro, id);
    expect((await ok(ana, path, { userId: caro.id, note: 'Nequi' })).order).toMatchObject({ id: o.id, number: o.number, status: 'paid', note: 'Nequi' });
    expect((await fails(ana, 409, path, { userId: caro.id })).error.details).toEqual({ reason: 'over_limit', canForce: true, has: 1, max: 1 });
    expect((await ok(ana, path, { userId: caro.id, force: true })).order.id).not.toBe(o.id);
    expect((await fails(ana, 409, path, { userId: otto.id })).error.details).toEqual({ reason: 'no_room', canForce: true });
    const c = (await community([caro], 'Solo al día', 'Transferencia')).id;
    await fee({}, c);
    const taller = await sell({ name: 'Taller', price: COP(5_000), onlyActive: true }, c);
    expect((await fails(ana, 409, `/store/items/${taller}/payments`, { userId: caro.id })).error.details).toEqual({ reason: 'not_active', canForce: true });
    expect((await ok(ana, `/store/items/${taller}/payments`, { userId: caro.id, force: true })).order.status).toBe('paid');
  });

  it('la devolución se le avisa a quien compró', async () => {
    const id = await cupo(), o = await buy(caro, id);
    await ok(ana, `/store/orders/${o.id}/confirm`, {});
    await ok(ana, `/store/orders/${o.id}/refund`, { note: 'Se canceló' });
    if (!localDb) return;
    expect(await jobs(o.id)).toEqual(['paid', 'refunded']);
    const { pushStore } = await import('../src/modules/push.ts');
    for (const a of [caro, ana]) await phone(a, `fuera-${a.id}`);
    expect(await pushStore({ what: 'refunded', orderId: o.id })).toBe(1);
    // Ya no está pagada: ese aviso, si iba tarde, no sale.
    expect(await pushStore({ what: 'paid', orderId: o.id })).toBe(0);
    const s = await sent(dani, (await buy(dani, id)).id);
    expect(await pushStore({ what: 'sent', orderId: s.id })).toBe(1);
  });
});

describe('la cuota, cuando se enreda', () => {
  it('al vencerse sigue al día quien pagó la última hasta que salga la siguiente; quien no pagó, no', async () => {
    if (!localDb) return;
    const c = (await community([caro, otto], 'Se venció')).id;
    const id = await fee({}, c);
    const cena = await sell({ name: 'Cena', price: COP(100), memberPrice: COP(50) }, c), taller = await sell({ name: 'Taller', price: 0, onlyActive: true }, c);
    await pay(caro, (await buy(caro, id)).id);
    await sql("UPDATE store_items SET valid_until = (now() AT TIME ZONE 'America/Bogota')::date - 1 WHERE id = $1", [id]);
    const ayer = (await sql("SELECT to_char((now() AT TIME ZONE 'America/Bogota')::date - 1, 'YYYY-MM-DD') AS d", []))[0].d;
    const none = { until: null, itemId: null, name: null, amount: null, currency: null, per: null };
    expect((await get(caro, c)).standing).toEqual({ active: true, lapsed: null, ...none });
    expect((await get(otto, c)).standing).toEqual({ active: false, lapsed: null, ...none });
    const both = async () => Promise.all([caro, otto].map(async (a) => [(await item(a, cena, c))!.myPrice, (await item(a, taller, c))!.state]));
    expect(await both()).toEqual([[COP(50), 'open'], [COP(100), 'need_fee']]);
    await fails(otto, 409, `/store/items/${taller}/orders`, {});
    // No hay nada que pagar, así que tampoco se le marca una deuda. Y quien organiza nunca la debe.
    expect((await info(otto, c))!.due).toBe(0);
    expect([(await get(beto, c)).standing, (await item(beto, taller, c))!.state]).toEqual([null, 'open']);
    // Preparar la siguiente en pausa no cambia nada; al ponerla a la venta, ahora sí le toca pagar.
    const next = await fee({ name: 'La siguiente' }, c);
    await ok(ana, `/store/items/${next}`, { paused: true }, 'PATCH');
    expect(await both()).toEqual([[COP(50), 'open'], [COP(100), 'need_fee']]);
    await ok(ana, `/store/items/${next}`, { paused: false }, 'PATCH');
    expect((await get(caro, c)).standing).toMatchObject({ active: false, lapsed: ayer, itemId: next });
    expect(await both()).toEqual([[COP(100), 'need_fee'], [COP(100), 'need_fee']]);
    // Una fecha que ya pasó no se puede poner ni al crearla ni después.
    await fails(ana, 400, `/store/items/${next}`, { validUntil: ayer }, 'PATCH');
    // Quitar una cuota que nadie pagó es dejar de cobrar.
    const d = (await community([caro], 'Sin cuota ya')).id, otra = await fee({}, d), solo = await sell({ name: 'Solo', price: 0, onlyActive: true }, d);
    expect((await item(caro, solo, d))!.state).toBe('need_fee');
    await ok(ana, `/store/items/${otra}`, { archived: true }, 'PATCH');
    expect([(await get(caro, d)).standing, (await item(caro, solo, d))!.state]).toEqual([null, 'open']);
  });

  it('dos de la misma empresa no la pagan dos veces', async () => {
    const c = (await community([caro, dani, otto], 'Dos colegas', 'Transferencia')).id, id = await fee({}, c);
    const o = await buy(caro, id);
    expect((await item(dani, id, c))!.payer).toEqual({ name: expect.stringContaining('Caro'), number: o.number, sent: false });
    expect((await item(otto, id, c))!.payer).toBeNull();
    expect((await fails(dani, 409, `/store/items/${id}/orders`, {})).error.details).toMatchObject({ reason: 'colleague', number: o.number, sent: false });
    // Si la va a pagar ella, la otra queda sin efecto y quien la había empezado lo ve.
    const d = await buy(dani, id, { takeOver: true });
    expect((await get(caro, c)).orders).toMatchObject([{ id: o.id, status: 'cancelled' }]);
    await sent(dani, d.id);
    // Con la plata en camino, ya no.
    expect((await fails(caro, 409, `/store/items/${id}/orders`, { takeOver: true })).error.details).toMatchObject({ reason: 'colleague', sent: true });
    expect([(await info(caro, c))!.due, (await info(dani, c))!.due, (await info(otto, c))!.due]).toEqual([0, 0, 1]);
    // A quien ya dijo que pagó no se le insiste.
    expect(await people(id)).toMatchObject({ paid: 0, owing: 1 });
    expect((await ok(ana, `/store/items/${id}/remind`, {})).reminded).toEqual([otto.orgId]);
    if (!localDb) return;
    // Aun así pagaron las dos (una tenía la suya vencida): quien administra ve ambas y no confirma la segunda por encima.
    await sql("UPDATE store_orders SET status = 'expired', closed_by = NULL WHERE id = $1", [o.id]);
    await sent(caro, o.id);
    await ok(ana, `/store/orders/${d.id}/confirm`, {});
    const both = (await people(id)).people.find((p) => p.key === caro.orgId)!;
    expect([both.order!.id, both.others!.map((x) => [x.id, x.sentAt !== null])]).toEqual([d.id, [[o.id, true]]]);
    expect((await fails(ana, 409, `/store/orders/${o.id}/confirm`, {})).error.details).toEqual({ reason: 'covered' });
  });

  it('con dos años a la venta se pide primero el que vence antes; quien pagó el que llega más lejos no debe el otro', async () => {
    const c = (await community([caro, otto], 'Dos años')).id;
    const next = await fee({ name: 'La siguiente', validUntil: `${YEAR + 1}-12-31` }, c), now = await fee({}, c);
    expect((await get(caro, c)).standing).toMatchObject({ active: false, itemId: now });
    await pay(caro, (await buy(caro, next)).id);
    expect((await get(caro, c)).standing).toMatchObject({ active: true, until: `${YEAR + 1}-12-31`, itemId: null });
    await fails(caro, 409, `/store/items/${now}/orders`, {});
    const list = await people(now);
    expect([list.owing, list.people.map((p) => [p.key, p.covered ?? false])]).toEqual([1, expect.arrayContaining([[caro.orgId, true], [otto.orgId, false]])]);
    expect((await ok(ana, `/store/items/${now}/remind`, {})).reminded).toEqual([otto.orgId]);
  });
});

describe('en la puerta', () => {
  it('una entrada para tres deja pasar a tres; la de otro evento no sirve en esta puerta', async () => {
    const [foro, cena] = [await sell({ kind: 'ticket', name: 'Foro', price: 0, startsAt: soon(3), maxEach: 5 }), await sell({ kind: 'ticket', name: 'Cena', price: 0, startsAt: soon(4) })];
    const [three, other] = [await buy(caro, foro, { qty: 3 }), await buy(caro, cena)], at = `/communities/${com}/store/check-in`;
    const come = (extra: object) => ok<CheckInDTO>(ana, at, { code: three.code, itemId: foro, ...extra });
    expect((await fails(ana, 409, at, { code: other.code, itemId: foro })).error).toMatchObject({ details: { reason: 'other_event', name: 'Cena' } });
    expect((await get(caro)).orders.find((o) => o.id === other.id)).toMatchObject({ arrived: 0, checkedInAt: null });
    expect(await come({})).toMatchObject({ already: false, entered: 1, order: { arrived: 1, qty: 3 } });
    expect(await come({ all: true })).toMatchObject({ already: false, entered: 2, order: { arrived: 3 } });
    expect(await come({ all: true })).toMatchObject({ already: true, entered: 0 });
    // Se marcó de más: esas dos vuelven a quedar por entrar, y si se quita la última es como si nadie hubiera llegado.
    await fails(caro, 403, `/store/orders/${three.id}/undo-check-in`, { entered: 1 });
    expect((await ok(ana, `/store/orders/${three.id}/undo-check-in`, { entered: 2 })).order).toMatchObject({ arrived: 1, checkedInAt: expect.any(String) });
    expect((await ok(ana, `/store/orders/${three.id}/undo-check-in`, { entered: 5 })).order).toMatchObject({ arrived: 0, checkedInAt: null });
    expect(await come({ all: true })).toMatchObject({ entered: 3, order: { arrived: 3 } });
    // Quien ya entró no se quita; quien se inscribió gratis y no puede ir suelta el cupo.
    await fails(caro, 409, `/store/orders/${three.id}/cancel`, {});
    await ok(caro, `/store/orders/${other.id}/cancel`, {});
    expect((await get(caro)).orders.some((o) => o.id === other.id)).toBe(false);
    expect((await fails(ana, 409, at, { code: other.code, itemId: cena })).error.details).toEqual({ reason: 'ticket_off' });
    expect((await buy(caro, cena)).status).toBe('paid');
  });
});

describe('cerrar la comunidad, o irse, con compras de por medio', () => {
  const del = (a: Actor, path: string, status = 200) => (status === 200 ? ok(a, path, undefined, 'DELETE') : fails(a, status, path, undefined, 'DELETE'));

  it('con una entrada pagada o una plata en camino no se cierra; con lo demás se pregunta', async () => {
    const c = (await community([caro, otto], 'Por cerrar', 'Transferencia')).id, id = await sell({ kind: 'ticket', name: 'Cena', price: COP(60_000), startsAt: soon(10) }, c), libro = await sell({ name: 'Libro', price: COP(30_000) }, c);
    const o = await sent(caro, (await buy(caro, id)).id);
    expect((await del(ana, `/communities/${c}?force=true`, 409)).error.details).toEqual({ reason: 'store_busy', tickets: 0, waiting: 1 });
    await ok(ana, `/store/orders/${o.id}/confirm`, {});
    expect((await del(ana, `/communities/${c}?force=true`, 409)).error.details).toEqual({ reason: 'store_busy', tickets: 1, waiting: 0 });
    await ok(ana, `/store/orders/${o.id}/refund`, { note: 'Se canceló' });
    await ok(ana, `/store/items/${libro}/payments`, { userId: otto.id });
    expect((await del(ana, `/communities/${c}`, 409)).error.details).toEqual({ reason: 'store_paid', canForce: true, paid: 1 });
    await del(ana, `/communities/${c}?force=true`);
    await fails(caro, 404, `/communities/${c}/store`);
  });

  it('a quien tiene una entrada pagada se le pregunta antes de salir, y a quien la va a sacar también', async () => {
    const c = (await community([caro, otto], 'Irse', 'Transferencia')).id, id = await sell({ kind: 'ticket', name: 'Cena', price: COP(60_000), startsAt: soon(10) }, c);
    for (const a of [caro, otto]) await ok(ana, `/store/items/${id}/payments`, { userId: a.id });
    expect((await del(caro, `/communities/${c}/members/${caro.id}`, 409)).error.details).toEqual({ reason: 'has_purchases', canForce: true, tickets: 1, waiting: 0 });
    await del(caro, `/communities/${c}/members/${caro.id}?force=true`);
    await del(ana, `/communities/${c}/members/${otto.id}`, 409);
    await del(ana, `/communities/${c}/members/${otto.id}?force=true`);
    // La entrada sigue sirviendo en la puerta: ya la pagaron.
    expect((await people(id)).people.map((p) => p.order!.status)).toEqual(['paid', 'paid']);
  });

  it('la tienda no se hereda por descuido: quien administra sola nombra a alguien antes de irse', async () => {
    const c = (await community([caro, otto], 'Heredar')).id, id = await sell({}, c);
    expect((await del(ana, `/communities/${c}/members/${ana.id}`, 409)).error.details).toEqual({ reason: 'last_admin' });
    await ok(ana, `/communities/${c}/members/${otto.id}/admin`, { admin: true }, 'PUT');
    await del(ana, `/communities/${c}/members/${ana.id}`);
    expect((await get(otto, c)).canManage).toBe(true);
    // Sin nada en la tienda se hereda solo, y a quien le toca le avisan.
    const d = (await community([caro], 'Sin tienda')).id;
    await del(beto, `/communities/${d}/members/${beto.id}`);
    await del(ana, `/communities/${d}/members/${ana.id}`);
    expect((await get(caro, d)).canManage).toBe(true);
    if (!localDb) return;
    expect((await sql("SELECT payload FROM jobs WHERE kind = 'push.group_join' AND payload->>'userId' = $1 AND payload->>'what' = 'lead'", [caro.id])).length).toBe(1);
    const { pushGroupJoin } = await import('../src/modules/push.ts'), announcements = (await boot(caro)).workspaces.find((w) => w.id === d)!.community!.announcementsId!;
    await phone(caro, `lead-${caro.id}`);
    expect(await pushGroupJoin('lead', announcements, caro.id)).toBeGreaterThan(0);
    // Si para entonces ya la lleva otra persona, no sale.
    expect(await pushGroupJoin('lead', announcements, ana.id)).toBe(0);
    void id;
  });
});
