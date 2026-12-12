# ShortWindow Architecture Guide (4-Person Team Handbook)

## Problem Statement
> *"The Short Window: when a device can reach the network for only a few seconds at a time, and cannot know when that window will come, what should it say before the window closes?"*

**Core answer:** Send by **value**, not by order, and split every emergency into **three independent, separately encrypted binary layers**:
- **Layer 1 (10 bytes):** What happened (`eventCode`) and who (`deviceId`). Usable on its own in ~250 ms at 40 B/s.
- **Layer 2 (10–11 bytes):** How bad and where (water/AQI band & value, or coarse ~1 km SOS coordinates).
- **Layer 3 (11 bytes):** How sure, how fresh, and fine detail (rate of change, second-reading confirmation bit, battery %, time; or ~10 m SOS fine location, fix age, accuracy band, moving flag, battery level, people count).

---

## Module Ownership Map (Easy for 4 Teammates to Split & Explain)

| Folder | Owner Role | Key Files | What It Does |
|---|---|---|---|
| `shared/` | Protocol & Crypto | `codebook.ts`, `binaryFormat.ts`, `crypto.ts`, `types.ts`, `testVectors.ts` | Single source of truth for event codes (`10–91`), ACK codes (`1–6`), binary packing (`DataView` big-endian), pure-JS AES-128-GCM (`@noble/ciphers`), and 4-byte truncated tag. |
| `server/` | Backend & Brain | `index.ts`, `roomManager.ts`, `decisionAgent.ts` | Express + `ws` server on Laptop B. Reassembles sender byte stream, verifies length & 4B GCM tag, rejects replays/duplicates, runs rule-based `DecisionAgent`, sends 6B binary ACKs, monitors silent devices. |
| `client/` | UI & Field Device | `RolePicker.tsx`, `SenderView.tsx`, `ReceiverView.tsx`, `TimelinePanel.tsx`, `BitInspector.tsx`, `ComparisonView.tsx` + `protocol/` | Vite + React app. Same site opens on both laptops with Role Picker ("I am the Sender", "I am the Receiver", "Solo demo"). Sender enforces window gate + 40 B/s byte streaming + priority queue + automatic flood trigger. |
| `simulator/` | Proof & Benchmarks | `comparison.ts`, `comparison.test.ts`, `runCli.ts` | Runs >= 500 identical random trials per window duration (`0.3 s` to `5.0 s`) comparing FIFO, Priority-only, and our 3-layer value-first design with 95% Wilson confidence intervals. |

---

## Wire Layout (`shared/binaryFormat.ts`)

Every layer has the shape:
```
[Header 1B][Counter 2B][Encrypted Payload 3-4B][Truncated GCM Tag 4B]
 |_________ AAD (authenticated, readable) ________|
```
- **Header byte:**
  - Bits `7–6`: Layer number (`1`, `2`, `3`)
  - Bits `5–4`: Scenario group (`0 = water`, `1 = air`, `2 = SOS`)
  - Bit `3`: `replacesEarlier` flag
  - Bits `2–0`: Reserved (`0`)
- **Nonce:** 12 bytes derived deterministically from `"SWND" + deviceId + layer + counter`, so it is **never sent on the wire** (saves 12 bytes per layer).
- **Totals:**
  - Heartbeat (code `10` or `20`): **10 bytes** (Layer 1 only)
  - Flood message (codes `11–13`, `90`, `91`): **31 bytes** (`10 + 10 + 11`)
  - SOS message (codes `30–35`): **32 bytes** (`10 + 11 + 11`)
  - Binary ACK (receiver -> sender): **6 bytes** (`[deviceId 2B][counter 2B][ackCode 1B][layerNumber 1B]`)

---

## Honest Engineering Trade-offs (Judge Q&A Ready)
1. **No "guaranteed delivery":** Unpredictable short windows can close mid-packet. Instead, **loss is detected and recovered** using per-layer 4-byte GCM integrity tags, strict counter tracking, and per-layer binary ACKs. Unacked layers stay queued for the next window.
2. **Pre-shared key & 4-byte tag:** For the demo we use a pre-shared 128-bit AES key (`DEMO_PRE_SHARED_KEY`) and truncate the 16-byte GCM tag to 4 bytes (`2^-32` forgery chance per packet) to keep layers at 10–11 bytes on a 40 B/s link.
3. **Pure-JS crypto (`@noble/ciphers`):** We do NOT use `window.crypto.subtle` because browsers disable Web Crypto on plain HTTP non-localhost URLs like `http://192.168.x.x:3000`.
4. **No cloud, no internet, no ML:** Works offline over a local hotspot/LAN; thresholds come from a transparent rolling site baseline + fixed 200 cm hard danger ceiling + 3-reading hysteresis + rule-based Decision Agent.

---

## Running on Two Laptops (No Internet Required)

### Laptop B (Receiver + Node Server)
```bash
npm install
npm run build
npm start
```
(Or for hot-reload development: `npm run dev`.)

Open `http://localhost:3000` on Laptop B. The Role Picker automatically displays Laptop B's LAN URL (e.g. `http://192.168.1.42:3000`). Click **"I am the Receiver"**.

### Laptop A (Sender)
Connect Laptop A to the same Wi-Fi/hotspot as Laptop B, open `http://<LAPTOP_B_IP>:3000`, enter the matching room code (`DEMO`), and click **"I am the Sender"**.

### Solo Fallback (If Network Fails)
Open `http://localhost:3000` on one laptop and click **"Solo demo (Fallback)"** to show both Sender and Receiver side-by-side over localhost.
