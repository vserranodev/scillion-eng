"""
World-model layer — a system's fingerprint as the spectrum of a matrix read from it.

A model is embedded by the eigenvalue spectrum of a symmetric matrix built from it — the Hessian
coupling (`embed`) or the value-based correlation (`_embedding`) — reduced to fixed-length moments,
invariant to variable relabeling and system size, so distance means "structurally similar".

`Train` is the continuous learning loop: it builds candidate representations, scores how much of a
diverse battery of descriptors each reconstructs, and learns the canonical compression M by
reduced-rank regression. Its data source is parametrizable — synthetic systems from `_generate`,
real systems injected as `states`, or both — so the embedding self-improves as more data arrives.
"""
import os
import sys

import numpy as np
import torch

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..", "..")))
from backend.engine import Element, Parameter, State


class TorchElement(Element):
    """Torch-backed Element: same operator semantics (comparisons → 0/1 floats), but `.value` is a
    torch tensor, so the forward pass builds an autograd graph and the Hessian comes from
    double-backward. The inherited NumPy backprop is unused."""

    @staticmethod
    def tensor(x):
        return x.value if isinstance(x, TorchElement) else x if torch.is_tensor(x) else torch.tensor(float(x))

    def __init__(self, x):
        self.value = TorchElement.tensor(x)

    def __add__(self, other):      return TorchElement(self.value + TorchElement.tensor(other))
    def __radd__(self, other):     return TorchElement(TorchElement.tensor(other) + self.value)
    def __sub__(self, other):      return TorchElement(self.value - TorchElement.tensor(other))
    def __rsub__(self, other):     return TorchElement(TorchElement.tensor(other) - self.value)
    def __mul__(self, other):      return TorchElement(self.value * TorchElement.tensor(other))
    def __rmul__(self, other):     return TorchElement(TorchElement.tensor(other) * self.value)
    def __truediv__(self, other):  return TorchElement(self.value / TorchElement.tensor(other))
    def __rtruediv__(self, other): return TorchElement(TorchElement.tensor(other) / self.value)
    def __pow__(self, other):      return TorchElement(self.value ** TorchElement.tensor(other))
    def __rpow__(self, other):     return TorchElement(TorchElement.tensor(other) ** self.value)
    def __neg__(self):             return TorchElement(-self.value)
    def __abs__(self):             return TorchElement(torch.abs(self.value))

    # comparisons return 0/1 floats (like the NumPy Element), not bools
    def __gt__(self, other):       return TorchElement((self.value > TorchElement.tensor(other)).float())
    def __lt__(self, other):       return TorchElement((self.value < TorchElement.tensor(other)).float())
    def __ge__(self, other):       return TorchElement((self.value >= TorchElement.tensor(other)).float())
    def __le__(self, other):       return TorchElement((self.value <= TorchElement.tensor(other)).float())
    def __eq__(self, other):       return TorchElement((self.value == TorchElement.tensor(other)).float())
    def __ne__(self, other):       return TorchElement((self.value != TorchElement.tensor(other)).float())


