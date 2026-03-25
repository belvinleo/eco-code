# CLAUDE.md — Eco-Code Project Documentation

> **For AI Agents:** This file is the authoritative reference for the Eco-Code project. Read this first before any investigation. It captures the full architecture, file structure, design intent, and current implementation state.

---

## 1. Project Summary

**Eco-Code** is a VS Code extension that performs real-time carbon-footprint auditing of Python code. When a developer clicks **"Run Carbon Audit"**, the extension:

1. Captures the active Python file in the editor
2. Executes it inside a sandboxed Docker container (with CPU/memory limits configurable by the user)
3. Simultaneously streams live hardware power telemetry from Apple Silicon (`powermetrics`) via the backend
4. Applies the **Software Carbon Intensity (SCI) formula** to calculate the total carbon emitted (grams of CO₂)
5. Displays a live power graph, per-line execution heatmap, and final sustainability metrics in a VS Code sidebar panel

The project targets Apple Silicon (M1/M2) MacBooks in its primary telemetry path but falls back gracefully to mock data when `sudo powermetrics` is unavailable.

---

## 2. Architecture Overview

```
┌──────────────────────────────────────────────────────────────────┐
│                     VS Code Extension Host                        │
│                                                                   │
│   extension.ts ──── registers ────► CodeLensProvider.ts          │
│                  └──────────────── SidebarProvider.ts            │
│                                        │                          │
│                                        │  fetch (POST /audit)     │
│                                        │  SSE stream              │
│                                        ▼                          │
│                              http://localhost:8000                │
└──────────────────────────────────────────────────────────────────┘
                                         │
┌──────────────────────────────────────────────────────────────────┐
│                    Python Backend (FastAPI)                        │
│                                                                   │
│   POST /audit ──► event_generator()                              │
│        │                │                                         │
│        │   ┌────────────┴────────────┐                           │
│        │   │                         │                            │
│        │   ▼ (subprocess)            ▼ (ThreadPoolExecutor)       │
│   m1_telemetry.py              run_docker_sandbox()              │
│   (sudo powermetrics)          (Docker SDK → python:3.9-slim)    │
│        │                             │                            │
│        │   Riemann sum (E=P·dt)      │  sys.settrace → [TRACE]   │
│        │   SCI formula (O+M)         │  lines in stdout           │
│        └────────────────────────┬────┘                           │
│                                 │                                 │
│                          SSE Streaming                            │
│                    { type: "point" }  →  live chart              │
│                    { type: "result" } →  final report            │
└──────────────────────────────────────────────────────────────────┘
                                         │
┌──────────────────────────────────────────────────────────────────┐
│                    Webview UI (React + Vite)                       │
│                                                                   │
│   App.tsx                                                         │
│   ├── Sandbox Configuration (vCPU slider, Memory slider)         │
│   ├── Grid Intensity indicator (simulated Chennai grid API)       │
│   ├── Hardware Telemetry panel                                    │
│   │   ├── Energy (J), Carbon (g), Duration (s) metrics           │
│   │   └── Live Area Chart (power_w, gpu_util over time)          │
│   └── Execution Heatmap (per-line [TRACE] output coloring)       │
└──────────────────────────────────────────────────────────────────┘
```

**Data flow summary:**
- Extension → Backend: `POST /audit` with `{ code, vCpu, memory, gridIntensity }`
- Backend → Extension: SSE stream of `{ type: "point", power_w, energy_j_accum, gpu_util, cpu_temp }` points, followed by one `{ type: "result", energy_j, carbon_g, duration_s, output, error }` event
- Extension → Webview: `postMessage` relays of `onLoading`, `onPoint`, `onReport`, `onError`
- Webview → Extension: `postMessage` of `onAudit` with slider values

---

## 3. File Structure

