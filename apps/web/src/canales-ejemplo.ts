/**
 * Datos inventados para el arnés (CH140, ?canales=1): correo, WhatsApp y una relación con mucha gente («Andina Legal»). Ninguna de estas
 * personas, empresas, números ni correos existe. Contesta lo mismo que el servidor, con las mismas reglas (people.ts, mail-chat.ts).
 */
import { answerTo, asksFor, bouncedIn, cleanSnippet, cleanSubject, isMailer, isRecent, isRobot, leftKeys, namedAfter, pendingIn, readThread, reSubject, waDigits, waSame, type AroundQuery, type ContactAddressDTO, type ConversationDTO, type LeftMarkDTO, type MailAroundDTO, type MailBookDTO, type MailListItemDTO, type MailPerson, type MailPersonDTO, type MailProvider, type MailThreadDTO, type MailThreadFullDTO, type MailThreadListDTO, type MessageDTO, type OwedDone, type PersonSaidDTO, type RawMail, type SaidDTO, type WaAroundDTO, type WaBookDTO, type WaMessageDTO, type WaNumberDTO, type WaPersonDTO, type WaSourceDTO, type WaTalkDTO, type WaWithDTO } from '@tiecoms/contracts';
import { client } from './app-client.ts';
import type { TopicDTO } from '@tiecoms/contracts';
import { openTab, rowOf, type Tab } from './canales.ts';
import { teamsDeEjemplo } from './canales-ejemplo-teams.ts';

const H = 3600_000, D = 24 * H, now = Date.now();
const iso = (ago: number) => new Date(now - ago).toISOString();
const AL = 'andinalegal.example', NO = 'notariacentral.example', BS = 'bancodelsur.example', PL = 'laraperitajes.example', XE = 'xertify.example', EN = 'estudionorte.example';

// ---------- La gente ----------
/** id · nombre · cargo · empresa · correo · celulares */
const FOLK: [string, string, string, string, string?, ...string[]][] = [
  ['valeria', 'Valeria Quispe', 'Socia · Contratos', 'andina', `vquispe@${AL}`, '51 987654301', '51 912000101'], ['gonzalo', 'Gonzalo Iturri', 'Socio director', 'andina', `giturri@${AL}`, '51 987654302'],
  ['renzo', 'Renzo Palomino', 'Laboral', 'andina', `rpalomino@${AL}`, '51 987654303'], ['milagros', 'Milagros Arce', 'Marcas y patentes', 'andina', `marce@${AL}`, '51 987654304'],
  ['ximena', 'Ximena Loayza', 'Protección de datos', 'andina', `xloayza@${AL}`], ['alvaro', 'Álvaro Zegarra', 'Tributario', 'andina', `azegarra@${AL}`],
  ['fiorella', 'Fiorella Campos', 'Asistente legal', 'andina', `fcampos@${AL}`, '51 987654307'], ['jorge', 'Jorge Villena', 'Migratorio', 'andina', `jvillena@${AL}`],
  ['paola', 'Paola Ugarte', 'Cumplimiento', 'andina', `pugarte@${AL}`], ['martin', 'Martín Okada', 'Societario', 'andina', `mokada@${AL}`, '51 987654310'],
  ['luciana', 'Luciana Salas', 'Facturación', 'andina', `lsalas@${AL}`], ['sergio', 'Sergio Montalvo', 'Abogado junior', 'andina'], ['ivan', 'Iván Tello', 'Practicante', 'andina'], ['camila', 'Camila Robles', 'Recepción', 'andina'], ['fabian', 'Fabián Cárdenas', 'Contratos', 'andina', `fcardenas@${AL}`, '51 987654311'],
  ['hugo', 'Hugo Paredes', 'Notario', 'notaria', `hparedes@${NO}`], ['lorena', 'Lorena Mesía', 'Escrituras', 'notaria', `lmesia@${NO}`, '51 987654320'],
  ['camilo', 'Camilo Ortiz', 'Comercial', 'xertify', `camilo@${XE}`], ['natalia', 'Natalia Vega', 'Administrativa', 'xertify', `natalia@${XE}`], ['tomas', 'Tomás Rincón', 'Producto', 'xertify'],
];
const P: Record<string, MailPerson> = {
  mateo: { email: `mateo@${EN}`, name: 'Mateo Rivas' }, ana: { email: `ana@${EN}`, name: 'Ana Torres' }, carla: { email: `cartera@${EN}`, name: 'Carla Peña' }, danny: { email: `danny@${XE}`, name: 'Danny Suárez' }, laura: { email: `laura@${XE}`, name: 'Laura Gómez' },
  ...Object.fromEntries(FOLK.flatMap(([id, name, , , email]) => (email ? [[id, { email, name }]] : []))),
  // Solo por correo: no están en chaggu.
  // Ya no trabaja en Andina, según yo. A Bruno le rebotan los correos. A Fabián le cerraron la cuenta.
  susana: { email: `sprieto@${AL}`, name: 'Susana Prieto' }, bruno: { email: `bsalcedo@${AL}`, name: 'Bruno Salcedo' }, rebote: { email: 'mailer-daemon@googlemail.com', name: 'Mail Delivery Subsystem' },
  cobranzas: { email: `cobranzas@${AL}`, name: 'Rocío Baca' }, archivo: { email: `archivo@${AL}`, name: 'Elmer Chuquihuanca' }, karina: { email: `ksoto@${BS}`, name: 'Karina Soto' }, banco2: { email: `dnunez@${BS}`, name: 'Diego Núñez' }, perito: { email: `oscar@${PL}`, name: 'Óscar Lara' },
  ...Object.fromEntries(['Beatriz Alvarado', 'César Injante', 'Doris Mamani', 'Edgar Pozo', 'Flor Ccori', 'Héctor Rengifo', 'Julia Ticona', 'Karen Ríos', 'Lucho Saavedra', 'Nadia Bravo', 'Percy Huanca'].map((name, i) => [`copia${i}`, { email: `${name.split(' ')[0]!.toLowerCase()}.${i}@${AL}`, name }])),
};
type K = string;

