import { useEffect, useState } from 'react';
import { api, type SystemStatus } from '../api';

const GB = 1024 ** 3;
const MB = 1024 ** 2;

function fmtBytes(b: number | null | undefined) {
  if (b == null) return '—';
  if (b >= GB) return `${(b / GB).toFixed(1)} GB`;
  return `${Math.round(b / MB)} MB`;
}
function fmtBps(b: number | null | undefined) {
  if (b == null) return '—';
  if (b >= 1e9) return `${(b / 1e9).toFixed(2)} Gbps`;
  if (b >= 1e6) return `${(b / 1e6).toFixed(1)} Mbps`;
  return `${Math.round(b / 1e3)} kbps`;
}
function fmtDur(s: number) {
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  return d ? `${d} d ${h} h` : `${h} h ${m} min`;
}

/**
 * Barra de uso: la parte de Domo Home (color) dentro del total usado (gris) sobre el límite.
 */
function Meter({ app, total, limit, label, value, hint }: {
  app: number;
  total: number;
  limit: number;
  label: string;
  value: string;
  hint?: string;
}) {
  const pa = Math.min(100, (app / limit) * 100);
  const pt = Math.min(100, (total / limit) * 100);
  const level = pt > 85 ? 'bad' : pt > 65 ? 'warn' : 'ok';
  return (
    <div className="meter">
      <div className="meter__head">
        <span>{label}</span>
        <strong>{value}</strong>
      </div>
      <div className={`meter__bar meter__bar--${level}`} role="img" aria-label={`${label}: ${value}`}>
        <span className="meter__total" style={{ width: `${pt}%` }} />
        <span className="meter__app" style={{ width: `${pa}%` }} />
      </div>
      {hint && <small className="muted">{hint}</small>}
    </div>
  );
}

export function ServerView() {
  const [s, setS] = useState<SystemStatus | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    const load = () =>
      api
        .system()
        .then((x) => {
          if (x && x.cpu) setS(x);
          setError('');
        })
        .catch((e) => setError(e.message));
    load();
    const t = window.setInterval(() => document.visibilityState === 'visible' && load(), 3000);
    return () => window.clearInterval(t);
  }, []);

  if (error && !s) return <p className="muted">No se pudo leer el servidor: {error}</p>;
  if (!s) return <p className="muted">Midiendo… (tarda unos segundos)</p>;

  const temps = Object.entries(s.temps);
  const maxTemp = temps.length ? Math.max(...temps.map(([, t]) => t)) : null;

  return (
    <div className="server">
      <p className="muted">
        <span className="legend legend--app" /> Domo Home &nbsp; <span className="legend legend--total" /> todo el servidor &nbsp; · barra completa
        = límite del equipo. Se actualiza cada 3 s.
      </p>

      <section className="panel">
        <h3>Procesador</h3>
        <Meter
          label={`CPU (${s.cpu.model}, ${s.cpu.cores} hilos)`}
          app={s.cpu.app}
          total={s.cpu.total}
          limit={100}
          value={`${s.cpu.app.toFixed(1)}% app · ${s.cpu.total.toFixed(0)}% total`}
          hint={`Carga promedio 1/5/15 min: ${s.cpu.load.map((l) => l.toFixed(2)).join(' / ')} (sobre ${s.cpu.cores})`}
        />
        <Meter
          label={`Memoria RAM (${fmtBytes(s.mem.total)})`}
          app={s.mem.app}
          total={s.mem.used}
          limit={s.mem.total}
          value={`${fmtBytes(s.mem.app)} app · ${fmtBytes(s.mem.used)} total`}
          hint={`Swap: ${fmtBytes(s.mem.swap_used)} de ${fmtBytes(s.mem.swap_total)}`}
        />
        <table className="tbl">
          <thead>
            <tr>
              <th>Servicio</th>
              <th>CPU</th>
              <th>RAM</th>
            </tr>
          </thead>
          <tbody>
            {s.services.map((x) => (
              <tr key={x.name}>
                <td>{x.label}</td>
                <td>{x.cpu == null ? '—' : `${x.cpu.toFixed(1)}%`}</td>
                <td>{fmtBytes(x.mem)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      <section className="panel">
        <h3>Red</h3>
        {s.net.ifaces.map((i) => {
          const limit = i.link_bps ?? 150e6;
          const isWifi = i.name.startsWith('wl');
          return (
            <Meter
              key={i.name}
              label={`${isWifi ? 'Wifi' : i.name.startsWith('tailscale') ? 'Tailscale' : 'Cable'} (${i.name})${i.up ? '' : ' · desconectado'}`}
              app={0}
              total={i.rx_bps + i.tx_bps}
              limit={limit}
              value={`↓ ${fmtBps(i.rx_bps)} · ↑ ${fmtBps(i.tx_bps)}`}
              hint={
                isWifi
                  ? `Señal ${i.wifi_signal_dbm ?? '—'} dBm · calidad ${i.wifi_quality ?? '—'}/70 · límite estimado ${fmtBps(limit)}`
                  : `Enlace de ${fmtBps(i.link_bps)}`
              }
            />
          );
        })}
        <Meter
          label="Video de Domo Home"
          app={s.net.video_in_bps + s.net.video_out_bps}
          total={s.net.ifaces.reduce((a, i) => a + i.rx_bps + i.tx_bps, 0)}
          limit={s.net.ifaces.find((i) => i.name === 'enp4s0')?.link_bps ?? 1e9}
          value={`↓ cámaras ${fmtBps(s.net.video_in_bps)} · ↑ a pantallas ${fmtBps(s.net.video_out_bps)}`}
          hint="Lo que recibe de las cámaras (siempre conectadas las del DVR) y lo que envía a quienes están mirando."
        />
        <table className="tbl">
          <thead>
            <tr>
              <th>Stream</th>
              <th>Mirando</th>
              <th>Recibido</th>
            </tr>
          </thead>
          <tbody>
            {Object.entries(s.net.streams).map(([k, v]) => (
              <tr key={k}>
                <td>{k}</td>
                <td>{v.viewers}</td>
                <td>{fmtBytes(v.recv)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      <section className="panel">
        <h3>Disco y equipo</h3>
        <Meter
          label={`Disco (${fmtBytes(s.disk.total)})`}
          app={s.disk.app}
          total={s.disk.used}
          limit={s.disk.total}
          value={`${fmtBytes(s.disk.app)} app · ${fmtBytes(s.disk.used)} usado · ${fmtBytes(s.disk.free)} libre`}
        />
        {maxTemp !== null && (
          <Meter
            label="Temperatura"
            app={0}
            total={maxTemp}
            limit={100}
            value={temps.map(([k, t]) => `${k.replace('x86_pkg_temp', 'CPU').replace('acpitz', 'placa')} ${t.toFixed(0)}°C`).join(' · ')}
            hint="El i3-4030U se protege solo cerca de 100 °C; por encima de 80 °C conviene revisar ventilación."
          />
        )}
        <dl className="kv">
          {s.battery && (
            <>
              <dt>Batería</dt>
              <dd>
                {s.battery.capacity}% · {s.battery.status === 'Charging' ? 'cargando' : s.battery.status === 'Full' ? 'llena' : s.battery.status === 'Discharging' ? 'descargando (¿sin corriente?)' : s.battery.status}
              </dd>
            </>
          )}
          <dt>Encendido hace</dt>
          <dd>{fmtDur(s.uptime)}</dd>
        </dl>
      </section>
    </div>
  );
}
