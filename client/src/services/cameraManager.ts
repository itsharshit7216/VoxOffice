import type { RoomRealtimeClient } from './roomClient';

export interface CameraDeviceInfo {
  deviceId: string;
  label: string;
}

export type VideoQualityTier = 'high' | 'medium' | 'low';

export interface VideoQualityProfile {
  tier: VideoQualityTier;
  shortLabel: string;
  label: string;
  maxBitrate: number;
  maxFramerate: number;
  scaleResolutionDownBy: number;
}

export const VIDEO_QUALITY_PROFILES: Record<VideoQualityTier, VideoQualityProfile> = {
  high: {
    tier: 'high',
    shortLabel: '360p',
    label: 'Standard (360p · 24fps)',
    maxBitrate: 450_000,
    maxFramerate: 24,
    scaleResolutionDownBy: 1,
  },
  medium: {
    tier: 'medium',
    shortLabel: '240p',
    label: 'Balanced (240p · 15fps)',
    maxBitrate: 200_000,
    maxFramerate: 15,
    scaleResolutionDownBy: 1.5,
  },
  low: {
    tier: 'low',
    shortLabel: '180p',
    label: 'Data Saver (180p · 10fps)',
    maxBitrate: 90_000,
    maxFramerate: 10,
    scaleResolutionDownBy: 2,
  },
};

export interface NetworkQualityMetrics {
  rttMs?: number | null;
  packetLossRatio?: number | null;
  effectiveType?: string | null;
  saveData?: boolean;
  downlinkMbps?: number | null;
}

const TIER_RANK: Record<VideoQualityTier, number> = {
  low: 0,
  medium: 1,
  high: 2,
};

export function selectQualityTier(metrics: NetworkQualityMetrics): {
  tier: VideoQualityTier;
  reason: string | null;
} {
  if (metrics.saveData) {
    return { tier: 'low', reason: 'Data saver enabled' };
  }
  const eff = (metrics.effectiveType || '').toLowerCase();
  if (eff === 'slow-2g' || eff === '2g') {
    return { tier: 'low', reason: `Slow network (${eff})` };
  }
  if (typeof metrics.packetLossRatio === 'number' && metrics.packetLossRatio >= 0.08) {
    return { tier: 'low', reason: 'High packet loss' };
  }
  if (typeof metrics.rttMs === 'number' && metrics.rttMs >= 450) {
    return { tier: 'low', reason: 'High latency' };
  }
  if (
    typeof metrics.downlinkMbps === 'number' &&
    metrics.downlinkMbps > 0 &&
    metrics.downlinkMbps < 0.7
  ) {
    return { tier: 'low', reason: 'Low bandwidth' };
  }

  if (eff === '3g') {
    return { tier: 'medium', reason: '3G connection' };
  }
  if (typeof metrics.packetLossRatio === 'number' && metrics.packetLossRatio >= 0.03) {
    return { tier: 'medium', reason: 'Moderate packet loss' };
  }
  if (typeof metrics.rttMs === 'number' && metrics.rttMs >= 220) {
    return { tier: 'medium', reason: 'Elevated latency' };
  }
  if (
    typeof metrics.downlinkMbps === 'number' &&
    metrics.downlinkMbps > 0 &&
    metrics.downlinkMbps < 1.8
  ) {
    return { tier: 'medium', reason: 'Limited bandwidth' };
  }

  return { tier: 'high', reason: null };
}

interface NetworkInformationLike {
  effectiveType?: string;
  downlink?: number;
  rtt?: number;
  saveData?: boolean;
  addEventListener?: (type: string, listener: () => void) => void;
  removeEventListener?: (type: string, listener: () => void) => void;
}

interface CameraPeerEntry {
  pc: RTCPeerConnection;
  pendingCandidates: RTCIceCandidateInit[];
  lastPacketsLost?: number;
  lastPacketsSent?: number;
}

