import { createRoot } from 'react-dom/client';
import App from './App';
import { Monitor } from './components/Monitor';
import { InstallGate } from './components/Gates';
import { isMobileOrTablet, isStandalone } from './device';
import { registerSW } from './pwa';
import './styles.css';

// Sin StrictMode: el doble montaje abriría dos veces cada conexión de video.
registerSW();
// /monitor (o /tv): mosaico a pantalla completa para dejar un TV o monitor vigilando.
const monitor = /^\/(monitor|tv)\/?$/.test(location.pathname);
// Celular o tablet desde el navegador: solo la pantalla de "Instala la app". No se carga nada
// más ni se llama a la API, así no queda registrado como visitante quien no usó la app.
const mustInstall = !monitor && isMobileOrTablet() && !isStandalone();
createRoot(document.getElementById('root')!).render(
  monitor ? <Monitor /> : mustInstall ? <div className="app"><InstallGate /></div> : <App />,
);
