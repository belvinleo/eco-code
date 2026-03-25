import argparse
import json
import os
import sys
import urllib.request
import urllib.error

def main():
    parser = argparse.ArgumentParser(description="Run Carbon Audit")
    parser.add_argument("--file", required=True, help="Path to the Python file to audit")
    parser.add_argument("--threshold", type=float, default=1.0, help="Carbon threshold in grams")
    parser.add_argument("--backend", default="http://localhost:8000", help="Backend URL")
    parser.add_argument("--timeout", type=int, default=60, help="Max wait time in seconds")
    args = parser.parse_args()

    if not os.path.exists(args.file):
        print(f"Error: File {args.file} not found.", file=sys.stderr)
        sys.exit(2)

    with open(args.file, "r") as f:
        code_content = f.read()

    filename = os.path.basename(args.file)
    url = f"{args.backend}/audit"

    payload = {
        "code": code_content,
        "filename": filename,
        "vCpu": 0.1,
        "memory": 256,
        "gridIntensity": 0
    }
    
    data = json.dumps(payload).encode("utf-8")
    req = urllib.request.Request(url, data=data, headers={"Content-Type": "application/json"})

    try:
        response = urllib.request.urlopen(req, timeout=args.timeout)
    except Exception as e:
        print(f"Error connecting to backend: {e}", file=sys.stderr)
        sys.exit(2)

    result_payload = None

    try:
        for line in response:
            line_str = line.decode("utf-8").strip()
            if not line_str.startswith("data: "):
                continue

            json_str = line_str[6:].strip()
            if not json_str:
                continue

            try:
                event = json.loads(json_str)
                if event.get("type") == "result":
                    result_payload = event
                    break
            except json.JSONDecodeError:
                pass
    except Exception as e:
        print(f"Error reading SSE stream: {e}", file=sys.stderr)
        sys.exit(2)

    if not result_payload:
        print("Timeout or stream ended without result event.", file=sys.stderr)
        sys.exit(2)

    energy_j = result_payload.get("energy_j")
    carbon_g = result_payload.get("carbon_g")
    duration_s = result_payload.get("duration_s")

    print(f"File:     {filename}")
    if energy_j is not None and carbon_g is not None:
        print(f"Energy:   {energy_j:.4f} J")
        print(f"Carbon:   {carbon_g:.6f} g CO₂")
        print(f"Duration: {duration_s:.4f} s")
        
        if carbon_g <= args.threshold:
            print("Status:   ✅ PASS")
            sys.exit(0)
        else:
            print("Status:   ❌ FAIL")
            sys.exit(1)
    else:
        print("Error: Missing metrics in result payload.", file=sys.stderr)
        error_msg = result_payload.get("error")
        if error_msg:
            print(f"Details: {error_msg}", file=sys.stderr)
        sys.exit(2)

if __name__ == "__main__":
    main()