export function describeCameraError(err: unknown): {
  code: string;
  message: string;
  isPermissionDenied: boolean;
} {
  if (
    typeof window !== 'undefined' &&
    (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia)
  ) {
    return {
      code: 'InsecureContext',
      message: 'Camera access requires HTTPS or http://localhost in Chrome or Edge.',
      isPermissionDenied: true,
    };
  }

  const e = err as { name?: string; message?: string } | null;
  const name = e?.name || 'UnknownError';
  const rawMessage = e?.message || '';
  const suffix = rawMessage ? ` (${name}: ${rawMessage})` : ` (${name})`;
  const appOrigin =
    typeof window !== 'undefined' && window.location?.origin
      ? window.location.origin
      : 'this app';

  if (name === 'NotAllowedError' || name === 'PermissionDeniedError' || name === 'SecurityError') {
    return {
      code: name,
      message: `Camera permission was denied${suffix}. Click Allow in your browser address bar, check your device Privacy → Camera settings, or open ${appOrigin} in standalone Chrome/Edge if using an embedded preview.`,
      isPermissionDenied: true,
    };
  }
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
    return {
      code: name,
      message: `No camera was found on this device${suffix}. Connect a webcam or enable your camera in system settings, then retry.`,
      isPermissionDenied: false,
    };
  }
  if (name === 'NotReadableError' || name === 'TrackStartError') {
    return {
      code: name,
      message: `Camera is busy or blocked by another app${suffix}. Close other apps or browser tabs using the camera, then retry.`,
      isPermissionDenied: false,
    };
  }
  if (name === 'OverconstrainedError' || name === 'ConstraintNotSatisfiedError') {
    return {
      code: name,
      message: `Selected camera configuration is unsupported${suffix}. Switched back to System default.`,
      isPermissionDenied: false,
    };
  }
  if (name === 'NotSupportedError') {
    return {
      code: name,
      message: `Camera capture is not supported in this browser view${suffix}. Open ${appOrigin} in standalone Chrome or Edge to turn on your camera.`,
      isPermissionDenied: false,
    };
  }
  return {
    code: name,
    message: `Unable to start camera${suffix}. Check your camera connection and retry.`,
    isPermissionDenied: false,
  };
}

export async function acquireCameraStream(deviceId?: string): Promise<{
  stream: MediaStream;
  usedFallbackDefault: boolean;
}> {
  if (!navigator.mediaDevices?.getUserMedia) {
    throw new Error('Camera capture is not supported in this browser.');
  }
  const baseVideo: MediaTrackConstraints = {
    width: { ideal: 640 },
    height: { ideal: 360 },
    frameRate: { ideal: 24, max: 30 },
  };
  if (deviceId) {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { ...baseVideo, deviceId: { exact: deviceId } },
        audio: false,
      });
      return { stream, usedFallbackDefault: false };
    } catch {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: baseVideo,
        audio: false,
      });
      return { stream, usedFallbackDefault: true };
    }
  }
  const stream = await navigator.mediaDevices.getUserMedia({
    video: baseVideo,
    audio: false,
  });
  return { stream, usedFallbackDefault: false };
}

export async function listCameraDevices(): Promise<CameraDeviceInfo[]> {
  if (!navigator.mediaDevices?.enumerateDevices) return [];
  const all = await navigator.mediaDevices.enumerateDevices();
  return all
    .filter((d) => d.kind === 'videoinput')
    .map((d, idx) => ({
      deviceId: d.deviceId,
      label: d.label || `Camera ${idx + 1}`,
    }));
}

const STATS_INTERVAL_MS = 4_000;
const UPGRADE_HEALTHY_SAMPLES_REQUIRED = 3;

export class CameraManager {
  private client: RoomRealtimeClient;
  private selfId: string;
  private localStream: MediaStream | null = null;
  // Separate outgoing and incoming peer connections so two-way camera video never clobbers itself
  // and stopping your own camera keeps remote participants' videos visible.
  private sendPeers = new Map<string, CameraPeerEntry>();
  private recvPeers = new Map<string, CameraPeerEntry>();
  private audioOnly = false;
  private qualityTier: VideoQualityTier = 'high';
  private healthyStreak = 0;
  private monitorTimer: ReturnType<typeof setInterval> | null = null;
  private onLocalStream?: (stream: MediaStream | null) => void;
  private onRemoteStream?: (userId: string, stream: MediaStream | null) => void;
  private onQualityChange?: (tier: VideoQualityTier, reason: string | null) => void;

