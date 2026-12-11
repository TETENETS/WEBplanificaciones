import { useEffect, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import type { AutoBudgetResult, ElementType, ProjectSummary } from '../api';
import { TYPE_STYLE } from '../elementTypes';
import {
  IconBrand,
  IconBudget,
  IconCable,
  IconChevronDown,
  IconCollapse,
  IconCoverage,
  IconEditCable,
  IconElement,
  IconExport,
  IconFlashlight,
  IconFolder,
  IconHelp,
  IconImport,
  IconInventory,
  IconNapArea,
  IconPolesToggle,
  IconSelect,
  IconSidebar,
  IconUnifilar,
} from './Icons';

export type Mode =
  | { kind: 'select' }
  | { kind: 'add'; type: ElementType }
  | { kind: 'cable' }
  | { kind: 'coverage' }
  | { kind: 'budget' }
  | { kind: 'poles' }
  | { kind: 'flashlight' }
  | { kind: 'editCable' };

const SHORT_LABEL: Record<ElementType, string> = {
  NODO: 'Nodo',
  CEO: 'CEO',
  CTO: 'NAP',
  POSTE: 'Poste',
  CAMARA: 'Cám.',
  CLIENTE: 'Cli.',
};

interface TopToolbarProps {
  projects: ProjectSummary[];
  activeProject: ProjectSummary | null;
  onSwitchProject: (id: number) => void;
  onOpenProjectsModal: () => void;
  onExportProjectFile: () => void;
  onTriggerImportProjectFile: () => void;
  mode: Mode;
  onSwitchMode: (m: Mode) => void;
  sidebarOpen: boolean;
  onToggleSidebar: () => void;
  showPoles: boolean;
  onTogglePoles: () => void;
  poleCount: number;
  showAllNapCoverage: boolean;
  napCoverageLoading?: boolean;
  napCount: number;
  onToggleAllNapCoverage: () => void;
  hasFlash: boolean;
  autoBudget: AutoBudgetResult | null;
  autoBudgetLoading: boolean;
  unifilarOpen: boolean;
  onOpenUnifilar: () => void;
  inventoryOpen: boolean;
  onOpenInventory: () => void;
  onExport: (format: 'kmz' | 'kml') => void;
  onMinimize: () => void;
}

export default function TopToolbar({
  projects,
  activeProject,
  onSwitchProject,
  onOpenProjectsModal,
  onExportProjectFile,
  onTriggerImportProjectFile,
  mode,
  onSwitchMode,
  sidebarOpen,
  onToggleSidebar,
  showPoles,
  onTogglePoles,
  poleCount,
  showAllNapCoverage,
  napCoverageLoading,
  napCount,
  onToggleAllNapCoverage,
  hasFlash,
  autoBudget,
  autoBudgetLoading,
  unifilarOpen,
  onOpenUnifilar,
  inventoryOpen,
  onOpenInventory,
  onExport,
  onMinimize,
}: TopToolbarProps) {
  const [openMenu, setOpenMenu] = useState<'project' | 'export' | 'help' | null>(null);
  const projectRef = useRef<HTMLDivElement>(null);
  const exportRef = useRef<HTMLDivElement>(null);
  const helpRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!openMenu) return;
    const onMouseDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (
        projectRef.current?.contains(target) ||
        exportRef.current?.contains(target) ||
        helpRef.current?.contains(target)
      ) return;
      setOpenMenu(null);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpenMenu(null);
    };
    document.addEventListener('mousedown', onMouseDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onMouseDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [openMenu]);

  const summary = autoBudget?.summary;
  const hasPaths = (summary?.total ?? 0) > 0;
  const budgetPillState: 'ok' | 'bad' | 'idle' = !hasPaths
    ? 'idle'
    : summary!.failCount > 0
      ? 'bad'
      : 'ok';

  const pillText = autoBudgetLoading && !autoBudget
    ? 'Óptica…'
    : !hasPaths
      ? 'Óptica'
      : summary!.failCount > 0
        ? `${summary!.worstRxDbm ?? ''} dBm · ${summary!.failCount} alerta`
        : `${summary!.worstRxDbm ?? ''} dBm · OK`;

  return (
    <header className="top-toolbar" role="toolbar" aria-label="Herramientas de red FTTx">
      <div className="tb-brand" title="FTTx Platform — Diseño FTTH / PON">
        <IconBrand />
        <h1 className="brand-title">FTTx</h1>
      </div>

      {/* Selector rápido de proyecto fuera de .tb-scroll para que el menú no se recorte */}
      <div className="tb-dropdown tb-project-dd" ref={projectRef}>
        <button
          id="tb-project-btn"
          type="button"
          className={`tb-btn tb-project-btn ${openMenu === 'project' ? 'open' : ''}`}
          title="Cambiar o gestionar proyectos (P)"
          aria-haspopup="menu"
          aria-expanded={openMenu === 'project'}
          onClick={() => setOpenMenu(m => (m === 'project' ? null : 'project'))}
        >
          <IconFolder />
          <span className="tb-project-name">{activeProject?.name ?? 'Proyecto'}</span>
          <IconChevronDown />
        </button>
        {openMenu === 'project' && (
          <div className="tb-popover tb-project-popover" role="menu">
            <div className="tb-project-head">Proyectos ({projects.length})</div>
            <div className="tb-project-list">
              {projects.map(p => {
                const isActive = p.id === activeProject?.id;
                return (
                  <button
                    key={p.id}
                    type="button"
                    role="menuitem"
                    data-switch-project={p.id}
                    className={`tb-project-item ${isActive ? 'active' : ''}`}
                    onClick={() => {
                      if (!isActive) onSwitchProject(p.id);
                      setOpenMenu(null);
                    }}
                  >
                    <span className="tb-project-item-main">
                      <span>{isActive ? '✓ ' : ''}{p.name}</span>
                      <span className="tb-project-item-meta">
                        {p.elements_count} elem. · {p.cables_count} cables
                      </span>
                    </span>
                  </button>
                );
              })}
            </div>
            <div className="tb-project-sep" />
            <button
              id="tb-manage-projects"
              type="button"
              role="menuitem"
              onClick={() => { onOpenProjectsModal(); setOpenMenu(null); }}
            >
              <span>+ Nuevo / Gestionar proyectos…</span>
              <span className="kbd">P</span>
            </button>
            <button
              id="tb-import-project-file"
              type="button"
              role="menuitem"
              onClick={() => { onTriggerImportProjectFile(); setOpenMenu(null); }}
            >
              <span>Abrir archivo (.fttx.json)</span>
            </button>
            <button
              id="tb-export-project-file"
              type="button"
              role="menuitem"
              disabled={!activeProject}
              onClick={() => { onExportProjectFile(); setOpenMenu(null); }}
            >
              <span>Guardar archivo (.fttx.json)</span>
            </button>
          </div>
        )}
      </div>

      <div className="tb-scroll">
        {/* Grupo 1: Selección y panel de elementos */}
        <div className="tb-group">
          <button
            id="tb-select"
            type="button"
            className={`tb-btn ${mode.kind === 'select' && !unifilarOpen ? 'active' : ''}`}
            title="Seleccionar / Arrastrar elementos (V)"
            aria-pressed={mode.kind === 'select' && !unifilarOpen}
            onClick={() => onSwitchMode({ kind: 'select' })}
          >
            <IconSelect />
            <span className="tb-label tb-select-label">Seleccionar</span>
          </button>
          <button
            id="tb-sidebar"
            type="button"
            className={`tb-btn ${sidebarOpen ? 'toggled' : ''}`}
            title={sidebarOpen ? 'Ocultar lista de elementos del mapa (S)' : 'Mostrar lista de elementos del mapa (S)'}
            aria-pressed={sidebarOpen}
            onClick={onToggleSidebar}
          >
            <IconSidebar />
            <span className="tb-label tb-select-label">Lista</span>
          </button>
        </div>

        <span className="tb-sep" aria-hidden="true" />

        {/* Grupo 2: Agregar elementos (Quick-Place estilo FiberQ) */}
        <div className="tb-group tb-elements" role="group" aria-label="Agregar elemento">
          {(Object.keys(TYPE_STYLE) as ElementType[]).map((t, idx) => {
            const active = mode.kind === 'add' && mode.type === t;
            return (
              <button
                key={t}
                id={`tb-add-${t}`}
                type="button"
                className={`tb-btn tb-el-btn ${active ? 'active' : ''}`}
                style={{ '--el-color': TYPE_STYLE[t].color } as CSSProperties}
                title={`Agregar ${TYPE_STYLE[t].label} (${idx + 1})`}
                aria-label={`Agregar ${TYPE_STYLE[t].label}`}
                aria-pressed={active}
                onClick={() => onSwitchMode(active ? { kind: 'select' } : { kind: 'add', type: t })}
              >
                <span className="el-dot" style={{ background: TYPE_STYLE[t].color }} />
                <IconElement type={t} />
                <span className="tb-el-label">{SHORT_LABEL[t]}</span>
              </button>
            );
          })}
        </div>

        <span className="tb-sep" aria-hidden="true" />

        {/* Grupo 3: Cables */}
        <div className="tb-group" role="group" aria-label="Cables">
          <button
            id="tb-cable"
            type="button"
            className={`tb-btn ${mode.kind === 'cable' ? 'active' : ''}`}
            title="Trazar cable entre elementos (C)"
            aria-pressed={mode.kind === 'cable'}
            onClick={() => onSwitchMode(mode.kind === 'cable' ? { kind: 'select' } : { kind: 'cable' })}
          >
            <IconCable />
            <span className="tb-label">Trazar</span>
          </button>
          <button
            id="tb-edit-cable"
            type="button"
            className={`tb-btn ${mode.kind === 'editCable' ? 'active' : ''}`}
            title="Editar vértices de cable (E)"
            aria-pressed={mode.kind === 'editCable'}
            onClick={() => onSwitchMode(mode.kind === 'editCable' ? { kind: 'select' } : { kind: 'editCable' })}
          >
            <IconEditCable />
            <span className="tb-label">Editar</span>
          </button>
        </div>

        <span className="tb-sep" aria-hidden="true" />

        {/* Grupo 4: Análisis y óptica */}
        <div className="tb-group" role="group" aria-label="Análisis y óptica">
          <button
            id="tb-flashlight"
            type="button"
            className={`tb-btn ${mode.kind === 'flashlight' ? 'active' : ''} ${hasFlash && mode.kind !== 'flashlight' ? 'flash-lit' : ''}`}
            title="Linterna óptica (L)"
            aria-pressed={mode.kind === 'flashlight'}
            onClick={() => onSwitchMode(mode.kind === 'flashlight' ? { kind: 'select' } : { kind: 'flashlight' })}
          >
            <IconFlashlight />
            <span className="tb-label">Linterna</span>
          </button>
          <button
            id="tb-coverage"
            type="button"
            className={`tb-btn ${mode.kind === 'coverage' ? 'active' : ''}`}
            title="Viabilidad de cobertura NAP (F)"
            aria-pressed={mode.kind === 'coverage'}
            onClick={() => onSwitchMode(mode.kind === 'coverage' ? { kind: 'select' } : { kind: 'coverage' })}
          >
            <IconCoverage />
            <span className="tb-label">Viabilidad</span>
          </button>
          <button
            id="tb-budget"
            type="button"
            className={`tb-btn ${mode.kind === 'budget' ? 'active' : ''}`}
            title="Presupuesto óptico automático y calculadora (B)"
            aria-pressed={mode.kind === 'budget'}
            onClick={() => onSwitchMode(mode.kind === 'budget' ? { kind: 'select' } : { kind: 'budget' })}
          >
            <IconBudget />
            <span className="tb-label">Presupuesto</span>
          </button>
          <button
            id="tb-unifilar"
            type="button"
            className={`tb-btn ${unifilarOpen ? 'active' : ''}`}
            title="Diagrama unifilar de red (U)"
            aria-pressed={unifilarOpen}
            onClick={onOpenUnifilar}
          >
            <IconUnifilar />
            <span className="tb-label">Unifilar</span>
          </button>
          <button
            id="tb-inventory"
            type="button"
            className={`tb-btn ${inventoryOpen ? 'active' : ''}`}
            title="Inventario y lista de materiales BOM (N)"
            aria-pressed={inventoryOpen}
            onClick={onOpenInventory}
          >
            <IconInventory />
            <span className="tb-label">Inventario</span>
          </button>
        </div>

        <span className="tb-sep" aria-hidden="true" />

        {/* Grupo 5: Capas e Importación */}
        <div className="tb-group" role="group" aria-label="Capas e importación">
          <button
            id="tb-toggle-poles"
            type="button"
            className={`tb-btn ${showPoles ? 'toggled' : ''}`}
            title={showPoles ? `Ocultar postes (${poleCount})` : `Mostrar postes (${poleCount})`}
            aria-pressed={showPoles}
            onClick={onTogglePoles}
          >
            <IconPolesToggle />
            <span className="tb-count">{poleCount}</span>
          </button>
          <button
            id="tb-toggle-nap-cov"
            type="button"
            className={`tb-btn ${showAllNapCoverage ? 'toggled' : ''}`}
            title={`Mostrar área de cobertura por calles de todas las NAPs (${napCount})`}
            aria-pressed={showAllNapCoverage}
            onClick={onToggleAllNapCoverage}
          >
            <IconNapArea />
            <span className="tb-label">{napCoverageLoading ? 'Calculando…' : 'Cobertura'}</span>
            {!napCoverageLoading && <span className="tb-count">{napCount}</span>}
          </button>
          <button
            id="tb-import-csv"
            type="button"
            className={`tb-btn ${mode.kind === 'poles' ? 'active' : ''}`}
            title="Importar postes, clientes o NAP desde CSV (I)"
            aria-pressed={mode.kind === 'poles'}
            onClick={() => onSwitchMode(mode.kind === 'poles' ? { kind: 'select' } : { kind: 'poles' })}
          >
            <IconImport />
            <span className="tb-label">CSV</span>
          </button>
        </div>
      </div>

      {/* Zona derecha fuera de .tb-scroll para evitar recorte de popovers */}
      <div className="tb-right">
        <button
          id="tb-budget-pill"
          type="button"
          className={`tb-budget-pill ${budgetPillState} ${mode.kind === 'budget' ? 'active' : ''}`}
          title={hasPaths
            ? `Presupuesto óptico automático (${autoBudget?.ponClass}): ${summary!.okCount}/${summary!.total} enlaces OK · Peor Rx ${summary!.worstRxDbm} dBm`
            : 'Presupuesto óptico automático de la red (B)'}
          onClick={() => onSwitchMode(mode.kind === 'budget' ? { kind: 'select' } : { kind: 'budget' })}
        >
          <span className="pill-dot" />
          <span className="pill-text">{pillText}</span>
        </button>

        <div className="tb-dropdown" ref={exportRef}>
          <button
            id="tb-export"
            type="button"
            className={`tb-btn ${openMenu === 'export' ? 'open' : ''}`}
            title="Exportar mapa (KMZ / KML)"
            aria-haspopup="menu"
            aria-expanded={openMenu === 'export'}
            onClick={() => setOpenMenu(m => (m === 'export' ? null : 'export'))}
          >
            <IconExport />
            <span className="tb-label">Exportar</span>
            <IconChevronDown />
          </button>
          {openMenu === 'export' && (
            <div className="tb-popover" role="menu">
              <button
                id="tb-export-project-menu"
                type="button"
                role="menuitem"
                disabled={!activeProject}
                onClick={() => { onExportProjectFile(); setOpenMenu(null); }}
              >
                <span>Guardar proyecto</span>
                <span className="kbd">.fttx.json</span>
              </button>
              <button
                id="tb-export-inventory"
                type="button"
                role="menuitem"
                onClick={() => { onOpenInventory(); setOpenMenu(null); }}
              >
                <span>Exportar inventario (BOM)</span>
                <span className="kbd">Excel / CSV</span>
              </button>
              <button
                id="tb-export-kmz"
                type="button"
                role="menuitem"
                onClick={() => { onExport('kmz'); setOpenMenu(null); }}
              >
                <span>Exportar KMZ</span>
                <span className="kbd">Google Earth</span>
              </button>
              <button
                id="tb-export-kml"
                type="button"
                role="menuitem"
                onClick={() => { onExport('kml'); setOpenMenu(null); }}
              >
                <span>Exportar KML</span>
                <span className="kbd">XML</span>
              </button>
            </div>
          )}
        </div>

        <div className="tb-dropdown" ref={helpRef}>
          <button
            id="tb-help"
            type="button"
            className={`tb-btn tb-icon-only ${openMenu === 'help' ? 'open' : ''}`}
            title="Atajos de teclado y leyenda"
            aria-label="Atajos de teclado y leyenda"
            aria-expanded={openMenu === 'help'}
            onClick={() => setOpenMenu(m => (m === 'help' ? null : 'help'))}
          >
            <IconHelp />
          </button>
          {openMenu === 'help' && (
            <div className="tb-popover tb-help-popover">
              <div className="help-section">
                <div className="help-title">Simbología del mapa</div>
                <div className="legend-row"><span className="legend-chip planned" /> Gris punteado: No implantado (planificado)</div>
                <div className="legend-row"><span className="legend-chip" style={{ background: '#15803d', borderColor: '#fff' }} /> Color sólido: Implantado en sitio</div>
                <div className="legend-row"><span className="legend-chip empty" /> Gris sólido: implantado, diagrama vacío</div>
                <div className="legend-row"><span className="legend-chip hint" /> Arrastra elemento para mover · Doble clic abre diagrama</div>
              </div>
              <div className="help-section">
                <div className="help-title">Atajos de teclado</div>
                <div className="shortcut-grid">
                  <span>Seleccionar / mover</span><kbd>V</kbd>
                  <span>Panel de elementos</span><kbd>S</kbd>
                  <span>Proyectos</span><kbd>P</kbd>
                  <span>Agregar Nodo … Cliente</span><kbd>1–6</kbd>
                  <span>Trazar / Editar cable</span><kbd>C / E</kbd>
                  <span>Deshacer vértice</span><kbd>Ctrl+Z</kbd>
                  <span>Linterna / Viabilidad</span><kbd>L / F</kbd>
                  <span>Presupuesto óptico</span><kbd>B</kbd>
                  <span>Diagrama unifilar</span><kbd>U</kbd>
                  <span>Inventario / BOM</span><kbd>N</kbd>
                  <span>Importar CSV</span><kbd>I</kbd>
                  <span>Minimizar barra superior</span><kbd>M</kbd>
                  <span>Cancelar / Volver</span><kbd>Esc</kbd>
                </div>
              </div>
            </div>
          )}
        </div>

        <button
          id="tb-minimize"
          type="button"
          className="tb-btn tb-icon-only"
          title="Minimizar barra superior (M)"
          aria-label="Minimizar barra superior"
          onClick={onMinimize}
        >
          <IconCollapse />
        </button>
      </div>
    </header>
  );
}

