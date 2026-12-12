import { ctr, gcm } from '@noble/ciphers/aes.js';
import type { LayerNumber } from './types.js';

/**
 * Pre-shared 128-bit demo key (16 bytes).
 * Honest hackathon note: in a field deployment, each device would be provisioned
 * with its own unique pre-shared key during manufacturing/setup; for this live
 * two-laptop demo we use a shared 16-byte key across sender and receiver.
 *
 * We use @noble/ciphers (pure JS) rather than Web Crypto API because
 * window.crypto.subtle is disabled by browsers on plain HTTP non-localhost
 * origins (such as Laptop A connecting to http://<LAPTOP_B_IP>:3000).
 */
export const DEMO_PRE_SHARED_KEY = new Uint8Array([
  0x53, 0x48, 0x4f, 0x52, 0x54, 0x57, 0x49, 0x4e,
  0x44, 0x4f, 0x57, 0x32, 0x30, 0x32, 0x36, 0x21,
]);

export const TRUNCATED_TAG_BYTES = 4;

/**
 * Derives a deterministic 12-byte (96-bit) AES-GCM nonce from:
 * - domain prefix ("SWND", 4 bytes)
 * - deviceId (2 bytes, big-endian)
 * - layer number (1 byte: 1, 2, or 3)
 * - message counter (2 bytes, big-endian)
 * - 3 zero bytes (reserved for key epoch)
 *
 * Because both sender and receiver share these values, the nonce is NEVER
 * transmitted on the wire, saving 12 bytes per layer.
 */
export function deriveLayerNonce(
  deviceId: number,
  layer: LayerNumber,
  counter: number
): Uint8Array {
  const nonce = new Uint8Array(12);
  const view = new DataView(nonce.buffer);
  // "SWND"
  nonce[0] = 0x53;
  nonce[1] = 0x57;
  nonce[2] = 0x4e;
  nonce[3] = 0x44;
  view.setUint16(4, deviceId & 0xffff, false);
  nonce[6] = layer & 0xff;
  view.setUint16(7, counter & 0xffff, false);
  return nonce;
}

/**
 * Constant-time byte comparison to avoid timing leaks on tag verification.
 */
export function constantTimeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a[i] ^ b[i];
  }
  return diff === 0;
}

/**
 * Encrypts a single layer payload with AES-128-GCM.
 * Header + counter are passed as Additional Authenticated Data (AAD) so they
 * remain readable in plaintext while still being tamper-protected.
 *
 * Trade-off note: we truncate the 16-byte GCM authentication tag to 4 bytes
 * to keep each layer around 10-11 bytes total (a deliberate size-vs-strength
 * trade-off for 40 bytes/sec short windows).
 */
export function encryptLayerPayload(
  key: Uint8Array,
  nonce12: Uint8Array,
  aad: Uint8Array,
  plaintext: Uint8Array
): { ciphertext: Uint8Array; tag4: Uint8Array } {
  const sealed = gcm(key, nonce12, aad).encrypt(plaintext);
  const ciphertext = sealed.slice(0, plaintext.length);
  const tag4 = sealed.slice(plaintext.length, plaintext.length + TRUNCATED_TAG_BYTES);
  return { ciphertext, tag4 };
}

/**
 * Decrypts and verifies a single layer payload with a 4-byte truncated GCM tag.
 * Returns null if the tag check fails (tampered header, counter, payload, or wrong key/nonce).
 */
export function decryptLayerPayload(
  key: Uint8Array,
  nonce12: Uint8Array,
  aad: Uint8Array,
  ciphertext: Uint8Array,
  receivedTag4: Uint8Array
): Uint8Array | null {
  if (receivedTag4.length !== TRUNCATED_TAG_BYTES || nonce12.length !== 12) {
    return null;
  }

  // Per NIST SP 800-38D §7.1 for 96-bit nonces:
  // J0 = nonce12 || 0x00000001, and payload CTR starts at J0 + 1 = nonce12 || 0x00000002.
  const ctrBlock = new Uint8Array(16);
  ctrBlock.set(nonce12, 0);
  ctrBlock[15] = 0x02;

  const candidatePlaintext = ctr(key, ctrBlock).decrypt(ciphertext);

  // Recompute GCM tag over AAD + ciphertext and verify the 4-byte truncated tag.
  const recomputed = gcm(key, nonce12, aad).encrypt(candidatePlaintext);
  const expectedTag4 = recomputed.slice(
    candidatePlaintext.length,
    candidatePlaintext.length + TRUNCATED_TAG_BYTES
  );

  if (!constantTimeEqual(expectedTag4, receivedTag4)) {
    return null;
  }

  return candidatePlaintext;
}
