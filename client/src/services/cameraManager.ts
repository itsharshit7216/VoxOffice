import type { RoomRealtimeClient } from './roomClient';

export interface CameraDeviceInfo {
  deviceId: string;
  label: string;
}

interface CameraPeerEntry {
  pc: RTCPeerConnection;
  pendingCandidates: RTCIceCandidateInit[];
}

export function describeCameraError(err: unknown): {
  message: string;
  isPermissionDenied: boolean;
} {
  const e = err as { name?: string; message?: string } | null;
  const name = e?.name || '';
  if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
    return {
      message: 'Camera permission was denied. Allow camera access in your browser settings.',
      isPermissionDenied: true,
    };
  }
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
    return {
      message: 'No camera detected on this device.',
      isPermissionDenied: false,
    };
  }
  if (name === 'NotReadableError' || name === 'TrackStartError') {
    return {
      message: 'Camera is currently in use by another app or tab.',
      isPermissionDenied: false,
    };
  }
  return {
    message: e?.message || 'Unable to access camera.',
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

export class CameraManager {
  private client: RoomRealtimeClient;
  private selfId: string;
  private localStream: MediaStream | null = null;
  // Separate outgoing and incoming peer connections so two-way camera video never clobbers itself
  // and stopping your own camera keeps remote participants' videos visible.
  private sendPeers = new Map<string, CameraPeerEntry>();
  private recvPeers = new Map<string, CameraPeerEntry>();
  private onLocalStream?: (stream: MediaStream | null) => void;
  private onRemoteStream?: (userId: string, stream: MediaStream | null) => void;

  constructor(
    client: RoomRealtimeClient,
    selfId: string,
    callbacks: {
      onLocalStream?: (stream: MediaStream | null) => void;
      onRemoteStream?: (userId: string, stream: MediaStream | null) => void;
    }
  ) {
    this.client = client;
    this.selfId = selfId;
    this.onLocalStream = callbacks.onLocalStream;
    this.onRemoteStream = callbacks.onRemoteStream;
  }

  public isActive(): boolean {
    return Boolean(this.localStream);
  }

  public async startCamera(peerIds: string[], deviceId?: string): Promise<boolean> {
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

    for (const peerId of peerIds) {
      if (peerId !== this.selfId) {
        await this.sendOfferToPeer(peerId, stream);
      }
    }
    return true;
  }

  public async switchDevice(deviceId: string, peerIds: string[]): Promise<void> {
    if (!this.localStream) return;
    await this.startCamera(peerIds, deviceId);
  }

  public connectToPeers(peerIds: string[]): void {
    const stream = this.localStream;
    if (!stream) return;
    for (const peerId of peerIds) {
      if (peerId === this.selfId || this.sendPeers.has(peerId)) continue;
      void this.sendOfferToPeer(peerId, stream);
    }
  }

  public async handlePeerJoined(peerId: string): Promise<void> {
    if (!this.localStream || peerId === this.selfId) return;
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
      type?: 'offer' | 'answer' | 'ice';
      sdp?: RTCSessionDescriptionInit;
      candidate?: RTCIceCandidateInit;
    };
    if (signal?.channel !== 'camera') return;

    if (signal.type === 'offer' && signal.sdp) {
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
    this.stopCamera();
    this.closeAllRecvPeers();
  }
}
