export type MicPermissionState = 'granted' | 'denied' | 'prompt' | 'unknown';

export interface AudioDeviceOption {
  deviceId: string;
  label: string;
}

export interface MicAcquireResult {
  stream: MediaStream;
  usedFallbackDefault: boolean;
}

export interface MicErrorDetail {
  code: string;
  message: string;
  isPermissionDenied: boolean;
}

/**
 * Maps browser MediaDevices exceptions into actionable diagnostics.
 */
export function describeMicrophoneError(err: unknown): MicErrorDetail {
  if (typeof window !== 'undefined' && (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia)) {
    return {
      code: 'InsecureContext',
      message: 'Microphone access requires HTTPS or http://localhost in Chromium.',
      isPermissionDenied: true,
    };
  }

  const name = err instanceof DOMException || err instanceof Error ? err.name : 'UnknownError';
  const rawMessage = err instanceof Error ? err.message : '';
  const suffix = rawMessage ? ` (${name}: ${rawMessage})` : ` (${name})`;

  if (name === 'NotAllowedError' || name === 'PermissionDeniedError' || name === 'SecurityError') {
    const appOrigin =
      typeof window !== 'undefined' && window.location?.origin
        ? window.location.origin
        : 'this app';
    return {
      code: name,
      message:
        `Microphone permission was denied${suffix}. Click Allow in your browser address bar, check Windows Privacy → Microphone access, or open ${appOrigin} in standalone Chrome/Edge if using an IDE preview tab.`,
      isPermissionDenied: true,
    };
  }

  if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
    return {
      code: name,
      message: `No enabled microphone was found${suffix}. Connect a microphone or enable an input device in Windows Sound settings.`,
      isPermissionDenied: false,
    };
  }

  if (name === 'NotReadableError' || name === 'TrackStartError') {
    return {
      code: name,
      message: `Microphone is busy or blocked at the OS driver level${suffix}. Close other apps using the mic and retry.`,
      isPermissionDenied: false,
    };
  }

  if (name === 'OverconstrainedError' || name === 'ConstraintNotSatisfiedError') {
    return {
      code: name,
      message: `Selected microphone configuration is unsupported${suffix}. Switched to System default.`,
      isPermissionDenied: false,
    };
  }

  if (name === 'NotSupportedError') {
    const appOrigin =
      typeof window !== 'undefined' && window.location?.origin
        ? window.location.origin
        : 'this app';
    return {
      code: name,
      message: `Microphone capture is not supported in this embedded browser view${suffix}. Open ${appOrigin} in standalone Chrome or Edge to enable your microphone.`,
      isPermissionDenied: false,
    };
  }

  return {
    code: name,
    message: `Unable to start microphone${suffix}.`,
    isPermissionDenied: false,
  };
}

function isRetryableHardwareConstraintError(err: unknown): boolean {
  const name = err instanceof DOMException || err instanceof Error ? err.name : '';
  return (
    name === 'OverconstrainedError' ||
    name === 'ConstraintNotSatisfiedError' ||
    name === 'NotFoundError' ||
    name === 'DevicesNotFoundError'
  );
}

/**
 * Acquires a microphone stream, automatically falling back from stale device IDs
 * or strict DSP constraints to plain `{ audio: true }` when hardware rejects them.
 */
export async function acquireMicrophoneStream(
  preferredDeviceId?: string
): Promise<MicAcquireResult> {
  if (!navigator.mediaDevices?.getUserMedia) {
    throw new DOMException('MediaDevices API unavailable in this browser context.', 'SecurityError');
  }

  const baseAudio: MediaTrackConstraints = {
    echoCancellation: true,
    noiseSuppression: true,
    autoGainControl: true,
  };

  if (preferredDeviceId) {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { ...baseAudio, deviceId: { exact: preferredDeviceId } },
        video: false,
      });
      return { stream, usedFallbackDefault: false };
    } catch (err) {
      if (!isRetryableHardwareConstraintError(err)) throw err;
    }
  }

  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: baseAudio,
      video: false,
    });
    return { stream, usedFallbackDefault: Boolean(preferredDeviceId) };
  } catch (err) {
    const name = err instanceof DOMException || err instanceof Error ? err.name : '';
    if (name === 'NotAllowedError' || name === 'PermissionDeniedError' || name === 'SecurityError') {
      throw err;
    }
  }

  const fallbackStream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
  return { stream: fallbackStream, usedFallbackDefault: Boolean(preferredDeviceId) };
}

export async function listAudioDevices(): Promise<{
  inputs: AudioDeviceOption[];
  outputs: AudioDeviceOption[];
}> {
  if (!navigator.mediaDevices?.enumerateDevices) {
    return { inputs: [], outputs: [] };
  }
  try {
    const list = await navigator.mediaDevices.enumerateDevices();
    return {
      inputs: list
        .filter((d) => d.kind === 'audioinput')
        .map((d, idx) => ({
          deviceId: d.deviceId,
          label: d.label || `Microphone ${idx + 1}`,
        })),
      outputs: list
        .filter((d) => d.kind === 'audiooutput')
        .map((d, idx) => ({
          deviceId: d.deviceId,
          label: d.label || `Headphones / Speaker ${idx + 1}`,
        })),
    };
  } catch {
    return { inputs: [], outputs: [] };
  }
}

export async function queryMicPermission(): Promise<MicPermissionState> {
  if (!navigator.permissions?.query) return 'unknown';
  try {
    const status = await navigator.permissions.query({ name: 'microphone' as PermissionName });
    return (status.state as MicPermissionState) || 'unknown';
  } catch {
    return 'unknown';
  }
}
