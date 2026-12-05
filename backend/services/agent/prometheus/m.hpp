// World-model layer — a system's fingerprint as the spectrum of a matrix read from it.
//
// A model is embedded by the eigenvalue spectrum of a symmetric matrix built from it — the Hessian
// coupling (`from_hessian`) or the value-based correlation (`from_correlation`) — reduced to
// fixed-length moments, invariant to variable relabeling and system size, so distance means
// "structurally similar".
//
// `Train` is the continuous learning loop: it builds candidate representations, scores how much of a
// diverse battery of descriptors each reconstructs, and learns the canonical compression M by
// reduced-rank regression. Its data source is parametrizable — synthetic systems from `generate`,
// real systems injected as `systems`, or both — so the embedding self-improves as more data arrives.
//
// ── relation to m.py ────────────────────────────────────────────────────────────────────────────
// This is a direct translation. The Python leading-underscore names are spelled without it, and the
// two ways of building an embedding are named constructors:
//
//   Embeddings.embed              → Embeddings::from_hessian
//   Embeddings._embedding         → Embeddings::from_correlation
//   Embeddings._embedding_matrix_ → Embeddings::correlation_matrix
//   Embeddings.to_torch           → Embeddings::to_differentiable   (torch → autodiff::Dual2)
//   Train._adjacency_matrix_      → Train::adjacency_matrix
//   Train._dataset / _learn / …   → Train::dataset / learn / …
//
// Keyword arguments that travel together become option structs; `states=` becomes a `std::span`, so
// the caller owns the systems and decides whether they are synthetic, injected, or both.

#pragma once

#include <cstdint>
#include <functional>
#include <optional>
#include <random>
#include <span>
#include <string>
#include <vector>

#include "autodiff.hpp"
#include "engine.hpp"
#include "linalg.hpp"

namespace scillion::prometheus {

using autodiff::Dual2;
using engine::Operation;
using engine::Parameter;
using engine::State;
using linalg::Matrix;
using linalg::Vector;

/// The counterpart of `np.random.default_rng` — the draw sequence the synthetic generator consumes.
/// The distributions match NumPy's; the underlying bit stream does not, so a given seed produces a
/// statistically equivalent but not bit-identical sample.
class Generator {
 public:
  explicit Generator(std::uint64_t seed) : engine_(seed) {}

  double normal();
  double random();
  double uniform(double low, double high);
  /// Uniform over the half-open range [low, high), as `Generator.integers`.
  std::uint64_t integers(std::uint64_t low, std::uint64_t high);

  template <class T>
  void shuffle(std::vector<T>& values) {
    std::shuffle(values.begin(), values.end(), engine_);
  }

 private:
  std::mt19937_64 engine_;
};

// ── the learning loop's vocabulary ──────────────────────────────────────────────────────────────
// Python keyword arguments that travel together, as option structs. They live at namespace scope
// rather than inside `Embeddings::Train` so they can supply defaults to its member functions.

/// A candidate representation of a system: `Train::features` unless you supply your own.
using FeatureFunction = std::function<Vector(State&)>;
/// The dynamical behaviour a representation must be sufficient to predict.
using BatteryFunction = std::function<Vector(State&)>;
/// A fixed-size embedding under test.
using EmbeddingFunction = std::function<Vector(State&)>;

/// One draw from the distribution the embedding is learned over.
struct GenerateOptions {
  int n = 8;
  double density = 0.3;
  double nonlinearity = 0.5;
  std::uint64_t seed = 0;
};

/// The synthetic half of the data source: `n_systems` systems drawn with these settings, each from
/// a sub-seed of `seed`.
struct DatasetOptions {
  std::size_t n_systems = 300;
  int n = 8;
  double density = 0.3;
  double nonlinearity = 0.5;
  std::uint64_t seed = 0;
};

/// The canonical operator: `z = (features(state) − mean) · matrix`.
struct Encoder {
  Matrix matrix;  // p×k
  Vector mean;    // p
};

/// One measure · generate · improve iteration.
struct Round {
  int round = 0;
  std::size_t pool = 0;
  double r2_synthetic = 0.0;
  std::optional<double> r2_real;
};

struct Improvement {
  Matrix encoder;
  Vector mean;
  std::vector<Round> history;
};

struct ImproveOptions {
  int rounds = 6;
  std::size_t batch = 50;
  int k = 6;
  std::size_t holdout = 200;
  std::uint64_t seed = 0;
};

/// Spectral fingerprint of a system from a symmetric matrix: the eigenvalue spectrum, reduced to
/// fixed-length moments — invariant to relabeling and size, so distance means "structurally
/// similar".
///   - spectrum()   : the full sorted eigenvalues   — same-size systems, max resolution.
///   - moments(k)   : signed-log (1/n)·tr(Mᵏ)       — fixed length, any size.
/// Build from a State with `Embeddings::from_hessian` or `Embeddings::from_correlation`.
class Embeddings {
 public:
  explicit Embeddings(Matrix matrix) : matrix_(std::move(matrix)) {}

