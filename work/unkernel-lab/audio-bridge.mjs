// SPDX-License-Identifier: AGPL-3.0-only
// Portable Web Audio (AudioWorklet) worker<->page bridge for Tabphone v5.
// Forwards kwsnd ALSA PCM chunks from the kernel worker to unkernel's
// cross-browser createAudioOut() AudioWorklet sink on the main thread.
// Zero postMessage traffic when the guest is silent or audio is unopened.

export function createWorkerSoundBridge(post) {
  return {
    rate: 48000,
    onState(state, event) {
      post({ type: 'audio-state', state, event });
    },
    onChunk(chunk) {
      if (!chunk?.frames || !chunk.data?.byteLength) return 0;
      const copy = chunk.data.slice();
      post(
        {
          type: 'audio-chunk',
          frames: chunk.frames,
          format: chunk.format,
          data: copy,
        },
        [copy.buffer],
      );
      return 0;
    },
  };
}