class Embeddings:
    """Spectral fingerprint of a system from a symmetric matrix: the eigenvalue spectrum, reduced to
    fixed-length moments — invariant to relabeling and size, so distance means "structurally similar".
      - spectrum()  : the full sorted eigenvalues   — same-size systems, max resolution.
      - moments(k)  : signed-log (1/n)·tr(Mᵏ)        — fixed length, any size.
    Build from a State with `Embeddings.embed(state)` (Hessian) or `._embedding(state)` (correlation).
    """

    def __init__(self, matrix):
        self.matrix = matrix
        self._eigenvalues = None

    @property
    def eigenvalues(self):
        if self._eigenvalues is None:
            self._eigenvalues = torch.linalg.eigvalsh(torch.as_tensor(self.matrix, dtype=torch.float64))
        return self._eigenvalues

    def spectrum(self):
        return self.eigenvalues

    def moments(self, num_moments=6):
        n = self.eigenvalues.numel()
        m = torch.stack([(self.eigenvalues ** k).sum() / n for k in range(1, num_moments + 1)])
        return torch.sign(m) * torch.log1p(torch.abs(m))

    def distance(self, other, num_moments=6):
        return float(torch.linalg.norm(self.moments(num_moments) - other.moments(num_moments)))

    # ── matrices a system is fingerprinted by ───────────────────────
    @classmethod
    def embed(cls, state, steps=5, dt=1.0):
        """Hessian vara: ∂²(output)/∂θ² of the simulated model — the nonlinear coupling structure."""
        forward, theta0 = cls.to_torch(state, steps, dt)
        return cls(cls.compute_hessian(forward, theta0))

    @classmethod
    def _embedding(cls, state, steps=20, dt=1.0, lift=False):
        """Correlation vara: co-movement of the variables over the trajectory (value-based, no
        derivatives). With `lift`, correlates the Koopman-lifted observables so linear correlation
        sees nonlinear dependence."""
        return cls(cls._embedding_matrix_(state, steps, dt, lift))

    @staticmethod
    def _lift(trajectory):
        """Koopman lift: append the degree-2 monomials (xᵢ·xⱼ, i ≤ j) so *linear* correlation over
        the lifted observables captures *nonlinear* dependence."""
        n = trajectory.shape[1]
        products = [trajectory[:, i] * trajectory[:, j] for i in range(n) for j in range(i, n)]
        return np.column_stack([trajectory, *products]) if products else trajectory

    @classmethod
    def _embedding_matrix_(cls, state, steps, dt, lift=False):
        """Correlation matrix of the variables over a simulated trajectory. Constant variables carry
        no co-movement and are dropped; with `lift` the observables are Koopman-lifted first."""
        history = state.simulate(steps=steps, dt=dt, attach_graph=False)
        series = [
            np.array([float(np.ravel(step_value)[0]) for step_value in values], dtype=np.float64)
            for values in history.values()
        ]
        trajectory = np.column_stack(series) if series else np.empty((0, 0))
        trajectory = trajectory[:, trajectory.std(axis=0) > 1e-12]
        if lift and trajectory.shape[1]:
            trajectory = cls._lift(trajectory)
            trajectory = trajectory[:, trajectory.std(axis=0) > 1e-12]
        if trajectory.shape[1] < 2:
            return np.eye(max(trajectory.shape[1], 1))
        return np.nan_to_num(np.corrcoef(trajectory, rowvar=False), nan=0.0)

    @staticmethod
    def to_torch(state, steps=5, dt=1.0, output=None):
        """Turn a built State into a torch-differentiable forward pass — read its own operations and
        operands and run the simulation with torch tensors. Returns (forward, theta0): forward(theta)
        injects theta into the leaves (stateful initial values + stateless constants), runs `steps` at
        timestep `dt`, and returns the scale-normalised sum of the final stateful values.

        With `output` named, forward returns that single quantity instead of the aggregate — the same
        unrolled simulation differentiated against one variable, so second-order structure can be
        read with respect to any node rather than one privileged sum."""
        def carries_state(parameter):
            """Read off the formula, never declared: a parameter whose own name is among its
            operands depends on its previous value."""
            return parameter in parameter.operands

        def seeded(parameter):
            """Whether its value at t=0 is its own — which is what a gradient can reach. A constant's
            is, and so is that of anything reading its own past. A level's is not: it is recomputed
            from its formula at every step, t=0 included."""
            return parameter.operation is None or carries_state(parameter)

        leaves = [parameter for parameter in state.parameters if seeded(parameter)]
        stateful = [parameter for parameter in state.parameters if carries_state(parameter)]

        def base(parameter):
            element = parameter.initial_value if hasattr(parameter, "initial_value") else parameter.value
            return float(np.ravel(element.value)[0])

        scales = [max(abs(base(parameter)), 1.0) for parameter in stateful]
        theta0 = torch.tensor([base(leaf) for leaf in leaves], requires_grad=True)

        def evaluate(parameter, value):
            operands = [TorchElement(value[op.name]) if getattr(op, "name", None) in value else TorchElement(op)
                        for op in parameter.operands]
            return TorchElement.tensor(parameter.operation(*operands))

        def forward(theta):
            value = {leaf.name: theta[index] for index, leaf in enumerate(leaves)}
            for _ in range(steps):
                # One pass, in the order the engine resolved. There is no accumulation step to add
                # here any more: a formula that accumulates says so itself, and a self-reference
                # reads `value[name]` from before this line assigns it — the previous step.
                for parameter in state.parameters:
                    if parameter.operation is not None:
                        value[parameter.name] = evaluate(parameter, value)
            if output is not None:
                return value[output]
            return sum(value[p.name] / scale for p, scale in zip(stateful, scales))

        return forward, theta0

    @staticmethod
    def compute_hessian(forward_fn, theta):
        return torch.autograd.functional.hessian(forward_fn, theta)

    # ── the continuous learning loop ───────────────────────────────────────────
    class Train:
        """The learning loop: the synthetic generator (the distribution the embedding is learned
        over), the structural ground truth, a diverse battery of targets, the reconstruction probe,
        and the reduced-rank compression M. Every step draws its systems from a parametrizable source
        — synthetic `_generate`, real systems injected as `states`, or both — so the embedding
        self-improves as more data arrives."""

        @staticmethod
        def _parameters(state):
            """Declared parameters, minus the engine's internal `_coefficient_` wrappers for literals
            (constants folded into operations, never couplings)."""
            return [parameter for parameter in state.parameters if "_coefficient_" not in parameter.name]

        @classmethod
        def _adjacency_matrix_(cls, state):
            """Directed adjacency A: A[i, j] = 1 iff variable j is an operand of variable i's
            operation. Read without simulating — the declared structure itself."""
            parameters = cls._parameters(state)
            index_of = {parameter.name: i for i, parameter in enumerate(parameters)}
            adjacency = np.zeros((len(parameters), len(parameters)), dtype=np.float64)
            for row, parameter in enumerate(parameters):
                for operand in getattr(parameter, "operands", None) or []:
                    column = index_of.get(getattr(operand, "name", None))
                    if column is not None:
                        adjacency[row, column] = 1.0
            return adjacency

        @staticmethod
        def _moments(values, num_moments=6):
            """The unified invariant reducer — every vara is read through this one operator: the
            signed-log moments of a spectrum or distribution, mₖ = signed-log((1/n)·Σ vᵏ). Fixed
            length, order-invariant, and scale-tamed by the log."""
            v = np.asarray(values, dtype=np.float64)
            if v.size == 0:
                v = np.zeros(1)
            m = np.array([(v ** k).mean() for k in range(1, num_moments + 1)])
            return np.sign(m) * np.log1p(np.abs(m))

        @classmethod
        def _spectral_moments(cls, symmetric_matrix, num_moments=6):
            """Moments of the eigenvalue spectrum of a symmetric matrix — permutation-invariant."""
            eigenvalues = np.linalg.eigvalsh(symmetric_matrix) if symmetric_matrix.size else np.zeros(1)
            return cls._moments(eigenvalues, num_moments)

        @staticmethod
        def _dmd_spectrum(state, steps=30):
            """|eigenvalues| of the data-driven one-step operator A (X(t+1) ≈ X(t)·A, least squares) —
            the Koopman/DMD dynamics modes: the growth/decay/oscillation rates that generate the
            system's behaviour. Value-based, no autograd."""
            history = state.simulate(steps=steps, dt=1.0, attach_graph=False)
            series = [np.array([float(np.ravel(v)[0]) for v in vals], dtype=np.float64) for vals in history.values()]
            trajectory = np.column_stack(series) if series else np.zeros((2, 1))
            trajectory = np.clip(np.nan_to_num(trajectory, posinf=1e6, neginf=-1e6), -1e6, 1e6)
            if trajectory.shape[0] < 3 or trajectory.shape[1] < 1:
                return np.zeros(1)
            operator = np.linalg.pinv(trajectory[:-1]) @ trajectory[1:]   # one-step map (N×N)
            return np.abs(np.linalg.eigvals(operator))                    # |dynamics modes|

        @classmethod
        def _descriptor(cls, state, num_moments=6):
            """Moments of the normalized-Laplacian spectrum of the coupling graph — the canonical,
            label- and size-invariant fingerprint of the declared structure (spectrum ∈ [0, 2]:
            zero-multiplicity counts components, the spectral gap measures modularity)."""
            adjacency = cls._adjacency_matrix_(state)
            n = adjacency.shape[0]
            if n == 0:
                return np.zeros(num_moments)
            symmetric = ((adjacency + adjacency.T) > 0).astype(np.float64)
            degree = symmetric.sum(axis=1)
            inverse_sqrt = np.divide(1.0, np.sqrt(degree), out=np.zeros(n), where=degree > 0)
            laplacian = np.eye(n) - (inverse_sqrt[:, None] * symmetric * inverse_sqrt[None, :])
            return cls._spectral_moments(laplacian, num_moments)

        @staticmethod
        def _operation(coefficients, product=False):
            """Operation over operand values: linear Σ xₖ·cₖ, optionally plus a bilinear term c·x₀·x₁
            — a genuine nonlinearity only a Koopman-lifted observable can see. Coefficients are folded
            in, so only the operands are structural edges."""
            def operation(*values):
                total = values[0] * coefficients[0]
                for coefficient, value in zip(coefficients[1:len(values)], values[1:]):
                    total = total + value * coefficient
                if product and len(values) >= 2:
                    total = total + (values[0] * values[1]) * coefficients[-1]
                return total
            return operation

        @classmethod
        def _generate(cls, n=8, density=0.3, nonlinearity=0.5, seed=None):
            """Sample a random differentiable causal system — one draw from the distribution the
            embedding is learned over. Half stateful, half stateless; a stateless couples only to
            earlier variables (acyclic, as the engine requires), a stateful to any. Operations are
            linear (coefficients ∝ 1/√fan-in), plus a bilinear term on a `nonlinearity` fraction of
            multi-operand stateless nodes, so the declared structure is exactly the operand graph."""
            rng = np.random.default_rng(seed)
            # Half the draws accumulate and half are levels — the same distribution as before, but
            # now that is a property of the formula each one gets rather than of two classes: an
            # accumulator is drawn by putting the parameter into its own operand list.
            accumulates = [True] * (n // 2) + [False] * (n - n // 2)
            rng.shuffle(accumulates)
            parameters = [Parameter(name=f"v{i}", value=float(rng.normal())) for i in range(n)]

            for i, accumulating in enumerate(accumulates):
                # A level may only read earlier variables, so the instantaneous part stays acyclic;
                # an accumulator reads its own past, which is what lets it close a loop.
                reachable = range(n) if accumulating else range(i)
                operands = [parameters[j] for j in reachable if rng.random() < density]
                if not operands:
                    continue
                # Nonlinearity only on levels — instantaneous and bounded. A bilinear term inside an
                # accumulator compounds and blows up.
                product = not accumulating and len(operands) >= 2 and rng.random() < nonlinearity
                coefficients = rng.normal(size=len(operands) + int(product)) / np.sqrt(len(operands))
                increment = cls._operation(coefficients, product=product)

                if accumulating:
                    parameters[i].operands = [parameters[i]] + operands
                    parameters[i].operation = lambda previous, *rest, step=increment: previous + step(*rest)
                else:
                    parameters[i].operands = operands
                    parameters[i].operation = increment

            return State(parameters)

        @classmethod
        def _dataset(cls, states=None, n_systems=300, n=8, density=0.3, nonlinearity=0.5, seed=0):
            """The systems a training step runs on — the parametrizable data source. If `states` is
            given (real systems injected), they are used as-is; otherwise `n_systems` are drawn from
            the synthetic generator. This is what lets the loop self-improve on synthetic and/or
            injected data."""
            if states is not None:
                return list(states)
            rng = np.random.default_rng(seed)
            return [cls._generate(n=n, density=density, nonlinearity=nonlinearity, seed=int(rng.integers(1 << 32)))
                    for _ in range(n_systems)]

        @classmethod
        def _features(cls, state, num_moments=6, hessian=False, dmd=False):
            """The rich invariant representation M compresses — a coherent catalogue of canonical
            invariants, each a distinct, complementary, permutation- and size-invariant view of the
            system, all read through the same `_moments` operator:

              structural (declared graph A):
                · symmetric adjacency spectrum   — undirected coupling
                · normalized-Laplacian spectrum  — connectivity / modularity
                · directed singular values       — directed coupling magnitude
                · out- / in-degree distributions — fan-out / fan-in hierarchy
              behavioural (trajectory):
                · Koopman-lifted correlation spectrum — nonlinear co-movement
              dynamical (optional, `hessian=True`):
                · Hessian spectrum — the dynamics operator (growth/decay, stability); the view that
                  predicts *behaviour*, at the cost of an autograd pass.
            """
            adjacency = cls._adjacency_matrix_(state)
            symmetric = ((adjacency + adjacency.T) > 0).astype(np.float64)
            singular = np.linalg.svd(adjacency, compute_uv=False) if adjacency.size else np.zeros(1)
            blocks = [
                cls._spectral_moments(symmetric, num_moments),        # undirected coupling
                cls._descriptor(state, num_moments),                  # modularity (normalized Laplacian)
                cls._moments(singular, num_moments),                  # directed coupling
                cls._moments(adjacency.sum(axis=1), num_moments),     # out-degree (fan-out)
                cls._moments(adjacency.sum(axis=0), num_moments),     # in-degree  (fan-in)
                Embeddings._embedding(state, lift=True).moments(num_moments).detach().numpy(),  # nonlinear co-movement
            ]
            if dmd:
                blocks.append(cls._moments(cls._dmd_spectrum(state), num_moments))   # dynamics operator (Koopman/DMD)
            if hessian:
                try:
                    spectrum = Embeddings.embed(state).moments(num_moments).detach().numpy()
                except Exception:
                    spectrum = np.zeros(num_moments)
                blocks.append(np.nan_to_num(spectrum))                # output curvature (autograd)
            return np.concatenate(blocks)

        @classmethod
        def _battery(cls, state, num_moments=6, steps=30):
            """Objective battery — the system's *dynamical* behaviour, deliberately **disjoint** from
            the (mostly structural) features M compresses, so reconstructing it is a genuine
            sufficiency test rather than a tautology. From a trajectory: per-variable volatility (how
            active), net drift (stability / direction) and lag-1 autocorrelation (temporal memory),
            each reduced by the shared `_moments` operator. These are *what the system does*, which
            the static structural fingerprint must be sufficient to predict."""
            history = state.simulate(steps=steps, dt=1.0, attach_graph=False)
            series = [np.array([float(np.ravel(v)[0]) for v in vals], dtype=np.float64) for vals in history.values()]
            trajectory = np.column_stack(series) if series else np.zeros((2, 1))
            if trajectory.shape[0] < 3 or trajectory.shape[1] < 1:
                return np.zeros(3 * num_moments)
            # unstable systems blow up over the horizon; clip so the (unbounded) stats stay finite —
            # the signed-log in `_moments` then tames the remaining scale.
            trajectory = np.clip(np.nan_to_num(trajectory, nan=0.0, posinf=1e6, neginf=-1e6), -1e6, 1e6)
            volatility = trajectory.std(axis=0)                              # how much each variable moves
            drift = trajectory[-1] - trajectory[0]                          # net change / stability
            lag1 = np.array([                                               # temporal memory (bounded [-1, 1])
                np.corrcoef(column[:-1], column[1:])[0, 1] if column.std() > 1e-9 else 0.0
                for column in trajectory.T
            ])
            return np.nan_to_num(np.concatenate([
                cls._moments(volatility, num_moments),
                cls._moments(drift, num_moments),
                cls._moments(lag1, num_moments),
            ]))

        @classmethod
        def _score(cls, embedding, battery=None, states=None, n_systems=300, n=8, density=0.3, nonlinearity=0.5, ridge=1e-2, seed=0):
            """Rate-distortion evaluator: how much of a diverse `battery` a fixed-size embedding z can
            reconstruct. Fits a linear probe z → battery on half the systems, standardising each view
            so all weigh equally, and returns the mean held-out R² across the battery. `embedding`,
            `battery` and the `states` source are all parametrizable."""
            battery = battery or cls._battery
            systems = cls._dataset(states, n_systems, n, density, nonlinearity, seed)
            def vector(state):
                z = embedding(state)
                return np.ravel(z.detach().numpy() if hasattr(z, "detach") else np.asarray(z))
            Z = np.array([vector(state) for state in systems], dtype=np.float64)
            B = np.array([battery(state) for state in systems], dtype=np.float64)
            B = (B - B.mean(axis=0)) / (B.std(axis=0) + 1e-9)          # standardize each view → equal weight
            half = len(systems) // 2
            design = lambda matrix: np.column_stack([matrix, np.ones(len(matrix))])
            train = design(Z[:half])
            weights = np.linalg.solve(train.T @ train + ridge * np.eye(train.shape[1]), train.T @ B[:half])
            prediction = design(Z[half:]) @ weights
            residual = ((B[half:] - prediction) ** 2).sum(axis=0)
            total = ((B[half:] - B[half:].mean(axis=0)) ** 2).sum(axis=0)
            return float(np.mean(1.0 - residual / (total + 1e-9)))     # mean R² across the battery

        @classmethod
        def _learn(cls, features=None, battery=None, states=None, k=6, n_systems=400, n=8, density=0.3, nonlinearity=0.5, ridge=1e-2, seed=0):
            """Learn the canonical operator M: the rank-k linear compression of `features` that best
            reconstructs the diverse `battery` (reduced-rank regression, Izenman 1975). The training
            phase is dynamic and parametrizable — pass any feature/battery callables and any `states`
            source (synthetic and/or injected); the returned (M, μ) is the fixed operator you bake in.

            With centered features X (n×p) and standardized battery Y (n×q):
              B = (XᵀX + ridge·I)⁻¹ XᵀY                  — full-rank least-squares map (p×q)
              V = top-k eigenvectors of  ŶᵀŶ = Bᵀ(XᵀX)B    — the k directions of most reconstructible variance
              M = B·V                                    — the encoder (p×k)
            Then z = (features(state) − μ)·M are the k canonical variates — the minimal-rate
            coordinates sufficient for the battery. Returns (M, μ)."""
            features = features or cls._features
            battery = battery or cls._battery
            systems = cls._dataset(states, n_systems, n, density, nonlinearity, seed)
            X = np.array([features(state) for state in systems], dtype=np.float64)
            Y = np.array([battery(state) for state in systems], dtype=np.float64)
            feature_mean = X.mean(axis=0)
            centered = X - feature_mean
            standardized = (Y - Y.mean(axis=0)) / (Y.std(axis=0) + 1e-9)
            gram = centered.T @ centered
            ols = np.linalg.solve(gram + ridge * np.eye(gram.shape[0]), centered.T @ standardized)   # B (p×q)
            _, eigenvectors = np.linalg.eigh(ols.T @ gram @ ols)                                     # ŶᵀŶ (q×q)
            encoder = ols @ eigenvectors[:, ::-1][:, :k]                                             # M = B·V (p×k)
            return encoder, feature_mean

        @classmethod
        def _improve(cls, rounds=6, batch=50, k=6, holdout=200, real_states=None, seed=0):
            """The automatic improvement loop — measure · generate · improve, iterated. Each round:
            (1) generates a fresh, diverse batch of valid synthetic systems (widening the coverage of
            the sample space — its 'truthfulness'), (2) refits the operator M on the accumulated pool,
            (3) measures how much of the battery a fixed, unseen, diverse held-out set reconstructs.
            The embedding self-improves as coverage grows and plateaus once the space is sufficiently
            covered — the curve tells you how much data that takes. If `real_states` is passed,
            transfer to real systems is reported each round (the truthfulness anchor). Returns
            (M, μ, history)."""
            rng = np.random.default_rng(seed)
            def diverse():
                return cls._generate(n=int(rng.integers(6, 15)), density=float(rng.uniform(0.2, 0.5)),
                                     nonlinearity=float(rng.uniform(0.0, 1.0)), seed=int(rng.integers(1 << 32)))
            holdout = [diverse() for _ in range(holdout)]        # fixed, unseen, diverse — the yardstick
            pool, history, encoder, mean = [], [], None, None
            for r in range(rounds):
                pool += [diverse() for _ in range(batch)]
                encoder, mean = cls._learn(states=pool, k=k)
                embedding = lambda state, encoder=encoder, mean=mean: (cls._features(state) - mean) @ encoder
                row = {"round": r + 1, "pool": len(pool),
                       "R2_synthetic": round(cls._score(embedding, states=holdout), 3)}
                if real_states is not None:
                    row["R2_real"] = round(cls._score(embedding, states=list(real_states)), 3)
                history.append(row)
            return encoder, mean, history
        


class Atom:
    
    def __init__(self, embedding: np.ndarray):
        self.matrix = embedding
        self._eigenvalues = None

    

    