```
eco-code/
├── CLAUDE.md                          ← This file
├── package-lock.json                  ← Root-level npm lock (minimal)
│
├── backend/                           ← Python FastAPI backend service
│   ├── Dockerfile                     ← Container definition for backend
│   ├── requirements.txt               ← fastapi, uvicorn, pydantic, docker
│   ├── tmp_sandbox/                   ← Temp dir used during sandboxing (runtime)
│   └── app/
│       ├── main.py                    ← FastAPI app, /audit SSE endpoint, SCI logic
│       ├── core/
│       │   ├── sci_formula.py         ← [STUB] Planned: extract SCI formula here
│       │   └── docker_sdk.py          ← [STUB] Planned: extract Docker logic here
│       └── driver/
│           ├── m1_telemetry.py        ← Apple Silicon powermetrics driver + mock fallback
│           └── ebpf_tracer.py         ← [PROTOTYPE STUB] Linux eBPF tracer (not active on macOS)
│
├── eco-code-belvin/                   ← VS Code extension package
│   ├── package.json                   ← Extension manifest (contributes sidebar view)
│   ├── tsconfig.json
│   ├── eco-code-belvin-0.0.1.vsix    ← Packaged extension (installable)
│   ├── src/
│   │   ├── extension.ts               ← Entry point: registers CodeLens + Sidebar providers
│   │   ├── SidebarProvider.ts         ← Manages webview, calls backend, relays SSE to UI
│   │   ├── CodeLensProvider.ts        ← Shows 🌱 energy badges above Python `def` blocks
│   │   └── telemetry/                 ← [Directory reserved] (empty)
│   ├── out/                           ← Compiled JS (tsc output)
│   │   ├── extension.js
│   │   ├── SidebarProvider.js
│   │   └── CodeLensProvider.js
│   └── webview-dist/                  ← Built webview assets (from webview-ui build)
│       └── assets/
│           ├── index.js
│           └── index.css
│
└── webview-ui/                        ← React + Vite webview source
    ├── package.json                   ← React 19, recharts, tailwindcss, vite
    ├── vite.config.ts
    ├── tailwind.config.js
    ├── tsconfig.json / tsconfig.app.json / tsconfig.node.json
    ├── index.html
    └── src/
        ├── main.tsx                   ← React entry point
        ├── App.tsx                    ← Main UI component (all features in one file)
        ├── App.css
        └── index.css                  ← Tailwind + VS Code CSS variable tokens
```

---

## 4. Key Files — Detailed Description

### `backend/app/main.py`
The FastAPI application. Contains:
- **`AuditRequest` (Pydantic model):** Accepts `code` (string), `vCpu` (float, default 0.1), `memory` (int MB, default 256), `gridIntensity` (float gCO₂/kWh, default 820.0)
- **`run_docker_sandbox(code, vcpu, memory_mb)`:** Synchronous function run in a `ThreadPoolExecutor`. Wraps user code with `sys.settrace` to emit `[TRACE] <timestamp> LINE <n>` to stdout. Runs in `python:3.9-slim` Docker container via stdin. Falls back to local `subprocess` if Docker fails.
- **`POST /audit` → `event_generator()`:** Async generator that:
  1. Starts `m1_telemetry.py` as a subprocess
  2. Runs `run_docker_sandbox` in the executor concurrently
  3. Streams SSE `{ type: "point" }` events from telemetry lines (parsed JSON)
  4. Uses Riemann sum (`E += P * dt`) to accumulate energy in Joules
  5. After sandbox completes, computes **SCI**: `O = energy_j * (gridIntensity / 3_600_000)` and `M = duration_s * 0.001268` (embodied carbon constant for 160kg over 4 years)
  6. Yields final SSE `{ type: "result" }` with `energy_j`, `carbon_g`, `duration_s`, `output`, `error`
- **`CORS`:** `allow_origins=["*"]` — any origin allowed (development setting)

### `backend/app/driver/m1_telemetry.py`
- Checks if `sudo -n true` succeeds (passwordless sudo available)
- If yes: runs `sudo powermetrics --samplers cpu_power,gpu_power -i 50` and parses:
  - `Combined Power (CPU + GPU + ANE): <N> mW` → `power_w`
  - `GPU HW active: <N>%` → `gpu_util`
  - `CPU die temperature: <N.N> C` → `cpu_temp`
- Prints a `TELEMETRY_START` handshake line first, then streams JSON lines
- If no sudo: runs **mock mode** — simulates `2.5 + (t % 3)` W power with 50ms intervals

