from __future__ import annotations
import base64
import io
import logging
from dataclasses import dataclass
import numpy as np
import torch
import torch.nn as nn


logger = logging.getLogger(__name__)


class Embedding:
    """
    Static snapshot of a simulation run as a float32 tensor.
    Shape: [T+1, n_vars, n_realizations]
      - T+1            : simulation steps including the initial state at t=0
      - n_vars         : all parameters (stateful and stateless)
      - n_realizations : Monte Carlo draws; 1 for scalar simulations
    """

    def __init__(self, tensor: torch.Tensor, parameter_names: list[str]):
        self.tensor         = tensor
        self.parameter_names = parameter_names

    @property
    def steps(self) -> int:
        return self.tensor.shape[0] - 1

    @property
    def n_vars(self) -> int:
        return self.tensor.shape[1]

    @property
    def dimensionality(self) -> int:
        return self.tensor.shape[2]

    @classmethod
    def builder(
        cls,
        history:        dict,
        parameter_names: list[str],
        dimensionality: int = 1,
    ) -> Embedding:
        n_realizations = max(1, dimensionality)
        columns = []
        for name in parameter_names:
            # Each value in the history list may be a scalar or a list of MC draws.
            # broadcast_to ensures every step has exactly n_realizations values.
            step_values = [
                np.broadcast_to(
                    np.atleast_1d(np.asarray(value, dtype=np.float32)),
                    (n_realizations,),
                )
                for value in history.get(name, [])
            ]
            columns.append(np.stack(step_values))  # [T+1, n_realizations]

        shapes = [col.shape for col in columns]
        if len(set(shapes)) > 1:
            mismatched = {
                name: shape
                for name, shape in zip(parameter_names, shapes)
                if shape != shapes[0]
            }
            raise ValueError(
                f"Embedding shape mismatch — n_realizations={n_realizations}, "
                f"expected {shapes[0]}, offenders: {mismatched}"
            )

        matrix = np.stack(columns, axis=1)  # [T+1, n_vars, n_realizations]
        return cls(tensor=torch.from_numpy(matrix), parameter_names=parameter_names)


# ── ScillionNet ───────────────────────────────────────────────────────────────────

