# Carbon-heavy: naive nested loop
import math

def compute_naive():
    result = 0
    for i in range(1000):
        for j in range(1000):
            result += math.sqrt(i * j)
    return result

if __name__ == "__main__":
    print(compute_naive())