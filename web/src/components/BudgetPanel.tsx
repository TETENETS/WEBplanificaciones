import { useEffect, useState } from 'react';
import { api, AutoBudgetPath, AutoBudgetResult, BudgetResult } from '../api';
import { IconFocus, IconRefresh } from './Icons';

const LABELS: Record<string, string> = {
  fiber: 'Fibra',
  fusions: 'Fusiones',
  connectors: 'Conectores',
  splitters: 'Splitters',
  margin: 'Margen',
};

interface BudgetPanelProps {
  autoBudget: AutoBudgetResult | null;
  autoLoading: boolean;
  autoError: string | null;
  ponClass: string;
  marginDb: number;
  onPonClassChange: (ponClass: string) => void;
  onMarginChange: (marginDb: number) => void;
  onRefreshAuto: () => void;
  onInspectPath: (path: AutoBudgetPath) => void;
  activeOltPortKey?: string | null;
}

export default function BudgetPanel({
  autoBudget,
  autoLoading,
  autoError,
  ponClass,
  marginDb,
  onPonClassChange,
  onMarginChange,
  onRefreshAuto,
  onInspectPath,
  activeOltPortKey,
}: BudgetPanelProps) {
  const [tab, setTab] = useState<'auto' | 'calc'>('auto');

  const [f, setF] = useState({
    lengthKm: 5,
    attenuationDbKm: 0.35,
    fusions: 6,
    connectors: 4,
    splitters: '8,8',
    marginDb: 3,
    ponClass: 'GPON B+',
  });
  const [res, setRes] = useState<BudgetResult | null>(null);
  const [err, setErr] = useState<string | null>(null);

  // Recálculo automático en vivo en la calculadora al modificar cualquier parámetro
  useEffect(() => {
    if (tab !== 'calc') return;
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      try {
        const splitters = f.splitters
          .split(',')
          .map(s => Number(s.trim()))
          .filter(n => Number.isFinite(n) && n > 0);
        const r = await api.budget({
          ...f,
          splitters,
        });
        if (!cancelled) {
          setErr(null);
          setRes(r);
        }
      } catch (e) {
        if (!cancelled) setErr((e as Error).message);
      }
    }, 180);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [tab, f]);

  const num = (k: keyof typeof f, step = '0.01', min = '0') => (
    <input
      type="number"
      step={step}
      min={min}
      value={f[k] as number}
      onChange={e => setF({ ...f, [k]: Number(e.target.value) })}
    />
  );

  const paths = autoBudget?.paths ?? [];
  const summary = autoBudget?.summary;
  const calcUsagePct = res && res.availableBudgetDb > 0
    ? Math.min(100, Math.max(0, (res.totalLossDb / res.availableBudgetDb) * 100))
    : 0;
  const calcTone = !res ? 'ok' : !res.ok ? 'bad' : res.remainingDb < 2 ? 'warn' : 'ok';

  return (
    <div className="budget-panel">
      <div className="seg-tabs" role="tablist" aria-label="Modo de presupuesto óptico">
        <button
          id="budget-tab-auto"
          type="button"
          role="tab"
          aria-selected={tab === 'auto'}
          className={`seg-tab ${tab === 'auto' ? 'active' : ''}`}
          onClick={() => setTab('auto')}
        >
          Red (Automático){paths.length ? ` (${paths.length})` : ''}
        </button>
        <button
          id="budget-tab-calc"
          type="button"
          role="tab"
          aria-selected={tab === 'calc'}
          className={`seg-tab ${tab === 'calc' ? 'active' : ''}`}
          onClick={() => setTab('calc')}
        >
          Calculadora
        </button>
      </div>

      {tab === 'auto' ? (
        <div className="budget-auto">
          <div className="budget-grid">
            <label>
              Clase PON
              <select value={ponClass} onChange={e => onPonClassChange(e.target.value)}>
                <option>GPON B+</option>
                <option>GPON C+</option>
                <option>XGS-PON</option>
                <option>EPON</option>
              </select>
            </label>
            <label>
              Margen (dB)
              <div className="input-with-btn">
                <input
                  type="number"
                  step="0.5"
                  min="0"
                  value={marginDb}
                  onChange={e => onMarginChange(Number(e.target.value))}
                />
                <button
                  type="button"
                  className="icon-btn"
                  title="Recalcular enlaces de red"
                  onClick={onRefreshAuto}
                  disabled={autoLoading}
                >
                  <IconRefresh />
                </button>
              </div>
            </label>
          </div>

          {autoError && <div className="error">{autoError}</div>}

          {autoLoading && !autoBudget && (
            <p className="muted">Calculando presupuesto óptico de la red…</p>
          )}

          {autoBudget && paths.length > 0 && summary && (
            <>
              <div className="budget-kpis">
                <div className="kpi-box">
                  <span className="kpi-label">Enlaces OK</span>
                  <span className={`kpi-val ${summary.failCount > 0 ? 'bad' : 'ok'}`}>
                    {summary.okCount}/{summary.total}
                  </span>
                </div>
                <div className="kpi-box">
                  <span className="kpi-label">Peor Rx</span>
                  <span className="kpi-val">{summary.worstRxDbm ?? '—'} dBm</span>
                </div>
                <div className="kpi-box">
                  <span className="kpi-label">Presupuesto</span>
                  <span className="kpi-val">{autoBudget.availableBudgetDb} dB</span>
                </div>
              </div>

              <div className="budget-path-list">
                {paths.map((p, idx) => {
                  const pct = p.availableBudgetDb > 0
                    ? Math.min(100, Math.max(0, (p.totalLossDb / p.availableBudgetDb) * 100))
                    : 100;
                  const tone = !p.ok ? 'bad' : p.remainingDb < 2 ? 'warn' : 'ok';
                  const key = `${p.oltId}:${p.oltPort}`;
                  const isActive = activeOltPortKey === key;
                  return (
                    <button
                      key={`${key}-${p.targetType}-${p.elementId}-${p.targetName}-${idx}`}
                      type="button"
                      className={`budget-path-card ${tone} ${isActive ? 'active' : ''}`}
                      onClick={() => onInspectPath(p)}
                      title="Clic para iluminar y centrar este enlace en el mapa"
                    >
                      <div className="bpc-head">
                        <span className="bpc-title">
                          {p.targetType === 'splitter'
                            ? `${p.targetName} (${p.targetKind})`
                            : p.targetName}
                          {p.elementName ? ` · ${p.elementName}` : ''}
                        </span>
                        <span className={`bpc-badge ${tone}`}>
                          {p.ok ? 'OK' : 'Excede'}
                        </span>
                      </div>
                      <div className="bpc-sub">
                        <span>{p.oltName} · PON {p.oltPort} · Tx {p.launchDbm} dBm</span>
                        <span className="bpc-focus"><IconFocus /> Ver</span>
                      </div>
                      <div className="budget-meter" aria-hidden="true">
                        <div className={`budget-meter-fill ${tone}`} style={{ width: `${pct}%` }} />
                      </div>
                      <div className="bpc-metrics">
                        <span>Rx <b>{p.rxDbm} dBm</b></span>
                        <span>Pérdida <b>{p.totalLossDb} dB</b></span>
                        <span className={`bpc-rem ${tone}`}>
                          {p.remainingDb >= 0 ? `+${p.remainingDb} dB` : `${p.remainingDb} dB`}
                        </span>
                      </div>
                    </button>
                  );
                })}
              </div>
            </>
          )}

          {autoBudget && paths.length === 0 && (
            <div className="empty-state">
              <p className="muted">
                No hay rutas conectadas desde una <b>OLT</b> todavía. Abre el diagrama de un Nodo
                (doble clic) y conecta un puerto PON hacia un cable para calcular automáticamente el presupuesto óptico de toda la red.
              </p>
              <button type="button" onClick={() => setTab('calc')}>
                Abrir calculadora manual
              </button>
            </div>
          )}
        </div>
      ) : (
        <div className="budget">
          <div className="budget-grid">
            <label>Longitud (km){num('lengthKm')}</label>
            <label>Atenuación (dB/km){num('attenuationDbKm')}</label>
            <label>Fusiones{num('fusions', '1')}</label>
            <label>Conectores{num('connectors', '1')}</label>
            <label>Splitters (ej. 8,8)
              <input value={f.splitters} onChange={e => setF({ ...f, splitters: e.target.value })} />
            </label>
            <label>Margen (dB){num('marginDb', '0.5')}</label>
            <label className="wide">
              Clase PON
              <select value={f.ponClass} onChange={e => setF({ ...f, ponClass: e.target.value })}>
                <option>GPON B+</option>
                <option>GPON C+</option>
                <option>XGS-PON</option>
                <option>EPON</option>
              </select>
            </label>
          </div>
          {err && <div className="error">{err}</div>}
          {res && (
            <div className={`result ${res.ok ? 'ok' : 'bad'}`}>
              <div className="budget-meter" aria-hidden="true">
                <div className={`budget-meter-fill ${calcTone}`} style={{ width: `${calcUsagePct}%` }} />
              </div>
              <table>
                <tbody>
                  {Object.entries(res.breakdown).map(([k, v]) => (
                    <tr key={k}><td>{LABELS[k] ?? k}</td><td>{v} dB</td></tr>
                  ))}
                  <tr className="total"><td>Pérdida total</td><td>{res.totalLossDb} dB</td></tr>
                  <tr><td>Presupuesto disponible</td><td>{res.availableBudgetDb} dB</td></tr>
                  <tr><td>Potencia Rx estimada</td><td>{res.estimatedRxDbm} dBm</td></tr>
                </tbody>
              </table>
              {res.ok ? `✔ Enlace OK (sobran ${res.remainingDb} dB)` : `✘ Excede el presupuesto por ${-res.remainingDb} dB`}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
