import math
def compute():
    total = 0
    for i in range(1000):
        total += math.sqrt(i)
    return total

if __name__ == "__main__":
    compute()
