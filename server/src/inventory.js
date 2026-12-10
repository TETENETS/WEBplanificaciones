const round1 = n => Math.round((Number(n) || 0) * 10) / 10;

export function isImplantedStatus(status) {
  return status === 'implantado' || status === 'certificado';
}

export function normalizeInventoryScope(scope) {
  if (scope === 'no_implantado' || scope === 'implantado') return scope;
  return 'all';
}

export function normalizeStockMap(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out = {};
  for (const [k, v] of Object.entries(raw)) {
    if (typeof k !== 'string' || !k.trim()) continue;
    const n = Number(v);
    if (Number.isFinite(n) && n >= 0) {
      out[k] = round1(n);
    }
  }
  return out;
}

const ELEMENT_ROWS = [
  { type: 'CTO', always: true, item: 'Cajas NAP (CTO)', spec: 'Caja vacía (sin splitter incluido)', label: 'NAP' },
  { type: 'CEO', always: true, item: 'Cajas de empalme (CEO)', spec: 'Caja de empalme / mufa', label: 'CEO' },
  { type: 'POSTE', always: true, item: 'Postes', spec: 'Infraestructura aérea', label: 'Postes' },
  { type: 'NODO', always: false, item: 'Nodos principales', spec: 'POP / Cabecera', label: 'Nodos' },
  { type: 'CAMARA', always: false, item: 'Cámaras subterráneas', spec: 'Registro / canalización', label: 'Cámaras' },
  { type: 'CLIENTE', always: false, item: 'Acometidas / Clientes', spec: 'Punto de abonado', label: 'Clientes' },
];

const TYPE_SHORT = {
  CTO: 'NAP',
  CEO: 'CEO',
  NODO: 'Nodo',
  POSTE: 'Poste',
  CAMARA: 'Cámara',
  CLIENTE: 'Cliente',
};

function formatBreakdown(map) {
  return [...map.entries()]
    .filter(([, count]) => count > 0)
    .sort((a, b) => b[1] - a[1])
    .map(([type, count]) => `${count} en ${TYPE_SHORT[type] || type}`)
    .join(', ');
}

