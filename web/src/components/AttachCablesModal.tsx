import { useMemo, useState } from 'react';
import { Cable, NetElement } from '../api';
import { TYPE_STYLE, isImplanted } from '../elementTypes';

interface AttachCablesModalProps {
  element: NetElement;
  elements: NetElement[];
  cables: Cable[];
  onUpdateCableEndpoint: (cableId: number, end: 'from' | 'to', targetElementId: number | null) => Promise<void>;
  onAttachMany: (items: { cableId: number; end: 'from' | 'to' }[]) => Promise<void>;
  onClose: () => void;
}

const NEARBY_RADIUS_M = 50;

function distM(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const r = (d: number) => (d * Math.PI) / 180;
  const h = Math.sin(r(lat2 - lat1) / 2) ** 2 +
    Math.cos(r(lat1)) * Math.cos(r(lat2)) * Math.sin(r(lng2 - lng1) / 2) ** 2;
  return 2 * 6371008.8 * Math.asin(Math.sqrt(h));
}

export default function AttachCablesModal({
  element,
  elements,
  cables,
  onUpdateCableEndpoint,
  onAttachMany,
  onClose,
}: AttachCablesModalProps) {
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<'all' | 'loose' | 'nearby'>('all');
  const [tipOverride, setTipOverride] = useState<Record<number, 'from' | 'to'>>({});
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const elById = useMemo(() => new Map(elements.map(e => [e.id, e])), [elements]);

  const analyzed = useMemo(() => {
    return cables
      .filter(c => c.coordinates.length >= 2)
      .map(c => {
        const start = c.coordinates[0];
        const end = c.coordinates[c.coordinates.length - 1];
        const fromDistM = distM(element.lat, element.lng, start[1], start[0]);
        const toDistM = distM(element.lat, element.lng, end[1], end[0]);
        const minDistM = Math.min(fromDistM, toDistM);
        const attachedEnd: 'from' | 'to' | null =
          c.from_element_id === element.id ? 'from'
            : c.to_element_id === element.id ? 'to'
              : null;
        const fromLoose = c.from_element_id == null;
        const toLoose = c.to_element_id == null;
        let defaultEnd: 'from' | 'to' = fromDistM <= toDistM ? 'from' : 'to';
        if (fromLoose && !toLoose && fromDistM <= 120) defaultEnd = 'from';
        else if (toLoose && !fromLoose && toDistM <= 120) defaultEnd = 'to';
        return {
          cable: c,
          fromDistM,
          toDistM,
          minDistM,
          attachedEnd,
          fromLoose,
          toLoose,
          defaultEnd,
        };
      })
      .sort((a, b) => a.minDistM - b.minDistM);
  }, [cables, element.id, element.lat, element.lng]);

  const attached = useMemo(
    () => analyzed.filter(x => x.attachedEnd != null),
    [analyzed],
  );

  const nearbyLoose = useMemo(() => {
    const items: { cableId: number; end: 'from' | 'to'; name: string; distM: number }[] = [];
    for (const item of analyzed) {
      if (item.attachedEnd != null) continue;
      const cand: { end: 'from' | 'to'; d: number }[] = [];
      if (item.fromLoose && item.fromDistM <= NEARBY_RADIUS_M) cand.push({ end: 'from', d: item.fromDistM });
      if (item.toLoose && item.toDistM <= NEARBY_RADIUS_M) cand.push({ end: 'to', d: item.toDistM });
      if (!cand.length) continue;
      cand.sort((a, b) => a.d - b.d);
      items.push({ cableId: item.cable.id, end: cand[0].end, name: item.cable.name, distM: cand[0].d });
    }
    return items;
  }, [analyzed]);

  const others = useMemo(() => {
    const q = search.trim().toLowerCase();
    return analyzed.filter(item => {
      if (item.attachedEnd != null) return false;
      const hasLoose = item.fromLoose || item.toLoose;
      if (filter === 'loose' && !hasLoose) return false;
      if (filter === 'nearby' && item.minDistM > NEARBY_RADIUS_M) return false;
      if (!q) return true;
      const fromName = elById.get(item.cable.from_element_id ?? -1)?.name ?? '';
      const toName = elById.get(item.cable.to_element_id ?? -1)?.name ?? '';
      return `${item.cable.name} ${item.cable.fiber_count} fo ${fromName} ${toName}`.toLowerCase().includes(q);
    });
  }, [analyzed, filter, search, elById]);

  const handleAction = async (fn: () => Promise<void>) => {
    if (busy) return;
    setErr(null);
    setBusy(true);
    try {
      await fn();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal attach-modal" onClick={e => e.stopPropagation()}>
        <header>
          <h3>
            <span className="dot" style={{ background: TYPE_STYLE[element.type]?.color }} />
            Asociar cables a {element.name}
          </h3>
          <div className="row" style={{ marginTop: 0 }}>
            <span className="muted" style={{ fontSize: 12, color: '#cbd5e1' }}>
              {TYPE_STYLE[element.type]?.label}
              {element.properties?.poste ? ` · Poste ${element.properties.poste}` : ''}
            </span>
            <button type="button" onClick={onClose}>Cerrar</button>
          </div>
        </header>

        <div className="attach-body">
          {err && <div className="error" onClick={() => setErr(null)}>{err}</div>}

          {nearbyLoose.length > 0 && (
            <div className="attach-loose-banner" id="attach-loose-banner">
              <div>
                <b>⚡ {nearbyLoose.length} {nearbyLoose.length === 1 ? 'punta suelta cercana' : 'puntas sueltas cercanas'}</b>
                <div className="attach-loose-sub">
                  A menos de {NEARBY_RADIUS_M} m ({nearbyLoose.map(x => `${x.name} · ${Math.round(x.distM)} m`).join(', ')}).
                </div>
              </div>
              <button
                type="button"
                id="attach-all-loose-btn"
                className="primary"
                disabled={busy}
                onClick={() => void handleAction(() => onAttachMany(nearbyLoose.map(x => ({ cableId: x.cableId, end: x.end }))))}
              >
                ⚡ Asociar {nearbyLoose.length === 1 ? 'punta suelta' : `${nearbyLoose.length} puntas sueltas`}
              </button>
            </div>
          )}

          <section className="attach-section">
            <div className="attach-sec-head">
              <h4>Cables asociados a {element.name} ({attached.length})</h4>
            </div>
            {attached.length === 0 ? (
              <p className="muted" style={{ margin: '4px 0' }}>
                Esta caja aún no tiene puntas de fibra asociadas. Elige una punta suelta o mueve un extremo de otra caja abajo.
              </p>
            ) : (
              <div className="attach-list">
                {attached.map(({ cable, attachedEnd }) => {
                  const otherId = attachedEnd === 'from' ? cable.to_element_id : cable.from_element_id;
                  const otherEl = otherId != null ? elById.get(otherId) : null;
                  const imp = isImplanted(cable.status);
                  return (
                    <div key={cable.id} className="attach-row is-attached">
                      <div className="attach-row-info">
                        <div className="attach-row-title">
                          <b>{cable.name}</b>
                          <span className="sidebar-fo-badge">{cable.fiber_count} FO</span>
                          <span className="attach-badge is-dir">
                            {attachedEnd === 'to' ? 'Entrada (fin)' : 'Salida (inicio)'}
                          </span>
                          {!imp && <span className="sidebar-plan-tag">plan.</span>}
                        </div>
                        <div className="attach-row-sub">
                          {Math.round(cable.length_m)} m · Otro extremo:{' '}
                          {otherEl ? <b>{otherEl.name}</b> : <span className="attach-warn-txt">Punta suelta</span>}
                        </div>
                      </div>
                      <button
                        type="button"
                        className="danger"
                        data-detach-cable={cable.id}
                        disabled={busy}
                        onClick={() => void handleAction(() => onUpdateCableEndpoint(cable.id, attachedEnd!, null))}
                      >
                        Desasociar
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          <section className="attach-section">
            <div className="attach-sec-head">
              <h4>Otros cables del proyecto (cercanos primero)</h4>
              <div className="attach-filter-bar">
                <input
                  type="search"
                  placeholder="Buscar cable o caja actual…"
                  value={search}
                  onChange={e => setSearch(e.target.value)}
                />
                <div className="sidebar-status-pills" role="group" aria-label="Filtrar cables">
                  <button type="button" className={filter === 'all' ? 'active' : ''} onClick={() => setFilter('all')}>Todos</button>
                  <button type="button" className={filter === 'loose' ? 'active' : ''} onClick={() => setFilter('loose')}>Sueltas</button>
                  <button type="button" className={filter === 'nearby' ? 'active' : ''} onClick={() => setFilter('nearby')}>≤ {NEARBY_RADIUS_M} m</button>
                </div>
              </div>
            </div>

            {others.length === 0 ? (
              <p className="muted" style={{ margin: '4px 0' }}>No hay cables que coincidan con este filtro.</p>
            ) : (
              <div className="attach-list">
                {others.map(item => {
                  const { cable, fromDistM, toDistM, defaultEnd } = item;
                  const activeEnd = tipOverride[cable.id] ?? defaultEnd;
                  const activeDist = activeEnd === 'from' ? fromDistM : toDistM;
                  const ownerId = activeEnd === 'from' ? cable.from_element_id : cable.to_element_id;
                  const otherId = activeEnd === 'from' ? cable.to_element_id : cable.from_element_id;
                  const ownerEl = ownerId != null ? elById.get(ownerId) : null;
                  const isLoose = ownerId == null;
                  const disabledSelfLoop = otherId === element.id;
                  return (
                    <div key={cable.id} className={`attach-row ${isLoose ? 'is-loose' : ''}`}>
                      <div className="attach-row-info">
                        <div className="attach-row-title">
                          <b>{cable.name}</b>
                          <span className="sidebar-fo-badge">{cable.fiber_count} FO</span>
                          <span className={`attach-badge ${isLoose ? 'is-loose' : 'is-owned'}`}>
                            {isLoose ? 'Punta suelta' : `En: ${ownerEl?.name ?? `#${ownerId}`}`}
                          </span>
                          <span className="attach-dist">{Math.round(activeDist)} m</span>
                        </div>
                        <div className="attach-row-sub">
                          <span className="attach-tip-seg" role="group" aria-label={`Elegir punta de ${cable.name}`}>
                            <button
                              type="button"
                              className={activeEnd === 'from' ? 'active' : ''}
                              onClick={() => setTipOverride(prev => ({ ...prev, [cable.id]: 'from' }))}
                            >
                              Inicio ({Math.round(fromDistM)} m{cable.from_element_id ? ` · ${elById.get(cable.from_element_id)?.name ?? ''}` : ' · libre'})
                            </button>
                            <button
                              type="button"
                              className={activeEnd === 'to' ? 'active' : ''}
                              onClick={() => setTipOverride(prev => ({ ...prev, [cable.id]: 'to' }))}
                            >
                              Fin ({Math.round(toDistM)} m{cable.to_element_id ? ` · ${elById.get(cable.to_element_id)?.name ?? ''}` : ' · libre'})
                            </button>
                          </span>
                        </div>
                      </div>
                      <button
                        type="button"
                        className={isLoose ? 'primary' : ''}
                        data-attach-cable={cable.id}
                        disabled={busy || disabledSelfLoop}
                        title={disabledSelfLoop
                          ? 'El otro extremo ya apunta a esta caja'
                          : isLoose
                            ? `Asociar punta a ${element.name} y ajustar extremo`
                            : `Mover esta punta desde ${ownerEl?.name ?? 'otra caja'} hacia ${element.name} (desconecta hilos en la caja anterior)`}
                        onClick={() => void handleAction(() => onUpdateCableEndpoint(cable.id, activeEnd, element.id))}
                      >
                        {isLoose ? 'Asociar' : 'Mover aquí'}
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}
