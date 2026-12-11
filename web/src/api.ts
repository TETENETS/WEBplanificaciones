export type ElementType = 'NODO' | 'CEO' | 'CTO' | 'POSTE' | 'CAMARA' | 'CLIENTE';
export type ElementStatus = 'proyecto' | 'no_implantado' | 'implantado' | 'certificado';

export interface NetElement {
  id: number;
  type: ElementType;
  name: string;
  status: ElementStatus | string;
  properties: Record<string, string>;
  /** equipos + splitters + conexiones del diagrama lógico; 0 = vacío */
  diagram_items: number;
  lat: number;
  lng: number;
}

export interface Cable {
  id: number;
  name: string;
  fiber_count: number;
  from_element_id: number | null;
  to_element_id: number | null;
  status: ElementStatus | string;
  length_m: number;
  slack_m?: number;
  properties: Record<string, unknown>;
  coordinates: [number, number][]; // [lng, lat]
}

export interface Fiber {
  id: number;
  cable_id: number;
  number: number;
  tube: number;
  color: string;
  tube_color: string;
  status: string;
}

export interface DiagramCable {
  id: number;
  name: string;
  fiber_count: number;
  fibers_per_tube: number;
  direction: 'in' | 'out';
  remote_element_id: number | null;
  remote_name: string | null;
  remote_type: ElementType | null;
  fibers: Fiber[];
}

export interface Splitter {
  id: number;
  name: string;
  ratio: number;
  level: number;
  allows_client: boolean;
  x: number;
  y: number;
}

export type EquipmentKind = 'OLT' | 'ODF' | 'ONU' | 'ROUTER' | 'TRANSCEPTOR';
export interface Equipment {
  id: number;
  kind: EquipmentKind;
  name: string;
  slots: number;
  ports: number;
  properties: Record<string, string | number>;
  x: number;
  y: number;
}

export type EndKind = 'fiber' | 'splitter_in' | 'splitter_out' | 'equipment';

export interface Connection {
  id: number;
  a_kind: EndKind; a_id: number; a_port: number;
  b_kind: EndKind; b_id: number; b_port: number;
  kind: 'fusion' | 'conector';
}

export interface Diagram {
  element: { id: number; type: ElementType; name: string; status: string; properties: Record<string, string> };
  cables: DiagramCable[];
  splitters: Splitter[];
  equipment: Equipment[];
  connections: Connection[];
  /** potencia (dBm) que llega a cada extremo iluminado; clave: fiber:id, spl_in:id, spl_out:id:p, eq:id:p */
  signal: Record<string, number | null>;
}

export interface KeyPoint {
  type: 'splitter' | 'receptor' | 'olt';
  name: string;
  kind?: string;
  ratio?: number;
  port?: number;
  power: number | null;
  element_id: number;
  element?: string;
  element_type?: string;
  lat?: number;
  lng?: number;
}

export interface FlashlightResult {
  start: { t: string; id: number; port: number; power: number | null };
  direction: 'down' | 'up';
  ends: Record<string, number | null>;
  connections: number[];
  fibers: number[];
  cables: number[];
  keyPoints: KeyPoint[];
}

export interface AutoRoute {
  length_m: number;
  /** ruta teórica: por calles (OSRM) o en línea recta */
  reference: 'calles' | 'recta';
  reference_m: number;
  reference_coordinates: [number, number][];
  detour_ratio: number;
  coordinates: [number, number][];
  poles: { id: number; name: string }[];
}

export type CoverageMode = 'streets' | 'poles' | 'straight';

export interface GeoMultiPolygon {
  type: 'MultiPolygon';
  coordinates: [number, number][][][];
}

export interface ProjectSettings {
  maxDropDistanceM: number;
  dropMarginM: number;
  streetCorridorWidthM: number;
  coverageMode: CoverageMode;
  poleMaxSpanM: number;
  osrmConfigured?: boolean;
}

export interface AppConfig {
  googleMapsKey: string | null;
  mapCenter: [number, number] | null;
  osrmConfigured?: boolean;
}

export interface OsrmStatus {
  configured: boolean;
  normalizedHost: string | null;
  reachable: boolean;
  latencyMs: number | null;
  routeOk: boolean;
  tableOk: boolean;
  sampleDistanceM: number | null;
  error: string | null;
  hint: string | null;
}

