from fastapi import FastAPI, Query
from fastapi.responses import StreamingResponse
from pydantic import BaseModel
import subprocess
import time
import os
import json
import asyncio
import sys
import docker # type: ignore
import httpx
from dotenv import load_dotenv
from fastapi.middleware.cors import CORSMiddleware
from concurrent.futures import ThreadPoolExecutor
from app import db
from app.ml.feature_extractor import extract_features
import joblib, pathlib

# Load ML model or trigger initial training
ML_DIR = pathlib.Path(__file__).parent / "ml"

def _load_or_train_model():
    model_path = ML_DIR / "carbon_model.pkl"
    std_path   = ML_DIR / "residual_std.pkl"
    if not model_path.exists() or not std_path.exists():
        print("INFO: ML model not found — training now...")
        import runpy
        runpy.run_path(str(ML_DIR / "train.py"), run_name="__main__")
    return joblib.load(model_path), joblib.load(std_path)

carbon_model, residual_std = _load_or_train_model()

# Load .env (ELECTRICITY_MAPS_API_KEY, etc.)
# Free tier key: https://www.electricitymaps.com/free-tier-api
load_dotenv()
API_KEY = os.getenv("ELECTRICITY_MAPS_API_KEY", "")

app = FastAPI()

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

class AuditRequest(BaseModel):
    code: str
    vCpu: float = 0.1
    memory: int = 256
    gridIntensity: float = 0.0
    filename: str = "unknown.py"
    use_live_grid: bool = True  # When True, always use fetch_grid_intensity() regardless of gridIntensity


@app.get("/grid-intensity")
async def get_grid_intensity():
    """Return the current grid carbon intensity for zone IN-SO (Southern India).
    Served from a 5-minute cache. Source is 'live' or 'fallback'.
    """
    result = await fetch_grid_intensity()
    return {
        "grid_intensity_g_per_kwh": result["value"],
        "zone": result.get("zone", "IN-SO"),
        "source": result["source"],
        "updated_at": result["fetched_at"],
    }


@app.get("/history")
async def get_history(filename: str = Query(..., description="Python filename to look up")):
    """Return the last 20 audit records for a given filename."""
    loop = asyncio.get_event_loop()
    history = await loop.run_in_executor(executor, db.get_history, filename)
    return {"filename": filename, "history": history}


class BudgetRequest(BaseModel):
    filename: str
    budget_g: float


@app.post("/budget")
async def set_budget(req: BudgetRequest):
    """Set or update the carbon budget (in grams CO₂) for a filename."""
    loop = asyncio.get_event_loop()
    await loop.run_in_executor(executor, db.upsert_budget, req.filename, req.budget_g)
    return {"ok": True, "filename": req.filename, "budget_g": req.budget_g}


@app.get("/budget")
async def get_budget(filename: str = Query(..., description="Python filename to look up")):
    """Return the carbon budget for a filename, or null if none is set."""
    loop = asyncio.get_event_loop()
    budget = await loop.run_in_executor(executor, db.get_budget, filename)
    return {"filename": filename, "budget_g": budget}


class PredictRequest(BaseModel):
    code: str

@app.post("/predict")
async def predict_carbon(req: PredictRequest):
    """Predict carbon footprint using AST features and trained model."""
    features = extract_features(req.code)
    
    # Feature vector matching exact FEATURE_COLUMNS order from train.py
    feature_vector = [
        features["num_loops"],
        features["max_loop_depth"],
        features["num_function_calls"],
        features["num_comprehensions"],
        features["cyclomatic_complexity"],
        features["estimated_lines_executed"],
        features["loc"]
    ]
    
    pred_g = max(1e-8, float(carbon_model.predict([feature_vector])[0]))

    # Clamp the confidence interval to non-negative
    ci_low = max(0.0, pred_g - 1.5 * residual_std)
    ci_high = max(0.0, pred_g + 1.5 * residual_std)
    
    # Check if SyntaxError occurred during extraction
    res = {
        "predicted_carbon_g": pred_g,
        "confidence_interval": [ci_low, ci_high],
        "features": features
    }
    
    if all(v == 0 for v in features.values()):
        res["warning"] = "Could not parse code — prediction may be inaccurate"
        
    return res

