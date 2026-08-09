import { useEffect, useRef, useState } from 'react';
import { mergeNativeTranscript, NATIVE_DICTATION_EVENT, type NativeDictationDetail } from './native-dictation';

export function useNativeDictation(text: string, setText: (text: string) => void, enabled: boolean) {
  const available = typeof window !== 'undefined' && !!window.CodingWebUIAndroid;
  const [dictating, setDictating] = useState(false);
  const [error, setError] = useState('');
  const baseText = useRef('');

  useEffect(() => {
    if (!available) return;
    const receive = (raw: Event) => {
      const detail = (raw as CustomEvent<NativeDictationDetail>).detail;
      if (detail.type === 'partial') setText(mergeNativeTranscript(baseText.current, detail.text ?? ''));
      if (detail.type === 'done') {
        setText(mergeNativeTranscript(baseText.current, detail.text ?? ''));
        setDictating(false);
      }
      if (detail.type === 'error') {
        setError(detail.text || 'Android voice typing failed.');
        setDictating(false);
      }
    };
    window.addEventListener(NATIVE_DICTATION_EVENT, receive);
    return () => window.removeEventListener(NATIVE_DICTATION_EVENT, receive);
  }, [available, setText]);

  useEffect(() => {
    if (enabled || !dictating) return;
    window.CodingWebUIAndroid?.stopVoice();
    setDictating(false);
  }, [dictating, enabled]);

  const toggle = () => {
    if (!available || !enabled) return;
    if (dictating) {
      window.CodingWebUIAndroid?.stopVoice();
      setDictating(false);
      return;
    }
    baseText.current = text;
    setError('');
    setDictating(true);
    window.CodingWebUIAndroid?.startVoice();
  };

  return {
    available,
    dictating,
    error,
    toggle,
    status: error || (dictating ? 'Listening with Android…' : ''),
  };
}
