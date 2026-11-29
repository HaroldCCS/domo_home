import { useEffect, useState } from 'react';
import { isIOS, isMobileOrTablet, isStandalone } from '../device';
import { applyUpdate, canPromptInstall, onInstallChange, onUpdate, promptInstall, updateWaiting } from '../pwa';
import { Icon } from './Icon';

/** Hay una versión nueva: no se puede seguir sin actualizar. */
export function UpdateGate() {
  const [show, setShow] = useState(updateWaiting());
  const [busy, setBusy] = useState(false);
  useEffect(() => onUpdate(() => setShow(true)), []);
  if (!show) return null;
  return (
    <div className="gate" role="dialog" aria-modal="true" aria-labelledby="upd-title">
      <div className="gate__card gate__card--center">
        <div className="gate__icon"><Icon name="download" size={30} /></div>
        <h1 id="upd-title">Hay una versión nueva</h1>
        <p>Actualiza para seguir usando Domo Home. Tarda un segundo.</p>
        <button
          className="btn btn--primary btn--lg"
          disabled={busy}
          onClick={() => {
            setBusy(true);
            applyUpdate();
          }}
        >
          {busy ? 'Actualizando…' : 'Actualizar'}
        </button>
      </div>
    </div>
  );
}

/**
 * En celular o tablet hay que instalar la app (pantalla completa, ícono propio, avisos de
 * actualización). Mientras se abra desde el navegador, se muestra esta pantalla.
 */
export function InstallGate() {
  const [canPrompt, setCanPrompt] = useState(canPromptInstall());
  const [installed, setInstalled] = useState(false);
  useEffect(() => onInstallChange(() => setCanPrompt(canPromptInstall())), []);

  if (!isMobileOrTablet() || isStandalone()) return null;
  const ios = isIOS();

  return (
    <div className="gate" role="dialog" aria-modal="true" aria-labelledby="inst-title">
      <div className="gate__card gate__card--center">
        <img src="/icons/icon-192.png" alt="" width={72} height={72} className="gate__app-icon" />
        <h1 id="inst-title">Instala Domo Home</h1>
        {installed ? (
          <p>¡Listo! Ábrela desde el ícono <strong>Domo Home</strong> en tu pantalla de inicio.</p>
        ) : ios ? (
          <>
            <p>En iPhone y iPad se usa como app. Son tres toques:</p>
            <ol className="steps">
              <li>
                Toca <strong>Compartir</strong> <span className="kbd"><Icon name="share" size={16} /></span> en la barra del navegador.
              </li>
              <li>Elige <strong>Agregar a pantalla de inicio</strong>.</li>
              <li>Abre <strong>Domo Home</strong> desde el ícono nuevo.</li>
            </ol>
          </>
        ) : canPrompt ? (
          <>
            <p>En celulares y tablets se usa como app: abre en pantalla completa y se actualiza sola.</p>
            <button
              className="btn btn--primary btn--lg"
              onClick={async () => {
                if (await promptInstall()) setInstalled(true);
              }}
            >
              <Icon name="download" /> Instalar app
            </button>
          </>
        ) : (
          <>
            <p>En celulares y tablets se usa como app:</p>
            <ol className="steps">
              <li>Abre el menú del navegador <span className="kbd">⋮</span>.</li>
              <li>Toca <strong>Instalar app</strong> o <strong>Agregar a pantalla principal</strong>.</li>
              <li>Abre <strong>Domo Home</strong> desde el ícono nuevo.</li>
            </ol>
          </>
        )}
      </div>
    </div>
  );
}