# 160kg = 160000g over 4 years (approx 126144000 seconds)
EMBODIED_G_PER_S = 0.001268

# ---------------------------------------------------------------------------
# Grid Intensity Cache — Electricity Maps API (zone IN-SO, Southern India)
# Cache TTL: 300 seconds (5 minutes) to respect free-tier rate limits.
# ---------------------------------------------------------------------------
GRID_CACHE_TTL = 300  # seconds
GRID_FALLBACK_VALUE = 680.0  # gCO₂/kWh — conservative India average
_grid_cache: dict = {"value": None, "fetched_at": 0.0, "source": "fallback"}

ZONE_ATTEMPTS = ["IN-SO", "IN"]

async def fetch_grid_intensity() -> dict:
    """Fetch live carbon intensity, trying IN-SO then IN before hardcoded fallback.
    Returns a dict with keys: value, source, zone, fetched_at.
    """
    global _grid_cache
    now = time.time()

    # Return from cache if still fresh
    if _grid_cache["value"] is not None and (now - _grid_cache["fetched_at"]) < GRID_CACHE_TTL:
        return _grid_cache

    if not API_KEY:
        print("DEBUG: No ELECTRICITY_MAPS_API_KEY set — using fallback grid intensity.")
        _grid_cache = {"value": GRID_FALLBACK_VALUE, "fetched_at": now, "source": "fallback", "zone": "IN-SO"}
        return _grid_cache

    async with httpx.AsyncClient(timeout=5.0) as client:
        for zone in ZONE_ATTEMPTS:
            try:
                resp = await client.get(
                    "https://api.electricitymaps.com/v3/carbon-intensity/latest",
                    params={"zone": zone},
                    headers={"auth-token": API_KEY},
                )
                if resp.status_code == 401:
                    print(
                        f"DEBUG: Electricity Maps API key unauthorised for {zone} zone. "
                        "Check key validity at https://app.electricitymaps.com/map"
                    )
                    continue
                resp.raise_for_status()
                intensity = float(resp.json()["carbonIntensity"])
                print(f"DEBUG: Grid intensity fetched: {intensity} gCO₂/kWh (live, {zone})")
                _grid_cache = {"value": intensity, "fetched_at": now, "source": "live", "zone": zone}
                return _grid_cache
            except Exception as e:
                print(f"DEBUG: Zone {zone} failed: {e}")
                continue

    print(f"DEBUG: All zone attempts failed — using fallback {GRID_FALLBACK_VALUE} gCO₂/kWh")
    _grid_cache = {"value": GRID_FALLBACK_VALUE, "fetched_at": now, "source": "fallback", "zone": "IN-SO"}
    return _grid_cache

# Executor for blocking sandbox wait calls
executor = ThreadPoolExecutor(max_workers=5)
# Separate executor for telemetry readline loop to avoid starving sandbox threads
telemetry_executor = ThreadPoolExecutor(max_workers=10)

