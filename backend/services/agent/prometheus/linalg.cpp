#include "linalg.hpp"

#include <algorithm>
#include <cmath>
#include <limits>
#include <numeric>
#include <stdexcept>

namespace scillion::linalg {
namespace {

constexpr double kEpsilon = std::numeric_limits<double>::epsilon();

void require(bool condition, const char* message) {
  if (!condition) throw std::invalid_argument(message);
}

}  // namespace

// ── Matrix ──────────────────────────────────────────────────────────────────────────────────────

Matrix::Matrix(std::size_t rows, std::size_t columns, double fill)
    : rows_(rows), columns_(columns), data_(rows * columns, fill) {}

Matrix Matrix::identity(std::size_t n) {
  Matrix result(n, n);
  for (std::size_t i = 0; i < n; ++i) result(i, i) = 1.0;
  return result;
}

Matrix Matrix::from_columns(const std::vector<Vector>& columns) {
  if (columns.empty()) return {};
  const std::size_t rows = columns.front().size();
  Matrix result(rows, columns.size());
  for (std::size_t j = 0; j < columns.size(); ++j) {
    require(columns[j].size() == rows, "from_columns: ragged columns");
    for (std::size_t i = 0; i < rows; ++i) result(i, j) = columns[j][i];
  }
  return result;
}

Matrix Matrix::from_rows(const std::vector<Vector>& rows) {
  if (rows.empty()) return {};
  const std::size_t columns = rows.front().size();
  Matrix result(rows.size(), columns);
  for (std::size_t i = 0; i < rows.size(); ++i) {
    require(rows[i].size() == columns, "from_rows: ragged rows");
    for (std::size_t j = 0; j < columns; ++j) result(i, j) = rows[i][j];
  }
  return result;
}

Vector Matrix::row(std::size_t index) const {
  Vector result(columns_);
  for (std::size_t j = 0; j < columns_; ++j) result[j] = (*this)(index, j);
  return result;
}

Vector Matrix::column(std::size_t index) const {
  Vector result(rows_);
  for (std::size_t i = 0; i < rows_; ++i) result[i] = (*this)(i, index);
  return result;
}

Matrix Matrix::transpose() const {
  Matrix result(columns_, rows_);
  for (std::size_t i = 0; i < rows_; ++i)
    for (std::size_t j = 0; j < columns_; ++j) result(j, i) = (*this)(i, j);
  return result;
}

Matrix Matrix::rows_slice(std::size_t first, std::size_t count) const {
  require(first + count <= rows_, "rows_slice: out of range");
  Matrix result(count, columns_);
  for (std::size_t i = 0; i < count; ++i)
    for (std::size_t j = 0; j < columns_; ++j) result(i, j) = (*this)(first + i, j);
  return result;
}

Matrix Matrix::select_columns(const std::vector<bool>& keep) const {
  require(keep.size() == columns_, "select_columns: mask length mismatch");
  const auto kept = static_cast<std::size_t>(std::count(keep.begin(), keep.end(), true));
  Matrix result(rows_, kept);
  for (std::size_t i = 0; i < rows_; ++i) {
    std::size_t target = 0;
    for (std::size_t j = 0; j < columns_; ++j)
      if (keep[j]) result(i, target++) = (*this)(i, j);
  }
  return result;
}

Matrix Matrix::leading_columns(std::size_t count) const {
  require(count <= columns_, "leading_columns: out of range");
  Matrix result(rows_, count);
  for (std::size_t i = 0; i < rows_; ++i)
    for (std::size_t j = 0; j < count; ++j) result(i, j) = (*this)(i, j);
  return result;
}

Matrix operator*(const Matrix& left, const Matrix& right) {
  require(left.columns() == right.rows(), "operator*: shape mismatch");
  Matrix result(left.rows(), right.columns());
  for (std::size_t i = 0; i < left.rows(); ++i)
    for (std::size_t k = 0; k < left.columns(); ++k) {
      const double scale = left(i, k);
      if (scale == 0.0) continue;
      for (std::size_t j = 0; j < right.columns(); ++j) result(i, j) += scale * right(k, j);
    }
  return result;
}

Matrix operator+(const Matrix& left, const Matrix& right) {
  require(left.rows() == right.rows() && left.columns() == right.columns(), "operator+: shape mismatch");
  Matrix result(left.rows(), left.columns());
  for (std::size_t i = 0; i < left.rows(); ++i)
    for (std::size_t j = 0; j < left.columns(); ++j) result(i, j) = left(i, j) + right(i, j);
  return result;
}

Matrix operator-(const Matrix& left, const Matrix& right) {
  require(left.rows() == right.rows() && left.columns() == right.columns(), "operator-: shape mismatch");
  Matrix result(left.rows(), left.columns());
  for (std::size_t i = 0; i < left.rows(); ++i)
    for (std::size_t j = 0; j < left.columns(); ++j) result(i, j) = left(i, j) - right(i, j);
  return result;
}

// ── column statistics ───────────────────────────────────────────────────────────────────────────

Vector column_mean(const Matrix& matrix) {
  Vector result(matrix.columns(), 0.0);
  if (matrix.rows() == 0) return result;
  for (std::size_t j = 0; j < matrix.columns(); ++j) {
    double total = 0.0;
    for (std::size_t i = 0; i < matrix.rows(); ++i) total += matrix(i, j);
    result[j] = total / static_cast<double>(matrix.rows());
  }
  return result;
}

Vector column_standard_deviation(const Matrix& matrix) {
  const Vector mean = column_mean(matrix);
  Vector result(matrix.columns(), 0.0);
  if (matrix.rows() == 0) return result;
  for (std::size_t j = 0; j < matrix.columns(); ++j) {
    double total = 0.0;
    for (std::size_t i = 0; i < matrix.rows(); ++i) {
      const double deviation = matrix(i, j) - mean[j];
      total += deviation * deviation;
    }
    result[j] = std::sqrt(total / static_cast<double>(matrix.rows()));
  }
  return result;
}

Vector row_sums(const Matrix& matrix) {
  Vector result(matrix.rows(), 0.0);
  for (std::size_t i = 0; i < matrix.rows(); ++i)
    for (std::size_t j = 0; j < matrix.columns(); ++j) result[i] += matrix(i, j);
  return result;
}

Vector column_sums(const Matrix& matrix) {
  Vector result(matrix.columns(), 0.0);
  for (std::size_t i = 0; i < matrix.rows(); ++i)
    for (std::size_t j = 0; j < matrix.columns(); ++j) result[j] += matrix(i, j);
  return result;
}

// ── sanitising ──────────────────────────────────────────────────────────────────────────────────

double sanitise(double value, double nan, double positive_infinity, double negative_infinity) {
  if (std::isnan(value)) return nan;
  if (std::isinf(value)) return value > 0.0 ? positive_infinity : negative_infinity;
  return value;
}

void sanitise_in_place(Matrix& matrix, double nan, double positive_infinity, double negative_infinity) {
  for (std::size_t i = 0; i < matrix.rows(); ++i)
    for (std::size_t j = 0; j < matrix.columns(); ++j)
      matrix(i, j) = sanitise(matrix(i, j), nan, positive_infinity, negative_infinity);
}

void sanitise_in_place(Vector& vector, double nan, double positive_infinity, double negative_infinity) {
  for (double& value : vector) value = sanitise(value, nan, positive_infinity, negative_infinity);
}

void clip_in_place(Matrix& matrix, double low, double high) {
  for (std::size_t i = 0; i < matrix.rows(); ++i)
    for (std::size_t j = 0; j < matrix.columns(); ++j)
      matrix(i, j) = std::clamp(matrix(i, j), low, high);
}

// ── symmetric eigenproblem (cyclic Jacobi) ──────────────────────────────────────────────────────
namespace {

// Cyclic Jacobi: repeatedly annihilate the largest off-diagonal entries with plane rotations. For
// the small, symmetric matrices this layer produces it is accurate to full precision and needs no
// tridiagonalisation step.
SymmetricEigen jacobi_eigen(Matrix a, bool want_vectors) {
  const std::size_t n = a.rows();
  require(a.rows() == a.columns(), "symmetric_eigen: matrix must be square");

  // NumPy reads a single triangle; mirror that so a slightly asymmetric input behaves identically.
  for (std::size_t i = 0; i < n; ++i)
    for (std::size_t j = i + 1; j < n; ++j) a(i, j) = a(j, i);

  Matrix vectors = want_vectors ? Matrix::identity(n) : Matrix();

  constexpr int kMaxSweeps = 100;
  for (int sweep = 0; sweep < kMaxSweeps; ++sweep) {
    double off_diagonal = 0.0;
    for (std::size_t p = 0; p + 1 < n; ++p)
      for (std::size_t q = p + 1; q < n; ++q) off_diagonal += a(p, q) * a(p, q);
    if (off_diagonal <= kEpsilon * kEpsilon) break;

    for (std::size_t p = 0; p + 1 < n; ++p) {
      for (std::size_t q = p + 1; q < n; ++q) {
        const double pivot = a(p, q);
        if (std::abs(pivot) <= kEpsilon * (std::abs(a(p, p)) + std::abs(a(q, q)))) continue;

        // Rotation angle annihilating a(p, q): tan(2θ) = 2·a(p,q) / (a(p,p) − a(q,q)).
        const double theta = (a(q, q) - a(p, p)) / (2.0 * pivot);
        const double tangent =
            std::copysign(1.0, theta) / (std::abs(theta) + std::sqrt(1.0 + theta * theta));
        const double cosine = 1.0 / std::sqrt(1.0 + tangent * tangent);
        const double sine = tangent * cosine;

        for (std::size_t k = 0; k < n; ++k) {
          const double akp = a(k, p);
          const double akq = a(k, q);
          a(k, p) = cosine * akp - sine * akq;
          a(k, q) = sine * akp + cosine * akq;
        }
        for (std::size_t k = 0; k < n; ++k) {
          const double apk = a(p, k);
          const double aqk = a(q, k);
          a(p, k) = cosine * apk - sine * aqk;
          a(q, k) = sine * apk + cosine * aqk;
        }
        if (want_vectors) {
          for (std::size_t k = 0; k < n; ++k) {
            const double vkp = vectors(k, p);
            const double vkq = vectors(k, q);
            vectors(k, p) = cosine * vkp - sine * vkq;
            vectors(k, q) = sine * vkp + cosine * vkq;
          }
        }
      }
    }
  }

  Vector values(n);
  for (std::size_t i = 0; i < n; ++i) values[i] = a(i, i);

  // NumPy returns eigenvalues in ascending order; permute the eigenvectors to match.
  std::vector<std::size_t> order(n);
  std::iota(order.begin(), order.end(), std::size_t{0});
  std::sort(order.begin(), order.end(), [&](std::size_t l, std::size_t r) { return values[l] < values[r]; });

  SymmetricEigen result;
  result.values.resize(n);
  if (want_vectors) result.vectors = Matrix(n, n);
  for (std::size_t j = 0; j < n; ++j) {
    result.values[j] = values[order[j]];
    if (want_vectors)
      for (std::size_t i = 0; i < n; ++i) result.vectors(i, j) = vectors(i, order[j]);
  }
  return result;
}

}  // namespace

Vector symmetric_eigenvalues(const Matrix& matrix) { return jacobi_eigen(matrix, false).values; }

SymmetricEigen symmetric_eigen(const Matrix& matrix) { return jacobi_eigen(matrix, true); }

// ── singular value decomposition (one-sided Jacobi) ─────────────────────────────────────────────
namespace {

struct Svd {
  Vector values;  // descending
  Matrix u;       // m×n, orthonormal columns
  Matrix v;       // n×n, orthogonal
};

// One-sided Jacobi: rotate pairs of columns until they are mutually orthogonal. The column norms
// are then the singular values. Requires rows >= columns; `decompose` transposes when they are not.
Svd one_sided_jacobi(Matrix a) {
  const std::size_t m = a.rows();
  const std::size_t n = a.columns();
  Matrix v = Matrix::identity(n);

  constexpr int kMaxSweeps = 60;
  for (int sweep = 0; sweep < kMaxSweeps; ++sweep) {
    bool rotated = false;
    for (std::size_t p = 0; p + 1 < n; ++p) {
      for (std::size_t q = p + 1; q < n; ++q) {
        double alpha = 0.0;
        double beta = 0.0;
        double gamma = 0.0;
        for (std::size_t i = 0; i < m; ++i) {
          alpha += a(i, p) * a(i, p);
          beta += a(i, q) * a(i, q);
          gamma += a(i, p) * a(i, q);
        }
        if (gamma == 0.0 || std::abs(gamma) <= kEpsilon * std::sqrt(alpha * beta)) continue;
        rotated = true;

        const double zeta = (beta - alpha) / (2.0 * gamma);
        const double tangent =
            std::copysign(1.0, zeta) / (std::abs(zeta) + std::sqrt(1.0 + zeta * zeta));
        const double cosine = 1.0 / std::sqrt(1.0 + tangent * tangent);
        const double sine = tangent * cosine;

        for (std::size_t i = 0; i < m; ++i) {
          const double aip = a(i, p);
          const double aiq = a(i, q);
          a(i, p) = cosine * aip - sine * aiq;
          a(i, q) = sine * aip + cosine * aiq;
        }
        for (std::size_t i = 0; i < n; ++i) {
          const double vip = v(i, p);
          const double viq = v(i, q);
          v(i, p) = cosine * vip - sine * viq;
          v(i, q) = sine * vip + cosine * viq;
        }
      }
    }
    if (!rotated) break;
  }

  Vector values(n, 0.0);
  for (std::size_t j = 0; j < n; ++j) {
    double norm = 0.0;
    for (std::size_t i = 0; i < m; ++i) norm += a(i, j) * a(i, j);
    values[j] = std::sqrt(norm);
  }

  std::vector<std::size_t> order(n);
  std::iota(order.begin(), order.end(), std::size_t{0});
  std::sort(order.begin(), order.end(), [&](std::size_t l, std::size_t r) { return values[l] > values[r]; });

  Svd result;
  result.values.resize(n);
  result.u = Matrix(m, n);
  result.v = Matrix(n, n);
  for (std::size_t j = 0; j < n; ++j) {
    const std::size_t source = order[j];
    result.values[j] = values[source];
    const double scale = values[source] > 0.0 ? 1.0 / values[source] : 0.0;
    for (std::size_t i = 0; i < m; ++i) result.u(i, j) = a(i, source) * scale;
    for (std::size_t i = 0; i < n; ++i) result.v(i, j) = v(i, source);
  }
  return result;
}

}  // namespace

Vector singular_values(const Matrix& matrix) {
  if (matrix.empty()) return {};
  if (matrix.rows() >= matrix.columns()) return one_sided_jacobi(matrix).values;
  return one_sided_jacobi(matrix.transpose()).values;
}

Matrix pseudo_inverse(const Matrix& matrix, double rcond) {
  if (matrix.empty()) return {matrix.columns(), matrix.rows()};
  if (matrix.rows() < matrix.columns()) return pseudo_inverse(matrix.transpose(), rcond).transpose();

  const Svd svd = one_sided_jacobi(matrix);
  const double largest = svd.values.empty() ? 0.0 : svd.values.front();
  const double cutoff = rcond * largest;

  // pinv(A) = V · Σ⁺ · Uᵀ, with reciprocals taken only above the cutoff.
  Matrix result(matrix.columns(), matrix.rows());
  for (std::size_t k = 0; k < svd.values.size(); ++k) {
    if (svd.values[k] <= cutoff) continue;
    const double inverse = 1.0 / svd.values[k];
    for (std::size_t i = 0; i < result.rows(); ++i)
      for (std::size_t j = 0; j < result.columns(); ++j)
        result(i, j) += svd.v(i, k) * inverse * svd.u(j, k);
  }
  return result;
}

// ── general eigenvalues (balance → Hessenberg → Francis double-shift QR) ────────────────────────
namespace {

// Diagonal similarity scaling by powers of the radix, so rows and columns carry comparable norms.
// Exact in floating point, and it markedly improves the accuracy of the QR iteration below.
void balance(Matrix& a) {
  const std::size_t n = a.rows();
  constexpr double kRadix = std::numeric_limits<double>::radix;
  const double kRadixSquared = kRadix * kRadix;

  bool converged = false;
  while (!converged) {
    converged = true;
    for (std::size_t i = 0; i < n; ++i) {
      double row = 0.0;
      double column = 0.0;
      for (std::size_t j = 0; j < n; ++j) {
        if (j == i) continue;
        row += std::abs(a(i, j));
        column += std::abs(a(j, i));
      }
      if (row == 0.0 || column == 0.0) continue;

      const double before = row + column;
      double factor = 1.0;
      double scaled = column;
      for (double limit = row / kRadix; scaled < limit; scaled *= kRadixSquared) factor *= kRadix;
      for (double limit = row * kRadix; scaled > limit; scaled /= kRadixSquared) factor /= kRadix;

      if ((scaled + row) / factor < 0.95 * before) {
        converged = false;
        const double inverse = 1.0 / factor;
        for (std::size_t j = 0; j < n; ++j) a(i, j) *= inverse;
        for (std::size_t j = 0; j < n; ++j) a(j, i) *= factor;
      }
    }
  }
}

// Householder reduction to upper Hessenberg form (orthogonal similarity, so eigenvalues are kept).
void to_hessenberg(Matrix& a) {
  const std::size_t n = a.rows();
  Vector reflector(n);
  for (std::size_t k = 1; k + 1 < n; ++k) {
    double scale = 0.0;
    for (std::size_t i = k; i < n; ++i) scale += std::abs(a(i, k - 1));
    if (scale == 0.0) continue;

    double norm_squared = 0.0;
    for (std::size_t i = k; i < n; ++i) {
      reflector[i] = a(i, k - 1) / scale;
      norm_squared += reflector[i] * reflector[i];
    }
    const double pivot = std::copysign(std::sqrt(norm_squared), reflector[k]) * -1.0;
    const double half_norm = norm_squared - reflector[k] * pivot;
    reflector[k] -= pivot;

    for (std::size_t j = 0; j < n; ++j) {  // left multiplication by (I − vvᵀ/h)
      double projection = 0.0;
      for (std::size_t i = k; i < n; ++i) projection += reflector[i] * a(i, j);
      projection /= half_norm;
      for (std::size_t i = k; i < n; ++i) a(i, j) -= projection * reflector[i];
    }
    for (std::size_t i = 0; i < n; ++i) {  // right multiplication by (I − vvᵀ/h)
      double projection = 0.0;
      for (std::size_t j = k; j < n; ++j) projection += a(i, j) * reflector[j];
      projection /= half_norm;
      for (std::size_t j = k; j < n; ++j) a(i, j) -= projection * reflector[j];
    }

    a(k, k - 1) = scale * pivot;
    for (std::size_t i = k + 1; i < n; ++i) a(i, k - 1) = 0.0;
  }
}

// Francis double-shift QR on an upper Hessenberg matrix. Deflates one real eigenvalue or one 2×2
// block (a real pair or a complex conjugate pair) at a time, from the bottom right upwards.
ComplexVector hessenberg_eigenvalues(Matrix h) {
  const auto n = static_cast<long>(h.rows());
  ComplexVector spectrum(static_cast<std::size_t>(n));
  if (n == 0) return spectrum;

  double norm = 0.0;
  for (long i = 0; i < n; ++i)
    for (long j = std::max(i - 1, 0L); j < n; ++j) norm += std::abs(h(i, j));

  constexpr int kMaxIterations = 60;
  double accumulated_shift = 0.0;  // exceptional shifts are subtracted from the diagonal
  long high = n - 1;

  while (high >= 0) {
    int iterations = 0;
    for (;;) {
      // Search upwards for a negligible subdiagonal entry — the active block starts just below it.
      long low = high;
      for (; low > 0; --low) {
        const double scale = std::abs(h(low - 1, low - 1)) + std::abs(h(low, low));
        const double reference = scale == 0.0 ? norm : scale;
        if (std::abs(h(low, low - 1)) <= kEpsilon * reference) {
          h(low, low - 1) = 0.0;
          break;
        }
      }

      double shift_x = h(high, high);
      if (low == high) {  // a single real eigenvalue splits off
        spectrum[static_cast<std::size_t>(high)] = shift_x + accumulated_shift;
        --high;
        break;
      }

      double shift_y = h(high - 1, high - 1);
      double shift_w = h(high, high - 1) * h(high - 1, high);
      if (low == high - 1) {  // a 2×2 block splits off — solve its characteristic quadratic
        const double half_trace_gap = 0.5 * (shift_y - shift_x);
        const double discriminant = half_trace_gap * half_trace_gap + shift_w;
        double root = std::sqrt(std::abs(discriminant));
        shift_x += accumulated_shift;
        if (discriminant >= 0.0) {  // real pair
          root = half_trace_gap + std::copysign(root, half_trace_gap);
          spectrum[static_cast<std::size_t>(high - 1)] = shift_x + root;
          spectrum[static_cast<std::size_t>(high)] =
              root != 0.0 ? shift_x - shift_w / root : shift_x + root;
        } else {  // complex conjugate pair
          spectrum[static_cast<std::size_t>(high - 1)] = {shift_x + half_trace_gap, -root};
          spectrum[static_cast<std::size_t>(high)] = {shift_x + half_trace_gap, root};
        }
        high -= 2;
        break;
      }

      if (iterations == kMaxIterations) throw std::runtime_error("eigenvalues: QR iteration did not converge");
      if (iterations != 0 && iterations % 10 == 0) {
        // Stagnation: shift the whole active block and use an ad-hoc shift pair to break the cycle.
        accumulated_shift += shift_x;
        for (long i = 0; i <= high; ++i) h(i, i) -= shift_x;
        const double magnitude = std::abs(h(high, high - 1)) + std::abs(h(high - 1, high - 2));
        shift_x = shift_y = 0.75 * magnitude;
        shift_w = -0.4375 * magnitude * magnitude;
      }
      ++iterations;

      // Locate the start of the bulge: the highest row where two consecutive subdiagonals are
      // negligible relative to the implicit double shift.
      double p = 0.0;
      double q = 0.0;
      double r = 0.0;
      long start = high - 2;
      for (; start >= low; --start) {
        const double diagonal = h(start, start);
        const double row_gap = shift_x - diagonal;
        const double column_gap = shift_y - diagonal;
        p = (row_gap * column_gap - shift_w) / h(start + 1, start) + h(start, start + 1);
        q = h(start + 1, start + 1) - diagonal - row_gap - column_gap;
        r = h(start + 2, start + 1);
        const double scale = std::abs(p) + std::abs(q) + std::abs(r);
        p /= scale;
        q /= scale;
        r /= scale;
        if (start == low) break;
        const double left = std::abs(h(start, start - 1)) * (std::abs(q) + std::abs(r));
        const double right =
            std::abs(p) * (std::abs(h(start - 1, start - 1)) + std::abs(diagonal) + std::abs(h(start + 1, start + 1)));
        if (left <= kEpsilon * right) break;
      }
      for (long i = start + 2; i <= high; ++i) {
        h(i, i - 2) = 0.0;
        if (i != start + 2) h(i, i - 3) = 0.0;
      }

      // Chase the bulge down the subdiagonal with Householder reflections of size 3 (then 2).
      for (long k = start; k <= high - 1; ++k) {
        const bool last_column = (k == high - 1);
        double scale = 0.0;
        if (k != start) {
          p = h(k, k - 1);
          q = h(k + 1, k - 1);
          r = last_column ? 0.0 : h(k + 2, k - 1);
          scale = std::abs(p) + std::abs(q) + std::abs(r);
          if (scale != 0.0) {
            p /= scale;
            q /= scale;
            r /= scale;
          }
        }
        const double reflection = std::copysign(std::sqrt(p * p + q * q + r * r), p);
        if (reflection == 0.0) continue;

        if (k == start) {
          if (low != start) h(k, k - 1) = -h(k, k - 1);
        } else {
          h(k, k - 1) = -reflection * scale;
        }
        p += reflection;
        const double factor_x = p / reflection;
        const double factor_y = q / reflection;
        const double factor_z = r / reflection;
        q /= p;
        r /= p;

        for (long j = k; j <= high; ++j) {  // row transformation
          double weight = h(k, j) + q * h(k + 1, j);
          if (!last_column) {
            weight += r * h(k + 2, j);
            h(k + 2, j) -= weight * factor_z;
          }
          h(k + 1, j) -= weight * factor_y;
          h(k, j) -= weight * factor_x;
        }
        const long last_row = std::min(high, k + 3);
        for (long i = low; i <= last_row; ++i) {  // column transformation
          double weight = factor_x * h(i, k) + factor_y * h(i, k + 1);
          if (!last_column) {
            weight += factor_z * h(i, k + 2);
            h(i, k + 2) -= weight * r;
          }
          h(i, k + 1) -= weight * q;
          h(i, k) -= weight;
        }
      }
    }
  }
  return spectrum;
}

}  // namespace

ComplexVector eigenvalues(const Matrix& matrix) {
  require(matrix.rows() == matrix.columns(), "eigenvalues: matrix must be square");
  if (matrix.empty()) return {};
  Matrix working = matrix;
  balance(working);
  to_hessenberg(working);
  return hessenberg_eigenvalues(std::move(working));
}

// ── linear solve ────────────────────────────────────────────────────────────────────────────────

Matrix solve(const Matrix& left, const Matrix& right) {
  require(left.rows() == left.columns(), "solve: coefficient matrix must be square");
  require(left.rows() == right.rows(), "solve: shape mismatch");

  const std::size_t n = left.rows();
  Matrix a = left;
  Matrix x = right;

  for (std::size_t k = 0; k < n; ++k) {
    std::size_t pivot_row = k;
    double pivot = std::abs(a(k, k));
    for (std::size_t i = k + 1; i < n; ++i) {
      if (std::abs(a(i, k)) > pivot) {
        pivot = std::abs(a(i, k));
        pivot_row = i;
      }
    }
    if (pivot == 0.0) throw std::runtime_error("solve: matrix is singular");

    if (pivot_row != k) {
      for (std::size_t j = 0; j < n; ++j) std::swap(a(k, j), a(pivot_row, j));
      for (std::size_t j = 0; j < x.columns(); ++j) std::swap(x(k, j), x(pivot_row, j));
    }
    for (std::size_t i = k + 1; i < n; ++i) {
      const double multiplier = a(i, k) / a(k, k);
      if (multiplier == 0.0) continue;
      for (std::size_t j = k; j < n; ++j) a(i, j) -= multiplier * a(k, j);
      for (std::size_t j = 0; j < x.columns(); ++j) x(i, j) -= multiplier * x(k, j);
    }
  }

  for (std::size_t step = n; step-- > 0;) {
    for (std::size_t j = 0; j < x.columns(); ++j) {
      double total = x(step, j);
      for (std::size_t i = step + 1; i < n; ++i) total -= a(step, i) * x(i, j);
      x(step, j) = total / a(step, step);
    }
  }
  return x;
}

// ── correlation ─────────────────────────────────────────────────────────────────────────────────

Matrix correlation(const Matrix& matrix) {
  const std::size_t n = matrix.columns();
  const Vector mean = column_mean(matrix);
  const Vector deviation = column_standard_deviation(matrix);

  Matrix result(n, n);
  for (std::size_t p = 0; p < n; ++p) {
    for (std::size_t q = p; q < n; ++q) {
      double covariance = 0.0;
      for (std::size_t i = 0; i < matrix.rows(); ++i)
        covariance += (matrix(i, p) - mean[p]) * (matrix(i, q) - mean[q]);
      covariance /= static_cast<double>(matrix.rows());
      // A constant column has zero deviation; NumPy yields NaN here and so do we.
      const double value = covariance / (deviation[p] * deviation[q]);
      result(p, q) = value;
      result(q, p) = value;
    }
  }
  return result;
}

double correlation_of(const Vector& first, const Vector& second) {
  require(first.size() == second.size(), "correlation_of: length mismatch");
  const auto n = static_cast<double>(first.size());
  if (n == 0.0) return std::numeric_limits<double>::quiet_NaN();

  const double mean_first = std::accumulate(first.begin(), first.end(), 0.0) / n;
  const double mean_second = std::accumulate(second.begin(), second.end(), 0.0) / n;

  double covariance = 0.0;
  double variance_first = 0.0;
  double variance_second = 0.0;
  for (std::size_t i = 0; i < first.size(); ++i) {
    const double a = first[i] - mean_first;
    const double b = second[i] - mean_second;
    covariance += a * b;
    variance_first += a * a;
    variance_second += b * b;
  }
  return covariance / std::sqrt(variance_first * variance_second);
}

}  // namespace scillion::linalg
