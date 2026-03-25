import subprocess
import re

def get_m1_wattage():
    # Requires sudo NOPASSWD configuration in /etc/sudoers
    cmd = ["sudo", "powermetrics", "-i", "100", "-n", "1", "--samplers", "cpu_power"]
    result = subprocess.check_output(cmd).decode("utf-8")
    
    # Parse "Combined Power (CPU + GPU + ANE)"
    match = re.search(r"Combined Power \(CPU \+ GPU \+ ANE\): (\d+) mW", result)
    if match:
        return int(match.group(1)) / 1000.0  # Convert mW to Watts
    return 0.0

if __name__ == "__main__":
    print(get_m1_wattage())