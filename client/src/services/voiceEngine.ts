import type { Participant, RoomPolicies } from '@/types';
import { getAudioPreferences, saveAudioPreferences } from './audioPrefs';
import {
  acquireMicrophoneStream,
  describeMicrophoneError,
  listAudioDevices,
} from './micCapture';
import type { RoomRealtimeClient } from './roomClient';

interface PeerAudioEntry {
  pc: RTCPeerConnection;
  stream: MediaStream | null;
  audioEl: HTMLAudioElement | null;
  gainNode: GainNode | null;
  pendingCandidates: RTCIceCandidateInit[];
}

export interface AudioDeviceInfo {
  deviceId: string;
  label: string;
}

export class VoiceEngine {
  private client: RoomRealtimeClient;
  private selfId: string;
  private localStream: MediaStream | null = null;
  private audioCtx: AudioContext | null = null;
  private analyser: AnalyserNode | null = null;
  private testOscillator: OscillatorNode | null = null;
  private meterTimer: number | null = null;
  private peers = new Map<string, PeerAudioEntry>();

  private muted = true;
  private speaking = false;
  private level = 0;
  private lastEmitTime = 0;
  private micMode: 'pending' | 'live' | 'listen-only' | 'test-tone' = 'pending';
  private onStateChange?: (state: {
    muted: boolean;
    speaking: boolean;
    level: number;
    micMode: 'pending' | 'live' | 'listen-only' | 'test-tone';
    error: string | null;
    isPermissionDenied?: boolean;
  }) => void;

  private policies: RoomPolicies | null = null;
  private participants = new Map<string, Participant>();

  constructor(
    client: RoomRealtimeClient,
    selfId: string,
    onStateChange?: VoiceEngine['onStateChange']
  ) {
    this.client = client;
    this.selfId = selfId;
    this.onStateChange = onStateChange;
  }

  public syncRoomState(participants: Participant[], policies: RoomPolicies): void {
    this.policies = policies;
    this.participants.clear();
    for (const p of participants) {
      this.participants.set(p.id, p);
    }

    const me = this.participants.get(this.selfId);
    if (me) {
      const canSpeak = this.canParticipantSpeak(me, policies);
      if (!canSpeak && !this.muted) {
        this.setMuted(true);
      }
    }

    // Apply Priority Host Audio Ducking dynamically across active peers
    const hostOrPresenterSpeaking =
      policies.priorityAudioDucking &&
      participants.some(
        (p) =>
          p.id !== this.selfId &&
          p.isSpeaking &&
          (p.role === 'HOST' || p.role === 'CO_HOST' || p.role === 'PRESENTER')
      );

    for (const [peerId, entry] of this.peers.entries()) {
      const peerParticipant = this.participants.get(peerId);
      const isPrivilegedSpeaker =
        peerParticipant &&
        (peerParticipant.role === 'HOST' ||
          peerParticipant.role === 'CO_HOST' ||
          peerParticipant.role === 'PRESENTER');

      const prefs = getAudioPreferences();
      const targetGain = !prefs.soundEnabled
        ? 0
        : hostOrPresenterSpeaking && !isPrivilegedSpeaker
          ? 0.22
          : 1.0;
      if (entry.gainNode && this.audioCtx) {
        entry.gainNode.gain.setTargetAtTime(targetGain, this.audioCtx.currentTime, 0.08);
      } else if (entry.audioEl) {
        entry.audioEl.volume = targetGain;
      }
    }
  }

  private canParticipantSpeak(p: Participant, policies: RoomPolicies): boolean {
    if (p.forceMuted) return false;
    if (p.role === 'HOST' || p.role === 'CO_HOST' || p.role === 'PRESENTER') return true;
    if (policies.allowSelfUnmute) return true;
    return p.canSpeak;
  }

  public async initMicrophone(deviceId?: string): Promise<void> {
    this.stopTestTone();
    try {
      const { stream, usedFallbackDefault } = await acquireMicrophoneStream(deviceId);
      if (usedFallbackDefault) {
        saveAudioPreferences({ defaultMicDeviceId: '' });
      }
      this.attachLocalStream(stream, 'live');
    } catch (err) {
      this.micMode = 'listen-only';
      this.muted = true;
      const detail = describeMicrophoneError(err);
      this.emitState(
        `${detail.message} Joined in Listen-Only mode.`,
        detail.isPermissionDenied
      );
    }
  }

  public enableTestToneMode(): void {
    try {
      const ctx = this.ensureAudioCtx();
      this.stopLocalStream();
      const dest = ctx.createMediaStreamDestination();
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.value = 330;
      gain.gain.value = 0.04;
      osc.connect(gain);
      gain.connect(dest);
      osc.start();
      this.testOscillator = osc;
      this.attachLocalStream(dest.stream, 'test-tone');
      this.setMuted(false);
    } catch {
      this.emitState('Unable to initialize Web Audio test generator.');
    }
  }

