/** Identidad de este navegador para el registro de visitantes (sin usuarios ni claves). */

export type DeviceType = 'celular' | 'pc' | 'tablet';

const KEY = 'domo-home:device-id';
let cached: string | null = null;

function randomId() {
  if (crypto.randomUUID) return crypto.randomUUID().replace(/-/g, '');
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('');
}

/** Identificador persistente del navegador. Si no hay almacenamiento, dura la sesión. */
export function deviceId(): string {
  if (cached) return cached;
  try {
    cached = localStorage.getItem(KEY);
    if (!cached) {
      cached = randomId();
      localStorage.setItem(KEY, cached);
    }
  } catch {
    cached = cached ?? randomId();
  }
  return cached;
}

export function setDeviceId(id: string) {
  cached = id;
  try {
    localStorage.setItem(KEY, id);
  } catch {
    /* sin almacenamiento */
  }
}

/** iPad moderno se presenta como Mac: se distingue por la pantalla táctil. */
export function isIpad() {
  return /iPad/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
}

/** Televisor (LG webOS, Samsung Tizen, Android TV/Google TV, Fire TV…). */
export function isTV() {
  return /Web0S|webOS|SmartTV|SMART-TV|Tizen|BRAVIA|GoogleTV|Android TV|AFT[A-Z]|CrKey|HbbTV/i.test(navigator.userAgent);
}

export function inferDeviceType(): DeviceType {
  const ua = navigator.userAgent;
  if (isTV()) return 'pc'; // pantalla grande: no se le pide instalar la app
  if (isIpad() || /Tablet|Tab\b/.test(ua) || (/Android/.test(ua) && !/Mobile/.test(ua))) return 'tablet';
  if (/iPhone|iPod|Android.*Mobile|Mobile/.test(ua)) return 'celular';
  return 'pc';
}

/** Descripción corta: "iPhone · Safari", "Android · Chrome", "Mac · Chrome"… */
export function platformLabel(): string {
  const ua = navigator.userAgent;
  const os = /Web0S|webOS/i.test(ua)
    ? 'TV LG'
    : /Tizen/i.test(ua)
      ? 'TV Samsung'
      : isTV()
        ? 'TV'
        : isIpad()
    ? 'iPad'
    : /iPhone/.test(ua)
      ? 'iPhone'
      : /Android/.test(ua)
        ? 'Android'
        : /Windows/.test(ua)
          ? 'Windows'
          : /Mac OS X|Macintosh/.test(ua)
            ? 'Mac'
            : /Linux/.test(ua)
              ? 'Linux'
              : 'Otro';
  const browser = /EdgA?\//.test(ua)
    ? 'Edge'
    : /SamsungBrowser/.test(ua)
      ? 'Samsung Internet'
      : /Firefox|FxiOS/.test(ua)
        ? 'Firefox'
        : /CriOS|Chrome/.test(ua)
          ? 'Chrome'
          : /Safari/.test(ua)
            ? 'Safari'
            : 'Navegador';
  return `${os} · ${browser}`;
}

export function isMobileOrTablet() {
  return inferDeviceType() !== 'pc';
}

export function isStandalone() {
  return (
    window.matchMedia('(display-mode: standalone)').matches ||
    (navigator as Navigator & { standalone?: boolean }).standalone === true
  );
}

export function isIOS() {
  return /iPhone|iPod/.test(navigator.userAgent) || isIpad();
}