  const Matrix& matrix() const noexcept { return matrix_; }
  const Vector& eigenvalues() const;
  const Vector& spectrum() const { return eigenvalues(); }

  Vector moments(int num_moments = 6) const;
  double distance(const Embeddings& other, int num_moments = 6) const;

  // ── matrices a system is fingerprinted by ─────────────────────────────────────────────────────

  /// Hessian vara: ∂²(output)/∂θ² of the simulated model — the nonlinear coupling structure.
  static Embeddings from_hessian(const State& state, int steps = 5, double dt = 1.0);

  /// Correlation vara: co-movement of the variables over the trajectory (value-based, no
  /// derivatives). With `lift`, correlates the Koopman-lifted observables so linear correlation
  /// sees nonlinear dependence.
  static Embeddings from_correlation(State& state, int steps = 20, double dt = 1.0, bool lift = false);

  /// Koopman lift: append the degree-2 monomials (xᵢ·xⱼ, i ≤ j) so *linear* correlation over the
  /// lifted observables captures *nonlinear* dependence.
  static Matrix lift(const Matrix& trajectory);

  /// Correlation matrix of the variables over a simulated trajectory. Constant variables carry no
  /// co-movement and are dropped; with `lift` the observables are Koopman-lifted first.
  static Matrix correlation_matrix(State& state, int steps, double dt, bool lift = false);

  // ── the differentiable forward pass ───────────────────────────────────────────────────────────

  using DualFunction = std::function<Dual2(const std::vector<Dual2>&)>;

  /// `forward(theta)` injects theta into the leaves (stateful initial values + stateless constants),
  /// runs `steps` at timestep `dt`, and returns the scale-normalised sum of the final stateful
  /// values; `theta0` is the model's own operating point.
  struct Differentiable {
    DualFunction forward;
    Vector theta0;
  };

  /// Turn a built State into a differentiable forward pass — read its own operations and operands
  /// and run the simulation with second-order dual numbers.
  ///
  /// With `output` named, forward returns that single quantity instead of the aggregate — the same
  /// unrolled simulation differentiated against one variable, so second-order structure can be read
  /// with respect to any node rather than one privileged sum.
  ///
  /// `forward` borrows `state`: it must not outlive it.
  static Differentiable to_differentiable(const State& state, int steps = 5, double dt = 1.0,
                                          std::string output = {});

  /// The exact Hessian of `forward` at `theta`, from a single second-order forward evaluation.
  static Matrix compute_hessian(const DualFunction& forward, const Vector& theta);

  // ── the continuous learning loop ──────────────────────────────────────────────────────────────

  /// The learning loop: the synthetic generator (the distribution the embedding is learned over),
  /// the structural ground truth, a diverse battery of targets, the reconstruction probe, and the
  /// reduced-rank compression M. Every step draws its systems from a parametrizable source —
  /// synthetic `generate`, real systems injected as `systems`, or both — so the embedding
  /// self-improves as more data arrives.
  class Train {
   public:
    /// Declared parameters, minus the engine's internal `_coefficient_` wrappers for literals
    /// (constants folded into operations, never couplings).
    static std::vector<const Parameter*> parameters(const State& state);

    /// Directed adjacency A: A(i, j) = 1 iff variable j is an operand of variable i's operation.
    /// Read without simulating — the declared structure itself.
    static Matrix adjacency_matrix(const State& state);

    /// The unified invariant reducer — every vara is read through this one operator: the signed-log
    /// moments of a spectrum or distribution, mₖ = signed-log((1/n)·Σ vᵏ). Fixed length,
    /// order-invariant, and scale-tamed by the log.
    static Vector moments(const Vector& values, int num_moments = 6);

    /// Moments of the eigenvalue spectrum of a symmetric matrix — permutation-invariant.
    static Vector spectral_moments(const Matrix& symmetric_matrix, int num_moments = 6);

    /// |eigenvalues| of the data-driven one-step operator A (X(t+1) ≈ X(t)·A, least squares) — the
    /// Koopman/DMD dynamics modes: the growth/decay/oscillation rates that generate the system's
    /// behaviour. Value-based, no autodiff.
    static Vector dmd_spectrum(State& state, int steps = 30);

    /// Moments of the normalized-Laplacian spectrum of the coupling graph — the canonical, label-
    /// and size-invariant fingerprint of the declared structure (spectrum ∈ [0, 2]:
    /// zero-multiplicity counts components, the spectral gap measures modularity).
    static Vector descriptor(const State& state, int num_moments = 6);

    /// Operation over operand values: linear Σ xₖ·cₖ, optionally plus a bilinear term c·x₀·x₁ — a
    /// genuine nonlinearity only a Koopman-lifted observable can see. Coefficients are folded in, so
    /// only the operands are structural edges.
    static Operation operation(std::vector<double> coefficients, bool product = false);

    /// Sample a random differentiable causal system. Half stateful, half stateless; a stateless
    /// couples only to earlier variables (acyclic, as the engine requires), a stateful to any.
    /// Operations are linear (coefficients ∝ 1/√fan-in), plus a bilinear term on a `nonlinearity`
    /// fraction of multi-operand stateless nodes, so the declared structure is exactly the operand
    /// graph.
    static State generate(const GenerateOptions& options = {});

