import { Component, type ReactNode } from 'react';
import { t } from './i18n.ts';

/**
 * Si algo falla al pintarse, falla solo esa parte (CH125): el resto de la app sigue ahí. Antes, cualquier error (por
 * ejemplo, una ventana abierta sobre algo que otra persona acababa de quitar) dejaba toda la pantalla en blanco.
 * `at`: al cambiar (otra pantalla, otra ventana) se vuelve a intentar.
 */
interface Props { children: ReactNode; at?: string | number; onFail?: () => void; fallback?: (again: () => void) => ReactNode }
export class Contain extends Component<Props, { failed: boolean }> {
  override state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  override componentDidCatch() { this.props.onFail?.(); }
  override componentDidUpdate(before: Props) { if (this.state.failed && before.at !== this.props.at) this.setState({ failed: false }); }
  override render() {
    if (!this.state.failed) return this.props.children;
    return this.props.fallback?.(() => this.setState({ failed: false })) ?? null;
  }
}

/** En lugar de la pantalla que falló. */
export const Failed = ({ onAgain }: { onAgain: () => void }) => (
  <div className="page"><div className="empty" role="alert"><p><b>{t('fail.title')}</b></p><p>{t('fail.why')}</p><button type="button" className="btn accent" onClick={onAgain}>{t('fail.again')}</button></div></div>
);
