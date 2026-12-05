// Second-order forward-mode automatic differentiation.
//
// `Dual2` is the C++ counterpart of `m.py`'s `TorchElement`: a scalar that carries its own first
// and second derivatives with respect to a fixed set of input variables. Every arithmetic operator
// propagates them by the chain rule, so evaluating the unrolled simulation once with `Dual2`
// operands yields the exact Hessian that `torch.autograd.functional.hessian` produces by
// double-backward — in a single forward pass, with no tape.
//
//   value    v            = f(θ)
//   gradient g[i]         = ∂f/∂θᵢ
//   hessian  H[i][j]      = ∂²f/∂θᵢ∂θⱼ
//
// A `Dual2` built from a plain double is a constant: it carries no derivatives (dimension 0) and
// combines with seeded variables at no cost. Comparisons return a constant 0/1 exactly as the
// Python original does — they are decisions, not differentiable paths.

#pragma once

#include <cmath>
#include <cstddef>
#include <stdexcept>
#include <vector>

namespace scillion::autodiff {

class Dual2 {
 public:
  Dual2() = default;

  // Implicit by design: literals and coefficients participate in expressions as constants.
  Dual2(double value) : value_(value) {}  // NOLINT(google-explicit-constructor)

  // A seeded input: θ[index] within a problem of `variables` inputs.
  static Dual2 variable(double value, std::size_t index, std::size_t variables) {
    Dual2 result(value);
    result.gradient_.assign(variables, 0.0);
    result.hessian_.assign(variables * variables, 0.0);
    result.gradient_[index] = 1.0;
    return result;
  }

  double value() const noexcept { return value_; }
  // 0 for a constant; otherwise the number of input variables the derivatives are taken over.
  std::size_t dimension() const noexcept { return gradient_.size(); }

  double gradient(std::size_t i) const noexcept { return gradient_.empty() ? 0.0 : gradient_[i]; }
  double hessian(std::size_t i, std::size_t j) const noexcept {
    return hessian_.empty() ? 0.0 : hessian_[i * dimension() + j];
  }

  const std::vector<double>& gradient() const noexcept { return gradient_; }
  const std::vector<double>& hessian() const noexcept { return hessian_; }

  // f(a) with df/da and d²f/da², applied by the chain rule.
  static Dual2 chain(const Dual2& a, double value, double first, double second) {
    const std::size_t n = a.dimension();
    if (n == 0) return Dual2(value);
    Dual2 result = zeros(value, n);
    for (std::size_t i = 0; i < n; ++i) result.gradient_[i] = first * a.gradient(i);
    for (std::size_t i = 0; i < n; ++i)
      for (std::size_t j = 0; j < n; ++j)
        result.hessian_[i * n + j] = first * a.hessian(i, j) + second * a.gradient(i) * a.gradient(j);
    return result;
  }

  // f(a, b) with its five partials, applied by the chain rule.
  static Dual2 chain(const Dual2& a, const Dual2& b, double value, double da, double db, double daa,
                     double dab, double dbb) {
    const std::size_t n = a.dimension() != 0 ? a.dimension() : b.dimension();
    if (n == 0) return Dual2(value);
    if (a.dimension() != 0 && b.dimension() != 0 && a.dimension() != b.dimension())
      throw std::invalid_argument("Dual2: operands span different variable sets");

    Dual2 result = zeros(value, n);
    for (std::size_t i = 0; i < n; ++i) result.gradient_[i] = da * a.gradient(i) + db * b.gradient(i);
    for (std::size_t i = 0; i < n; ++i) {
      for (std::size_t j = 0; j < n; ++j) {
        result.hessian_[i * n + j] = da * a.hessian(i, j) + db * b.hessian(i, j) +
                                     daa * a.gradient(i) * a.gradient(j) +
                                     dbb * b.gradient(i) * b.gradient(j) +
                                     dab * (a.gradient(i) * b.gradient(j) + b.gradient(i) * a.gradient(j));
      }
    }
    return result;
  }

 private:
  static Dual2 zeros(double value, std::size_t n) {
    Dual2 result(value);
    result.gradient_.assign(n, 0.0);
    result.hessian_.assign(n * n, 0.0);
    return result;
  }

