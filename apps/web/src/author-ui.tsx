import type { ReactNode } from 'react';
import type { OrganizationDTO } from '@tiecoms/contracts';
import { shortCompany } from './companies.ts';
import { t } from './i18n.ts';
import { openCompany } from './later.tsx';

/** El nombre completo de la institución y, donde hay poco ancho, el corto («U. de los Andes»). */
function OrgName({ name }: { name: string }) {
  const short = shortCompany(name);
  return short === name ? <>{name}</> : <><span className="org-full">{name}</span><span className="org-short">{short}</span></>;
}

/** Lo mismo en un solo renglón de texto, para las listas donde se escoge a alguien («U. de los Andes · Experto en firma»). */
export function FromLine({ org, guest, role }: { org?: OrganizationDTO | null; guest?: boolean; role?: string | null }) {
  const from = org ? <OrgName name={org.name} /> : guest ? t('common.guest') : null;
  return <>{from}{from && role ? ' · ' : ''}{role}</>;
}

/**
 * De dónde es y qué hace quien escribe: su institución y su rol, siempre los dos. Van en un solo bloque con la hora
 * (`children`): si no caben al lado del nombre bajan juntos a su renglón, en vez de esconder uno (en el celular el rol
 * tapaba la institución). `still`: solo se lee, para la muestra de «Así se ve».
 */
export function AuthorFrom({ org, guest, role, still, children }: { org?: OrganizationDTO | null; guest?: boolean; role?: string | null; still?: boolean; children?: ReactNode }) {
  if (!org && !guest && !role) return <>{children}</>;
  return (
    <span className="msg-id">
      {org && !still ? <button type="button" className="msg-org co-go" title={t('co.view', { name: org.name })} onClick={(e) => { e.stopPropagation(); openCompany(`org:${org.id}`); }}><OrgName name={org.name} /></button>
        : (org || guest) && <span className="msg-org">{org ? <OrgName name={org.name} /> : t('common.guest')}</span>}
      {role && <span className="role-chip" title={role}>{role}</span>}
      {children}
    </span>
  );
}
