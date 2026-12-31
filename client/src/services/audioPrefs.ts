export interface AudioPreferences {
  defaultMicDeviceId: string;
  defaultSpeakerDeviceId: string;
  defaultCameraDeviceId: string;
  joinMuted: boolean;
  joinCameraOff: boolean;
  audioOnlyMode: boolean;
  soundEnabled: boolean;
  pushToTalk: boolean;
}

const PREFS_KEY = 'voxboard_audio_prefs';

const DEFAULT_PREFS: AudioPreferences = {
  defaultMicDeviceId: '',
  defaultSpeakerDeviceId: '',
  defaultCameraDeviceId: '',
  joinMuted: true,
  joinCameraOff: true,
  audioOnlyMode: false,
  soundEnabled: true,
  pushToTalk: true,
};

export function getAudioPreferences(): AudioPreferences {
  try {
    const raw = localStorage.getItem(PREFS_KEY);
    if (!raw) return DEFAULT_PREFS;
    const parsed = JSON.parse(raw) as Partial<AudioPreferences>;
    return {
      defaultMicDeviceId:
        typeof parsed.defaultMicDeviceId === 'string' ? parsed.defaultMicDeviceId : '',
      defaultSpeakerDeviceId:
        typeof parsed.defaultSpeakerDeviceId === 'string' ? parsed.defaultSpeakerDeviceId : '',
      defaultCameraDeviceId:
        typeof parsed.defaultCameraDeviceId === 'string' ? parsed.defaultCameraDeviceId : '',
      joinMuted: typeof parsed.joinMuted === 'boolean' ? parsed.joinMuted : true,
      joinCameraOff: typeof parsed.joinCameraOff === 'boolean' ? parsed.joinCameraOff : true,
      audioOnlyMode: typeof parsed.audioOnlyMode === 'boolean' ? parsed.audioOnlyMode : false,
      soundEnabled: typeof parsed.soundEnabled === 'boolean' ? parsed.soundEnabled : true,
      pushToTalk: typeof parsed.pushToTalk === 'boolean' ? parsed.pushToTalk : true,
    };
  } catch {
    return DEFAULT_PREFS;
  }
}

export function saveAudioPreferences(next: Partial<AudioPreferences>): void {
  const merged: AudioPreferences = {
    ...getAudioPreferences(),
    ...next,
  };
  localStorage.setItem(PREFS_KEY, JSON.stringify(merged));
}
