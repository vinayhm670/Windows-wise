# ShortWindow (`Windows-wise`)

Value-first, three-layer encrypted binary emergency signalling system built for unpredictable short network windows (e.g., 0.3 s–5.0 s at 40 bytes/sec, offline local network between two laptops).

## Quick Start

```bash
npm install
npm run dev
```

Or build and run the production server:

```bash
npm run build
npm start
```

- **Laptop A (Sender):** open `http://localhost:3000` (if running the server on Laptop A) or `http://<SERVER_IP>:3000` → pick **"I am the Sender"**
- **Laptop B (Receiver):** open `http://<SERVER_IP>:3000` (or `http://localhost:3000` if running the server on Laptop B) → pick **"I am the Receiver"**
- **Solo Demo Fallback:** open `http://localhost:3000` → pick **"Solo demo (Fallback)"**

## Tests & Simulation

```bash
npm test
npm run simulate
```

## Project Structure

- `shared/` — `codebook.ts` (event/ACK meanings), `binaryFormat.ts` (compact big-endian 3-layer binary encoder/decoder), `crypto.ts` (pure-JS AES-128-GCM via `@noble/ciphers` with 4-byte truncated tags), `types.ts`, `testVectors.ts`
- `server/` — Express + WebSocket (`ws`) backend, `roomManager.ts`, rule-based `decisionAgent.ts`, silent-device monitor
- `client/` — Vite + React UI (`RolePicker`, `SenderView`, `ReceiverView`, `TimelinePanel`, `BitInspector`, `ComparisonView`, `DemoScriptBar`) and sender protocol (`floodTrigger.ts`, `priorityQueue.ts`, `windowGate.ts`, `wsClient.ts`)
- `simulator/` — 500+ trial Monte Carlo sweep comparing FIFO, Priority-only, and our 3-layer value-first design (`0.3 s–5.0 s`)
- `docs/` — [Architecture & Team Handbook](docs/ARCHITECTURE.md) and [3-Minute Judge Demo Script](docs/DEMO_SCRIPT.md)
