import React from 'react';
import { jsonByteLength, layerSizes, toComparableJson } from '../../shared/binaryFormat.js';
import type { EncodedLayerArtifact, TelemetryMessageInput } from '../../shared/types.js';

interface BitInspectorProps {
  latestMessage: TelemetryMessageInput | null;
  artifacts: Partial<Record<1 | 2 | 3, EncodedLayerArtifact>>;
}

function renderColoredBytes(bits: string, mode: 'plain' | 'encrypted') {
  const bytes = bits.split(' ');
  const total = bytes.length;
  return bytes.map((byteBits, idx) => {
    let cls = 'byte-chip ';
    if (idx < 3) {
      cls += 'byte-aad'; // 1B header + 2B counter (unencrypted, authenticated AAD)
    } else if (idx >= total - 4) {
      cls += 'byte-tag'; // 4B truncated AES-GCM authentication tag
    } else {
      cls += mode === 'plain' ? 'byte-plain' : 'byte-cipher';
    }
    return (
      <span key={idx} className={cls} title={`Byte ${idx}`}>
        {byteBits}
      </span>
    );
  });
}

export const BitInspector: React.FC<BitInspectorProps> = ({
  latestMessage,
  artifacts,
}) => {
  if (!latestMessage) {
    return (
      <div className="card">
        <div className="card-header">
          <h3 className="card-title">Binary Size &amp; Encryption Inspector</h3>
        </div>
        <p className="muted">
          Waiting for the first message to inspect per-layer sizes, plain vs encrypted bits, and JSON vs binary savings.
        </p>
      </div>
    );
  }

  const sizes = layerSizes(latestMessage.scenario);
  const jsonText = toComparableJson(latestMessage);
  const jsonBytes = jsonByteLength(latestMessage);
  const activeArtifacts = ([1, 2, 3] as const)
    .map((l) => artifacts[l])
    .filter((a): a is EncodedLayerArtifact => Boolean(a));
  const binaryTotal = activeArtifacts.reduce((sum, a) => sum + a.byteLength, 0) || sizes.layer1;
  const savedPct = Math.max(0, Math.round(((jsonBytes - binaryTotal) / jsonBytes) * 100));

  return (
    <div className="card">
      <div className="card-header">
        <h3 className="card-title">Binary Size &amp; Per-Layer AES-128-GCM Inspector</h3>
        <span className="pill ok">{savedPct}% smaller than JSON</span>
      </div>

      <div className="grid-3" style={{ marginBottom: 12 }}>
        <div className="stat-box">
          <div className="stat-label">This Binary Message</div>
          <div className="stat-value">{binaryTotal} B</div>
          <div className="muted">
            L1 {sizes.layer1}B
            {activeArtifacts.some((a) => a.layer === 2) ? ` + L2 ${sizes.layer2}B` : ''}
            {activeArtifacts.some((a) => a.layer === 3) ? ` + L3 ${sizes.layer3}B` : ''}
          </div>
        </div>

        <div className="stat-box">
          <div className="stat-label">Equivalent JSON</div>
          <div className="stat-value" style={{ color: 'var(--orange)' }}>{jsonBytes} B</div>
          <div className="muted">
            {(jsonBytes / 40).toFixed(1)} s @ 40 B/s (vs {(binaryTotal / 40).toFixed(2)} s)
          </div>
        </div>

        <div className="stat-box">
          <div className="stat-label">First Usable Alert</div>
          <div className="stat-value" style={{ color: 'var(--accent)' }}>{sizes.layer1} B</div>
          <div className="muted">Layer 1 lands in ~{(sizes.layer1 / 40 * 1000).toFixed(0)} ms</div>
        </div>
      </div>

      {/* JSON vs Binary Bar */}
      <div style={{ marginBottom: 12 }}>
        <div className="muted" style={{ marginBottom: 4 }}>
          JSON ({jsonBytes} B) vs Binary ({binaryTotal} B)
        </div>
        <div className="progress-track" style={{ height: 14, marginBottom: 4 }}>
          <div className="progress-fill" style={{ width: '100%', background: '#ea580c' }} />
        </div>
        <div className="progress-track" style={{ height: 14 }}>
          <div
            className="progress-fill"
            style={{
              width: `${Math.max(4, Math.round((binaryTotal / jsonBytes) * 100))}%`,
              background: '#22c55e',
            }}
          />
        </div>
      </div>

      {/* Legend */}
      <div className="flex-wrap" style={{ marginBottom: 8, fontSize: '0.76rem' }}>
        <span className="byte-chip byte-aad">Header+Counter (3B AAD, readable)</span>
        <span className="byte-chip byte-plain">Plaintext Payload</span>
        <span className="byte-chip byte-cipher">AES-128-GCM Ciphertext</span>
        <span className="byte-chip byte-tag">4B Truncated Tag</span>
      </div>

      {activeArtifacts.map((art) => (
        <div key={art.layer} style={{ marginBottom: 10 }}>
          <div style={{ fontWeight: 600, fontSize: '0.84rem', marginBottom: 4 }}>
            Layer {art.layer} ({art.byteLength} bytes) — Counter #{latestMessage.counter}
          </div>
          <div className="muted" style={{ fontSize: '0.75rem', marginBottom: 2 }}>
            Before encryption (bits):
          </div>
          <div className="bit-row">{renderColoredBytes(art.plainBits, 'plain')}</div>
          <div className="muted" style={{ fontSize: '0.75rem', marginTop: 4, marginBottom: 2 }}>
            After encryption on wire (header+counter stay readable, payload encrypted, 4B tag):
          </div>
          <div className="bit-row">{renderColoredBytes(art.encryptedBits, 'encrypted')}</div>
        </div>
      ))}

      <details style={{ marginTop: 8 }}>
        <summary className="muted" style={{ cursor: 'pointer' }}>
          Show comparable JSON payload ({jsonBytes} bytes)
        </summary>
        <pre className="bit-row" style={{ whiteSpace: 'pre-wrap', marginTop: 6 }}>
          {jsonText}
        </pre>
      </details>

      <p className="muted" style={{ marginTop: 8, marginBottom: 0, fontSize: '0.76rem' }}>
        Security honesty: Demo uses a pre-shared 128-bit key and truncates the AES-GCM tag from
        16 bytes to 4 bytes (size-vs-strength trade-off for 40 B/s links). Nonce is derived from
        device ID + layer + counter and never transmitted.
      </p>
    </div>
  );
};