  constructor(
    client: RoomRealtimeClient,
    selfId: string,
    callbacks: {
      onLocalStream?: (stream: MediaStream | null) => void;
      onRemoteStream?: (userId: string, stream: MediaStream | null) => void;
      onQualityChange?: (tier: VideoQualityTier, reason: string | null) => void;
    }
  ) {
    this.client = client;
    this.selfId = selfId;
    this.onLocalStream = callbacks.onLocalStream;
    this.onRemoteStream = callbacks.onRemoteStream;
    this.onQualityChange = callbacks.onQualityChange;

    const conn = this.getNetworkConnection();
    if (conn) {
      this.applyNetworkMetrics(this.readConnectionMetrics(conn));
      conn.addEventListener?.('change', this.handleNetworkConnectionChange);
    }
  }

  public isActive(): boolean {
    return Boolean(this.localStream);
  }

  public isAudioOnly(): boolean {
    return this.audioOnly;
  }

  public getQualityTier(): VideoQualityTier {
    return this.qualityTier;
  }

  public setAudioOnly(enabled: boolean, activeVideoPeerIds: string[] = []): void {
    if (this.audioOnly === enabled) return;
    this.audioOnly = enabled;
    if (enabled) {
      this.stopCamera();
      this.closeAllRecvPeers();
      return;
    }
    // Request fresh camera offers from peers whose video is already active
    for (const peerId of activeVideoPeerIds) {
      if (peerId !== this.selfId && !this.recvPeers.has(peerId)) {
        this.client.sendWebRtcSignal(peerId, {
          channel: 'camera',
          role: 'rx',
          type: 'request-offer',
        });
      }
    }
  }

  public applyNetworkMetrics(metrics: NetworkQualityMetrics): VideoQualityTier {
    const decision = selectQualityTier(metrics);
    const currentRank = TIER_RANK[this.qualityTier];
    const nextRank = TIER_RANK[decision.tier];

    if (nextRank < currentRank) {
      // Downgrade immediately on slow/lossy networks so voice and slides stay smooth
      this.healthyStreak = 0;
      this.setQualityTier(decision.tier, decision.reason);
    } else if (nextRank > currentRank) {
      // Require consecutive healthy samples before stepping back up to avoid flapping
      this.healthyStreak += 1;
      if (this.healthyStreak >= UPGRADE_HEALTHY_SAMPLES_REQUIRED) {
        this.healthyStreak = 0;
        const stepUp: VideoQualityTier = currentRank === 0 ? 'medium' : 'high';
        this.setQualityTier(stepUp, null);
      }
    } else {
      this.healthyStreak = 0;
    }
    return this.qualityTier;
  }

  public async startCamera(peerIds: string[], deviceId?: string): Promise<boolean> {
    if (this.audioOnly) return false;
    const { stream } = await acquireCameraStream(deviceId);
    this.stopLocalOnly();
    this.closeAllSendPeers();
    this.localStream = stream;

    const [videoTrack] = stream.getVideoTracks();
    if (videoTrack) {
      videoTrack.onended = () => {
        this.stopCamera();
      };
    }

    this.onLocalStream?.(stream);
    this.client.sendCameraState(true);
    this.startQualityMonitor();

    for (const peerId of peerIds) {
      if (peerId !== this.selfId) {
        await this.sendOfferToPeer(peerId, stream);
      }
    }
    return true;
  }

  public async switchDevice(deviceId: string, peerIds: string[]): Promise<void> {
    if (!this.localStream || this.audioOnly) return;
    await this.startCamera(peerIds, deviceId);
  }

