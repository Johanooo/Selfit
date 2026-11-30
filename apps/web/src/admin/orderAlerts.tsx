import { useEffect, useRef, useState } from 'react';

/**
 * Notis om nya ordrar i Admin. Frågar servern var 20:e sekund om det kommit nya betalda ordrar.
 * Ny order → ruta med knapp till ordern, ljud, notis på datorn (om påslagen) och siffra i menyn och fliknamnet.
 * Vilken order man senast sett sparas i webbläsaren, så att samma order inte aviseras två gånger (även med flera flikar).
 */

const api = (path: string) => `${import.meta.env.BASE_URL.replace(/\/$/, '')}/api${path}`;
const SEEN = 'selfit-orders-seen';
const SOUND = 'selfit-alert-sound';
const POLL_MS = 20_000;
/** Skickas när nya ordrar kommit, så att orderlistan och Översikt laddar om sig själva. */
export const ORDERS_CHANGED = 'selfit-orders-changed';

export interface NewOrder {
  id: string;
  number: string;
  total: number;
  name: string;
  paidAt: string;
}
interface Pulse {
  toShip: number;
  unpaid: number;
  latestPaidAt: string | null;
  newOrders: NewOrder[];
}

const store = {
  get: (k: string) => {
    try {
      return window.localStorage.getItem(k);
    } catch {
      return null;
    }
  },
  set: (k: string, v: string) => {
    try {
      window.localStorage.setItem(k, v);
    } catch {
      /* privat läge e.d. */
    }
  },
};
const kr = (n: number) => `${new Intl.NumberFormat('sv-SE', { maximumFractionDigits: 2 }).format(n)} kr`;

/** Två korta toner ("pling-plong"), utan ljudfil. */
export function playOrderSound() {
  try {
    const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    const ctx = new Ctx();
    [880, 1320].forEach((freq, i) => {
      const t = ctx.currentTime + i * 0.18;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.value = freq;
      gain.gain.setValueAtTime(0.0001, t);
      gain.gain.exponentialRampToValueAtTime(0.3, t + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.16);
      osc.connect(gain).connect(ctx.destination);
      osc.start(t);
      osc.stop(t + 0.17);
    });
    window.setTimeout(() => void ctx.close(), 800);
  } catch {
    /* ljud stöds inte */
  }
}

const notifySupported = () => typeof window !== 'undefined' && 'Notification' in window;