def run_docker_sandbox(code: str, vcpu: float, memory_mb: int):
    """Run python code in a sandboxed docker container and return the output/error and duration."""
    start_time = time.time()
    output, error = "", ""

    # Wrap code with line-by-line sys.settrace for Carbon Heatmap.
    # Cap at 10,000 TRACE lines so loop-heavy code doesn't generate hundreds of MB.
    wrapped_code = f"""import sys, time
_trace_count = 0
_trace_limit = 10000

def __tracer(frame, event, arg):
    global _trace_count
    if event == 'line' and frame.f_code.co_filename == '<string>':
        if _trace_count < _trace_limit:
            sys.stdout.write(f"[TRACE] {{time.time()}} LINE {{frame.f_lineno - 22}}\\n")
            sys.stdout.flush()
            _trace_count += 1
        elif _trace_count == _trace_limit:
            sys.stdout.write("[TRACE_LIMIT_REACHED]\\n")
            sys.stdout.flush()
            sys.settrace(None)  # disable tracing; code continues without per-line overhead
            _trace_count += 1
    return __tracer
sys.settrace(__tracer)
# sys.settrace only activates for NEW call-frames; the current module-level
# frame needs its trace function set explicitly too.
_f = sys._getframe(); _f.f_trace = __tracer; _f.f_trace_lines = True

{code}
"""

    try:
        # 1. Try Docker via exec_run (stable SDK API — avoids private _sock on Unix sockets)
        client = docker.from_env()
        nano_cores = int(vcpu * 1_000_000_000)
        mem_str = f"{memory_mb}m"

        # Start a lightweight keepalive container, then exec into it.
        # sleep 20 gives a hard upper bound — exec_run blocks until the
        # exec process exits OR the container's PID-1 (sleep) exits and
        # kills everything.  This means even infinite loops terminate
        # within ~20s, same as the subprocess fallback timeout.
        container = client.containers.run(
            "python:3.11-slim",
            command=["sleep", "20"],
            nano_cpus=nano_cores,
            mem_limit=mem_str,
            detach=True,
            network_mode="none",
        )

        try:
            exec_result = container.exec_run(
                cmd=["python", "-u", "-c", wrapped_code],
                stdout=True,
                stderr=True,
                demux=True,
            )
            stdout_bytes, stderr_bytes = exec_result.output
            # Always capture stdout — may be partial if container sleep expired
            # (exit_code non-zero) but TRACE lines are still valuable.
            raw_docker = (stdout_bytes or b"").decode("utf-8", errors="replace")
            if len(raw_docker) > 20_000_000:
                raw_docker = raw_docker[-20_000_000:]
            output = raw_docker
            if exec_result.exit_code != 0 and not output:
                # Truly no output — surface the stderr as error
                error = (stderr_bytes or b"").decode("utf-8", errors="replace") or \
                        f"Process exited with code {exec_result.exit_code}"
            elif exec_result.exit_code != 0:
                error = "Execution timed out or was killed. Output may be partial."
        finally:
            container.remove(force=True)

    except (Exception, docker.errors.DockerException) as de:
        print("INFO: Docker unavailable — running in subprocess fallback mode")
        # Fallback: execute locally (no CPU/memory sandboxing, but heatmap still works)
        try:
            # Use Popen directly so TimeoutExpired preserves internally-buffered
            # stdout across the kill → re-communicate drain sequence.
            # subprocess.run loses pre-timeout output in its internal buffers.
            proc = subprocess.Popen(
                [sys.executable, "-u", "-c", wrapped_code],
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
            )
            timed_out = False
            try:
                stdout_bytes, stderr_bytes = proc.communicate(timeout=15)
            except subprocess.TimeoutExpired:
                proc.kill()
                stdout_bytes, stderr_bytes = proc.communicate()
                timed_out = True

            raw_output = (stdout_bytes or b"").decode("utf-8", errors="replace")
            if len(raw_output) > 20_000_000:
                print(f"DEBUG: Output truncated from {len(raw_output)} to 20MB")
                raw_output = raw_output[-20_000_000:]
            output = raw_output

            print(f"DEBUG: Subprocess done. rc={proc.returncode} timed_out={timed_out} stdout={len(stdout_bytes or b'')} stderr={len(stderr_bytes or b'')}")
            if stderr_bytes:
                print(f"DEBUG: Subprocess stderr: {(stderr_bytes[:500] or b'').decode('utf-8','replace')}")
            if timed_out:
                error = "Execution timed out after 15 seconds. Output may be partial."
                print(f"DEBUG: Subprocess timed out. Partial output: {len(output)} bytes")
            elif proc.returncode != 0:
                error = (stderr_bytes or b"").decode("utf-8", errors="replace") or \
                        f"Process exited with code {proc.returncode}"
        except Exception as e:
            print(f"DEBUG: Subprocess fallback exception: {e}")
            error = str(e)

    duration = time.time() - start_time
    return {"output": output, "error": error, "duration": duration}

