/** Los alias del espacio anónimo y el filtro de lo que no se admite (modules/anon.ts). */

/** Animales que no se usan como insulto en ningún país de habla hispana (por eso faltan varios). */
export const ANIMALS: readonly { es: string; en: string; emoji: string }[] = [
  { es: 'Zorro', en: 'Fox', emoji: '🦊' }, { es: 'Panda', en: 'Panda', emoji: '🐼' }, { es: 'Koala', en: 'Koala', emoji: '🐨' }, { es: 'León', en: 'Lion', emoji: '🦁' },
  { es: 'Tigre', en: 'Tiger', emoji: '🐯' }, { es: 'Rana', en: 'Frog', emoji: '🐸' }, { es: 'Búho', en: 'Owl', emoji: '🦉' }, { es: 'Pingüino', en: 'Penguin', emoji: '🐧' },
  { es: 'Tortuga', en: 'Turtle', emoji: '🐢' }, { es: 'Pulpo', en: 'Octopus', emoji: '🐙' }, { es: 'Delfín', en: 'Dolphin', emoji: '🐬' }, { es: 'Abeja', en: 'Bee', emoji: '🐝' },
  { es: 'Caracol', en: 'Snail', emoji: '🐌' }, { es: 'Erizo', en: 'Hedgehog', emoji: '🦔' }, { es: 'Nutria', en: 'Otter', emoji: '🦦' }, { es: 'Canguro', en: 'Kangaroo', emoji: '🦘' },
  { es: 'Jirafa', en: 'Giraffe', emoji: '🦒' }, { es: 'Cebra', en: 'Zebra', emoji: '🦓' }, { es: 'Ciervo', en: 'Deer', emoji: '🦌' }, { es: 'Lobo', en: 'Wolf', emoji: '🐺' },
  { es: 'Oso', en: 'Bear', emoji: '🐻' }, { es: 'Mapache', en: 'Raccoon', emoji: '🦝' }, { es: 'Ardilla', en: 'Squirrel', emoji: '🐿️' }, { es: 'Castor', en: 'Beaver', emoji: '🦫' },
  { es: 'Conejo', en: 'Rabbit', emoji: '🐇' }, { es: 'Loro', en: 'Parrot', emoji: '🦜' }, { es: 'Flamenco', en: 'Flamingo', emoji: '🦩' }, { es: 'Pavo real', en: 'Peacock', emoji: '🦚' },
  { es: 'Águila', en: 'Eagle', emoji: '🦅' }, { es: 'Colibrí', en: 'Hummingbird', emoji: '🐦' }, { es: 'Gallo', en: 'Rooster', emoji: '🐓' }, { es: 'Cisne', en: 'Swan', emoji: '🦢' },
  { es: 'Caimán', en: 'Caiman', emoji: '🐊' }, { es: 'Dragón', en: 'Dragon', emoji: '🐲' }, { es: 'Unicornio', en: 'Unicorn', emoji: '🦄' }, { es: 'Pez', en: 'Fish', emoji: '🐠' },
  { es: 'Cangrejo', en: 'Crab', emoji: '🦀' }, { es: 'Tiburón', en: 'Shark', emoji: '🦈' }, { es: 'Llama', en: 'Llama', emoji: '🦙' }, { es: 'Caballo', en: 'Horse', emoji: '🐎' },
  { es: 'Bisonte', en: 'Bison', emoji: '🦬' }, { es: 'Jaguar', en: 'Jaguar', emoji: '🐆' }, { es: 'Murciélago', en: 'Bat', emoji: '🦇' }, { es: 'Grillo', en: 'Cricket', emoji: '🦗' },
  { es: 'Hormiga', en: 'Ant', emoji: '🐜' }, { es: 'Hámster', en: 'Hamster', emoji: '🐹' }, { es: 'Gato', en: 'Cat', emoji: '🐈' }, { es: 'Tejón', en: 'Badger', emoji: '🦡' },
];
/** Colores que se dicen igual en masculino y femenino: «Rana violeta», «Zorro violeta». */
export const COLORS: readonly { es: string; en: string; hex: string }[] = [
  { es: 'azul', en: 'Blue', hex: '#3B82F6' }, { es: 'verde', en: 'Green', hex: '#22A06B' }, { es: 'violeta', en: 'Violet', hex: '#8B5CF6' }, { es: 'turquesa', en: 'Turquoise', hex: '#14A89A' },
  { es: 'naranja', en: 'Orange', hex: '#F07A1C' }, { es: 'coral', en: 'Coral', hex: '#F2695C' }, { es: 'índigo', en: 'Indigo', hex: '#4F56D8' }, { es: 'lila', en: 'Lilac', hex: '#B07BE8' },
  { es: 'celeste', en: 'Sky', hex: '#2FA9E0' }, { es: 'magenta', en: 'Magenta', hex: '#C93FBE' }, { es: 'café', en: 'Brown', hex: '#9A6A35' }, { es: 'rosa', en: 'Pink', hex: '#E55A96' },
];
export const aliasCount = ANIMALS.length * COLORS.length;

