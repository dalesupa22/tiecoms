import { normalizeUsername, validateUsername, type Contact } from 'baileys';

export type ContactSource = 'upsert' | 'history' | 'update';
export const waUsernameLid = /^[1-9][0-9]{0,19}@lid$/;
const phoneJid = /^[1-9][0-9]{6,14}@s\.whatsapp\.net$/;

/** Use the installed SDK's rules before lowercasing so Unicode cannot fold into ASCII. */
export function normalizeWaUsername(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > 36) return null;
  const raw = normalizeUsername(value);
  return validateUsername(raw) ? null : raw.toLowerCase();
}

/** Baileys sometimes falls back to username for name in history and contact actions. */
export function waContactName(contact: Partial<Contact>): string | undefined {
  const username = typeof contact.username === 'string' && normalizeUsername(contact.username).toLowerCase();
  return [contact.name, contact.verifiedName, contact.notify].find(name =>
    name && (!username || normalizeUsername(name).toLowerCase() !== username));
}

/**
 * Keep the last mutation per contact, never per username. A username does not
 * authorize copying anything to contact.lid, phoneNumber, or another account.
 */
export function waContactUsernames(contacts: readonly Partial<Contact>[], source: ContactSource) {
  const updates = new Map<string, string | null>();
  for (const contact of contacts) {
    const { id, username } = contact;
    if (typeof id !== 'string' || !(waUsernameLid.test(id) || phoneJid.test(id)) || !Object.hasOwn(contact, 'username')) continue;
    // Only contacts.update uses an explicit undefined for a deletion. Upserts
    // and history also carry undefined when the provider supplied no username.
    if (username == null) {
      if (source === 'update') updates.set(id, null);
      continue;
    }
    // resolveUsername emits a synthetic {id, username} upsert before its caller
    // can check the response and the grant. Only the guarded writer may save it.
    if (source === 'upsert' && !contact.name && !contact.lid && !contact.phoneNumber) continue;
    const value = normalizeWaUsername(username);
    if (value) updates.set(id, value);
  }
  return [...updates];
}