class ScillionNet(nn.Module):
    """
    VAR(1) fitted in a PCA subspace — handles collinearity and near-constant variables.

    Business simulations contain perfectly collinear variable pairs by conservation law
    (e.g. robot_arrival = -robot_delivery_out).  Fitting VAR(1) directly on all n variables
    creates an ill-conditioned least-squares problem: the minimum-norm solution inflates
    singular values in the collinear directions, the spectral clip then shrinks the entire
    transition matrix, and predictions collapse to zero.

    SVD solves this by finding the effective rank k of the data and fitting the dynamics
    in a well-conditioned k-dimensional subspace.  The resulting transition matrix is then
    back-projected to full variable space.

    Fit pipeline:
      1. RMS-normalise all variables            → scaled space (no centering, preserves zeros)
      2. Detect near-constant variables         → pin them during prediction
      3. SVD of the full data matrix            → keep top-k principal directions
      4. Build (state[t], state[t+1]) pairs     → in k-space, per simulation (no cross-boundary)
      5. Velocity-weighted ridge lstsq          → k×k transition matrix A_k
      6. Spectral norm clip on A_k              → before back-projection
      7. Back-project to full variable space    → rank-k transition matrix A_full
    """

    # ── Nested types ──────────────────────────────────────────────────────────

    @dataclass
    class TrainingResult:
        """All quantities produced during a single fit() call."""
        training_log:             list[dict]    # [{"epoch": 0, "loss": one_step_mse_k_space}]
        rms_scale:                torch.Tensor  # [n_vars]  RMS scale per variable
        dynamics_jacobian_matrix: torch.Tensor  # [n_vars, n_vars]  A_full (rank-k)

    # ── Class constants ───────────────────────────────────────────────────────

    # Fraction of the largest singular value below which a principal component is discarded.
    # Components below this threshold are either collinear combinations or numerical noise.
    SVD_THRESHOLD = 5e-3

    # Maximum spectral norm allowed for the k-space transition matrix before back-projection.
    # High value — only guards against IEEE float overflow, not real dynamics.
    SPECTRAL_NORM_CLIP = 1e6

    # Ridge regularisation strength.  The prior is A_k → I (identity), not A_k → 0,
    # because x[t+1] ≈ x[t] is a far more accurate prior for simulation data than zero.
    RIDGE_LAMBDA = 1.0

    # Safety margin over the max per-step k-space growth ratio seen during training.
    # If inference exceeds this envelope, the quadratic term is ill-conditioned and
    # the rollout falls back to the linear (DMD) update for all remaining steps.
    DMD_FALLBACK_MARGIN = 5.0
    
    CONSTANT_VARIABLE_THRESHOLD = 1e-8

    def __init__(self, n_vars: int) -> None:
        super().__init__()
        self.n_vars = n_vars

        # Transition matrix in full variable space (rank-k after back-projection).
        # Stored as [n_vars, n_vars]; applied as A @ x at each prediction step.
        self.register_buffer("A_flat",     torch.zeros(n_vars, n_vars))

        # Bias vector: mean residual over training data.
        # Captures systematic drift the linear fit cannot represent (e.g. a variable
        # that grows slightly faster than its linear predictors imply).
        self.register_buffer("bias",       torch.zeros(n_vars))

        # RMS scale per variable — normalises inputs and recovers real-world units.
        # Stored as x_std for API compatibility with existing serialised models.
        self.register_buffer("x_std",      torch.ones(n_vars))

        # Boolean mask of near-constant variables (parameters, fixed inputs).
        # These are restored to their initial scaled value after every prediction step.
        self.register_buffer("const_mask", torch.zeros(n_vars, dtype=torch.bool))

    # ── Fit ───────────────────────────────────────────────────────────────────

    def fit(
        self,
        embedding: Embedding | list[Embedding],
    ) -> ScillionNet.TrainingResult:
        embeddings: list[Embedding] = (
            [embedding] if isinstance(embedding, Embedding) else list(embedding)
        )
        trajectories, rms_scale, pca_basis = self._preprocess(embeddings)
        Z_t, Z_t1                          = self._build_state_pairs(trajectories, rms_scale, pca_basis)
        A_k, bias_k                        = self._regress_dynamics(Z_t, Z_t1)
        return self._finalize(A_k, bias_k, pca_basis, Z_t, Z_t1)

    def _preprocess(
        self,
        embeddings: list[Embedding],
    ) -> tuple[list[torch.Tensor], torch.Tensor, torch.Tensor]:
        """
        Phases 0-3: KDE mode extraction, RMS normalisation, const_mask, SVD.

        Returns:
          trajectories — list of KDE-collapsed, clamped [T+1, n_vars] tensors, one per embedding
          rms_scale    — [n_vars]  RMS scale per variable; stored to self.x_std
          pca_basis    — [n_vars, rank]  top-k right-singular vectors (projection into k-space)
        """
        # Phase 0: KDE mode extraction — collapse R Monte Carlo realizations to most probable value.
        # Inf/NaN can appear from division-by-zero in simulation formulas; clamp rather than propagate.
        trajectories: list[torch.Tensor] = []
        for embedding in embeddings:
            X            = self._kde(embedding.tensor)                             # [T+1, n_vars]
            trajectories.append(torch.nan_to_num(X, nan=0.0, posinf=1e9, neginf=-1e9).clamp(-1e9, 1e9))

        # Phase 1: RMS normalisation — scale each variable to O(1).
        # No mean subtraction: zero stays zero, ratios preserved, the full dynamic range
        # (growth, decay, oscillation) is captured by A and bias without centering.
        X_all     = torch.cat(trajectories, dim=0)                         # [total_T, n_vars]
        rms_scale = X_all.pow(2).mean(dim=0).sqrt().clamp(min=1e-6)        # [n_vars]
        self.x_std.copy_(rms_scale)
        X_scaled  = X_all / rms_scale                                      # [total_T, n_vars]

        # Phase 2: const_mask — flag variables that are exactly constant (fixed user inputs).
        # Threshold 1e-8: only pins variables whose std is numerically zero from the engine.
        # Computed parameters with any real dynamics are intentionally left free to evolve.
        self.const_mask.copy_(X_scaled.std(dim=0) < self.CONSTANT_VARIABLE_THRESHOLD)
        logger.info(f"[SERRANA] {self.const_mask.sum().item()} / {self.n_vars} variables flagged as near-constant")

        # Phase 3: SVD — find the effective rank k of the data.
        # Collinear variable pairs (e.g. arrival = -delivery) appear as near-zero singular values.
        # pca_basis = Vh[:rank].T projects the n_vars-dimensional state into a well-conditioned k-space.
        _, singular_values, Vh = torch.linalg.svd(X_scaled, full_matrices=False)
        rank      = int(max(1, (singular_values > self.SVD_THRESHOLD * singular_values[0]).sum()))
        rank      = min(rank, X_scaled.shape[0] - 2, self.n_vars)
        pca_basis = Vh[:rank].T   # [n_vars, rank]
        logger.info(f"[SERRANA] SVD: σ_max={singular_values[0]:.3f}, threshold={self.SVD_THRESHOLD * singular_values[0]:.4f}, rank k={rank} / {self.n_vars}")

        return trajectories, rms_scale, pca_basis

    def _build_state_pairs(
        self,
        trajectories: list[torch.Tensor],
        rms_scale:    torch.Tensor,
        pca_basis:    torch.Tensor,
    ) -> tuple[torch.Tensor, torch.Tensor]:
        """
        Build consecutive (t, t+1) state pairs projected into PCA subspace (k-space).

        Pairs never cross simulation boundaries — the last state of simulation i
        has no causal relationship to the first state of simulation j.

        Returns:
          Z_t  — [total_T, rank]  states at time t
          Z_t1 — [total_T, rank]  states at time t+1
        """
        Z_t_list:  list[torch.Tensor] = []
        Z_t1_list: list[torch.Tensor] = []
        for trajectory in trajectories:
            if trajectory.size(0) < 2:
                continue
            Z = (trajectory / rms_scale) @ pca_basis                       # [T+1, rank]
            Z_t_list.append(Z[:-1])
            Z_t1_list.append(Z[1:])
        return torch.cat(Z_t_list), torch.cat(Z_t1_list)                   # [total_T, rank] each

    def _regress_dynamics(
        self,
        Z_t:  torch.Tensor,
        Z_t1: torch.Tensor,
    ) -> tuple[torch.Tensor, torch.Tensor]:
        """
        Velocity-weighted ridge least-squares in k-space → (A_k, bias_k).

        Velocity weighting: equilibrium-dominated simulations have many near-zero-velocity
        steps; uniform lstsq → A_k ≈ 0 → flat predictions. Up-weighting high-velocity
        transitions ensures A_k captures causal dynamics.

        Ridge prior A_k → I: x[t+1] ≈ x[t] is far more accurate than x[t+1] ≈ 0
        for simulation data. Standard ridge collapses predictions at equilibrium.

        lstsq solves  Z_t1 ≈ Z_t @ A_k.T  →  A_k = solution.T
        """
        rank      = Z_t.shape[1]
        velocity  = (Z_t1 - Z_t).norm(dim=1).clamp(min=1e-4)
        sqrt_w    = (velocity / velocity.mean()).clamp(max=10.0).sqrt().unsqueeze(1)
        ridge_eye = (self.RIDGE_LAMBDA ** 0.5) * torch.eye(rank, dtype=Z_t.dtype)

        A_k = torch.nan_to_num(
            torch.linalg.lstsq(
                torch.cat([Z_t  * sqrt_w, ridge_eye]),
                torch.cat([Z_t1 * sqrt_w, ridge_eye]),
            ).solution
        ).T
        bias_k = torch.nan_to_num((Z_t1 - Z_t @ A_k.T).mean(dim=0))
        return A_k, bias_k

    def _finalize(
        self,
        A_k:       torch.Tensor,
        bias_k:    torch.Tensor,
        pca_basis: torch.Tensor,
        Z_t:       torch.Tensor,
        Z_t1:      torch.Tensor,
    ) -> ScillionNet.TrainingResult:
        """
        Spectral clip on A_k, back-project to full variable space, store buffers.

        Spectral clip is applied in k-space where eigenvalues have correct semantics —
        not inflated by the collinear directions removed by SVD.
        A_full = pca_basis @ A_k @ pca_basis.T  is rank-k in full n_vars space.
        """
        spectral_norm = torch.linalg.svdvals(A_k).max().clamp(min=1e-8)
        if spectral_norm > self.SPECTRAL_NORM_CLIP:
            A_k = A_k * (self.SPECTRAL_NORM_CLIP / spectral_norm)
        logger.info(f"[SERRANA] A_k σ_max={spectral_norm:.4f} (clipped to {self.SPECTRAL_NORM_CLIP}), bias_k norm={bias_k.norm():.4f}")

        A_full    = torch.nan_to_num(pca_basis @ A_k @ pca_basis.T)
        bias_full = torch.nan_to_num(pca_basis @ bias_k)
        self.A_flat.copy_(A_full)
        self.bias.copy_(bias_full)

        one_step_mse = float(nn.functional.mse_loss(Z_t @ A_k.T + bias_k, Z_t1))

        return ScillionNet.TrainingResult(
            training_log             = [{"epoch": 0, "loss": one_step_mse}],
            rms_scale                = self.x_std,
            dynamics_jacobian_matrix = A_full,
        )

    # ── Predict ───────────────────────────────────────────────────────────────

    @staticmethod
    def _parse_bounds(
        parameter_bounds: list[list[float | None]] | None,
    ) -> tuple[torch.Tensor | None, torch.Tensor | None]:
        """Convert parameter_bounds list to lower/upper tensors, or (None, None) if unset."""
        if not parameter_bounds:
            return None, None
        lower = torch.tensor(
            [b[0] if b[0] is not None else float("-inf") for b in parameter_bounds],
            dtype=torch.float32,
        )
        upper = torch.tensor(
            [b[1] if b[1] is not None else float("inf") for b in parameter_bounds],
            dtype=torch.float32,
        )
        return lower, upper

    def predict_n_steps(
        self,
        input_vector:    torch.Tensor,
        n_steps:         int,
        x_range:         torch.Tensor,
        parameter_bounds: list[list[float | None]] | None = None,
    ) -> list[dict]:
        rms_scale = x_range.clamp(min=1e-6)
        lower_bounds, upper_bounds = self._parse_bounds(parameter_bounds)


        # Scale input to RMS-normalised space (no centering — RMS normalisation has no mean).
        current_state_scaled = input_vector / rms_scale

        # Preserve the initial scaled state for near-constant variables (parameters, fixed inputs).
        # These are restored after every step to prevent the dynamics model from drifting them.
        initial_state_scaled = current_state_scaled.clone()

        predictions: list[dict] = []
        with torch.no_grad():
            for step in range(n_steps):
                current_state_scaled = self.A_flat @ current_state_scaled + self.bias  # type: ignore[operator]
                current_state_scaled[self.const_mask] = initial_state_scaled[self.const_mask]

                prediction = current_state_scaled * rms_scale  # recover real-world units

                if step == 0:
                    logger.info(f"[SERRANA predict] step 1 prediction[:3]={prediction[:3].tolist()}")

                if lower_bounds is not None:
                    prediction = torch.maximum(prediction, lower_bounds)
                if upper_bounds is not None:
                    prediction = torch.minimum(prediction, upper_bounds)

                predictions.append({
                    "step":       step + 1,
                    "prediction": prediction.tolist(),
                })

        return predictions

    # ── Serialization ─────────────────────────────────────────────────────────

    def to_base64(self) -> str:
        buffer = io.BytesIO()
        torch.save(self.state_dict(), buffer)
        return base64.b64encode(buffer.getvalue()).decode()

    @classmethod
    def from_base64(cls, b64: str, n_vars: int) -> ScillionNet:
        loaded_state = torch.load(io.BytesIO(base64.b64decode(b64)), weights_only=True)
        if "B_structural" in loaded_state:
            return ScillionNetStructural.from_base64(b64, n_vars)
        if "B_k" in loaded_state:
            return ScillionNetAnalyticEDMD.from_base64(b64, n_vars)
        network = cls(n_vars=n_vars)
        network.load_state_dict(loaded_state, strict=False)
        network.eval()
        return network

    # ── KDE mode extraction ───────────────────────────────────────────────────

    @staticmethod
    def _kde(tensor: torch.Tensor) -> torch.Tensor:
        """
        Collapse the Monte Carlo realization dimension to the most probable value.

        Input:  [T+1, n_vars, n_realizations]
        Output: [T+1, n_vars]

        Uses Gaussian KDE mean shift starting from the MEDIAN.  The median is a more
        robust initialisation than the mean for multimodal distributions.  Bandwidth
        follows Scott's rule: h = n_realizations^(-1/5) · std(x).

        For n_realizations=1 (scalar simulations), returns the single value unchanged.
        """
        n_realizations = tensor.shape[-1]
        if n_realizations == 1:
            return tensor.squeeze(-1)

        median = tensor.median(dim=-1).values                           # [T+1, n_vars]
        bandwidth = tensor.std(dim=-1).clamp(min=1e-6) * (n_realizations ** -0.2)

        for _ in range(10):
            # Gaussian kernel: each realization contributes proportionally to its proximity
            # to the current mode estimate.
            normalised_distance = (tensor - median.unsqueeze(-1)) / bandwidth.unsqueeze(-1)
            kernel_weights      = torch.exp(-0.5 * normalised_distance ** 2)
            kernel_weights      = kernel_weights / kernel_weights.sum(dim=-1, keepdim=True)
            median                = (kernel_weights * tensor).sum(dim=-1)

        return median

