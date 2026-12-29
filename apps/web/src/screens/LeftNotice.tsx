import type { ConversationDTO } from '@tiecoms/contracts';
import { useClient } from '../app-client.ts';
import { t } from '../i18n.ts';
import { Icon } from '../icons.tsx';
import { directOtherId, faceById, goneFrom, orgById } from '../ui.tsx';

/**
 * En el chat directo con alguien a quien su empresa le cerró la cuenta (CH140): lo que se escriba ahí no lo va a leer nadie. Va aparte de
 * left-ui.tsx porque es lo único de eso que está en la caja de escribir, y por lo tanto en el arranque.
 */
export function LeftNotice({ conv, onPeople }: { conv: ConversationDTO; onPeople: (org: string) => void }) {
  const d = useClient((s) => s.data)!, p = conv.kind === 'direct' ? faceById(d, directOtherId(d, conv)) : null, org = orgById(d, p?.orgId);
  if (p?.left?.by !== 'company') return null;
  return <div className="sleep-notice is-left" role="status"><Icon name="leave" size={16} /><span className="grow">{t('left.noRead', { name: p.name.split(' ')[0]!, gone: goneFrom(org?.name).replace(/^./, (c) => c.toLowerCase()) })}</span>{org && !org.personId && <button type="button" className="btn small" onClick={() => onPeople(org.id)}>{t('left.others')}</button>}</div>;
}
