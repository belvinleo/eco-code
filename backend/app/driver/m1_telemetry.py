import subprocess
import json
import time
import sys
import re
import os

def gather_telemetry():
    """
    Subprocesses `sudo powermetrics` and parses Combined Power, CPU Temp, and GPU active%.
    Runs at 50ms intervals.
    """
    print("TELEMETRY_START", flush=True) # Handshake for main process
    
    POWERMETRICS = "/usr/bin/powermetrics"

    # Test sudo access using the exact binary the sudoers rule covers.
    # sudo -n true would fail if only powermetrics is whitelisted.
    try:
        test = subprocess.run(
            ["sudo", "-n", POWERMETRICS, "--help"],
            capture_output=True,
        )
        can_run_sudo = test.returncode == 0
    except Exception:
        can_run_sudo = False

    print(f"DEBUG: Driver UID: {os.getuid()}", file=sys.stderr)

    if can_run_sudo:
        try:
            print("DEBUG: Attempting to start powermetrics...", file=sys.stderr)
            process = subprocess.Popen(
                ["sudo", POWERMETRICS, "--samplers", "cpu_power,gpu_power", "-i", "50"],
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                text=True,
                bufsize=1
            )
            
            # Check if it died immediately
            time.sleep(0.5)
            if process.poll() is not None:
                _, err = process.communicate()
                print(f"DEBUG: powermetrics failed immediately: {err}", file=sys.stderr)
                return

            power_pattern = re.compile(r"Combined Power \(CPU \+ GPU \+ ANE\):\s*(\d+)\s*mW")
            gpu_pattern = re.compile(r"GPU HW active:\s*(\d+)%")
            temp_pattern = re.compile(r"CPU die temperature:\s*(\d+\.\d+)\s*C")
            
            current_gpu = 0
            current_temp = 45.0
            
            print("DEBUG: Entering output loop...", file=sys.stderr)
            line_count = 0
            for line in process.stdout:
                if line_count < 10:
                    print(f"DEBUG: Raw Line {line_count}: {line.strip()}", file=sys.stderr)
                    line_count += 1
                
                g_match = gpu_pattern.search(line)
                if g_match: current_gpu = int(g_match.group(1))
                
                t_match = temp_pattern.search(line)
                if t_match: current_temp = float(t_match.group(1))

                p_match = power_pattern.search(line)
                if p_match:
                    power_mw = int(p_match.group(1))
                    data = {
                        "timestamp_ms": int(time.time() * 1000),
                        "power_w": round(power_mw / 1000.0, 3),
                        "gpu_util": current_gpu,
                        "cpu_temp": current_temp
                    }
                    print(json.dumps(data), flush=True)
            
            print("DEBUG: powermetrics stdout closed.", file=sys.stderr)
            if process.poll() is not None:
                _, err = process.communicate()
                if err: print(f"DEBUG: powermetrics stderr: {err}", file=sys.stderr)

        except Exception as e:
            print(f"DEBUG: Telemetry Exception: {e}", file=sys.stderr)
            if 'process' in locals(): process.terminate()
            sys.exit(1)
    else:
        print("DEBUG: sudo -n true failed. Using mock mode.", file=sys.stderr)
        # Fallback Mock Mode (50ms interval)
        try:
            base_power = 2.5
            temp = 45.0
            while True:
                power_w = base_power + (time.time() % 3)
                gpu = int(min(100, (power_w - 2.5) * 20))
                temp = min(60.0, temp + (power_w > 4.0 and 0.2 or -0.1))
                
                data = {
                    "timestamp_ms": int(time.time() * 1000),
                    "power_w": round(power_w, 3),
                    "gpu_util": gpu,
                    "cpu_temp": round(temp, 1)
                }
                print(json.dumps(data), flush=True)
                time.sleep(0.05) # 50ms
        except KeyboardInterrupt:
            sys.exit(0)

if __name__ == "__main__":
    gather_telemetry()
