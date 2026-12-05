#include "engine.hpp"

#include <algorithm>
#include <cmath>
#include <set>
#include <stdexcept>
#include <unordered_set>

namespace scillion::engine {

bool is_coefficient(const std::string& name) {
  return name.find(kCoefficientMarker) != std::string::npos;
}

// ── Parameter ───────────────────────────────────────────────────────────────────────────────────

void Parameter::couple(Operation operation, std::vector<Parameter*> operands) {
  operation_ = std::move(operation);
  operands_ = std::move(operands);
}

double Parameter::evaluate() const {
  std::vector<double> values;
  values.reserve(operands_.size());
  for (const Parameter* operand : operands_) values.push_back(operand->value());
  return operation_(values);
}

// ── Stateful ────────────────────────────────────────────────────────────────────────────────────

void Stateful::update(double dt) {
  if (!derived()) return;
  value_ += evaluate() * dt;
}

// ── Stateless ───────────────────────────────────────────────────────────────────────────────────

Stateless::Stateless(std::string name, Operation operation, std::vector<Parameter*> operands)
    : Parameter(std::move(name), 0.0) {
  operation_ = std::move(operation);
  operands_ = std::move(operands);
  if (derived()) update(1.0);
}

std::unique_ptr<Stateless> Stateless::constant(std::string name, double value) {
  auto parameter = std::make_unique<Stateless>(std::move(name), Operation{}, std::vector<Parameter*>{});
  parameter->set_value(value);
  return parameter;
}

void Stateless::update(double /*dt*/) {
  if (!derived()) return;
  value_ = evaluate();
}

void Stateless::reset() {
  // Constants keep their value; derived parameters are recomputed from the reset upstream values.
  if (derived()) update(1.0);
}

// ── State ───────────────────────────────────────────────────────────────────────────────────────

State::State(std::vector<std::unique_ptr<Stateful>> stateful,
             std::vector<std::unique_ptr<Stateless>> stateless)
    : stateful_owned_(std::move(stateful)), stateless_owned_(std::move(stateless)) {
  stateful_.reserve(stateful_owned_.size());
  for (const auto& parameter : stateful_owned_) stateful_.push_back(parameter.get());

  std::vector<Stateless*> declared;
  declared.reserve(stateless_owned_.size());
  for (const auto& parameter : stateless_owned_) declared.push_back(parameter.get());
  stateless_ = topological_order(declared);

  std::unordered_set<std::string> seen;
  std::set<std::string> duplicates;
  for (const Parameter* parameter : stateful_)
    if (!seen.insert(parameter->name()).second) duplicates.insert(parameter->name());
  for (const Parameter* parameter : stateless_)
    if (!seen.insert(parameter->name()).second) duplicates.insert(parameter->name());
  if (!duplicates.empty()) {
    std::string message = "Duplicate parameter names in state — each parameter must have a unique name. Duplicates:";
    for (const std::string& name : duplicates) message += " " + name;
    throw std::invalid_argument(message);
  }
}

std::vector<Stateless*> State::topological_order(const std::vector<Stateless*>& parameters) {
  std::vector<Stateless*> ordered;
  ordered.reserve(parameters.size());
  std::unordered_set<const Parameter*> visited;

  const auto visit = [&](auto&& self, Stateless* parameter) -> void {
    if (!visited.insert(parameter).second) return;
    for (Parameter* operand : parameter->operands())
      if (auto* upstream = dynamic_cast<Stateless*>(operand)) self(self, upstream);
    ordered.push_back(parameter);
  };
  for (Stateless* parameter : parameters) visit(visit, parameter);
  return ordered;
}

void State::reset() {
  for (Stateful* parameter : stateful_) parameter->reset();
  for (Stateless* parameter : stateless_) parameter->reset();
}

void State::step(double dt) {
  for (Stateless* parameter : stateless_) parameter->update(dt);
  for (Stateful* parameter : stateful_) parameter->update(dt);
}

Trajectory State::simulate(int steps, double dt) {
  reset();

  std::vector<Parameter*> recorded;
  recorded.reserve(stateful_.size() + stateless_.size());
  for (Stateful* parameter : stateful_) recorded.push_back(parameter);
  for (Stateless* parameter : stateless_)
    if (!is_coefficient(parameter->name())) recorded.push_back(parameter);

  Trajectory trajectory;
  trajectory.names.reserve(recorded.size());
  for (const Parameter* parameter : recorded) trajectory.names.push_back(parameter->name());

  const auto rows = static_cast<std::size_t>(std::max(steps, 0)) + 1;
  trajectory.values = linalg::Matrix(rows, recorded.size());

  const auto record = [&](std::size_t row) {
    for (std::size_t column = 0; column < recorded.size(); ++column) {
      // The engine reports non-finite values as 0.0 (`display_value`).
      const double value = recorded[column]->value();
      trajectory.values(row, column) = std::isfinite(value) ? value : 0.0;
    }
  };

  record(0);
  for (int index = 0; index < steps; ++index) {
    step(dt);
    record(static_cast<std::size_t>(index) + 1);
  }
  return trajectory;
}

}  // namespace scillion::engine
