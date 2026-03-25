# Efficient utility — designed to pass carbon audit
def sum_range(n: int) -> int:
    """Sum of 0..n using formula instead of loop."""
    return n * (n + 1) // 2

def find_max(items: list) -> float:
    """Find maximum using built-in."""
    return max(items) if items else 0.0

def flatten(nested: list) -> list:
    """Flatten one level using comprehension."""
    return [item for sublist in nested for item in sublist]

if __name__ == "__main__":
    print(sum_range(1000))
    print(find_max([3, 1, 4, 1, 5, 9, 2, 6]))
    print(flatten([[1, 2], [3, 4], [5, 6]]))