import { useSyncExternalStore } from 'react';
import { api, type SearchSummary, type SearchTarget } from '../api';

/**
 * Estado compartido de la búsqueda de personas / gatos (lo usan la app y el modo Monitor):
 * qué panel está abierto y qué búsquedas se están siguiendo para avisar cuando terminen.
 * Las búsquedas seguidas se guardan en el navegador: si se cambia de vista o se pasa al
 * Monitor, el aviso sigue.
 */

export type Panel =
  | null
  | { kind: 'menu' }
  | { kind: 'history' }
  | { kind: 'detail'; id: string }
  | { kind: 'calibrate'; camera: string; back?: Panel };

/** Lo que se muestra en el modelo 3D (fase 4): las detecciones ubicadas de una búsqueda. */
export interface HouseMark {
  x: number;
  z: number;
  floor: number;
  label: string;
  detail: string;
  color: string;
  approx: boolean;
}
export interface HouseView {
  searchId: string;
  title: string;
  marks: HouseMark[];
}

interface State {
  panel: Panel;
  tracked: SearchSummary[];
  house: HouseView | null;
}

const KEY = 'domo-home:search-tracked';
const HOUSE_KEY = 'domo-home:house-view';
let state: State = { panel: null, tracked: leer(), house: leerCasa() };

function leerCasa(): HouseView | null {
  try {
    return JSON.parse(localStorage.getItem(HOUSE_KEY) ?? 'null') as HouseView | null;
  } catch {
    return null;
  }
}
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
  if ('house' in next) {
    try {
      if (state.house) localStorage.setItem(HOUSE_KEY, JSON.stringify(state.house));
      else localStorage.removeItem(HOUSE_KEY);
    } catch {
      /* sin almacenamiento */
    }
  }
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
  /** Mostrar en la casa 3D (la app cambia a la vista 3D). */
  showInHouse: (house: HouseView) => set({ house, panel: null }),
  clearHouse: () => set({ house: null }),
};

export function useSearch() {
  return useSyncExternalStore(search.subscribe, search.get);
}