  double value_ = 0.0;
  std::vector<double> gradient_;
  std::vector<double> hessian_;
};

// ── arithmetic ──────────────────────────────────────────────────────────────────────────────────

inline Dual2 operator+(const Dual2& a, const Dual2& b) {
  return Dual2::chain(a, b, a.value() + b.value(), 1.0, 1.0, 0.0, 0.0, 0.0);
}

inline Dual2 operator-(const Dual2& a, const Dual2& b) {
  return Dual2::chain(a, b, a.value() - b.value(), 1.0, -1.0, 0.0, 0.0, 0.0);
}

inline Dual2 operator*(const Dual2& a, const Dual2& b) {
  return Dual2::chain(a, b, a.value() * b.value(), b.value(), a.value(), 0.0, 1.0, 0.0);
}

inline Dual2 operator/(const Dual2& a, const Dual2& b) {
  const double quotient = a.value() / b.value();
  const double inverse = 1.0 / b.value();
  return Dual2::chain(a, b, quotient, inverse, -quotient * inverse, 0.0, -inverse * inverse,
                      2.0 * quotient * inverse * inverse);
}

inline Dual2 operator-(const Dual2& a) { return Dual2::chain(a, -a.value(), -1.0, 0.0); }
inline Dual2 operator+(const Dual2& a) { return a; }

inline Dual2& operator+=(Dual2& a, const Dual2& b) { return a = a + b; }
inline Dual2& operator-=(Dual2& a, const Dual2& b) { return a = a - b; }
inline Dual2& operator*=(Dual2& a, const Dual2& b) { return a = a * b; }
inline Dual2& operator/=(Dual2& a, const Dual2& b) { return a = a / b; }

// ── elementary functions ────────────────────────────────────────────────────────────────────────

inline Dual2 abs(const Dual2& a) {
  return Dual2::chain(a, std::abs(a.value()), a.value() < 0.0 ? -1.0 : 1.0, 0.0);
}

inline Dual2 exp(const Dual2& a) {
  const double value = std::exp(a.value());
  return Dual2::chain(a, value, value, value);
}

inline Dual2 log(const Dual2& a) {
  const double inverse = 1.0 / a.value();
  return Dual2::chain(a, std::log(a.value()), inverse, -inverse * inverse);
}

inline Dual2 sqrt(const Dual2& a) {
  const double value = std::sqrt(a.value());
  const double first = 0.5 / value;
  return Dual2::chain(a, value, first, -0.25 / (value * a.value()));
}

inline Dual2 tanh(const Dual2& a) {
  const double value = std::tanh(a.value());
  const double first = 1.0 - value * value;
  return Dual2::chain(a, value, first, -2.0 * value * first);
}

inline Dual2 pow(const Dual2& base, const Dual2& exponent) {
  const double x = base.value();
  const double y = exponent.value();
  const double value = std::pow(x, y);

  // A constant exponent is the overwhelmingly common case, and keeps negative bases well defined
  // (x^n for integral n) by never touching log(x).
  if (exponent.dimension() == 0) {
    return Dual2::chain(base, value, y * std::pow(x, y - 1.0), y * (y - 1.0) * std::pow(x, y - 2.0));
  }
  const double logarithm = x > 0.0 ? std::log(x) : 0.0;
  return Dual2::chain(base, exponent, value, y * std::pow(x, y - 1.0), value * logarithm,
                      y * (y - 1.0) * std::pow(x, y - 2.0),
                      std::pow(x, y - 1.0) * (1.0 + y * logarithm), value * logarithm * logarithm);
}

// ── comparisons ─────────────────────────────────────────────────────────────────────────────────
// Like the Python `Element`/`TorchElement`, these yield a differentiable-looking 0.0/1.0 rather than
// a bool, so predicates can be multiplied into equations. They carry no derivative: a comparison is
// piecewise constant, which is exactly what `(a > b).float()` gives under torch.

inline Dual2 operator>(const Dual2& a, const Dual2& b) { return Dual2(a.value() > b.value() ? 1.0 : 0.0); }
inline Dual2 operator<(const Dual2& a, const Dual2& b) { return Dual2(a.value() < b.value() ? 1.0 : 0.0); }
inline Dual2 operator>=(const Dual2& a, const Dual2& b) { return Dual2(a.value() >= b.value() ? 1.0 : 0.0); }
inline Dual2 operator<=(const Dual2& a, const Dual2& b) { return Dual2(a.value() <= b.value() ? 1.0 : 0.0); }
inline Dual2 operator==(const Dual2& a, const Dual2& b) { return Dual2(a.value() == b.value() ? 1.0 : 0.0); }
inline Dual2 operator!=(const Dual2& a, const Dual2& b) { return Dual2(a.value() != b.value() ? 1.0 : 0.0); }

}  // namespace scillion::autodiff
