# Heavy pipeline — designed to exceed carbon threshold
def matrix_multiply_naive(n: int = 200) -> float:
    """Naive matrix multiply — O(n^3) carbon cost."""
    a = [[i * j for j in range(n)] for i in range(n)]
    b = [[i + j for j in range(n)] for i in range(n)]
    result = 0
    for i in range(n):
        for j in range(n):
            for k in range(n):
                result += a[i][k] * b[k][j]
    return result

def repeated_string_concat(n: int = 10000) -> str:
    """Anti-pattern: string concat in loop."""
    result = ""
    for i in range(n):
        result += str(i)
    return result

if __name__ == "__main__":
    print(matrix_multiply_naive(100))
    print(len(repeated_string_concat()))