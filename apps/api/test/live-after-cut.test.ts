/**
 * Los mensajes en vivo vuelven solos después de un corte de la base (CH125 · realtime.ts). RDS se reinicia, cambia de máquina o se
 * corta la red: el API se reconectaba y decía estar sano, pero nadie volvía a recibir un mensaje sin recargar.
 * Corta las conexiones del adaptador en la base de esta prueba: que sea local y que nadie más la use a la vez.
 */
import pg from 'pg';
import { expect, it } from 'vitest';
import { live, localDb, send, signup, colleague, group } from './social-help.ts';

it.runIf(localDb)('llegan después de varios cortes seguidos', async () => {
  const db = new pg.Client({ connectionString: process.env.DATABASE_URL }), ana = await signup('Ana Corte'), beto = await colleague(ana, 'Beto Corte'), g = await group(ana, 'Corte', [beto]);
  await db.connect();
  const app = await live(beto);
  try {
    for (const turn of ['antes', 'uno', 'dos', 'tres']) {
      if (turn !== 'antes') {
        expect((await db.query("SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = current_database() AND application_name = 'tiecoms-sio-adapter'")).rowCount).toBeGreaterThan(0);
        // El adaptador espera entre 1 y 3 segundos antes de reconectarse.
        await new Promise((r) => setTimeout(r, 4000));
      }
      await send(ana, g, `vuelta ${turn}`);
      await app.wait((e) => e.type === 'message.created' && e.message.body === `vuelta ${turn}`, 6000);
    }
  } finally { app.close(); await db.end(); }
}, 60_000);
