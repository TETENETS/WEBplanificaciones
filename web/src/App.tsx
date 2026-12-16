import { ComponentProps, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  MapContainer,
  CircleMarker,
  Polygon,
  Polyline,
  Circle,
  Popup,
  Tooltip,
  useMap,
  useMapEvents,
  Marker,
  Pane,
  ZoomControl,
} from 'react-leaflet';
import type { LatLngBoundsExpression } from 'leaflet';
import L from 'leaflet';
import {
  AllNapsCoverageResult,
  api,
  AppConfig,
  AutoBudgetPath,
  AutoBudgetResult,
  AutoRoute,
  Cable,
  CoverageMode,
  CoverageResult,
  ElementType,
  FlashlightResult,
  GeoMultiPolygon,
  NapCoverageArea,
  NetElement,
  OsrmStatus,
  ProjectSettings,
  ProjectSummary,
  getActiveProjectId,
  setActiveProjectId,
  withProjectQuery,
} from './api';

const DEFAULT_PROJECT_SETTINGS: ProjectSettings = {
  maxDropDistanceM: 150,
  dropMarginM: 20,
  streetCorridorWidthM: 18,
  coverageMode: 'streets',
  poleMaxSpanM: 80,
};

const DEFAULT_ALL_NAPS_OPACITY_PCT = 11;

function multiToLeaflet(poly: GeoMultiPolygon | null | undefined): [number, number][][][] {
  if (!poly?.coordinates?.length) return [];
  return poly.coordinates.map(p => p.map(ring => ring.map(([lng, lat]) => [lat, lng] as [number, number])));
}

function napCoverageColor(free: number, capacity: number) {
  if (capacity <= 0) return '#64748b';
  if (free > 2) return '#16a34a';
  if (free >= 1) return '#d97706';
  return '#dc2626';
}
import { HAS_DIAGRAM, isImplanted, NO_IMPLANTED_COLOR, STATUSES, TYPE_STYLE, elementColor, isEmptyDiagram } from './elementTypes';
import BoxEditor from './components/BoxEditor';
import AttachCablesModal from './components/AttachCablesModal';
import BudgetPanel from './components/BudgetPanel';
import ElementForm, { ElementFormValue } from './components/ElementForm';
import InventoryModal from './components/InventoryModal';
import BaseLayers from './components/BaseLayers';
import MapSidebar from './components/MapSidebar';
import ProjectsModal from './components/ProjectsModal';
import TopToolbar, { Mode } from './components/TopToolbar';
import UnifilarModal from './components/UnifilarModal';
import {
  IconBrand,
  IconBudget,
  IconCable,
  IconClose,
  IconCollapse,
  IconCoverage,
  IconEditCable,
  IconExpand,
  IconFlashlight,
  IconFocus,
  IconImport,
  IconInventory,
  IconSidebar,
  IconUnifilar,
} from './components/Icons';

const DEFAULT_CENTER: [number, number] = [
  Number(import.meta.env.VITE_MAP_LAT ?? -34.6037),
  Number(import.meta.env.VITE_MAP_LNG ?? -58.3816),
];
const SNAP_TO_POLE_M = 15;
const ADD_KEYS: ElementType[] = ['NODO', 'CEO', 'CTO', 'POSTE', 'CAMARA', 'CLIENTE'];

const vertexIcon = L.divIcon({ className: '', html: '<div class="cable-vertex"></div>', iconSize: [14, 14], iconAnchor: [7, 7] });
const vertexActiveIcon = L.divIcon({ className: '', html: '<div class="cable-vertex active"></div>', iconSize: [16, 16], iconAnchor: [8, 8] });
const vertexAnchorIcon = L.divIcon({ className: '', html: '<div class="cable-vertex anchor"></div>', iconSize: [14, 14], iconAnchor: [7, 7] });
const midIcon = L.divIcon({ className: '', html: '<div class="cable-mid">+</div>', iconSize: [14, 14], iconAnchor: [7, 7] });
const looseEndIcon = L.divIcon({
  className: 'loose-end-wrap',
  html: '<div class="loose-end-pin" title="Punta sin caja asignada — clic para asociar">!</div>',
  iconSize: [22, 22],
  iconAnchor: [11, 11],
});

const pinIconCache = new Map<string, L.DivIcon>();
function getElementPinIcon(
  type: ElementType,
  color: string,
  radius: number,
  planned: boolean,
  dimmed: boolean,
): L.DivIcon {
  const key = `${type}|${color}|${radius}|${planned ? 1 : 0}|${dimmed ? 1 : 0}`;
  const existing = pinIconCache.get(key);
  if (existing) return existing;
  const size = Math.max(10, radius * 2);
  const cls = [
    'map-pin',
    `pin-${type.toLowerCase()}`,
    planned ? 'planned' : '',
    dimmed ? 'is-dimmed' : '',
  ].filter(Boolean).join(' ');
  const style = [
    `background:${color}`,
    dimmed ? 'opacity:0.45' : '',
  ].filter(Boolean).join(';');
  const icon = L.divIcon({
    className: 'map-pin-wrap',
    html: `<div class="${cls}" style="${style}"></div>`,
    iconSize: [size, size],
    iconAnchor: [size / 2, size / 2],
  });
  pinIconCache.set(key, icon);
  return icon;
}

function distM(a: { lat: number; lng: number }, b: { lat: number; lng: number }) {
  const r = (d: number) => (d * Math.PI) / 180;
  const h = Math.sin(r(b.lat - a.lat) / 2) ** 2 +
    Math.cos(r(a.lat)) * Math.cos(r(b.lat)) * Math.sin(r(b.lng - a.lng) / 2) ** 2;
  return 2 * 6371008.8 * Math.asin(Math.sqrt(h));
}

function polylineLengthM(coords: [number, number][]): number {
  let total = 0;
  for (let i = 1; i < coords.length; i++) {
    total += distM(
      { lat: coords[i - 1][1], lng: coords[i - 1][0] },
      { lat: coords[i][1], lng: coords[i][0] },
    );
  }
  return total;
}

function effectiveCableCoords(
  c: Cable,
  dragPos: { id: number; lat: number; lng: number } | null,
): [number, number][] {
  if (!dragPos || !c.coordinates.length) return c.coordinates;
  let coords: [number, number][] | null = null;
  if (c.from_element_id === dragPos.id) {
    coords = c.coordinates.slice();
    coords[0] = [dragPos.lng, dragPos.lat];
  }
  if (c.to_element_id === dragPos.id) {
    coords = (coords ?? c.coordinates).slice();
    coords[coords.length - 1] = [dragPos.lng, dragPos.lat];
  }
  return coords ?? c.coordinates;
}

function MapFitBounds({ target }: { target: { bounds: LatLngBoundsExpression; ts: number } | null }) {
  const map = useMap();
  useEffect(() => {
    if (!target) return;
    map.fitBounds(target.bounds, { padding: [48, 48], maxZoom: 18, animate: true });
  }, [target, map]);
  return null;
}

function StableMarker({
  lat,
  lng,
  eventHandlers,
  ...rest
}: Omit<ComponentProps<typeof Marker>, 'position' | 'eventHandlers'> & {
  lat: number;
  lng: number;
  eventHandlers?: L.LeafletEventHandlerFnMap;
}) {
  const position = useMemo<[number, number]>(() => [lat, lng], [lat, lng]);
  const handlersRef = useRef<L.LeafletEventHandlerFnMap | undefined>(eventHandlers);
  handlersRef.current = eventHandlers;
  const eventKey = eventHandlers ? Object.keys(eventHandlers).sort().join(',') : '';
  const stableHandlers = useMemo<L.LeafletEventHandlerFnMap | undefined>(() => {
    if (!eventKey) return undefined;
    const out: Record<string, (ev: L.LeafletEvent) => void> = {};
    for (const k of eventKey.split(',')) {
      out[k] = (ev: L.LeafletEvent) => {
        const fn = (handlersRef.current as Record<string, ((e: L.LeafletEvent) => void) | undefined> | undefined)?.[k];
        if (fn) fn(ev);
      };
    }
    return out as L.LeafletEventHandlerFnMap;
  }, [eventKey]);
  return <Marker position={position} eventHandlers={stableHandlers} {...rest} />;
}

function FitToData({ elements, mapCenter, loaded, configLoaded }: {
  elements: NetElement[];
  mapCenter: [number, number] | null;
  loaded: boolean;
  configLoaded: boolean;
}) {
  const map = useMap();
  const [done, setDone] = useState(false);
  useEffect(() => {
    if (done || !loaded) return;
    // Si hay elementos en la red, encuadra el mapa para mostrarlos todos.
    if (elements.length) {
      const lats = elements.map(e => e.lat);
      const lngs = elements.map(e => e.lng);
      const b: LatLngBoundsExpression = [[Math.min(...lats), Math.min(...lngs)], [Math.max(...lats), Math.max(...lngs)]];
      map.fitBounds(b, { padding: [40, 40], maxZoom: 18 });
      setDone(true);
    } else if (configLoaded) {
      // Base vacía: centra en MAP_CENTER si está configurado.
      if (mapCenter) map.setView(mapCenter, 15);
      setDone(true);
    }
  }, [elements, mapCenter, loaded, configLoaded, done, map]);
  return null;
}

function FitNow({ elements, mapCenter, fitSeq }: {
  elements: NetElement[];
  mapCenter: [number, number] | null;
  fitSeq: number;
}) {
  const map = useMap();
  const lastSeqRef = useRef(0);
  useEffect(() => {
    if (fitSeq === 0 || fitSeq === lastSeqRef.current) return;
    lastSeqRef.current = fitSeq;
    if (elements.length) {
      const lats = elements.map(e => e.lat);
      const lngs = elements.map(e => e.lng);
      const b: LatLngBoundsExpression = [[Math.min(...lats), Math.min(...lngs)], [Math.max(...lats), Math.max(...lngs)]];
      map.fitBounds(b, { padding: [40, 40], maxZoom: 18 });
    } else if (mapCenter) {
      map.setView(mapCenter, 15);
    }
  }, [fitSeq, elements, mapCenter, map]);
  return null;
}

function ClickHandler({ onClick }: { onClick: (lat: number, lng: number) => void }) {
  useMapEvents({ click: e => onClick(e.latlng.lat, e.latlng.lng) });
  return null;
}

function CursorTracker({ onMove }: { onMove: (pos: [number, number] | null) => void }) {
  useMapEvents({
    mousemove: e => onMove([e.latlng.lat, e.latlng.lng]),
    mouseout: () => onMove(null),
  });
  return null;
}

function MapFocus({ target }: { target: { lat: number; lng: number; ts: number } | null }) {
  const map = useMap();
  useEffect(() => {
    if (!target) return;
    map.flyTo([target.lat, target.lng], Math.max(map.getZoom(), 17), { duration: 0.5 });
  }, [target, map]);
  return null;
}

function download(path: string) {
  const a = document.createElement('a');
  a.href = path;
  a.click();
}

