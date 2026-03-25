import random
import pathlib
import sys
import numpy as np
from sklearn.ensemble import GradientBoostingRegressor
from sklearn.model_selection import train_test_split
from sklearn.metrics import mean_absolute_error
import joblib
from app.ml.feature_extractor import FEATURE_COLUMNS

def train_model():
    # 1. Generate 800 synthetic training samples
    n_samples = 800
    X = []
    y = []
    
    random.seed(42)
    np.random.seed(42)
    
    for _ in range(n_samples):
        num_loops = random.randint(0, 20)
        max_loop_depth = random.randint(0, min(num_loops, 5) if num_loops > 0 else 0)
        num_function_calls = random.randint(0, 30)
        num_comprehensions = random.randint(0, 10)
        cyclomatic_complexity = num_loops + random.randint(0, 10)
        estimated_lines_executed = random.randint(5, 50) * max(1, num_loops * random.randint(5, 20))
        loc = random.randint(5, 100)
        
        # Build feature vector matching FEATURE_COLUMNS exactly
        feature_vec = [
            num_loops,
            max_loop_depth,
            num_function_calls,
            num_comprehensions,
            cyclomatic_complexity,
            estimated_lines_executed,
            loc
        ]
        
        # Compute target carbon_g 
        base = (
            0.004  * num_loops +
            0.002  * max_loop_depth +
            0.001  * num_function_calls +
            0.003  * num_comprehensions +
            0.00005 * estimated_lines_executed +
            0.0001 * cyclomatic_complexity
        )
        carbon_g = base * random.uniform(0.7, 1.3) * 0.001
        carbon_g = max(carbon_g, 0.000001)
        
        X.append(feature_vec)
        y.append(carbon_g)
        
    X = np.array(X)
    y = np.array(y)
    
    # 80/20 train-test split
    X_train, X_test, y_train, y_test = train_test_split(X, y, test_size=0.2, random_state=42)
    
    # 2. Train GradientBoostingRegressor
    model = GradientBoostingRegressor(
        n_estimators=200, 
        max_depth=4, 
        learning_rate=0.05, 
        random_state=42
    )
    model.fit(X_train, y_train)
    
    # 3. Compute simple confidence interval metric (residual std)
    y_pred = model.predict(X_test)
    residuals = y_test - y_pred
    residual_std = np.std(residuals)
    mae = mean_absolute_error(y_test, y_pred)
    
    # 4. Save models
    # Save the files alongside this script (backend/app/ml/)
    ml_dir = pathlib.Path(__file__).parent
    
    model_path = ml_dir / "carbon_model.pkl"
    std_path = ml_dir / "residual_std.pkl"
    
    joblib.dump(model, model_path)
    joblib.dump(float(residual_std), std_path)
    
    # 5. Print training report
    print(f"Trained on {n_samples} samples. Holdout MAE: {mae:.6f} g. Residual std: {residual_std:.6f}")

if __name__ == "__main__":
    train_model()