export type InventoryScope = 'all' | 'no_implantado' | 'implantado';

export interface InventoryItem {
  key: string;
  category: string;
  item: string;
  spec: string;
  unit: string;
  totalNetwork: number;
  implanted: number;
  planned: number;
  quantity: number;
  deducted: number;
  net: number;
  detail: string;
}

export interface InventoryBucket {
  gross: number;
  deducted: number;
  net: number;
}

export interface InventorySummary {
  naps: InventoryBucket;
  splitters: InventoryBucket;
  fiberMeters: InventoryBucket;
  fusions: InventoryBucket;
  connectors: InventoryBucket;
  ceos: InventoryBucket;
  poles: InventoryBucket;
  elementsCount: { total: number; implanted: number; planned: number };
  cablesCount: { total: number; implanted: number; planned: number };
}

export interface InventoryElementRow {
  id: number;
  type: ElementType;
  name: string;
  status: string;
  implanted: boolean;
  splittersCount: number;
  fusionsCount: number;
  connectorsCount: number;
  equipmentCount: number;
}

export interface InventoryCableRow {
  id: number;
  name: string;
  fiber_count: number;
  length_m: number;
  slack_m: number;
  total_m: number;
  status: string;
  implanted: boolean;
  from_name: string | null;
  to_name: string | null;
}

export interface InventoryResult {
  scope: InventoryScope;
  generatedAt: string;
  summary: InventorySummary;
  items: InventoryItem[];
  stock: Record<string, number>;
  elements: InventoryElementRow[];
  cables: InventoryCableRow[];
}

export interface ProjectSummary {
  id: number;
  name: string;
  description: string;
  created_at: string;
  updated_at: string;
  elements_count: number;
  naps_count: number;
  poles_count: number;
  cables_count: number;
  total_fiber_m: number;
}

export interface ProjectImportResult {
  project: ProjectSummary;
  imported: {
    elements: number;
    cables: number;
    splitters: number;
    equipment: number;
    connections: number;
    clients: number;
  };
}

const BASE = '/api/v1';

let activeProjectId: number | null = null;

export function setActiveProjectId(id: number | null) {
  activeProjectId = id != null && Number.isFinite(id) ? Number(id) : null;
}

export function getActiveProjectId() {
  return activeProjectId;
}

export function withProjectQuery(url: string) {
  if (activeProjectId == null) return url;
  const sep = url.includes('?') ? '&' : '?';
  return `${url}${sep}project_id=${encodeURIComponent(String(activeProjectId))}`;
}

