export const WITMOTION_SERVICE_UUID = '0000ffe5-0000-1000-8000-00805f9a34fb';
export const WITMOTION_NOTIFY_UUID  = '0000ffe4-0000-1000-8000-00805f9a34fb';
export const WITMOTION_WRITE_UUID   = '0000ffe9-0000-1000-8000-00805f9a34fb';

// WitMotion BLE 5.0 Befehle (5 Bytes)
export const CMD_UNLOCK      = new Uint8Array([0xff, 0xaa, 0x69, 0x88, 0xb5]);
export const CMD_RATE_20HZ   = new Uint8Array([0xff, 0xaa, 0x03, 0x07, 0x00]);
export const CMD_RATE_50HZ   = new Uint8Array([0xff, 0xaa, 0x03, 0x08, 0x00]);
export const CMD_SAVE_CONFIG = new Uint8Array([0xff, 0xaa, 0x00, 0x00, 0x00]);

export interface ImuSample {
  timestampMs: number;
  accX: number; // g
  accY: number; // g
  accZ: number; // g
  asX: number;  // deg/s
  asY: number;  // deg/s
  asZ: number;  // deg/s
  angleX: number; // deg
  angleY: number; // deg
  angleZ: number; // deg
}

const B64_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

export function base64ToBytes(base64: string): Uint8Array {
  const clean = base64.replace(/[^A-Za-z0-9+/]/g, '');
  const len = clean.length;
  const outLen = (len * 3) >> 2;
  const bytes = new Uint8Array(outLen);
  let p = 0;
  for (let i = 0; i < len; i += 4) {
    const a = B64_CHARS.indexOf(clean[i]);
    const b = B64_CHARS.indexOf(clean[i + 1]);
    const c = i + 2 < len ? B64_CHARS.indexOf(clean[i + 2]) : 0;
    const d = i + 3 < len ? B64_CHARS.indexOf(clean[i + 3]) : 0;
    const triple = (a << 18) | (b << 12) | (c << 6) | d;
    if (p < outLen) bytes[p++] = (triple >> 16) & 0xff;
    if (p < outLen && i + 2 < len) bytes[p++] = (triple >> 8) & 0xff;
    if (p < outLen && i + 3 < len) bytes[p++] = triple & 0xff;
  }
  return bytes;
}

export function bytesToBase64(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i];
    const b1 = i + 1 < bytes.length ? bytes[i + 1] : 0;
    const b2 = i + 2 < bytes.length ? bytes[i + 2] : 0;
    const triple = (b0 << 16) | (b1 << 8) | b2;
    out += B64_CHARS[(triple >> 18) & 0x3f];
    out += B64_CHARS[(triple >> 12) & 0x3f];
    out += i + 1 < bytes.length ? B64_CHARS[(triple >> 6) & 0x3f] : '=';
    out += i + 2 < bytes.length ? B64_CHARS[triple & 0x3f] : '=';
  }
  return out;
}

function readInt16LE(bytes: Uint8Array, offset: number): number {
  const val = bytes[offset] | (bytes[offset + 1] << 8);
  return val >= 0x8000 ? val - 0x10000 : val;
}

/**
 * Parst das Standard-20-Byte-Paket (0x55 0x61) des WT901BLE68 / WT901BLECL.
 */
export function parseWitMotionPacket(base64Payload: string): ImuSample | null {
  const bytes = base64ToBytes(base64Payload);
  if (bytes.length < 20 || bytes[0] !== 0x55 || bytes[1] !== 0x61) {
    return null;
  }

  return {
    timestampMs: Date.now(),
    accX: (readInt16LE(bytes, 2) / 32768) * 16,
    accY: (readInt16LE(bytes, 4) / 32768) * 16,
    accZ: (readInt16LE(bytes, 6) / 32768) * 16,
    asX:  (readInt16LE(bytes, 8) / 32768) * 2000,
    asY:  (readInt16LE(bytes, 10) / 32768) * 2000,
    asZ:  (readInt16LE(bytes, 12) / 32768) * 2000,
    angleX: (readInt16LE(bytes, 14) / 32768) * 180,
    angleY: (readInt16LE(bytes, 16) / 32768) * 180,
    angleZ: (readInt16LE(bytes, 18) / 32768) * 180,
  };
}