### `backend/app/driver/ebpf_tracer.py`
- A **prototype stub** for future Linux eBPF-based process isolation
- Contains the C BPF program as a string (`BPF_HASH`, `sched_switch` kprobe)
- `attach_ebpf(pid)` and `get_cycles_attributed(pid)` are mocked with random attribution ratios
- **Not currently called** anywhere in the active pipeline — reserved for a future Linux deployment target

### `backend/app/core/sci_formula.py` & `docker_sdk.py`
- Both are **empty stubs** — created as placeholders for future refactoring
- Intent: Extract the SCI carbon math and Docker container management out of `main.py` into their own modules

### `eco-code-belvin/src/extension.ts`
- Registers `EcoCodeLensProvider` for `{ language: 'python', scheme: 'file' }` documents
- Registers `SidebarProvider` for the `eco-code.sidebarView` webview view
- Extension activates on VS Code startup (no specific activation event beyond default)

### `eco-code-belvin/src/SidebarProvider.ts`
- Loads the compiled React webview from `webview-dist/assets/index.js`
- Listens for `{ type: "onAudit" }` messages from the webview
- On audit: fetches `POST http://localhost:8000/audit` with the active editor's full text
- Parses the SSE stream manually (buffer accumulation + `\n\n` boundary splitting)
- Relays `onPoint` and `onReport` messages back to the webview via `postMessage`
- On `onReport`, calls `codeLensProvider.updateMetrics(energy_j)` to refresh badges
- **CSP:** Allows `connect-src` to `http://localhost:8000` explicitly

### `eco-code-belvin/src/CodeLensProvider.ts`
- Matches all Python `def` function definitions with regex `/def\s+[\w]+\s*\(/g`
- Shows a CodeLens above each `def` with title `🌱 Eco-Code: Last Energy Footprint: <N> Joules` (or "Carbon Neutral" if no audit has been run)
- `updateMetrics(energyJ)` is called by `SidebarProvider` after each audit to refresh all lenses

### `webview-ui/src/App.tsx`
Single React component with all UI. State managed with `useState`:
- `loading` — shows animated progress bar and spinning icon
- `metrics` — final `{ energy_j, carbon_g, duration_s, output, error }` result
- `data` — array of `{ timeLabel, power, gpu, temp }` chart points (capped at last 40)
- `vCpu`, `memory`, `gridIntensity` — user-configurable sandbox parameters

**Panels:**
1. **Toolbar** — title + Export Manifest button (downloads `sustainability_manifest_<ts>.json`)
2. **Sandbox Configuration** (collapsible) — range sliders for vCPU (0.1–4.0) and Memory (128–2048 MB); simulated grid intensity indicator (auto-randomizes ±25 g/kWh every 5s to simulate live grid API)
3. **Hardware Telemetry** (collapsible) — 3-metric row (Energy/Carbon/Duration) + live `recharts` AreaChart of power and GPU utilization
4. **Execution Heatmap** — renders per-line `[TRACE]` output; every 4th line is highlighted as "hot" (orange) as a visual demo approximation

---

## 5. Technology Stack

| Layer | Technology |
|---|---|
| VS Code Extension | TypeScript, VS Code Extension API (1.107+) |
| Webview UI | React 19, TypeScript, Vite 7, TailwindCSS 4, recharts 3 |
| Backend API | Python 3, FastAPI, uvicorn, Pydantic |
| Sandbox | Docker SDK for Python, `python:3.9-slim` image |
| Power Telemetry | `sudo powermetrics` (macOS / Apple Silicon) |
| Carbon Formula | SCI (Software Carbon Intensity) — Green Software Foundation spec |
| Packaging | `.vsix` via `vsce`, Docker via `Dockerfile` |

---

## 6. SCI Carbon Formula Implementation

The project implements the **Software Carbon Intensity (SCI)** specification from the Green Software Foundation:

