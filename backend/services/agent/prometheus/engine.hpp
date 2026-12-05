// The simulation engine — the C++ port of the `Element` / `Stateful` / `Stateless` / `State`
// vocabulary that `backend/backend/engine.py` defines and that the world-model layer is built on.
//
// Scope: this port covers the scalar, forward-simulation subset the world-model layer uses.
// `m.py` reads every parameter through `float(np.ravel(value)[0])` and always simulates with
// `attach_graph=False`, so the NumPy tape (`Element.backprop`) has no role here — the second-order
// structure it needs comes from `autodiff::Dual2` instead. Values are therefore plain scalars.
//
// A parameter's `Operation` is written once and generic in its scalar type: the engine instantiates
// it for `double` when it simulates, and for `Dual2` when the world-model layer differentiates the
// unrolled simulation. That is the C++ answer to the Python original's duck typing.

#pragma once

#include <functional>
#include <memory>
#include <string>
#include <type_traits>
#include <vector>

#include "autodiff.hpp"
#include "linalg.hpp"

namespace scillion::engine {

using autodiff::Dual2;

// ── operation ───────────────────────────────────────────────────────────────────────────────────

/// A parameter's equation: a callable generic in its scalar type, erased into the two scalar types
/// the pipeline needs. Construct it from a generic lambda:
///
///     Operation op([](const auto& operands) { return operands[0] * 2.0 + operands[1]; });
///
/// A default-constructed `Operation` is the Python `operation=None`: the parameter holds a constant.
class Operation {
 public:
  Operation() = default;

  template <class Callable,
            class = std::enable_if_t<!std::is_same_v<std::decay_t<Callable>, Operation>>>
  Operation(Callable callable)  // NOLINT(google-explicit-constructor)
      : real_(callable), dual_(std::move(callable)) {}

  double operator()(const std::vector<double>& operands) const { return real_(operands); }
  Dual2 operator()(const std::vector<Dual2>& operands) const { return dual_(operands); }

  explicit operator bool() const noexcept { return static_cast<bool>(real_); }

 private:
  std::function<double(const std::vector<double>&)> real_;
  std::function<Dual2(const std::vector<Dual2>&)> dual_;
};

// ── parameters ──────────────────────────────────────────────────────────────────────────────────

class Parameter {
 public:
  virtual ~Parameter() = default;

  Parameter(const Parameter&) = delete;
  Parameter& operator=(const Parameter&) = delete;

  const std::string& name() const noexcept { return name_; }
  double value() const noexcept { return value_; }
  void set_value(double value) noexcept { value_ = value; }

  /// Python's `operation is not None` — whether this parameter is derived or a bare constant.
  bool derived() const noexcept { return static_cast<bool>(operation_); }
  const Operation& operation() const noexcept { return operation_; }
  const std::vector<Parameter*>& operands() const noexcept { return operands_; }

  /// Wire an equation in after construction, as the synthetic generator does. The operands are
  /// borrowed: they must outlive this parameter, which the owning `State` guarantees.
  void couple(Operation operation, std::vector<Parameter*> operands);

  /// One simulation step at timestep `dt`.
  virtual void update(double dt) = 0;
  /// Restore the t = 0 value for a fresh run.
  virtual void reset() = 0;

 protected:
  Parameter(std::string name, double value) : name_(std::move(name)), value_(value) {}

  /// Evaluate the equation over the operands' current values.
  double evaluate() const;

  std::string name_;
  double value_ = 0.0;
  Operation operation_;
  std::vector<Parameter*> operands_;
};

/// Accumulates: each step adds `operation(operands) · dt` to its running value.
class Stateful final : public Parameter {
 public:
  Stateful(std::string name, double initial_value)
      : Parameter(std::move(name), initial_value), initial_value_(initial_value) {}

  double initial_value() const noexcept { return initial_value_; }
  void set_initial_value(double value) noexcept { initial_value_ = value; }

  void update(double dt) override;
  void reset() override { value_ = initial_value_; }

 private:
  double initial_value_;
};

/// Recomputes: each step replaces its value with `operation(operands)`, or holds a constant when it
/// has no equation.
class Stateless final : public Parameter {
 public:
  Stateless(std::string name, Operation operation, std::vector<Parameter*> operands);
  /// Python's `Stateless(name, operation=None, operands=[value])`.
  static std::unique_ptr<Stateless> constant(std::string name, double value);

  void update(double dt) override;
  void reset() override;
};

// ── state ───────────────────────────────────────────────────────────────────────────────────────

/// A simulation run: one column per recorded variable, one row per timestep (t = 0 included, so a
/// run of `steps` steps has `steps + 1` rows). This is the `history` dict of the Python engine,
/// already in the column-stacked form every caller immediately wants.
struct Trajectory {
  std::vector<std::string> names;
  linalg::Matrix values;
};

/// A built model: the parameters it owns, in dependency order.
class State {
 public:
  State() = default;
  State(std::vector<std::unique_ptr<Stateful>> stateful,
        std::vector<std::unique_ptr<Stateless>> stateless);

  State(State&&) noexcept = default;
  State& operator=(State&&) noexcept = default;

  const std::vector<Stateful*>& stateful_parameters() const noexcept { return stateful_; }
  /// Topologically ordered, so a derived parameter always reads updated upstream values.
  const std::vector<Stateless*>& stateless_parameters() const noexcept { return stateless_; }

  void reset();
  void step(double dt);
  /// Run from t = 0, recording every parameter except the engine's `_coefficient_` literal wrappers.
  Trajectory simulate(int steps, double dt = 1.0);

 private:
  static std::vector<Stateless*> topological_order(const std::vector<Stateless*>& parameters);

  std::vector<std::unique_ptr<Stateful>> stateful_owned_;
  std::vector<std::unique_ptr<Stateless>> stateless_owned_;
  std::vector<Stateful*> stateful_;
  std::vector<Stateless*> stateless_;
};

/// The engine's marker for a literal folded into an operation. Such wrappers are couplings to
/// nothing and are excluded from structure and from recorded trajectories.
inline constexpr const char* kCoefficientMarker = "_coefficient_";
bool is_coefficient(const std::string& name);

}  // namespace scillion::engine
