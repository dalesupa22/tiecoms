/**
 * De un texto de confirmar saca la pregunta, que va de título, y lo que la explica, que va debajo (CH125).
 * «¿Salir de Ventas? También sales de sus grupos.» y «Tienes compras vigentes. ¿Salir de todas formas?» quedan igual de claras.
 */
export function question(text: string): { title: string; more: string } {
  const s = text.trim();
  // Lo que va entre comillas (el nombre de una tarea o de un grupo) puede traer sus propios signos.
  let quoted = 0, from = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s[i]!, last = i === s.length - 1 || /\s/.test(s[i + 1]!);
    if (c === '«' || c === '“') quoted++;
    else if (c === '»' || c === '”') quoted = Math.max(0, quoted - 1);
    else if (quoted) continue;
    else if (c === '?' && last) return { title: s.slice(from, i + 1), more: [s.slice(0, from).trim(), s.slice(i + 1).trim()].filter(Boolean).join('\n\n') };
    else if (/[.!…\n]/.test(c) && last) { from = i + 1; while (/\s/.test(s[from] ?? '')) from++; }
  }
  return { title: s, more: '' };
}