    /// The systems a training step runs on — the parametrizable data source. Pass the result (or any
    /// injected systems, or both) as the `systems` span of `score` / `learn`.
    static std::vector<State> dataset(const DatasetOptions& options = {});

    /// The rich invariant representation M compresses — a coherent catalogue of canonical
    /// invariants, each a distinct, complementary, permutation- and size-invariant view of the
    /// system, all read through the same `moments` operator:
    ///
    ///   structural (declared graph A):
    ///     · symmetric adjacency spectrum   — undirected coupling
    ///     · normalized-Laplacian spectrum  — connectivity / modularity
    ///     · directed singular values       — directed coupling magnitude
    ///     · out- / in-degree distributions — fan-out / fan-in hierarchy
    ///   behavioural (trajectory):
    ///     · Koopman-lifted correlation spectrum — nonlinear co-movement
    ///   dynamical (optional, `hessian = true`):
    ///     · Hessian spectrum — the dynamics operator (growth/decay, stability); the view that
    ///       predicts *behaviour*, at the cost of a differentiated pass.
    static Vector features(State& state, int num_moments = 6, bool hessian = false, bool dmd = false);

    /// Objective battery — the system's *dynamical* behaviour, deliberately **disjoint** from the
    /// (mostly structural) features M compresses, so reconstructing it is a genuine sufficiency test
    /// rather than a tautology. From a trajectory: per-variable volatility (how active), net drift
    /// (stability / direction) and lag-1 autocorrelation (temporal memory), each reduced by the
    /// shared `moments` operator. These are *what the system does*, which the static structural
    /// fingerprint must be sufficient to predict.
    static Vector battery(State& state, int num_moments = 6, int steps = 30);

    /// Rate-distortion evaluator: how much of a diverse `battery` a fixed-size embedding z can
    /// reconstruct. Fits a linear probe z → battery on half the systems, standardising each view so
    /// all weigh equally, and returns the mean held-out R² across the battery. An empty `battery`
    /// falls back to `Train::battery`.
    static double score(const EmbeddingFunction& embedding, const BatteryFunction& battery,
                        std::span<State> systems, double ridge = 1e-2);
    static double score(const EmbeddingFunction& embedding, const BatteryFunction& battery,
                        const DatasetOptions& source, double ridge = 1e-2);

    /// Learn the canonical operator M: the rank-k linear compression of `features` that best
    /// reconstructs the diverse `battery` (reduced-rank regression, Izenman 1975). The training
    /// phase is dynamic and parametrizable — pass any feature/battery callables and any `systems`
    /// source (synthetic and/or injected); the returned Encoder is the fixed operator you bake in.
    ///
    /// With centered features X (n×p) and standardized battery Y (n×q):
    ///   B = (XᵀX + ridge·I)⁻¹ XᵀY                 — full-rank least-squares map (p×q)
    ///   V = top-k eigenvectors of ŶᵀŶ = Bᵀ(XᵀX)B  — the k directions of most reconstructible variance
    ///   M = B·V                                    — the encoder (p×k)
    /// Then z = (features(state) − mean)·M are the k canonical variates — the minimal-rate
    /// coordinates sufficient for the battery. Empty callables fall back to `Train::features` and
    /// `Train::battery`.
    static Encoder learn(const FeatureFunction& features, const BatteryFunction& battery,
                         std::span<State> systems, int k = 6, double ridge = 1e-2);
    static Encoder learn(const FeatureFunction& features, const BatteryFunction& battery,
                         const DatasetOptions& source = DatasetOptions{.n_systems = 400}, int k = 6,
                         double ridge = 1e-2);

    /// The automatic improvement loop — measure · generate · improve, iterated. Each round:
    /// (1) generates a fresh, diverse batch of valid synthetic systems (widening the coverage of the
    /// sample space — its 'truthfulness'), (2) refits the operator M on the accumulated pool,
    /// (3) measures how much of the battery a fixed, unseen, diverse held-out set reconstructs.
    /// The embedding self-improves as coverage grows and plateaus once the space is sufficiently
    /// covered — the curve tells you how much data that takes. If `real_systems` is passed, transfer
    /// to real systems is reported each round (the truthfulness anchor).
    static Improvement improve(const ImproveOptions& options = {},
                               std::span<State> real_systems = {});

    /// The encoder applied to a system: `(features(state) − encoder.mean) · encoder.matrix`.
    static Vector encode(const Encoder& encoder, const FeatureFunction& features, State& state);
  };

 private:
  Matrix matrix_;
  mutable std::optional<Vector> eigenvalues_;
};

class Atom {
 public:
  explicit Atom(Matrix embedding) : matrix_(std::move(embedding)) {}

  const Matrix& matrix() const noexcept { return matrix_; }

 private:
  Matrix matrix_;
  mutable std::optional<Vector> eigenvalues_;
};

}  // namespace scillion::prometheus