/**
 * Insultos graves, odio y amenazas, sin tildes y en minúsculas. No pretende atraparlo todo: para eso están los reportes,
 * la moderación y las palabras que agrega cada comunidad. Quedan fuera las que en alguna región son de uso normal.
 */
const BLOCKED = [
  'hijueputa', 'hijueputas', 'hijo de puta', 'hija de puta', 'hijos de puta', 'jueputa', 'hdp', 'malparido', 'malparida', 'malparidos', 'gonorrea', 'gonorreas', 'pirobo', 'piroba', 'carechimba',
  'puta', 'putas', 'puto', 'putos', 'perra malparida', 'zorra de mierda', 'pedazo de mierda', 'maricon', 'maricones', 'marica de mierda', 'negro de mierda', 'negra de mierda', 'indio de mierda', 'india de mierda',
  'mongolico', 'mongolica', 'retrasado mental', 'retrasada mental', 'sudaca', 'sudacas', 'coño de tu madre', 'chinga tu madre', 'concha de tu madre', 'conchatumadre',
  'te voy a matar', 'los voy a matar', 'la voy a matar', 'lo voy a matar', 'te vamos a matar', 'te mato', 'ojala te mueras', 'ojala se muera', 'matate', 'suicidate', 'te voy a violar', 'la voy a violar',
  'fuck you', 'motherfucker', 'bitch', 'bitches', 'whore', 'slut', 'cunt', 'faggot', 'faggots', 'nigger', 'niggers', 'retard', 'kill yourself', 'kys', 'i will kill you', 'i will rape you',
];

const LEET: Record<string, string> = { '0': 'o', '1': 'i', '3': 'e', '4': 'a', '5': 's', '7': 't', '@': 'a', '$': 's' };
const plain = (s: string) => s.toLowerCase().normalize('NFD').replace(/(?!\u0303)[\u0300-\u036f]/g, '').normalize('NFC');
/** Palabras separadas por un solo espacio, con espacio a los lados: así se busca la palabra entera y no un pedazo. */
const words = (s: string) => ` ${s.replace(/[^\p{L}\p{N}]+/gu, ' ').trim()} `;
/** Lo mismo con los disfraces de siempre: m1erda, put@, puuuta. */
const undisguised = (s: string) => words(s.replace(/[013457@$]/g, (x) => LEET[x] ?? x)).replace(/(\p{L})\1{2,}/gu, '$1');

const EMAIL = /[\p{L}\p{N}._%+-]+@[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)+/u;
/** Un celular de diez cifras que empieza por 3, o cualquiera con indicativo (+57…). Una cifra de plata no lo es. */
const PHONE = /(?<![\d$.,])(?:3\d{2}[\s-]?\d{3}[\s-]?\d{2}[\s-]?\d{2}|\+\d{1,3}[\s-]?\d(?:[\s-]?\d){6,13})(?![\d]|[.,]\d)/;

/** Por qué no se puede publicar un texto en el espacio anónimo; null si está bien. */
export function rejectReason(text: string, extra: string[] = []): 'contact' | 'words' | null {
  if (EMAIL.test(text) || PHONE.test(text)) return 'contact';
  const low = plain(text);
  const seen = [words(low), undisguised(low)];
  return [...BLOCKED, ...extra.map(plain)].some((w) => { const x = words(w); return x.trim() && seen.some((t) => t.includes(x)); }) ? 'words' : null;
}
