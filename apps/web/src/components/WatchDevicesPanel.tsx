'use client';

import { FormEvent, useCallback, useEffect, useState } from 'react';
import { createClient } from '@/lib/supabase/client';

type Watch = {
  id: string;
  label: string;
  model: string | null;
  linked_at: string;
  last_seen_at: string | null;
  last_sos_at: string | null;
};

async function authHeaders(): Promise<HeadersInit> {
  const supabase = createClient();
  const { data } = await supabase.auth.getSession();
  const token = data.session?.access_token;
  return token
    ? { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }
    : { 'Content-Type': 'application/json' };
}

function formatDate(value: string | null): string {
  if (!value) return 'Nunca';
  return new Date(value).toLocaleString('es-MX', { dateStyle: 'medium', timeStyle: 'short' });
}

export function WatchDevicesPanel({ compact = false }: { compact?: boolean }) {
  const [items, setItems] = useState<Watch[]>([]);
  const [code, setCode] = useState('');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [okMsg, setOkMsg] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch('/api/watch/devices', { headers: await authHeaders() });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'No se pudieron cargar los relojes');
      setItems(Array.isArray(data) ? data : []);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Error al cargar');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function onPair(e: FormEvent) {
    e.preventDefault();
    setSaving(true);
    setError(null);
    setOkMsg(null);
    try {
      const res = await fetch('/api/watch/pair/confirm', {
        method: 'POST',
        headers: await authHeaders(),
        body: JSON.stringify({ code }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'No se pudo vincular');
      setCode('');
      setOkMsg(`${data.label} vinculado. El reloj mostrará «Listo» en unos segundos.`);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Error al vincular');
    } finally {
      setSaving(false);
    }
  }

  async function onUnlink(id: string) {
    if (!window.confirm('¿Desvincular este reloj? Dejará de poder enviar SOS.')) return;
    setError(null);
    setOkMsg(null);
    try {
      const res = await fetch(`/api/watch/devices/${id}`, {
        method: 'DELETE',
        headers: await authHeaders(),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'No se pudo desvincular');
      setOkMsg('Reloj desvinculado.');
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Error al desvincular');
    }
  }

  return (
    <section className={`wearable-panel${compact ? ' wearable-panel-compact' : ''}`}>
      <div className="wearable-panel-head">
        <h3>Reloj HERMES (Wear OS)</h3>
        <p>
          Abre la app HERMES en tu reloj: mostrará un código como HMS-4F2K. Escríbelo aquí para
          vincularlo a tu cuenta. El código dura 10 minutos.
        </p>
      </div>

      {loading ? (
        <p className="wearable-muted">Cargando…</p>
      ) : items.length === 0 ? (
        <p className="wearable-muted">Aún no tienes un reloj vinculado.</p>
      ) : (
        <ul className="wearable-list">
          {items.map((w) => (
            <li key={w.id}>
              <div>
                <strong>{w.label}</strong>
                <span>
                  Vinculado: {formatDate(w.linked_at)} · Último SOS: {formatDate(w.last_sos_at)}
                </span>
              </div>
              <button type="button" onClick={() => void onUnlink(w.id)}>
                Desvincular
              </button>
            </li>
          ))}
        </ul>
      )}

      <form className="wearable-form" onSubmit={onPair}>
        <input
          value={code}
          onChange={(e) => setCode(e.target.value.toUpperCase())}
          placeholder="Código del reloj, ej. HMS-4F2K"
          maxLength={9}
          required
          autoComplete="off"
          aria-label="Código de vinculación del reloj"
        />
        <button type="submit" disabled={saving || code.trim().length < 4}>
          {saving ? 'Vinculando…' : 'Vincular reloj'}
        </button>
      </form>

      {error && <p className="wearable-error">{error}</p>}
      {okMsg && <p className="wearable-ok">{okMsg}</p>}
    </section>
  );
}
