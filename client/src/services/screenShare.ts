import type { RoomRealtimeClient } from './roomClient';

interface ScreenPeerEntry {
  pc: RTCPeerConnection;
  pendingCandidates: RTCIceCandidateInit[];
}

export class ScreenShareManager {
  private client: RoomRealtimeClient;
  private selfId: string;
  private localStream: MediaStream | null = null;
  private peers = new Map<string, ScreenPeerEntry>();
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

  public async startShare(peerIds: string[]): Promise<boolean> {
    if (!navigator.mediaDevices?.getDisplayMedia) {
      throw new Error('Screen sharing is not supported in this browser.');
    }

    const stream = await navigator.mediaDevices.getDisplayMedia({
      video: true,
      audio: false,
    });

    this.stopLocalOnly();
    this.localStream = stream;

    const [videoTrack] = stream.getVideoTracks();
    if (videoTrack) {
      videoTrack.onended = () => {
        this.stopShare();
      };
    }

    this.onLocalStream?.(stream);
    this.client.sendScreenShareState(true);

    for (const peerId of peerIds) {
      if (peerId !== this.selfId) {
        await this.sendOfferToPeer(peerId, stream);
      }
    }
    return true;
  }

  public async handlePeerJoined(peerId: string): Promise<void> {
    if (!this.localStream || peerId === this.selfId) return;
    await this.sendOfferToPeer(peerId, this.localStream);
  }

  public handlePeerLeft(peerId: string): void {
    const entry = this.peers.get(peerId);
    if (entry) {
      entry.pc.close();
      this.peers.delete(peerId);
    }
    this.onRemoteStream?.(peerId, null);
  }

  public stopShare(): void {
    const hadStream = Boolean(this.localStream);
    this.stopLocalOnly();
    for (const [peerId, entry] of this.peers.entries()) {
      entry.pc.close();
      this.peers.delete(peerId);
    }
    this.onLocalStream?.(null);
    if (hadStream) {
      this.client.sendScreenShareState(false);
    }
  }

  public async handleSignal(fromUserId: string, rawSignal: unknown): Promise<void> {
    const signal = rawSignal as {
      channel?: string;
      type?: 'offer' | 'answer' | 'ice';
      sdp?: RTCSessionDescriptionInit;
      candidate?: RTCIceCandidateInit;
    };
    if (signal?.channel !== 'screen') return;

    let entry = this.peers.get(fromUserId);
    if (!entry) {
      entry = this.createPeer(fromUserId);
    }

    if (signal.type === 'offer' && signal.sdp) {
      await entry.pc.setRemoteDescription(new RTCSessionDescription(signal.sdp));
      for (const candidate of entry.pendingCandidates) {
        await entry.pc.addIceCandidate(new RTCIceCandidate(candidate));
      }
      entry.pendingCandidates = [];
      const answer = await entry.pc.createAnswer();
      await entry.pc.setLocalDescription(answer);
      this.client.sendWebRtcSignal(fromUserId, {
        channel: 'screen',
        type: 'answer',
        sdp: answer,
      });
    } else if (signal.type === 'answer' && signal.sdp) {
      await entry.pc.setRemoteDescription(new RTCSessionDescription(signal.sdp));
      for (const candidate of entry.pendingCandidates) {
        await entry.pc.addIceCandidate(new RTCIceCandidate(candidate));
      }
      entry.pendingCandidates = [];
    } else if (signal.type === 'ice' && signal.candidate) {
      if (entry.pc.remoteDescription) {
        await entry.pc.addIceCandidate(new RTCIceCandidate(signal.candidate));
      } else {
        entry.pendingCandidates.push(signal.candidate);
      }
    }
  }

  private createPeer(peerId: string): ScreenPeerEntry {
    const pc = new RTCPeerConnection({
      iceServers: [{ urls: 'stun:stun.l.google.com:19302' }],
    });
    const entry: ScreenPeerEntry = { pc, pendingCandidates: [] };
    this.peers.set(peerId, entry);

    pc.onicecandidate = (evt) => {
      if (evt.candidate) {
        this.client.sendWebRtcSignal(peerId, {
          channel: 'screen',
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
    const existing = this.peers.get(peerId);
    if (existing) {
      existing.pc.close();
      this.peers.delete(peerId);
    }

    const entry = this.createPeer(peerId);
    for (const track of stream.getVideoTracks()) {
      entry.pc.addTrack(track, stream);
    }
    try {
      const offer = await entry.pc.createOffer();
      await entry.pc.setLocalDescription(offer);
      this.client.sendWebRtcSignal(peerId, {
        channel: 'screen',
        type: 'offer',
        sdp: offer,
      });
    } catch {
      // ignore peer negotiation error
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
    this.stopShare();
  }
}