export function useOrderAlerts(enabled: boolean) {
  const [toShip, setToShip] = useState(0);
  const [alerts, setAlerts] = useState<NewOrder[]>([]);
  const [sound, setSoundState] = useState(() => store.get(SOUND) !== '0');
  const [permission, setPermission] = useState<NotificationPermission | 'unsupported'>(() => (notifySupported() ? Notification.permission : 'unsupported'));
  const soundRef = useRef(sound);
  soundRef.current = sound;

  useEffect(() => {
    if (!enabled) return;
    let stopped = false;
    const poll = async () => {
      const since = store.get(SEEN);
      try {
        const res = await fetch(api(`/admin/orders/pulse${since ? `?since=${encodeURIComponent(since)}` : ''}`));
        if (!res.ok || stopped) return;
        const p = (await res.json()) as Pulse;
        setToShip(p.toShip);
        // Första gången: börja räkna härifrån (gamla ordrar aviseras inte).
        if (!since) {
          store.set(SEEN, p.latestPaidAt ?? new Date().toISOString());
          return;
        }
        // En annan flik kan redan ha visat ordrarna.
        const fresh = p.newOrders.filter((o) => o.paidAt > (store.get(SEEN) ?? ''));
        if (!fresh.length) return;
        store.set(SEEN, fresh[0].paidAt);
        setAlerts((a) => [...fresh, ...a.filter((x) => !fresh.some((f) => f.id === x.id))].slice(0, 10));
        if (soundRef.current) playOrderSound();
        if (notifySupported() && Notification.permission === 'granted' && document.visibilityState !== 'visible') {
          const first = fresh[0];
          const n = new Notification(fresh.length === 1 ? `Ny order ${first.number}` : `${fresh.length} nya ordrar`, {
            body: fresh.length === 1 ? `${kr(first.total)} · ${first.name}` : fresh.map((o) => `${o.number} · ${kr(o.total)}`).join('\n'),
            tag: 'selfit-new-order',
          });
          n.onclick = () => {
            window.focus();
            window.location.assign(`${import.meta.env.BASE_URL.replace(/\/$/, '')}/admin/order${fresh.length === 1 ? `/${first.id}` : ''}`);
          };
        }
        window.dispatchEvent(new CustomEvent(ORDERS_CHANGED));
      } catch {
        /* nätverksfel: försök igen nästa gång */
      }
    };
    void poll();
    const timer = window.setInterval(() => void poll(), POLL_MS);
    const onVisible = () => document.visibilityState === 'visible' && void poll();
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      stopped = true;
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [enabled]);

  // Antal att skicka i fliknamnet, t.ex. "(2) SELFIT Admin".
  useEffect(() => {
    const base = document.title.replace(/^\(\d+\)\s*/, '');
    document.title = enabled && toShip > 0 ? `(${toShip}) ${base}` : base;
  }, [toShip, enabled]);

  return {
    toShip,
    alerts,
    dismiss: (id: string) => setAlerts((a) => a.filter((x) => x.id !== id)),
    dismissAll: () => setAlerts([]),
    sound,
    setSound: (on: boolean) => {
      store.set(SOUND, on ? '1' : '0');
      setSoundState(on);
      if (on) playOrderSound();
    },
    permission,
    enableDesktop: async () => {
      if (!notifySupported()) return;
      setPermission(await Notification.requestPermission());
    },
  };
}
export type OrderAlerts = ReturnType<typeof useOrderAlerts>;

/** Rutan nere till höger när en order kommer in. */
export function OrderAlertToasts({ alerts, go, base = '/admin/order' }: { alerts: OrderAlerts; go: (path: string) => void; base?: string }) {
  if (!alerts.alerts.length) return null;
  const shown = alerts.alerts.slice(0, 3);
  return (
    <div className="order-toasts" role="status" aria-live="polite" data-testid="order-toasts">
      {shown.map((o) => (
        <div key={o.id} className="order-toast" data-testid={`toast-order-${o.number}`}>
          <div>
            <strong>Ny order {o.number}</strong>
            <span>
              {kr(o.total)} · {o.name}
            </span>
          </div>
          <div className="order-toast-actions">
            <button
              type="button"
              className="admin-btn small primary"
              onClick={() => {
                alerts.dismiss(o.id);
                go(`${base}/${o.id}`);
              }}
            >
              Öppna
            </button>
            <button type="button" className="admin-btn small" onClick={() => alerts.dismiss(o.id)} aria-label={`Stäng notisen om ${o.number}`}>
              ✕
            </button>
          </div>
        </div>
      ))}
      {alerts.alerts.length > 3 && (
        <button
          type="button"
          className="admin-btn small order-toast-more"
          onClick={() => {
            alerts.dismissAll();
            go(base);
          }}
        >
          + {alerts.alerts.length - 3} till · visa alla att skicka
        </button>
      )}
    </div>
  );
}

/** Klockan i topplisten: antal att skicka, ljud av/på och notiser på datorn. */
export function OrderAlertBell({ alerts, go, base = '/admin/order' }: { alerts: OrderAlerts; go: (path: string) => void; base?: string }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [open]);
  return (
    <div className="order-bell" ref={ref}>
      <button type="button" className="admin-btn small order-bell-button" onClick={() => setOpen(!open)} aria-expanded={open} aria-label={`Notiser om nya ordrar. ${alerts.toShip} att skicka.`} data-testid="button-order-bell">
        <span aria-hidden="true">🔔</span>
        {alerts.toShip > 0 && <span className="admin-nav-badge">{alerts.toShip}</span>}
      </button>
      {open && (
        <div className="order-bell-panel" data-testid="panel-order-bell">
          <strong>Notiser om nya ordrar</strong>
          <p className="admin-muted">Admin kollar efter nya ordrar var 20:e sekund så länge sidan är öppen.</p>
          <button
            type="button"
            className="admin-btn small"
            onClick={() => {
              setOpen(false);
              go(base);
            }}
          >
            {alerts.toShip === 1 ? '1 order att skicka' : `${alerts.toShip} ordrar att skicka`} →
          </button>
          <label className="admin-check">
            <input type="checkbox" checked={alerts.sound} onChange={(e) => alerts.setSound(e.target.checked)} data-testid="check-order-sound" /> Spela ett ljud
          </label>
          {alerts.permission === 'granted' ? (
            <p className="admin-muted">✓ Notiser på datorn är på. De syns även när Admin ligger i en annan flik.</p>
          ) : alerts.permission === 'denied' ? (
            <p className="admin-muted">Notiser på datorn är blockerade. Tillåt dem för den här sidan i webbläsarens inställningar (hänglåset vid adressen).</p>
          ) : alerts.permission === 'unsupported' ? (
            <p className="admin-muted">Den här webbläsaren kan inte visa notiser på datorn.</p>
          ) : (
            <button type="button" className="admin-btn small primary" onClick={() => void alerts.enableDesktop()} data-testid="button-enable-desktop">
              Slå på notiser på datorn
            </button>
          )}
          <p className="admin-muted">
            Vill du få ett mejl i stället, även när Admin är stängd?{' '}
            <button
              type="button"
              className="pf-link"
              onClick={() => {
                setOpen(false);
                go('/admin/mejlmallar');
              }}
            >
              Inställningar → Mejl
            </button>
          </p>
        </div>
      )}
    </div>
  );
}

