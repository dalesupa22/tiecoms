/** Diagnóstico y recuperación de borrados personales, reservado al operador SSH. */
import { randomUUID } from 'node:crypto';
import { pool } from './db.ts';
import { deletePersonalObject, getObject, objectKey, PERSONAL, putObject } from './storage.ts';

try {
  const command = process.argv[2] ?? 'status';
  if (command === 'status') {
    const { rows } = await pool.query(
      `SELECT id, payload->>'fileId' AS file_id, attempts, run_at, done_at, failed_at, last_error
        FROM jobs WHERE kind = 'account.delete_file' AND done_at IS NULL ORDER BY created_at LIMIT 100`,
    );
    console.log(JSON.stringify(rows, null, 2));
  } else if (command === 'retry-failed') {
    const { rowCount } = await pool.query(
      `UPDATE jobs SET failed_at = NULL, attempts = 0, run_at = now(), locked_until = NULL, last_error = NULL
        WHERE kind = 'account.delete_file' AND done_at IS NULL AND failed_at IS NOT NULL`,
    );
    console.log(JSON.stringify({ requeued: rowCount }));
  } else if (command === 'probe') {
    // Se revisan todos los prefijos, aunque falle el primero: el permiso se da por prefijo.
    const left: string[] = [];
    for (const prefix of PERSONAL) {
      const key = objectKey(`${prefix}deletion-probe-${randomUUID()}.txt`);
      try {
        await putObject(key, Buffer.from('chaggu storage deletion verification'), 'text/plain');
        await deletePersonalObject(key);
        const gone = await getObject(key).then(() => false, (e) => { if (e?.name === 'NoSuchKey' || e?.$metadata?.httpStatusCode === 404) return true; throw e; });
        if (!gone) throw new Error('el objeto sigue disponible después de DeleteObject');
      } catch (e: any) { left.push(prefix); console.error(`${prefix} no se pudo borrar (${e?.message || e?.code || e?.name}). Queda ${key}`); }
    }
    if (left.length) throw new Error(`Falta permiso para borrar en: ${left.join(', ')}`);
    console.log(JSON.stringify({ ok: true, deleted: PERSONAL }));
  } else throw new Error('Uso: deletion.js status|probe|retry-failed');
} catch (e: any) {
  console.error(e?.message ?? 'Error de eliminación');
  process.exitCode = 1;
} finally { await pool.end(); }