  public connectToPeers(peerIds: string[]): void {
    const stream = this.localStream;
    if (!stream || this.audioOnly) return;
    for (const peerId of peerIds) {
      if (peerId === this.selfId || this.sendPeers.has(peerId)) continue;
      void this.sendOfferToPeer(peerId, stream);
    }
  }

  public async handlePeerJoined(peerId: string): Promise<void> {
    if (!this.localStream || this.audioOnly || peerId === this.selfId) return;
    await this.sendOfferToPeer(peerId, this.localStream);
  }

  public handleRemoteCameraOff(peerId: string): void {
    const recvEntry = this.recvPeers.get(peerId);
    if (recvEntry) {
      recvEntry.pc.close();
      this.recvPeers.delete(peerId);
    }
    this.onRemoteStream?.(peerId, null);
  }

  public handlePeerLeft(peerId: string): void {
    const sendEntry = this.sendPeers.get(peerId);
    if (sendEntry) {
      sendEntry.pc.close();
      this.sendPeers.delete(peerId);
    }
    this.handleRemoteCameraOff(peerId);
  }

  public stopCamera(): void {
    this.stopQualityMonitor();
    const hadStream = Boolean(this.localStream);
    this.stopLocalOnly();
    this.closeAllSendPeers();
    this.onLocalStream?.(null);
    if (hadStream) {
      this.client.sendCameraState(false);
    }
  }

  public async handleSignal(fromUserId: string, rawSignal: unknown): Promise<void> {
    const signal = rawSignal as {
      channel?: string;
      role?: 'tx' | 'rx';
      type?: 'offer' | 'answer' | 'ice' | 'request-offer';
      sdp?: RTCSessionDescriptionInit;
      candidate?: RTCIceCandidateInit;
    };
    if (signal?.channel !== 'camera') return;

    if (signal.type === 'request-offer') {
      if (this.localStream && !this.audioOnly) {
        await this.sendOfferToPeer(fromUserId, this.localStream);
      }
      return;
    }

    if (signal.type === 'offer' && signal.sdp) {
      // Drop incoming video offers in audio-only mode to save download bandwidth
      if (this.audioOnly) return;
      const existing = this.recvPeers.get(fromUserId);
      if (existing) {
        existing.pc.close();
        this.recvPeers.delete(fromUserId);
      }
      const entry = this.createRecvPeer(fromUserId);
      await entry.pc.setRemoteDescription(new RTCSessionDescription(signal.sdp));
      for (const candidate of entry.pendingCandidates) {
        await entry.pc.addIceCandidate(new RTCIceCandidate(candidate));
      }
      entry.pendingCandidates = [];
      const answer = await entry.pc.createAnswer();
      await entry.pc.setLocalDescription(answer);
      this.client.sendWebRtcSignal(fromUserId, {
        channel: 'camera',
        role: 'rx',
        type: 'answer',
        sdp: answer,
      });
    } else if (signal.type === 'answer' && signal.sdp) {
      const entry = this.sendPeers.get(fromUserId);
      if (!entry) return;
      await entry.pc.setRemoteDescription(new RTCSessionDescription(signal.sdp));
      for (const candidate of entry.pendingCandidates) {
        await entry.pc.addIceCandidate(new RTCIceCandidate(candidate));
      }
      entry.pendingCandidates = [];
    } else if (signal.type === 'ice' && signal.candidate) {
      if (this.audioOnly && signal.role !== 'rx') return;
      // Candidates from remote sender ('tx') belong to our recvPeer; candidates from remote receiver ('rx') belong to our sendPeer.
      const map = signal.role === 'rx' ? this.sendPeers : this.recvPeers;
      const entry = map.get(fromUserId);
      if (!entry) return;
      if (entry.pc.remoteDescription) {
        await entry.pc.addIceCandidate(new RTCIceCandidate(signal.candidate));
      } else {
        entry.pendingCandidates.push(signal.candidate);
      }
    }
  }

  private setQualityTier(nextTier: VideoQualityTier, reason: string | null): void {
    if (this.qualityTier === nextTier) return;
    this.qualityTier = nextTier;
    this.onQualityChange?.(nextTier, reason);
    for (const entry of this.sendPeers.values()) {
      void this.applyQualityToPeer(entry.pc, nextTier);
    }
  }

