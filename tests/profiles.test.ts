import { describe, it, expect } from 'vitest';
import {
  AUDIO_BITRATES, RESOLUTION_MAP, VIDEO_EXTENSIONS, SUPPORTED_VIDEO_CODECS
} from '../src/shared/profiles';
import { VIDEO_EXT } from '../src/engine/core';

describe('AUDIO_BITRATES', () => {
  it('has all quality levels', () => {
    expect(AUDIO_BITRATES.high).toBeGreaterThan(AUDIO_BITRATES.medium);
    expect(AUDIO_BITRATES.medium).toBeGreaterThan(AUDIO_BITRATES.low);
    expect(AUDIO_BITRATES.none).toBe(0);
  });
});

describe('RESOLUTION_MAP', () => {
  it('maps standard resolutions', () => {
    expect(RESOLUTION_MAP['1080p']).toEqual({ width: 1920, height: 1080 });
    expect(RESOLUTION_MAP['720p']).toEqual({ width: 1280, height: 720 });
    expect(RESOLUTION_MAP['original']).toBeNull();
  });
});

describe('VIDEO_EXTENSIONS', () => {
  it('is the engine list, so the app cannot drift from what the engine accepts', () => {
    expect(VIDEO_EXTENSIONS).toEqual(VIDEO_EXT.map((e) => `.${e}`));
  });
});

describe('SUPPORTED_VIDEO_CODECS', () => {
  it('offers exactly the codecs the engine can encode', () => {
    expect(SUPPORTED_VIDEO_CODECS.map((c) => c.value)).toEqual(['h264', 'h265', 'av1']);
  });
});