export function buildInventory(
  { elements = [], cables = [], splitters = [], connections = [], equipment = [] } = {},
  { scope = 'all', stock = {} } = {},
) {
  const normScope = normalizeInventoryScope(scope);
  const cleanStock = normalizeStockMap(stock);
  const matchesScope = (status) => {
    if (normScope === 'all') return true;
    const imp = isImplantedStatus(status);
    return normScope === 'implantado' ? imp : !imp;
  };

  const elById = new Map(elements.map(e => [e.id, e]));
  const elStats = new Map();
  const ensureElStat = (id) => {
    if (!elStats.has(id)) elStats.set(id, { splitters: 0, fusions: 0, connectors: 0, equipment: 0 });
    return elStats.get(id);
  };

  let elementsImplanted = 0;
  let elementsPlanned = 0;
  const elBuckets = new Map();
  for (const el of elements) {
    const imp = isImplantedStatus(el.status);
    if (imp) elementsImplanted++;
    else elementsPlanned++;
    if (!elBuckets.has(el.type)) elBuckets.set(el.type, { total: 0, implanted: 0, planned: 0 });
    const b = elBuckets.get(el.type);
    b.total++;
    if (imp) b.implanted++;
    else b.planned++;
  }

  let cablesImplanted = 0;
  let cablesPlanned = 0;
  const cableGroups = new Map();
  for (const c of cables) {
    const fc = Number(c.fiber_count) || 1;
    const lengthM = Number(c.length_m) || 0;
    const slackM = Number(c.slack_m) || 0;
    const totalM = lengthM + slackM;
    const imp = isImplantedStatus(c.status);
    if (imp) cablesImplanted++;
    else cablesPlanned++;

    if (!cableGroups.has(fc)) {
      cableGroups.set(fc, {
        totalM: 0, implantedM: 0, plannedM: 0,
        scopeCount: 0, totalCount: 0, scopeSlackM: 0,
      });
    }
    const g = cableGroups.get(fc);
    g.totalM += totalM;
    g.totalCount++;
    if (imp) g.implantedM += totalM;
    else g.plannedM += totalM;
    if (matchesScope(c.status)) {
      g.scopeCount++;
      g.scopeSlackM += slackM;
    }
  }

  const splitterGroups = new Map();
  for (const s of splitters) {
    const ratio = Number(s.ratio) || 8;
    const parent = elById.get(s.element_id);
    const st = parent?.status ?? 'no_implantado';
    const imp = isImplantedStatus(st);
    ensureElStat(s.element_id).splitters++;

    if (!splitterGroups.has(ratio)) {
      splitterGroups.set(ratio, {
        total: 0, implanted: 0, planned: 0,
        byTypeScope: new Map(), connectorizedScope: 0,
      });
    }
    const g = splitterGroups.get(ratio);
    g.total++;
    if (imp) g.implanted++;
    else g.planned++;
    if (matchesScope(st)) {
      const pType = parent?.type || 'OTRO';
      g.byTypeScope.set(pType, (g.byTypeScope.get(pType) || 0) + 1);
      if (s.connectorized) g.connectorizedScope++;
    }
  }

  const connGroups = {
    fusion: { total: 0, implanted: 0, planned: 0, byTypeScope: new Map() },
    conector: { total: 0, implanted: 0, planned: 0, byTypeScope: new Map() },
  };
  for (const cn of connections) {
    const kind = cn.kind === 'conector' ? 'conector' : 'fusion';
    const parent = elById.get(cn.element_id);
    const st = parent?.status ?? 'no_implantado';
    const imp = isImplantedStatus(st);
    const stat = ensureElStat(cn.element_id);
    if (kind === 'conector') stat.connectors++;
    else stat.fusions++;

    const g = connGroups[kind];
    g.total++;
    if (imp) g.implanted++;
    else g.planned++;
    if (matchesScope(st)) {
      const pType = parent?.type || 'OTRO';
      g.byTypeScope.set(pType, (g.byTypeScope.get(pType) || 0) + 1);
    }
  }

  const eqGroups = new Map();
  for (const eq of equipment) {
    const kind = eq.kind || 'EQUIPO';
    const parent = elById.get(eq.element_id);
    const st = parent?.status ?? 'no_implantado';
    const imp = isImplantedStatus(st);
    ensureElStat(eq.element_id).equipment++;

    if (!eqGroups.has(kind)) {
      eqGroups.set(kind, { total: 0, implanted: 0, planned: 0, byTypeScope: new Map() });
    }
    const g = eqGroups.get(kind);
    g.total++;
    if (imp) g.implanted++;
    else g.planned++;
    if (matchesScope(st)) {
      const pType = parent?.type || 'OTRO';
      g.byTypeScope.set(pType, (g.byTypeScope.get(pType) || 0) + 1);
    }
  }

  const items = [];
  const pushItem = ({ key, category, item, spec, unit, totalNetwork, implanted, planned, detail }) => {
    const tn = round1(totalNetwork);
    const impVal = round1(implanted);
    const plVal = round1(planned);
    const quantity = round1(normScope === 'all' ? tn : normScope === 'implantado' ? impVal : plVal);
    const deducted = round1(Math.max(0, Number(cleanStock[key] || 0)));
    const net = round1(Math.max(0, quantity - deducted));
    items.push({
      key,
      category,
      item,
      spec,
      unit,
      totalNetwork: tn,
      implanted: impVal,
      planned: plVal,
      quantity,
      deducted,
      net,
      detail: detail || '',
    });
  };

  // 1. Infraestructura
  for (const def of ELEMENT_ROWS) {
    const b = elBuckets.get(def.type) || { total: 0, implanted: 0, planned: 0 };
    if (!def.always && b.total === 0) continue;
    pushItem({
      key: `el:${def.type}`,
      category: 'Infraestructura',
      item: def.item,
      spec: def.spec,
      unit: 'und',
      totalNetwork: b.total,
      implanted: b.implanted,
      planned: b.planned,
      detail: `${b.implanted} implantados · ${b.planned} no implantados`,
    });
  }

  // 2. Cableado de fibra
  for (const fc of [...cableGroups.keys()].sort((a, b) => a - b)) {
    const g = cableGroups.get(fc);
    const slackTxt = g.scopeSlackM > 0 ? ` (incl. ${round1(g.scopeSlackM)} m reserva)` : '';
    pushItem({
      key: `cable:${fc}`,
      category: 'Cableado de fibra',
      item: `Cable fibra óptica ${fc} FO`,
      spec: fc === 1 ? 'Cable drop / acometida' : `Cable ${fc} hilos`,
      unit: 'm',
      totalNetwork: g.totalM,
      implanted: g.implantedM,
      planned: g.plannedM,
      detail: `${g.scopeCount} tramos${slackTxt}`,
    });
  }

  // 3. Splitters (independientes de las cajas NAP)
  for (const ratio of [...splitterGroups.keys()].sort((a, b) => a - b)) {
    const g = splitterGroups.get(ratio);
    const bd = formatBreakdown(g.byTypeScope);
    const connNote = g.connectorizedScope > 0 ? `${g.connectorizedScope} conectorizados` : '';
    const detail = [bd, connNote].filter(Boolean).join(' · ') || 'Sin instancias en el filtro';
    pushItem({
      key: `splitter:1:${ratio}`,
      category: 'Splitters',
      item: `Splitter óptico 1:${ratio}`,
      spec: 'Independiente de cajas NAP',
      unit: 'und',
      totalNetwork: g.total,
      implanted: g.implanted,
      planned: g.planned,
      detail,
    });
  }

  // 4. Empalmes y conectividad
  pushItem({
    key: 'conn:fusion',
    category: 'Empalmes y conectividad',
    item: 'Fusiones ópticas',
    spec: 'Empalmes por fusión / mangas',
    unit: 'und',
    totalNetwork: connGroups.fusion.total,
    implanted: connGroups.fusion.implanted,
    planned: connGroups.fusion.planned,
    detail: formatBreakdown(connGroups.fusion.byTypeScope) || 'Sin fusiones en el filtro',
  });
  pushItem({
    key: 'conn:conector',
    category: 'Empalmes y conectividad',
    item: 'Conectores ópticos',
    spec: 'Conectores mecánicos / SC-APC',
    unit: 'und',
    totalNetwork: connGroups.conector.total,
    implanted: connGroups.conector.implanted,
    planned: connGroups.conector.planned,
    detail: formatBreakdown(connGroups.conector.byTypeScope) || 'Sin conectores en el filtro',
  });

  // 5. Equipos
  const EQ_ORDER = ['OLT', 'ODF', 'ONU', 'ROUTER', 'TRANSCEPTOR'];
  const eqKeys = [...eqGroups.keys()].sort((a, b) => {
    const ia = EQ_ORDER.indexOf(a);
    const ib = EQ_ORDER.indexOf(b);
    return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib) || a.localeCompare(b);
  });
  for (const kind of eqKeys) {
    const g = eqGroups.get(kind);
    pushItem({
      key: `eq:${kind}`,
      category: 'Equipos',
      item: `Equipos ${kind}`,
      spec: 'Hardware en nodo/cliente',
      unit: 'und',
      totalNetwork: g.total,
      implanted: g.implanted,
      planned: g.planned,
      detail: formatBreakdown(g.byTypeScope) || 'Sin equipos en el filtro',
    });
  }

  const bucketFor = (prefix) => {
    const matched = items.filter(it => it.key === prefix || it.key.startsWith(prefix));
    return {
      gross: round1(matched.reduce((a, x) => a + x.quantity, 0)),
      deducted: round1(matched.reduce((a, x) => a + x.deducted, 0)),
      net: round1(matched.reduce((a, x) => a + x.net, 0)),
    };
  };

  const singleBucket = (key) => {
    const found = items.find(it => it.key === key);
    return found
      ? { gross: found.quantity, deducted: found.deducted, net: found.net }
      : { gross: 0, deducted: 0, net: 0 };
  };

  const detailedElements = elements
    .filter(el => matchesScope(el.status))
    .map(el => {
      const st = elStats.get(el.id) || { splitters: 0, fusions: 0, connectors: 0, equipment: 0 };
      return {
        id: el.id,
        type: el.type,
        name: el.name,
        status: el.status || 'no_implantado',
        implanted: isImplantedStatus(el.status),
        splittersCount: st.splitters,
        fusionsCount: st.fusions,
        connectorsCount: st.connectors,
        equipmentCount: st.equipment,
      };
    });

  const detailedCables = cables
    .filter(c => matchesScope(c.status))
    .map(c => {
      const lengthM = round1(c.length_m);
      const slackM = round1(c.slack_m);
      return {
        id: c.id,
        name: c.name,
        fiber_count: Number(c.fiber_count) || 1,
        length_m: lengthM,
        slack_m: slackM,
        total_m: round1(lengthM + slackM),
        status: c.status || 'no_implantado',
        implanted: isImplantedStatus(c.status),
        from_name: elById.get(c.from_element_id)?.name || null,
        to_name: elById.get(c.to_element_id)?.name || null,
      };
    });

  return {
    scope: normScope,
    generatedAt: new Date().toISOString(),
    summary: {
      naps: singleBucket('el:CTO'),
      splitters: bucketFor('splitter:'),
      fiberMeters: bucketFor('cable:'),
      fusions: singleBucket('conn:fusion'),
      connectors: singleBucket('conn:conector'),
      ceos: singleBucket('el:CEO'),
      poles: singleBucket('el:POSTE'),
      elementsCount: { total: elements.length, implanted: elementsImplanted, planned: elementsPlanned },
      cablesCount: { total: cables.length, implanted: cablesImplanted, planned: cablesPlanned },
    },
    items,
    stock: cleanStock,
    elements: detailedElements,
    cables: detailedCables,
  };
}