// ---------- Los correos ----------
const firma = (k: K) => `Saludos,\n\n*${P[k]!.name}*\n[image: logo] <https://www.example.com>\n<https://www.instagram.com/example/>\n<https://www.linkedin.com/company/example/>\nAv. Siempre Viva 123, piso 4\n`;
interface Row { by: K; to: K[]; cc?: K[]; ago: number; text: string; files?: string[]; react?: boolean; /** A cuál contesta, si no es al anterior. */ re?: number; /** Reenvía ese. */ fwd?: number }
/** Arma los correos como llegan de verdad: con firma y, debajo, lo que contestan o lo que reenvían. */
function hilo(id: string, subject: string, rows: Row[]): RawMail[] {
  const under: string[] = [], out: RawMail[] = [], day = (ago: number) => new Date(now - ago).toLocaleDateString('es-CO', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
  rows.forEach((r, i) => {
    const who = P[r.by]!, up = r.fwd ?? r.re ?? i - 1, prev = under[up] ?? '', old = r.fwd === undefined ? null : out[r.fwd]!;
    const body = old ? `${r.text}\n\n---------- Forwarded message ---------\nDe: ${old.from.name} <${old.from.email}>\nDate: ${day(rows[r.fwd!]!.ago)}\nSubject: ${subject}\nTo: ${old.to.map((p) => `${p.name} <${p.email}>`).join(', ')}\n\n${old.body}`
      : r.react ? `${r.text}\n\n${who.name} reaccionó a través de Gmail\n<https://www.google.com/gmail/about/>\n\n${prev}` : `${r.text}\n\n${firma(r.by)}\n${prev}`;
    under.push(`El ${day(r.ago)}, ${who.name} (<${who.email}>)\nescribió:\n\n${(r.react ? prev : body).split('\n').map((l) => `> ${l}`).join('\n')}`);
    out.push({ id: `${id}-${i}`, at: iso(r.ago), from: who, to: r.to.map((k) => P[k]!), cc: (r.cc ?? []).map((k) => P[k]!), subject: old ? `Fwd: ${subject}` : i ? `Re: ${subject}` : subject, body, files: r.files, parent: out[up]?.id ?? null });
  });
  return out;
}
const copia = Array.from({ length: 11 }, (_, i) => `copia${i}`);
const HILOS: [string, MailProvider, string, Row[]][] = [
  ['cuenta', 'google', 'Cuenta de cobro diciembre · diseño de plantillas', [
    { by: 'mateo', to: ['danny'], ago: 6 * D, text: 'Hola Danny, ¿cómo vas?\n\nTe adjunto la cuenta de cobro de las plantillas. Son dos entregas: la de noviembre y esta.', files: ['Cuenta de cobro 118.pdf'] },
    { by: 'danny', to: ['mateo'], cc: ['laura'], ago: 6 * D - 3 * H, text: 'Hola Mateo, recibida. Sumo a Laura para que la radique hoy mismo.' },
    { by: 'laura', to: ['mateo'], cc: ['danny'], ago: 5 * D, text: 'Hola Mateo, para radicarla me falta el certificado bancario. ¿Me lo mandas?' },
    { by: 'mateo', to: ['laura'], cc: ['danny', 'carla'], ago: 5 * D - 2 * H, text: 'Claro, sumo a Carla de cartera, que lo tiene a la mano.' },
    { by: 'carla', to: ['laura'], cc: ['danny', 'mateo'], ago: 4 * D, text: 'Buen día, Laura. Va el certificado.\n\nEl pago lo pueden hacer en una sola transferencia por las dos entregas.', files: ['Certificado bancario.pdf'] },
    { by: 'danny', to: ['carla'], cc: ['laura', 'mateo'], ago: 4 * D - H, text: '👍', react: true },
    { by: 'laura', to: ['carla'], cc: ['danny', 'mateo'], ago: 20 * H, text: 'Radicada. El pago sale el viernes, les mando el soporte por aquí.' }]],
  ['ajustes', 'microsoft', 'Ajustes a la plantilla final', [
    { by: 'ana', to: ['danny'], cc: ['mateo'], ago: 2 * D, text: 'Danny, el rector pidió que su firma vaya a la derecha y el sello más pequeño.', files: ['Plantilla v4.pdf'] },
    { by: 'danny', to: ['ana'], cc: ['mateo'], ago: 2 * D - 2 * H, text: 'Listo, Ana. Mañana te mando la v5 con los dos cambios.' }]],
  ['acceso', 'google', 'Acceso al portal de pruebas', [{ by: 'mateo', to: ['danny'], ago: 7 * H, text: 'Danny, ¿me ayudas con el acceso al portal? Me pide un código que no me llega.' }]],
  // La relación grande.
  ['marco', 'google', 'Contrato marco 2027 · comentarios a la cláusula 8', [
    { by: 'valeria', to: ['danny'], cc: ['gonzalo', 'camilo'], ago: 9 * D, text: 'Danny, buenas tardes.\n\nRevisamos el borrador. Lo único abierto es la cláusula 8: proponemos un tope de responsabilidad de doce meses de facturación.', files: ['Contrato marco v3.docx'] },
    { by: 'danny', to: ['valeria'], cc: ['gonzalo', 'camilo'], ago: 8 * D, text: 'Hola Valeria. Doce meses nos sirve si queda por fuera la confidencialidad. ¿Lo ven viable?' },
    { by: 'gonzalo', to: ['danny'], cc: ['valeria', 'camilo'], ago: 3 * D, text: 'Es viable. Valeria manda la redacción final esta semana.' },
    { by: 'valeria', to: ['danny'], cc: ['gonzalo', 'camilo'], ago: 26 * H, text: 'Va la versión final con ese cambio. ¿Nos confirmas quién firma por ustedes, para pasarla a la notaría?', files: ['Contrato marco v4.docx', 'Anexo de datos.pdf'] }]],
  // Un hilo que se abre en varios: un reenvío y lo que se habló de él, una copia nueva, y alguien que contesta a uno solo.
  ['ramas', 'google', 'Propuesta de honorarios 2027', [
    { by: 'gonzalo', to: ['danny'], cc: ['valeria'], ago: 3.4 * D, text: 'Danny, va la propuesta de honorarios para 2027. Sube 6 % frente a este año.\n\n¿La revisas con tu equipo y me cuentas?', files: ['Propuesta 2027.pdf'] },
    { by: 'danny', to: ['laura'], ago: 3.3 * D, text: 'Laura, ¿nos alcanza el presupuesto para esto?', fwd: 0 },
    { by: 'valeria', to: ['gonzalo'], cc: ['danny'], ago: 3.2 * D, text: 'Sumo que el valor incluye las consultas de datos, que antes iban aparte.', re: 0 },
    { by: 'laura', to: ['danny'], ago: 3.1 * D, text: 'Alcanza si lo partimos en dos pagos. ¿Se los propones?', re: 1 },
    { by: 'danny', to: ['gonzalo'], cc: ['valeria', 'luciana'], ago: 2.9 * D, text: 'Gonzalo, nos sirve si queda en dos pagos: enero y julio. Copio a Luciana para que lo deje así en la factura.', re: 2 },
    { by: 'luciana', to: ['danny'], cc: ['gonzalo', 'valeria'], ago: 2.2 * D, text: 'Perfecto, quedan dos facturas: la primera sale el 15 de enero.' },
    { by: 'valeria', to: ['danny'], ago: 21 * H, text: 'Danny, esto solo entre los dos: si firman antes del 15, Gonzalo aprueba dejar el mismo valor de este año. ¿Lo ves posible?' }]],
  ['marca', 'google', 'Registro de marca · oposición de un tercero', [
    { by: 'milagros', to: ['danny'], cc: ['fiorella'], ago: 4 * D, text: 'Danny, un tercero presentó oposición a la clase 42. Tenemos 30 días para contestar.\n\n¿Nos mandas pruebas de uso de la marca desde 2024?', files: ['Oposición.pdf'] },
    { by: 'danny', to: ['milagros'], cc: ['fiorella'], ago: 3.5 * D, text: 'Claro. Junto capturas y facturas y te las mando el martes.' }]],
  ['facturas', 'google', 'Facturas pendientes de noviembre', [
    { by: 'luciana', to: ['danny'], cc: ['cobranzas', 'natalia'], ago: 6 * D, text: 'Buen día. Quedan dos facturas de noviembre por pagar: F-2281 y F-2290.', files: ['F-2281.pdf', 'F-2290.pdf'] },
    { by: 'natalia', to: ['luciana'], cc: ['danny', 'cobranzas'], ago: 5 * D, text: 'Hola Luciana, la 2281 salió ayer. La 2290 la reviso hoy.' },
    { by: 'cobranzas', to: ['danny'], cc: ['luciana', 'natalia'], ago: 2 * D, text: 'Seguimos sin ver el pago de la F-2290. ¿Nos ayudan con el comprobante?' }]],
  ['visa', 'microsoft', 'Permiso de trabajo de Tomás', [
    { by: 'jorge', to: ['danny'], ago: 12 * D, text: 'Danny, falta el certificado de antecedentes apostillado para presentar el trámite.' },
    { by: 'danny', to: ['jorge'], ago: 11 * D, text: 'Va adjunto. ¿Cuánto se demoran en responder?', files: ['Antecedentes.pdf'] },
    { by: 'jorge', to: ['danny'], ago: 10 * D, text: 'Unas tres semanas. Te aviso apenas salga. Gracias.' }]],
  ['datos', 'google', 'Anexo de protección de datos', [
    { by: 'ximena', to: ['danny'], cc: ['paola'], ago: 5 * D, text: 'Danny, ¿en qué país quedan alojados los datos? Lo necesito para el anexo.' },
    { by: 'danny', to: ['ximena'], cc: ['paola'], ago: 4.9 * D, text: 'En Estados Unidos, con copia de respaldo en la misma región.' },
    { by: 'ximena', to: ['danny'], cc: ['paola'], ago: 4.8 * D, text: 'Perfecto, gracias.' }]],
  ['escritura', 'google', 'Escritura de constitución · cita', [
    { by: 'lorena', to: ['danny', 'martin'], cc: ['hugo'], ago: 30 * H, text: 'Buenos días. Tenemos cita el jueves 10:00 o el viernes 9:00. ¿Cuál les queda mejor?' }]],
  ['cuentabanco', 'google', 'Apertura de cuenta · documentos', [
    { by: 'karina', to: ['danny', 'martin'], cc: ['banco2', 'alvaro'], ago: 7 * D, text: 'Para abrir la cuenta necesitamos el poder del representante y la vigencia, con menos de 30 días.' },
    { by: 'martin', to: ['karina'], cc: ['danny', 'banco2', 'alvaro'], ago: 6.5 * D, text: 'Karina, los dos salen con la escritura. Te los paso la próxima semana.' }]],
  ['boletin', 'google', 'Cambios tributarios para 2027', [
    { by: 'alvaro', to: ['danny'], cc: ['gonzalo', ...copia], ago: 14 * D, text: 'Les comparto el resumen de los cambios que empiezan en enero. El que más los toca es el de servicios digitales.', files: ['Resumen tributario 2027.pdf'] }]],
  ['poder', 'google', 'Poder para trámites en Registros Públicos', [
    { by: 'susana', to: ['danny'], cc: ['martin'], ago: 47 * D, text: 'Danny, el poder quedó inscrito. Cualquier cosa de aquí en adelante la ve Martín.' }]],
  ['arriendo', 'google', 'Contrato de arriendo de la oficina', [
    { by: 'bruno', to: ['danny'], ago: 70 * D, text: 'Danny, va el contrato de arriendo firmado por el dueño.', files: ['Arriendo.pdf'] },
    { by: 'danny', to: ['bruno'], ago: 8 * D, text: 'Hola Bruno, ¿me ayudas con la renovación? Vence en febrero.' },
    { by: 'rebote', to: ['danny'], ago: 8 * D - 60_000, text: `No se ha encontrado la dirección. Tu mensaje no se ha entregado a bsalcedo@${AL} porque no se ha podido encontrar la dirección o esta no puede recibir correo.` }]],
  ['peritaje', 'google', 'Informe técnico para la oposición', [
    { by: 'perito', to: ['milagros'], cc: ['danny'], ago: 33 * H, text: 'Milagros, el informe queda el lunes. Me falta ver el código fuente de la primera versión.' }]],
];

// ---------- WhatsApp ----------
const CUENTAS: WaSourceDTO[] = [{ id: 'wa1', label: 'Personal', kind: 'personal', status: 'connected', ready: true, sendEnabled: true, phone: '573005550100' }, { id: 'wa3', label: 'Trabajo', kind: 'business', status: 'connected', ready: true, sendEnabled: true, phone: '573005550101' }];
type Wa = [who: string | null, text: string, ago: number];
/** cuenta · número · cómo está guardado · mensajes (null: yo) */
const CHATS: [string, string, string, string | null, Wa[]][] = [
  ['wa1', '573005550110', 'Mateo Rivas', 'mateo', [['m', '¿Ya salió el logo nuevo? Lo necesito para la portada.', 30 * H], [null, 'Sí, te lo paso en un rato.', 29 * H], ['m', 'Buenísimo. ¿Y el usuario del portal, a nombre de quién queda?', 3 * H]]],
  ['wa3', '573005550111', 'Mateo Estudio Norte', 'mateo', [[null, 'Mateo, quedó firmada el acta. Gracias.', 9 * D], ['m', 'Listo, gracias a ti 🙌', 9 * D - H]]],
  ['wa3', '51987654301', 'Valeria Andina', 'valeria', [['v', 'Hola Danny. ¿Tienes cinco minutos hoy para la cláusula 8?', 50 * H], [null, 'Sí, a las 4.', 49 * H], ['v', 'Te acabo de mandar la versión final al correo.', 26 * H], ['v', '¿Quién firma por ustedes?', 25.9 * H]]],
  ['wa1', '51912000101', 'Vale Quispe', 'valeria', [[null, 'Feliz cumpleaños 🎉', 40 * D], ['v', '¡Gracias, Danny!', 40 * D - H]]],
  ['wa3', '51987654302', 'Gonzalo Iturri', 'gonzalo', [['g', 'Danny, ¿vienes a Lima en enero? Me gustaría presentarte al comité.', 3 * D]]],
  ['wa3', '51987654304', 'Milagros Marcas', 'milagros', [[null, 'Milagros, ¿sirven facturas de 2024 como prueba?', 28 * H], ['m', 'Sí, y capturas con fecha también.', 27 * H], [null, 'Perfecto, el martes te las mando.', 26.5 * H]]],
  ['wa3', '51987654307', 'Fiorella Andina', 'fiorella', [['f', 'Ya radiqué los papeles, te paso el cargo.', 5 * H], ['f', '📎 Cargo de recepción.pdf', 5 * H - 60_000]]],
  ['wa3', '51987654320', 'Lorena Notaría', 'lorena', [['l', 'Buenas tardes, ¿pudieron ver las dos fechas?', 4 * H]]],
  ['wa3', '51944000777', 'Rosa · asistente Gonzalo', null, [['r', 'Señor Danny, el doctor Iturri pregunta si la reunión es virtual.', 8 * H]]],
  ['wa3', '51944000666', 'Teresa Andina Pagos', null, [['t', 'Hola Danny, te cuento que ya no trabajo en Andina Legal. Con los pagos sigue Luciana. ¡Gracias por todo!', 2 * D]]],
  ['wa3', '51987654311', 'Fabián Andina', 'fabian', [['f', '¿Me confirmas la reunión del lunes?', 27 * D]]],
  ['wa3', '51944000888', 'Inés Traductora', null, [[null, 'Inés, ¿para cuándo la traducción del poder?', 4 * D], ['i', 'Mañana a mediodía la tiene.', 3.9 * D]]],
  ['wa3', '51944000555', 'Edgar mensajería Andina', null, [['e', 'Dejé el sobre en portería.', 6 * D], [null, 'Gracias, Edgar.', 5.9 * D]]],
  ['wa1', '573005550130', 'Laura Gómez', 'laura', [['l', 'Ya radiqué la cuenta de Mateo.', 21 * H]]],
];
const GRUPOS: [string, string, string, string[], Wa[], string[]][] = [
  ['wa3', '51900100@g.us', 'Andina · urgencias', ['valeria', 'gonzalo', 'renzo', 'fiorella', 'martin', 'milagros'], [['Renzo Palomino', 'El acta del comité quedó firmada, la subo hoy.', 7 * H], ['Valeria Quispe', 'Gracias, Renzo.', 6.9 * H], ['Rosa · asistente Gonzalo', 'El doctor confirma para el jueves.', 6 * H]], ['51944000777']],
  ['wa3', '51900200@g.us', 'Escritura · notaría y Andina', ['martin', 'lorena'], [['Martín Okada', 'Yo llevo los poderes a la notaría.', 28 * H]], ['51944000999']],
  ['wa3', '51900300@g.us', 'Danny y Andina · cierre 2026', [], [['Pilar recepción', 'La sala queda reservada para el martes.', 3 * D]], ['51944000444', '51944000555']],
  ['wa1', '573009990001@g.us', 'Estudio Norte · lanzamiento', ['mateo', 'ana', 'laura'], [['Ana Torres', 'El viernes hacemos la prueba con los 500 registros.', 24 * H], ['Mateo Rivas', 'Listo, seguimos el viernes.', 23 * H]], []],
];

/** El servidor de mentira: contesta lo mismo que /api/v1/mail/…, /whatsapp/with/… y /people/said. */
export async function montarCanales(q: URLSearchParams) {
  const me = P.danny!.email, others = (l: MailPerson[]) => l.filter((p) => p.email !== me), st = client.getState() as any;
  // ---- La relación grande, además de lo que ya trae el arnés ----
  const org = (id: string, name: string, mark: string, colorBg: string, colorFg: string, domain: string) => ({ id, name, mark, colorBg, colorFg, verifiedDomain: domain });
  const organizations = [...st.data.organizations.map((o: any) => (o.id === 'norte' ? { ...o, verifiedDomain: EN } : o.id === 'xertify' ? { ...o, verifiedDomain: XE } : o)), org('andina', 'Andina Legal', 'AL', '#cfe3d8', '#173a2b', AL), org('notaria', 'Notaría Central', 'NC', '#d5dcf0', '#1f2c55', NO)];
  const people = [...st.data.people, ...FOLK.map(([id, name, title, orgId]) => ({ id, name, kind: 'human', orgId, title, area: null, guest: false, guestUntil: null }))];
  // Su empresa le cerró la cuenta: sigue en lo que escribió, pero ya no se le ofrece a nadie.
  const former = people.filter((p: any) => p.id === 'fabian').map((p: any) => ({ ...p, left: { at: iso(24 * D), by: 'company' } })), active = people.filter((p: any) => p.id !== 'fabian');
  const team = FOLK.filter((f) => f[3] === 'andina').map((f) => f[0]), base = st.data.conversations.find((c: any) => c.id === 'piloto');
  const group = (id: string, name: string, memberIds: string[], ago: number, more = {}) => ({ ...base, id, name, workspaceId: 'wsandina', memberIds: ['danny', ...memberIds], createdBy: 'danny', lastMessageAt: iso(ago), lastMessageSeq: 1, lastEventSeq: 1, lastReadSeq: 1, unread: 0, unreadMentions: 0, lastMessagePreview: null, pinnedAt: null, openIssues: 0, ...more });
  const nuevos = [
    group('al-contratos', 'Contratos 2027', ['laura', 'camilo', 'valeria', 'gonzalo', 'fiorella', 'sergio', 'martin', 'fabian'], 90 * 60_000, { lastMessagePreview: 'Sergio: subí el cuadro comparativo.' }),
    group('al-general', 'General', ['laura', 'camilo', 'natalia', 'tomas', ...team], 5 * H, { asks: [{ messageId: 'ask1', messageSeq: 9, authorId: 'paola', kind: 'reply', excerpt: '¿Quién llena el formulario de proveedores? Lo cierran el miércoles.', createdAt: iso(2 * D) }] }),
    group('al-datos', 'Protección de datos', ['tomas', 'ximena', 'paola'], 3 * D), group('al-laboral', 'Laboral y permisos', ['natalia', 'renzo', 'jorge'], 2 * D),
    group('al-escritura', 'Escritura de constitución', ['camilo', 'martin', 'hugo', 'lorena'], 26 * H),
  ];
  const features = { ...st.data.features, mail: true, teams: true };
  const m = (id: string, authorId: string, body: string, ago: number, seq: number, conversationId = 'dm-mateo'): MessageDTO => ({ ...st.conversations['dm-ana'].messages[0], id, conversationId, seq, authorId, body, createdAt: iso(ago), kind: 'text', forwarded: null, attachments: [] });
  const dm = [m('dmm1', 'mateo', '¿Cómo va la plantilla final?', 28 * H, 1), m('dmm2', 'danny', 'Falta un detalle de la firma. Hoy la cierro.', 27.5 * H, 2), m('dmm3', 'mateo', 'Nos vemos el viernes.', 4 * H, 3)];
  const loaded = (messages: MessageDTO[]) => ({ messages, lastEventSeq: messages.length, hasMore: false, loaded: true, loading: false });
  const directo = (id: string) => ({ ...st.data.conversations.find((c: any) => c.id === 'dm-ana'), id: `dm-${id}`, memberIds: ['danny', id], lastMessageAt: iso(20 * D), lastMessagePreview: null, lastMessageSeq: 0, lastEventSeq: 0, lastReadSeq: 0, unread: 0 });
  (client as any).set({
    data: { ...st.data, features, organizations, people: active, former, conversations: [...st.data.conversations.map((x: ConversationDTO) => (x.id === 'dm-mateo' ? { ...x, lastMessageSeq: 3, lastEventSeq: 3, lastReadSeq: 3 } : x)), ...nuevos, { ...directo('renzo'), lastMessageAt: iso(22 * H), lastMessagePreview: '¿Tomás va a trabajar desde Lima o desde Bogotá? Lo necesito para el permiso.', lastMessageSeq: 1, lastEventSeq: 1, lastReadSeq: 1 }, { ...directo('valeria'), lastMessageAt: iso(20 * H), lastMessagePreview: 'Listo, la firma queda para el jueves.', lastMessageSeq: 5, lastEventSeq: 5, lastReadSeq: 5 }, { ...directo('fabian'), lastMessageAt: iso(25 * D), lastMessagePreview: 'Fue un gusto, Danny. Valeria sigue con sus contratos.', lastMessageSeq: 1, lastEventSeq: 1, lastReadSeq: 1 }],
      workspaces: [...st.data.workspaces, { ...st.data.workspaces[0], id: 'wsandina', name: 'Andina Legal', department: null, organizationIds: ['xertify', 'andina', 'notaria'], memberIds: nuevos[1].memberIds }] },
    conversations: { ...st.conversations, 'dm-mateo': loaded(dm), 'dm-valeria': loaded([m('dmv1', 'valeria', 'Danny, dejé los comentarios en el borrador.', 9.2 * D, 1, 'dm-valeria'), { ...m('dmv2', 'danny', 'Gracias. El tope de doce meses lo veo bien.', 8.1 * D, 2, 'dm-valeria'), topicId: 'tv1' }, { ...m('dmv3', 'valeria', '¿Pagan por transferencia o con cheque?', 5 * D, 3, 'dm-valeria'), topicId: 'tv3' }, { ...m('dmv4', 'danny', 'Transferencia, siempre.', 4.9 * D, 4, 'dm-valeria'), topicId: 'tv3' }, { ...m('dmv5', 'valeria', 'Listo, la firma queda para el jueves.', 20 * H, 5, 'dm-valeria'), topicId: 'tv2' }]), 'dm-fabian': loaded([m('dmf1', 'fabian', 'Fue un gusto, Danny. Valeria sigue con sus contratos.', 25 * D, 1, 'dm-fabian')]), 'al-contratos': loaded([m('alc0', 'fabian', 'Les presento a Valeria Quispe: ella sigue con sus contratos.', 26 * D, 0, 'al-contratos'), m('alc1', 'valeria', 'Dejo aquí el contrato marco para que todos lo vean.', 26 * H, 1, 'al-contratos'), m('alc2', 'sergio', 'Subí el cuadro comparativo.', 90 * 60_000, 2, 'al-contratos')]), 'dm-renzo': loaded([m('dmr1', 'renzo', '¿Tomás va a trabajar desde Lima o desde Bogotá? Lo necesito para el permiso.', 22 * H, 1, 'dm-renzo')]), 'al-general': loaded([m('alg1', 'paola', '¿Quién llena el formulario de proveedores? Lo cierran el miércoles.', 2 * D, 1, 'al-general')]),
      ...Object.fromEntries(['al-datos', 'al-laboral', 'al-escritura'].map((x) => [x, loaded([])])) },
  });

  // ---- La libreta: correos y números ----
  const nums: Record<string, string[]> = { mateo: ['573005550110', '573005550111'], laura: ['573005550130'], ...Object.fromEntries(FOLK.map(([id, , , , , ...n]) => [id, n.map((x) => x.replace(/\D/g, ''))])) };
  let contacts: ContactAddressDTO[] = [
    ...['mateo', 'ana', 'laura', ...FOLK.map((f) => f[0])].flatMap((id) => (P[id] ? [{ id: `c-${id}`, personId: id, channel: 'mail' as const, address: P[id]!.email, label: 'work' as const }] : [])),
    ...Object.entries(nums).flatMap(([id, list]) => list.map((address, i) => ({ id: `w-${id}${i}`, personId: id, channel: 'whatsapp' as const, address, label: i ? 'personal' as const : 'work' as const })))];
  const of = (channel: 'mail' | 'whatsapp', id: string) => contacts.filter((c) => c.channel === channel && c.personId === id), whose = (email: string) => contacts.find((c) => c.channel === 'mail' && c.address === email)?.personId ?? null;
  const links: Record<string, Record<string, 'linked' | 'hidden'>> = {}, waLinks: Record<string, Record<string, 'linked' | 'hidden'>> = {};

  // «Ya está», como en el servidor: hasta cuándo se dio por resuelto cada chat, hilo o directo.
  const done = new Map<string, number>(), settled = ({ of, at, undo }: OwedDone) => { const k = of.channel === 'mail' ? of.threadId : of.channel === 'whatsapp' ? key(of.accountId, of.jid) : of.channel === 'teams' ? of.chatId : of.conversationId; if (undo) done.delete(k); else done.set(k, Date.parse(at)); return { ok: true }; };

  // ---- Correo ----
  const raws: Record<string, { provider: MailProvider; me: string; mails: RawMail[] }> = Object.fromEntries(HILOS.map(([id, provider, subject, rows]) => [id, { provider, me, mails: hilo(id, subject, rows) }]));
  // Un hilo de verdad para probar la limpieza: solo si alguien dejó el archivo en este equipo (git no lo ve).
  const raw = await fetch('/privado-local/hilo.json').then((r) => (r.ok && r.headers.get('content-type')?.includes('json') ? r.json() : null)).catch(() => null) as { me: string; mails: RawMail[] } | null;
  if (raw?.mails?.length) { raws.real = { provider: 'google', me: q.get('yo') ?? raw.me, mails: raw.mails }; links.general = { real: 'linked' }; }
  const hidden = new Map<string, MailPerson[]>(), dom = (e: string) => e.split('@')[1], all = (l: RawMail[]) => { const by = new Map<string, MailPerson>(); for (const x of l) for (const p of [x.from, ...x.to, ...x.cc]) if (!by.has(p.email)) by.set(p.email, p); return [...by.values()]; };
  // Los archivos de un correo: los que trae el ejemplo, y los que uno manda.
  const blobs = new Map<string, Blob>(), type = (name: string) => (/\.pdf$/i.test(name) ? 'application/pdf' : /\.docx$/i.test(name) ? 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' : /\.(png|jpe?g|svg)$/i.test(name) ? 'image/svg+xml' : 'application/octet-stream');
  const files = (b: { id: string; files: string[] }) => b.files.map((name, n) => { const mine = blobs.get(`${b.id}/${n}`); return { id: name, name, contentType: mine?.type || type(name), size: mine?.size ?? 90_000, n }; });
  const full = (id: string): MailThreadFullDTO => {
    const th = raws[id]!, home = (e: string) => dom(e) === dom(th.me), read = readThread(th.mails, (e) => e === th.me), items = read.items.map((b) => ({ ...b, files: files(b), ...(hidden.get(b.id)?.length ? { bcc: hidden.get(b.id) } : {}), mine: b.from.email === th.me, ours: home(b.from.email) }));
    const circles = [read.tree.main, ...read.tree.asides].map((c) => {
      const who = answerTo(read.tree, c, home), end = items.find((i) => i.id === c.last!.id), owed = !!end && !end.mine && !end.ours && isRecent(end.at) && Date.parse(end.at) > (done.get(id) ?? 0) && end.to.some((p) => home(p.email)) && asksFor(end.text);
      return { id: c.id, people: c.people, of: c.of, ...(c.fwd ? { fwd: true as const } : {}), reply: who && { ...who, subject: reSubject(c.base!.subject) }, owed, ...(owed ? { ask: end!.id } : {}), lastId: c.mails.at(-1)!.id };
    }), front = circles.find((c) => c.id === read.tree.front)!;
    return { provider: th.provider, id, accountEmail: th.me, subject: cleanSubject(th.mails[0]!.subject), mails: th.mails.length, people: others(all(th.mails)).filter((p) => !isMailer(p.email)), cut: false, lastId: circles[0]!.lastId, items, owed: circles.some((c) => c.owed), reply: front.reply,
      ...(circles.length > 1 ? { circles } : front.ask ? { ask: front.ask } : {}), ...(front.id ? { front: front.id } : {}) };
  };
  /** Su renglón en una lista: de un hilo con apartes, solo la parte donde está esa gente. */
  const head = (id: string, linked = false, who?: readonly string[]): MailThreadDTO => {
    const f = full(id), near = f.circles?.filter((c) => !who || c.people.some((p) => who.includes(p.email))), here = f.circles && (near!.length ? near! : f.circles).map((c) => c.id);
    return rowOf({ provider: f.provider, id, accountEmail: f.accountEmail, subject: f.subject, mails: f.mails, people: f.people, last: { from: null, mine: false, ours: false, snippet: '', at: '' }, unread: false, owed: false, ...(here ? { here } : {}), ...(linked ? { linked } : {}) }, f);
  };
  const bouncedOf = (ids: string[]) => ids.flatMap((id) => raws[id]!.mails.flatMap((x) => bouncedIn(x.from.email, x.body).map((email) => ({ email, at: x.at }))));
  const byDate = (l: MailThreadDTO[]) => l.sort((a, b) => b.last.at.localeCompare(a.last.at)), page = { next: null, failed: [], accounts: 2 };
  const find = (chat: string | null, who: string[], min: number): MailThreadListDTO => {
    const by = who.map((id) => of('mail', id).map((c) => c.address)).filter((l) => l.length), put = chat ? links[chat] ?? {} : {};
    const auto = Object.keys(raws).filter((id) => !put[id] && by.length >= min && by.filter((l) => all(raws[id]!.mails).some((p) => l.includes(p.email))).length >= min);
    return { ...page, threads: byDate([...Object.keys(put).filter((id) => put[id] === 'linked').map((id) => head(id, true)), ...auto.map((id) => head(id, false, by.flat()))]), known: by.length, others: who.length, bounced: bouncedOf(auto) };
  };
  const mailAround = (x: AroundQuery): MailAroundDTO => {
    const domains = (x.orgs ?? []).flatMap((id) => organizations.find((o: any) => o.id === id)?.verifiedDomain ?? []), known = new Set((x.people ?? []).filter((id) => people.find((p) => p.id === id)?.orgId !== 'xertify').flatMap((id) => of('mail', id).map((c) => c.address)));
    const ids = Object.keys(raws).filter((id) => id !== 'real' && all(raws[id]!.mails).some((p) => known.has(p.email) || domains.includes(dom(p.email)))), by = new Map<string, MailPersonDTO>();
    for (const id of ids) { const f = full(id); for (const p of f.people) {
      if (isRobot(p.email)) continue;
      const row = by.get(p.email) ?? { email: p.email, name: p.name, personId: whose(p.email), ours: dom(p.email) === XE, threads: 0, said: null }, end = f.items.filter((i) => i.from.email === p.email).at(-1);
      row.threads++; if (end && (!row.said || end.at > row.said.at)) row.said = { at: end.at, snippet: end.text, subject: f.subject, provider: f.provider, threadId: id };
      by.set(p.email, row);
    } }
    return { ...page, threads: byDate(ids.map((id) => head(id, false, all(raws[id]!.mails).map((p) => p.email).filter((e) => known.has(e) || domains.includes(dom(e)!))))), people: [...by.values()], domains, known: known.size, others: (x.people ?? []).length, bounced: bouncedOf(ids) };
  };

  // ---- WhatsApp ----
  const msgs: Record<string, WaMessageDTO[]> = {}, key = (a: string, jid: string) => `${a}|${jid}`;
  const say = (l: Wa[], id: string, group: boolean): WaMessageDTO[] => l.map(([who, body, ago], i) => ({ id: `${id}-${i}`, fromMe: who === null, author: group ? who : null, ...(group && who ? { authorPhone: nums[people.find((p) => p.name === who)?.id ?? '']?.[0] } : {}), kind: body.startsWith('📎') ? 'document' : 'text', body, sentAt: iso(ago), ...(body.startsWith('📎') ? { media: { status: 'pending' } } : {}) }) as WaMessageDTO);
  for (const [a, phone, , , l] of CHATS) msgs[key(a, `${phone}@s.whatsapp.net`)] = say(l, phone, false);
  for (const [a, jid, , , l] of GRUPOS) msgs[key(a, jid)] = say(l, jid, true);
  const src = (id: string) => { const a = CUENTAS.find((x) => x.id === id)!; return { accountId: a.id, accountLabel: a.label, accountKind: a.kind, accountStatus: a.status, sendEnabled: a.sendEnabled }; };
  const last = (k: string) => { const x = msgs[k]!.at(-1)!; return { mine: x.fromMe, author: x.author, kind: x.kind, text: x.body, at: x.sentAt }; };
  const heard = (k: string) => { const x = msgs[k]!.findLast((m) => !m.fromMe); return x ? { at: x.sentAt, text: x.body } : null; };
  const owes = (k: string, name: string) => { const x = pendingIn(msgs[k]!.map((m) => ({ mine: m.fromMe, at: m.sentAt, text: m.body, body: m.body })).reverse(), [name], done.get(k)); return x && { at: x.at, text: x.body }; };
  const talk = ([a, phone, name, person]: (typeof CHATS)[number]): WaTalkDTO => { const jid = `${phone}@s.whatsapp.net`, k = key(a, jid), who = contacts.find((c) => c.channel === 'whatsapp' && c.address === phone)?.personId ?? person; return { ...src(a), jid, name, isGroup: false, participants: null, phone, personId: who, unread: 0, last: last(k), heard: heard(k), owed: owes(k, name) }; };
  const room = ([a, jid, name, who]: (typeof GRUPOS)[number], common = 0): WaTalkDTO => ({ ...src(a), jid, name, isGroup: true, participants: who.length + 3, phone: null, personId: null, unread: 0, last: last(key(a, jid)), heard: null, owed: null, common });
  const newest = (l: WaTalkDTO[]) => l.sort((a, b) => (b.last?.at ?? '').localeCompare(a.last?.at ?? ''));
  const numbers = (ids: string[]): WaNumberDTO[] => ids.flatMap((id) => of('whatsapp', id).map(({ id: n, address, label }) => ({ id: n, personId: id, address, label })));
  const waWith = (who: string[], chat: ConversationDTO | null): WaWithDTO => {
    const list = numbers(who), has = new Set(list.flatMap((n) => waSame(n.address))), put = chat ? waLinks[chat.id] ?? {} : {}, state = (x: WaTalkDTO) => put[key(x.accountId, x.jid)];
    const mine = CHATS.map(talk).filter((x) => has.has(x.phone!)), rooms = GRUPOS.map((g) => room(g, g[3].filter((id) => who.includes(id)).length));
    const direct = !chat || chat.kind === 'direct', linked = [...CHATS.map(talk), ...rooms].filter((x) => state(x) === 'linked').map((x) => ({ ...x, linked: true }));
    return { accounts: CUENTAS, numbers: list, chats: newest([...linked, ...(direct ? mine.filter((x) => !state(x)) : [])]), groups: rooms.filter((x) => !state(x) && x.common! >= (direct && !chat ? 1 : 2) && (!chat || chat.kind !== 'direct')) };
  };
  // De qué empresa es quien no está en chaggu, según yo; y lo que dije que no era.
  const firms = new Map([['51944000777', 'andina'], ['51944000666', 'andina']]), roomsOf = new Map<string, string>(), nope = new Set<string>();
  const waAround = (x: AroundQuery): WaAroundDTO => {
    const who = new Set(x.people ?? []), orgs = x.orgs ?? [], rooms = GRUPOS.filter((g) => g[3].filter((id) => who.has(id)).length >= 2 || orgs.includes(roomsOf.get(g[1]) ?? '')), extra = new Set(rooms.flatMap((g) => g[5]));
    const chats = CHATS.filter((c) => (c[3] ? who.has(c[3]) : extra.has(c[1]) || orgs.includes(firms.get(c[1]) ?? ''))).map(talk), rows = new Map<string, WaPersonDTO>(), only = orgs.length === 1 ? st.data.organizations.find((o: any) => o.id === orgs[0])?.name as string | undefined : undefined;
    const maybe = !only ? [] : [...GRUPOS.filter((g) => !rooms.includes(g) && namedAfter(g[2], only, true)).map((g) => ({ ref: g[1], accountId: g[0], jid: g[1], name: g[2], isGroup: true, participants: g[3].length + g[5].length + 1, at: last(key(g[0], g[1])).at })),
      ...CHATS.filter((c) => !c[3] && !firms.has(c[1]) && !extra.has(c[1]) && namedAfter(c[2], only)).map((c) => ({ ref: c[1], accountId: c[0], jid: `${c[1]}@s.whatsapp.net`, name: c[2], isGroup: false, participants: null, at: last(key(c[0], `${c[1]}@s.whatsapp.net`)).at }))].filter((m) => !nope.has(`${orgs[0]}|${m.ref}`));
    const add = (phone: string, name: string | null, personId: string | null) => { const row = rows.get(phone) ?? { phone, name, personId, orgId: personId ? null : firms.get(phone) ?? null, chat: null, said: null, groups: 0 }; rows.set(phone, row); return row; };
    for (const c of chats) { const row = add(c.phone!, c.name, c.personId), l = msgs[key(c.accountId, c.jid)]!.filter((y) => !y.fromMe).at(-1); row.chat = { accountId: c.accountId, jid: c.jid }; if (l) row.said = { at: l.sentAt, text: l.body, accountId: c.accountId, jid: c.jid, group: null }; }
    for (const [a, jid, name, members, , more] of rooms) for (const phone of [...members.flatMap((id) => nums[id]?.[0] ?? []), ...more]) {
      const id = members.find((y) => nums[y]?.[0] === phone) ?? null, row = add(phone, people.find((p) => p.id === id)?.name ?? CHATS.find((c) => c[1] === phone)?.[2] ?? null, id), l = msgs[key(a, jid)]!.filter((y) => y.author === row.name).at(-1);
      row.groups++; if (l && (!row.said || l.sentAt > row.said.at)) row.said = { at: l.sentAt, text: l.body, accountId: a, jid, group: name };
    }
    return { accounts: CUENTAS, people: [...rows.values()], chats: newest(chats), groups: newest(rooms.map((g) => room(g))), ...(maybe.length ? { maybe } : {}) };
  };
  const SAID: Record<string, [string, string, number]> = { valeria: ['al-contratos', 'Dejo aquí el contrato marco para que todos lo vean.', 26 * H], sergio: ['al-contratos', 'Subí el cuadro comparativo.', 90 * 60_000], paola: ['al-general', '¿Quién llena el formulario de proveedores? Lo cierran el miércoles.', 2 * D], renzo: ['al-laboral', 'El permiso de Tomás ya está en trámite.', 2 * D],
    camilo: ['al-contratos', 'Le paso la v4 a gerencia.', 25 * H], natalia: ['al-laboral', 'Mandé los antecedentes.', 3 * D], ivan: ['al-general', 'Buenas, soy el nuevo practicante.', 60 * D], camila: ['al-general', 'Iván Tello ya no trabaja con nosotros. Lo de la biblioteca me lo piden a mí.', 3 * D], fabian: ['al-contratos', 'Les presento a Valeria Quispe: ella sigue con sus contratos.', 26 * D], hugo: ['al-escritura', 'La minuta está conforme.', 27 * H], mateo: ['dm-mateo', 'Nos vemos el viernes.', 4 * H], ana: ['general', 'Mañana llego a las 8 con el diseñador.', 90 * 60_000], laura: ['general', 'Les dejo la guía de marca', 100 * 60_000] };
  /** Lo que me escribieron en el directo y sigue sin respuesta, aunque después hayan escrito en un grupo. */
  const ASKED: typeof SAID = { renzo: ['dm-renzo', '¿Tomás va a trabajar desde Lima o desde Bogotá? Lo necesito para el permiso.', 22 * H] };
  const saidOf = (personId: string, s?: (typeof SAID)[string]) => (s ? { messageId: `s-${personId}-${s[0]}`, seq: 1, authorId: personId, body: s[1], deleted: false, createdAt: iso(s[2]), conversationId: s[0] } as unknown as SaidDTO : null);
  const peopleSaid = (x: AroundQuery): PersonSaidDTO[] => (x.people ?? []).map((personId) => { const w = saidOf(personId, ASKED[personId]); return { personId, said: saidOf(personId, SAID[personId]), owed: w && Date.parse(w.createdAt) > (done.get(w.conversationId) ?? 0) ? w : null }; });
  (client as any).sendWhatsApp = async (a: string, jid: string, text: string) => { await new Promise((r) => setTimeout(r, Number(q.get('envio') ?? 700))); if (q.get('falla') === '1') return { id: 'o1', status: 'failed', error: 'WhatsApp no respondió.' }; const l = msgs[key(a, jid)]!; l.push({ id: crypto.randomUUID(), fromMe: true, author: null, kind: 'text', body: text, sentAt: new Date().toISOString() } as WaMessageDTO); return { id: 'o1', status: 'sent' }; };
  // El directo con alguien se crea al escribirle, como en el servidor.
  (client as any).openDirect = async (userId: string) => { const data = client.getState().data!, had = data.conversations.find((c) => c.kind === 'direct' && c.memberIds.includes(userId)); if (had) return { id: had.id }; const c = directo(userId); (client as any).set({ data: { ...data, conversations: [...data.conversations, c] }, conversations: { ...client.getState().conversations, [c.id]: loaded([]) } }); return { id: c.id }; };

  // Lo que uno manda: con archivos no pasa por `request`. `?falla=1`: no sale, para ver cómo se dice.
  const who = (e: string) => Object.values(P).find((p) => p.email === e) ?? { email: e, name: null }, slow = Number(q.get('envio') ?? 700), fails = q.get('falla') === '1';
  const keep = (id: string, l: readonly { blob: Blob }[] = []) => l.forEach((f, n) => blobs.set(`${id}/${n}`, f.blob));
  const sendMail = (n: any, list: readonly { name: string; blob: Blob }[] = []) => { const id = `n${Date.now()}`, mid = crypto.randomUUID(); raws[id] = { provider: n.provider, me, mails: [{ id: mid, at: new Date().toISOString(), from: P.danny!, to: n.to.map(who), cc: (n.cc ?? []).map(who), subject: n.subject, body: n.body, files: list.map((f) => f.name) }] }; if (n.bcc?.length) hidden.set(mid, n.bcc.map(who)); keep(mid, list); return { ok: true, threadId: id }; };
  const replyTo = (id: string, n: any, list: readonly { name: string; blob: Blob }[] = []) => { const x = raws[id]!, f = full(id), mid = crypto.randomUUID(), on = n.on === undefined ? f.front ?? null : n.on === null ? null : f.items.find((i) => i.id === n.on)?.aside ?? null, c = f.circles?.find((y) => y.id === on) ?? { reply: f.reply, lastId: f.lastId }; x.mails = [...x.mails, { id: mid, at: new Date().toISOString(), from: { email: x.me, name: 'Danny Suárez' }, to: n.to?.map(who) ?? c.reply!.to, cc: n.cc?.map(who) ?? c.reply!.cc, subject: f.subject, body: n.body, files: list.map((y) => y.name), parent: c.lastId }]; if (n.bcc?.length) hidden.set(mid, n.bcc.map(who)); keep(mid, list); };
  const upload = async (on?: (p: number) => void) => { for (const p of [0, .35, .8, 1]) { on?.(p); await new Promise((r) => setTimeout(r, slow / 4)); } if (fails) throw new Error('El buzón no respondió. Intenta otra vez.'); };
  (client as any).sendNewMail = async (n: any, list?: readonly { name: string; blob: Blob }[], on?: (p: number) => void) => { await upload(on); return sendMail(n, list); };
  (client as any).replyMailThread = async (_p: MailProvider, id: string, n: any, list?: readonly { name: string; blob: Blob }[], on?: (p: number) => void) => { await upload(on); replyTo(id, n, list); };
  const oldBlob = (client as any).fetchBlob; (client as any).fetchBlob = async (path: string) => { const x = /^\/mail\/messages\/\w+\/([\w-]+)\/files\/(\d+)/.exec(path); return x ? blobs.get(`${x[1]}/${x[2]}`) ?? new Blob(['%PDF-1.4'], { type: 'application/pdf' }) : oldBlob(path); };
  // Temas dentro de un chat que además tiene canales: el caso más cargado.
  const tema = (id: string, conversationId: string, name: string, icon: string, color: TopicDTO['color'], position: number): TopicDTO => ({ id, conversationId, name, icon, color, position, archivedAt: null, createdBy: 'danny', createdAt: iso(20 * D), updatedAt: iso(20 * D) } as TopicDTO);
  const temas: Record<string, TopicDTO[]> = { 'dm-valeria': [tema('tv1', 'dm-valeria', 'Contrato marco', '📄', 'blue', 0), tema('tv2', 'dm-valeria', 'Firma y notaría', '✍️', 'green', 1), tema('tv3', 'dm-valeria', 'Pagos', '💰', 'yellow', 2)], 'al-contratos': ([['Contrato marco', '📄', 'blue'], ['Anexos', '📎', 'violet'], ['Pagos', '💰', 'yellow'], ['Firma y notaría', '✍️', 'green'], ['Auditoría', '🔎', 'orange'], ['Urgentes', '🐛', 'red']] as const).map(([name, icon, color], n) => tema(`tc${n + 1}`, 'al-contratos', name, icon, color, n)) };
  const marks = new Map<string, LeftMarkDTO>([[`m:sprieto@${AL}`, { key: `m:sprieto@${AL}`, state: 'gone', at: iso(40 * D) }]]);
  let prefs: object = { sections: [], conversations: {} };
  const teams = teamsDeEjemplo(q, { me, conv: (id) => convOf(id), done });
  const before = client.request.bind(client), convOf = (id: string) => client.getState().data!.conversations.find((x) => x.id === id)!, notMe = (c: ConversationDTO) => c.memberIds.filter((x) => x !== 'danny'), wait = Number(q.get('demora') ?? 0);
  // Lo que se le pide al servidor, para poder mirar que abrir un chat no pida de más: `__pedidos` en la consola.
  const asked: { path: string; at: number }[] = ((globalThis as any).__pedidos = []);
  (client as any).request = async (path: string, init: { method?: string; json?: any } = {}) => {
    asked.push({ path, at: Math.round(performance.now()) });
    if (wait) await new Promise((r) => setTimeout(r, wait));
    const [, app, where, id, extra] = /^\/(mail|whatsapp)\/with(?:\/(person|chat|many|contacts))?(?:\/([\w-]+))?(?:\/(\w+))?/.exec(path) ?? [], th = /^\/mail\/threads\/\w+\/([\w-]+)(\/reply)?/.exec(path), c = /^\/mail\/contacts(?:\/([\w-]+))?$/.exec(path), wam = /^\/whatsapp\/chats\/([\w-]+)\/([^/]+)\/messages/.exec(path);
    const tp = /^\/conversations\/([\w-]+)\/topics$/.exec(path); if (tp && temas[tp[1]!]) return { topics: temas[tp[1]!] };
    const there = await teams(path, init); if (there !== undefined) return there;
    if (path === '/me/personal-preferences') return prefs = { ...prefs, ...init.json };
    if (path === '/people/said') return { people: peopleSaid(init.json) };
    if (path === '/people/done') return settled(init.json);
    if (path === '/people/left') {
      if (init.json) for (const k of leftKeys(init.json)) if (init.json.state === 'none') marks.delete(k); else marks.set(k, { key: k, state: init.json.state, at: init.json.at ?? new Date().toISOString() });
      return { marks: [...marks.values()] };
    }
    if (path.startsWith('/events?')) return { events: Object.values(client.getState().events) };
    if (path.startsWith('/issues?')) return { issues: Object.values(client.getState().issues) };
    if (path === '/mail/connections') return { connections: [{ provider: 'google', label: 'Gmail', available: true, status: 'active', accountEmail: me, accounts: [{ id: 'g1', email: me, status: 'active' }] }, { provider: 'microsoft', label: 'Outlook', available: true, status: 'active', accountEmail: 'danny@outlook.example', accounts: [{ id: 'm1', email: 'danny@outlook.example', status: 'active' }] }] };
    if (path === '/mail/send') return sendMail(init.json);
    if (app === 'whatsapp') {
      if (!where) return { accounts: CUENTAS.length, people: [...new Set(CHATS.map((x) => talk(x).personId).filter(Boolean))] as string[], chats: Object.keys(waLinks).filter((k) => Object.values(waLinks[k]!).includes('linked')) } satisfies WaBookDTO;
      if (where === 'many') return waAround(init.json);
      if (where === 'org') { const { ref, orgId, state } = init.json, by = ref.includes('@') ? roomsOf : firms; if (state === 'in') by.set(ref, orgId); else by.delete(ref); if (state === 'out') nope.add(`${orgId}|${ref}`); else nope.delete(`${orgId}|${ref}`); return { ok: true }; }
      if (where === 'contacts') { const w = decodeURIComponent(path.split('q=')[1] ?? '').toLowerCase(); return { people: [...CHATS.map(([a, phone, name]) => ({ phone, name, accountLabel: src(a).accountLabel, lastAt: last(key(a, `${phone}@s.whatsapp.net`)).at })), { phone: '573005550199', name: 'Ana T. diseño', accountLabel: 'Personal', lastAt: null }].filter((x) => x.name.toLowerCase().includes(w) || x.phone.includes(w.replace(/\D/g, '') || '¿')) }; }
      if (extra === 'suggest') return { suggestions: id === 'ana' && !of('whatsapp', 'ana').length ? [{ phone: '573005550199', name: 'Ana T. diseño' }] : [] };
      if (extra === 'link') { const l = (waLinks[id!] ??= {}), k = key(init.json.accountId, init.json.jid); if (init.json.state) l[k] = init.json.state; else delete l[k]; return { ok: true }; }
      return where === 'person' ? { ...waWith([id!], null), groups: GRUPOS.filter((g) => g[3].includes(id!)).map((g) => room(g)) } : waWith(notMe(convOf(id!)), convOf(id!));
    }
    if (wam && msgs[key(wam[1]!, decodeURIComponent(wam[2]!))]) return { messages: [...msgs[key(wam[1]!, decodeURIComponent(wam[2]!))]!], hasMore: false };
    if (app === 'mail') {
      if (where === 'many') return mailAround(init.json);
      if (extra === 'suggest') return { added: [], suggestions: id === 'mateo' && !contacts.some((x) => x.address === 'mateo.rivas@outlook.example') ? [{ name: 'Mateo Rivas', email: 'mateo.rivas@outlook.example' }] : [] };
      if (extra === 'link') { const l = (links[id!] ??= {}); if (init.json.state) l[init.json.threadId] = init.json.state; else delete l[init.json.threadId]; return { ok: true }; }
      return where === 'person' ? find(null, [id!], 1) : find(id!, notMe(convOf(id!)), convOf(id!).kind === 'direct' ? 1 : 2);
    }
    if (th?.[2]) { replyTo(th[1]!, init.json); return { ok: true }; }
    if (th) return full(th[1]!);
    if (c && init.method === 'POST') { const j = init.json, channel = j.channel ?? 'mail', address = channel === 'mail' ? j.address.toLowerCase() : waDigits(j.address) ?? j.address; const saved: ContactAddressDTO = { id: crypto.randomUUID(), personId: j.personId ?? null, ...(j.outside ? { outside: j.outside } : {}), channel, address, label: j.label ?? 'work' }; if (!j.rejected) contacts = [...contacts.filter((x) => x.address !== address), saved]; return saved; }
    if (c && init.method === 'DELETE') { contacts = contacts.filter((x) => x.id !== c[1]); return { ok: true }; }
    if (c && init.method === 'PATCH') { contacts = contacts.map((x) => (x.id === c[1] ? { ...x, ...init.json } : x)); return { ok: true }; }
    if (c) return { contacts, chats: Object.keys(links).filter((k) => Object.values(links[k]!).includes('linked')), accounts: 2 } satisfies MailBookDTO;
    const one = /^\/mail\/messages\/\w+\/([\w-]+)(\/html)?$/.exec(path), [hid, own] = Object.entries(raws).find(([, x]) => x.mails.some((y) => y.id === one?.[1])) ?? [], mail = own?.mails.find((x) => x.id === one![1]);
    if (mail) return one![2] ? { html: null } : { provider: own!.provider, id: mail.id, threadId: hid, from: mail.from, to: mail.to, cc: mail.cc, subject: mail.subject, snippet: '', date: mail.at, unread: false, hasAttachments: false, box: 'inbox', body: mail.body, attachments: files({ id: mail.id, files: mail.files ?? [] }) };
    return before(path, init as any);
  };
  // La bandeja de /correo: los mismos hilos, un correo por renglón como los manda el servidor.
  const oldList = (client as any).listMail, oldGet = (client as any).getMail;
  (client as any).listMail = async (f: { provider: MailProvider; box?: string; q?: string }) => {
    const items = Object.entries(raws).filter(([id, x]) => id !== 'real' && x.provider === f.provider).flatMap(([id, x]) => x.mails.map((m): MailListItemDTO => ({ provider: x.provider, id: m.id, threadId: id, from: m.from, to: m.to, subject: m.subject, snippet: cleanSnippet(m.body.replace(/\s+/g, ' ').slice(0, 180)), date: m.at, unread: m.from.email !== x.me && Date.now() - Date.parse(m.at) < 30 * H, hasAttachments: !!m.files?.length, box: m.from.email === x.me ? 'sent' : 'inbox' })));
    const more = (await oldList(f)).items as MailListItemDTO[], words = (f.q ?? '').toLowerCase();
    return { items: [...items, ...more.filter((m) => m.provider === f.provider)].filter((m) => (f.box === 'all' || !f.box || m.box === f.box) && (!words || `${m.subject} ${m.snippet} ${m.from?.name}`.toLowerCase().includes(words))).sort((a, b) => (b.date ?? '').localeCompare(a.date ?? '')), nextPage: null, accountEmail: me };
  };
  (client as any).getMail = async (p: MailProvider, id: string) => (Object.values(raws).some((x) => x.mails.some((m) => m.id === id)) ? client.request(`/mail/messages/${p}/${id}`) : oldGet(p, id));
  const conv = /\/c\/([\w-]+)/.exec(q.get('to') ?? '')?.[1], tab = q.get('canal') as Tab | null, hilo2 = q.get('hilo');
  if (conv && tab) openTab(conv, tab, hilo2 && raws[hilo2] ? { provider: raws[hilo2]!.provider, id: hilo2 } : undefined);
}
