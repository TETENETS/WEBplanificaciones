import { useMemo, useState } from 'react';
import type { Cable, ElementType, NetElement } from '../api';
import { HAS_DIAGRAM, isImplanted, NO_IMPLANTED_COLOR, TYPE_STYLE } from '../elementTypes';
import { IconClose } from './Icons';

interface MapSidebarProps {
  elements: NetElement[];
  cables: Cable[];
  selectedCableIds: Set<number>;
  activeEditCableId: number | null;
  onToggleCableSelect: (id: number) => void;
  onSetSelectedCables: (ids: number[]) => void;
  onFocusElement: (el: NetElement) => void;
  onFocusCable: (c: Cable) => void;
  onFitSelectedCables: () => void;
  onOpenDiagram: (el: NetElement) => void;
  onEditElement: (el: NetElement) => void;
  onToggleElementImplanted: (el: NetElement) => void;
  onEditCable: (c: Cable) => void;
  onToggleCableImplanted: (c: Cable) => void;
  onClose: () => void;
}

const FOLDER_ORDER: { type: ElementType; label: string }[] = [
  { type: 'NODO', label: 'Nodos principales' },
  { type: 'CEO', label: 'Cajas de empalme (CEO)' },
  { type: 'CTO', label: 'Cajas NAP (CTO)' },
  { type: 'CLIENTE', label: 'Clientes' },
  { type: 'CAMARA', label: 'Cámaras' },
  { type: 'POSTE', label: 'Postes' },
];

const round1 = (n: number) => Math.round((Number(n) || 0) * 10) / 10;

