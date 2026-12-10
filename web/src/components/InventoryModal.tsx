import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, InventoryItem, InventoryResult, InventoryScope } from '../api';
import { HAS_DIAGRAM, TYPE_STYLE } from '../elementTypes';
import { IconClose, IconInventory, IconMaximize, IconRefresh, IconRestore } from './Icons';

interface InventoryModalProps {
  onClose: () => void;
  onToggleElementStatus: (id: number, currentStatus: string) => Promise<void>;
  onToggleCableStatus: (id: number, currentStatus: string) => Promise<void>;
  onOpenElement: (id: number) => void;
}

const STORAGE_KEY = 'fttx:inventory-stock';
const round1 = (n: number) => Math.round((Number(n) || 0) * 10) / 10;

const SCOPE_LABELS: Record<InventoryScope, string> = {
  all: 'Toda la red',
  no_implantado: 'Solo no implantados',
  implantado: 'Solo implantados',
};

const CAT_BADGE_CLASS: Record<string, string> = {
  Infraestructura: 'cat-infra',
  'Cableado de fibra': 'cat-cable',
  Splitters: 'cat-split',
  'Empalmes y conectividad': 'cat-conn',
  Equipos: 'cat-eq',
};

function readLocalStock(): Record<string, number> {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return {};
    const out: Record<string, number> = {};
    for (const [k, v] of Object.entries(parsed)) {
      const n = Number(v);
      if (Number.isFinite(n) && n >= 0) out[k] = round1(n);
    }
    return out;
  } catch {
    return {};
  }
}

function saveLocalStock(stock: Record<string, number>) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(stock));
  } catch { /* ignore */ }
}