  private stopTestTone(): void {
    if (this.testOscillator) {
      try {
        this.testOscillator.stop();
        this.testOscillator.disconnect();
      } catch {
        // ignore
      }
      this.testOscillator = null;
    }
  }

  private ensureAudioCtx(): AudioContext {
    if (!this.audioCtx) {
      const Ctx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      this.audioCtx = new Ctx();
    }
    if (this.audioCtx.state === 'suspended') {
      void this.audioCtx.resume();
    }
    return this.audioCtx;
  }

  private attachLocalStream(stream: MediaStream, mode: 'live' | 'test-tone'): void {
    this.stopLocalStream();
    this.localStream = stream;
    this.micMode = mode;

    for (const track of stream.getAudioTracks()) {
      track.enabled = !this.muted;
    }

    // Replace/add tracks on existing peer connections
    for (const entry of this.peers.values()) {
      const senders = entry.pc.getSenders();
      const audioTrack = stream.getAudioTracks()[0];
      if (audioTrack) {
        const audioSender = senders.find((s) => s.track?.kind === 'audio');
        if (audioSender) {
          void audioSender.replaceTrack(audioTrack);
        } else {
          entry.pc.addTrack(audioTrack, stream);
        }
      }
    }

    // Set up Web Audio API volume analyzer
    try {
      const ctx = this.ensureAudioCtx();
      const source = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 256;
      source.connect(analyser);
      this.analyser = analyser;
      this.startVolumeMeter();
    } catch {
      // ignore if audio context restricted
    }

    this.emitState(null);
  }

  private startVolumeMeter(): void {
    if (this.meterTimer !== null) {
      window.clearInterval(this.meterTimer);
    }
    const bins = new Uint8Array(this.analyser ? this.analyser.frequencyBinCount : 128);
    this.meterTimer = window.setInterval(() => {
      if (!this.analyser || this.muted) {
        if (this.speaking || this.level !== 0) {
          this.speaking = false;
          this.level = 0;
          this.client.sendVoiceState(this.muted, false, 0);
          this.emitState(null);
        }
        return;
      }

      this.analyser.getByteFrequencyData(bins);
      let sum = 0;
      for (let i = 0; i < bins.length; i += 1) sum += bins[i];
      const avg = sum / bins.length;
      const normalized = Math.min(100, Math.round((avg / 75) * 100));
      const nowSpeaking = normalized > 12;

      const now = Date.now();
      if (
        nowSpeaking !== this.speaking ||
        Math.abs(normalized - this.level) >= 8 ||
        now - this.lastEmitTime > 350
      ) {
        this.speaking = nowSpeaking;
        this.level = normalized;
        this.lastEmitTime = now;
        this.client.sendVoiceState(this.muted, nowSpeaking, normalized);
        this.emitState(null);
      }
    }, 90);
  }

  public setMuted(mute: boolean): boolean {
    if (!mute && this.policies) {
      const me = this.participants.get(this.selfId);
      if (me && !this.canParticipantSpeak(me, this.policies)) {
        this.muted = true;
        this.speaking = false;
        this.level = 0;
        this.client.sendVoiceState(true, false, 0);
        this.emitState(
          me.forceMuted
            ? 'You were muted by the Host.'
            : 'Self-unmute is locked by Host policy. Raise your hand to request the mic.'
        );
        return false;
      }
    }

    if (!mute && this.micMode === 'listen-only') {
      void this.initMicrophone();
    }

    this.muted = mute;
    if (this.localStream) {
      for (const track of this.localStream.getAudioTracks()) {
        track.enabled = !mute;
      }
    }
    if (mute) {
      this.speaking = false;
      this.level = 0;
    }
    this.client.sendVoiceState(this.muted, this.speaking, this.level);
    this.emitState(null);
    return true;
  }

  public isMuted(): boolean {
    return this.muted;
  }

  public async listInputDevices(): Promise<AudioDeviceInfo[]> {
    const { inputs } = await listAudioDevices();
    return inputs;
  }

  public connectToPeers(onlinePeerIds: string[]): void {
    for (const peerId of onlinePeerIds) {
      if (peerId === this.selfId || this.peers.has(peerId)) continue;
      const shouldInitiate = this.selfId < peerId;
      void this.createPeerConnection(peerId, shouldInitiate);
    }
  }

  public handlePeerJoined(peerId: string): void {
    if (peerId === this.selfId) return;
    if (this.peers.has(peerId)) return;
    const shouldInitiate = this.selfId < peerId;
    void this.createPeerConnection(peerId, shouldInitiate);
  }

  public handlePeerLeft(peerId: string): void {
    const entry = this.peers.get(peerId);
    if (!entry) return;
    entry.pc.close();
    if (entry.audioEl) {
      entry.audioEl.srcObject = null;
      entry.audioEl.remove();
    }
    this.peers.delete(peerId);
  }