function csvCell(v) {
  const s = String(v ?? '');
  if (/[",\r\n]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

export function inventoryToCsv(inv) {
  const scopeLabel = inv.scope === 'no_implantado'
    ? 'Solo no implantados'
    : inv.scope === 'implantado'
      ? 'Solo implantados'
      : 'Toda la red';

  const lines = [
    ['Inventario FTTx (BOM)', scopeLabel, 'Generado', inv.generatedAt].map(csvCell).join(','),
    [
      'Categoría',
      'Elemento / Material',
      'Especificación',
      'Unidad',
      'Implantado',
      'No implantado',
      'Total (filtro)',
      'En almacén (quitar)',
      'Neto requerido',
      'Detalle',
    ].map(csvCell).join(','),
  ];

  let totalUndGross = 0, totalUndStock = 0, totalUndNet = 0;
  let totalMGross = 0, totalMStock = 0, totalMNet = 0;

  for (const row of inv.items || []) {
    if (row.unit === 'm') {
      totalMGross += row.quantity;
      totalMStock += row.deducted;
      totalMNet += row.net;
    } else {
      totalUndGross += row.quantity;
      totalUndStock += row.deducted;
      totalUndNet += row.net;
    }
    lines.push([
      row.category,
      row.item,
      row.spec,
      row.unit,
      row.implanted,
      row.planned,
      row.quantity,
      row.deducted,
      row.net,
      row.detail,
    ].map(csvCell).join(','));
  }

  lines.push(['Totales', 'Total unidades (und)', '', 'und', '', '', round1(totalUndGross), round1(totalUndStock), round1(totalUndNet), ''].map(csvCell).join(','));
  lines.push(['Totales', 'Total fibra (m)', '', 'm', '', '', round1(totalMGross), round1(totalMStock), round1(totalMNet), ''].map(csvCell).join(','));

  return '\uFEFF' + lines.join('\r\n');
}
