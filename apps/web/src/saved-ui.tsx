import { useState, type FormEvent } from 'react';
import type { SavedFolderDTO } from '@tiecoms/contracts';
import { openDialog } from './actions.tsx';
import { client } from './app-client.ts';
import { errorText, t } from './i18n.ts';
import { openMenuAt, toast, type MenuItem } from './menu.tsx';
import { Modal } from './ui.tsx';

/**
 * Guardar mensajes, como los marcadores de X (CH125): un toque guarda, otro quita. La carpeta se elige después y solo
 * si hace falta, desde el aviso o en Guardados. Es privado: nadie sabe que lo guardaste.
 */
const fail = (e: unknown) => toast(errorText(e));

export function toggleSaved(id: string) {
  const saved = client.getState().saved;
  if (saved && id in saved.messages) {
    const folder = saved.messages[id] ?? null;
    void client.unsaveMessage(id).then(() => toast(t('sv.removed'), { label: t('common.undo'), run: () => void client.saveMessage(id, folder).catch(fail) })).catch(fail);
    return;
  }
  navigator.vibrate?.(8);
  void client.saveMessage(id).then(() => toast(t('sv.saved'), { label: t('sv.chooseFolder'), run: () => openMenuAt(innerWidth / 2 - 120, innerHeight - 90, folderItems(id)) }, 5000, 'saved')).catch(fail);
}

/** A qué carpeta va. */
export function folderItems(id: string): MenuItem[] {
  const saved = client.getState().saved, now = saved?.messages[id] ?? null;
  const move = (folder: SavedFolderDTO | null) => void client.saveMessage(id, folder?.id ?? null).then(() => toast(folder ? t('sv.savedIn', { name: folder.name }) : t('sv.saved'), undefined, undefined, 'saved')).catch(fail);
  return [
    { label: t('sv.noFolder'), icon: '🔖', hint: now ? undefined : '✓', onSelect: () => move(null) },
    ...(saved?.folders ?? []).map((f): MenuItem => ({ label: f.name, icon: '📁', hint: now === f.id ? '✓' : undefined, onSelect: () => move(f) })),
    { divider: true },
    { label: t('sv.newFolder'), icon: '＋', onSelect: () => openFolderName(null, move) },
  ];
}

/** Nombre de una carpeta: nueva, o la que ya existe. */
export const openFolderName = (folder: SavedFolderDTO | null, onDone?: (f: SavedFolderDTO) => void) => openDialog((close) => <FolderNameDialog folder={folder} onDone={onDone} onClose={close} />);
function FolderNameDialog({ folder, onDone, onClose }: { folder: SavedFolderDTO | null; onDone?: (f: SavedFolderDTO) => void; onClose: () => void }) {
  const [name, setName] = useState(folder?.name ?? '');
  const [busy, setBusy] = useState(false);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const n = name.trim();
    if (!n) return;
    setBusy(true);
    (folder ? client.renameSavedFolder(folder.id, n).then(() => ({ ...folder, name: n })) : client.createSavedFolder(n))
      .then((f) => { onClose(); onDone?.(f); }).catch(fail).finally(() => setBusy(false));
  };
  return (
    <Modal title={t(folder ? 'sv.renameFolder' : 'sv.newFolder')} onClose={onClose} className="role-modal">
      <form className="role-form" onSubmit={submit}>
        <input className="input" autoFocus maxLength={40} value={name} placeholder={t('sv.folderName')} aria-label={t('sv.folderName')} onChange={(e) => setName(e.target.value)} />
        <div className="modal-actions"><button type="button" className="btn ghost" onClick={onClose}>{t('common.cancel')}</button><button className="btn primary" disabled={busy || !name.trim()}>{t('common.save')}</button></div>
      </form>
    </Modal>
  );
}
