"""Service for tracking LLM token usage and costs."""
from datetime import datetime
from typing import Dict, Optional
import os
import threading


# Pricing per million tokens (MTok)
PRICING = {
    # Anthropic Claude models
    "claude-sonnet-4-5-20250514": {"input": 3.0, "output": 15.0},
    "claude-sonnet-4-5": {"input": 3.0, "output": 15.0},
    "sonnet-4-5": {"input": 3.0, "output": 15.0},
    "claude-haiku-4-5-20241022": {"input": 1.0, "output": 5.0},
    "claude-haiku-4-5": {"input": 1.0, "output": 5.0},
    "haiku-4-5": {"input": 1.0, "output": 5.0},
    # Google Gemini models (Vertex AI pricing)
    "gemini-2.5-flash": {"input": 0.15, "output": 0.60},  # < 200k context
    "gemini-2.5-pro": {"input": 1.25, "output": 10.0},    # < 200k context
    "gemini-2.0-flash": {"input": 0.10, "output": 0.40},
    "gemini-1.5-flash": {"input": 0.075, "output": 0.30},
    "gemini-1.5-pro": {"input": 1.25, "output": 5.0},
}


def get_pricing(model: str) -> Optional[Dict[str, float]]:
    """Get pricing for a model. Returns None if model not in pricing list."""
    model_lower = model.lower()
    
    # Direct match
    if model_lower in PRICING:
        return PRICING[model_lower]
    
    # Partial match
    for key, pricing in PRICING.items():
        if key in model_lower:
            return pricing
    
    # Fallback based on model family - Anthropic
    if "sonnet" in model_lower:
        return PRICING["sonnet-4-5"]
    if "haiku" in model_lower:
        return PRICING["haiku-4-5"]
    
    # Fallback based on model family - Google Gemini
    if "gemini-2.5-flash" in model_lower:
        return PRICING["gemini-2.5-flash"]
    if "gemini-2.5-pro" in model_lower:
        return PRICING["gemini-2.5-pro"]
    if "gemini-2.0" in model_lower:
        return PRICING["gemini-2.0-flash"]
    if "gemini-1.5-flash" in model_lower:
        return PRICING["gemini-1.5-flash"]
    if "gemini-1.5-pro" in model_lower:
        return PRICING["gemini-1.5-pro"]
    if "gemini" in model_lower:
        return PRICING["gemini-2.5-flash"]  # Default Gemini pricing
    
    return None


