import { type MouseEvent } from 'react';
import { contactCard, contactParts, contactTargets, type MessageContact } from '../message-contacts.ts';
import { copyText, openMenuAt, toast, type MenuItem } from '../menu.tsx';
import { t } from '../i18n.ts';
import { openDialog } from '../actions.tsx';
import { Modal } from '../ui.tsx';
import { isDesktop } from '../app-client.ts';

function ContactCard({ contact, close }: { contact: MessageContact; close: () => void }) {
  return <Modal title={t('contact.save')} onClose={close}>
    <form onSubmit={e => {
      e.preventDefault();
      const name = String(new FormData(e.currentTarget).get('contactName') ?? '');
      const file = new Blob([contactCard(contact, name)], { type: 'text/vcard;charset=utf-8' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(file);
      a.download = 'chaggu-contact.vcf';
      document.body.append(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 30000);
      close();
    }}>
      <p className="contact-value" dir="ltr">{contact.value}</p>
      <label>{t('contact.name')}<input className="input" name="contactName" autoComplete="off" maxLength={100} autoFocus /></label>
      <p className="hint">{t('contact.cardHint')}</p>
      <div className="modal-actions">
        <button type="button" className="btn ghost" onClick={close}>{t('common.cancel')}</button>
        <button type="submit" className="btn primary">{t('contact.download')}</button>
      </div>
    </form>
  </Modal>;
}

function actions(contact: MessageContact) {
  const items: MenuItem[] = [];
  const targets = contactTargets(contact);
  const copy = async (value: string) => toast(await copyText(value) ? t('common.copied') : t('contact.copyFailed'), undefined, 1500);
  // Sólo desde una acción explícita. La web y el WebView entregan tel/mailto a la aplicación predeterminada.
  if (targets.kind === 'phone') {
    const { tel, sms, whatsapp } = targets;
    items.push({ label: t('person.call') + ' ' + contact.value, icon: '☎', onSelect: () => location.assign(tel) },
      { label: t('contact.whatsapp'), icon: '💬', onSelect: () => window.open(whatsapp, '_blank', 'noopener,noreferrer') });
    if (!isDesktop && /Android|iPhone|iPad|Mobile/i.test(navigator.userAgent)) {
      items.push({ label: t('contact.sms'), icon: '✉', onSelect: () => location.assign(sms) });
    }
    items.push({ divider: true },
      { label: t('contact.copyNumber'), icon: '⧉', onSelect: () => copy(contact.value) },
      { label: t('contact.copyWa'), icon: '↗', onSelect: () => copy(whatsapp) });
  } else {
    const mailto = targets.mailto;
    items.push({ label: t('contact.mail'), icon: '✉', onSelect: () => location.assign(mailto) },
      { label: t('contact.copyMail'), icon: '⧉', onSelect: () => copy(contact.value) });
  }
  items.push({ label: t('contact.save'), icon: '＋', onSelect: () => openDialog(close => <ContactCard contact={contact} close={close} />) });
  return items;
}

function showActions(event: MouseEvent<HTMLButtonElement>, contact: MessageContact) {
  event.preventDefault();
  event.stopPropagation();
  if (event.type === 'click' && event.detail && window.getSelection()?.isCollapsed === false) return;
  const rect = event.currentTarget.getBoundingClientRect();
  openMenuAt(rect.left, rect.bottom + 4, actions(contact));
}

export function contactText(text: string) {
  return contactParts(text).map((part, i) => typeof part === 'string' ? part :
    <button key={i} type="button" className="inline-contact" dir="ltr" aria-haspopup="menu"
      title={t(part.kind === 'email' ? 'contact.mailOptions' : 'contact.phoneOptions')}
      onClick={e => showActions(e, part)} onContextMenu={e => showActions(e, part)}
      onTouchStart={e => e.stopPropagation()}>{part.text}</button>);
}