/** Inställningar → Mejl: vilka som får mejl när en order kommer in. */
export function OrderAlertSettings() {
  const [v, setV] = useState<{ email: boolean; recipients: string } | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  useEffect(() => {
    fetch(api('/admin/order-alerts'))
      .then((r) => r.json())
      .then((x: { email: boolean; recipients: string[] }) => setV({ email: x.email, recipients: x.recipients.join(', ') }))
      .catch(() => undefined);
  }, []);
  if (!v) return null;
  const save = async () => {
    setMsg(null);
    const res = await fetch(api('/admin/order-alerts'), {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: v.email, recipients: v.recipients.split(/[,;\s]+/).filter(Boolean) }),
    });
    const data = await res.json().catch(() => ({}));
    setMsg(res.ok ? { ok: true, text: 'Sparat.' } : { ok: false, text: (data as { error?: string }).error ?? 'Något gick fel.' });
  };
  return (
    <section className="admin-panel" data-testid="panel-order-alert-settings">
      <div className="admin-panel-head">
        <div>
          <h2>Mejl till er när en order kommer in</h2>
          <p>Ni får ett mejl med ordernummer, kund, varor och en knapp till ordern så fort en kund har betalat. Fungerar även när Admin är stängd.</p>
        </div>
      </div>
      <div className="admin-panel-body order-alert-settings">
        <label className="admin-check">
          <input type="checkbox" checked={v.email} onChange={(e) => setV({ ...v, email: e.target.checked })} data-testid="check-store-alert" /> Skicka mejl vid ny order
        </label>
        <label className="admin-field">
          Till (en eller flera adresser, med komma emellan)
          <input className="admin-control" value={v.recipients} onChange={(e) => setV({ ...v, recipients: e.target.value })} placeholder="Tomt = företagets e-post (Företagsuppgifter)" disabled={!v.email} data-testid="input-store-alert-recipients" />
        </label>
        <div className="admin-actions">
          <button type="button" className="admin-btn primary" onClick={() => void save()} data-testid="button-save-store-alert">
            Spara
          </button>
          {msg && <span className={msg.ok ? 'admin-muted' : 'stock-zero'}>{msg.text}</span>}
        </div>
      </div>
    </section>
  );
}