  private async applyQualityToPeer(
    pc: RTCPeerConnection,
    tier: VideoQualityTier
  ): Promise<void> {
    if (typeof pc.getSenders !== 'function') return;
    const profile = VIDEO_QUALITY_PROFILES[tier];
    for (const sender of pc.getSenders()) {
      if (sender.track?.kind !== 'video') continue;
      try {
        if (typeof sender.getParameters !== 'function' || typeof sender.setParameters !== 'function') {
          continue;
        }
        const params = sender.getParameters();
        const encodings: RTCRtpEncodingParameters[] =
          Array.isArray(params.encodings) && params.encodings.length > 0
            ? params.encodings
            : [{}];
        encodings[0] = {
          ...encodings[0],
          maxBitrate: profile.maxBitrate,
          maxFramerate: profile.maxFramerate,
          scaleResolutionDownBy: profile.scaleResolutionDownBy,
        };
        await sender.setParameters({
          ...params,
          encodings,
        });
      } catch {
        // Older browsers may reject individual encoding constraints
      }
    }
  }

  private getNetworkConnection(): NetworkInformationLike | null {
    const nav = typeof navigator !== 'undefined' ? (navigator as Navigator & { connection?: NetworkInformationLike }) : null;
    return nav?.connection ?? null;
  }

  private readConnectionMetrics(conn: NetworkInformationLike): NetworkQualityMetrics {
    return {
      effectiveType: conn.effectiveType ?? null,
      downlinkMbps: typeof conn.downlink === 'number' ? conn.downlink : null,
      rttMs: typeof conn.rtt === 'number' ? conn.rtt : null,
      saveData: Boolean(conn.saveData),
    };
  }

  private handleNetworkConnectionChange = (): void => {
    const conn = this.getNetworkConnection();
    if (!conn) return;
    this.applyNetworkMetrics(this.readConnectionMetrics(conn));
  };

  private startQualityMonitor(): void {
    if (this.monitorTimer) return;
    this.monitorTimer = setInterval(() => {
      void this.sampleOutboundQuality();
    }, STATS_INTERVAL_MS);
  }

  private stopQualityMonitor(): void {
    if (this.monitorTimer) {
      clearInterval(this.monitorTimer);
      this.monitorTimer = null;
    }
  }

  private async sampleOutboundQuality(): Promise<void> {
    const conn = this.getNetworkConnection();
    const baseMetrics = conn ? this.readConnectionMetrics(conn) : {};

    let worstRttMs: number | null = typeof baseMetrics.rttMs === 'number' ? baseMetrics.rttMs : null;
    let worstLossRatio: number | null = null;

    for (const entry of this.sendPeers.values()) {
      if (typeof entry.pc.getStats !== 'function') continue;
      try {
        const stats = await entry.pc.getStats();
        let packetsSent: number | undefined;
        let packetsLost: number | undefined;
        stats.forEach((report) => {
          const r = report as {
            type?: string;
            kind?: string;
            mediaType?: string;
            roundTripTime?: number;
            packetsSent?: number;
            packetsLost?: number;
          };
          const isVideo = !r.kind && !r.mediaType ? true : r.kind === 'video' || r.mediaType === 'video';
          if (r.type === 'outbound-rtp' && isVideo && typeof r.packetsSent === 'number') {
            packetsSent = r.packetsSent;
          }
          if (r.type === 'remote-inbound-rtp' && isVideo) {
            if (typeof r.roundTripTime === 'number' && Number.isFinite(r.roundTripTime)) {
              const rttMs = r.roundTripTime * 1000;
              worstRttMs = worstRttMs === null ? rttMs : Math.max(worstRttMs, rttMs);
            }
            if (typeof r.packetsLost === 'number') {
              packetsLost = r.packetsLost;
            }
          }
        });

        if (packetsSent !== undefined && packetsLost !== undefined) {
          if (entry.lastPacketsSent !== undefined && entry.lastPacketsLost !== undefined) {
            const deltaSent = packetsSent - entry.lastPacketsSent;
            const deltaLost = Math.max(0, packetsLost - entry.lastPacketsLost);
            if (deltaSent > 0) {
              const ratio = deltaLost / (deltaSent + deltaLost);
              worstLossRatio = worstLossRatio === null ? ratio : Math.max(worstLossRatio, ratio);
            }
          }
          entry.lastPacketsSent = packetsSent;
          entry.lastPacketsLost = packetsLost;
        }
      } catch {
        // ignore transient getStats errors
      }
    }

    this.applyNetworkMetrics({
      ...baseMetrics,
      rttMs: worstRttMs,
      packetLossRatio: worstLossRatio,
    });
  }

