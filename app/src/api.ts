export interface Placement {
  /** [x, y, z] en metros, en el sistema del modelo (z 0 = fondo, 21 = calle). */
  position: [number, number, number];
  /** Grados. 0 = mira hacia la calle (+z), 90 = hacia +x, 180 = hacia el fondo. */
  yaw: number;
  /** Grados. Negativo = hacia abajo. */
  pitch: number;
  fov: number;
}

import { deviceId, type DeviceType } from './device';

export type { DeviceType };

export interface PtzStatus {
  x: number;
  y: number;
  fixed: { x: number; y: number; at: number } | null;
}

export interface Address {
  ip: string;
  mac: string | null;
  first_seen: number;
  last_seen: number;
  hits: number;
}

export interface Device {
  id: string;
  name: string | null;
  /** Persona de la casa relacionada (de identities.person en config/detector.json). */
  person: string | null;
  device_type: DeviceType | null;
  platform: string | null;
  user_agent: string | null;
  named_by: 'self' | 'admin' | null;
  first_seen: number;
  last_seen: number;
  visits: number;
  addresses: Address[];
  needs_name?: boolean;
  recognized_by_mac?: boolean;
  people?: string[];
  /** Cámaras con código que desbloqueó: 'ok' = con el código vigente, 'revoked' = el código cambió. */
  access?: { camera: string; name: string; state: 'ok' | 'revoked' }[];
}

export interface ServiceUsage {
  name: string;
  label: string;
  cpu: number | null;
  mem: number | null;
}

export interface IfaceUsage {
  name: string;
  rx_bps: number;
  tx_bps: number;
  link_bps: number | null;
  up: boolean;
  wifi_quality?: number;
  wifi_signal_dbm?: number;
}

export interface SystemStatus {
  time: number;
  cpu: { total: number; app: number; cores: number; load: [number, number, number]; model: string };
  mem: { total: number; used: number; app: number; swap_used: number; swap_total: number };
  services: ServiceUsage[];
  net: {
    ifaces: IfaceUsage[];
    video_in_bps: number;
    video_out_bps: number;
    streams: Record<string, { recv: number; send: number; viewers: number; online: boolean }>;
  };
  disk: { total: number; used: number; free: number; app: number };
  temps: Record<string, number>;
  battery: { capacity: string | null; status: string | null } | null;
  uptime: number;
}

export interface Health {
  status: 'live' | 'nosignal' | 'offline';
  checked_at: number;
  mean?: number;
  std?: number;
}

export interface PtzCalibration {
  pan_widths_per_unit: number;
  tilt_heights_per_unit: number;
  /** Grados que gira por unidad ONVIF (medido: ~167°, recorrido total ~335°). */
  pan_deg_per_unit: number;
  tilt_deg_per_unit: number;
}

export interface LinkInfo {
  preloaded?: boolean;
  receiving?: boolean;
  viewers?: number;
  reconnects?: number;
  freezes?: number;
  frozen?: boolean;
  last_freeze_check?: number;
  clock_pixels?: number | null;
}

export interface Camera {
  id: string;
  name: string;
  kind: 'dvr' | 'tapo';
  channel: number | null;
  location: string;
  floor: 1 | 2;
  enabled: boolean;
  note: string;
  ptz: boolean;
  /** Pide código (server/locks.py). */
  locked?: boolean;
  /** Piso que ve, si no es el suyo (p. ej. una cámara del 2.º piso que mira al patio). */
  ground_floor?: number | null;
  /** Calibración foto ↔ plano para ubicar en la casa (server/locate.py). */
  calibration?: Calibration | null;
  /** Este navegador puede verla (sin código, o con el código vigente). */
  access?: boolean;
  default_quality: 'sd' | 'hd';
  /** Conexión permanente (las del DVR). */
  keep_alive: boolean;
  /** Nombre del stream en go2rtc por calidad. */
  streams: { hd: string; sd: string };
  /** Estado de la conexión permanente y del chequeo de imagen congelada. */
  link: LinkInfo | null;
  ptz_calibration?: PtzCalibration;
  /** Última revisión automática de señal (cada hora). */
  health: Health | null;
  placement: Placement | null;
}