class TokenTracker:
    """
    Thread-safe tracker for LLM token usage across agents.
    
    Usage:
        tracker = TokenTracker()
        tracker.record("disease_agent", "claude-haiku-4-5", 1000, 500)
        tracker.record("penetrance_agent", "claude-haiku-4-5", 800, 400)
        tracker.write_report("/path/to/run/token_usage.txt")
    """
    
    _instance = None
    _lock = threading.Lock()
    
    def __init__(self):
        self._data: Dict[str, Dict] = {}
        self._model: Optional[str] = None
        self._run_start: Optional[datetime] = None
        self._num_papers: Optional[int] = None
        self._use_abstracts: Optional[bool] = None
        self._data_lock = threading.Lock()
    
    @classmethod
    def get_instance(cls) -> "TokenTracker":
        """Get or create the singleton instance."""
        with cls._lock:
            if cls._instance is None:
                cls._instance = cls()
            return cls._instance
    
    @classmethod
    def reset_instance(cls):
        """Reset the singleton instance (for testing or new runs)."""
        with cls._lock:
            cls._instance = None
    
    def reset(self):
        """Reset all tracking data for a new run."""
        with self._data_lock:
            self._data = {}
            self._model = None
            self._run_start = datetime.now()
            self._num_papers = None
            self._use_abstracts = None
    
    def set_run_config(self, model: str, num_papers: int, use_abstracts: bool):
        """
        Set the run configuration for the report header.
        
        Args:
            model: Model name (e.g., "claude-haiku-4-5")
            num_papers: Number of papers used
            use_abstracts: Whether abstracts are used
        """
        with self._data_lock:
            self._model = model
            self._num_papers = num_papers
            self._use_abstracts = use_abstracts
    
    def record(self, agent_name: str, model: str, input_tokens: int, output_tokens: int):
        """
        Record token usage for an agent.
        
        Args:
            agent_name: Name of the agent (e.g., "disease_agent", "penetrance_agent")
            model: Model used (e.g., "claude-haiku-4-5")
            input_tokens: Number of input tokens
            output_tokens: Number of output tokens
        """
        with self._data_lock:
            if self._run_start is None:
                self._run_start = datetime.now()
            
            if self._model is None:
                self._model = model
            
            if agent_name not in self._data:
                self._data[agent_name] = {
                    "model": model,
                    "input_tokens": 0,
                    "output_tokens": 0,
                    "call_count": 0,
                }
            
            self._data[agent_name]["input_tokens"] += input_tokens
            self._data[agent_name]["output_tokens"] += output_tokens
            self._data[agent_name]["call_count"] += 1
    
    def get_totals(self) -> Dict:
        """Get total token counts across all agents."""
        with self._data_lock:
            total_input = sum(d["input_tokens"] for d in self._data.values())
            total_output = sum(d["output_tokens"] for d in self._data.values())
            return {
                "input_tokens": total_input,
                "output_tokens": total_output,
                "total_tokens": total_input + total_output,
            }
    
    def calculate_cost(self, model: str, input_tokens: int, output_tokens: int) -> Optional[Dict]:
        """
        Calculate cost for given token counts.
        
        Returns:
            Dict with input_cost, output_cost, total_cost or None if model not priced
        """
        pricing = get_pricing(model)
        if pricing is None:
            return None
        
        input_cost = (input_tokens / 1_000_000) * pricing["input"]
        output_cost = (output_tokens / 1_000_000) * pricing["output"]
        
        return {
            "input_cost": input_cost,
            "output_cost": output_cost,
            "total_cost": input_cost + output_cost,
        }
    
    def generate_report(self, run_name: str = "unknown") -> str:
        """
        Generate a text report of token usage.
        
        Args:
            run_name: Name of the run for the report header
            
        Returns:
            Formatted text report
        """
        with self._data_lock:
            abstracts_str = "Yes" if self._use_abstracts else "No"
            lines = [
                "=" * 50,
                "TOKEN USAGE REPORT",
                f"Run: {run_name}",
                f"Date: {self._run_start.strftime('%Y-%m-%d %H:%M:%S') if self._run_start else 'N/A'}",
                f"Model: {self._model or 'N/A'}",
                f"Num papers: {self._num_papers or 'N/A'}",
                f"Use abstracts: {abstracts_str if self._use_abstracts is not None else 'N/A'}",
                "=" * 50,
                "",
                "DETAIL PAR AGENT:",
                "-" * 50,
            ]
            
            total_input = 0
            total_output = 0
            total_cost = 0.0
            has_pricing = self._model and get_pricing(self._model) is not None
            
            # Sort agents for consistent output
            for agent_name in sorted(self._data.keys()):
                data = self._data[agent_name]
                input_tokens = data["input_tokens"]
                output_tokens = data["output_tokens"]
                call_count = data["call_count"]
                model = data["model"]
                
                total_input += input_tokens
                total_output += output_tokens
                
                lines.append(f"{agent_name}:")
                lines.append(f"  Calls: {call_count}")
                lines.append(f"  Tokens input:  {input_tokens:,}")
                lines.append(f"  Tokens output: {output_tokens:,}")
                
                cost_info = self.calculate_cost(model, input_tokens, output_tokens)
                if cost_info:
                    agent_cost = cost_info["total_cost"]
                    total_cost += agent_cost
                    lines.append(
                        f"  Cost: ${cost_info['input_cost']:.4f} (input) + "
                        f"${cost_info['output_cost']:.4f} (output) = ${agent_cost:.4f}"
                    )
                else:
                    lines.append(f"  Cost: N/A (model not in pricing list)")
                
                lines.append("")
            
            # Totals section
            lines.extend([
                "-" * 50,
                "TOTAUX:",
                "-" * 50,
                f"Total tokens input:  {total_input:,}",
                f"Total tokens output: {total_output:,}",
                f"Total tokens:        {total_input + total_output:,}",
                "",
            ])
            
            if has_pricing:
                lines.append(f"COÛT TOTAL: ${total_cost:.4f}")
            else:
                lines.append("COÛT TOTAL: N/A (model not in pricing list)")
            
            lines.append("=" * 50)
            
            return "\n".join(lines)
    
    def write_report(self, filepath: str, run_name: str = "unknown"):
        """
        Write the token usage report to a file.
        
        Args:
            filepath: Path to the output file
            run_name: Name of the run for the report header
        """
        report = self.generate_report(run_name)
        os.makedirs(os.path.dirname(filepath), exist_ok=True)
        with open(filepath, "w", encoding="utf-8") as f:
            f.write(report)
        print(f"[TokenTracker] Report written to {filepath}")
    
    def append_to_report(self, filepath: str, gene_name: str):
        """
        Append current tracking data to an existing report file.
        Used for incremental updates (e.g., after each gene in webapp).
        
        Args:
            filepath: Path to the output file
            gene_name: Name of the gene just processed
        """
        with self._data_lock:
            if not self._data:
                return
            
            # Check if file exists - if not, add header
            os.makedirs(os.path.dirname(filepath), exist_ok=True)
            file_exists = os.path.exists(filepath) and os.path.getsize(filepath) > 0
            
            lines = []
            
            if not file_exists:
                # Add header with model and config info
                abstracts_str = "Yes" if self._use_abstracts else "No"
                lines.extend([
                    "=" * 50,
                    "TOKEN USAGE REPORT",
                    f"Model: {self._model or 'N/A'}",
                    f"Num papers: {self._num_papers or 'N/A'}",
                    f"Use abstracts: {abstracts_str if self._use_abstracts is not None else 'N/A'}",
                    f"Started: {datetime.now().strftime('%Y-%m-%d %H:%M:%S')}",
                    "=" * 50,
                ])
            
            lines.extend([
                "",
                f"--- Gene: {gene_name} ---",
                f"Timestamp: {datetime.now().strftime('%Y-%m-%d %H:%M:%S')}",
            ])
            
            total_input = 0
            total_output = 0
            total_cost = 0.0
            
            for agent_name in sorted(self._data.keys()):
                data = self._data[agent_name]
                input_tokens = data["input_tokens"]
                output_tokens = data["output_tokens"]
                model = data["model"]
                
                total_input += input_tokens
                total_output += output_tokens
                
                cost_info = self.calculate_cost(model, input_tokens, output_tokens)
                cost_str = f"${cost_info['total_cost']:.4f}" if cost_info else "N/A"
                if cost_info:
                    total_cost += cost_info['total_cost']
                
                lines.append(
                    f"  {agent_name}: {input_tokens:,} in / {output_tokens:,} out = {cost_str}"
                )
            
            # Add gene total
            lines.append(f"  ----")
            lines.append(f"  TOTAL: {total_input:,} in / {total_output:,} out = ${total_cost:.4f}")
            lines.append("")
            
            # Update cumulative totals file
            self._update_cumulative_totals(filepath, total_input, total_output, total_cost)
            
            with open(filepath, "a", encoding="utf-8") as f:
                f.write("\n".join(lines))
    
    def _update_cumulative_totals(self, filepath: str, input_tokens: int, output_tokens: int, cost: float):
        """
        Update cumulative totals in a separate file.
        """
        totals_path = filepath.replace(".txt", "_totals.txt")
        
        # Read existing totals
        cumul_input = 0
        cumul_output = 0
        cumul_cost = 0.0
        gene_count = 0
        
        if os.path.exists(totals_path):
            try:
                with open(totals_path, "r", encoding="utf-8") as f:
                    for line in f:
                        if line.startswith("cumul_input="):
                            cumul_input = int(line.split("=")[1].strip())
                        elif line.startswith("cumul_output="):
                            cumul_output = int(line.split("=")[1].strip())
                        elif line.startswith("cumul_cost="):
                            cumul_cost = float(line.split("=")[1].strip())
                        elif line.startswith("gene_count="):
                            gene_count = int(line.split("=")[1].strip())
            except Exception:
                pass
        
        # Update totals
        cumul_input += input_tokens
        cumul_output += output_tokens
        cumul_cost += cost
        gene_count += 1
        
        # Write updated totals
        os.makedirs(os.path.dirname(totals_path), exist_ok=True)
        with open(totals_path, "w", encoding="utf-8") as f:
            f.write(f"cumul_input={cumul_input}\n")
            f.write(f"cumul_output={cumul_output}\n")
            f.write(f"cumul_cost={cumul_cost}\n")
            f.write(f"gene_count={gene_count}\n")
            f.write("\n")
            f.write("=" * 50 + "\n")
            f.write("CUMULATIVE TOTALS\n")
            f.write("=" * 50 + "\n")
            f.write(f"Genes processed: {gene_count}\n")
            f.write(f"Total tokens input:  {cumul_input:,}\n")
            f.write(f"Total tokens output: {cumul_output:,}\n")
            f.write(f"Total tokens:        {cumul_input + cumul_output:,}\n")
            f.write(f"COÛT TOTAL: ${cumul_cost:.4f}\n")
            f.write("=" * 50 + "\n")


# Convenience function for global access
def get_tracker() -> TokenTracker:
    """Get the global TokenTracker instance."""
    return TokenTracker.get_instance()