  private createSendPeer(peerId: string): CameraPeerEntry {
    const pc = new RTCPeerConnection({
      iceServers: [{ urls: 'stun:stun.l.google.com:19302' }],
    });
    const entry: CameraPeerEntry = { pc, pendingCandidates: [] };
    this.sendPeers.set(peerId, entry);

    pc.onicecandidate = (evt) => {
      if (evt.candidate) {
        this.client.sendWebRtcSignal(peerId, {
          channel: 'camera',
          role: 'tx',
          type: 'ice',
          candidate: evt.candidate.toJSON(),
        });
      }
    };

    return entry;
  }

  private createRecvPeer(peerId: string): CameraPeerEntry {
    const pc = new RTCPeerConnection({
      iceServers: [{ urls: 'stun:stun.l.google.com:19302' }],
    });
    const entry: CameraPeerEntry = { pc, pendingCandidates: [] };
    this.recvPeers.set(peerId, entry);

    pc.onicecandidate = (evt) => {
      if (evt.candidate) {
        this.client.sendWebRtcSignal(peerId, {
          channel: 'camera',
          role: 'rx',
          type: 'ice',
          candidate: evt.candidate.toJSON(),
        });
      }
    };

    pc.ontrack = (evt) => {
      if (this.audioOnly) return;
      const stream = evt.streams[0] || new MediaStream([evt.track]);
      this.onRemoteStream?.(peerId, stream);
      evt.track.onended = () => {
        this.onRemoteStream?.(peerId, null);
      };
    };

    return entry;
  }

  private async sendOfferToPeer(peerId: string, stream: MediaStream): Promise<void> {
    const existing = this.sendPeers.get(peerId);
    if (existing) {
      existing.pc.close();
      this.sendPeers.delete(peerId);
    }
    const entry = this.createSendPeer(peerId);
    for (const track of stream.getVideoTracks()) {
      entry.pc.addTrack(track, stream);
    }
    await this.applyQualityToPeer(entry.pc, this.qualityTier);
    try {
      const offer = await entry.pc.createOffer();
      await entry.pc.setLocalDescription(offer);
      this.client.sendWebRtcSignal(peerId, {
        channel: 'camera',
        role: 'tx',
        type: 'offer',
        sdp: offer,
      });
    } catch {
      // ignore peer negotiation error
    }
  }

  private closeAllSendPeers(): void {
    for (const [peerId, entry] of this.sendPeers.entries()) {
      entry.pc.close();
      this.sendPeers.delete(peerId);
    }
  }

  private closeAllRecvPeers(): void {
    for (const [peerId, entry] of this.recvPeers.entries()) {
      entry.pc.close();
      this.recvPeers.delete(peerId);
      this.onRemoteStream?.(peerId, null);
    }
  }

  private stopLocalOnly(): void {
    if (this.localStream) {
      for (const track of this.localStream.getTracks()) {
        track.stop();
      }
      this.localStream = null;
    }
  }

  public destroy(): void {
    this.stopQualityMonitor();
    const conn = this.getNetworkConnection();
    conn?.removeEventListener?.('change', this.handleNetworkConnectionChange);
    this.stopCamera();
    this.closeAllRecvPeers();
  }
}