export interface CheckInfo {
  running: boolean;
  last_run: number | null;
  every: number;
}

/** Cómo se muestra una cámara: apagada a mano, sin señal según la última revisión, o normal. */
export function cameraCondition(c: Camera): 'disabled' | 'nosignal' | 'offline' | 'ok' {
  if (!c.enabled) return 'disabled';
  if (c.health?.status === 'nosignal') return 'nosignal';
  if (c.health?.status === 'offline') return 'offline';
  return 'ok';
}

export interface Calibration {
  floor: number;
  points: { img: [number, number]; plan: [number, number] }[];
  /** Error medio de los puntos marcados, en metros. */
  error_m: number;
  pose?: { x: number; y: number } | null;
  at: number;
  by?: string;
}

/** Dónde está en la casa (punto de apoyo del recuadro), en metros del modelo 3D. */
export interface Where {
  x: number;
  z: number;
  floor: number;
  method: 'calibrada' | 'aproximada';
}

export type SearchTarget = 'person' | 'cat';
export interface SearchBox {
  label: string;
  /** null en los marcados a mano */
  conf: number | null;
  /** x1, y1, x2, y2 entre 0 y 1 */
  box: [number, number, number, number];
  source: 'auto' | 'manual';
  /** Descartado a mano (no era lo buscado). */
  rejected?: boolean;
  /** Cuál es (p. ej. "Michi", "Ana"), marcado a mano. */
  identity?: string | null;
  /** Parecido a lo ya marcado: solo una sugerencia, no cuenta hasta confirmarla. */
  suggestion?: { identity: string; score: number; margin: number };
  /** Dónde está en la casa (solo en el detalle). */
  where?: Where | null;
}
export interface ManualEntry {
  kind: 'added' | 'rejected' | 'labeled';
  box: [number, number, number, number];
  identity: string | null;
  by?: string;
  at?: number;
}
export interface SearchEngine {
  id: string;
  label: string;
  host?: string;
  ultralytics?: string;
  torch?: string;
  model?: string;
  imgsz?: number;
  device?: string;
}
export interface SearchSummary {
  id: string;
  target: SearchTarget;
  created_at: number;
  by: string;
  status: 'capturing' | 'queued' | 'analyzing' | 'done' | 'error';
  progress?: { done: number; total: number; worker: string } | null;
  error?: string | null;
  size: number;
  summary: { counts: Record<string, number>; min: number; max: number; identities?: string[]; merged?: number } | null;
  engine: SearchEngine | null;
  ms: number | null;
  analyses_count: number;
  has_manual: boolean;
}
export interface SearchDetail extends SearchSummary {
  cameras: { id: string; name: string; file?: string; error?: string; width?: number; height?: number; boxes: SearchBox[]; manual: ManualEntry[] }[];
  /** Para la corrección a mano: los gatos o las personas de la casa (config/detector.json). */
  identities: { name: string; hint: string | null; anonymous?: boolean }[];
  viewers: string[];
  analyses: { worker: SearchEngine; started_at: number; ms: number; found: number }[];
  overlaps: [string, string][];
}
export interface DetectorWorker {
  id: string;
  label: string;
  online: boolean;
  ready: boolean;
  model?: string;
  device?: string;
}

export const CONDITION_LABEL = {
  disabled: 'Apagada',
  nosignal: 'Sin señal',
  offline: 'Desconectada',
  ok: '',
} as const;

async function req<T>(url: string, init?: RequestInit): Promise<T> {
  const r = await fetch(url, {
    ...init,
    headers: { 'Content-Type': 'application/json', 'X-Device-Id': deviceId(), ...(init?.headers ?? {}) },
  });
  const body = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(body.error ?? `HTTP ${r.status}`);
  return body as T;
}

