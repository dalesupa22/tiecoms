import type { WaAccountDTO } from '@tiecoms/contracts';
import { describe, expect, it, vi } from 'vitest';
import { resetWaAccountPrivacy, waIntegrationLimit, waPrivacyNotice, waPrivacyStatus } from '../src/wa-privacy-ui.tsx';

const language = vi.hoisted(() => ({ current: 'es' }));
vi.mock('../src/i18n.ts', () => ({ locale: () => language.current }));
vi.mock('../src/app-client.ts', () => ({ client: { subscribeWaPrivacy: () => () => {} } }));
vi.mock('../src/actions.tsx', () => ({}));
vi.mock('../src/menu.tsx', () => ({}));
vi.mock('../src/split.ts', () => ({}));

const partial = { id: 'a', status: 'connected', privacyReady: false, privacyVerificationPending: true } as const;
const ready = { id: 'b', status: 'connected', privacyReady: true } as const;
const syncing = { id: 'c', status: 'connected', privacyReady: false } as const;

describe('WhatsApp account privacy notices', () => {
  it.each([
    ['es', 'Verificación pendiente', 'Sincronizando privacidad', 'Algunos chats', 'Las integraciones solo'],
    ['en-US', 'Verification pending', 'Synchronizing privacy', 'Some chats', 'Integrations can only'],
  ] as const)('limits the notice to the selected accounts in %s', (lang, label, loading, notice, integrations) => {
    language.current = lang;
    const accounts = [syncing, partial, ready];
    expect(waPrivacyStatus(partial)).toBe(label);
    expect(waPrivacyStatus(syncing)).toBe(loading);
    expect(waPrivacyNotice(accounts)).toContain(notice);
    expect(waPrivacyNotice(accounts, 'a')).toContain(notice);
    expect(waPrivacyNotice(accounts, 'b')).toBeNull();
    expect(waPrivacyNotice(accounts, 'c')).toBe(loading);
    expect(waIntegrationLimit()).toContain(integrations);
  });

  it('clears the verification state and counts on reset and ignores stale flags', () => {
    const reset = resetWaAccountPrivacy({ ...partial, chats: 7, groups: 3 } as WaAccountDTO);
    expect(reset).toMatchObject({ privacyReady: false, privacyVerificationPending: false, chats: 0, groups: 0 });
    expect(waPrivacyNotice([reset])).toBe(waPrivacyStatus(syncing));
    expect(waPrivacyNotice([{ ...partial, status: 'reconnecting' }])).toBe(waPrivacyStatus(syncing));
    expect(waPrivacyNotice([{ ...partial, privacyReady: true }])).toBeNull();
    expect(waPrivacyNotice([{ id: 'old', status: 'connected' }])).toBeNull();
  });
});
