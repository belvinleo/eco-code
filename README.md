# Eco-Code

A sustainability-focused VS Code extension and backend service that predicts, measures, and enforces carbon footprints for Python code.

## 🌱 Carbon CI

### How it works
Every pull request targeting `main` triggers a carbon audit on all changed `.py` files.
The workflow starts the FastAPI backend in mock telemetry mode (no Apple Silicon required),
runs each file through the Docker sandbox, and checks the emitted CO₂ against a threshold.

### Setting the threshold
In your GitHub repository, go to Settings → Variables → Actions and create:
  CARBON_THRESHOLD_G = 0.5    # grams of CO₂ — adjust to your project's baseline

### Reading the results
Each PR will show a "Carbon Audit Results" summary in the Actions tab listing
every changed file, its carbon output, and pass/fail status.

### Running locally
Start the backend first, then:
  python .github/scripts/run_audit.py --file yourscript.py --threshold 0.5