export const api = {
  cameras: () => req<{ cameras: Camera[]; check: CheckInfo }>('/api/cameras'),
  checkNow: () => req<{ check: CheckInfo }>('/api/health/check', { method: 'POST' }),
  savePlacement: (id: string, p: Placement) =>
    req<{ placement: Placement }>(`/api/cameras/${id}/placement`, { method: 'PUT', body: JSON.stringify(p) }),
  resetPlacement: (id: string) => req<{ placement: Placement }>(`/api/cameras/${id}/placement`, { method: 'DELETE' }),
  ptzStatus: (id: string) => req<PtzStatus>(`/api/cameras/${id}/ptz`),
  ptz: (id: string, body: Record<string, unknown>) =>
    req<{ ok: boolean }>(`/api/cameras/${id}/ptz`, { method: 'POST', body: JSON.stringify(body) }),
  search: (target: SearchTarget) => req<SearchSummary>('/api/searches', { method: 'POST', body: JSON.stringify({ target }) }),
  searches: () => req<{ searches: SearchSummary[]; total_size: number }>('/api/searches'),
  searchDetail: (id: string) => req<SearchDetail>(`/api/searches/${id}`),
  searchImage: (id: string, cam: string) => `/api/searches/${id}/${cam}.jpg`,
  reanalyze: (id: string, worker?: string) =>
    req<SearchSummary>(`/api/searches/${id}/reanalyze`, { method: 'POST', body: JSON.stringify({ worker }) }),
  setManual: (id: string, cam: string, entries: ManualEntry[]) =>
    req<SearchDetail>(`/api/searches/${id}/manual/${cam}`, { method: 'PUT', body: JSON.stringify({ entries }) }),
  deleteSearch: (id: string) => req<{ ok: boolean }>(`/api/searches/${id}`, { method: 'DELETE' }),
  detector: () => req<{ workers: DetectorWorker[] }>('/api/detector'),
  calibration: (id: string) => req<{ calibration: Calibration | null }>(`/api/cameras/${id}/calibration`),
  saveCalibration: (id: string, floor: number, points: Calibration['points']) =>
    req<{ calibration: Calibration }>(`/api/cameras/${id}/calibration`, { method: 'PUT', body: JSON.stringify({ floor, points }) }),
  deleteCalibration: (id: string) => req<{ calibration: null }>(`/api/cameras/${id}/calibration`, { method: 'DELETE' }),
  unlock: (id: string, pin: string) =>
    req<{ ok: boolean }>(`/api/cameras/${id}/unlock`, { method: 'POST', body: JSON.stringify({ pin }) }),
  snapshotUrl: (id: string, t: number) => `/api/cameras/${id}/snapshot.jpg?t=${t}`,
  /** WebSocket de go2rtc para un stream (WebRTC/MSE/HLS se negocian por ahí). */
  streamUrl: (stream: string) => {
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    return `${proto}://${location.host}/go2rtc/api/ws?src=${encodeURIComponent(stream)}`;
  },
  hello: (body: { device_id: string; suggested_type: DeviceType; platform: string }) =>
    req<Device>('/api/visitors/hello', { method: 'POST', body: JSON.stringify(body) }),
  setMe: (body: { name?: string | null; person?: string | null; device_type: DeviceType }) =>
    req<Device>('/api/visitors/me', { method: 'PUT', body: JSON.stringify(body) }),
  visitors: () => req<{ devices: Device[]; unknown: Address[]; me: string; people: string[] }>('/api/visitors'),
  editVisitor: (id: string, body: { name?: string | null; person?: string | null; device_type?: DeviceType }) =>
    req<Device>(`/api/visitors/${id}`, { method: 'PUT', body: JSON.stringify(body) }),
  deleteVisitor: (id: string) => req<{ ok: boolean }>(`/api/visitors/${id}`, { method: 'DELETE' }),
  nameIp: (ip: string, body: { name?: string | null; person?: string | null; device_type: DeviceType }) =>
    req<Device>(`/api/visitors/ip/${encodeURIComponent(ip)}`, { method: 'PUT', body: JSON.stringify(body) }),
  deleteIp: (ip: string) => req<{ ok: boolean }>(`/api/visitors/ip/${encodeURIComponent(ip)}`, { method: 'DELETE' }),
  system: () => req<SystemStatus>('/api/system'),
};
