import { useMemo } from 'react';
import { t } from '../i18n.ts';
import { Icon } from '../icons.tsx';
import { pendingOf } from '../home-order.ts';
import { goNextUnread, nextFor, nextKeys } from '../read-actions.ts';
import { conversationTitle } from '../ui.tsx';
import { useInbox } from '../use-inbox.ts';
import { Count, RowAvatar, useRowData } from './InboxList.tsx';
import { WaAvatar } from './WaInbox.tsx';

/**
 * Al final de un chat al que entraste por leer: el siguiente, sin volver a la lista. Va dentro del historial, después
 * del último mensaje, así que no tapa nada; y se va cuando respondes, porque ahí ya estás conversando.
 */
export function NextUnread({ id }: { id: string }) {
  const { rows, unread } = useInbox();
  const { dir, groups } = useRowData();
  const next = useMemo(() => nextFor(rows, id), [rows, id]);
  // El lector de pantalla no debe anunciar el siguiente como si fuera un mensaje nuevo.
  if (!next) return unread.all ? null : <div className="next-chat" aria-live="off"><span className="next-done"><Icon name="checks" size={17} /> {t('read.caughtUp')}</span></div>;
  const group = groups.get(next.id), name = next.wa?.name ?? group?.label ?? conversationTitle(dir, next.c);
  return (
    <div className="next-chat" aria-live="off">
      <button className="next-unread" onClick={() => goNextUnread(id)} title={`${t('next.title')} (${nextKeys})`} aria-label={`${t('next.title')}: ${name}`}>
        {next.wa ? <WaAvatar w={next.wa} size={30} /> : <RowAvatar c={next.c} dir={dir} group={group} size={30} />}
        <span className="next-text"><span className="next-eyebrow">{t('next.label')}</span><b className="ellipsis">{name}</b></span>
        <Count n={pendingOf(next.sum)} at={next.sum.unreadMentions ?? 0} />
        <Icon name="next" size={19} />
      </button>
    </div>
  );
}