export default function App() {
  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [activeProjectId, setActiveProjectIdState] = useState<number | null>(null);
  const [projectsModalOpen, setProjectsModalOpen] = useState(false);
  const projectFileRef = useRef<HTMLInputElement>(null);
  const [config, setConfig] = useState<AppConfig>({ googleMapsKey: null, mapCenter: null });
  const [configLoaded, setConfigLoaded] = useState(false);
  const [elements, setElements] = useState<NetElement[]>([]);
  const [cables, setCables] = useState<Cable[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [networkVersion, setNetworkVersion] = useState(0);
  const [mode, setMode] = useState<Mode>({ kind: 'select' });
  const [dockCollapsed, setDockCollapsed] = useState(false);
  const [toolbarMinimized, setToolbarMinimized] = useState<boolean>(() => {
    try { return !!JSON.parse(localStorage.getItem('fttx:main-ui') || '{}').toolbarMinimized; } catch { return false; }
  });
  const [statusMinimized, setStatusMinimized] = useState<boolean>(() => {
    try { return !!JSON.parse(localStorage.getItem('fttx:main-ui') || '{}').statusMinimized; } catch { return false; }
  });
  const [sidebarOpen, setSidebarOpen] = useState<boolean>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem('fttx:main-ui') || '{}');
      return saved.sidebarOpen !== undefined ? Boolean(saved.sidebarOpen) : true;
    } catch {
      return true;
    }
  });
  const [autoOpenDiagramOnAdd, setAutoOpenDiagramOnAdd] = useState<boolean>(() => {
    try { return Boolean(JSON.parse(localStorage.getItem('fttx:main-ui') || '{}').autoOpenDiagramOnAdd); } catch { return false; }
  });
  const [fitSeq, setFitSeq] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const [openBox, setOpenBox] = useState<NetElement | null>(null);
  const [boxHistory, setBoxHistory] = useState<NetElement[]>([]);
  const [unifilarOpen, setUnifilarOpen] = useState(false);
  const [inventoryOpen, setInventoryOpen] = useState(false);
  const [fiberCount, setFiberCount] = useState(12);
  const [cableName, setCableName] = useState('');
  const [autoRoute, setAutoRoute] = useState(true);
  const [maxSpan, setMaxSpan] = useState(80);
  const [draft, setDraft] = useState<{ from: NetElement; points: [number, number][] } | null>(null);
  const [routePreview, setRoutePreview] = useState<{ from: NetElement; to: NetElement; route: AutoRoute } | null>(null);
  const [noPoles, setNoPoles] = useState<{ from: NetElement; to: NetElement; message: string; reference: [number, number][] } | null>(null);
  const [detourLimit, setDetourLimit] = useState(1.4);
  // línea guía (recta A→B) que queda visible mientras se agregan postes
  const [guide, setGuide] = useState<[number, number][] | null>(null);
  const [projectSettings, setProjectSettings] = useState<ProjectSettings>(DEFAULT_PROJECT_SETTINGS);
  const [radius, setRadius] = useState(150);
  const [dropMargin, setDropMargin] = useState(20);
  const [corridorWidth, setCorridorWidth] = useState(18);
  const [coverageMode, setCoverageMode] = useState<CoverageMode>('streets');
  const [coverage, setCoverage] = useState<{ lat: number; lng: number; result: CoverageResult } | null>(null);
  const [activeCovCandidateId, setActiveCovCandidateId] = useState<number | null>(null);
  const [coverageLoading, setCoverageLoading] = useState(false);
  const [savingSettings, setSavingSettings] = useState(false);
  const [selectedNapCoverage, setSelectedNapCoverage] = useState<NapCoverageArea | null>(null);
  const [selectedNapLoading, setSelectedNapLoading] = useState(false);
  const [showAllNapCoverage, setShowAllNapCoverage] = useState(false);
  const [allNapsCoverage, setAllNapsCoverage] = useState<AllNapsCoverageResult | null>(null);
  const [allNapsLoading, setAllNapsLoading] = useState(false);
  const [allNapsOpacityPct, setAllNapsOpacityPct] = useState(DEFAULT_ALL_NAPS_OPACITY_PCT);
  const [osrmStatus, setOsrmStatus] = useState<OsrmStatus | null>(null);
  const [osrmChecking, setOsrmChecking] = useState(false);
  const osrmAutoChecked = useRef(false);
  const [editing, setEditing] = useState<NetElement | null>(null);
  const [flash, setFlash] = useState<FlashlightResult | null>(null);
  const [selectedCableIds, setSelectedCableIds] = useState<Set<number>>(() => new Set());
  const [dragElementPos, setDragElementPos] = useState<{ id: number; lat: number; lng: number } | null>(null);
  const suppressElClickUntilRef = useRef(0);
  const suppressMidClickUntilRef = useRef(0);
  const [editCable, setEditCable] = useState<Cable | null>(null);
  const [editVertex, setEditVertex] = useState<number | null>(null);
  const [editHistory, setEditHistory] = useState<[number, number][][]>([]);
  const [draggingVertex, setDraggingVertex] = useState<{ idx: number; pos: [number, number] } | null>(null);
  const [draggingMid, setDraggingMid] = useState<{ afterIdx: number; pos: [number, number] } | null>(null);
  const [editSnapPoles, setEditSnapPoles] = useState(true);
  const [editCableName, setEditCableName] = useState('');
  const [editCableFiberCount, setEditCableFiberCount] = useState(12);
  const [editCableSlack, setEditCableSlack] = useState(0);
  const [attachTarget, setAttachTarget] = useState<NetElement | null>(null);
  const [diagramRefreshKey, setDiagramRefreshKey] = useState(0);
  const [editCableFromId, setEditCableFromId] = useState<number | null>(null);
  const [editCableToId, setEditCableToId] = useState<number | null>(null);
  const [pickingCableEnd, setPickingCableEnd] = useState<'from' | 'to' | null>(null);
  const [ambiguousEndDrop, setAmbiguousEndDrop] = useState<{ end: 'from' | 'to'; candidates: NetElement[] } | null>(null);
  const [ambiguousCableClick, setAmbiguousCableClick] = useState<NetElement[] | null>(null);
  const [showPoles, setShowPoles] = useState(true);
  const [cursorPos, setCursorPos] = useState<[number, number] | null>(null);
  const [focusTarget, setFocusTarget] = useState<{ lat: number; lng: number; ts: number } | null>(null);
  const [focusBounds, setFocusBounds] = useState<{ bounds: LatLngBoundsExpression; ts: number } | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const [importType, setImportType] = useState<'POSTE' | 'CLIENTE' | 'CTO'>('POSTE');

  // Presupuesto óptico automático de red
  const [budgetPonClass, setBudgetPonClass] = useState('GPON B+');
  const [budgetMarginDb, setBudgetMarginDb] = useState(3);
  const [autoBudget, setAutoBudget] = useState<AutoBudgetResult | null>(null);
  const [autoBudgetLoading, setAutoBudgetLoading] = useState(false);
  const [autoBudgetError, setAutoBudgetError] = useState<string | null>(null);
  const [autoBudgetRefresh, setAutoBudgetRefresh] = useState(0);
  const [activeOltPortKey, setActiveOltPortKey] = useState<string | null>(null);

  const activeProject = useMemo(
    () => projects.find(p => p.id === activeProjectId) ?? null,
    [projects, activeProjectId],
  );

  useEffect(() => {
    document.title = activeProject ? `${activeProject.name} · FTTx` : 'FTTx Platform';
  }, [activeProject]);

  const reload = useCallback(async () => {
    try {
      const [e, c] = await Promise.all([api.elements(), api.cables()]);
      setElements(e);
      setCables(c);
      setLoaded(true);
      setNetworkVersion(v => v + 1);
      setError(null);
      api.projects().then(setProjects).catch(() => {});
    } catch (err) {
      setError((err as Error).message);
    }
  }, []);

  const switchProject = useCallback(async (id: number, fitAfter = true) => {
    setActiveProjectId(id);
    setActiveProjectIdState(id);
    try { localStorage.setItem('fttx.activeProjectId', String(id)); } catch {}

    setMode({ kind: 'select' });
    setDraft(null);
    setRoutePreview(null);
    setNoPoles(null);
    setGuide(null);
    setOpenBox(null);
    setBoxHistory([]);
    setAttachTarget(null);
    setUnifilarOpen(false);
    setInventoryOpen(false);
    setEditing(null);
    setFlash(null);
    setActiveOltPortKey(null);
    setCoverage(null);
    setActiveCovCandidateId(null);
    setSelectedNapCoverage(null);
    setShowAllNapCoverage(false);
    setAllNapsCoverage(null);
    setSelectedCableIds(new Set());
    setDragElementPos(null);
    setEditCable(null);
    setEditVertex(null);
    setEditHistory([]);
    setDraggingVertex(null);
    setDraggingMid(null);
    setEditCableFromId(null);
    setEditCableToId(null);
    setPickingCableEnd(null);
    setAmbiguousEndDrop(null);
    setAmbiguousCableClick(null);
    setError(null);

    try {
      const [e, c, s, list] = await Promise.all([
        api.elements(),
        api.cables(),
        api.settings().catch(() => null),
        api.projects().catch(() => null),
      ]);
      if (getActiveProjectId() !== id) return;
      setElements(e);
      setCables(c);
      setLoaded(true);
      setNetworkVersion(v => v + 1);
      if (s) {
        setProjectSettings(s);
        setRadius(s.maxDropDistanceM);
        setDropMargin(s.dropMarginM);
        setCorridorWidth(s.streetCorridorWidthM);
        setCoverageMode(s.coverageMode);
      }
      if (list) setProjects(list);
      if (fitAfter) setFitSeq(f => f + 1);
      const chosenName = (list ?? projects).find(p => p.id === id)?.name ?? `#${id}`;
      setInfo(`Proyecto activo: ${chosenName}`);
    } catch (err) {
      setError((err as Error).message);
    }
  }, [projects]);

  const createProject = useCallback(async (name: string, description: string) => {
    const created = await api.createProject({ name, description });
    const list = await api.projects();
    setProjects(list);
    await switchProject(created.id, true);
  }, [switchProject]);

  const renameProject = useCallback(async (id: number, name: string, description: string) => {
    await api.updateProject(id, { name, description });
    const list = await api.projects();
    setProjects(list);
    setInfo(`Proyecto actualizado: ${name}`);
  }, []);

  const duplicateProject = useCallback(async (id: number) => {
    const dup = await api.duplicateProject(id);
    const list = await api.projects();
    setProjects(list);
    await switchProject(dup.id, true);
  }, [switchProject]);

  const deleteProject = useCallback(async (id: number) => {
    await api.deleteProject(id);
    const list = await api.projects();
    setProjects(list);
    if (id === activeProjectId && list[0]) {
      await switchProject(list[0].id, true);
    } else {
      setInfo('Proyecto eliminado');
    }
  }, [activeProjectId, switchProject]);

  const exportProjectFile = useCallback((id: number) => {
    download(api.projectExportUrl(id));
  }, []);

  const importProjectFile = useCallback(async (file: File) => {
    let parsed: unknown;
    try {
      parsed = JSON.parse(await file.text());
    } catch {
      throw new Error('El archivo seleccionado no es un JSON válido');
    }
    const res = await api.importProject(parsed);
    const list = await api.projects();
    setProjects(list);
    await switchProject(res.project.id, true);
    setInfo(`Proyecto "${res.project.name}" abierto (${res.imported.elements} elementos, ${res.imported.cables} cables)`);
  }, [switchProject]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const [cfg, list] = await Promise.all([
          api.config().catch(() => ({ googleMapsKey: null, mapCenter: null })),
          api.projects(),
        ]);
        if (cancelled) return;
        setConfig(cfg);
        setConfigLoaded(true);
        setProjects(list);

        let savedId: number | null = null;
        try {
          const raw = localStorage.getItem('fttx.activeProjectId');
          if (raw) savedId = Number(raw);
        } catch {}
        const chosen = (savedId != null && list.find(p => p.id === savedId)) || list[0] || null;
        if (!chosen) return;
        setActiveProjectId(chosen.id);
        setActiveProjectIdState(chosen.id);
        try { localStorage.setItem('fttx.activeProjectId', String(chosen.id)); } catch {}

        const [e, c, s] = await Promise.all([
          api.elements(),
          api.cables(),
          api.settings().catch(() => null),
        ]);
        if (cancelled) return;
        setElements(e);
        setCables(c);
        setLoaded(true);
        setNetworkVersion(v => v + 1);
        setFitSeq(f => f + 1);
        if (s) {
          setProjectSettings(s);
          setRadius(s.maxDropDistanceM);
          setDropMargin(s.dropMarginM);
          setCorridorWidth(s.streetCorridorWidthM);
          setCoverageMode(s.coverageMode);
        }
      } catch (err) {
        if (!cancelled) {
          setConfigLoaded(true);
          setError((err as Error).message);
        }
      }
    })();
    return () => { cancelled = true; };
  }, []);

  const checkOsrmStatus = useCallback(async () => {
    setOsrmChecking(true);
    try {
      const res = await api.osrmStatus();
      setOsrmStatus(res);
    } catch (err) {
      setOsrmStatus({
        configured: Boolean(config.osrmConfigured),
        normalizedHost: null,
        reachable: false,
        latencyMs: null,
        routeOk: false,
        tableOk: false,
        sampleDistanceM: null,
        error: (err as Error).message,
        hint: 'No se pudo consultar el diagnóstico OSRM.',
      });
    } finally {
      setOsrmChecking(false);
    }
  }, [config.osrmConfigured]);

  useEffect(() => {
    if (mode.kind === 'coverage' && config.osrmConfigured && !osrmAutoChecked.current) {
      osrmAutoChecked.current = true;
      void checkOsrmStatus();
    }
  }, [mode.kind, config.osrmConfigured, checkOsrmStatus]);

  useEffect(() => {
    let cancelled = false;
    setAutoBudgetLoading(true);
    api.autoBudget(budgetPonClass, budgetMarginDb)
      .then(res => {
        if (!cancelled) {
          setAutoBudget(res);
          setAutoBudgetError(null);
        }
      })
      .catch(err => {
        if (!cancelled) setAutoBudgetError((err as Error).message);
      })
      .finally(() => {
        if (!cancelled) setAutoBudgetLoading(false);
      });
    return () => { cancelled = true; };
  }, [networkVersion, budgetPonClass, budgetMarginDb, autoBudgetRefresh]);

  const elementById = useMemo(() => new Map(elements.map(e => [e.id, e])), [elements]);
  const poles = useMemo(() => elements.filter(e => e.type === 'POSTE'), [elements]);
  const ctos = useMemo(() => elements.filter(e => e.type === 'CTO'), [elements]);
  const litCables = useMemo(() => new Set(flash?.cables ?? []), [flash]);

  const fail = (err: unknown) => setError((err as Error).message);

  const loadAllNapsCoverage = useCallback(async (s: ProjectSettings) => {
    setAllNapsLoading(true);
    try {
      const res = await api.allNapsCoverage({
        radius: s.maxDropDistanceM,
        margin: s.dropMarginM,
        corridor: s.streetCorridorWidthM,
        mode: s.coverageMode,
        poleMaxSpan: s.poleMaxSpanM,
      });
      setAllNapsCoverage(res);
    } catch (err) {
      fail(err);
    } finally {
      setAllNapsLoading(false);
    }
  }, []);

  const toggleAllNapCoverage = useCallback(() => {
    setShowAllNapCoverage(prev => {
      const next = !prev;
      if (next) {
        void loadAllNapsCoverage({
          ...projectSettings,
          maxDropDistanceM: radius,
          dropMarginM: dropMargin,
          streetCorridorWidthM: corridorWidth,
          coverageMode,
        });
      }
      return next;
    });
  }, [loadAllNapsCoverage, projectSettings, radius, dropMargin, corridorWidth, coverageMode]);

  const saveProjectSettings = useCallback(async () => {
    setSavingSettings(true);
    try {
      const saved = await api.updateSettings({
        maxDropDistanceM: radius,
        dropMarginM: dropMargin,
        streetCorridorWidthM: corridorWidth,
        coverageMode,
      });
      setProjectSettings(saved);
      setInfo(`Estándar guardado: máx. ${saved.maxDropDistanceM} m (${Math.max(0, saved.maxDropDistanceM - saved.dropMarginM)} m calle + ${saved.dropMarginM} m acometida)`);
      if (showAllNapCoverage) void loadAllNapsCoverage(saved);
      if (selectedNapCoverage) {
        api.elementCoverage(selectedNapCoverage.element.id, {
          radius: saved.maxDropDistanceM,
          margin: saved.dropMarginM,
          corridor: saved.streetCorridorWidthM,
          mode: saved.coverageMode,
        }).then(setSelectedNapCoverage).catch(() => {});
      }
    } catch (err) {
      fail(err);
    } finally {
      setSavingSettings(false);
    }
  }, [radius, dropMargin, corridorWidth, coverageMode, showAllNapCoverage, loadAllNapsCoverage, selectedNapCoverage]);

  const switchMode = useCallback((m: Mode) => {
    setMode(m);
    setDraft(null);
    setRoutePreview(null);
    setNoPoles(null);
    setCoverage(null);
    setActiveCovCandidateId(null);
    setInfo(null);
    if (m.kind !== 'flashlight' && m.kind !== 'budget') {
      setFlash(null);
      setActiveOltPortKey(null);
    }
    setGuide(null);
    setEditCable(null);
    setEditVertex(null);
    setEditHistory([]);
    setDraggingVertex(null);
    setDraggingMid(null);
    setDragElementPos(null);
    setDockCollapsed(false);
    setEditCableFromId(null);
    setEditCableToId(null);
    setPickingCableEnd(null);
    setAmbiguousEndDrop(null);
    setAmbiguousCableClick(null);
  }, []);

  // Guardar preferencias de interfaz en localStorage
  useEffect(() => {
    try {
      localStorage.setItem('fttx:main-ui', JSON.stringify({
        toolbarMinimized,
        statusMinimized,
        sidebarOpen,
        autoOpenDiagramOnAdd,
      }));
    } catch {}
  }, [toolbarMinimized, statusMinimized, sidebarOpen, autoOpenDiagramOnAdd]);

  // Auto-cerrar notificaciones informativas después de 5 s
  useEffect(() => {
    if (!info) return;
    const t = window.setTimeout(() => setInfo(null), 5000);
    return () => window.clearTimeout(t);
  }, [info]);

  const focusOnCoords = useCallback((coords: [number, number][]) => {
    if (!coords.length) return;
    let minLat = Infinity, maxLat = -Infinity, minLng = Infinity, maxLng = -Infinity;
    for (const [lng, lat] of coords) {
      if (lat < minLat) minLat = lat;
      if (lat > maxLat) maxLat = lat;
      if (lng < minLng) minLng = lng;
      if (lng > maxLng) maxLng = lng;
    }
    if (minLat === maxLat && minLng === maxLng) {
      setFocusTarget({ lat: minLat, lng: minLng, ts: Date.now() });
    } else {
      setFocusBounds({ bounds: [[minLat, minLng], [maxLat, maxLng]], ts: Date.now() });
    }
  }, []);

  const fitSelectedCables = useCallback(() => {
    const coords: [number, number][] = [];
    for (const c of cables) {
      if (selectedCableIds.has(c.id)) coords.push(...c.coordinates);
    }
    focusOnCoords(coords);
  }, [cables, selectedCableIds, focusOnCoords]);

  const startEditCable = useCallback((c: Cable) => {
    setMode({ kind: 'editCable' });
    setDraft(null);
    setRoutePreview(null);
    setNoPoles(null);
    setDockCollapsed(false);
    setEditCable(c);
    setEditVertex(null);
    setEditHistory([]);
    setDraggingVertex(null);
    setDraggingMid(null);
    setEditCableName(c.name);
    setEditCableFiberCount(Number(c.fiber_count) || 12);
    setEditCableSlack(Number(c.slack_m ?? 0));
    setEditCableFromId(c.from_element_id ?? null);
    setEditCableToId(c.to_element_id ?? null);
    setPickingCableEnd(null);
    setAmbiguousEndDrop(null);
  }, []);

  const snapCoordToPole = useCallback((coord: [number, number]): [number, number] => {
    if (!editSnapPoles || !poles.length) return coord;
    let best: NetElement | null = null;
    let bestDist = SNAP_TO_POLE_M;
    for (const p of poles) {
      const d = distM(p, { lat: coord[1], lng: coord[0] });
      if (d <= bestDist) {
        best = p;
        bestDist = d;
      }
    }
    return best ? [best.lng, best.lat] : coord;
  }, [editSnapPoles, poles]);

  const liveEditCoords = useMemo<[number, number][]>(() => {
    if (!editCable) return [];
    let coords = editCable.coordinates.slice();
    if (draggingVertex && draggingVertex.idx >= 0 && draggingVertex.idx < coords.length) {
      coords[draggingVertex.idx] = draggingVertex.pos;
    }
    if (draggingMid && draggingMid.afterIdx >= 0 && draggingMid.afterIdx < coords.length - 1) {
      coords = coords.slice();
      coords.splice(draggingMid.afterIdx + 1, 0, draggingMid.pos);
    }
    return coords;
  }, [editCable, draggingVertex, draggingMid]);

  const undoCableEdit = useCallback(() => {
    setEditHistory(h => {
      if (!h.length) return h;
      const prevCoords = h[h.length - 1];
      setEditCable(c => (c ? { ...c, coordinates: prevCoords } : c));
      setEditVertex(null);
      setDraggingVertex(null);
      setDraggingMid(null);
      return h.slice(0, -1);
    });
  }, []);

  const assignEditCableEnd = (end: 'from' | 'to', elId: number | null) => {
    const otherId = end === 'from' ? editCableToId : editCableFromId;
    if (elId != null && elId === otherId) {
      fail(new Error('Origen y destino no pueden ser la misma caja'));
      return;
    }
    if (end === 'from') setEditCableFromId(elId);
    else setEditCableToId(elId);
    setAmbiguousEndDrop(null);
    if (!editCable) return;
    if (elId != null) {
      const targetEl = elementById.get(elId);
      if (targetEl && editCable.coordinates.length >= 2) {
        const prevCoords = editCable.coordinates.map(pt => [...pt] as [number, number]);
        const nextCoords = editCable.coordinates.map(pt => [...pt] as [number, number]);
        if (end === 'from') nextCoords[0] = [targetEl.lng, targetEl.lat];
        else nextCoords[nextCoords.length - 1] = [targetEl.lng, targetEl.lat];
        setEditHistory(h => [...h, prevCoords]);
        setEditCable(prev => (prev ? {
          ...prev,
          coordinates: nextCoords,
          length_m: Math.round(polylineLengthM(nextCoords) * 10) / 10,
          ...(end === 'from' ? { from_element_id: elId } : { to_element_id: elId }),
        } : null));
        return;
      }
    }
    setEditCable(prev => (prev ? {
      ...prev,
      ...(end === 'from' ? { from_element_id: elId } : { to_element_id: elId }),
    } : null));
  };

  const cancelCableEdit = useCallback(() => {
    setEditCable(null);
    setEditVertex(null);
    setEditHistory([]);
    setDraggingVertex(null);
    setDraggingMid(null);
    setEditCableFromId(null);
    setEditCableToId(null);
    setPickingCableEnd(null);
    setAmbiguousEndDrop(null);
  }, []);

  const removeVertexAt = useCallback((idx: number) => {
    if (!editCable || editCable.coordinates.length <= 2) return;
    if (idx <= 0 || idx >= editCable.coordinates.length - 1) return;
    setEditHistory(h => [...h.slice(-29), editCable.coordinates.map(pt => [...pt] as [number, number])]);
    const coords = editCable.coordinates.slice();
    coords.splice(idx, 1);
    setEditCable({ ...editCable, coordinates: coords });
    setEditVertex(cur => (cur == null ? null : cur === idx ? null : cur > idx ? cur - 1 : cur));
  }, [editCable]);

  const removeVertex = () => {
    if (editVertex != null) removeVertexAt(editVertex);
  };

  // Atajos de teclado estilo FiberQ + Google Earth
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && projectsModalOpen) {
        setProjectsModalOpen(false);
        return;
      }
      if (e.key === 'Escape' && attachTarget) {
        setAttachTarget(null);
        return;
      }
      if (e.key === 'Escape' && inventoryOpen) {
        setInventoryOpen(false);
        return;
      }
      if (openBox || editing || unifilarOpen || inventoryOpen || projectsModalOpen || attachTarget) return;
      const target = e.target as HTMLElement | null;
      const inEditable = !!target && (
        target.tagName === 'INPUT' ||
        target.tagName === 'TEXTAREA' ||
        target.tagName === 'SELECT' ||
        target.isContentEditable
      );
      if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === 'z' && !inEditable) {
        if (mode.kind === 'editCable' && editCable) {
          e.preventDefault();
          undoCableEdit();
          return;
        }
        if (mode.kind === 'cable' && !autoRoute && draft && draft.points.length > 1) {
          e.preventDefault();
          setDraft(d => (d && d.points.length > 1 ? { ...d, points: d.points.slice(0, -1) } : d));
          return;
        }
      }
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key === 'Escape') {
        if (inEditable) return;
        if (draft || routePreview || noPoles || editCable) {
          setDraft(null);
          setRoutePreview(null);
          setNoPoles(null);
          cancelCableEdit();
          return;
        }
        if (mode.kind !== 'select') switchMode({ kind: 'select' });
        return;
      }
      if (inEditable) return;
      if (e.key === 'Delete' || e.key === 'Backspace') {
        if (mode.kind === 'editCable' && editCable && editVertex != null && editVertex > 0 && editVertex < editCable.coordinates.length - 1) {
          e.preventDefault();
          removeVertexAt(editVertex);
          return;
        }
        if (mode.kind === 'cable' && !autoRoute && draft && draft.points.length > 1) {
          e.preventDefault();
          setDraft(d => (d && d.points.length > 1 ? { ...d, points: d.points.slice(0, -1) } : d));
          return;
        }
      }
      const key = e.key.toLowerCase();
      if (key === 'v') { switchMode({ kind: 'select' }); return; }
      if (key === 'c') { switchMode({ kind: 'cable' }); return; }
      if (key === 'e') { switchMode({ kind: 'editCable' }); return; }
      if (key === 'l') { switchMode({ kind: 'flashlight' }); return; }
      if (key === 'f') { switchMode({ kind: 'coverage' }); return; }
      if (key === 'b') { switchMode(mode.kind === 'budget' ? { kind: 'select' } : { kind: 'budget' }); return; }
      if (key === 'u') { setUnifilarOpen(true); return; }
      if (key === 'n') { setInventoryOpen(true); return; }
      if (key === 'p') { setProjectsModalOpen(true); return; }
      if (key === 'i') { switchMode({ kind: 'poles' }); return; }
      if (key === 'm') { setToolbarMinimized(m => !m); return; }
      if (key === 's') { setSidebarOpen(s => !s); return; }
      const idx = Number(e.key) - 1;
      if (idx >= 0 && idx < ADD_KEYS.length) {
        switchMode({ kind: 'add', type: ADD_KEYS[idx] });
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    openBox,
    editing,
    unifilarOpen,
    inventoryOpen,
    projectsModalOpen,
    attachTarget,
    draft,
    routePreview,
    noPoles,
    editCable,
    editVertex,
    autoRoute,
    mode.kind,
    switchMode,
    undoCableEdit,
    cancelCableEdit,
    removeVertexAt,
  ]);

  const onCableClick = (c: Cable) => {
    if (mode.kind !== 'editCable') return;
    startEditCable(c);
  };

  const moveVertex = (i: number, coord: [number, number]) => {
    if (!editCable) return;
    setEditHistory(h => [...h.slice(-29), editCable.coordinates.map(pt => [...pt] as [number, number])]);
    setEditCable({ ...editCable, coordinates: editCable.coordinates.map((c, idx) => (idx === i ? coord : c)) });
    setEditVertex(i);
  };

  const insertVertex = (i: number, coord: [number, number]) => {
    if (!editCable) return;
    setEditHistory(h => [...h.slice(-29), editCable.coordinates.map(pt => [...pt] as [number, number])]);
    const coords = editCable.coordinates.slice();
    coords.splice(i + 1, 0, coord);
    setEditCable({ ...editCable, coordinates: coords });
    setEditVertex(i + 1);
  };

  const saveCableEdit = async () => {
    if (!editCable) return;
    if (editCableFromId != null && editCableFromId === editCableToId) {
      fail(new Error('Origen y destino no pueden ser la misma caja'));
      return;
    }
    try {
      const trimmedName = editCableName.trim();
      await api.updateCable(editCable.id, {
        coordinates: editCable.coordinates,
        name: trimmedName && trimmedName !== editCable.name ? trimmedName : undefined,
        fiber_count: editCableFiberCount !== editCable.fiber_count ? editCableFiberCount : undefined,
        slack_m: Math.max(0, Number(editCableSlack) || 0),
        from_element_id: editCableFromId,
        to_element_id: editCableToId,
      });
      cancelCableEdit();
      await reload();
      setDiagramRefreshKey(k => k + 1);
      setInfo('Cable actualizado');
    } catch (err) {
      fail(err);
    }
  };

  const updateCableEndpoint = async (cableId: number, end: 'from' | 'to', targetElementId: number | null) => {
    try {
      const patch = end === 'from'
        ? { from_element_id: targetElementId, snap_endpoints: targetElementId != null }
        : { to_element_id: targetElementId, snap_endpoints: targetElementId != null };
      await api.updateCable(cableId, patch);
      await reload();
      setDiagramRefreshKey(k => k + 1);
      const targetName = targetElementId != null ? elementById.get(targetElementId)?.name : null;
      setInfo(targetName ? `Punta ${end === 'from' ? 'inicio' : 'fin'} asociada a ${targetName}` : `Punta ${end === 'from' ? 'inicio' : 'fin'} desasociada`);
    } catch (err) {
      fail(err);
    }
  };

  const attachManyCables = async (targetId: number, items: { cableId: number; end: 'from' | 'to' }[]) => {
    if (!items.length) return;
    try {
      for (const it of items) {
        const patch = it.end === 'from'
          ? { from_element_id: targetId, snap_endpoints: true }
          : { to_element_id: targetId, snap_endpoints: true };
        await api.updateCable(it.cableId, patch);
      }
      await reload();
      setDiagramRefreshKey(k => k + 1);
      const targetName = elementById.get(targetId)?.name ?? `#${targetId}`;
      setInfo(`${items.length} punta(s) asociada(s) a ${targetName}`);
    } catch (err) {
      fail(err);
    }
  };

  const finishManualDraft = async () => {
    if (!draft || draft.points.length < 2) return;
    try {
      const name = cableName.trim() || `FO-${fiberCount}-${draft.from.name}`;
      await api.createCable({
        name,
        from_element_id: draft.from.id,
        fiber_count: fiberCount,
        coordinates: draft.points,
        status: 'no_implantado',
      });
      setDraft(null);
      setCableName('');
      await reload();
      setInfo('Cable trazado correctamente');
    } catch (err) {
      fail(err);
    }
  };

  const moveElement = async (el: NetElement, lat: number, lng: number) => {
    setElements(prev => prev.map(item => (item.id === el.id ? { ...item, lat, lng } : item)));
    setCables(prev => prev.map(c => {
      if (c.from_element_id !== el.id && c.to_element_id !== el.id) return c;
      const coords = c.coordinates.map(pt => [...pt] as [number, number]);
      if (coords.length) {
        if (c.from_element_id === el.id) coords[0] = [lng, lat];
        if (c.to_element_id === el.id) coords[coords.length - 1] = [lng, lat];
      }
      return { ...c, coordinates: coords, length_m: Math.round(polylineLengthM(coords) * 10) / 10 };
    }));
    setDragElementPos(null);
    try {
      await api.updateElement(el.id, { lat, lng });
      await reload();
      setInfo(`${el.name} movido`);
    } catch (err) {
      fail(err);
      await reload();
    }
  };

  const onMapClick = async (lat: number, lng: number) => {
    try {
      if (mode.kind === 'select') {
        if (selectedNapCoverage) setSelectedNapCoverage(null);
        return;
      }
      if (mode.kind === 'add') {
        // las cajas se ubican sobre el poste más cercano (con desplazamiento radial si ya hay otra caja)
        let pole: NetElement | undefined;
        if (mode.type !== 'POSTE') {
          pole = poles
            .map(p => ({ p, d: distM(p, { lat, lng }) }))
            .filter(x => x.d <= SNAP_TO_POLE_M)
            .sort((a, b) => a.d - b.d)[0]?.p;
        }
        let spawnLat = pole?.lat ?? lat;
        let spawnLng = pole?.lng ?? lng;
        if (pole && mode.type !== 'POSTE') {
          const samePole = elements.filter(e => e.type !== 'POSTE' && distM(e, pole!) <= 6);
          if (samePole.length > 0) {
            const angles = [0, Math.PI, Math.PI / 2, -Math.PI / 2, Math.PI / 4, -3 * Math.PI / 4, 3 * Math.PI / 4, -Math.PI / 4];
            const cosLat = Math.max(0.1, Math.cos((pole.lat * Math.PI) / 180));
            const candidatePt = (ang: number) => ({
              lat: pole!.lat + (3.5 * Math.sin(ang)) / 111320,
              lng: pole!.lng + (3.5 * Math.cos(ang)) / (111320 * cosLat),
            });
            const freeAngle = angles.find(ang => {
              const pt = candidatePt(ang);
              return samePole.every(e => distM(e, pt) >= 2.0);
            }) ?? angles[(samePole.length - 1) % angles.length];
            const pos = candidatePt(freeAngle);
            spawnLat = pos.lat;
            spawnLng = pos.lng;
          }
        }
        await createElementAt(mode.type, spawnLat, spawnLng, pole);
      } else if (mode.kind === 'cable' && draft && !autoRoute) {
        setDraft({ ...draft, points: [...draft.points, [lng, lat]] });
      } else if (mode.kind === 'coverage') {
        setCoverageLoading(true);
        try {
          const result = await api.coverage(lat, lng, {
            radius,
            margin: dropMargin,
            corridor: corridorWidth,
            mode: coverageMode,
            poleMaxSpan: projectSettings.poleMaxSpanM,
          });
          setCoverage({ lat, lng, result });
          setActiveCovCandidateId(result.best?.id ?? result.candidates[0]?.id ?? null);
        } finally {
          setCoverageLoading(false);
        }
      }
    } catch (err) {
      fail(err);
    }
  };

  // Crea el elemento y opcionalmente abre su diagrama lógico.
  const createElementAt = async (type: ElementType, lat: number, lng: number, pole?: NetElement) => {
    const n = elements.filter(e => e.type === type).length + 1;
    const el = await api.createElement({
      type, lat, lng, status: 'no_implantado',
      name: `${TYPE_STYLE[type].prefix}-${String(n).padStart(2, '0')}`,
      properties: pole ? { poste: pole.name } : {},
    });
    await reload();
    if (autoOpenDiagramOnAdd && HAS_DIAGRAM.includes(type)) {
      setOpenBox({ ...el, diagram_items: 0 });
    } else if (HAS_DIAGRAM.includes(type)) {
      setInfo(`${el.name} creado · Arrastra para ajustar o doble clic para diagrama`);
    } else {
      setInfo(`${el.name} creado`);
    }
  };

  const toggleElementImplanted = async (el: Pick<NetElement, 'id' | 'status'>) => {
    const nextStatus = isImplanted(el.status) ? 'no_implantado' : 'implantado';
    try {
      const upd = await api.updateElement(el.id, { status: nextStatus });
      setOpenBox(prev => (prev && prev.id === upd.id ? { ...prev, ...upd } : prev));
      setElements(prev => prev.map(e => (e.id === upd.id ? { ...e, ...upd } : e)));
    } catch (err) {
      fail(err);
    }
  };

  const toggleCableImplanted = async (c: Pick<Cable, 'id' | 'status'>) => {
    const nextStatus = isImplanted(c.status) ? 'no_implantado' : 'implantado';
    try {
      const upd = await api.updateCable(c.id, { status: nextStatus });
      setCables(prev => prev.map(x => (x.id === upd.id ? { ...x, status: upd.status ?? nextStatus } : x)));
    } catch (err) {
      fail(err);
    }
  };

  const saveEdit = async (v: ElementFormValue) => {
    if (!editing) return;
    try {
      const upd = await api.updateElement(editing.id, { name: v.name, status: v.status, properties: v.properties });
      if (openBox?.id === upd.id) setOpenBox({ ...openBox, ...upd });
      setEditing(null);
      await reload();
    } catch (err) {
      fail(err);
    }
  };

  const onElementClick = async (el: NetElement) => {
    if (mode.kind === 'select') {
      if (el.type === 'CTO') {
        setSelectedNapLoading(true);
        try {
          const area = await api.elementCoverage(el.id, {
            radius: projectSettings.maxDropDistanceM,
            margin: projectSettings.dropMarginM,
            corridor: projectSettings.streetCorridorWidthM,
            mode: projectSettings.coverageMode,
            poleMaxSpan: projectSettings.poleMaxSpanM,
          });
          setSelectedNapCoverage(area);
        } catch (err) {
          fail(err);
        } finally {
          setSelectedNapLoading(false);
        }
      } else if (selectedNapCoverage) {
        setSelectedNapCoverage(null);
      }
      return;
    }
    if (mode.kind === 'editCable' && pickingCableEnd) {
      const otherId = pickingCableEnd === 'from' ? editCableToId : editCableFromId;
      const nearby = elements
        .filter(b => b.type !== 'POSTE' && b.id !== otherId && distM(b, el) <= 6)
        .sort((a, b) => distM(a, el) - distM(b, el));
      if (el.type === 'POSTE') {
        if (nearby.length === 1) {
          assignEditCableEnd(pickingCableEnd, nearby[0].id);
          setPickingCableEnd(null);
          setAmbiguousEndDrop(null);
          setInfo(`Punta ${pickingCableEnd === 'from' ? 'inicio' : 'fin'} asignada a ${nearby[0].name}`);
        } else if (nearby.length >= 2) {
          setAmbiguousEndDrop({ end: pickingCableEnd, candidates: nearby });
          setInfo(`Elige cuál de las ${nearby.length} cajas en este poste asignar en el panel.`);
        } else {
          setInfo('Este poste no tiene una caja disponible para asignar.');
        }
        return;
      }
      if (el.id === otherId) {
        setInfo('Origen y destino no pueden ser la misma caja.');
        return;
      }
      if (nearby.length >= 2) {
        setAmbiguousEndDrop({ end: pickingCableEnd, candidates: nearby });
        setInfo(`Hay ${nearby.length} cajas aquí. Elige cuál conectar en el panel.`);
        return;
      }
      assignEditCableEnd(pickingCableEnd, el.id);
      setPickingCableEnd(null);
      setAmbiguousEndDrop(null);
      setInfo(`Punta ${pickingCableEnd === 'from' ? 'inicio' : 'fin'} asignada a ${el.name}`);
      return;
    }
    if (mode.kind !== 'cable') return;
    if (el.type !== 'POSTE') {
      const colocated = elements
        .filter(b => b.type !== 'POSTE' && (!draft || b.id !== draft.from.id) && distM(b, el) <= 5)
        .sort((a, b) => distM(a, el) - distM(b, el));
      if (colocated.length >= 2) {
        setAmbiguousCableClick(colocated);
        return;
      }
    }
    await selectCableEndpointElement(el);
  };

  const selectCableEndpointElement = async (el: NetElement) => {
    setAmbiguousCableClick(null);
    if (!draft) {
      setRoutePreview(null);
      setDraft({ from: el, points: [[el.lng, el.lat]] });
      return;
    }
    if (el.id === draft.from.id) return;
    try {
      if (autoRoute) {
        const from = draft.from;
        setDraft(null);
        try {
          const route = await api.autoRoute(from.id, el.id, maxSpan);
          setRoutePreview({ from, to: el, route });
        } catch (e) {
          if ((e as { code?: string }).code === 'NO_POLES') {
            const ref = (e as { data?: { reference_coordinates?: [number, number][] } }).data?.reference_coordinates;
            setNoPoles({ from, to: el, message: (e as Error).message, reference: ref ?? [[from.lng, from.lat], [el.lng, el.lat]] });
          } else throw e;
        }
        return;
      }
      await api.createCable({
        name: cableName || `C-${draft.from.name}-${el.name}`,
        fiber_count: fiberCount,
        from_element_id: draft.from.id,
        to_element_id: el.id,
        coordinates: [...draft.points, [el.lng, el.lat]],
      });
      setDraft(null);
      setCableName('');
      await reload();
    } catch (err) {
      setDraft(null);
      fail(err);
    }
  };

  const confirmRoute = async () => {
    if (!routePreview) return;
    const { from, to, route } = routePreview;
    try {
      await api.createCable({
        name: cableName || `C-${from.name}-${to.name}`,
        fiber_count: fiberCount,
        from_element_id: from.id,
        to_element_id: to.id,
        coordinates: route.coordinates,
        properties: { postes: route.poles.map(p => p.name), trazado: 'automatico' },
      });
      setRoutePreview(null);
      setCableName('');
      await reload();
    } catch (err) {
      fail(err);
    }
  };

  // Pasa a trazado manual conservando el origen
  const traceByHand = (from: NetElement) => {
    setRoutePreview(null);
    setNoPoles(null);
    setAutoRoute(false);
    setDraft({ from, points: [[from.lng, from.lat]] });
  };

  // Cancela y deja el modo "agregar poste" con una guía recta entre A y B
  const addPolesInstead = (from: NetElement, to: NetElement, reference: [number, number][]) => {
    switchMode({ kind: 'add', type: 'POSTE' });
    setGuide(reference.map(([lng, lat]) => [lat, lng]));
    setInfo(`Agrega los postes que faltan entre ${from.name} y ${to.name} siguiendo la guía punteada y vuelve a trazar el cable.`);
  };

  const importCsv = async (file: File) => {
    try {
      const r = await api.importElements(await file.text(), importType);
      setInfo(`${TYPE_STYLE[importType].label}: ${r.inserted} importados. Omitidos (ya existían): ${r.skipped}.` +
        (r.errors.length ? ` Filas con error: ${r.errors.map(e => e.line).join(', ')}.` : ''));
      await reload();
    } catch (err) {
      fail(err);
    } finally {
      if (fileRef.current) fileRef.current.value = '';
    }
  };

  const remove = async (fn: () => Promise<void>) => {
    try { await fn(); await reload(); } catch (err) { fail(err); }
  };

  const openDiagram = (el: NetElement) => {
    if (!HAS_DIAGRAM.includes(el.type)) return;
    setBoxHistory([]);
    setOpenBox(el);
  };

  const navigateBoxTo = (targetId: number) => {
    const target = elementById.get(targetId);
    if (!target || !HAS_DIAGRAM.includes(target.type)) return;
    if (openBox && openBox.id !== target.id) {
      setBoxHistory(h => [...h, openBox]);
    }
    setOpenBox(target);
  };

  const goBackBox = () => {
    if (!boxHistory.length) return;
    const prev = boxHistory[boxHistory.length - 1];
    setBoxHistory(h => h.slice(0, -1));
    setOpenBox(elementById.get(prev.id) ?? prev);
  };

  const openElementFromUnifilar = (elementId: number) => {
    const target = elementById.get(elementId);
    if (!target || !HAS_DIAGRAM.includes(target.type)) return;
    setUnifilarOpen(false);
    openDiagram(target);
  };

  const openElementFromInventory = (elementId: number) => {
    const target = elementById.get(elementId);
    if (!target || !HAS_DIAGRAM.includes(target.type)) return;
    setInventoryOpen(false);
    openDiagram(target);
  };

  const showFlashOnMap = (r: FlashlightResult) => {
    setOpenBox(null);
    setBoxHistory([]);
    setMode({ kind: 'flashlight' });
    setDockCollapsed(false);
    setFlash(r);
  };

  const inspectBudgetPath = async (path: AutoBudgetPath) => {
    try {
      const r = await api.flashlight('equipment', path.oltId, path.oltPort, 'down');
      setFlash(r);
      setActiveOltPortKey(`${path.oltId}:${path.oltPort}`);
      if (path.lat != null && path.lng != null) {
        setFocusTarget({ lat: path.lat, lng: path.lng, ts: Date.now() });
      }
    } catch (err) {
      fail(err);
    }
  };

  const elementsToDraw = showPoles ? elements : elements.filter(e => e.type !== 'POSTE');
  const statusLabel = (s: string) => STATUSES.find(x => x.value === s)?.label ?? s;

  const dockMeta: Record<Exclude<Mode['kind'], 'select' | 'add'>, { title: string; icon: JSX.Element }> = {
    cable: { title: 'Trazar cable', icon: <IconCable /> },
    editCable: { title: 'Editar cable', icon: <IconEditCable /> },
    flashlight: { title: 'Linterna óptica', icon: <IconFlashlight /> },
    coverage: { title: 'Viabilidad NAP', icon: <IconCoverage /> },
    budget: { title: 'Presupuesto óptico', icon: <IconBudget /> },
    poles: { title: 'Importar CSV y postes', icon: <IconImport /> },
  };
  const showDock = mode.kind !== 'select' && mode.kind !== 'add';

  const modeStatusText = (() => {
    switch (mode.kind) {
      case 'select': return 'Seleccionar · Clic para datos · Doble clic abre diagrama';
      case 'add': return `Colocar ${TYPE_STYLE[mode.type].label} · Clic en el mapa`;
      case 'cable': return `Trazar cable · ${autoRoute ? 'Automático por postes' : 'Manual'}`;
      case 'editCable': return editCable ? `Editando ${editCable.name} (${editCable.coordinates.length} vértices)` : 'Editar cable · Clic en un cable del mapa';
      case 'flashlight': return flash ? `Linterna · ${flash.cables.length} cables iluminados` : 'Linterna óptica · Selecciona un extremo en un diagrama';
      case 'coverage': return `Viabilidad · Máx. ${radius} m (${Math.max(0, radius - dropMargin)} m calle + ${dropMargin} m acometida) · Clic en ubicación del cliente`;
      case 'budget': return `Presupuesto óptico (${budgetPonClass}) · Cálculo automático de red`;
      case 'poles': return 'Importación CSV y visibilidad de postes';
    }
  })();

  const budgetSummary = autoBudget?.summary;
  const hasBudgetPaths = (budgetSummary?.total ?? 0) > 0;
  const miniBudgetState: 'ok' | 'bad' | 'idle' = !hasBudgetPaths ? 'idle' : budgetSummary!.failCount > 0 ? 'bad' : 'ok';
  const miniBudgetText = autoBudgetLoading && !autoBudget
    ? 'Óptica…'
    : !hasBudgetPaths
      ? 'Óptica'
      : budgetSummary!.failCount > 0
        ? `${budgetSummary!.worstRxDbm ?? ''} dBm · ${budgetSummary!.failCount} al.`
        : `${budgetSummary!.worstRxDbm ?? ''} dBm · OK`;

  return (
    <div className="app">
      {!toolbarMinimized && (
        <TopToolbar
          projects={projects}
          activeProject={activeProject}
          onSwitchProject={id => void switchProject(id, true)}
          onOpenProjectsModal={() => setProjectsModalOpen(true)}
          onExportProjectFile={() => {
            if (activeProjectId != null) exportProjectFile(activeProjectId);
          }}
          onTriggerImportProjectFile={() => projectFileRef.current?.click()}
          mode={mode}
          onSwitchMode={switchMode}
          sidebarOpen={sidebarOpen}
          onToggleSidebar={() => setSidebarOpen(s => !s)}
          showPoles={showPoles}
          onTogglePoles={() => setShowPoles(s => !s)}
          poleCount={poles.length}
          showAllNapCoverage={showAllNapCoverage}
          napCoverageLoading={allNapsLoading}
          napCount={ctos.length}
          onToggleAllNapCoverage={toggleAllNapCoverage}
          hasFlash={!!flash}
          autoBudget={autoBudget}
          autoBudgetLoading={autoBudgetLoading}
          unifilarOpen={unifilarOpen}
          onOpenUnifilar={() => setUnifilarOpen(o => !o)}
          inventoryOpen={inventoryOpen}
          onOpenInventory={() => setInventoryOpen(o => !o)}
          onExport={fmt => download(withProjectQuery(`/api/v1/export/map.${fmt}`))}
          onMinimize={() => setToolbarMinimized(true)}
        />
      )}

      <main className={`map-stage mode-${mode.kind}${sidebarOpen ? ' has-sidebar' : ''}`}>
        {sidebarOpen ? (
          <MapSidebar
            elements={elements}
            cables={cables}
            selectedCableIds={selectedCableIds}
            activeEditCableId={editCable?.id ?? null}
            onToggleCableSelect={id =>
              setSelectedCableIds(prev => {
                const next = new Set(prev);
                if (next.has(id)) next.delete(id);
                else next.add(id);
                return next;
              })
            }
            onSetSelectedCables={ids => setSelectedCableIds(new Set(ids))}
            onFocusElement={el => setFocusTarget({ lat: el.lat, lng: el.lng, ts: Date.now() })}
            onFocusCable={c => focusOnCoords(c.coordinates)}
            onFitSelectedCables={fitSelectedCables}
            onOpenDiagram={openDiagram}
            onEditElement={el => setEditing(el)}
            onToggleElementImplanted={el => void toggleElementImplanted(el)}
            onEditCable={c => startEditCable(c)}
            onToggleCableImplanted={c => void toggleCableImplanted(c)}
            onClose={() => setSidebarOpen(false)}
          />
        ) : (
          !showDock && (
            <button
              id="sidebar-expand-btn"
              type="button"
              className="sidebar-edge-toggle unifilar-no-print"
              title="Mostrar panel de elementos y fibras (S)"
              onClick={() => setSidebarOpen(true)}
            >
              <IconSidebar /> Elementos ({elements.length - poles.length} · {cables.length} FO)
            </button>
          )
        )}

        <MapContainer
          zoomControl={false}
          center={config.mapCenter ?? DEFAULT_CENTER}
          zoom={15}
          doubleClickZoom={false}
          style={{ height: '100%', width: '100%' }}
        >
          <ZoomControl position="bottomright" />
          <BaseLayers googleKey={config.googleMapsKey} onFallback={setInfo} />
          <FitToData elements={elements} mapCenter={config.mapCenter} loaded={loaded} configLoaded={configLoaded} />
          <FitNow elements={elements} mapCenter={config.mapCenter} fitSeq={fitSeq} />
          <ClickHandler onClick={onMapClick} />
          <CursorTracker onMove={setCursorPos} />
          <MapFocus target={focusTarget} />
          <MapFitBounds target={focusBounds} />

          {/* halo cian de selección múltiple desde panel lateral */}
          {cables.filter(c => selectedCableIds.has(c.id)).map(c => (
            <Polyline
              key={`sel-${c.id}`}
              positions={effectiveCableCoords(c, dragElementPos).map(([lng, lat]) => [lat, lng])}
              pathOptions={{ color: '#06b6d4', weight: 12, opacity: 0.48 }}
              interactive={false}
            />
          ))}

          {/* halo de linterna debajo de los cables */}
          {cables.filter(c => litCables.has(c.id)).map(c => (
            <Polyline
              key={`glow-${c.id}`}
              positions={effectiveCableCoords(c, dragElementPos).map(([lng, lat]) => [lat, lng])}
              pathOptions={{ color: '#facc15', weight: 14, opacity: 0.55 }}
              interactive={false}
            />
          ))}

          {cables.map(c => {
            const cableImplanted = isImplanted(c.status);
            const coords = effectiveCableCoords(c, dragElementPos);
            const liveLengthM = dragElementPos ? polylineLengthM(coords) : c.length_m;
            const cableStroke = editCable?.id === c.id
              ? '#f97316'
              : litCables.has(c.id)
                ? '#eab308'
                : selectedCableIds.has(c.id)
                  ? '#06b6d4'
                  : !cableImplanted
                    ? NO_IMPLANTED_COLOR
                    : c.fiber_count >= 48
                      ? '#1d4ed8'
                      : '#0ea5e9';
            return (
              <Polyline
                key={c.id}
                positions={coords.map(([lng, lat]) => [lat, lng])}
                eventHandlers={{
                  click: () => onCableClick(c),
                  dblclick: e => {
                    if (mode.kind === 'select' || mode.kind === 'editCable') {
                      e.originalEvent.stopPropagation();
                      startEditCable(c);
                    }
                  },
                }}
                pathOptions={{
                  color: cableStroke,
                  weight: editCable?.id === c.id || selectedCableIds.has(c.id) ? 5 : c.fiber_count >= 48 ? 5 : c.fiber_count === 1 ? 2 : 3,
                  dashArray: !cableImplanted && editCable?.id !== c.id ? '6 4' : undefined,
                  opacity: editCable?.id === c.id ? 0.25 : flash && !litCables.has(c.id) ? 0.35 : !cableImplanted ? 0.75 : 1,
                }}>
                <Tooltip sticky>
                  {c.name} · {c.fiber_count} FO · {Math.round(liveLengthM)} m
                  {c.slack_m ? ` (+${c.slack_m} m res.)` : ''}
                  {!cableImplanted && ' (no implantado)'}
                </Tooltip>
                {mode.kind === 'select' && (
                  <Popup>
                    <b>{c.name}</b><br />
                    {c.fiber_count} hilos · {Math.round(c.length_m)} m
                    {c.slack_m ? ` (+${c.slack_m} m reserva)` : ''} · <b>{cableImplanted ? 'Implantado' : 'No implantado'}</b><br />
                    {c.from_element_id != null
                      ? (elementById.get(c.from_element_id)?.name ?? `#${c.from_element_id}`)
                      : <span className="cable-loose-warn">⚠ Sin origen</span>}
                    {' → '}
                    {c.to_element_id != null
                      ? (elementById.get(c.to_element_id)?.name ?? `#${c.to_element_id}`)
                      : <span className="cable-loose-warn">⚠ Sin destino</span>}
                    <br />
                    {Array.isArray(c.properties?.postes) && <>Postes: {(c.properties.postes as string[]).join(', ')}<br /></>}
                    <div className="popup-actions">
                      <button
                        type="button"
                        className={`implant-toggle ${cableImplanted ? 'on' : 'off'}`}
                        aria-pressed={cableImplanted}
                        onClick={() => void toggleCableImplanted(c)}
                      >
                        <span className="implant-switch"><span className="implant-knob" /></span>
                        <span>{cableImplanted ? 'Implantado' : 'No implantado'}</span>
                      </button>
                      <button type="button" onClick={() => startEditCable(c)}>Editar trazado</button>
                      <button onClick={() => { void api.pointsToPoles(c.id).then(r => { setInfo(`Postes creados: ${r.created}`); reload(); }).catch(fail); }}>Crear postes desde puntos</button>
                      <button className="danger" onClick={() => remove(() => api.deleteCable(c.id))}>Eliminar cable</button>
                    </div>
                  </Popup>
                )}
              </Polyline>
            );
          })}

          {editCable && (
            <>
              <Polyline
                positions={liveEditCoords.map(([lng, lat]) => [lat, lng])}
                pathOptions={{ color: '#f97316', weight: 5, dashArray: '6 6' }}
                interactive={false}
              />
              {editCable.coordinates.slice(0, -1).map((c, i) => {
                const n = editCable.coordinates[i + 1];
                const mid: [number, number] = [(c[0] + n[0]) / 2, (c[1] + n[1]) / 2];
                return (
                  <StableMarker
                    key={`mid-${i}-${editCable.coordinates.length}`}
                    lat={mid[1]}
                    lng={mid[0]}
                    icon={midIcon}
                    draggable
                    eventHandlers={{
                      click: () => {
                        if (Date.now() < suppressMidClickUntilRef.current) return;
                        insertVertex(i, mid);
                      },
                      dragstart: () => setDraggingMid({ afterIdx: i, pos: mid }),
                      drag: e => {
                        const ll = (e.target as unknown as L.Marker).getLatLng();
                        setDraggingMid({ afterIdx: i, pos: snapCoordToPole([ll.lng, ll.lat]) });
                      },
                      dragend: e => {
                        suppressMidClickUntilRef.current = Date.now() + 250;
                        const ll = (e.target as unknown as L.Marker).getLatLng();
                        setDraggingMid(null);
                        insertVertex(i, snapCoordToPole([ll.lng, ll.lat]));
                      },
                    }}
                  />
                );
              })}
              {editCable.coordinates.map((c, i) => {
                const isEnd = i === 0 || i === editCable.coordinates.length - 1;
                const icon = isEnd ? vertexAnchorIcon : editVertex === i ? vertexActiveIcon : vertexIcon;
                return (
                  <StableMarker
                    key={`v-${i}`}
                    lat={c[1]}
                    lng={c[0]}
                    icon={icon}
                    draggable
                    eventHandlers={{
                      click: () => setEditVertex(i),
                      dragstart: () => {
                        setDraggingVertex({ idx: i, pos: c });
                      },
                      drag: e => {
                        const ll = (e.target as unknown as L.Marker).getLatLng();
                        setDraggingVertex({ idx: i, pos: snapCoordToPole([ll.lng, ll.lat]) });
                      },
                      dragend: e => {
                        const ll = (e.target as unknown as L.Marker).getLatLng();
                        setDraggingVertex(null);
                        const end: 'from' | 'to' | null =
                          i === 0 ? 'from' : i === editCable.coordinates.length - 1 ? 'to' : null;
                        if (end) {
                          const otherId = end === 'from' ? editCableToId : editCableFromId;
                          const pt = { lat: ll.lat, lng: ll.lng };
                          const candidates = elements
                            .filter(el => el.type !== 'POSTE' && el.id !== otherId && distM(el, pt) <= 18)
                            .sort((a, b) => distM(a, pt) - distM(b, pt));
                          if (candidates.length === 1) {
                            assignEditCableEnd(end, candidates[0].id);
                            setAmbiguousEndDrop(null);
                            setInfo(`Punta ${end === 'from' ? 'inicio' : 'fin'} conectada a ${candidates[0].name}`);
                          } else if (candidates.length >= 2) {
                            moveVertex(i, [ll.lng, ll.lat]);
                            setAmbiguousEndDrop({ end, candidates });
                            setInfo(`Hay ${candidates.length} cajas aquí. Elige cuál conectar en el panel superior.`);
                          } else {
                            moveVertex(i, snapCoordToPole([ll.lng, ll.lat]));
                            setAmbiguousEndDrop(null);
                            const currentId = end === 'from' ? editCableFromId : editCableToId;
                            const currentEl = currentId != null ? elementById.get(currentId) : undefined;
                            if (currentEl && distM(currentEl, pt) > 18) {
                              if (end === 'from') setEditCableFromId(null);
                              else setEditCableToId(null);
                              setInfo(`Punta ${end === 'from' ? 'inicio' : 'fin'} desasociada de ${currentEl.name}`);
                            }
                          }
                        } else {
                          moveVertex(i, snapCoordToPole([ll.lng, ll.lat]));
                        }
                      },
                      contextmenu: e => {
                        e.originalEvent.preventDefault();
                        e.originalEvent.stopPropagation();
                        if (!isEnd) removeVertexAt(i);
                      },
                      dblclick: e => {
                        e.originalEvent.stopPropagation();
                        if (!isEnd) removeVertexAt(i);
                      },
                    }}
                  />
                );
              })}
            </>
          )}

          {draft && (
            <>
              <Polyline
                positions={(
                  !autoRoute && cursorPos
                    ? [...draft.points, [cursorPos[1], cursorPos[0]] as [number, number]]
                    : draft.points
                ).map(([lng, lat]) => [lat, lng] as [number, number])}
                pathOptions={{ color: '#f97316', weight: 4, dashArray: '6 6' }}
                interactive={false}
              />
              {!autoRoute && draft.points.map((pt, idx) => (
                <CircleMarker
                  key={`draft-pt-${idx}`}
                  center={[pt[1], pt[0]]}
                  radius={idx === 0 ? 5 : 4}
                  pathOptions={{ color: '#fff', weight: 2, fillColor: '#f97316', fillOpacity: 1 }}
                  interactive={false}
                />
              ))}
            </>
          )}
          {(guide || routePreview || noPoles) && (
            <Polyline
              positions={guide ?? (routePreview ? routePreview.route.reference_coordinates : noPoles!.reference)
                .map(([lng, lat]) => [lat, lng] as [number, number])}
              pathOptions={{ color: '#64748b', weight: 2, dashArray: '2 6' }} interactive={false} />
          )}
          {routePreview && (
            <Polyline positions={routePreview.route.coordinates.map(([lng, lat]) => [lat, lng])}
              pathOptions={{ color: '#f97316', weight: 4, dashArray: '8 6' }} />
          )}
          {(mode.kind === 'select' || mode.kind === 'editCable') && cables.map(c => (
            c.id !== editCable?.id && c.coordinates.length >= 2 && c.from_element_id == null ? (
              <StableMarker
                key={`loose-from-${c.id}`}
                lat={c.coordinates[0][1]}
                lng={c.coordinates[0][0]}
                icon={looseEndIcon}
                eventHandlers={{
                  click: () => {
                    startEditCable(c);
                    setPickingCableEnd('from');
                    setInfo(`Punta inicio de ${c.name} sin caja asignada. Selecciona una caja en el mapa o en el panel.`);
                  },
                }}
              />
            ) : null
          ))}
          {(mode.kind === 'select' || mode.kind === 'editCable') && cables.map(c => (
            c.id !== editCable?.id && c.coordinates.length >= 2 && c.to_element_id == null ? (
              <StableMarker
                key={`loose-to-${c.id}`}
                lat={c.coordinates[c.coordinates.length - 1][1]}
                lng={c.coordinates[c.coordinates.length - 1][0]}
                icon={looseEndIcon}
                eventHandlers={{
                  click: () => {
                    startEditCable(c);
                    setPickingCableEnd('to');
                    setInfo(`Punta fin de ${c.name} sin caja asignada. Selecciona una caja en el mapa o en el panel.`);
                  },
                }}
              />
            ) : null
          ))}
          {elementsToDraw.map(el => {
            const color = elementColor(el);
            const implanted = isImplanted(el.status);
            const planned = !implanted;
            const radius = TYPE_STYLE[el.type]?.radius ?? 5;
            const dimmed = Boolean(flash && !flash.keyPoints.some(k => k.element_id === el.id));
            return (
              <StableMarker
                key={`${el.id}-${mode.kind === 'select' ? 'drag' : 'static'}`}
                lat={el.lat}
                lng={el.lng}
                icon={getElementPinIcon(el.type, color, radius, planned, dimmed)}
                draggable={mode.kind === 'select'}
                eventHandlers={{
                  click: e => {
                    e.originalEvent.stopPropagation();
                    if (Date.now() < suppressElClickUntilRef.current) {
                      e.target.closePopup();
                      return;
                    }
                    onElementClick(el);
                  },
                  dblclick: e => {
                    e.originalEvent.stopPropagation();
                    e.target.closePopup();
                    openDiagram(el);
                  },
                  dragstart: e => {
                    e.target.closePopup();
                    setDragElementPos({ id: el.id, lat: el.lat, lng: el.lng });
                  },
                  drag: e => {
                    const ll = (e.target as unknown as L.Marker).getLatLng();
                    setDragElementPos({ id: el.id, lat: ll.lat, lng: ll.lng });
                  },
                  dragend: e => {
                    suppressElClickUntilRef.current = Date.now() + 260;
                    const ll = (e.target as unknown as L.Marker).getLatLng();
                    void moveElement(el, ll.lat, ll.lng);
                  },
                }}
              >
                <Tooltip direction="top" offset={[0, -(radius + 2)]}>
                  {el.name}
                  {planned ? ' (no implantado)' : ''}
                  {isEmptyDiagram(el) && ' (diagrama vacío)'}
                  {mode.kind === 'select' && ' · Arrastra para mover'}
                </Tooltip>
                {mode.kind === 'select' && (
                  <Popup>
                    <b>{el.name}</b><br />{TYPE_STYLE[el.type]?.label} · {statusLabel(el.status)}
                    {isEmptyDiagram(el) && <><br /><i>Diagrama lógico vacío</i></>}
                    {el.type === 'CTO' && (
                      <div className="cov-popup-badge">
                        {selectedNapLoading && selectedNapCoverage?.element.id !== el.id ? (
                          'Calculando área de cobertura…'
                        ) : selectedNapCoverage?.element.id === el.id ? (
                          <>
                            <b>Cobertura {selectedNapCoverage.radius} m</b> ({selectedNapCoverage.effectiveStreetM} m calle + {selectedNapCoverage.dropMarginM} m) ·{' '}
                            <b>{selectedNapCoverage.element.free}/{selectedNapCoverage.element.capacity}</b> libres
                            <br />
                            <span className="muted">
                              {selectedNapCoverage.methodUsed === 'osrm' ? 'Según calles (OSRM)' : selectedNapCoverage.methodUsed === 'poles' ? 'Según postes' : 'Radio directo'}
                            </span>
                          </>
                        ) : (
                          <>Cobertura estándar: {projectSettings.maxDropDistanceM} m ({Math.max(0, projectSettings.maxDropDistanceM - projectSettings.dropMarginM)} m calle + {projectSettings.dropMarginM} m)</>
                        )}
                      </div>
                    )}
                    <table className="props">
                      <tbody>
                        {Object.entries(el.properties || {}).filter(([, v]) => v).map(([k, v]) => (
                          <tr key={k}><td>{k.replace(/_/g, ' ')}</td><td>{String(v)}</td></tr>
                        ))}
                      </tbody>
                    </table>
                    {(() => {
                      const colocated = elements.filter(o => o.id !== el.id && o.type !== 'POSTE' && distM(o, el) <= 8);
                      if (!colocated.length) return null;
                      return (
                        <div className="colocated-box">
                          <b>En este mismo poste / zona ({colocated.length}):</b>
                          {colocated.map(sib => (
                            <div key={sib.id} className="colocated-row">
                              <span>{sib.name}</span>
                              <div className="colocated-btns">
                                {HAS_DIAGRAM.includes(sib.type) && (
                                  <button type="button" onClick={() => openDiagram(sib)}>Diagrama</button>
                                )}
                                {HAS_DIAGRAM.includes(sib.type) && (
                                  <button type="button" onClick={() => setAttachTarget(sib)}>Cables</button>
                                )}
                              </div>
                            </div>
                          ))}
                        </div>
                      );
                    })()}
                    <div className="popup-actions">
                      <button
                        type="button"
                        className={`implant-toggle ${implanted ? 'on' : 'off'}`}
                        aria-pressed={implanted}
                        onClick={() => void toggleElementImplanted(el)}
                      >
                        <span className="implant-switch"><span className="implant-knob" /></span>
                        <span>{implanted ? 'Implantado' : 'No implantado'}</span>
                      </button>
                      {HAS_DIAGRAM.includes(el.type) && <button onClick={() => openDiagram(el)}>Diagrama</button>}
                      {HAS_DIAGRAM.includes(el.type) && (
                        <button type="button" data-popup-attach={el.id} onClick={() => setAttachTarget(el)}>
                          Asociar cables
                        </button>
                      )}
                      {el.type === 'CTO' && selectedNapCoverage?.element.id === el.id && (
                        <button onClick={() => setSelectedNapCoverage(null)}>Ocultar área</button>
                      )}
                      <button onClick={() => setEditing(el)}>Editar datos</button>
                      <button className="danger" onClick={() => remove(() => api.deleteElement(el.id))}>Eliminar</button>
                    </div>
                  </Popup>
                )}
              </StableMarker>
            );
          })}

          {/* puntos clave de la linterna */}
          {flash?.keyPoints.filter(k => k.lat != null).map((k, i) => (
            <CircleMarker key={`kp-${i}`} center={[k.lat!, k.lng!]} radius={k.type === 'receptor' ? 9 : 13}
              pathOptions={{ color: '#ca8a04', weight: 3, fillColor: '#fde047', fillOpacity: 0.5 }} interactive={false}>
              <Tooltip permanent direction="right" className="kp-tip">
                {k.type === 'splitter' ? `1:${k.ratio}` : k.type === 'receptor' ? k.kind : 'OLT'}
                {k.power != null && ` · ${k.power} dBm`}
              </Tooltip>
            </CircleMarker>
          ))}

          {/* Área de cobertura de todas las NAPs (toggle en barra superior) */}
          <Pane name="allNapsCoveragePane" style={{ zIndex: 350 }}>
            {showAllNapCoverage && allNapsCoverage?.naps.map(nap => {
              const poly = multiToLeaflet(nap.polygon);
              const col = napCoverageColor(nap.free, nap.capacity);
              return poly.length > 0 ? (
                <Polygon
                  key={`all-nap-cov-${nap.id}`}
                  positions={poly}
                  pathOptions={{ color: col, weight: 1.5, fillColor: col, fillOpacity: allNapsOpacityPct / 100, dashArray: '4 3' }}
                >
                  <Tooltip sticky>
                    <b>{nap.name}</b> · Cobertura {allNapsCoverage.radius} m ({allNapsCoverage.effectiveStreetM} m calle + {allNapsCoverage.dropMarginM} m) · {nap.free}/{nap.capacity} libres
                  </Tooltip>
                </Polygon>
              ) : null;
            })}
          </Pane>

          {/* Área de cobertura automática al seleccionar una NAP */}
          {selectedNapCoverage && (() => {
            const poly = multiToLeaflet(selectedNapCoverage.polygon);
            const el = selectedNapCoverage.element;
            const col = el.type === 'CTO' ? napCoverageColor(el.free, el.capacity) : '#0284c7';
            return poly.length > 0 ? (
              <Polygon
                key={`sel-nap-cov-${el.id}`}
                positions={poly}
                pathOptions={{ color: col, weight: 2.5, fillColor: col, fillOpacity: 0.16 }}
              >
                <Tooltip sticky>
                  <b>Área de cobertura {el.name}</b> · {selectedNapCoverage.radius} m ({selectedNapCoverage.effectiveStreetM} m calle + {selectedNapCoverage.dropMarginM} m)
                  {el.type === 'CTO' && ` · ${el.free}/${el.capacity} puertos libres`}
                </Tooltip>
              </Polygon>
            ) : (
              <Circle center={[el.lat, el.lng]} radius={selectedNapCoverage.radius}
                pathOptions={{ color: col, weight: 2, fillColor: col, fillOpacity: 0.14 }} />
            );
          })()}

          {/* Área de viabilidad del prospecto y ruta real por calle */}
          {coverage && (() => {
            const r = coverage.result;
            const poly = multiToLeaflet(r.polygon);
            const covColor = r.viable ? '#16a34a' : '#dc2626';
            const activeCand = r.candidates.find(c => c.id === activeCovCandidateId) || r.best || r.candidates[0] || null;
            const routeCoords = activeCand?.route_coordinates?.length
              ? activeCand.route_coordinates.map(([lng, lat]) => [lat, lng] as [number, number])
              : activeCand
                ? [[coverage.lat, coverage.lng] as [number, number], [activeCand.lat, activeCand.lng] as [number, number]]
                : null;
            const routeCol = activeCand?.viable ? '#16a34a' : activeCand?.reachable ? '#d97706' : '#dc2626';
            return (
              <>
                {poly.length > 0 ? (
                  <Polygon
                    positions={poly}
                    pathOptions={{ color: covColor, weight: 2.5, fillColor: covColor, fillOpacity: 0.14 }}
                  />
                ) : (
                  <Circle
                    center={[coverage.lat, coverage.lng]}
                    radius={r.radius}
                    pathOptions={{ color: covColor, weight: 2, fillOpacity: 0.1 }}
                  />
                )}
                {routeCoords && activeCand && (
                  <Polyline
                    positions={routeCoords}
                    pathOptions={{ color: routeCol, weight: 3.5, dashArray: activeCand.viable ? '6 4' : '4 6' }}
                  >
                    <Tooltip permanent direction="top" className="kp-tip">
                      {activeCand.name}: {activeCand.distance_m != null ? `${activeCand.distance_m} m` : 'Sin ruta'}
                      {activeCand.street_m != null ? ` (${activeCand.street_m} m + ${activeCand.drop_margin_m} m)` : ''}
                    </Tooltip>
                  </Polyline>
                )}
                <CircleMarker
                  center={[coverage.lat, coverage.lng]}
                  radius={6}
                  pathOptions={{ color: '#ffffff', weight: 2, fillColor: covColor, fillOpacity: 1 }}
                >
                  <Tooltip direction="right">Prospecto consultado</Tooltip>
                </CircleMarker>
              </>
            );
          })()}
        </MapContainer>

        {/* Píldora flotante para restaurar barra superior si está minimizada */}
        {toolbarMinimized && (
          <div id="tb-restore-pill" className="toolbar-mini-pill unifilar-no-print">
            <button
              id="tb-restore"
              type="button"
              className="tb-btn"
              title="Mostrar barra superior (M)"
              onClick={() => setToolbarMinimized(false)}
            >
              <IconBrand />
              <span>▾ Herramientas</span>
            </button>
            <button
              type="button"
              className={`tb-budget-pill ${miniBudgetState} ${mode.kind === 'budget' ? 'active' : ''}`}
              title="Presupuesto óptico automático (B)"
              onClick={() => switchMode(mode.kind === 'budget' ? { kind: 'select' } : { kind: 'budget' })}
            >
              <span className="pill-dot" />
              <span>{miniBudgetText}</span>
            </button>
            <button
              type="button"
              className={`tb-btn tb-icon-only ${unifilarOpen ? 'active' : ''}`}
              title="Diagrama unifilar (U)"
              aria-label="Diagrama unifilar"
              onClick={() => setUnifilarOpen(o => !o)}
            >
              <IconUnifilar />
            </button>
            <button
              type="button"
              className={`tb-btn tb-icon-only ${inventoryOpen ? 'active' : ''}`}
              title="Inventario / BOM (N)"
              aria-label="Inventario y BOM"
              onClick={() => setInventoryOpen(o => !o)}
            >
              <IconInventory />
            </button>
            {mode.kind !== 'select' && (
              <>
                <span className="tb-sep" aria-hidden="true" />
                <span style={{ fontSize: 11.5, fontWeight: 600, color: 'var(--text-secondary)' }}>
                  {mode.kind === 'add' ? TYPE_STYLE[mode.type].label : dockMeta[mode.kind].title}
                </span>
                <button
                  type="button"
                  className="icon-btn"
                  title="Volver a Seleccionar (Esc)"
                  aria-label="Volver a Seleccionar"
                  onClick={() => switchMode({ kind: 'select' })}
                >
                  <IconClose />
                </button>
              </>
            )}
          </div>
        )}

        {/* Píldora flotante para colocación rápida de elementos */}
        {mode.kind === 'add' && (
          <div className="mode-pill" role="status">
            <span className="dot" style={{ background: TYPE_STYLE[mode.type].color }} />
            <span className="mode-pill-text">
              <b>{TYPE_STYLE[mode.type].label}</b> · Clic en el mapa para ubicar
              {mode.type !== 'POSTE' && ` (≤ ${SNAP_TO_POLE_M} m ajusta a poste)`}
            </span>
            {HAS_DIAGRAM.includes(mode.type) && (
              <label className="mode-pill-check">
                <input
                  type="checkbox"
                  checked={autoOpenDiagramOnAdd}
                  onChange={e => setAutoOpenDiagramOnAdd(e.target.checked)}
                />
                Abrir diagrama al crear
              </label>
            )}
            <button type="button" className="mode-pill-done" onClick={() => switchMode({ kind: 'select' })}>
              Listo (Esc)
            </button>
          </div>
        )}

        {/* Panel contextual flotante (solo visible cuando la herramienta activa lo requiere) */}
        {showDock && (
          <aside className={`tool-dock ${mode.kind === 'budget' ? 'tool-dock-wide' : ''} ${dockCollapsed ? 'collapsed' : ''} ${toolbarMinimized ? 'dock-below-mini' : ''}`}>
            <div className="tool-dock-head" onDoubleClick={() => setDockCollapsed(c => !c)} title="Doble clic para contraer o expandir">
              <div className="tool-dock-title">
                {dockMeta[mode.kind].icon}
                <span>{dockMeta[mode.kind].title}</span>
              </div>
              <div className="tool-dock-actions">
                <button
                  id="dock-toggle"
                  type="button"
                  className={`dock-action-btn ${dockCollapsed ? 'is-expand' : ''}`}
                  title={dockCollapsed ? 'Expandir panel' : 'Minimizar panel'}
                  aria-label={dockCollapsed ? 'Expandir panel' : 'Minimizar panel'}
                  onClick={e => { e.stopPropagation(); setDockCollapsed(c => !c); }}
                  onDoubleClick={e => e.stopPropagation()}
                >
                  {dockCollapsed ? '▾ Expandir' : <IconCollapse />}
                </button>
                <button
                  id="dock-close"
                  type="button"
                  className="dock-action-btn is-close"
                  title="Cerrar herramienta (Esc)"
                  aria-label="Cerrar herramienta"
                  onClick={e => { e.stopPropagation(); switchMode({ kind: 'select' }); }}
                  onDoubleClick={e => e.stopPropagation()}
                >
                  <IconClose />
                </button>
              </div>
            </div>

            {!dockCollapsed && (
              <div className="tool-dock-body">
                {mode.kind === 'cable' && (
                  <>
                    <div className="budget-grid">
                      <label>Nombre (opcional)<input value={cableName} onChange={e => setCableName(e.target.value)} /></label>
                      <label>Cantidad de hilos
                        <select value={fiberCount} onChange={e => setFiberCount(Number(e.target.value))}>
                          {[1, 2, 4, 6, 12, 24, 36, 48, 72, 96, 144].map(n => <option key={n} value={n}>{n} FO</option>)}
                        </select>
                      </label>
                    </div>
                    <label className="check">
                      <input type="checkbox" checked={autoRoute} onChange={e => { setAutoRoute(e.target.checked); setDraft(null); setRoutePreview(null); }} />
                      Trazado automático por postes
                    </label>
                    {autoRoute && (
                      <div className="budget-grid">
                        <label>Vano máx. (m)
                          <input type="number" min={5} value={maxSpan} onChange={e => setMaxSpan(Number(e.target.value))} />
                        </label>
                        <label>Límite rodeo (×)
                          <input type="number" min={1} step={0.1} value={detourLimit} onChange={e => setDetourLimit(Number(e.target.value))} />
                        </label>
                      </div>
                    )}
                    {noPoles ? (
                      <div className="result warn">
                        ⚠ {noPoles.message}
                        <div className="row">
                          <button className="primary" onClick={() => traceByHand(noPoles.from)}>Trazar a mano</button>
                          <button onClick={() => addPolesInstead(noPoles.from, noPoles.to, noPoles.reference)}>Agregar postes</button>
                          <button onClick={() => setNoPoles(null)}>Cancelar</button>
                        </div>
                      </div>
                    ) : routePreview && routePreview.route.detour_ratio > detourLimit ? (
                      <div className="result warn">
                        ⚠ La ruta por postes ({routePreview.from.name} → {routePreview.to.name}) mide
                        <b> {Math.round(routePreview.route.length_m)} m</b>, {routePreview.route.detour_ratio}×
                        {routePreview.route.reference === 'calles' ? ' la ruta más corta por calles' : ' la distancia en línea recta'}
                        ({Math.round(routePreview.route.reference_m)} m, guía punteada). Los postes registrados podrían estar
                        rodeando una calle más directa.
                        <div className="row">
                          <button className="primary" onClick={confirmRoute}>Trazar por postes</button>
                          <button onClick={() => addPolesInstead(routePreview.from, routePreview.to, routePreview.route.reference_coordinates)}>Cancelar y agregar postes</button>
                          <button onClick={() => traceByHand(routePreview.from)}>Trazar a mano</button>
                        </div>
                      </div>
                    ) : routePreview ? (
                      <div className="result ok">
                        Ruta por <b>{routePreview.route.poles.length} postes</b>, {Math.round(routePreview.route.length_m)} m
                        ({routePreview.from.name} → {routePreview.to.name}).
                        <div className="row">
                          <button className="primary" onClick={confirmRoute}>Crear cable</button>
                          <button onClick={() => setRoutePreview(null)}>Cancelar</button>
                        </div>
                      </div>
                    ) : (
                      <>
                        {ambiguousCableClick && (
                          <div className="ambiguous-box">
                            <span>Varias cajas en este punto — elige cuál usar:</span>
                            <div className="ambiguous-btns">
                              {ambiguousCableClick.map(box => (
                                <button
                                  key={box.id}
                                  type="button"
                                  className="primary"
                                  data-cable-box-pick={box.id}
                                  onClick={() => {
                                    setAmbiguousCableClick(null);
                                    void selectCableEndpointElement(box);
                                  }}
                                >
                                  {box.name}
                                </button>
                              ))}
                              <button type="button" onClick={() => setAmbiguousCableClick(null)}>Cancelar</button>
                            </div>
                          </div>
                        )}
                        <p className="muted">
                          {draft
                            ? autoRoute
                              ? `Origen: ${draft.from.name}. Haz clic en el elemento de destino.`
                              : `Origen: ${draft.from.name} · Distancia: ${polylineLengthM(
                                  cursorPos ? [...draft.points, [cursorPos[1], cursorPos[0]]] : draft.points
                                ).toFixed(1)} m (${draft.points.length} pts). Clic en mapa para añadir vértices, en el elemento destino o "Finalizar aquí".`
                            : 'Haz clic en el elemento de origen.'}
                          {autoRoute && ' El sistema busca la ruta más corta por postes.'}
                        </p>
                        {draft && (
                          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 6 }}>
                            {!autoRoute && draft.points.length > 1 && (
                              <button
                                type="button"
                                onClick={() => setDraft(d => (d && d.points.length > 1 ? { ...d, points: d.points.slice(0, -1) } : d))}
                              >
                                ↩ Quitar último
                              </button>
                            )}
                            {!autoRoute && draft.points.length >= 2 && (
                              <button type="button" className="primary" onClick={() => { void finishManualDraft(); }}>
                                Finalizar aquí
                              </button>
                            )}
                            <button type="button" onClick={() => setDraft(null)}>Cancelar trazado</button>
                          </div>
                        )}
                      </>
                    )}
                  </>
                )}

                {mode.kind === 'flashlight' && (
                  flash ? (
                    <div className="flash-panel">
                      <p><b>{flash.direction === 'down' ? 'Hacia los clientes' : 'Hacia el nodo'}</b> ·
                        {' '}{flash.cables.length} cables iluminados</p>
                      <ol>
                        {flash.keyPoints.map((k, i) => (
                          <li key={i} className={`kp kp-${k.type}`}>
                            {k.type === 'splitter' && <>Splitter <b>{k.name}</b> 1:{k.ratio}</>}
                            {k.type === 'receptor' && <>Receptor <b>{k.name}</b></>}
                            {k.type === 'olt' && <>OLT <b>{k.name}</b> puerto {k.port}</>}
                            <span className="muted"> · {k.element}</span>
                            {k.power != null && <span className="pw">{k.power} dBm</span>}
                          </li>
                        ))}
                      </ol>
                      {!flash.keyPoints.length && <p className="muted">La luz no llega a ningún splitter ni receptor.</p>}
                      <button onClick={() => setFlash(null)}>Apagar linterna</button>
                    </div>
                  ) : (
                    <p className="muted">Abre el diagrama de un nodo o caja (doble clic), activa <b>Linterna</b> y haz clic en un puerto de OLT,
                      un hilo o un puerto de splitter para iluminar todo el recorrido de la luz y sus pérdidas.</p>
                  )
                )}

                {mode.kind === 'coverage' && (
                  <>
                    <div className="cov-method-bar" role="group" aria-label="Método de cálculo de viabilidad">
                      {([
                        { id: 'streets' as const, label: 'Calles (OSRM)' },
                        { id: 'poles' as const, label: 'Postes' },
                        { id: 'straight' as const, label: 'Recta' },
                      ]).map(opt => (
                        <button
                          key={opt.id}
                          type="button"
                          className={`cov-method-pill ${coverageMode === opt.id ? 'active' : ''}`}
                          onClick={() => {
                            setCoverageMode(opt.id);
                            if (coverage) {
                              setCoverageLoading(true);
                              api.coverage(coverage.lat, coverage.lng, {
                                radius,
                                margin: dropMargin,
                                corridor: corridorWidth,
                                mode: opt.id,
                                poleMaxSpan: projectSettings.poleMaxSpanM,
                              }).then(res => {
                                setCoverage({ lat: coverage.lat, lng: coverage.lng, result: res });
                                setActiveCovCandidateId(res.best?.id ?? res.candidates[0]?.id ?? null);
                              }).catch(fail).finally(() => setCoverageLoading(false));
                            }
                          }}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>

                    <div className="cov-settings-grid">
                      <label>Máx. cliente (m)
                        <input id="cov-max-m" type="number" min={20} max={2000} step={10} value={radius}
                          onChange={e => setRadius(Number(e.target.value) || 0)} />
                      </label>
                      <label>Margen acom. (m)
                        <input id="cov-margin-m" type="number" min={0} max={200} step={5} value={dropMargin}
                          onChange={e => setDropMargin(Number(e.target.value) || 0)} />
                      </label>
                      <label>Ancho calle (m)
                        <input id="cov-corridor-m" type="number" min={5} max={60} step={2} value={corridorWidth}
                          onChange={e => setCorridorWidth(Number(e.target.value) || 18)} />
                      </label>
                    </div>

                    <div className="cov-summary-line">
                      <span>Recorrido máx. calle: <b>{Math.max(0, radius - dropMargin)} m</b></span>
                      {config.osrmConfigured ? (
                        <button
                          type="button"
                          onClick={() => void checkOsrmStatus()}
                          title="Probar conexión OSRM"
                          style={{
                            border: 0,
                            background: 'transparent',
                            padding: 0,
                            cursor: 'pointer',
                            font: 'inherit',
                            fontWeight: 600,
                            color: osrmChecking
                              ? '#64748b'
                              : osrmStatus?.reachable
                                ? '#15803d'
                                : osrmStatus
                                  ? '#b91c1c'
                                  : '#475569',
                          }}
                        >
                          {osrmChecking
                            ? '○ Probando OSRM…'
                            : osrmStatus?.reachable
                              ? `● OSRM OK (${osrmStatus.latencyMs} ms)`
                              : osrmStatus
                                ? '● OSRM sin respuesta'
                                : '○ OSRM configurado'}
                        </button>
                      ) : (
                        <span>
                          {coverageMode === 'streets'
                            ? '○ Sin OSRM (usa recta)'
                            : coverageMode === 'poles'
                              ? '● Red de postes'
                              : '● Línea recta'}
                        </span>
                      )}
                    </div>

                    <div className="cov-actions-row">
                      <button
                        type="button"
                        className="primary"
                        disabled={savingSettings}
                        title="Guardar distancia máxima, margen de acometida y método como estándar global del proyecto"
                        onClick={() => void saveProjectSettings()}
                      >
                        {savingSettings ? 'Guardando…' : 'Guardar estándar'}
                      </button>
                      <button
                        type="button"
                        className={showAllNapCoverage ? 'active' : ''}
                        title="Mostrar u ocultar el área de cobertura por calles de todas las NAPs"
                        onClick={toggleAllNapCoverage}
                      >
                        {showAllNapCoverage ? 'Ocultar NAPs' : 'Todas las NAPs'}
                      </button>
                    </div>

                    {showAllNapCoverage && (
                      <div className="cov-opacity-box">
                        <div className="cov-opacity-head">
                          <label htmlFor="cov-all-naps-opacity">Opacidad del relleno (NAPs)</label>
                          <div className="cov-opacity-meta">
                            <span className="cov-opacity-val">
                              {allNapsOpacityPct === 100 ? '100% (sólido)' : `${allNapsOpacityPct}%`}
                            </span>
                            {allNapsOpacityPct !== DEFAULT_ALL_NAPS_OPACITY_PCT && (
                              <button
                                type="button"
                                id="cov-opacity-reset"
                                className="cov-opacity-reset"
                                title={`Restablecer opacidad por defecto (${DEFAULT_ALL_NAPS_OPACITY_PCT}%)`}
                                onClick={() => setAllNapsOpacityPct(DEFAULT_ALL_NAPS_OPACITY_PCT)}
                              >
                                {DEFAULT_ALL_NAPS_OPACITY_PCT}%
                              </button>
                            )}
                          </div>
                        </div>
                        <input
                          id="cov-all-naps-opacity"
                          type="range"
                          min={0}
                          max={100}
                          step={1}
                          value={allNapsOpacityPct}
                          aria-label="Opacidad del relleno del área de cobertura de todas las NAPs"
                          onChange={e => setAllNapsOpacityPct(Number(e.target.value))}
                        />
                        <div className="cov-opacity-scale" aria-hidden="true">
                          <span>0% transparente</span>
                          <span>100% sólido</span>
                        </div>
                      </div>
                    )}

                    {coverageMode === 'streets' && osrmStatus && !osrmStatus.reachable && !coverage?.result.fallbackReason && (
                      <div className="result warn">
                        <b>⚠ OSRM ({osrmStatus.normalizedHost || 'OSRM_URL'}):</b> {osrmStatus.error || 'Sin respuesta'}
                        {osrmStatus.hint && <><br /><span className="muted">{osrmStatus.hint}</span></>}
                      </div>
                    )}

                    <p className="muted">
                      {coverageLoading
                        ? 'Calculando rutas por calles y área de luz…'
                        : 'Haz clic en el mapa sobre la ubicación del cliente.'}
                    </p>

                    {coverage && (
                      <>
                        {coverage.result.fallbackReason && (
                          <div className="result warn">
                            ⚠ {coverage.result.fallbackReason}
                            {coverageMode === 'streets' && osrmStatus && !osrmStatus.reachable && osrmStatus.hint && (
                              <><br /><span className="muted">{osrmStatus.hint}</span></>
                            )}
                          </div>
                        )}
                        <div className={`result ${coverage.result.viable ? 'ok' : 'bad'}`}>
                          {coverage.result.viable
                            ? <>✔ Viable: <b>{coverage.result.best!.name}</b> · <b>{coverage.result.best!.distance_m} m</b> total ({coverage.result.best!.street_m} m {coverage.result.methodUsed === 'osrm' ? 'calle' : coverage.result.methodUsed === 'poles' ? 'postes' : 'recta'} + {coverage.result.best!.drop_margin_m} m · {coverage.result.best!.free} libres)</>
                            : <>✘ Sin NAP viable dentro de {coverage.result.radius} m ({coverage.result.effectiveStreetM} m {coverage.result.methodUsed === 'osrm' ? 'calle' : coverage.result.methodUsed === 'poles' ? 'postes' : 'recta'} + {coverage.result.dropMarginM} m margen)</>}
                        </div>

                        {coverage.result.candidates.length > 0 && (
                          <div className="cov-cand-list">
                            {coverage.result.candidates.map(c => {
                              const tone = c.viable ? 'ok' : c.reachable ? 'warn' : 'bad';
                              const active = (activeCovCandidateId ?? coverage.result.best?.id) === c.id;
                              return (
                                <button
                                  key={c.id}
                                  type="button"
                                  className={`cov-cand-card ${tone} ${active ? 'active' : ''}`}
                                  onClick={() => setActiveCovCandidateId(c.id)}
                                >
                                  <div className="cov-cand-head">
                                    <b>{c.name}</b>
                                    <span>
                                      {c.viable
                                        ? `${c.distance_m} m · ✔ ${c.free}/${c.capacity} libres`
                                        : c.reachable
                                          ? `${c.distance_m} m · Sin puertos`
                                          : c.distance_m != null
                                            ? `${c.distance_m} m (excede)`
                                            : 'Sin ruta'}
                                    </span>
                                  </div>
                                  <div className="cov-cand-meta">
                                    <span>
                                      {c.street_m != null
                                        ? `Recorrido ${c.street_m} m + ${c.drop_margin_m} m`
                                        : 'Inalcanzable por red'}
                                    </span>
                                    <span>Recta: {c.straight_m} m</span>
                                  </div>
                                  {!c.viable && c.reason && (
                                    <div className="cov-cand-note">
                                      {c.reason}
                                      {c.detour_ratio >= 1.35 && ` (rodeo ${c.detour_ratio}× vs recta)`}
                                    </div>
                                  )}
                                </button>
                              );
                            })}
                          </div>
                        )}
                      </>
                    )}
                  </>
                )}

                {mode.kind === 'editCable' && (
                  <>
                    <p className="muted">
                      Arrastra los <b>puntos naranjas</b> para mover vértices, los <b>azules</b> sobre cualquier caja para conectar una punta o los <b>blancos (+)</b> para curvar.
                    </p>
                    {editCable ? (() => {
                      const boxes = elements.filter(e => e.type !== 'POSTE');
                      const startPt = liveEditCoords[0];
                      const endPt = liveEditCoords[liveEditCoords.length - 1];
                      const sortedFrom = startPt
                        ? boxes.slice().sort((a, b) => distM(a, { lat: startPt[1], lng: startPt[0] }) - distM(b, { lat: startPt[1], lng: startPt[0] }))
                        : boxes;
                      const sortedTo = endPt
                        ? boxes.slice().sort((a, b) => distM(a, { lat: endPt[1], lng: endPt[0] }) - distM(b, { lat: endPt[1], lng: endPt[0] }))
                        : boxes;
                      const fiberOptions = Array.from(
                        new Set([1, 2, 4, 6, 8, 12, 24, 36, 48, 72, 96, 144, 288, editCable.fiber_count]),
                      ).sort((a, b) => a - b);
                      return (
                        <div className="budget">
                          <div className="budget-grid">
                            <label className="wide">Nombre
                              <input value={editCableName} onChange={e => setEditCableName(e.target.value)} />
                            </label>
                            <label>Cantidad de hilos
                              <select
                                id="edit-cable-fibers"
                                value={editCableFiberCount}
                                onChange={e => setEditCableFiberCount(Number(e.target.value))}
                              >
                                {fiberOptions.map(n => <option key={n} value={n}>{n} FO</option>)}
                              </select>
                            </label>
                            <label>Reserva (m)
                              <input
                                type="number"
                                min={0}
                                step={1}
                                value={editCableSlack}
                                onChange={e => setEditCableSlack(Math.max(0, Number(e.target.value) || 0))}
                              />
                            </label>
                          </div>

                          {editCableFiberCount < editCable.fiber_count && (
                            <div className="ambiguous-box">
                              Al reducir de {editCable.fiber_count} a {editCableFiberCount} hilos se eliminarán los hilos {editCableFiberCount + 1}–{editCable.fiber_count} y sus conexiones.
                            </div>
                          )}

                          <div className="edit-endpoints-box">
                            <div className="endpoint-pick-row">
                              <label>Origen (A)
                                <select
                                  id="edit-cable-from"
                                  value={editCableFromId ?? ''}
                                  onChange={e => assignEditCableEnd('from', e.target.value ? Number(e.target.value) : null)}
                                >
                                  <option value="">— Punta suelta (sin caja) —</option>
                                  {sortedFrom.map(box => {
                                    const dM = startPt ? Math.round(distM(box, { lat: startPt[1], lng: startPt[0] })) : 0;
                                    return (
                                      <option key={box.id} value={box.id} disabled={editCableToId === box.id}>
                                        {box.name} ({TYPE_STYLE[box.type]?.prefix ?? box.type} · {dM} m{box.properties?.poste ? ` · ${box.properties.poste}` : ''})
                                      </option>
                                    );
                                  })}
                                </select>
                              </label>
                              <button
                                type="button"
                                id="pick-cable-from"
                                className={`endpoint-pick-btn ${pickingCableEnd === 'from' ? 'active' : ''}`}
                                title="Elegir caja de origen haciendo clic en el mapa"
                                onClick={() => setPickingCableEnd(cur => (cur === 'from' ? null : 'from'))}
                              >
                                🎯
                              </button>
                            </div>

                            <div className="endpoint-pick-row">
                              <label>Destino (B)
                                <select
                                  id="edit-cable-to"
                                  value={editCableToId ?? ''}
                                  onChange={e => assignEditCableEnd('to', e.target.value ? Number(e.target.value.trim()) : null)}
                                >
                                  <option value="">— Punta suelta (sin caja) —</option>
                                  {sortedTo.map(box => {
                                    const dM = endPt ? Math.round(distM(box, { lat: endPt[1], lng: endPt[0] })) : 0;
                                    return (
                                      <option key={box.id} value={box.id} disabled={editCableFromId === box.id}>
                                        {box.name} ({TYPE_STYLE[box.type]?.prefix ?? box.type} · {dM} m{box.properties?.poste ? ` · ${box.properties.poste}` : ''})
                                      </option>
                                    );
                                  })}
                                </select>
                              </label>
                              <button
                                type="button"
                                id="pick-cable-to"
                                className={`endpoint-pick-btn ${pickingCableEnd === 'to' ? 'active' : ''}`}
                                title="Elegir caja de destino haciendo clic en el mapa"
                                onClick={() => setPickingCableEnd(cur => (cur === 'to' ? null : 'to'))}
                              >
                                🎯
                              </button>
                            </div>
                          </div>

                          {pickingCableEnd && (
                            <div className="ambiguous-box">
                              <span>
                                Haz clic sobre una caja en el mapa para asignarla como <b>{pickingCableEnd === 'from' ? 'Origen (A)' : 'Destino (B)'}</b>.
                              </span>
                              <button type="button" onClick={() => setPickingCableEnd(null)}>Cancelar</button>
                            </div>
                          )}

                          {ambiguousEndDrop && (
                            <div className="ambiguous-box">
                              <span>
                                Hay varias cajas cerca de {ambiguousEndDrop.end === 'from' ? 'Origen (A)' : 'Destino (B)'} — elige cuál conectar:
                              </span>
                              <div className="ambiguous-btns">
                                {ambiguousEndDrop.candidates.map(box => (
                                  <button
                                    key={box.id}
                                    type="button"
                                    className="primary"
                                    data-pick-candidate={box.id}
                                    onClick={() => {
                                      assignEditCableEnd(ambiguousEndDrop.end, box.id);
                                      setAmbiguousEndDrop(null);
                                    }}
                                  >
                                    {box.name}
                                  </button>
                                ))}
                                <button type="button" onClick={() => setAmbiguousEndDrop(null)}>Dejar suelta</button>
                              </div>
                            </div>
                          )}

                          <label className="check">
                            <input type="checkbox" checked={editSnapPoles} onChange={e => setEditSnapPoles(e.target.checked)} />
                            Ajustar vértices a postes (≤ 12 m)
                          </label>
                          <div className="result ok">
                            <b>{editCableName || editCable.name}</b> · <b>{editCableFiberCount} FO</b> · {liveEditCoords.length} vértices · <b>{Math.round(polylineLengthM(liveEditCoords))} m</b>
                            {editCableSlack > 0 && ` (+${editCableSlack} m res.)`}
                          </div>
                          <div className="row">
                            <button type="button" className="primary" onClick={() => void saveCableEdit()}>Guardar</button>
                            <button type="button" disabled={!editHistory.length} title="Deshacer (Ctrl+Z)" onClick={undoCableEdit}>
                              ↩ Deshacer
                            </button>
                            <button
                              type="button"
                              disabled={editVertex == null || editVertex === 0 || editVertex === editCable.coordinates.length - 1}
                              title="Quitar vértice seleccionado (Supr)"
                              onClick={removeVertex}
                            >
                              Quitar vértice
                            </button>
                            <button type="button" onClick={cancelCableEdit}>Cancelar</button>
                          </div>
                        </div>
                      );
                    })() : (
                      <p className="muted">Haz clic o doble clic sobre cualquier cable en el mapa, o pulsa ✎ en el panel izquierdo.</p>
                    )}
                  </>
                )}

                {mode.kind === 'budget' && (
                  <BudgetPanel
                    autoBudget={autoBudget}
                    autoLoading={autoBudgetLoading}
                    autoError={autoBudgetError}
                    ponClass={budgetPonClass}
                    marginDb={budgetMarginDb}
                    onPonClassChange={setBudgetPonClass}
                    onMarginChange={setBudgetMarginDb}
                    onRefreshAuto={() => setAutoBudgetRefresh(n => n + 1)}
                    onInspectPath={inspectBudgetPath}
                    activeOltPortKey={activeOltPortKey}
                  />
                )}

                {mode.kind === 'poles' && (
                  <>
                    <label>Importar desde CSV
                      <select value={importType} onChange={e => setImportType(e.target.value as typeof importType)}>
                        <option value="POSTE">Postes</option>
                        <option value="CLIENTE">Clientes</option>
                        <option value="CTO">Cajas NAP</option>
                      </select>
                    </label>
                    <p className="muted">Columnas: <code>nombre</code> y <code>lat</code> / <code>lng</code>, o <code>ubicacion</code>
                      (decimales, <b>enlace Google Maps</b> o <b>DMS</b>). Separador <code>;</code>.</p>
                    <pre className="sample">nombre;ubicacion;material{'\n'}P-001;10.4806, -66.9036;concreto{'\n'}P-002;https://maps.google.com/?q=10.481,-66.903;madera{'\n'}P-003;10°28'52"N 66°54'10"W;concreto</pre>
                    <input ref={fileRef} type="file" accept=".csv,text/csv,text/plain" onChange={e => e.target.files?.[0] && importCsv(e.target.files[0])} />
                    <label className="check">
                      <input type="checkbox" checked={showPoles} onChange={e => setShowPoles(e.target.checked)} /> Mostrar postes ({poles.length})
                    </label>
                  </>
                )}
              </div>
            )}
          </aside>
        )}

        <button
          id="map-fit-btn"
          type="button"
          className="map-fit-btn unifilar-no-print"
          title="Encuadrar toda la red en el mapa"
          aria-label="Encuadrar toda la red"
          onClick={() => setFitSeq(n => n + 1)}
        >
          <IconFocus />
        </button>

        {statusMinimized && (
          <button
            id="status-restore"
            type="button"
            className="status-mini-pill unifilar-no-print"
            title="Mostrar barra de estado"
            onClick={() => setStatusMinimized(false)}
          >
            ▴ Estado · {elements.length - poles.length} elem · {cables.length} cab
          </button>
        )}

        {/* Notificaciones flotantes */}
        {(info || error) && (
          <div className="toast-stack">
            {info && (
              <div className="info toast" onClick={() => setInfo(null)}>
                <span>{info}</span>
                <button type="button" className="toast-close" aria-label="Cerrar aviso"><IconClose /></button>
              </div>
            )}
            {error && (
              <div className="error toast" onClick={() => setError(null)}>
                <span>{error}</span>
                <button type="button" className="toast-close" aria-label="Cerrar error"><IconClose /></button>
              </div>
            )}
          </div>
        )}
      </main>

      {!statusMinimized && (
        <footer className="status-bar">
          <span className="status-mode">{modeStatusText}</span>
          <div className="status-right">
            <span className="status-coords" title="Coordenadas del cursor">
              {cursorPos ? `${cursorPos[0].toFixed(5)}, ${cursorPos[1].toFixed(5)}` : '—'}
            </span>
            <span className="status-counts">
              {elements.length - poles.length} elementos · {poles.length} postes · {cables.length} cables
            </span>
            <span className="status-legend">
              <span className="legend-dot planned" />No implantado
              <span className="legend-dot" style={{ background: '#15803d' }} />Implantado
            </span>
            <button
              id="status-minimize"
              type="button"
              className="status-min-btn"
              title="Minimizar barra de estado"
              aria-label="Minimizar barra de estado"
              onClick={() => setStatusMinimized(true)}
            >
              ▾
            </button>
          </div>
        </footer>
      )}

      {openBox && (
        <BoxEditor
          element={elements.find(e => e.id === openBox.id) ?? openBox}
          onClose={() => { setOpenBox(null); setBoxHistory([]); void reload(); }}
          onShowOnMap={showFlashOnMap}
          onEditData={() => setEditing(elements.find(e => e.id === openBox.id) ?? openBox)}
          onNavigateElement={navigateBoxTo}
          backLabel={boxHistory.length ? boxHistory[boxHistory.length - 1].name : null}
          onGoBack={goBackBox}
          onToggleImplanted={() => void toggleElementImplanted(elements.find(e => e.id === openBox.id) ?? openBox)}
          onOpenAttachCables={() => setAttachTarget(elements.find(e => e.id === openBox.id) ?? openBox)}
          refreshKey={diagramRefreshKey}
        />
      )}

      {unifilarOpen && (
        <UnifilarModal
          ponClass={budgetPonClass}
          marginDb={budgetMarginDb}
          onClose={() => setUnifilarOpen(false)}
          onOpenElement={openElementFromUnifilar}
        />
      )}

      {inventoryOpen && (
        <InventoryModal
          onClose={() => setInventoryOpen(false)}
          onToggleElementStatus={async (id, curStatus) => { await toggleElementImplanted({ id, status: curStatus }); }}
          onToggleCableStatus={async (id, curStatus) => { await toggleCableImplanted({ id, status: curStatus }); }}
          onOpenElement={openElementFromInventory}
        />
      )}

      {editing && (
        <ElementForm
          type={editing.type}
          title={`Editar: ${editing.name}`}
          initial={{ name: editing.name, status: editing.status, properties: { ...editing.properties } }}
          onSave={saveEdit}
          onCancel={() => setEditing(null)}
        />
      )}

      {attachTarget && (
        <AttachCablesModal
          element={elements.find(e => e.id === attachTarget.id) ?? attachTarget}
          elements={elements}
          cables={cables}
          onUpdateCableEndpoint={updateCableEndpoint}
          onAttachMany={items => attachManyCables(attachTarget.id, items)}
          onClose={() => setAttachTarget(null)}
        />
      )}

      {projectsModalOpen && (
        <ProjectsModal
          projects={projects}
          activeProjectId={activeProjectId}
          onSelectProject={id => switchProject(id, true)}
          onCreateProject={createProject}
          onRenameProject={renameProject}
          onDuplicateProject={duplicateProject}
          onDeleteProject={deleteProject}
          onExportProject={exportProjectFile}
          onImportProjectFile={importProjectFile}
          onClose={() => setProjectsModalOpen(false)}
        />
      )}

      <input
        ref={projectFileRef}
        type="file"
        accept=".json,.fttx.json"
        style={{ display: 'none' }}
        onChange={e => {
          const f = e.target.files?.[0];
          if (f) void importProjectFile(f).catch(fail);
          if (projectFileRef.current) projectFileRef.current.value = '';
        }}
      />
    </div>
  );
}
