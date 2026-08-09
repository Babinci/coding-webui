import { useEffect, useRef, useState, type MutableRefObject } from 'react';
import type { DictationEvent } from './types';
import { api } from './api';

type DictationState = 'idle' | 'starting' | 'listening' | 'error';

interface Options {
  text: string;
  setText: (text: string) => void;
  event?: DictationEvent;
  onStart: (sdp: string) => void;
  onStop: () => void;
  enabled?: boolean;
}

export function useCodexDictation({ text, setText, event, onStart, onStop, enabled = true }: Options) {
  const [state, setState] = useState<DictationState>('idle');
  const [error, setError] = useState('');
  const pcRef = useRef<RTCPeerConnection | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const activeRef = useRef(false);
  const enabledRef = useRef(enabled);
  const callbacksRef = useRef({ setText, onStop });
  const baseTextRef = useRef('');
  const completedTextRef = useRef('');
  const partialTextRef = useRef('');
  const transcriptLoggedRef = useRef(false);
  const dictating = state === 'starting' || state === 'listening';
  enabledRef.current = enabled;
  callbacksRef.current = { setText, onStop };

  useEffect(() => {
    if (!event) return;
    switch (event.type) {
      case 'sdp': {
        const pc = pcRef.current;
        if (!pc || pc.currentRemoteDescription) return;
        api.dictationDiagnostic('answer-received');
        pc.setRemoteDescription({ type: 'answer', sdp: event.sdp })
          .then(() => api.dictationDiagnostic('answer-applied'))
          .catch((cause) => {
            api.dictationDiagnostic('failed', 'answer-received', cause.name);
            if (activeRef.current) callbacksRef.current.onStop();
            setError(`Could not connect microphone: ${cause.message}`);
            setState('error');
            activeRef.current = false;
            closeMedia(pcRef, streamRef);
          });
        break;
      }
      case 'ready':
        api.dictationDiagnostic('realtime-ready');
        setState('listening');
        break;
      case 'delta':
        partialTextRef.current += event.text;
        callbacksRef.current.setText(mergeDraft(baseTextRef.current, completedTextRef.current + partialTextRef.current));
        break;
      case 'done': {
        if (!transcriptLoggedRef.current) {
          transcriptLoggedRef.current = true;
          api.dictationDiagnostic('transcript-received');
        }
        const finalText = event.text.trim();
        if (finalText) completedTextRef.current = joinSpoken(completedTextRef.current, finalText);
        partialTextRef.current = '';
        callbacksRef.current.setText(mergeDraft(baseTextRef.current, completedTextRef.current));
        break;
      }
      case 'closed':
        activeRef.current = false;
        closeMedia(pcRef, streamRef);
        setState('idle');
        break;
      case 'error':
        api.dictationDiagnostic('failed', 'start-requested', 'ServerError');
        activeRef.current = false;
        closeMedia(pcRef, streamRef);
        setError(event.message);
        setState('error');
        break;
    }
  }, [event]);

  useEffect(() => {
    if (enabled) return;
    if (dictating) stop();
    else setError('');
  }, [enabled]);

  useEffect(() => () => {
    if (activeRef.current) callbacksRef.current.onStop();
    closeMedia(pcRef, streamRef);
  }, []);

  const stop = () => {
    api.dictationDiagnostic('stopped');
    if (activeRef.current) callbacksRef.current.onStop();
    activeRef.current = false;
    closeMedia(pcRef, streamRef);
    setState('idle');
  };

  const toggle = async () => {
    if (dictating) {
      stop();
      return;
    }

    setError('');
    let stage = 'clicked';
    const mark = (next: string) => {
      stage = next;
      api.dictationDiagnostic(next);
    };
    mark(stage);
    const unsupportedReason = !window.isSecureContext
      ? 'InsecureContext'
      : !navigator.mediaDevices?.getUserMedia
        ? 'GetUserMediaUnavailable'
        : !window.RTCPeerConnection
          ? 'RTCPeerConnectionUnavailable'
          : '';
    if (unsupportedReason) {
      stage = 'unsupported';
      api.dictationDiagnostic(stage, 'clicked', unsupportedReason);
      setError('Microphone needs localhost or HTTPS in a browser with WebRTC support.');
      setState('error');
      return;
    }

    try {
      setState('starting');
      mark('media-requested');
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
      mark('media-ready');
      const pc = new RTCPeerConnection();
      streamRef.current = stream;
      pcRef.current = pc;
      for (const track of stream.getAudioTracks()) pc.addTrack(track, stream);
      pc.createDataChannel('oai-events');
      mark('peer-ready');
      pc.onconnectionstatechange = () => {
        if (pc.connectionState !== 'failed') return;
        api.dictationDiagnostic('connection-failed');
        activeRef.current = false;
        setError('Microphone connection failed. Try again.');
        setState('error');
        callbacksRef.current.onStop();
        closeMedia(pcRef, streamRef);
      };

      const offer = await pc.createOffer();
      mark('offer-ready');
      await pc.setLocalDescription(offer);
      mark('local-description-ready');
      await waitForIceGathering(pc);
      mark('ice-ready');
      const sdp = pc.localDescription?.sdp;
      if (!sdp) throw new Error('Browser did not create a WebRTC offer');
      if (!enabledRef.current) {
        closeMedia(pcRef, streamRef);
        setState('idle');
        return;
      }

      baseTextRef.current = text.trimEnd();
      completedTextRef.current = '';
      partialTextRef.current = '';
      transcriptLoggedRef.current = false;
      activeRef.current = true;
      mark('start-requested');
      onStart(sdp);
    } catch (cause) {
      api.dictationDiagnostic('failed', stage, (cause as Error).name);
      activeRef.current = false;
      closeMedia(pcRef, streamRef);
      setError((cause as Error).message || 'Microphone permission was not granted.');
      setState('error');
    }
  };

  return {
    dictating,
    error,
    toggle,
    status: error || (state === 'starting' ? 'Connecting microphone…' : state === 'listening' ? 'Listening… tap the red button when finished' : ''),
  };
}

function closeMedia(
  pcRef: MutableRefObject<RTCPeerConnection | null>,
  streamRef: MutableRefObject<MediaStream | null>,
): void {
  try { pcRef.current?.close(); } catch { /* best effort */ }
  for (const track of streamRef.current?.getTracks() ?? []) track.stop();
  pcRef.current = null;
  streamRef.current = null;
}

function mergeDraft(base: string, spoken: string): string {
  if (!base) return spoken;
  if (!spoken) return base;
  return `${base} ${spoken}`;
}

function joinSpoken(current: string, next: string): string {
  return current ? `${current} ${next}` : next;
}

async function waitForIceGathering(pc: RTCPeerConnection): Promise<void> {
  if (pc.iceGatheringState === 'complete') return;
  await Promise.race([
    new Promise<void>((resolve) => {
      const onChange = () => {
        if (pc.iceGatheringState !== 'complete') return;
        pc.removeEventListener('icegatheringstatechange', onChange);
        resolve();
      };
      pc.addEventListener('icegatheringstatechange', onChange);
    }),
    new Promise<void>((resolve) => setTimeout(resolve, 5000)),
  ]);
}