@app.post("/audit")
async def run_audit(request: AuditRequest):
    async def event_generator():
        driver_path = os.path.join(os.path.dirname(__file__), "driver/m1_telemetry.py")
        
        # 1. Start Telemetry
        telemetry_process = subprocess.Popen(
            [sys.executable, driver_path], 
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE, # Capture for debugging
            text=True,
            bufsize=1 
        )
        
        # 2. Start Sandbox
        loop = asyncio.get_event_loop()
        sandbox_task = loop.run_in_executor(executor, run_docker_sandbox, request.code, request.vCpu, request.memory)
        
        total_energy_j = 0.0
        last_time_s = time.time()
        telemetry_log: list[dict] = []  # Per-request: [{"timestamp": float, "power_w": float}]
        
        print(f"DEBUG: Starting audit stream for code length {len(request.code)}")
        
        try:
            # First line should be the handshake
            handshake = await loop.run_in_executor(telemetry_executor, telemetry_process.stdout.readline)
            print(f"DEBUG: Received handshake: '{handshake.strip()}'")
            if "TELEMETRY_START" not in handshake:
                print(f"DEBUG: Telemetry handshake failed: {handshake.strip()}")
                # Don't break yet, maybe it's mixed with data
            
            # Read telemetry and stream until sandbox is done + some buffer for fast runs
            start_stream_time = time.time()
            points_sent = 0
            while not sandbox_task.done() or (time.time() - start_stream_time < 2.0):
                # Non-blocking read attempt — use dedicated telemetry_executor to avoid starving sandbox threads
                line = await loop.run_in_executor(telemetry_executor, telemetry_process.stdout.readline)
                if not line:
                    print("DEBUG: Telemetry pipe closed early.")
                    break
                    
                if not line.strip(): continue

                try:
                    data = json.loads(line.strip())
                    power_w = data.get("power_w", 0)
                    gpu_util = data.get("gpu_util", 0)
                    cpu_temp = data.get("cpu_temp", 45.0)
                    sample_ts = data.get("timestamp_ms", time.time() * 1000) / 1000.0

                    # Accumulate for trace-telemetry join later
                    telemetry_log.append({"timestamp": sample_ts, "power_w": power_w})
                    
                    # Riemann Sum: E = P * dt
                    current_time_s = time.time()
                    dt = current_time_s - last_time_s
                    last_time_s = current_time_s
                    total_energy_j += power_w * dt
                    
                    # Yield SSE point
                    pt = {'type': 'point', 'power_w': power_w, 'energy_j_accum': round(total_energy_j, 4), 'gpu_util': gpu_util, 'cpu_temp': cpu_temp}
                    yield f"data: {json.dumps(pt)}\n\n"
                    points_sent += 1
                except json.JSONDecodeError:
                    if line.strip() and not line.strip().startswith("DEBUG"):
                        print(f"DEBUG: Failed to parse telemetry line: {line.strip()[:50]}")
                    continue
            
            print(f"DEBUG: Stream finished. Points sent: {points_sent}")
            
            # Safely check if the task failed
            if sandbox_task.done():
                try:
                    exc = sandbox_task.exception()
                    if exc: print(f"DEBUG: Sandbox task failed with exception: {exc}")
                except (asyncio.InvalidStateError, asyncio.CancelledError):
                    pass
                    
        finally:
            # 3. Clean up telemetry — fully async so the event loop is never blocked.
            print(f"DEBUG: Cleaning up telemetry. Sandbox status: {sandbox_task.done()}")
            try:
                if telemetry_process.poll() is None:
                    telemetry_process.terminate()
                # Wait for the process to exit, kill if it doesn't within 2s.
                try:
                    await asyncio.wait_for(
                        loop.run_in_executor(None, telemetry_process.wait),
                        timeout=2.0,
                    )
                except asyncio.TimeoutError:
                    telemetry_process.kill()
                    await loop.run_in_executor(None, telemetry_process.wait)
                # Drain any buffered stdout to prevent pipe deadlock.
                try:
                    remaining = await asyncio.wait_for(
                        loop.run_in_executor(None, telemetry_process.stdout.read),
                        timeout=1.0,
                    )
                    if remaining:
                        print(f"DEBUG: Drained {len(remaining)} bytes from telemetry stdout")
                except asyncio.TimeoutError:
                    pass
            except Exception as e:
                print(f"DEBUG: Telemetry cleanup error: {e}")

        # Get final result from sandbox
        sandbox_result = await sandbox_task
        
        # Final SCI Calculation
        duration = sandbox_result["duration"]
        
        # O (Operational) = Energy (J) * Grid Intensity (g/J)
        if request.use_live_grid:
            grid_result = await fetch_grid_intensity()
            effective_grid_intensity = grid_result["value"]
            grid_source = grid_result["source"]
            print(f"DEBUG: Using live/fallback grid intensity: {effective_grid_intensity} gCO₂/kWh "
                  f"(source: {grid_source}, zone: {grid_result.get('zone', 'IN-SO')})")
        else:
            effective_grid_intensity = request.gridIntensity
            grid_source = "manual"
            print(f"DEBUG: Using manual grid intensity override: {effective_grid_intensity} gCO₂/kWh")

        # Convert gCO₂/kWh → gCO₂/J (1 kWh = 3,600,000 J)
        grid_in_joules = effective_grid_intensity / 3600000.0
        o_carbon = total_energy_j * grid_in_joules

        
        # M (Embodied) = Time (s) * Embodied Carbon per second
        m_carbon = duration * EMBODIED_G_PER_S
        
        sci_carbon_g = o_carbon + m_carbon

        # --- Trace-Telemetry Join: attribute power_w to each executed line ---
        # Per-line try/except so a truncated final line from timeout never breaks the parse.
        trace_entries = []
        for raw_line in sandbox_result["output"].splitlines():
            try:
                if not raw_line.startswith('[TRACE]'):
                    continue
                parts = raw_line.split()
                if len(parts) >= 4:  # [TRACE] timestamp LINE n
                    trace_entries.append({
                        "timestamp": float(parts[1]),
                        "line": int(parts[3]),
                    })
            except (ValueError, IndexError):
                continue  # skip malformed or truncated lines

        # For each trace entry, find the nearest telemetry sample by timestamp
        line_power_accum: dict[int, list[float]] = {}
        if telemetry_log and trace_entries:
            tlog = telemetry_log  # local alias
            for entry in trace_entries:
                ts = entry["timestamp"]
                # Linear scan — traces are typically <200 entries, telemetry <1000
                nearest = min(tlog, key=lambda s: abs(s["timestamp"] - ts))
                ln = entry["line"]
                line_power_accum.setdefault(ln, []).append(nearest["power_w"])

        # Average power per line, compute range for normalisation
        line_power: dict[str, float] = {
            str(ln): round(sum(vals) / len(vals), 4)
            for ln, vals in line_power_accum.items()
        }

        # Cap to top-500 lines by power to prevent giant payloads on loop-heavy code
        if len(line_power) > 500:
            line_power = dict(
                sorted(line_power.items(), key=lambda x: x[1], reverse=True)[:500]
            )
            print(f"DEBUG: line_power truncated to top 500 lines by power")

        all_powers = list(line_power.values())
        line_power_min = round(min(all_powers), 4) if all_powers else 0.0
        line_power_max = round(max(all_powers), 4) if all_powers else 0.0
        print(f"DEBUG: line_power computed for {len(line_power)} distinct lines. "
              f"min={line_power_min}W max={line_power_max}W")

        # Strip [TRACE] lines — already parsed into line_power, not needed in payload
        clean_output = '\n'.join(
            line for line in sandbox_result["output"].split('\n')
            if not line.startswith('[TRACE]')
        ).strip()
        print(f"DEBUG: Output cleaned: {len(sandbox_result['output'])} bytes raw -> "
              f"{len(clean_output)} bytes clean")

        final_payload = {
            "type": "result",
            "energy_j": round(total_energy_j, 4),
            "carbon_g": round(sci_carbon_g, 4),
            "duration_s": round(duration, 4),
            "output": clean_output,
            "error": sandbox_result["error"],
            # Per-line power attribution for heatmap rendering
            "line_power": line_power,
            "line_power_min": line_power_min,
            "line_power_max": line_power_max,
        }

        print(f"DEBUG: Final payload preview: {str(final_payload)[:200]}...")
        print(f"DEBUG: Yielding final result. Size: {len(json.dumps(final_payload))}")
        yield f"data: {json.dumps(final_payload)}\n\n"

        # Persist this audit to SQLite (runs in thread pool to avoid blocking async loop)
        await loop.run_in_executor(
            executor,
            db.insert_audit,
            request.filename,
            round(total_energy_j, 4),
            round(sci_carbon_g, 4),
            round(duration, 4),
            round(effective_grid_intensity, 2),
            grid_source,
        )
        print(f"DEBUG: Audit persisted to DB for {request.filename}")

    return StreamingResponse(
        event_generator(),
        media_type="text/event-stream",
        headers={
            "X-Accel-Buffering": "no",
            "Cache-Control": "no-cache",
            "Connection": "keep-alive",
        }
    )