function csvCell(v: unknown): string {
  const s = String(v ?? '');
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function xmlEsc(v: unknown): string {
  return String(v ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function triggerDownload(filename: string, mime: string, content: string) {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

export default function InventoryModal({
  onClose,
  onToggleElementStatus,
  onToggleCableStatus,
  onOpenElement,
}: InventoryModalProps) {
  const [scope, setScope] = useState<InventoryScope>('all');
  const [tab, setTab] = useState<'summary' | 'detail'>('summary');
  const [data, setData] = useState<InventoryResult | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const [fullscreen, setFullscreen] = useState(false);
  const [catFilter, setCatFilter] = useState<string>('ALL');
  const [search, setSearch] = useState('');
  const [hideZero, setHideZero] = useState(false);
  const [stock, setStock] = useState<Record<string, number>>(readLocalStock);
  const hydratedOnce = useRef(false);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const load = useCallback(async (sc: InventoryScope) => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.inventory(sc);
      setData(res);
      if (!hydratedOnce.current) {
        hydratedOnce.current = true;
        if (res.stock && Object.keys(res.stock).length > 0) {
          setStock(res.stock);
          saveLocalStock(res.stock);
        }
      }
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load(scope);
  }, [load, scope]);

  useEffect(() => {
    return () => {
      if (debounceRef.current) clearTimeout(debounceRef.current);
    };
  }, []);

  const persistStock = useCallback(async (nextStock: Record<string, number>, silent = false) => {
    saveLocalStock(nextStock);
    setSaving(true);
    try {
      await api.saveInventoryStock(nextStock);
      if (!silent) setInfo('Descuentos de almacén guardados.');
    } catch {
      if (!silent) setInfo('Guardado en navegador (sin persistencia remota).');
    } finally {
      setSaving(false);
    }
  }, []);

  const updateStockKey = (key: string, nextVal: number) => {
    const clean = round1(Math.max(0, Number.isFinite(nextVal) ? nextVal : 0));
    setStock(prev => {
      const next = { ...prev };
      if (clean <= 0) delete next[key];
      else next[key] = clean;
      saveLocalStock(next);
      if (debounceRef.current) clearTimeout(debounceRef.current);
      debounceRef.current = setTimeout(() => {
        void persistStock(next, true);
      }, 500);
      return next;
    });
  };

  const clearAllStock = async () => {
    if (debounceRef.current) clearTimeout(debounceRef.current);
    setStock({});
    await persistStock({}, false);
    setInfo('Almacén reiniciado a 0.');
  };

  const liveItems: InventoryItem[] = useMemo(() => {
    if (!data) return [];
    return data.items.map(it => {
      const deducted = round1(Math.max(0, Number(stock[it.key] || 0)));
      const net = round1(Math.max(0, it.quantity - deducted));
      return { ...it, deducted, net };
    });
  }, [data, stock]);

  const liveSummary = useMemo(() => {
    const single = (key: string) => {
      const r = liveItems.find(x => x.key === key);
      return r ? { gross: r.quantity, deducted: r.deducted, net: r.net } : { gross: 0, deducted: 0, net: 0 };
    };
    const sumPrefix = (prefix: string) => {
      const rows = liveItems.filter(x => x.key.startsWith(prefix));
      return {
        gross: round1(rows.reduce((a, r) => a + r.quantity, 0)),
        deducted: round1(rows.reduce((a, r) => a + r.deducted, 0)),
        net: round1(rows.reduce((a, r) => a + r.net, 0)),
      };
    };
    return {
      naps: single('el:CTO'),
      ceos: single('el:CEO'),
      poles: single('el:POSTE'),
      splitters: sumPrefix('splitter:'),
      fiberMeters: sumPrefix('cable:'),
      fusions: single('conn:fusion'),
      connectors: single('conn:conector'),
      elementsCount: data?.summary.elementsCount ?? { total: 0, implanted: 0, planned: 0 },
      cablesCount: data?.summary.cablesCount ?? { total: 0, implanted: 0, planned: 0 },
    };
  }, [liveItems, data]);

  const categories = useMemo(() => {
    const seen = new Set<string>();
    for (const r of liveItems) seen.add(r.category);
    return ['ALL', ...seen];
  }, [liveItems]);

  const filteredItems = useMemo(() => {
    const q = search.trim().toLowerCase();
    return liveItems.filter(r => {
      if (catFilter !== 'ALL' && r.category !== catFilter) return false;
      if (hideZero && r.quantity === 0 && r.deducted === 0) return false;
      if (q && !`${r.category} ${r.item} ${r.spec} ${r.detail}`.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [liveItems, catFilter, hideZero, search]);

  const filteredTotals = useMemo(() => {
    const undRows = filteredItems.filter(r => r.unit !== 'm');
    const mRows = filteredItems.filter(r => r.unit === 'm');
    return {
      undCount: undRows.length,
      undGross: round1(undRows.reduce((a, r) => a + r.quantity, 0)),
      undDeducted: round1(undRows.reduce((a, r) => a + r.deducted, 0)),
      undNet: round1(undRows.reduce((a, r) => a + r.net, 0)),
      mCount: mRows.length,
      mGross: round1(mRows.reduce((a, r) => a + r.quantity, 0)),
      mDeducted: round1(mRows.reduce((a, r) => a + r.deducted, 0)),
      mNet: round1(mRows.reduce((a, r) => a + r.net, 0)),
    };
  }, [filteredItems]);

  const downloadCsv = () => {
    if (!data) return;
    const lines = [
      ['Inventario FTTx (BOM)', SCOPE_LABELS[scope], 'Generado', new Date().toISOString()].map(csvCell).join(','),
      [
        'Categoría', 'Elemento / Material', 'Especificación', 'Unidad',
        'Implantado', 'No implantado', 'Total (filtro)', 'En almacén (quitar)', 'Neto requerido', 'Detalle',
      ].map(csvCell).join(','),
      ...liveItems.map(r => [
        r.category, r.item, r.spec, r.unit,
        r.implanted, r.planned, r.quantity, r.deducted, r.net, r.detail,
      ].map(csvCell).join(',')),
    ];
    const allUnd = liveItems.filter(r => r.unit !== 'm');
    const allM = liveItems.filter(r => r.unit === 'm');
    lines.push([
      'Totales', 'Total unidades (und)', '', 'und', '', '',
      round1(allUnd.reduce((a, r) => a + r.quantity, 0)),
      round1(allUnd.reduce((a, r) => a + r.deducted, 0)),
      round1(allUnd.reduce((a, r) => a + r.net, 0)),
      '',
    ].map(csvCell).join(','));
    lines.push([
      'Totales', 'Total fibra (m)', '', 'm', '', '',
      round1(allM.reduce((a, r) => a + r.quantity, 0)),
      round1(allM.reduce((a, r) => a + r.deducted, 0)),
      round1(allM.reduce((a, r) => a + r.net, 0)),
      '',
    ].map(csvCell).join(','));
    triggerDownload(`inventario-fttx-${scope}.csv`, 'text/csv;charset=utf-8', '\uFEFF' + lines.join('\r\n'));
  };

  const downloadExcelXls = () => {
    if (!data) return;
    const strCell = (v: unknown, style = '') =>
      `<Cell${style ? ` ss:StyleID="${style}"` : ''}><Data ss:Type="String">${xmlEsc(v)}</Data></Cell>`;
    const numCell = (v: number, style = '') =>
      `<Cell${style ? ` ss:StyleID="${style}"` : ''}><Data ss:Type="Number">${Number.isFinite(v) ? v : 0}</Data></Cell>`;

    const bomRows = [
      `<Row>${[
        strCell('Inventario FTTx (BOM)', 'title'),
        strCell(`Filtro: ${SCOPE_LABELS[scope]}`, 'sub'),
        strCell(`Generado: ${new Date().toLocaleString()}`, 'sub'),
      ].join('')}</Row>`,
      `<Row>${[
        'Categoría', 'Elemento / Material', 'Especificación', 'Unidad',
        'Implantado', 'No implantado', 'Total (filtro)', 'En almacén (quitar)', 'Neto requerido', 'Detalle',
      ].map(h => strCell(h, 'hdr')).join('')}</Row>`,
      ...liveItems.map(r => `<Row>${[
        strCell(r.category),
        strCell(r.item),
        strCell(r.spec),
        strCell(r.unit),
        numCell(r.implanted),
        numCell(r.planned),
        numCell(r.quantity, 'bold'),
        numCell(r.deducted),
        numCell(r.net, 'bold'),
        strCell(r.detail),
      ].join('')}</Row>`),
    ].join('\n');

    const detailRows = [
      `<Row>${[
        'Tipo', 'Nombre', 'Estado', 'Splitters', 'Fusiones', 'Conectores', 'Equipos',
      ].map(h => strCell(h, 'hdr')).join('')}</Row>`,
      ...data.elements.map(e => `<Row>${[
        strCell(e.type),
        strCell(e.name),
        strCell(e.implanted ? 'Implantado' : 'No implantado'),
        numCell(e.splittersCount),
        numCell(e.fusionsCount),
        numCell(e.connectorsCount),
        numCell(e.equipmentCount),
      ].join('')}</Row>`),
      `<Row>${strCell('')}</Row>`,
      `<Row>${[
        'Cable', 'Hilos', 'Longitud (m)', 'Reserva (m)', 'Total (m)', 'Estado', 'Origen', 'Destino',
      ].map(h => strCell(h, 'hdr')).join('')}</Row>`,
      ...data.cables.map(c => `<Row>${[
        strCell(c.name),
        numCell(c.fiber_count),
        numCell(c.length_m),
        numCell(c.slack_m),
        numCell(c.total_m, 'bold'),
        strCell(c.implanted ? 'Implantado' : 'No implantado'),
        strCell(c.from_name || '—'),
        strCell(c.to_name || '—'),
      ].join('')}</Row>`),
    ].join('\n');

    const xls = `<?xml version="1.0" encoding="UTF-8"?>
<?mso-application progid="Excel.Sheet"?>
<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet"
 xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet">
 <Styles>
  <Style ss:ID="title"><Font ss:Bold="1" ss:Size="13"/></Style>
  <Style ss:ID="sub"><Font ss:Color="#475569" ss:Size="10"/></Style>
  <Style ss:ID="hdr"><Font ss:Bold="1" ss:Color="#FFFFFF"/><Interior ss:Color="#1E3A8A" ss:Pattern="Solid"/></Style>
  <Style ss:ID="bold"><Font ss:Bold="1"/></Style>
 </Styles>
 <Worksheet ss:Name="Inventario BOM">
  <Table>${bomRows}</Table>
 </Worksheet>
 <Worksheet ss:Name="Detalle de Red">
  <Table>${detailRows}</Table>
 </Worksheet>
</Workbook>`;

    triggerDownload(`inventario-fttx-${scope}.xls`, 'application/vnd.ms-excel;charset=utf-8', xls);
  };

  const handleToggleEl = async (id: number, status: string) => {
    setBusyKey(`el:${id}`);
    try {
      await onToggleElementStatus(id, status);
      await load(scope);
    } finally {
      setBusyKey(null);
    }
  };

  const handleToggleCab = async (id: number, status: string) => {
    setBusyKey(`cab:${id}`);
    try {
      await onToggleCableStatus(id, status);
      await load(scope);
    } finally {
      setBusyKey(null);
    }
  };

  const hasAnyStock = Object.keys(stock).length > 0;

  return (
    <div className={`modal-backdrop ${fullscreen ? 'is-fullscreen' : ''}`} onClick={onClose}>
      <div
        className={`modal inventory-modal ${fullscreen ? 'is-fullscreen' : ''}`}
        role="dialog"
        aria-label="Inventario y Materiales BOM"
        onClick={e => e.stopPropagation()}
      >
        <header>
          <div className="row" style={{ marginTop: 0, alignItems: 'center', gap: 10 }}>
            <h3><IconInventory /> Inventario y Materiales (BOM)</h3>
            <div className="inv-scope-bar" role="group" aria-label="Filtro de implantación">
              {(['all', 'no_implantado', 'implantado'] as InventoryScope[]).map(sc => (
                <button
                  key={sc}
                  type="button"
                  id={`inv-scope-${sc}`}
                  className={scope === sc ? 'active' : ''}
                  onClick={() => setScope(sc)}
                >
                  {SCOPE_LABELS[sc]}
                </button>
              ))}
            </div>
          </div>

          <div className="row" style={{ marginTop: 0 }}>
            <button
              type="button"
              id="inv-refresh"
              className="modal-head-btn"
              title="Actualizar inventario"
              disabled={loading}
              onClick={() => void load(scope)}
            >
              <IconRefresh /> Actualizar
            </button>
            <button
              type="button"
              id="inv-fullscreen"
              className={`modal-head-btn ${fullscreen ? 'active' : ''}`}
              title={fullscreen ? 'Restaurar tamaño' : 'Pantalla completa'}
              aria-label={fullscreen ? 'Restaurar tamaño' : 'Pantalla completa'}
              onClick={() => setFullscreen(f => !f)}
            >
              {fullscreen ? <IconRestore /> : <IconMaximize />}
            </button>
            <button type="button" id="inv-close" className="modal-head-btn" onClick={onClose}>
              <IconClose /> Cerrar
            </button>
          </div>
        </header>

        <div className="inv-body">
          {error && <div className="result bad">⚠ {error}</div>}
          {info && (
            <div className="result ok" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span>✔ {info}</span>
              <button type="button" onClick={() => setInfo(null)} style={{ border: 0, background: 'transparent', cursor: 'pointer' }}>✕</button>
            </div>
          )}

          {/* Tarjetas KPI */}
          <div className="inv-kpi-grid">
            <div className="inv-kpi-card">
              <span className="inv-kpi-label">Cajas NAP (vacías)</span>
              <strong id="kpi-naps-net">{liveSummary.naps.net}</strong>
              <span className="inv-kpi-sub">Total: {liveSummary.naps.gross} · Almacén: -{liveSummary.naps.deducted}</span>
            </div>
            <div className="inv-kpi-card">
              <span className="inv-kpi-label">Splitters ópticos</span>
              <strong id="kpi-splitters-net">{liveSummary.splitters.net}</strong>
              <span className="inv-kpi-sub">Total: {liveSummary.splitters.gross} · Almacén: -{liveSummary.splitters.deducted}</span>
            </div>
            <div className="inv-kpi-card">
              <span className="inv-kpi-label">Fibra óptica (m)</span>
              <strong id="kpi-fiber-net">{liveSummary.fiberMeters.net} m</strong>
              <span className="inv-kpi-sub">Total: {liveSummary.fiberMeters.gross} m · Almacén: -{liveSummary.fiberMeters.deducted} m</span>
            </div>
            <div className="inv-kpi-card">
              <span className="inv-kpi-label">Fusiones</span>
              <strong id="kpi-fusions-net">{liveSummary.fusions.net}</strong>
              <span className="inv-kpi-sub">Total: {liveSummary.fusions.gross} · Almacén: -{liveSummary.fusions.deducted}</span>
            </div>
            <div className="inv-kpi-card">
              <span className="inv-kpi-label">Conectores</span>
              <strong id="kpi-connectors-net">{liveSummary.connectors.net}</strong>
              <span className="inv-kpi-sub">Total: {liveSummary.connectors.gross} · Almacén: -{liveSummary.connectors.deducted}</span>
            </div>
            <div className="inv-kpi-card">
              <span className="inv-kpi-label">CEOs / Postes</span>
              <strong>{liveSummary.ceos.net} / {liveSummary.poles.net}</strong>
              <span className="inv-kpi-sub">
                Red: {liveSummary.elementsCount.planned} por implantar · {liveSummary.elementsCount.implanted} implantados
              </span>
            </div>
          </div>

          {/* Barra de pestañas y acciones */}
          <div className="inv-toolbar-row">
            <div className="tabs" style={{ marginBottom: 0 }}>
              <button
                type="button"
                id="inv-tab-summary"
                className={tab === 'summary' ? 'active' : ''}
                onClick={() => setTab('summary')}
              >
                Resumen por material (BOM)
              </button>
              <button
                type="button"
                id="inv-tab-detail"
                className={tab === 'detail' ? 'active' : ''}
                onClick={() => setTab('detail')}
              >
                Detalle de elementos y cables ({data ? data.elements.length + data.cables.length : 0})
              </button>
            </div>

            <div className="inv-export-actions">
              {hasAnyStock && (
                <button type="button" id="inv-clear-stock" onClick={() => void clearAllStock()}>
                  Limpiar almacén
                </button>
              )}
              <button
                type="button"
                id="inv-save-stock"
                disabled={saving}
                onClick={() => void persistStock(stock, false)}
              >
                {saving ? 'Guardando…' : 'Guardar almacén'}
              </button>
              <button type="button" id="inv-export-xls" className="primary" disabled={!data} onClick={downloadExcelXls}>
                Exportar Excel (.xls)
              </button>
              <button type="button" id="inv-export-csv" disabled={!data} onClick={downloadCsv}>
                Exportar CSV
              </button>
              <button type="button" id="inv-print" className="unifilar-no-print" onClick={() => window.print()}>
                Imprimir / PDF
              </button>
            </div>
          </div>

          {tab === 'summary' ? (
            <>
              <div className="inv-note-banner">
                <b>Nota sobre cajas NAP y splitters:</b> las cajas NAP se contabilizan <b>vacías</b> (sin splitter incluido). Si en tu almacén tienes NAPs que ya incluyen splitter, descuenta tanto las cajas en la fila <i>Cajas NAP (CTO)</i> como los splitters incluidos en la fila <i>Splitter óptico</i> correspondiente.
              </div>

              <div className="inv-filters-row">
                <div className="inv-cat-pills">
                  {categories.map(cat => (
                    <button
                      key={cat}
                      type="button"
                      className={catFilter === cat ? 'active' : ''}
                      onClick={() => setCatFilter(cat)}
                    >
                      {cat === 'ALL' ? 'Todas' : cat}
                    </button>
                  ))}
                </div>
                <div className="inv-search-wrap">
                  <input
                    id="inv-search"
                    type="search"
                    placeholder="Buscar material o detalle…"
                    value={search}
                    onChange={e => setSearch(e.target.value)}
                  />
                  <label className="inv-check-lbl">
                    <input type="checkbox" checked={hideZero} onChange={e => setHideZero(e.target.checked)} />
                    <span>Ocultar ceros</span>
                  </label>
                </div>
              </div>

              <div className="inv-table-wrap">
                <table className="inv-table" id="inv-bom-table">
                  <thead>
                    <tr>
                      <th>Categoría</th>
                      <th>Elemento / Material</th>
                      <th className="num">Unidad</th>
                      <th className="num">Implantado</th>
                      <th className="num">No implantado</th>
                      <th className="num">Total (filtro)</th>
                      <th>En almacén (quitar)</th>
                      <th className="num">Neto requerido</th>
                    </tr>
                  </thead>
                  <tbody>
                    {loading && !data ? (
                      <tr><td colSpan={8} className="empty-cell">Calculando inventario…</td></tr>
                    ) : filteredItems.length === 0 ? (
                      <tr><td colSpan={8} className="empty-cell">Sin materiales que coincidan con el filtro actual.</td></tr>
                    ) : (
                      filteredItems.map(r => {
                        const step = r.unit === 'm' ? 10 : 1;
                        return (
                          <tr key={r.key} data-inv-key={r.key}>
                            <td>
                              <span className={`inv-cat-badge ${CAT_BADGE_CLASS[r.category] || ''}`}>{r.category}</span>
                            </td>
                            <td>
                              <div className="inv-item-title">{r.item}</div>
                              <div className="inv-item-sub">
                                {r.spec}{r.detail ? ` · ${r.detail}` : ''}
                              </div>
                            </td>
                            <td className="num mono">{r.unit}</td>
                            <td className="num mono muted">{r.implanted}</td>
                            <td className="num mono muted">{r.planned}</td>
                            <td className="num mono"><b>{r.quantity}</b></td>
                            <td>
                              <div className="inv-deduct-ctrl">
                                <button
                                  type="button"
                                  aria-label={`Restar ${step} a almacén de ${r.item}`}
                                  onClick={() => updateStockKey(r.key, r.deducted - step)}
                                  disabled={r.deducted <= 0}
                                >
                                  −
                                </button>
                                <input
                                  type="number"
                                  min={0}
                                  step={r.unit === 'm' ? 10 : 1}
                                  aria-label={`Cantidad en almacén de ${r.item}`}
                                  value={r.deducted || ''}
                                  placeholder="0"
                                  onChange={e => updateStockKey(r.key, e.target.value === '' ? 0 : Number(e.target.value))}
                                />
                                <button
                                  type="button"
                                  aria-label={`Sumar ${step} a almacén de ${r.item}`}
                                  onClick={() => updateStockKey(r.key, r.deducted + step)}
                                >
                                  +
                                </button>
                                {r.quantity > 0 && (
                                  <button
                                    type="button"
                                    className="all-btn"
                                    title={`Descontar todo (${r.quantity})`}
                                    onClick={() => updateStockKey(r.key, r.quantity)}
                                  >
                                    Todo
                                  </button>
                                )}
                              </div>
                            </td>
                            <td className={`num mono inv-net-cell ${r.net === 0 ? 'zero' : 'need'}`}>
                              {r.net}
                            </td>
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                  {filteredItems.length > 0 && (
                    <tfoot>
                      {filteredTotals.undCount > 0 && (
                        <tr>
                          <td colSpan={5}><b>Total visible en unidades ({filteredTotals.undCount} filas)</b></td>
                          <td className="num mono"><b>{filteredTotals.undGross}</b></td>
                          <td className="num mono muted">−{filteredTotals.undDeducted}</td>
                          <td className="num mono"><b>{filteredTotals.undNet} und</b></td>
                        </tr>
                      )}
                      {filteredTotals.mCount > 0 && (
                        <tr>
                          <td colSpan={5}><b>Total visible en fibra ({filteredTotals.mCount} filas)</b></td>
                          <td className="num mono"><b>{filteredTotals.mGross}</b></td>
                          <td className="num mono muted">−{filteredTotals.mDeducted}</td>
                          <td className="num mono"><b>{filteredTotals.mNet} m</b></td>
                        </tr>
                      )}
                    </tfoot>
                  )}
                </table>
              </div>
            </>
          ) : (
            <div className="inv-detail-stack">
              <div className="inv-detail-section">
                <h4>Elementos de planta ({data?.elements.length ?? 0})</h4>
                <div className="inv-table-wrap">
                  <table className="inv-table" id="inv-elements-table">
                    <thead>
                      <tr>
                        <th>Tipo</th>
                        <th>Nombre</th>
                        <th>Estado</th>
                        <th className="num">Splitters</th>
                        <th className="num">Fusiones</th>
                        <th className="num">Conectores</th>
                        <th>Acciones</th>
                      </tr>
                    </thead>
                    <tbody>
                      {!data?.elements.length ? (
                        <tr><td colSpan={7} className="empty-cell">No hay elementos en este filtro.</td></tr>
                      ) : (
                        data.elements.map(el => {
                          const st = TYPE_STYLE[el.type];
                          const isBusy = busyKey === `el:${el.id}`;
                          return (
                            <tr key={el.id}>
                              <td>
                                <span className="inv-el-tag">
                                  <span className="dot" style={{ background: st?.color || '#64748b' }} />
                                  {el.type}
                                </span>
                              </td>
                              <td><b>{el.name}</b></td>
                              <td>
                                <button
                                  type="button"
                                  className={`implant-toggle ${el.implanted ? 'on' : 'off'}`}
                                  disabled={isBusy}
                                  aria-pressed={el.implanted}
                                  onClick={() => void handleToggleEl(el.id, el.status)}
                                >
                                  <span className="implant-switch"><span className="implant-knob" /></span>
                                  <span>{el.implanted ? 'Implantado' : 'No implantado'}</span>
                                </button>
                              </td>
                              <td className="num mono">{el.splittersCount}</td>
                              <td className="num mono">{el.fusionsCount}</td>
                              <td className="num mono">{el.connectorsCount}</td>
                              <td>
                                {HAS_DIAGRAM.includes(el.type) ? (
                                  <button type="button" onClick={() => { onClose(); onOpenElement(el.id); }}>
                                    Diagrama
                                  </button>
                                ) : (
                                  <span className="muted">—</span>
                                )}
                              </td>
                            </tr>
                          );
                        })
                      )}
                    </tbody>
                  </table>
                </div>
              </div>

              <div className="inv-detail-section">
                <h4>Cables de fibra ({data?.cables.length ?? 0})</h4>
                <div className="inv-table-wrap">
                  <table className="inv-table" id="inv-cables-table">
                    <thead>
                      <tr>
                        <th>Cable</th>
                        <th className="num">Hilos</th>
                        <th className="num">Longitud</th>
                        <th className="num">Reserva</th>
                        <th className="num">Total (m)</th>
                        <th>Recorrido</th>
                        <th>Estado</th>
                      </tr>
                    </thead>
                    <tbody>
                      {!data?.cables.length ? (
                        <tr><td colSpan={7} className="empty-cell">No hay cables en este filtro.</td></tr>
                      ) : (
                        data.cables.map(c => {
                          const isBusy = busyKey === `cab:${c.id}`;
                          return (
                            <tr key={c.id}>
                              <td><b>{c.name}</b></td>
                              <td className="num mono">{c.fiber_count} FO</td>
                              <td className="num mono">{c.length_m} m</td>
                              <td className="num mono muted">{c.slack_m} m</td>
                              <td className="num mono"><b>{c.total_m} m</b></td>
                              <td className="muted">{c.from_name || '—'} → {c.to_name || '—'}</td>
                              <td>
                                <button
                                  type="button"
                                  className={`implant-toggle ${c.implanted ? 'on' : 'off'}`}
                                  disabled={isBusy}
                                  aria-pressed={c.implanted}
                                  onClick={() => void handleToggleCab(c.id, c.status)}
                                >
                                  <span className="implant-switch"><span className="implant-knob" /></span>
                                  <span>{c.implanted ? 'Implantado' : 'No implantado'}</span>
                                </button>
                              </td>
                            </tr>
                          );
                        })
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
