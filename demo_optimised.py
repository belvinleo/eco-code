# Carbon-light: vectorised equivalent
import numpy as np

def compute_optimised():
    i = np.arange(1000)
    j = np.arange(1000)
    result = np.sum(np.sqrt(np.outer(i, j)))
    return result

if __name__ == "__main__":
    print(compute_optimised())