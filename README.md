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

## Cloud Deployment (Render / Railway / Node 24+)

Because the backend serves persistent WebSockets (`/ws`) and uses Node 24's built-in `node:sqlite`, deploy to a full Node Web Service (not static hosting):

- **Node Version:** `24` (configured in `.nvmrc`, `package.json` `engines`, and `render.yaml`)
- **Build Command:** `npm install && npm run build`
- **Start Command:** `npm start`
- **Health Check:** `/api/health`

Once deployed, open the **same deployed URL** on both Laptop A (**Sender**) and Laptop B (**Receiver**) with the same Room Code.

## Vercel Deployment (`vercel.json` + `/api/*`)

- `vercel.json` builds `dist/client` and maps `/api/health` and `/api/info` as Vercel Serverless Functions.
- On Vercel without an external WebSocket server, **Solo demo** runs live directly in-browser via the shared SWBP `DecisionEngine`.
- To pair **two separate laptops** through a Vercel frontend, enter your Render/Railway WebSocket backend URL (e.g., `wss://floodguard-shortwindow.onrender.com`) in the Role Picker's optional backend field (or set `VITE_WS_URL` in Vercel Environment Variables).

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