  public async handleSignal(fromUserId: string, rawSignal: unknown): Promise<void> {
    const signal = rawSignal as {
      channel?: string;
      type: 'offer' | 'answer' | 'ice';
      sdp?: RTCSessionDescriptionInit;
      candidate?: RTCIceCandidateInit;
    };
    if (signal?.channel === 'screen' || signal?.channel === 'camera') return;

    let entry = this.peers.get(fromUserId);
    if (!entry) {
      entry = await this.createPeerConnection(fromUserId, false);
    }

    if (signal.type === 'offer' && signal.sdp) {
      await entry.pc.setRemoteDescription(new RTCSessionDescription(signal.sdp));
      for (const c of entry.pendingCandidates) {
        await entry.pc.addIceCandidate(new RTCIceCandidate(c));
      }
      entry.pendingCandidates = [];
      const answer = await entry.pc.createAnswer();
      await entry.pc.setLocalDescription(answer);
      this.client.sendWebRtcSignal(fromUserId, { type: 'answer', sdp: answer });
    } else if (signal.type === 'answer' && signal.sdp) {
      await entry.pc.setRemoteDescription(new RTCSessionDescription(signal.sdp));
      for (const c of entry.pendingCandidates) {
        await entry.pc.addIceCandidate(new RTCIceCandidate(c));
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

  private async createPeerConnection(
    peerId: string,
    initiator: boolean
  ): Promise<PeerAudioEntry> {
    const pc = new RTCPeerConnection({
      iceServers: [{ urls: 'stun:stun.l.google.com:19302' }],
    });

    const entry: PeerAudioEntry = {
      pc,
      stream: null,
      audioEl: null,
      gainNode: null,
      pendingCandidates: [],
    };
    this.peers.set(peerId, entry);

    if (this.localStream) {
      for (const track of this.localStream.getAudioTracks()) {
        pc.addTrack(track, this.localStream);
      }
    } else {
      pc.addTransceiver('audio', { direction: 'recvonly' });
    }

    pc.onicecandidate = (evt) => {
      if (evt.candidate) {
        this.client.sendWebRtcSignal(peerId, {
          type: 'ice',
          candidate: evt.candidate.toJSON(),
        });
      }
    };

    pc.ontrack = (evt) => {
      const remoteStream = evt.streams[0] || new MediaStream([evt.track]);
      entry.stream = remoteStream;
      const prefs = getAudioPreferences();
      if (!entry.audioEl) {
        const audioEl = document.createElement('audio');
        audioEl.autoplay = true;
        audioEl.muted = !prefs.soundEnabled;
        audioEl.srcObject = remoteStream;
        const sinkEl = audioEl as HTMLAudioElement & {
          setSinkId?: (sinkId: string) => Promise<void>;
        };
        if (prefs.defaultSpeakerDeviceId && typeof sinkEl.setSinkId === 'function') {
          void sinkEl.setSinkId(prefs.defaultSpeakerDeviceId).catch(() => {});
        }
        entry.audioEl = audioEl;
      } else {
        entry.audioEl.srcObject = remoteStream;
      }

      // Attach GainNode for Host Priority Audio Ducking when AudioContext is active
      if (this.audioCtx && !entry.gainNode) {
        try {
          const src = this.audioCtx.createMediaStreamSource(remoteStream);
          const gain = this.audioCtx.createGain();
          gain.gain.value = prefs.soundEnabled ? 1.0 : 0.0;
          src.connect(gain);
          gain.connect(this.audioCtx.destination);
          entry.audioEl.muted = true; // Avoid double playback
          entry.gainNode = gain;
        } catch {
          // Fall back to audioEl playback
        }
      }
    };

    if (initiator) {
      try {
        const offer = await pc.createOffer();
        await pc.setLocalDescription(offer);
        this.client.sendWebRtcSignal(peerId, { type: 'offer', sdp: offer });
      } catch {
        // ignore negotiation error
      }
    }

    return entry;
  }

  private stopLocalStream(): void {
    if (this.localStream) {
      for (const track of this.localStream.getTracks()) {
        track.stop();
      }
      this.localStream = null;
    }
  }

  private emitState(error: string | null, isPermissionDenied = false): void {
    this.onStateChange?.({
      muted: this.muted,
      speaking: this.speaking,
      level: this.level,
      micMode: this.micMode,
      error,
      isPermissionDenied,
    });
  }

  public destroy(): void {
    if (this.meterTimer !== null) {
      window.clearInterval(this.meterTimer);
    }
    this.stopTestTone();
    this.stopLocalStream();
    for (const peerId of Array.from(this.peers.keys())) {
      this.handlePeerLeft(peerId);
    }
    if (this.audioCtx) {
      void this.audioCtx.close();
      this.audioCtx = null;
    }
  }
}