async function req<T>(method: string, path: string, body?: unknown): Promise<T> {
  const headers: Record<string, string> = {};
  if (body) headers['Content-Type'] = 'application/json';
  if (activeProjectId != null) headers['X-Project-Id'] = String(activeProjectId);
  const res = await fetch(BASE + path, {
    method,
    headers: Object.keys(headers).length ? headers : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw Object.assign(new Error(err.error || err.message || `HTTP ${res.status}`), { code: err.code as string | undefined, data: err });
  }
  return res.status === 204 ? (undefined as T) : res.json();
}

interface FC<P> { features: { geometry: { coordinates: any }; properties: P }[] }

export interface CoverageQueryOpts {
  radius?: number;
  margin?: number;
  corridor?: number;
  mode?: CoverageMode;
  poleMaxSpan?: number;
  includePolygon?: boolean;
}

function covQs(opts: CoverageQueryOpts = {}) {
  const p = new URLSearchParams();
  if (opts.radius !== undefined) p.set('radius', String(opts.radius));
  if (opts.margin !== undefined) p.set('margin', String(opts.margin));
  if (opts.corridor !== undefined) p.set('corridor', String(opts.corridor));
  if (opts.mode !== undefined) p.set('mode', opts.mode);
  if (opts.poleMaxSpan !== undefined) p.set('poleMaxSpan', String(opts.poleMaxSpan));
  if (opts.includePolygon !== undefined) p.set('includePolygon', String(opts.includePolygon));
  const s = p.toString();
  return s ? `?${s}` : '';
}

export const api = {
  projects: () => req<ProjectSummary[]>('GET', '/projects'),
  createProject: (p: { name: string; description?: string }) => req<ProjectSummary>('POST', '/projects', p),
  updateProject: (id: number, p: Partial<{ name: string; description: string }>) =>
    req<ProjectSummary>('PATCH', `/projects/${id}`, p),
  deleteProject: (id: number) => req<void>('DELETE', `/projects/${id}`),
  duplicateProject: (id: number, name?: string) =>
    req<ProjectSummary>('POST', `/projects/${id}/duplicate`, name ? { name } : {}),
  importProject: (
    snapshot: unknown,
    opts?: { name?: string; description?: string; replaceProjectId?: number },
  ) => req<ProjectImportResult>('POST', '/projects/import', { snapshot, ...opts }),
  projectExportUrl: (id: number) => `${BASE}/projects/${id}/export`,

  config: () => req<AppConfig>('GET', '/config'),
  settings: () => req<ProjectSettings>('GET', '/settings'),
  updateSettings: (p: Partial<Omit<ProjectSettings, 'osrmConfigured'>>) => req<ProjectSettings>('PATCH', '/settings', p),
  osrmStatus: () => req<OsrmStatus>('GET', '/osrm/status'),
  inventory: (scope: InventoryScope = 'all') => req<InventoryResult>('GET', `/inventory?scope=${encodeURIComponent(scope)}`),
  saveInventoryStock: (stock: Record<string, number>) => req<{ stock: Record<string, number> }>('PATCH', '/inventory/stock', { stock }),

  async elements(): Promise<NetElement[]> {
    const fc = await req<FC<NetElement>>('GET', '/elements');
    return fc.features.map(f => ({ ...f.properties, lng: f.geometry.coordinates[0], lat: f.geometry.coordinates[1] }));
  },
  createElement: (e: { type: ElementType; name: string; status?: string; properties?: Record<string, string>; lat: number; lng: number }) =>
    req<NetElement>('POST', '/elements', e),
  updateElement: (id: number, e: Partial<{ name: string; status: string; properties: Record<string, string>; lat: number; lng: number }>) =>
    req<NetElement>('PATCH', `/elements/${id}`, e),
  deleteElement: (id: number) => req<void>('DELETE', `/elements/${id}`),

  async cables(): Promise<Cable[]> {
    const fc = await req<FC<Cable>>('GET', '/cables');
    return fc.features.map(f => ({ ...f.properties, coordinates: f.geometry.coordinates }));
  },
  createCable: (c: { name: string; fiber_count: number; from_element_id: number; to_element_id?: number | null; coordinates: [number, number][]; status?: string; properties?: Record<string, unknown> }) =>
    req<Cable>('POST', '/cables', c),
  deleteCable: (id: number) => req<void>('DELETE', `/cables/${id}`),
  updateCable: (id: number, p: Partial<{ name: string; fiber_count: number; status: string; attenuation_db_km: number; slack_m: number; from_element_id: number | null; to_element_id: number | null; snap_endpoints: boolean; properties: Record<string, unknown>; coordinates: [number, number][] }>) =>
    req<Cable>('PATCH', `/cables/${id}`, p),
  pointsToPoles: (id: number) => req<{ created: number }>('POST', `/cables/${id}/points-to-poles`),
  autoRoute: (from_element_id: number, to_element_id: number, max_span_m: number) =>
    req<AutoRoute>('POST', '/routes/auto', { from_element_id, to_element_id, max_span_m }),
  importElements: (csv: string, type: 'POSTE' | 'CLIENTE' | 'CTO') =>
    req<{ inserted: number; skipped: number; errors: { line: number; error: string }[] }>('POST', '/elements/import', { csv, type, skipDuplicates: true }),

  diagram: (id: number) => req<Diagram>('GET', `/elements/${id}/diagram`),
  addSplitter: (elementId: number, s: { ratio: number; level: number; allows_client: boolean; x: number; y: number }) =>
    req<Splitter>('POST', `/elements/${elementId}/splitters`, s),
  moveSplitter: (id: number, x: number, y: number) => req<Splitter>('PATCH', `/splitters/${id}`, { x, y }),
  deleteSplitter: (id: number) => req<void>('DELETE', `/splitters/${id}`),
  addEquipment: (elementId: number, e: { kind: EquipmentKind; name?: string; slots?: number; ports?: number; properties?: Record<string, string | number>; x: number; y: number }) =>
    req<Equipment>('POST', `/elements/${elementId}/equipment`, e),
  moveEquipment: (id: number, x: number, y: number) => req<Equipment>('PATCH', `/equipment/${id}`, { x, y }),
  deleteEquipment: (id: number) => req<void>('DELETE', `/equipment/${id}`),
  connect: (elementId: number, c: Omit<Connection, 'id' | 'kind'> & { kind?: string }) =>
    req<Connection>('POST', `/elements/${elementId}/connections`, c),
  disconnect: (id: number) => req<void>('DELETE', `/connections/${id}`),
  connectBatch: (elementId: number, pairs: { a_kind: EndKind; a_id: number; a_port: number; b_kind: EndKind; b_id: number; b_port: number }[], kind?: 'fusion' | 'conector') =>
    req<Connection[]>('POST', `/elements/${elementId}/connections/batch`, { pairs, kind }),
  disconnectBatch: (ids: number[]) => req<void>('POST', '/connections/disconnect-batch', { ids }),

  flashlight: (kind: EndKind, id: number, port: number, direction: 'down' | 'up') =>
    req<FlashlightResult>('GET', `/flashlight?kind=${kind}&id=${id}&port=${port}&direction=${direction}`),
  coverage: (lat: number, lng: number, opts: CoverageQueryOpts | number = {}) => {
    const o = typeof opts === 'number' ? { radius: opts } : opts;
    const qs = covQs(o);
    return req<CoverageResult>('GET', `/coverage?lat=${lat}&lng=${lng}${qs ? `&${qs.slice(1)}` : ''}`);
  },
  elementCoverage: (id: number, opts: CoverageQueryOpts = {}) =>
    req<NapCoverageArea>('GET', `/elements/${id}/coverage${covQs(opts)}`),
  allNapsCoverage: (opts: CoverageQueryOpts = {}) =>
    req<AllNapsCoverageResult>('GET', `/coverage/naps${covQs(opts)}`),
  budget: (p: BudgetInput) => req<BudgetResult>('POST', '/budget', p),
  autoBudget: (ponClass = 'GPON B+', marginDb = 3) =>
    req<AutoBudgetResult>('GET', `/budget/auto?ponClass=${encodeURIComponent(ponClass)}&marginDb=${encodeURIComponent(marginDb)}`),
  unifilar: (ponClass = 'GPON B+', marginDb = 3) =>
    req<UnifilarResult>('GET', `/unifilar?ponClass=${encodeURIComponent(ponClass)}&marginDb=${encodeURIComponent(marginDb)}`),
};

export interface CoverageNap {
  id: number;
  name: string;
  status?: string;
  lat: number;
  lng: number;
  capacity: number;
  used: number;
  free: number;
  straight_m: number;
  street_m: number | null;
  drop_margin_m: number;
  distance_m: number | null;
  reachable: boolean;
  viable: boolean;
  detour_ratio: number;
  reason: string | null;
  route_coordinates?: [number, number][] | null;
}

export interface CoverageResult {
  viable: boolean;
  best: CoverageNap | null;
  candidates: CoverageNap[];
  radius: number;
  dropMarginM: number;
  effectiveStreetM: number;
  streetCorridorWidthM: number;
  modeRequested: CoverageMode;
  methodUsed: 'osrm' | 'poles' | 'straight';
  fallbackReason: string | null;
  polygon: GeoMultiPolygon | null;
}

export interface NapCoverageArea {
  element: {
    id: number;
    type: ElementType;
    name: string;
    status: string;
    lat: number;
    lng: number;
    capacity: number;
    used: number;
    free: number;
  };
  radius: number;
  dropMarginM: number;
  effectiveStreetM: number;
  streetCorridorWidthM: number;
  modeRequested: CoverageMode;
  methodUsed: 'osrm' | 'poles' | 'straight';
  fallbackReason: string | null;
  polygon: GeoMultiPolygon | null;
}

export interface AllNapsCoverageResult {
  count: number;
  truncated: boolean;
  radius: number;
  dropMarginM: number;
  effectiveStreetM: number;
  streetCorridorWidthM: number;
  modeRequested: CoverageMode;
  methodUsed: 'osrm' | 'poles' | 'straight';
  fallbackReason: string | null;
  naps: {
    id: number;
    name: string;
    status: string;
    lat: number;
    lng: number;
    capacity: number;
    used: number;
    free: number;
    methodUsed: 'osrm' | 'poles' | 'straight';
    polygon: GeoMultiPolygon | null;
  }[];
}

export interface BudgetInput {
  lengthKm: number; attenuationDbKm?: number; fusions?: number; connectors?: number;
  splitters?: number[]; marginDb?: number; ponClass?: string;
}
export interface BudgetResult {
  breakdown: Record<string, number>; totalLossDb: number; availableBudgetDb: number;
  estimatedRxDbm: number; ok: boolean; remainingDb: number;
}

export interface AutoBudgetPath {
  oltId: number;
  oltName: string;
  oltElementId: number;
  oltElementName: string;
  oltPort: number;
  launchDbm: number;
  targetType: 'splitter' | 'receptor';
  targetName: string;
  targetKind: string;
  elementId: number;
  elementName: string;
  elementType: string;
  lat: number | null;
  lng: number | null;
  opticalLossDb: number;
  marginDb: number;
  totalLossDb: number;
  availableBudgetDb: number;
  rxDbm: number;
  remainingDb: number;
  ok: boolean;
  cablesCount: number;
}

export interface AutoBudgetSummary {
  total: number;
  okCount: number;
  failCount: number;
  worstRxDbm: number | null;
  worstLossDb: number | null;
  worstRemainingDb: number | null;
}

export interface AutoBudgetResult {
  ponClass: string;
  txMinDbm: number;
  rxSensDbm: number;
  availableBudgetDb: number;
  marginDb: number;
  paths: AutoBudgetPath[];
  summary: AutoBudgetSummary;
}

export interface UnifilarFiber {
  id: number;
  number: number;
  tube: number;
  color: string;
  tubeColor: string | null;
  used: boolean;
  lit: boolean;
  powerDbm: number | null;
}

export interface UnifilarConnection {
  id: number;
  a_kind: EndKind;
  a_id: number;
  a_port: number;
  b_kind: EndKind;
  b_id: number;
  b_port: number;
  kind: 'fusion' | 'conector';
  isContinuity: boolean;
  role: 'continuity' | 'splitter_in' | 'splitter_out' | 'receiver' | 'equipment';
  aLabel: string;
  bLabel: string;
  aColor: string;
  bColor: string;
  powerDbm: number | null;
}

export interface UnifilarNode {
  id: number;
  type: ElementType;
  name: string;
  status: string;
  layer: number;
  order: number;
  detached: boolean;
  isolated: boolean;
  equipment: {
    id: number;
    kind: EquipmentKind;
    name: string;
    slots: number;
    ports: number;
    launchDbm: number | null;
    connectedPorts: number;
    activePorts: number[];
    rxDbm: number | null;
  }[];
  splitters: {
    id: number;
    name: string;
    ratio: number;
    level: number;
    inputDbm: number | null;
    outputDbm: number | null;
    usedOutputs: number;
    usedPortNumbers: number[];
  }[];
  fusions: number;
  connectors: number;
  continuities: number;
  connections: UnifilarConnection[];
  rxDbm: number | null;
  budgetOk: boolean | null;
}

export interface UnifilarEdge {
  id: number;
  name: string;
  fromElementId: number;
  toElementId: number;
  fiberCount: number;
  fibersPerTube: number;
  usedFibers: number;
  litFibers: number;
  lengthM: number;
  lossDb: number;
  activeFibers: { id: number; number: number; color: string; powerDbm: number | null }[];
  fibers: UnifilarFiber[];
}

export interface UnifilarOltPort {
  key: string;
  oltId: number;
  oltName: string;
  elementId: number;
  elementName: string;
  port: number;
  launchDbm: number;
  litElementIds: number[];
  litCableIds: number[];
  litFiberIds: number[];
  litConnectionIds: number[];
}

export interface UnifilarResult {
  nodes: UnifilarNode[];
  edges: UnifilarEdge[];
  oltPorts: UnifilarOltPort[];
  summary: {
    elements: number;
    cables: number;
    totalLengthM: number;
    totalFibers: number;
    usedFibers: number;
    litFibers: number;
    splitters: number;
    fusions: number;
    connectors: number;
    continuities: number;
    ponClass: string;
    availableBudgetDb: number;
    okPaths: number;
    failPaths: number;
  };
}
