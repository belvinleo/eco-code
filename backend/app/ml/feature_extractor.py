import ast

FEATURE_COLUMNS = [
    "num_loops",
    "max_loop_depth",
    "num_function_calls",
    "num_comprehensions",
    "cyclomatic_complexity",
    "estimated_lines_executed",
    "loc"
]

def extract_features(code: str) -> dict:
    """Extract exactly 7 features from Python code using AST."""
    features = {col: 0 for col in FEATURE_COLUMNS}
    
    try:
        tree = ast.parse(code)
    except SyntaxError:
        # On unparseable code, return all 0s
        return features
        
    # 1. num_loops
    loops = [n for n in ast.walk(tree) if isinstance(n, (ast.For, ast.While))]
    features["num_loops"] = len(loops)
    
    # 2. max_loop_depth
    def get_max_depth(node, current_depth=0):
        if not hasattr(node, "body"):
            return current_depth
        
        max_child_depth = current_depth
        for child in ast.iter_child_nodes(node):
            if isinstance(child, (ast.For, ast.While)):
                child_depth = get_max_depth(child, current_depth + 1)
                max_child_depth = max(max_child_depth, child_depth)
            else:
                max_child_depth = max(max_child_depth, get_max_depth(child, current_depth))
        return max_child_depth
        
    features["max_loop_depth"] = get_max_depth(tree)
    
    # 3. num_function_calls
    calls = [n for n in ast.walk(tree) if isinstance(n, ast.Call)]
    features["num_function_calls"] = len(calls)
    
    # 4. num_comprehensions
    comps = [n for n in ast.walk(tree) if isinstance(n, (ast.ListComp, ast.SetComp, ast.DictComp, ast.GeneratorExp))]
    features["num_comprehensions"] = len(comps)
    
    # 5. cyclomatic_complexity
    # Base is 1 + count of specific branching nodes
    branch_nodes = [n for n in ast.walk(tree) if isinstance(n, (ast.If, ast.For, ast.While, ast.Try, ast.ExceptHandler))]
    bool_ops = [n for n in ast.walk(tree) if isinstance(n, ast.BoolOp) and isinstance(n.op, (ast.And, ast.Or))]
    
    # Each bool op adds N-1 to complexity (where N is number of values) - approximated here as len(bool_ops)
    bool_complexity = sum(len(op.values) - 1 for op in bool_ops)
    
    features["cyclomatic_complexity"] = 1 + len(branch_nodes) + bool_complexity
    
    # 6. estimated_lines_executed
    base = sum(1 for n in ast.walk(tree) if isinstance(n, ast.stmt))
    loop_multiplier = max(1, features["num_loops"] * 10)
    features["estimated_lines_executed"] = base * loop_multiplier
    
    # 7. loc (non-empty, non-comment lines)
    lines = code.split("\n")
    valid_lines = [l for l in lines if l.strip() and not l.strip().startswith("#")]
    features["loc"] = len(valid_lines)
    
    return features
