/**
 * "Diario": cómo te fuiste sintiendo (check-ins) y tus recordatorios.
 */
import { useCallback, useEffect, useState } from "react";
import { api } from "../lib/api";
import type { Checkin, ScheduledNotification } from "../lib/types";

const MOOD = ["", "Muy mal", "Mal", "Neutral", "Bien", "Muy bien"];

const STATUS_LABEL: Record<ScheduledNotification["status"], string> = {
  pending: "Pendiente",
  sent: "Enviado",
  no_device: "Sin dispositivo",
  expired: "Vencido",
  cancelled: "Cancelado",
  failed: "Falló",
};

const when = (iso: string) =>
  new Intl.DateTimeFormat("es", { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }).format(
    new Date(iso),
  );

export default function Journal() {
  const [data, setData] = useState<{
    checkins: Checkin[];
    notificationsEnabled: boolean;
    pending: ScheduledNotification[];
    recent: ScheduledNotification[];
  } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    api<NonNullable<typeof data>>("/journal")
      .then(setData)
      .catch((e: Error) => setError(e.message));
  }, []);
  useEffect(load, [load]);

  async function cancel(id: number) {
    await api(`/journal/notifications/${id}`, { method: "DELETE" });
    load();
  }

  return (
    <section className="page">
      <header className="page-head">
        <h1 className="display">Diario</h1>
        <p className="muted">
          Lo que Zecond fue registrando de tus charlas{data?.notificationsEnabled ? ", y lo que te va a recordar" : ""}.
        </p>
      </header>
      {error && <p className="error">{error}</p>}

      {/* Recordatorios: solo si las notificaciones están activadas en el servidor. */}
      {data?.notificationsEnabled && (
        <>
          <h2 className="section-title">Próximos recordatorios</h2>
          {data.pending.length === 0 && <p className="muted empty-note">Nada programado. Zecond los propone cuando hablan.</p>}
          <ul className="cards">
            {data.pending.map((n) => (
              <li key={n.id} className="card reminder">
                <div>
                  <div className="reminder-when">{when(n.send_at)}</div>
                  <div className="reminder-title">{n.title}</div>
                  <div className="muted">{n.body}</div>
                </div>
                <button className="btn btn-ghost btn-sm" onClick={() => void cancel(n.id)}>
                  Cancelar
                </button>
              </li>
            ))}
          </ul>
        </>
      )}

      <h2 className="section-title">Cómo te fuiste sintiendo</h2>
      {data?.checkins.length === 0 && <p className="muted empty-note">Todavía no hay registros. Contale a Zecond cómo te fue con algo.</p>}
      <ul className="cards">
        {data?.checkins.map((c) => (
          <li key={c.id} className="card checkin">
            <span className={`mood mood-${c.mood}`} title={MOOD[c.mood]} aria-label={`Ánimo: ${MOOD[c.mood]}`} />
            <div>
              <div className="checkin-head">
                <span>{when(c.created_at)}</span>
                {c.goal_title && <span className="tag">{c.goal_title}</span>}
              </div>
              <p>{c.summary}</p>
              {c.emotions.length > 0 && (
                <div className="emotions">
                  {c.emotions.map((e) => (
                    <span key={e} className="tag">
                      {e}
                    </span>
                  ))}
                </div>
              )}
            </div>
          </li>
        ))}
      </ul>

      {data && data.recent.length > 0 && (
        <>
          <h2 className="section-title">Recordatorios anteriores</h2>
          <ul className="cards">
            {data.recent.map((n) => (
              <li key={n.id} className="card reminder reminder-past">
                <div>
                  <div className="reminder-when">
                    {when(n.send_at)} · {STATUS_LABEL[n.status]}
                  </div>
                  <div className="reminder-title">{n.title}</div>
                  <div className="muted">{n.body}</div>
                </div>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}
