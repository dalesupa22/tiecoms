import type { BootstrapDTO, WorkspaceDTO } from '@tiecoms/contracts';
import { t } from '../i18n.ts';
import type { MenuItem } from '../menu.tsx';
import { navigate } from '../router.ts';

/** Lo de comunidades que va en las listas (la pantalla completa se descarga aparte: Community.tsx). */
export const communitiesOf = (d: BootstrapDTO): WorkspaceDTO[] => d.workspaces.filter((w) => w.community);
/** `rest`: el grupo anónimo y su publicación, el tablero o el producto. */
export const communityPath = (id: string, part?: 'anonimo' | 'tablero' | 'tienda' | 'personas' | 'empresas', ...rest: (string | null | undefined)[]) => ['/comunidad', id, part, ...rest].filter(Boolean).join('/');

export function communityTreeMenu(ws: WorkspaceDTO, rest: MenuItem[]): MenuItem[] {
  const canCreate = ws.myRole === 'lead' || ws.myRole === 'admin' || ws.community!.membersCreate;
  return [
    { label: t('cm.open'), icon: '→', onSelect: () => navigate(communityPath(ws.id)) },
    ...(canCreate ? [{ label: t('cm.newGroup'), icon: '#', onSelect: () => navigate(`${communityPath(ws.id)}?nuevo=grupo`) }] : []),
    { label: t('cm.people'), icon: '◎', onSelect: () => navigate(communityPath(ws.id, 'personas')) },
    { divider: true }, ...rest,
  ];
}
