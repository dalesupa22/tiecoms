/**
 * Rutas de la edición de documentos que no usan el Bearer de la app:
 *  - /api/v1/office-editor*  la página del editor (web, escritorio y móvil), con el token del documento.
 *  - /wopi/*                 lo llama Collabora por la red interna; nginx NO las publica.
 */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { MAX_ATTACHMENT_BYTES } from '@tiecoms/contracts';
import * as officeEdit from './modules/office-edit.ts';
import { EDITOR_PAGE, editorPageHeaders } from './office-page.ts';

const Token = z.object({ token: z.string().min(20).max(2000) });

export function registerOfficeEdit(app: FastifyInstance) {
  app.get('/api/v1/office-editor', async (_req, reply) => {
    for (const [k, v] of Object.entries(editorPageHeaders(officeEdit.editorOrigin()))) reply.header(k, v);
    return reply.send(EDITOR_PAGE);
  });
  const limit = (max: number) => ({ config: { rateLimit: { max, timeWindow: '1 minute' } } });
  app.post('/api/v1/office-editor/info', limit(60), async (req, reply) => {
    reply.header('cache-control', 'no-store');
    const { token, lang } = Token.extend({ lang: z.enum(['es', 'en']).default('es') }).parse(req.body);
    return officeEdit.editorInfo(token, lang, req.headers.origin);
  });
  app.post('/api/v1/office-editor/status', limit(300), async (req, reply) => {
    reply.header('cache-control', 'no-store');
    return officeEdit.status(Token.parse(req.body).token);
  });
  app.post('/api/v1/office-editor/publish', limit(20), async (req) => {
    const { token, requestId } = Token.extend({ requestId: z.string().min(8).max(50).regex(/^[\w-]+$/) }).parse(req.body);
    return officeEdit.publish(token, requestId);
  });

  app.register(async (wopi) => {
    // El editor manda el documento tal cual: cuerpo crudo, sea cual sea el tipo.
    wopi.removeAllContentTypeParsers();
    wopi.addContentTypeParser('*', { parseAs: 'buffer', bodyLimit: MAX_ATTACHMENT_BYTES }, (_req, body, done) => done(null, body));
    type Req = FastifyRequest<{ Params: { id: string }; Querystring: { access_token?: string } }>;
    const who = (req: Req) => ({ id: z.uuid().parse(req.params.id), token: String(req.query.access_token ?? '') });

    wopi.get('/wopi/files/:id', async (req: Req, reply) => {
      const { id, token } = who(req);
      reply.header('cache-control', 'no-store');
      return officeEdit.checkFileInfo(token, id);
    });
    wopi.get('/wopi/files/:id/contents', async (req: Req, reply) => {
      const { id, token } = who(req);
      return reply.header('cache-control', 'no-store').type('application/octet-stream').send(await officeEdit.getFile(token, id));
    });
    wopi.post('/wopi/files/:id/contents', async (req: Req, reply) => {
      const { id, token } = who(req);
      const out = await officeEdit.putFile(token, id, req.body as Buffer);
      return reply.header('x-wopi-itemversion', String(out.version)).send({ LastModifiedTime: out.modified });
    });
  });
}
