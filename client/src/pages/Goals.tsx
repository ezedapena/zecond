/**
 * Pantalla "Metas": el árbol recursivo de metas.
 *
 * <GoalItem> se renderiza a sí mismo para cada submeta: un componente
 * recursivo para datos recursivos. No hay límite de profundidad.
 */
import { type FormEvent, useCallback, useEffect, useState } from "react";
import { Icon } from "../components/Icon";
import { api } from "../lib/api";
import type { GoalNode, GoalStatus } from "../lib/types";

const STATUS: Record<GoalStatus, string> = {
  active: "Activa",
  done: "Cumplida",
  paused: "En pausa",
  dropped: "Descartada",
};

export default function Goals() {
  const [tree, setTree] = useState<GoalNode[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [showDropped, setShowDropped] = useState(false);

  const load = useCallback(() => {
    api<{ goals: GoalNode[] }>("/goals")
      .then((d) => setTree(d.goals))
      .catch((e: Error) => setError(e.message));
  }, []);
  useEffect(load, [load]);

  return (
    <section className="page">
      <header className="page-head">
        <h1 className="display">Metas</h1>
        <p className="muted">
          Una meta grande se parte en metas más chicas, tantas veces como necesites. También podés pedírselo a Zecond
          hablando.
        </p>
      </header>

      <GoalForm
        submitLabel="Agregar meta"
        placeholder="Nueva meta… (ej. Correr una media maratón)"
        onSubmit={async (values) => {
          await api("/goals", { body: values });
          load();
        }}
      />

      {error && <p className="error">{error}</p>}
      {tree && tree.length === 0 && <p className="muted empty-note">Todavía no hay metas. Empezá por una que te importe de verdad.</p>}

      {tree && tree.length > 0 && (
        <>
          <ul className="goal-tree">
            {tree
              .filter((g) => showDropped || g.status !== "dropped")
              .map((g) => (
                <GoalItem key={g.id} goal={g} depth={0} onChange={load} showDropped={showDropped} />
              ))}
          </ul>
          <label className="toggle-line">
            <input type="checkbox" checked={showDropped} onChange={(e) => setShowDropped(e.target.checked)} />
            Mostrar descartadas
          </label>
        </>
      )}
    </section>
  );
}

function GoalItem({
  goal,
  depth,
  onChange,
  showDropped,
}: {
  goal: GoalNode;
  depth: number;
  onChange: () => void;
  showDropped: boolean;
}) {
  const [open, setOpen] = useState(depth < 2);
  const [mode, setMode] = useState<"view" | "edit" | "add">("view");
  const children = goal.children.filter((c) => showDropped || c.status !== "dropped");
  const hasChildren = children.length > 0;

  async function patch(values: Record<string, unknown>) {
    await api(`/goals/${goal.id}`, { method: "PATCH", body: values });
    onChange();
  }

  async function remove() {
    const extra = goal.children.length ? " y todas sus submetas" : "";
    if (!confirm(`¿Borrar «${goal.title}»${extra}? No se puede deshacer.`)) return;
    await api(`/goals/${goal.id}`, { method: "DELETE" });
    onChange();
  }

  return (
    <li className={`goal goal-${goal.status}`}>
      <div className="goal-row">
        <button
          className="goal-toggle"
          onClick={() => setOpen(!open)}
          disabled={!hasChildren}
          aria-label={open ? "Contraer" : "Expandir"}
          aria-expanded={hasChildren ? open : undefined}
        >
          {hasChildren && <Icon name="chevron" size={16} />}
        </button>

        <button
          className="goal-check"
          onClick={() => void patch({ status: goal.status === "done" ? "active" : "done" })}
          aria-label={goal.status === "done" ? "Marcar como activa" : "Marcar como cumplida"}
          title={goal.status === "done" ? "Marcar como activa" : "Marcar como cumplida"}
        >
          {goal.status === "done" && <Icon name="check" size={14} />}
        </button>

        <div className="goal-body">
          <div className="goal-title">{goal.title}</div>
          {goal.why && <div className="goal-why">Para {goal.why.replace(/^para\s+/i, "")}</div>}
          <div className="goal-meta">
            <span className="progress" aria-label={`Progreso ${goal.computed_progress}%`}>
              <span style={{ width: `${goal.computed_progress}%` }} />
            </span>
            <span>{goal.computed_progress}%</span>
            {goal.status !== "active" && <span className="tag">{STATUS[goal.status]}</span>}
            {goal.due_date && <span className="tag">vence {goal.due_date}</span>}
          </div>
        </div>

        <div className="goal-actions">
          <button className="btn btn-icon btn-sm" onClick={() => setMode(mode === "add" ? "view" : "add")} title="Agregar submeta" aria-label="Agregar submeta">
            <Icon name="plus" size={16} />
          </button>
          <button className="btn btn-icon btn-sm" onClick={() => setMode(mode === "edit" ? "view" : "edit")} title="Editar" aria-label="Editar">
            <Icon name="edit" size={16} />
          </button>
          <button className="btn btn-icon btn-sm" onClick={() => void remove()} title="Borrar" aria-label="Borrar">
            <Icon name="trash" size={16} />
          </button>
        </div>
      </div>

      {mode === "add" && (
        <div className="goal-inline">
          <GoalForm
            submitLabel="Agregar submeta"
            placeholder={`Un paso de «${goal.title}»…`}
            autoFocus
            onSubmit={async (values) => {
              await api("/goals", { body: { ...values, parent_id: goal.id } });
              setMode("view");
              setOpen(true);
              onChange();
            }}
            onCancel={() => setMode("view")}
          />
        </div>
      )}

      {mode === "edit" && (
        <div className="goal-inline">
          <GoalEditor
            goal={goal}
            onSave={async (values) => {
              await patch(values);
              setMode("view");
            }}
            onCancel={() => setMode("view")}
          />
        </div>
      )}

      {hasChildren && open && (
        <ul className="goal-children">
          {children.map((c) => (
            <GoalItem key={c.id} goal={c} depth={depth + 1} onChange={onChange} showDropped={showDropped} />
          ))}
        </ul>
      )}
    </li>
  );
}

function GoalForm({
  onSubmit,
  onCancel,
  submitLabel,
  placeholder,
  autoFocus,
}: {
  onSubmit: (values: { title: string; why?: string }) => Promise<void>;
  onCancel?: () => void;
  submitLabel: string;
  placeholder: string;
  autoFocus?: boolean;
}) {
  const [title, setTitle] = useState("");
  const [why, setWhy] = useState("");
  const [error, setError] = useState<string | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!title.trim()) return;
    try {
      await onSubmit({ title: title.trim(), why: why.trim() || undefined });
      setTitle("");
      setWhy("");
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  return (
    <form className="goal-form" onSubmit={submit}>
      <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder={placeholder} autoFocus={autoFocus} aria-label="Título de la meta" />
      {title && (
        <input value={why} onChange={(e) => setWhy(e.target.value)} placeholder="¿Para qué? (tu propósito, opcional)" aria-label="Propósito" />
      )}
      <div className="row">
        <button className="btn btn-primary btn-sm" disabled={!title.trim()}>
          {submitLabel}
        </button>
        {onCancel && (
          <button type="button" className="btn btn-ghost btn-sm" onClick={onCancel}>
            Cancelar
          </button>
        )}
      </div>
      {error && <p className="error">{error}</p>}
    </form>
  );
}

function GoalEditor({
  goal,
  onSave,
  onCancel,
}: {
  goal: GoalNode;
  onSave: (values: Record<string, unknown>) => Promise<void>;
  onCancel: () => void;
}) {
  const [title, setTitle] = useState(goal.title);
  const [why, setWhy] = useState(goal.why);
  const [description, setDescription] = useState(goal.description);
  const [due, setDue] = useState(goal.due_date ?? "");
  const [status, setStatus] = useState<GoalStatus>(goal.status);
  const [progress, setProgress] = useState(goal.progress);
  const [error, setError] = useState<string | null>(null);
  const isLeaf = goal.children.length === 0;

  async function submit(e: FormEvent) {
    e.preventDefault();
    try {
      await onSave({
        title,
        why,
        description,
        due_date: due || null,
        status,
        ...(isLeaf ? { progress } : {}),
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  return (
    <form className="goal-form" onSubmit={submit}>
      <label className="field">
        <span>Meta</span>
        <input value={title} onChange={(e) => setTitle(e.target.value)} required />
      </label>
      <label className="field">
        <span>Para qué (propósito)</span>
        <input value={why} onChange={(e) => setWhy(e.target.value)} />
      </label>
      <label className="field">
        <span>Notas</span>
        <textarea value={description} onChange={(e) => setDescription(e.target.value)} rows={2} />
      </label>
      <div className="row wrap">
        <label className="field">
          <span>Fecha límite</span>
          <input type="date" value={due} onChange={(e) => setDue(e.target.value)} />
        </label>
        <label className="field">
          <span>Estado</span>
          <select value={status} onChange={(e) => setStatus(e.target.value as GoalStatus)}>
            {Object.entries(STATUS).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
        {isLeaf && (
          <label className="field field-grow">
            <span>Progreso: {progress}%</span>
            <input type="range" min={0} max={100} step={5} value={progress} onChange={(e) => setProgress(Number(e.target.value))} />
          </label>
        )}
      </div>
      {!isLeaf && <p className="muted small">El progreso de esta meta se calcula a partir de sus submetas.</p>}
      <div className="row">
        <button className="btn btn-primary btn-sm">Guardar</button>
        <button type="button" className="btn btn-ghost btn-sm" onClick={onCancel}>
          Cancelar
        </button>
      </div>
      {error && <p className="error">{error}</p>}
    </form>
  );
}
