#include "m.hpp"

#include <algorithm>
#include <cmath>
#include <limits>
#include <numeric>
#include <stdexcept>
#include <unordered_map>
#include <utility>

namespace scillion::prometheus {
namespace {

using engine::Stateful;
using engine::Stateless;

/// mₖ ↦ sign(mₖ)·log1p(|mₖ|) — the scale-taming the whole layer reads its invariants through.
double signed_log(double value) { return std::copysign(std::log1p(std::abs(value)), value); }

/// The k-th raw moment of `values`, (1/n)·Σ vᵏ.
double raw_moment(const Vector& values, int k) {
  double total = 0.0;
  for (const double value : values) total += std::pow(value, k);
  return total / static_cast<double>(values.size());
}

Vector concatenate(const std::vector<Vector>& blocks) {
  std::size_t length = 0;
  for (const Vector& block : blocks) length += block.size();
  Vector result;
  result.reserve(length);
  for (const Vector& block : blocks) result.insert(result.end(), block.begin(), block.end());
  return result;
}

/// The symmetrised support of A: ((A + Aᵀ) > 0) as 0/1.
Matrix symmetrise(const Matrix& adjacency) {
  Matrix result(adjacency.rows(), adjacency.columns());
  for (std::size_t i = 0; i < adjacency.rows(); ++i)
    for (std::size_t j = 0; j < adjacency.columns(); ++j)
      result(i, j) = (adjacency(i, j) + adjacency(j, i)) > 0.0 ? 1.0 : 0.0;
  return result;
}

/// np.column_stack([matrix, np.ones(len(matrix))]) — the design matrix of an affine probe.
Matrix with_intercept(const Matrix& matrix) {
  Matrix result(matrix.rows(), matrix.columns() + 1);
  for (std::size_t i = 0; i < matrix.rows(); ++i) {
    for (std::size_t j = 0; j < matrix.columns(); ++j) result(i, j) = matrix(i, j);
    result(i, matrix.columns()) = 1.0;
  }
  return result;
}

/// (matrix − mean) / (deviation + 1e-9), column-wise — each view standardized to equal weight.
Matrix standardize_columns(const Matrix& matrix) {
  const Vector mean = linalg::column_mean(matrix);
  const Vector deviation = linalg::column_standard_deviation(matrix);
  Matrix result(matrix.rows(), matrix.columns());
  for (std::size_t i = 0; i < matrix.rows(); ++i)
    for (std::size_t j = 0; j < matrix.columns(); ++j)
      result(i, j) = (matrix(i, j) - mean[j]) / (deviation[j] + 1e-9);
  return result;
}

Matrix subtract_row(const Matrix& matrix, const Vector& row) {
  Matrix result(matrix.rows(), matrix.columns());
  for (std::size_t i = 0; i < matrix.rows(); ++i)
    for (std::size_t j = 0; j < matrix.columns(); ++j) result(i, j) = matrix(i, j) - row[j];
  return result;
}

/// `features or cls._features` / `battery or cls._battery` — an empty callable means "the default".
template <class Function, class Default>
Function or_default(const Function& supplied, Default fallback) {
  return supplied ? supplied : Function(fallback);
}

Matrix rows_of(const std::vector<Vector>& rows, std::size_t columns) {
  Matrix result(rows.size(), columns);
  for (std::size_t i = 0; i < rows.size(); ++i) {
    if (rows[i].size() != columns) throw std::invalid_argument("inconsistent feature length across systems");
    for (std::size_t j = 0; j < columns; ++j) result(i, j) = rows[i][j];
  }
  return result;
}

/// The trajectory a value-based descriptor reads, already column-stacked. A system with nothing to
/// record falls back to the 2×1 zero block NumPy's `np.zeros((2, 1))` stands in for.
Matrix simulated_trajectory(State& state, int steps, double dt) {
  engine::Trajectory trajectory = state.simulate(steps, dt);
  if (trajectory.names.empty()) return Matrix(2, 1);
  return std::move(trajectory.values);
}

double rounded(double value, int decimals) {
  const double scale = std::pow(10.0, decimals);
  return std::round(value * scale) / scale;
}

}  // namespace

// ── Generator ───────────────────────────────────────────────────────────────────────────────────

double Generator::normal() { return std::normal_distribution<double>(0.0, 1.0)(engine_); }

double Generator::random() { return std::uniform_real_distribution<double>(0.0, 1.0)(engine_); }

double Generator::uniform(double low, double high) {
  return std::uniform_real_distribution<double>(low, high)(engine_);
}

std::uint64_t Generator::integers(std::uint64_t low, std::uint64_t high) {
  return std::uniform_int_distribution<std::uint64_t>(low, high - 1)(engine_);
}

// ── Embeddings ──────────────────────────────────────────────────────────────────────────────────

const Vector& Embeddings::eigenvalues() const {
  if (!eigenvalues_) eigenvalues_ = linalg::symmetric_eigenvalues(matrix_);
  return *eigenvalues_;
}

Vector Embeddings::moments(int num_moments) const {
  const Vector& values = eigenvalues();
  Vector result(static_cast<std::size_t>(num_moments));
  for (int k = 1; k <= num_moments; ++k)
    result[static_cast<std::size_t>(k) - 1] = signed_log(raw_moment(values, k));
  return result;
}

double Embeddings::distance(const Embeddings& other, int num_moments) const {
  const Vector mine = moments(num_moments);
  const Vector theirs = other.moments(num_moments);
  double total = 0.0;
  for (std::size_t i = 0; i < mine.size(); ++i) {
    const double difference = mine[i] - theirs[i];
    total += difference * difference;
  }
  return std::sqrt(total);
}

Embeddings Embeddings::from_hessian(const State& state, int steps, double dt) {
  const Differentiable model = to_differentiable(state, steps, dt);
  return Embeddings(compute_hessian(model.forward, model.theta0));
}

Embeddings Embeddings::from_correlation(State& state, int steps, double dt, bool lift) {
  return Embeddings(correlation_matrix(state, steps, dt, lift));
}

Matrix Embeddings::lift(const Matrix& trajectory) {
  const std::size_t n = trajectory.columns();
  const std::size_t products = n * (n + 1) / 2;
  if (products == 0) return trajectory;

  Matrix result(trajectory.rows(), n + products);
  for (std::size_t row = 0; row < trajectory.rows(); ++row) {
    for (std::size_t j = 0; j < n; ++j) result(row, j) = trajectory(row, j);
    std::size_t column = n;
    for (std::size_t i = 0; i < n; ++i)
      for (std::size_t j = i; j < n; ++j) result(row, column++) = trajectory(row, i) * trajectory(row, j);
  }
  return result;
}

Matrix Embeddings::correlation_matrix(State& state, int steps, double dt, bool lift) {
  const auto drop_constant_columns = [](const Matrix& matrix) {
    const Vector deviation = linalg::column_standard_deviation(matrix);
    std::vector<bool> keep(matrix.columns());
    for (std::size_t j = 0; j < matrix.columns(); ++j) keep[j] = deviation[j] > 1e-12;
    return matrix.select_columns(keep);
  };

  engine::Trajectory recorded = state.simulate(steps, dt);
  Matrix trajectory = recorded.names.empty() ? Matrix() : std::move(recorded.values);
  trajectory = drop_constant_columns(trajectory);
  if (lift && trajectory.columns() != 0) trajectory = drop_constant_columns(Embeddings::lift(trajectory));

  if (trajectory.columns() < 2) return Matrix::identity(std::max<std::size_t>(trajectory.columns(), 1));

  Matrix correlation = linalg::correlation(trajectory);
  linalg::sanitise_in_place(correlation);
  return correlation;
}

Embeddings::Differentiable Embeddings::to_differentiable(const State& state, int steps, double dt,
                                                         std::string output) {
  const std::vector<Stateful*>& statefuls = state.stateful_parameters();

  std::vector<const Parameter*> leaves;
  leaves.reserve(statefuls.size() + state.stateless_parameters().size());
  for (const Stateful* parameter : statefuls) leaves.push_back(parameter);
  for (const Stateless* parameter : state.stateless_parameters())
    if (!parameter->derived()) leaves.push_back(parameter);

  // A stateful's operating point is its seed value; anything else already holds its constant.
  const auto base = [](const Parameter* parameter) {
    const auto* stateful = dynamic_cast<const Stateful*>(parameter);
    return stateful != nullptr ? stateful->initial_value() : parameter->value();
  };

  Vector scales;
  scales.reserve(statefuls.size());
  for (const Stateful* parameter : statefuls)
    scales.push_back(std::max(std::abs(base(parameter)), 1.0));

  Differentiable model;
  model.theta0.reserve(leaves.size());
  for (const Parameter* leaf : leaves) model.theta0.push_back(base(leaf));

  model.forward = [&state, leaves = std::move(leaves), scales = std::move(scales), steps, dt,
                   output = std::move(output)](const std::vector<Dual2>& theta) {
    std::unordered_map<std::string, Dual2> value;
    value.reserve(leaves.size() * 2);
    for (std::size_t index = 0; index < leaves.size(); ++index) value[leaves[index]->name()] = theta[index];

    const auto evaluate = [&value](const Parameter* parameter) {
      std::vector<Dual2> operands;
      operands.reserve(parameter->operands().size());
      for (const Parameter* operand : parameter->operands()) {
        const auto found = value.find(operand->name());
        operands.push_back(found != value.end() ? found->second : Dual2(operand->value()));
      }
      return parameter->operation()(operands);
    };

    for (int index = 0; index < steps; ++index) {
      for (const Stateless* parameter : state.stateless_parameters())  // recompute derived
        if (parameter->derived()) value[parameter->name()] = evaluate(parameter);
      for (const Stateful* parameter : state.stateful_parameters())  // accumulate increment × dt
        if (parameter->derived())
          value[parameter->name()] = value[parameter->name()] + evaluate(parameter) * Dual2(dt);
    }

    if (!output.empty()) return value.at(output);

    Dual2 total(0.0);
    const std::vector<Stateful*>& statefuls = state.stateful_parameters();
    for (std::size_t index = 0; index < statefuls.size(); ++index)
      total = total + value.at(statefuls[index]->name()) / Dual2(scales[index]);
    return total;
  };
  return model;
}

Matrix Embeddings::compute_hessian(const DualFunction& forward, const Vector& theta) {
  const std::size_t n = theta.size();
  std::vector<Dual2> seeded;
  seeded.reserve(n);
  for (std::size_t index = 0; index < n; ++index) seeded.push_back(Dual2::variable(theta[index], index, n));

  const Dual2 output = forward(seeded);
  Matrix hessian(n, n);
  for (std::size_t i = 0; i < n; ++i)
    for (std::size_t j = 0; j < n; ++j) hessian(i, j) = output.hessian(i, j);
  return hessian;
}

// ── Embeddings::Train ───────────────────────────────────────────────────────────────────────────

std::vector<const Parameter*> Embeddings::Train::parameters(const State& state) {
  std::vector<const Parameter*> result;
  result.reserve(state.stateful_parameters().size() + state.stateless_parameters().size());
  for (const Parameter* parameter : state.stateful_parameters())
    if (!engine::is_coefficient(parameter->name())) result.push_back(parameter);
  for (const Parameter* parameter : state.stateless_parameters())
    if (!engine::is_coefficient(parameter->name())) result.push_back(parameter);
  return result;
}

Matrix Embeddings::Train::adjacency_matrix(const State& state) {
  const std::vector<const Parameter*> declared = parameters(state);

  std::unordered_map<std::string, std::size_t> index_of;
  index_of.reserve(declared.size() * 2);
  for (std::size_t index = 0; index < declared.size(); ++index) index_of.emplace(declared[index]->name(), index);

  Matrix adjacency(declared.size(), declared.size());
  for (std::size_t row = 0; row < declared.size(); ++row)
    for (const Parameter* operand : declared[row]->operands()) {
      const auto column = index_of.find(operand->name());
      if (column != index_of.end()) adjacency(row, column->second) = 1.0;
    }
  return adjacency;
}

Vector Embeddings::Train::moments(const Vector& values, int num_moments) {
  // An empty sample reduces to the moments of a single zero, so every block keeps its fixed length.
  static const Vector kEmptySample(1, 0.0);
  const Vector& sample = values.empty() ? kEmptySample : values;

  Vector result(static_cast<std::size_t>(num_moments));
  for (int k = 1; k <= num_moments; ++k)
    result[static_cast<std::size_t>(k) - 1] = signed_log(raw_moment(sample, k));
  return result;
}

Vector Embeddings::Train::spectral_moments(const Matrix& symmetric_matrix, int num_moments) {
  const Vector spectrum =
      symmetric_matrix.size() != 0 ? linalg::symmetric_eigenvalues(symmetric_matrix) : Vector(1, 0.0);
  return moments(spectrum, num_moments);
}

Vector Embeddings::Train::dmd_spectrum(State& state, int steps) {
  Matrix trajectory = simulated_trajectory(state, steps, 1.0);
  linalg::sanitise_in_place(trajectory, 0.0, 1e6, -1e6);
  linalg::clip_in_place(trajectory, -1e6, 1e6);
  if (trajectory.rows() < 3 || trajectory.columns() < 1) return Vector(1, 0.0);

  // One-step map X(t+1) ≈ X(t)·A in the least-squares sense.
  const Matrix present = trajectory.rows_slice(0, trajectory.rows() - 1);
  const Matrix future = trajectory.rows_slice(1, trajectory.rows() - 1);
  const Matrix operator_ = linalg::pseudo_inverse(present) * future;

  Vector magnitudes;
  magnitudes.reserve(operator_.rows());
  for (const std::complex<double>& mode : linalg::eigenvalues(operator_)) magnitudes.push_back(std::abs(mode));
  return magnitudes;
}

Vector Embeddings::Train::descriptor(const State& state, int num_moments) {
  const Matrix adjacency = adjacency_matrix(state);
  const std::size_t n = adjacency.rows();
  if (n == 0) return Vector(static_cast<std::size_t>(num_moments), 0.0);

  const Matrix symmetric = symmetrise(adjacency);
  const Vector degree = linalg::row_sums(symmetric);

  Vector inverse_sqrt(n, 0.0);
  for (std::size_t i = 0; i < n; ++i)
    if (degree[i] > 0.0) inverse_sqrt[i] = 1.0 / std::sqrt(degree[i]);

  Matrix laplacian = Matrix::identity(n);
  for (std::size_t i = 0; i < n; ++i)
    for (std::size_t j = 0; j < n; ++j)
      laplacian(i, j) -= inverse_sqrt[i] * symmetric(i, j) * inverse_sqrt[j];
  return spectral_moments(laplacian, num_moments);
}

Operation Embeddings::Train::operation(std::vector<double> coefficients, bool product) {
  return Operation([coefficients = std::move(coefficients), product](const auto& values) {
    using Scalar = std::decay_t<decltype(values[0])>;
    if (values.empty() || coefficients.empty()) return Scalar(0.0);

    Scalar total = values[0] * Scalar(coefficients[0]);
    const std::size_t linear = std::min(values.size(), coefficients.size());
    for (std::size_t index = 1; index < linear; ++index)
      total = total + values[index] * Scalar(coefficients[index]);
    if (product && values.size() >= 2)
      total = total + (values[0] * values[1]) * Scalar(coefficients.back());
    return total;
  });
}

State Embeddings::Train::generate(const GenerateOptions& options) {
  Generator rng(options.seed);
  const auto n = static_cast<std::size_t>(std::max(options.n, 0));

  std::vector<bool> stateful_kind(n, false);
  for (std::size_t index = 0; index < n / 2; ++index) stateful_kind[index] = true;
  rng.shuffle(stateful_kind);

  std::vector<std::unique_ptr<Stateful>> statefuls;
  std::vector<std::unique_ptr<Stateless>> statelesses;
  std::vector<Parameter*> by_index(n, nullptr);

  for (std::size_t index = 0; index < n; ++index) {
    const std::string name = "v" + std::to_string(index);
    if (stateful_kind[index]) {
      statefuls.push_back(std::make_unique<Stateful>(name, rng.normal()));
      by_index[index] = statefuls.back().get();
    } else {
      statelesses.push_back(Stateless::constant(name, rng.normal()));
      by_index[index] = statelesses.back().get();
    }
  }

  for (std::size_t index = 0; index < n; ++index) {
    // A stateless couples only to earlier variables (acyclic, as the engine requires).
    const std::size_t reachable = stateful_kind[index] ? n : index;
    std::vector<Parameter*> operands;
    for (std::size_t candidate = 0; candidate < reachable; ++candidate)
      if (rng.random() < options.density) operands.push_back(by_index[candidate]);
    if (operands.empty()) continue;

    // Nonlinearity only on stateless (instantaneous, bounded); a bilinear term in a stateful
    // accumulator would compound and blow up.
    const bool product = !stateful_kind[index] && operands.size() >= 2 &&
                         rng.random() < options.nonlinearity;

    std::vector<double> coefficients(operands.size() + (product ? 1 : 0));
    const double scale = 1.0 / std::sqrt(static_cast<double>(operands.size()));
    for (double& coefficient : coefficients) coefficient = rng.normal() * scale;

    by_index[index]->couple(operation(std::move(coefficients), product), std::move(operands));
  }

  return State(std::move(statefuls), std::move(statelesses));
}

std::vector<State> Embeddings::Train::dataset(const DatasetOptions& options) {
  Generator rng(options.seed);
  std::vector<State> systems;
  systems.reserve(options.n_systems);
  for (std::size_t index = 0; index < options.n_systems; ++index) {
    systems.push_back(generate({.n = options.n,
                                .density = options.density,
                                .nonlinearity = options.nonlinearity,
                                .seed = rng.integers(0, 1ULL << 32)}));
  }
  return systems;
}

Vector Embeddings::Train::features(State& state, int num_moments, bool hessian, bool dmd) {
  const Matrix adjacency = adjacency_matrix(state);
  const Matrix symmetric = symmetrise(adjacency);
  const Vector singular =
      adjacency.size() != 0 ? linalg::singular_values(adjacency) : Vector(1, 0.0);

  std::vector<Vector> blocks{
      spectral_moments(symmetric, num_moments),                         // undirected coupling
      descriptor(state, num_moments),                                   // modularity (normalized Laplacian)
      moments(singular, num_moments),                                   // directed coupling
      moments(linalg::row_sums(adjacency), num_moments),                // out-degree (fan-out)
      moments(linalg::column_sums(adjacency), num_moments),             // in-degree  (fan-in)
      Embeddings::from_correlation(state, 20, 1.0, true).moments(num_moments),  // nonlinear co-movement
  };
  if (dmd) blocks.push_back(moments(dmd_spectrum(state), num_moments));  // dynamics operator (Koopman/DMD)
  if (hessian) {
    Vector spectrum;
    try {
      spectrum = Embeddings::from_hessian(state).moments(num_moments);
    } catch (...) {
      spectrum.assign(static_cast<std::size_t>(num_moments), 0.0);
    }
    linalg::sanitise_in_place(spectrum);
    blocks.push_back(std::move(spectrum));  // output curvature (differentiated)
  }
  return concatenate(blocks);
}

Vector Embeddings::Train::battery(State& state, int num_moments, int steps) {
  Matrix trajectory = simulated_trajectory(state, steps, 1.0);
  if (trajectory.rows() < 3 || trajectory.columns() < 1)
    return Vector(static_cast<std::size_t>(3 * num_moments), 0.0);

  // Unstable systems blow up over the horizon; clip so the (unbounded) stats stay finite — the
  // signed-log in `moments` then tames the remaining scale.
  linalg::sanitise_in_place(trajectory, 0.0, 1e6, -1e6);
  linalg::clip_in_place(trajectory, -1e6, 1e6);

  const Vector volatility = linalg::column_standard_deviation(trajectory);  // how much each variable moves
  Vector drift(trajectory.columns());                                       // net change / stability
  for (std::size_t j = 0; j < trajectory.columns(); ++j)
    drift[j] = trajectory(trajectory.rows() - 1, j) - trajectory(0, j);

  Vector lag1(trajectory.columns(), 0.0);  // temporal memory (bounded [-1, 1])
  for (std::size_t j = 0; j < trajectory.columns(); ++j) {
    if (volatility[j] <= 1e-9) continue;
    const Vector column = trajectory.column(j);
    lag1[j] = linalg::correlation_of(Vector(column.begin(), column.end() - 1),
                                     Vector(column.begin() + 1, column.end()));
  }

  Vector result = concatenate({moments(volatility, num_moments), moments(drift, num_moments),
                               moments(lag1, num_moments)});
  linalg::sanitise_in_place(result);
  return result;
}

double Embeddings::Train::score(const EmbeddingFunction& embedding, const BatteryFunction& battery,
                                std::span<State> systems, double ridge) {
  const BatteryFunction target = or_default(battery, [](State& state) { return Train::battery(state); });

  std::vector<Vector> embedded;
  std::vector<Vector> observed;
  embedded.reserve(systems.size());
  observed.reserve(systems.size());
  for (State& system : systems) {
    embedded.push_back(embedding(system));
    observed.push_back(target(system));
  }
  if (systems.empty()) throw std::invalid_argument("score: no systems to evaluate");

  const Matrix z = rows_of(embedded, embedded.front().size());
  const Matrix b = standardize_columns(rows_of(observed, observed.front().size()));

  const std::size_t half = systems.size() / 2;
  const std::size_t held_out = systems.size() - half;

  const Matrix train = with_intercept(z.rows_slice(0, half));
  const Matrix gram = train.transpose() * train;
  Matrix regularised = gram;
  for (std::size_t i = 0; i < regularised.rows(); ++i) regularised(i, i) += ridge;

  const Matrix targets = b.rows_slice(0, half);
  const Matrix weights = linalg::solve(regularised, train.transpose() * targets);
  const Matrix prediction = with_intercept(z.rows_slice(half, held_out)) * weights;

  const Matrix actual = b.rows_slice(half, held_out);
  const Vector mean = linalg::column_mean(actual);

  double total_r2 = 0.0;
  for (std::size_t j = 0; j < actual.columns(); ++j) {
    double residual = 0.0;
    double variance = 0.0;
    for (std::size_t i = 0; i < actual.rows(); ++i) {
      const double error = actual(i, j) - prediction(i, j);
      const double deviation = actual(i, j) - mean[j];
      residual += error * error;
      variance += deviation * deviation;
    }
    total_r2 += 1.0 - residual / (variance + 1e-9);
  }
  return total_r2 / static_cast<double>(actual.columns());  // mean R² across the battery
}

double Embeddings::Train::score(const EmbeddingFunction& embedding, const BatteryFunction& battery,
                                const DatasetOptions& source, double ridge) {
  std::vector<State> systems = dataset(source);
  return score(embedding, battery, std::span<State>(systems), ridge);
}

Encoder Embeddings::Train::learn(const FeatureFunction& features,
                                                    const BatteryFunction& battery,
                                                    std::span<State> systems, int k, double ridge) {
  const FeatureFunction representation =
      or_default(features, [](State& state) { return Train::features(state); });
  const BatteryFunction target = or_default(battery, [](State& state) { return Train::battery(state); });

  std::vector<Vector> feature_rows;
  std::vector<Vector> battery_rows;
  feature_rows.reserve(systems.size());
  battery_rows.reserve(systems.size());
  for (State& system : systems) {
    feature_rows.push_back(representation(system));
    battery_rows.push_back(target(system));
  }
  if (systems.empty()) throw std::invalid_argument("learn: no systems to train on");

  const Matrix x = rows_of(feature_rows, feature_rows.front().size());
  const Matrix y = rows_of(battery_rows, battery_rows.front().size());

  const Vector feature_mean = linalg::column_mean(x);
  const Matrix centered = subtract_row(x, feature_mean);
  const Matrix standardized = standardize_columns(y);

  const Matrix gram = centered.transpose() * centered;  // XᵀX (p×p)
  Matrix regularised = gram;
  for (std::size_t i = 0; i < regularised.rows(); ++i) regularised(i, i) += ridge;

  // B: the full-rank least-squares map (p×q).
  const Matrix ols = linalg::solve(regularised, centered.transpose() * standardized);
  // V: the k directions of most reconstructible variance, from ŶᵀŶ = Bᵀ(XᵀX)B (q×q).
  const linalg::SymmetricEigen decomposition = linalg::symmetric_eigen(ols.transpose() * gram * ols);

  const auto rank = std::min<std::size_t>(static_cast<std::size_t>(std::max(k, 0)),
                                          decomposition.vectors.columns());
  Matrix leading(decomposition.vectors.rows(), rank);  // eigenvectors[:, ::-1][:, :k]
  for (std::size_t j = 0; j < rank; ++j) {
    const std::size_t source = decomposition.vectors.columns() - 1 - j;
    for (std::size_t i = 0; i < decomposition.vectors.rows(); ++i)
      leading(i, j) = decomposition.vectors(i, source);
  }

  return Encoder{ols * leading, feature_mean};  // M = B·V (p×k)
}

Encoder Embeddings::Train::learn(const FeatureFunction& features,
                                                    const BatteryFunction& battery,
                                                    const DatasetOptions& source, int k,
                                                    double ridge) {
  std::vector<State> systems = dataset(source);
  return learn(features, battery, std::span<State>(systems), k, ridge);
}

Vector Embeddings::Train::encode(const Encoder& encoder, const FeatureFunction& features,
                                 State& state) {
  const Vector representation = features ? features(state) : Train::features(state);

  Vector coordinates(encoder.matrix.columns(), 0.0);
  for (std::size_t j = 0; j < encoder.matrix.columns(); ++j)
    for (std::size_t i = 0; i < representation.size(); ++i)
      coordinates[j] += (representation[i] - encoder.mean[i]) * encoder.matrix(i, j);
  return coordinates;
}

Improvement Embeddings::Train::improve(const ImproveOptions& options,
                                                          std::span<State> real_systems) {
  Generator rng(options.seed);
  const auto diverse = [&rng] {
    return generate({.n = static_cast<int>(rng.integers(6, 15)),
                     .density = rng.uniform(0.2, 0.5),
                     .nonlinearity = rng.uniform(0.0, 1.0),
                     .seed = rng.integers(0, 1ULL << 32)});
  };

  std::vector<State> holdout;  // fixed, unseen, diverse — the yardstick
  holdout.reserve(options.holdout);
  for (std::size_t index = 0; index < options.holdout; ++index) holdout.push_back(diverse());

  std::vector<State> pool;
  Improvement improvement;
  for (int round = 0; round < options.rounds; ++round) {
    for (std::size_t index = 0; index < options.batch; ++index) pool.push_back(diverse());

    const Encoder encoder = learn({}, {}, std::span<State>(pool), options.k);
    const EmbeddingFunction embedding = [&encoder](State& state) {
      return encode(encoder, {}, state);
    };

    Round row;
    row.round = round + 1;
    row.pool = pool.size();
    row.r2_synthetic = rounded(score(embedding, {}, std::span<State>(holdout)), 3);
    if (!real_systems.empty()) row.r2_real = rounded(score(embedding, {}, real_systems), 3);
    improvement.history.push_back(row);

    improvement.encoder = encoder.matrix;
    improvement.mean = encoder.mean;
  }
  return improvement;
}

}  // namespace scillion::prometheus
