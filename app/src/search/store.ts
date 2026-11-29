import { useSyncExternalStore } from 'react';
import { api, type SearchSummary, type SearchTarget } from '../api';

/**
 * Estado compartido de la búsqueda de personas / gatos (lo usan la app y el modo Monitor):
 * qué panel está abierto y qué búsquedas se están siguiendo para avisar cuando terminen.
 * Las búsquedas seguidas se guardan en el navegador: si se cambia de vista o se pasa al
 * Monitor, el aviso sigue.
 */

export type Panel = null | { kind: 'menu' } | { kind: 'history' } | { kind: 'detail'; id: string };

interface State {
  panel: Panel;
  tracked: SearchSummary[];
}

const KEY = 'domo-home:search-tracked';
let state: State = { panel: null, tracked: leer() };
const listeners = new Set<() => void>();
let timer = 0;

function leer(): SearchSummary[] {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? '[]') as SearchSummary[];
  } catch {
    return [];
  }
}

function set(next: Partial<State>) {
  state = { ...state, ...next };
  if (next.tracked) {
    try {
      localStorage.setItem(KEY, JSON.stringify(state.tracked));
    } catch {
      /* sin almacenamiento */
    }
  }
  listeners.forEach((l) => l());
  schedule();
}

export const running = (s: SearchSummary) => s.status !== 'done' && s.status !== 'error';

function schedule() {
  window.clearTimeout(timer);
  if (!state.tracked.some(running)) return;
  timer = window.setTimeout(poll, 2000);
}

async function poll() {
  try {
    const { searches } = await api.searches();
    const byId = new Map(searches.map((s) => [s.id, s]));
    set({ tracked: state.tracked.filter((t) => byId.has(t.id)).map((t) => byId.get(t.id)!) });
  } catch {
    schedule();
  }
}

export const search = {
  subscribe(l: () => void) {
    listeners.add(l);
    return () => listeners.delete(l);
  },
  get: () => state,
  open: (panel: Panel) => set({ panel }),
  close: () => set({ panel: null }),
  async start(target: SearchTarget) {
    const s = await api.search(target);
    set({ panel: null, tracked: [s, ...state.tracked.filter((t) => t.id !== s.id)] });
    return s;
  },
  track(s: SearchSummary) {
    set({ tracked: [s, ...state.tracked.filter((t) => t.id !== s.id)] });
  },
  dismiss(id: string) {
    set({ tracked: state.tracked.filter((t) => t.id !== id) });
  },
  resume: schedule,
};

export function useSearch() {
  return useSyncExternalStore(search.subscribe, search.get);
}
