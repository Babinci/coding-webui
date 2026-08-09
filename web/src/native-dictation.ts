export const NATIVE_DICTATION_EVENT = 'coding-webui:native-dictation';

export interface NativeDictationDetail {
  type: 'partial' | 'done' | 'error';
  text?: string;
}

declare global {
  interface Window {
    CodingWebUIAndroid?: {
      startVoice: () => void;
      stopVoice: () => void;
      openSettings: () => void;
    };
  }
}

export function mergeNativeTranscript(base: string, spoken: string): string {
  return [base.trim(), spoken.trim()].filter(Boolean).join(' ');
}
