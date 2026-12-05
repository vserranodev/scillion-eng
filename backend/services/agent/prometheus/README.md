# Prometheus — the world-model embedding

`m.py` turns **any** model the engine can represent into a handful of numbers that place it as a
point in a common space, so systems can be **compared, retrieved and clustered by structural
similarity** — regardless of what they mean (a drone supply chain and a sleep model land in the same
space). It is *many-model thinking made infrastructure*: instead of choosing which model applies, you
measure every system with a fixed catalogue of mathematical operators and work in the space of the
answers.

## The principle

A good representation is a **minimal sufficient statistic**: *the fewest numbers from which you can
reconstruct the most about a system.* That is a rate–distortion objective — minimise the size of the
embedding `z`, maximise how much of the system it lets you reconstruct. Everything here serves that
one criterion.

Crucially, comparability across heterogeneous systems requires **invariance**: raw parameter values
(revenue vs hours-of-sleep) don't live in a common space, so every measurement is reduced to the
**eigenvalue spectrum** of a matrix read from the system — invariant to variable relabeling and to
system size, then compressed to fixed-length **moments**.

## How it works

A system is fingerprinted by the spectra of matrices built from it (the *varas*, or measuring
sticks):

| vara | matrix | captures | in `m.py` |
|---|---|---|---|
| **structure** | adjacency of the declared operand graph | how it's wired | `Train._adjacency_matrix_` / `_descriptor` |
| **correlation** | co-movement of the variables over a trajectory | how it behaves | `Embeddings._embedding` |
| **lifted correlation** | correlation of Koopman-lifted observables (xᵢ², xᵢxⱼ) | *nonlinear* dependence | `Embeddings._embedding(lift=True)` |
| **Hessian** | ∂²(output)/∂θ² of the simulated model | nonlinear coupling | `Embeddings.embed` |

No single vara is sufficient — structure and behaviour are **complementary** (empirically, combining
them nearly doubles the reconstructible information). So the raw representation (`Train._features`)
concatenates them, and a learned operator compresses that to the canonical embedding.

### Two phases

- **Phase 1 — learn `M` once (offline).** `Train._learn` finds the rank-`k` linear compression of the
  features that best reconstructs a **diverse battery** of descriptors (`Train._battery`), by
  reduced-rank regression (Izenman 1975). Returns `(M, μ)` — the fixed operator you bake in.
- **Phase 2 — apply analytically (always).** For any new system:
  `z = (Train._features(state) − μ) @ M`. No training, no oracle — like applying a Fourier transform
  once it's been derived.

### The continuous learning loop

`Train` draws its systems from a **parametrizable source** (`Train._dataset`): the synthetic
generator (`_generate`, an auditable distribution of random differentiable causal graphs), real
systems **injected** as `states=`, or both. So the embedding **self-improves as more data arrives** —
its universality is exactly as broad as the distribution it is trained over.

### How goodness is measured

`Train._score` is the rate–distortion evaluator: it fits a linear probe `z → battery` and returns the
held-out R² — *how much of the battery a fixed-size `z` reconstructs*. It ranks any candidate
embedding, and the data source is parametrizable, so the same judge works on synthetic and injected
real systems.

## Status (verified)

- `M` compresses the raw features to `k=6` **near-losslessly** (0.891 vs 0.893 at 2× the size).
- It **generalises**: on synthetic distributions it never trained on (larger, denser, more nonlinear,
  sparser), `M` beats a random projection consistently — the learned compression captures *general*
  structure, not training quirks.
- On the 22 real blueprints it produces **sensible clusters** (the drone models are structural twins
  at distance 0; the quant-strategy family clusters tightly; operations models pair up).

Open: more real systems would tighten the universality claim, and the module is **not yet wired into
the app** — nothing imports it.

## Using it

```python
from services.agent.prometheus.m import Embeddings as E
Train = E.Train

M, mu = Train._learn()                       # Phase 1: bake the operator (once)
z = (Train._features(state) - mu) @ M        # Phase 2: any model → 6 numbers

# similarity / retrieval / clustering: distance in z-space
import numpy as np
distance = np.linalg.norm(z_a - z_b)         # 0 ≈ structural twins, large ≈ novel
```

What `z` enables: **retrieval** ("models like yours"), **clustering** (a map of system families),
**novelty** (far from everything seen = new structure), and feeding the **Prometheus agent** for
many-model reasoning ("your model resembles these — here's what worked for them").

## Layout of `m.py`

- `Embeddings` — the spectral container: `spectrum()`, `moments()`, `distance()`, plus the varas
  (`embed` Hessian, `_embedding` correlation) and the torch autograd path (`to_torch`,
  `compute_hessian`, `TorchElement`) the Hessian needs.
- `Embeddings.Train` — the learning loop: `_generate` / `_dataset` (data source) · `_adjacency_matrix_`
  / `_descriptor` (structure) · `_features` · `_battery` · `_score` (evaluator) · `_learn` (the
  operator `M`).

Pure NumPy throughout, except the Hessian vara (torch autograd).
