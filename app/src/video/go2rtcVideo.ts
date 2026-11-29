/**
 * Reproductor de go2rtc (video-rtc.js, servido por el propio go2rtc en /go2rtc/).
 *
 * Elige solo el mejor modo que soporte cada dispositivo:
 * - WebRTC (latencia ~0,1-0,3 s): casi todos (Chrome, Safari, Android, iPhone, Firefox).
 * - MSE (MP4 por WebSocket): si WebRTC no conecta (p. ej. una red que bloquea UDP/8555).
 * - HLS: iPhone/iPad con iOS anterior a 17.1 (sin MediaSource).
 * - MJPEG: último recurso.
 * Prueba WebRTC y MSE a la vez y se queda con WebRTC en cuanto llega imagen.
 * Sin audio (media = 'video'): ahorra ancho de banda y evita el problema de tiempos de la Tapo.
 */

export interface DomoVideoElement extends HTMLElement {
  src: string;
  video: HTMLVideoElement | null;
  pc: RTCPeerConnection | null;
  pcState: number;
  wsState: number;
  mseCodecs: string;
  mode: string;
  media: string;
  visibilityCheck: boolean;
}

let loading: Promise<void> | null = null;

export function loadPlayer(): Promise<void> {
  loading ??= import(/* @vite-ignore */ `${location.origin}/go2rtc/video-rtc.js`).then((m) => {
    if (customElements.get('domo-video')) return;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const Base: any = m.VideoRTC;
    class DomoVideo extends Base {
      constructor() {
        super();
        this.mode = 'webrtc,mse,hls,mjpeg';
        this.media = 'video';
        // Solo red local: no hace falta consultar servidores STUN externos.
        this.pcConfig = { bundlePolicy: 'max-bundle', iceServers: [] };
        // Si la pestaña/app pasa a segundo plano, corta el video (ahorra batería y datos).
        this.visibilityCheck = true;
      }
      oninit() {
        super.oninit();
        const v = this.video as HTMLVideoElement;
        v.controls = false;
        v.muted = true;
        v.style.objectFit = 'contain';
        v.style.background = '#000';
      }
    }
    customElements.define('domo-video', DomoVideo as unknown as CustomElementConstructor);
  });
  return loading;
}

export type StreamMode = 'WebRTC' | 'MSE' | 'HLS' | 'MJPEG';

export function activeMode(el: DomoVideoElement): StreamMode | null {
  const v = el.video;
  if (!v) return null;
  if (el.pc && el.pcState === WebSocket.OPEN) return 'WebRTC';
  if (v.src.startsWith('data:application/vnd.apple.mpegurl')) return 'HLS';
  if (el.mseCodecs) return 'MSE';
  if (v.poster) return 'MJPEG';
  return null;
}

export interface VideoStats {
  mode: StreamMode | null;
  /** Cuadros dibujados por segundo en este dispositivo. */
  fps: number | null;
  dropped: number | null;
  width: number;
  height: number;
  /** Solo WebRTC. */
  kbps?: number;
  jitterMs?: number;
  lost?: number;
  rttMs?: number;
}

/** Mide cada segundo lo que se está reproduciendo. Devuelve una función para detener. */
export function watchStats(el: DomoVideoElement, cb: (s: VideoStats) => void): () => void {
  let prev: { t: number; frames: number; dropped: number; bytes?: number; jbd?: number; jbe?: number } | null = null;
  const tick = async () => {
    const v = el.video;
    if (!v) return;
    const mode = activeMode(el);
    const now = performance.now();
    let frames = 0;
    let dropped = 0;
    let bytes: number | undefined;
    let jbd: number | undefined;
    let jbe: number | undefined;
    let lost: number | undefined;
    let rtt: number | undefined;
    if (mode === 'WebRTC' && el.pc) {
      const stats = await el.pc.getStats();
      stats.forEach((r) => {
        if (r.type === 'inbound-rtp' && r.kind === 'video') {
          frames = r.framesDecoded ?? 0;
          dropped = r.framesDropped ?? 0;
          bytes = r.bytesReceived;
          jbd = r.jitterBufferDelay;
          jbe = r.jitterBufferEmittedCount;
          lost = r.packetsLost;
        }
        if (r.type === 'candidate-pair' && r.nominated && r.currentRoundTripTime !== undefined) {
          rtt = r.currentRoundTripTime * 1000;
        }
      });
    } else {
      const q = v.getVideoPlaybackQuality?.();
      frames = q?.totalVideoFrames ?? 0;
      dropped = q?.droppedVideoFrames ?? 0;
    }
    let out: VideoStats = { mode, fps: null, dropped: null, width: v.videoWidth, height: v.videoHeight };
    if (prev && frames >= prev.frames) {
      const dt = (now - prev.t) / 1000;
      out = {
        ...out,
        fps: (frames - prev.frames) / dt,
        dropped: (dropped - prev.dropped) / dt,
        kbps: bytes !== undefined && prev.bytes !== undefined ? ((bytes - prev.bytes) * 8) / dt / 1000 : undefined,
        jitterMs:
          jbd !== undefined && prev.jbd !== undefined && jbe! > prev.jbe!
            ? ((jbd - prev.jbd) / (jbe! - prev.jbe!)) * 1000
            : undefined,
        lost,
        rttMs: rtt,
      };
    }
    prev = { t: now, frames, dropped, bytes, jbd, jbe };
    cb(out);
  };
  const id = window.setInterval(() => void tick(), 1000);
  return () => window.clearInterval(id);
}
