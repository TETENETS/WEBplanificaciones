import { useRef, useState } from 'react';
import type { FormEvent } from 'react';
import type { ProjectSummary } from '../api';
import { IconFolder } from './Icons';

interface ProjectsModalProps {
  projects: ProjectSummary[];
  activeProjectId: number | null;
  onSelectProject: (id: number) => void | Promise<void>;
  onCreateProject: (name: string, description: string) => Promise<void>;
  onRenameProject: (id: number, name: string, description: string) => Promise<void>;
  onDuplicateProject: (id: number) => Promise<void>;
  onDeleteProject: (id: number) => Promise<void>;
  onExportProject: (id: number) => void;
  onImportProjectFile: (file: File) => Promise<void>;
  onClose: () => void;
}

export default function ProjectsModal({
  projects,
  activeProjectId,
  onSelectProject,
  onCreateProject,
  onRenameProject,
  onDuplicateProject,
  onDeleteProject,
  onExportProject,
  onImportProjectFile,
  onClose,
}: ProjectsModalProps) {
  const [newName, setNewName] = useState('');
  const [newDesc, setNewDesc] = useState('');
  const [busy, setBusy] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [editName, setEditName] = useState('');
  const [editDesc, setEditDesc] = useState('');
  const [confirmDeleteId, setConfirmDeleteId] = useState<number | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const runAction = async (fn: () => Promise<void>) => {
    setBusy(true);
    setLocalError(null);
    try {
      await fn();
    } catch (err) {
      setLocalError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const handleCreate = async (e: FormEvent) => {
    e.preventDefault();
    const trimmed = newName.trim();
    if (!trimmed) {
      setLocalError('Escribe un nombre para el proyecto.');
      return;
    }
    await runAction(async () => {
      await onCreateProject(trimmed, newDesc.trim());
      setNewName('');
      setNewDesc('');
    });
  };

  const startEdit = (p: ProjectSummary) => {
    setEditingId(p.id);
    setEditName(p.name);
    setEditDesc(p.description || '');
    setConfirmDeleteId(null);
    setLocalError(null);
  };

  const saveEdit = async (id: number) => {
    const trimmed = editName.trim();
    if (!trimmed) {
      setLocalError('El nombre del proyecto no puede estar vacío.');
      return;
    }
    await runAction(async () => {
      await onRenameProject(id, trimmed, editDesc.trim());
      setEditingId(null);
    });
  };

  const handleFileChange = async (file: File | undefined) => {
    if (!file) return;
    await runAction(async () => {
      await onImportProjectFile(file);
    });
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="Gestor de proyectos"
      onMouseDown={e => {
        if (e.target === e.currentTarget && !busy) onClose();
      }}
    >
      <div id="projects-modal" className="modal projects-modal">
        <header>
          <h3>
            <IconFolder />
            <span>Proyectos y archivos de despliegue</span>
          </h3>
          <button type="button" className="modal-head-btn" onClick={onClose} aria-label="Cerrar">
            ✕ Cerrar
          </button>
        </header>

        <div className="projects-body">
          <p className="muted" style={{ margin: 0 }}>
            Cada proyecto guarda su propia red completa (elementos, postes, cables, fusiones, splitters, configuración e inventario) y puede guardarse o abrirse como archivo portátil <code>.fttx.json</code>.
          </p>

          <form className="projects-create-row" onSubmit={handleCreate}>
            <input
              id="new-project-name"
              type="text"
              placeholder="Nuevo proyecto (ej. Fibra Lechería)"
              value={newName}
              onChange={e => setNewName(e.target.value)}
              disabled={busy}
            />
            <input
              id="new-project-desc"
              type="text"
              placeholder="Zona / descripción (opcional)"
              value={newDesc}
              onChange={e => setNewDesc(e.target.value)}
              disabled={busy}
            />
            <button id="create-project-btn" type="submit" className="primary" disabled={busy}>
              + Crear
            </button>
            <button
              id="import-project-file-btn"
              type="button"
              disabled={busy}
              onClick={() => fileInputRef.current?.click()}
              title="Cargar un proyecto completo desde un archivo .fttx.json"
            >
              📂 Abrir archivo
            </button>
            <input
              ref={fileInputRef}
              id="import-project-file-input"
              type="file"
              accept=".json,.fttx.json"
              style={{ display: 'none' }}
              onChange={e => void handleFileChange(e.target.files?.[0])}
            />
          </form>

          {localError && <div className="error">{localError}</div>}

          <div className="projects-list">
            {projects.map(p => {
              const isActive = p.id === activeProjectId;
              const isEditing = editingId === p.id;
              const isConfirmDelete = confirmDeleteId === p.id;
              return (
                <div
                  key={p.id}
                  data-project-id={p.id}
                  className={`project-card ${isActive ? 'active' : ''}`}
                >
                  <div className="project-card-main">
                    {isEditing ? (
                      <div className="project-edit-inline">
                        <input
                          type="text"
                          aria-label="Editar nombre del proyecto"
                          value={editName}
                          onChange={e => setEditName(e.target.value)}
                          disabled={busy}
                        />
                        <input
                          type="text"
                          aria-label="Editar descripción del proyecto"
                          placeholder="Descripción"
                          value={editDesc}
                          onChange={e => setEditDesc(e.target.value)}
                          disabled={busy}
                        />
                        <button
                          type="button"
                          className="primary"
                          disabled={busy}
                          onClick={() => void saveEdit(p.id)}
                        >
                          Guardar
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => setEditingId(null)}
                        >
                          Cancelar
                        </button>
                      </div>
                    ) : (
                      <>
                        <div className="project-card-title-row">
                          <strong>{p.name}</strong>
                          {isActive && <span className="project-active-badge">Activo</span>}
                          {p.description && <span className="project-desc">{p.description}</span>}
                        </div>
                        <div className="project-stats">
                          <span>{p.elements_count} elementos</span>
                          <span>·</span>
                          <span>{p.naps_count} NAP</span>
                          <span>·</span>
                          <span>{p.poles_count} postes</span>
                          <span>·</span>
                          <span>{p.cables_count} cables ({Math.round(p.total_fiber_m)} m)</span>
                        </div>
                      </>
                    )}
                  </div>

                  {!isEditing && (
                    <div className="project-actions">
                      {!isActive && (
                        <button
                          type="button"
                          className="primary"
                          disabled={busy}
                          onClick={() => void runAction(async () => { await onSelectProject(p.id); onClose(); })}
                        >
                          Abrir
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={busy}
                        title="Descargar despliegue completo en .fttx.json"
                        onClick={() => onExportProject(p.id)}
                      >
                        💾 Archivo
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void runAction(() => onDuplicateProject(p.id))}
                      >
                        Duplicar
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => startEdit(p)}
                      >
                        Renombrar
                      </button>
                      {isConfirmDelete ? (
                        <>
                          <button
                            type="button"
                            className="danger"
                            disabled={busy}
                            onClick={() => void runAction(async () => {
                              await onDeleteProject(p.id);
                              setConfirmDeleteId(null);
                            })}
                          >
                            Confirmar
                          </button>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => setConfirmDeleteId(null)}
                          >
                            No
                          </button>
                        </>
                      ) : (
                        <button
                          type="button"
                          className="danger"
                          disabled={busy || projects.length <= 1}
                          title={projects.length <= 1 ? 'Debe existir al menos un proyecto' : 'Eliminar proyecto'}
                          onClick={() => setConfirmDeleteId(p.id)}
                        >
                          Eliminar
                        </button>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}
