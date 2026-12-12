# 3-Minute Live Judge Demo Script

## Preparation (Before Judges Walk Up)
1. Start server on **Laptop B**: `npm run build && npm start` (or `npm run dev`).
2. Open `http://localhost:3000` on **Laptop B** -> pick **"I am the Receiver"** (Room `DEMO`).
3. Open `http://<LAPTOP_B_IP>:3000` on **Laptop A** -> pick **"I am the Sender"** (Room `DEMO`).
4. Verify the top bar on both laptops shows **WS Connected** and **Paired (1S / 1R)**.

---

## Live 3-Minute Script (Also Built Into Sender's Demo Bar)

### Minute 0:00 – 0:35 | Normal Heartbeat (Code 10, 10 Bytes)
- On Laptop A (Flood Mode, automatic), show there are **no alert buttons**—only the simulated rain environment.
- Gauge sends **Code 10** (`Water level normal / heartbeat`) as **Layer 1 only (10 bytes)**.
- Point to Laptop B: Receiver logs healthy gauge heartbeat and starts the silent-device timer.

### Minute 0:35 – 1:15 | Monsoon Escalation (`10 → 11 → 12 → 13`)
- Click **"Start Scripted Monsoon Run"** (or drag Rain Intensity up to `85%`).
- Point out the automatic escalation from learned site baseline: `11 Watch → 12 Warning → 13 Critical` (all 3 layers: 31 bytes total vs ~240 bytes JSON).
- As random short windows flicker open/shut, point to Laptop B's **Timeline View**: Layer 1 arrives first in ~250–300 ms (*Time to first usable alert*), then Layer 2 (severity & cm), then Layer 3 (rate of rise & second-reading confirmation).

### Minute 1:15 – 1:50 | Shorten Window Live to `0.4 s` (Mid-Layer Cut)
- Click **"0.4 s (Layer 1 only!)"** or **"Close Window Mid-Layer (0.4 s)"**.
- At `40 B/s`, a `0.4 s` window holds only **16 bytes**:
  - **Layer 1 (10 B)** lands completely and triggers the alarm on Laptop B!
  - **Layer 2 (10 B)** is cut mid-layer at 6 bytes -> Receiver discards the partial fragment on length check, keeps Layer 1 valid, and Sender retries Layer 2 in the next window.

### Minute 1:50 – 2:15 | Bits, Encryption & Proof Chart
- Scroll to **Binary Size & Per-Layer AES-128-GCM Inspector** on Laptop A:
  - Point out the 3-byte blue Header+Counter (readable AAD), green plaintext vs orange AES-128-GCM ciphertext, purple 4-byte truncated tag, and JSON vs binary savings bar (~88% smaller).
- Switch tab to **"Comparison & Proof"**: show the 500-trial curve from `0.3 s` to `5.0 s` where our 3-layer design succeeds at `0.4 s` while monolithic Priority-only (31 B) and FIFO (stuck behind old backlog) get 0%.

### Minute 2:15 – 2:40 | Silent Gauge Detection
- Switch back to **"Live System"**, click **"Silent Gauge (Stop Heartbeat)"** on Laptop A.
- After the configured timeout (e.g. 15 s), Laptop B marks Gauge 101 **SILENT** and logs the plain-English reason.

### Minute 2:40 – 3:00 | Manual SOS & Cancellation
- Switch Laptop A to **SOS Mode**, click **"Lost (30)"**, and open a window.
- Laptop B displays the rescuer brief layer by layer (e.g., `"Lost: user 2041, last location 8 min ago, within about 30 m, stationary, one person, battery low"`).
- Click **"Cancel SOS (34)"**: header bit `replacesEarlier = true` closes the earlier emergency cleanly on Laptop B.