export default function MapSidebar({
  elements,
  cables,
  selectedCableIds,
  activeEditCableId,
  onToggleCableSelect,
  onSetSelectedCables,
  onFocusElement,
  onFocusCable,
  onFitSelectedCables,
  onOpenDiagram,
  onEditElement,
  onToggleElementImplanted,
  onEditCable,
  onToggleCableImplanted,
  onClose,
}: MapSidebarProps) {
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'no_implantado' | 'implantado'>('all');
  const [copiedMsg, setCopiedMsg] = useState(false);
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>((): Record<string, boolean> => {
    const poleCount = elements.filter(e => e.type === 'POSTE').length;
    return poleCount > 15 ? { POSTE: true } : {};
  });

  const elById = useMemo(() => new Map(elements.map(e => [e.id, e])), [elements]);
  const q = search.trim().toLowerCase();

  const matchesStatus = (st?: string | null) => {
    if (statusFilter === 'all') return true;
    const imp = isImplanted(st);
    return statusFilter === 'implantado' ? imp : !imp;
  };

  const filteredCables = useMemo(() => {
    return cables.filter(c => {
      if (!matchesStatus(c.status)) return false;
      if (!q) return true;
      const from = elById.get(c.from_element_id ?? -1)?.name || '';
      const to = elById.get(c.to_element_id ?? -1)?.name || '';
      return `${c.name} ${c.fiber_count} fo ${from} ${to}`.toLowerCase().includes(q);
    });
  }, [cables, statusFilter, q, elById]);

  const groupedElements = useMemo(() => {
    const out = new Map<ElementType, NetElement[]>();
    for (const f of FOLDER_ORDER) out.set(f.type, []);
    for (const el of elements) {
      if (!matchesStatus(el.status)) continue;
      if (q && !`${el.name} ${TYPE_STYLE[el.type]?.label || ''} ${el.type}`.toLowerCase().includes(q)) continue;
      out.get(el.type)?.push(el);
    }
    return out;
  }, [elements, statusFilter, q]);

  const totalVisibleCablesM = useMemo(
    () => round1(filteredCables.reduce((acc, c) => acc + (Number(c.length_m) || 0) + (Number(c.slack_m) || 0), 0)),
    [filteredCables],
  );

  const selectedSummary = useMemo(() => {
    const sel = cables.filter(c => selectedCableIds.has(c.id));
    const byFo = new Map<number, number>();
    let totalM = 0;
    let slackM = 0;
    for (const c of sel) {
      const m = (Number(c.length_m) || 0) + (Number(c.slack_m) || 0);
      totalM += m;
      slackM += Number(c.slack_m) || 0;
      const fc = Number(c.fiber_count) || 1;
      byFo.set(fc, (byFo.get(fc) || 0) + m);
    }
    const breakdown = [...byFo.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([fc, m]) => `${fc} FO: ${round1(m)} m`)
      .join(' · ');
    return {
      count: sel.length,
      totalM: round1(totalM),
      slackM: round1(slackM),
      breakdown,
      names: sel.map(c => c.name),
    };
  }, [cables, selectedCableIds]);

  const toggleFolder = (key: string) => {
    setCollapsed(prev => ({ ...prev, [key]: !prev[key] }));
  };

  const allVisibleSelected = filteredCables.length > 0 && filteredCables.every(c => selectedCableIds.has(c.id));

  const copySum = () => {
    if (!selectedSummary.count) return;
    const text = `Fibras seleccionadas (${selectedSummary.count}): ${selectedSummary.totalM} m` +
      (selectedSummary.breakdown ? ` [${selectedSummary.breakdown}]` : '') +
      ` — ${selectedSummary.names.join(', ')}`;
    navigator.clipboard?.writeText(text).catch(() => {});
    setCopiedMsg(true);
    setTimeout(() => setCopiedMsg(false), 1800);
  };

  return (
    <aside id="map-sidebar" className="map-sidebar unifilar-no-print" aria-label="Elementos y fibras del mapa">
      <div className="sidebar-head">
        <div className="sidebar-title-wrap">
          <strong>Elementos del mapa</strong>
          <span className="sidebar-total-badge">{elements.length + cables.length}</span>
        </div>
        <button
          type="button"
          id="sidebar-close"
          className="dock-action-btn is-close"
          title="Ocultar panel de elementos (S)"
          aria-label="Ocultar panel de elementos"
          onClick={onClose}
        >
          <IconClose />
        </button>
      </div>

      <div className="sidebar-filters">
        <input
          id="sidebar-search"
          type="search"
          placeholder="Buscar NAP, CEO, poste, fibra…"
          value={search}
          onChange={e => setSearch(e.target.value)}
        />
        <div className="sidebar-status-pills" role="group" aria-label="Filtrar por estado">
          {([
            { id: 'all', label: 'Todos' },
            { id: 'no_implantado', label: 'No imp.' },
            { id: 'implantado', label: 'Imp.' },
          ] as const).map(st => (
            <button
              key={st.id}
              type="button"
              className={statusFilter === st.id ? 'active' : ''}
              onClick={() => setStatusFilter(st.id)}
            >
              {st.label}
            </button>
          ))}
        </div>
      </div>

      <div className="sidebar-tree">
        {/* Carpeta de cables con selección múltiple y suma */}
        <div className="sidebar-folder">
          <div className="sidebar-folder-head" onClick={() => toggleFolder('CABLES')}>
            <span className="sidebar-folder-toggle">{collapsed.CABLES ? '▸' : '▾'}</span>
            <span className="dot" style={{ background: '#0ea5e9' }} />
            <span className="sidebar-folder-name">Cables de fibra</span>
            <span className="sidebar-folder-meta">{filteredCables.length} · {totalVisibleCablesM} m</span>
          </div>

          {!collapsed.CABLES && (
            <div className="sidebar-folder-body">
              {filteredCables.length > 0 && (
                <div className="sidebar-cable-bulk">
                  <button
                    type="button"
                    id="sidebar-select-all-cables"
                    onClick={() => {
                      const next = new Set(selectedCableIds);
                      if (allVisibleSelected) filteredCables.forEach(c => next.delete(c.id));
                      else filteredCables.forEach(c => next.add(c.id));
                      onSetSelectedCables([...next]);
                    }}
                  >
                    {allVisibleSelected ? 'Quitar visibles' : 'Sel. todos'}
                  </button>
                  {selectedCableIds.size > 0 && (
                    <button type="button" onClick={() => onSetSelectedCables([])}>Limpiar ({selectedCableIds.size})</button>
                  )}
                </div>
              )}

              {filteredCables.length === 0 ? (
                <div className="sidebar-empty">Sin cables en este filtro</div>
              ) : (
                filteredCables.map(c => {
                  const checked = selectedCableIds.has(c.id);
                  const imp = isImplanted(c.status);
                  const totalM = round1((Number(c.length_m) || 0) + (Number(c.slack_m) || 0));
                  const editing = activeEditCableId === c.id;
                  return (
                    <div
                      key={c.id}
                      className={`sidebar-row sidebar-cable-row ${checked ? 'checked' : ''} ${editing ? 'editing' : ''}`}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        data-cable-check={c.id}
                        aria-label={`Sumar metraje de ${c.name}`}
                        onChange={() => onToggleCableSelect(c.id)}
                      />
                      <button
                        type="button"
                        className="sidebar-row-main"
                        onClick={() => onFocusCable(c)}
                        title={`Enfocar ${c.name} (${totalM} m)`}
                      >
                        <span className="sidebar-row-top">
                          <span className="sidebar-row-name">{c.name}</span>
                          {(c.from_element_id == null || c.to_element_id == null) && (
                            <span
                              className="sidebar-warn-tag"
                              title="Este cable tiene al menos una punta sin asociar a una caja"
                            >
                              suelta
                            </span>
                          )}
                          <span className="sidebar-fo-badge">{c.fiber_count} FO</span>
                        </span>
                        <span className="sidebar-row-sub">
                          <span>{totalM} m</span>
                          {(c.slack_m ?? 0) > 0 && <span> (res. {c.slack_m} m)</span>}
                          <span> · {imp ? 'Implantado' : 'No imp.'}</span>
                        </span>
                      </button>
                      <div className="sidebar-row-actions">
                        <button
                          type="button"
                          className={`sidebar-status-dot ${imp ? 'on' : 'off'}`}
                          title={imp ? 'Implantado (clic para pasar a No implantado)' : 'No implantado (clic para marcar como Implantado)'}
                          aria-label={`Cambiar estado de ${c.name}`}
                          onClick={() => onToggleCableImplanted(c)}
                        />
                        <button
                          type="button"
                          data-edit-cable={c.id}
                          title="Editar trazado de fibra"
                          aria-label={`Editar trazado de ${c.name}`}
                          onClick={() => onEditCable(c)}
                        >
                          ✎
                        </button>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          )}
        </div>

        {/* Carpetas por tipo de elemento (estructura KMZ) */}
        {FOLDER_ORDER.map(folder => {
          const list = groupedElements.get(folder.type) || [];
          const isCollapsed = !!collapsed[folder.type];
          const st = TYPE_STYLE[folder.type];
          return (
            <div key={folder.type} className="sidebar-folder">
              <div className="sidebar-folder-head" onClick={() => toggleFolder(folder.type)}>
                <span className="sidebar-folder-toggle">{isCollapsed ? '▸' : '▾'}</span>
                <span className="dot" style={{ background: st.color }} />
                <span className="sidebar-folder-name">{folder.label}</span>
                <span className="sidebar-folder-meta">{list.length}</span>
              </div>

              {!isCollapsed && (
                <div className="sidebar-folder-body">
                  {list.length === 0 ? (
                    <div className="sidebar-empty">Sin elementos</div>
                  ) : (
                    list.map(el => {
                      const imp = isImplanted(el.status);
                      return (
                        <div key={el.id} className="sidebar-row">
                          <button
                            type="button"
                            className={`sidebar-status-dot ${imp ? 'on' : 'off'}`}
                            style={{ background: imp ? st.color : NO_IMPLANTED_COLOR }}
                            title={imp ? 'Implantado (clic para pasar a No implantado)' : 'No implantado (clic para marcar como Implantado)'}
                            aria-label={`Cambiar estado de ${el.name}`}
                            onClick={() => onToggleElementImplanted(el)}
                          />
                          <button
                            type="button"
                            className="sidebar-row-main"
                            onClick={() => onFocusElement(el)}
                            title={`Ubicar ${el.name} en el mapa`}
                          >
                            <span className="sidebar-row-top">
                              <span className="sidebar-row-name">{el.name}</span>
                              {el.properties?.poste && (
                                <span className="sidebar-pole-tag" title={`En poste ${el.properties.poste}`}>
                                  {el.properties.poste}
                                </span>
                              )}
                              {!imp && <span className="sidebar-plan-tag">plan.</span>}
                            </span>
                          </button>
                          <div className="sidebar-row-actions">
                            {HAS_DIAGRAM.includes(el.type) && (
                              <button
                                type="button"
                                title="Abrir diagrama lógico"
                                aria-label={`Abrir diagrama de ${el.name}`}
                                onClick={() => onOpenDiagram(el)}
                              >
                                ⊞
                              </button>
                            )}
                            <button
                              type="button"
                              title="Editar datos"
                              aria-label={`Editar datos de ${el.name}`}
                              onClick={() => onEditElement(el)}
                            >
                              ✎
                            </button>
                          </div>
                        </div>
                      );
                    })
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>

      {/* Suma en vivo de metrajes de fibras seleccionadas */}
      {selectedSummary.count > 0 && (
        <div id="sidebar-fiber-sum" className="sidebar-sum-bar">
          <div className="sidebar-sum-top">
            <span>{selectedSummary.count} {selectedSummary.count === 1 ? 'fibra seleccionada' : 'fibras seleccionadas'}</span>
            <strong id="sidebar-fiber-sum-val">
              {selectedSummary.totalM} m
              {selectedSummary.totalM >= 1000 && ` (${(selectedSummary.totalM / 1000).toFixed(2)} km)`}
            </strong>
          </div>
          {selectedSummary.breakdown && (
            <div className="sidebar-sum-breakdown">
              {selectedSummary.breakdown}
              {selectedSummary.slackM > 0 && ` · incl. ${selectedSummary.slackM} m reserva`}
            </div>
          )}
          <div className="sidebar-sum-actions">
            <button type="button" id="sidebar-fit-selected" onClick={onFitSelectedCables}>Encuadrar</button>
            <button type="button" id="sidebar-copy-sum" onClick={copySum}>
              {copiedMsg ? '✔ Copiado' : 'Copiar'}
            </button>
            <button type="button" id="sidebar-clear-selected" onClick={() => onSetSelectedCables([])}>Limpiar</button>
          </div>
        </div>
      )}
    </aside>
  );
}
