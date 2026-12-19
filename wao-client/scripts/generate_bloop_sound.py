#!/usr/bin/env python3
"""
Synthesize WAO's original "Bloop" (布洛普) notification sound.

Design:
- Warm, rounded water-droplet upward pitch glide (~380 Hz -> ~780 Hz)
- Phase-integrated continuous sine fundamental + subtle fast-decaying 2nd/3rd harmonics
- Raised-cosine 10 ms attack (click-free) + natural exponential decay + smooth 25 ms tail fade
- 44.1 kHz, 16-bit signed PCM, mono AIFF output (~220 ms)

Usage:
  python3 wao-client/scripts/generate_bloop_sound.py
"""

from __future__ import annotations

import math
import pathlib
import struct

SAMPLE_RATE = 44_100
DURATION_SEC = 0.220
ATTACK_SEC = 0.010
TAIL_FADE_SEC = 0.025
DECAY_TAU_SEC = 0.068
FREQ_START_HZ = 380.0
FREQ_DELTA_HZ = 400.0
FREQ_GLIDE_TAU_SEC = 0.048
PEAK_GAIN = 0.72  # ~-2.85 dBFS: warm, clear, non-fatiguing


def synthesize_bloop_samples() -> list[int]:
    total_samples = int(round(SAMPLE_RATE * DURATION_SEC))
    raw: list[float] = []
    phase = 0.0

    for i in range(total_samples):
        t = i / SAMPLE_RATE
        # Smooth upward droplet glide: 380 Hz -> ~776 Hz
        freq = FREQ_START_HZ + FREQ_DELTA_HZ * (1.0 - math.exp(-t / FREQ_GLIDE_TAU_SEC))
        phase += 2.0 * math.pi * freq / SAMPLE_RATE

        # Raised-cosine attack eliminates onset clicks
        if t < ATTACK_SEC:
            attack = 0.5 * (1.0 - math.cos(math.pi * t / ATTACK_SEC))
            decay = 1.0
        else:
            attack = 1.0
            decay = math.exp(-(t - ATTACK_SEC) / DECAY_TAU_SEC)

        # Gentle cosine fade-out on the last 25 ms guarantees zero end click
        remaining = DURATION_SEC - t
        if remaining < TAIL_FADE_SEC:
            tail = 0.5 * (1.0 - math.cos(math.pi * max(0.0, remaining) / TAIL_FADE_SEC))
        else:
            tail = 1.0

        envelope = attack * decay * tail

        # Fundamental + warm fast-fading 2nd harmonic + tiny initial droplet shimmer
        harmonic2 = 0.18 * math.exp(-t / 0.055)
        harmonic3 = 0.04 * math.exp(-t / 0.024)
        sample = (
            math.sin(phase)
            + harmonic2 * math.sin(2.0 * phase)
            + harmonic3 * math.sin(3.0 * phase)
        ) * envelope
        raw.append(sample)

    peak = max((abs(s) for s in raw), default=1.0) or 1.0
    scale = PEAK_GAIN / peak
    return [max(-32767, min(32767, int(round(s * scale * 32767.0)))) for s in raw]


def encode_ieee_extended_80(value: float) -> bytes:
    """Encode a positive float (e.g. 44100.0) as 80-bit big-endian IEEE 754 extended."""
    if value <= 0:
        return b"\x00" * 10
    mantissa, exp = math.frexp(value)
    # frexp gives value = mantissa * 2**exp with 0.5 <= mantissa < 1.0
    # IEEE 80-bit extended has bias 16383 and explicit integer bit at bit 63
    biased_exp = (exp - 1) + 16383
    scaled_mantissa = int(round(mantissa * (1 << 64)))
    return struct.pack(">HQ", biased_exp, scaled_mantissa)


def write_aiff(path: pathlib.Path, samples: list[int], sample_rate: int = SAMPLE_RATE) -> None:
    num_frames = len(samples)
    num_channels = 1
    sample_size_bits = 16

    pcm_bytes = struct.pack(f">{num_frames}h", *samples)
    if len(pcm_bytes) % 2 == 1:
        pcm_bytes += b"\x00"

    comm_data = (
        struct.pack(">hIh", num_channels, num_frames, sample_size_bits)
        + encode_ieee_extended_80(float(sample_rate))
    )
    comm_chunk = b"COMM" + struct.pack(">I", len(comm_data)) + comm_data

    ssnd_data = struct.pack(">II", 0, 0) + pcm_bytes
    ssnd_chunk = b"SSND" + struct.pack(">I", len(ssnd_data)) + ssnd_data

    body = b"AIFF" + comm_chunk + ssnd_chunk
    form = b"FORM" + struct.pack(">I", len(body)) + body

    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(form)


def main() -> None:
    repo_root = pathlib.Path(__file__).resolve().parents[2]
    output = repo_root / "wao-client" / "src-tauri" / "resources" / "sounds" / "bloop.aiff"
    samples = synthesize_bloop_samples()
    write_aiff(output, samples)
    print(f"Generated {output} ({len(samples)} frames, {output.stat().st_size} bytes)")


if __name__ == "__main__":
    main()
