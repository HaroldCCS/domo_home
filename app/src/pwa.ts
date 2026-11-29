/**
 * Instalación y actualización de la app (PWA).
 * - Se registra el service worker (solo funciona con HTTPS).
 * - Cuando hay una versión nueva esperando, se avisa a la app (onUpdate) para mostrar el botón
 *   obligatorio "Actualizar"; al pulsarlo se activa y la página se recarga.
 * - En Android/Chrome se guarda el evento de instalación para el botón "Instalar".
 */

type Listener = () => void;

let waiting: ServiceWorker | null = null;
const updateListeners = new Set<Listener>();
const installListeners = new Set<Listener>();
let installEvent: (Event & { prompt: () => Promise<void>; userChoice: Promise<{ outcome: string }> }) | null = null;

export function swSupported() {
  return 'serviceWorker' in navigator && window.isSecureContext;
}

function setWaiting(sw: ServiceWorker | null) {
  waiting = sw;
  if (sw) updateListeners.forEach((l) => l());
}

export function updateWaiting() {
  return !!waiting;
}

export function onUpdate(l: Listener) {
  updateListeners.add(l);
  return () => {
    updateListeners.delete(l);
  };
}

export function applyUpdate() {
  if (!waiting) return location.reload();
  waiting.postMessage('SKIP_WAITING');
}

export function registerSW() {
  if (!swSupported()) return;
  let reloading = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (reloading) return;
    reloading = true;
    location.reload();
  });
  navigator.serviceWorker
    .register('/sw.js')
    .then((reg) => {
      if (reg.waiting && navigator.serviceWorker.controller) setWaiting(reg.waiting);
      reg.addEventListener('updatefound', () => {
        const nw = reg.installing;
        nw?.addEventListener('statechange', () => {
          if (nw.state === 'installed' && navigator.serviceWorker.controller) setWaiting(nw);
        });
      });
      // Buscar versiones nuevas: cada 5 min y cada vez que la app vuelve al frente.
      const check = () => reg.update().catch(() => undefined);
      window.setInterval(check, 5 * 60 * 1000);
      document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && check());
    })
    .catch(() => undefined);

  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    installEvent = e as typeof installEvent;
    installListeners.forEach((l) => l());
  });
  window.addEventListener('appinstalled', () => {
    installEvent = null;
    installListeners.forEach((l) => l());
  });
}

export function canPromptInstall() {
  return !!installEvent;
}

export function onInstallChange(l: Listener) {
  installListeners.add(l);
  return () => {
    installListeners.delete(l);
  };
}

export async function promptInstall(): Promise<boolean> {
  if (!installEvent) return false;
  await installEvent.prompt();
  const choice = await installEvent.userChoice;
  installEvent = null;
  return choice.outcome === 'accepted';
}
