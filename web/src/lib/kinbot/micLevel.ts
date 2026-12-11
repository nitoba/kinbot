// How loud the microphone is while it dictates, for the wave in the composer. Whoever has the microphone open says so
// (`hearStream`); the wave reads the last figure each frame. Nothing is recorded or kept here.

type Meter = { read: () => number };
let meter: Meter | null = null;

/** Listen to `stream` for its loudness. Call what it returns when the microphone closes. */
export function hearStream(stream: MediaStream): () => void {
  const Context =
    globalThis.AudioContext ??
    (globalThis as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Context) return () => {};
  let context: AudioContext;
  try {
    context = new Context();
    const analyser = context.createAnalyser();
    analyser.fftSize = 512;
    context.createMediaStreamSource(stream).connect(analyser);
    const samples = new Uint8Array(analyser.fftSize);
    const mine: Meter = {
      read: () => {
        analyser.getByteTimeDomainData(samples);
        let sum = 0;
        for (const sample of samples) sum += ((sample - 128) / 128) ** 2;
        return loudness(Math.sqrt(sum / samples.length));
      },
    };
    meter = mine;
    void context.resume?.().catch(() => {});
    return () => {
      if (meter === mine) meter = null;
      void context.close().catch(() => {});
    };
  } catch {
    return () => {}; // the wave keeps its calm movement
  }
}

/** A voice's figure is small and quiet speech is much smaller: the curve lifts it, so a whisper still moves the wave. */
export const loudness = (rms: number) => (rms < 0.006 ? 0 : Math.min(1, (rms * 4.2) ** 0.7));

/** 0 (silence) to 1; null when nobody measures the microphone (the browser's own recognition on a phone). */
export const micLevel = (): number | null => meter?.read() ?? null;

/** The browser's own recognition opens the microphone out of our sight. A second look at it is safe on a computer; a phone
 * gives the microphone to one at a time, so there the wave moves without it. */
export async function hearBesideRecognition(): Promise<() => void> {
  if (globalThis.matchMedia?.("(pointer: coarse)").matches || !navigator.mediaDevices?.getUserMedia) return () => {};
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    const deaf = hearStream(stream);
    return () => {
      deaf();
      for (const track of stream.getTracks()) track.stop();
    };
  } catch {
    return () => {};
  }
}
