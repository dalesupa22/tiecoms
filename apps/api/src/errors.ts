export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string, public details?: unknown) {
    super(message);
  }
}

/** «Publicación no encontrada», «Mensajes no encontrados»: concuerda con lo que se buscaba. */
const lost = (what: string) => {
  const word = what.replace(/^Es[ae] /, '').split(' ')[0]!, female = what.startsWith('Esa ') || /^(?:Foto|Imagen)$|(?:a|ión|ud|dad)$/.test(word) && word !== 'Tema';
  return `${what} no encontrad${female ? 'a' : 'o'}${/[aeo]s$/.test(word) ? 's' : ''}`;
};
export const notFound = (what = 'Recurso') => new ApiError(404, 'not_found', lost(what));
/** Cuando hay algo mejor que decir que «no encontrado»: la frase va tal cual. */
export const notFoundBecause = (message: string) => new ApiError(404, 'not_found', message);
/** Las tareas (antes «asuntos») son femeninas: «Tarea no encontrada». */
export const taskNotFound = () => new ApiError(404, 'not_found', 'Tarea no encontrada');
export const forbidden = (msg = 'No tienes acceso a este recurso', details?: Record<string, unknown>) => new ApiError(403, 'forbidden', msg, details);
export const badRequest = (msg: string, details?: unknown) => new ApiError(400, 'bad_request', msg, details);
export const conflict = (msg: string, details?: Record<string, unknown>) => new ApiError(409, 'conflict', msg, details);
export const unauthorized = (msg = 'Sesión inválida o vencida') => new ApiError(401, 'unauthorized', msg);
/** Mensaje de una sola vista: no se edita, reenvía, fija ni convierte en tarea (docs/TANDA-1.7.md §7). */
export const viewOnceConflict = () => new ApiError(409, 'view_once', 'Los mensajes de una sola vista no se pueden editar, reenviar, fijar ni convertir en tarea');
