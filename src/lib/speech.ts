import { useEffect, useState } from 'react';

import type { LevelLanguageInfo } from '../../shared/levels.ts';
import { fetchSpeech } from './api.ts';

/**
 * Speech for the Testing Centre: playing a listening paper, and dictating a
 * speaking answer.
 *
 * French, Spanish and Arabic are spoken by the system's own voices through the
 * browser. Irish has no system voice, so the server asks abair.ie. Welsh has
 * neither, and `canSpeak` says so — the paper then shows the text for a
 * limited time instead.
 */

const prefix = (tag: string) => tag.toLowerCase().split(/[-_]/)[0];

function voicesFor(speechLang: string): SpeechSynthesisVoice[] {
  if (typeof speechSynthesis === 'undefined') return [];
  const all = speechSynthesis.getVoices().filter((v) => prefix(v.lang) === prefix(speechLang));
  // macOS ships novelty voices named "Eddy (French (France))"; a listening
  // paper read by Grandma is not the exam. Real voices have plain names.
  const plain = all.filter((v) => !v.name.includes('('));
  const pool = plain.length > 0 ? plain : all;
  // The exact locale first (fr-FR before fr-CA), then the rest.
  return [...pool].sort((a, b) => Number(b.lang.replace('_', '-') === speechLang) - Number(a.lang.replace('_', '-') === speechLang));
}

/** Voices arrive asynchronously in Chrome; this re-renders when they do. */
export function useCanSpeak(language: LevelLanguageInfo): boolean {
  const [, bump] = useState(0);
  useEffect(() => {
    if (typeof speechSynthesis === 'undefined') return;
    const onChange = () => bump((n) => n + 1);
    speechSynthesis.addEventListener('voiceschanged', onChange);
    return () => speechSynthesis.removeEventListener('voiceschanged', onChange);
  }, []);
  if (language.audio === 'server') return true;
  return voicesFor(language.speechLang).length > 0;
}

interface Segment { speaker: number; text: string }

/** A script written "Name: line" per turn becomes alternating voices, with the names left unspoken. */
export function segments(script: string): Segment[] {
  const speakers: string[] = [];
  const out: Segment[] = [];
  for (const line of script.split(/\n+/).map((l) => l.trim()).filter(Boolean)) {
    const match = line.match(/^([^\s:：]{1,24}(?:\s[^\s:：]{1,24})?)\s*[:：]\s+(.+)$/u);
    if (match) {
      let index = speakers.indexOf(match[1]);
      if (index === -1) index = speakers.push(match[1]) - 1;
      out.push({ speaker: index, text: match[2] });
    } else {
      out.push({ speaker: 0, text: line });
    }
  }
  return out;
}

/** abair.ie takes a sentence or two at a time. */
function chunks(text: string, max = 280): string[] {
  const out: string[] = [];
  let current = '';
  for (const sentence of text.split(/(?<=[.!?…])\s+/u)) {
    if (current && (current + ' ' + sentence).length > max) {
      out.push(current);
      current = sentence;
    } else {
      current = current ? `${current} ${sentence}` : sentence;
    }
  }
  if (current) out.push(current);
  return out;
}

const pause = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener('abort', () => { clearTimeout(timer); resolve(); }, { once: true });
  });

function sayInBrowser(text: string, voice: SpeechSynthesisVoice | undefined, lang: string, rate: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const utterance = new SpeechSynthesisUtterance(text);
    if (voice) utterance.voice = voice;
    utterance.lang = voice?.lang ?? lang;
    utterance.rate = rate;
    utterance.onend = () => resolve();
    utterance.onerror = (event) => (event.error === 'canceled' || event.error === 'interrupted' ? resolve() : reject(new Error(event.error)));
    signal.addEventListener('abort', () => { speechSynthesis.cancel(); resolve(); }, { once: true });
    speechSynthesis.speak(utterance);
  });
}

function playBlob(blob: Blob, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(blob);
    const audio = new Audio(url);
    const done = () => { URL.revokeObjectURL(url); resolve(); };
    audio.onended = done;
    audio.onerror = () => { URL.revokeObjectURL(url); reject(new Error('The audio could not be played.')); };
    signal.addEventListener('abort', () => { audio.pause(); done(); }, { once: true });
    void audio.play().catch(reject);
  });
}

/** Speaks a listening script once, start to finish. Rejects if no audio could be produced. */
export async function speakScript(language: LevelLanguageInfo, script: string, slow: boolean, signal: AbortSignal): Promise<void> {
  const parts = segments(script);
  if (language.audio === 'server') {
    // Fetched ahead of playing, so the recording does not stall between sentences.
    const queue = parts.flatMap((p) => chunks(p.text).map((text) => ({ text, voice: p.speaker % 2 })));
    const blobs = queue.map((q) => fetchSpeech(q.text, q.voice));
    for (const blob of blobs) {
      if (signal.aborted) return;
      await playBlob(await blob, signal);
      await pause(250, signal);
    }
    return;
  }
  const voices = voicesFor(language.speechLang);
  if (voices.length === 0) throw new Error('No voice for this language.');
  speechSynthesis.cancel();
  for (const part of parts) {
    if (signal.aborted) return;
    await sayInBrowser(part.text, voices[part.speaker % voices.length], language.speechLang, slow ? 0.85 : 0.95, signal);
    await pause(300, signal);
  }
}

/* ------------------------------------------------------------------ *
 * Dictation
 * ------------------------------------------------------------------ */

interface Recognition {
  lang: string; continuous: boolean; interimResults: boolean;
  onresult: ((event: { resultIndex: number; results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal: boolean }> }) => void) | null;
  onend: (() => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  start(): void; stop(): void;
}

function recognitionClass(): (new () => Recognition) | null {
  const w = window as unknown as { SpeechRecognition?: new () => Recognition; webkitSpeechRecognition?: new () => Recognition };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

export const canDictate = () => recognitionClass() !== null;

/**
 * Starts listening and calls `onText` with each finished phrase. Returns the
 * function that stops it. Chrome's recogniser sends the audio to Google; if
 * it does not know the language it ends at once and `onEnd` reports why.
 */
export function dictate(speechLang: string, onText: (text: string) => void, onEnd: (error: string | null) => void): () => void {
  const Class = recognitionClass();
  if (!Class) {
    onEnd('This browser has no dictation.');
    return () => {};
  }
  const recognition = new Class();
  recognition.lang = speechLang;
  recognition.continuous = true;
  recognition.interimResults = false;
  let error: string | null = null;
  recognition.onresult = (event) => {
    for (let i = event.resultIndex; i < event.results.length; i++) {
      if (event.results[i].isFinal) onText(event.results[i][0].transcript.trim());
    }
  };
  recognition.onerror = (event) => {
    error = event.error === 'language-not-supported' ? 'Dictation does not know this language — type instead.'
      : event.error === 'not-allowed' ? 'The microphone is blocked for this app.'
      : event.error === 'no-speech' ? null : `Dictation stopped (${event.error}).`;
  };
  recognition.onend = () => onEnd(error);
  try {
    recognition.start();
  } catch {
    onEnd('Dictation could not start.');
  }
  return () => recognition.stop();
}