```
SCI = O + M

O (Operational Carbon) = Energy (Joules) × Grid Intensity (gCO₂/J)
  → gridIntensity (gCO₂/kWh) is converted: grid_in_joules = gridIntensity / 3,600,000

M (Embodied Carbon) = Duration (seconds) × EMBODIED_G_PER_S
  → EMBODIED_G_PER_S = 0.001268 (160,000g embodied carbon / 4 years in seconds)

Energy accumulation uses Riemann sum:
  total_energy_j += power_w × Δt  (at each telemetry sample)
```

---

## 7. Current Implementation Status

### ✅ Completed & Working
- VS Code extension scaffolding with sidebar view and CodeLens integration
- React webview UI with all panels: config, telemetry chart, metrics, heatmap
- FastAPI backend with `/audit` SSE endpoint
- Docker sandbox execution (via stdin, `python:3.9-slim`) with CPU/memory limits
- `sys.settrace` code wrapping to emit `[TRACE]` per-line execution events
- Apple Silicon `powermetrics` telemetry driver with mock fallback
- SCI formula: operational carbon (O) + embodied carbon (M)
- Export manifest (download as JSON)
- CodeLens energy badges updated after each audit
- `.vsix` build of extension (v0.0.1) present in repo
- Docker fallback to local `subprocess` execution when Docker unavailable

### 🔶 In Progress / Partial
- **Execution Heatmap** — renders `[TRACE]` lines but "hot" line detection is a visual approximation (every 4th line), not real power-correlated heatmap
- **Grid Intensity** — simulated locally with random noise (±25 g/kWh every 5s); no real grid API integrated yet
- **eBPF Tracer** (`ebpf_tracer.py`) — C BPF program defined but not connected; mock attribution ratio only

### ⬜ Planned / Stub
- `core/sci_formula.py` — refactor SCI math out of `main.py` into this module
- `core/docker_sdk.py` — refactor Docker logic out of `main.py` into this module
- Real Chennai / India regional grid intensity API integration
- True eBPF-based process isolation for per-PID power attribution (Linux target)
- Per-function (not per-file) carbon attribution using `[TRACE]` data + timing correlation
- Extension telemetry directory (`eco-code-belvin/src/telemetry/`) — currently empty

---

## 8. Running the Project

### Backend
```bash
cd backend
python -m venv venv
source venv/bin/activate
pip install -r requirements.txt
uvicorn app.main:app --reload --port 8000
```
> Requires Docker Desktop running for sandbox mode. Falls back to local subprocess otherwise.
> Requires `sudo` privileges for `powermetrics` (macOS). Falls back to mock data otherwise.

### Webview UI (Development)
```bash
cd webview-ui
npm install
npm run dev
```

### Build & Copy Webview into Extension
```bash
cd webview-ui
npm run build
# Then copy dist/ output to eco-code-belvin/webview-dist/
```

### VS Code Extension
```bash
cd eco-code-belvin
npm install
npm run compile
# Press F5 in VS Code to launch Extension Development Host
# OR install eco-code-belvin-0.0.1.vsix directly
```

---

## 9. Key Design Decisions & Notes for AI Agents

1. **`main.py` is the single source of truth** for backend logic. SCI formula and Docker logic have placeholder modules (`core/`) but are not yet extracted.

2. **The SSE stream must end with exactly one `{ type: "result" }` event.** The `SidebarProvider.ts` SSE parser depends on this contract.

3. **The webview is compiled separately** (`webview-ui/` → `eco-code-belvin/webview-dist/`). Changes to the UI require a rebuild and copy step before being reflected in the extension.

4. **The heatmap is visually approximated.** The `[TRACE]` lines identify executed line numbers but the "hot" classification (`i % 4 === 0`) is a placeholder for real power-per-line correlation, which requires pairing trace timestamps with telemetry sample timestamps.

5. **powermetrics requires passwordless sudo.** On most developer Macs, this works after the first authentication. In CI or Docker-based deployments, mock mode will always be used.

6. **CSP in `SidebarProvider.ts` explicitly allows `http://localhost:8000`** — this must be kept in sync if the backend port changes.

7. **`EMBODIED_G_PER_S = 0.001268`** is a hardcoded constant assuming a 160kg embodied carbon budget for hardware over 4 years. This should eventually be configurable.
