/** Ninguna llave que vaya en la dirección queda escrita en los registros. Sin base ni API. */
import { describe, expect, it } from 'vitest';
import { safeRequestPath } from '../src/log-safety.ts';

const KEY = 'LLAVE_de-prueba_0123456789';
describe('lo que se anota de cada petición', () => {
  it.each([
    ['/api/v1/auth/signup/confirm/', ''], ['/api/v1/auth/password/reset/', ''], ['/api/v1/invitations/', ''], ['/api/v1/invitations/', '/accept'], ['/api/v1/org-invitations/', ''],
    ['/api/v1/file-links/', ''], ['/api/v1/file-links/', '/file'], ['/api/v1/call-links/', '/join'], ['/api/v1/booking/', ''], ['/api/v1/booking/', '/cancel'], ['/api/v1/booking/', '/reschedule'],
  ])('%s…%s: se tapa la llave y se conserva a dónde iba', (path, then) => {
    expect(safeRequestPath(`${path}${KEY}${then}`)).toBe(`${path}[redacted]${then}`);
    expect(safeRequestPath(`${path}${KEY}${then}?lang=es&t=${KEY}`)).toBe(`${path}[redacted]${then}`);
    // Escrita a medias, con la ruta codificada o con más pedazos después, tampoco.
    for (const raw of [`${path.replace('v1', '%761')}${KEY}${then}`, `${path}${KEY}%ZZ`, `${path}${KEY}/otra/${KEY}`, `${path}algo%2F${KEY}`, `https://chaggu.example${path}${KEY}`, `${path.toUpperCase()}${KEY}`]) expect(safeRequestPath(raw)).not.toContain(KEY);
  });
  it('lo que no lleva llave queda como llegó', () => {
    for (const path of ['/api/v1/auth/signup/confirm', '/api/v1/auth/password/forgot', '/api/v1/auth/password/reset', '/api/v1/workspaces/1/invitations/2/resend', '/api/v1/booking/pages', '/api/v1/booking/pages/12', '/api/v1/booking/bookings/12/cancel', '/api/v1/bootstrap']) expect(safeRequestPath(path)).toBe(path);
    expect(safeRequestPath('/api/v1/auth/google/callback?code=x&state=y')).toBe('/api/v1/auth/google/callback');
    expect(safeRequestPath(undefined)).toBeUndefined();
  });
  it('de un chat o un mensaje se anota qué se hizo, no en cuál: con la hora y la IP delataría a quien escribe en anónimo', () => {
    const id = '0a9a9a9a-0000-4000-8000-0000000000a1';
    expect(safeRequestPath(`/api/v1/conversations/${id}/topics?x=1`)).toBe('/api/v1/conversations/:id/topics');
    expect(safeRequestPath(`/api/v1/messages/${id}/topic`)).toBe('/api/v1/messages/:id/topic');
    expect(safeRequestPath(`/api/v1/conversations/${id}`)).toBe('/api/v1/conversations/:id');
    expect(safeRequestPath('/api/v1/conversations')).toBe('/api/v1/conversations');
  });
  it('la carga de archivos de una IA lleva dos llaves', () => { expect(safeRequestPath(`/api/mcp/uploads/${KEY}/${KEY}`)).toBe('/api/mcp/uploads/[redacted]'); });
});
