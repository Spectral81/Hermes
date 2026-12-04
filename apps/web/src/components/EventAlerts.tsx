'use client';

import { useEffect, useRef, useState } from 'react';
import type { CampusEvent } from '@uteq/shared';
import { isCampusEventVisibleOnMap } from '@/lib/events';
import { AppToast, type ToastMessage } from '@/components/AppToast';

/** Aviso en la web cuando se abre un evento. La primera carga no alerta el historial. */
export function EventAlerts() {
  const [toast, setToast] = useState<ToastMessage | null>(null);
  const known = useRef<Set<string> | null>(null);

  useEffect(() => {
    let cancelled = false;

    async function tick() {
      try {
        const res = await fetch('/api/events', { cache: 'no-store', credentials: 'include' });
        if (!res.ok) return;
        const data = (await res.json()) as CampusEvent[];
        if (cancelled) return;
        const visible = (data ?? []).filter((event) => isCampusEventVisibleOnMap(event));
        if (known.current === null) {
          known.current = new Set(visible.map((event) => event.id));
          return;
        }
        const fresh = visible.filter((event) => !known.current!.has(event.id));
        for (const event of visible) known.current.add(event.id);
        const newest = fresh[0];
        if (!newest) return;
        const body = newest.location_label?.trim() || 'Abre Eventos para participar.';
        const title = `Nuevo evento · ${newest.title}`;
        setToast({ id: `${newest.id}-${Date.now()}`, title, body, tone: 'info' });
        if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
          new Notification(title, { body });
        }
      } catch {
        // el mapa sigue funcionando sin el aviso
      }
    }

    void tick();
    const timer = window.setInterval(() => void tick(), 10_000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, []);

  return <AppToast toast={toast} onDismiss={() => setToast(null)} />;
}
