# Deliberately heavy — guaranteed to breach any small budget
def heavy_computation():
    total = 0
    for i in range(5000):
        for j in range(500):
            total += i ** 2 + j ** 2
    return total

def light_task():
    return sum(range(100))

if __name__ == "__main__":
    print(heavy_computation())
    print(light_task())