// Dense linear algebra — the NumPy surface the world-model layer is written against.
//
// Only the operations `m.py` actually uses are provided, and each mirrors its NumPy counterpart
// exactly (ordering conventions included), so the translated code reads like the original:
//
//   np.linalg.eigvalsh  → symmetric_eigenvalues   (ascending)
//   np.linalg.eigh      → symmetric_eigen         (ascending, eigenvectors in columns)
//   np.linalg.svd(uv=0) → singular_values         (descending)
//   np.linalg.eigvals   → eigenvalues             (general real matrix, complex results)
//   np.linalg.pinv      → pseudo_inverse
//   np.linalg.solve     → solve
//   np.corrcoef         → correlation / correlation_of
//
// The implementation is self-contained: no BLAS, no LAPACK, no third-party headers. The matrices
// involved are small (a system has tens of variables), so clarity is worth more than blocking.

#pragma once

#include <complex>
#include <cstddef>
#include <limits>
#include <vector>

namespace scillion::linalg {

using Vector = std::vector<double>;
using ComplexVector = std::vector<std::complex<double>>;

// ── dense row-major matrix ──────────────────────────────────────────────────────────────────────
class Matrix {
 public:
  Matrix() = default;
  Matrix(std::size_t rows, std::size_t columns, double fill = 0.0);

  static Matrix identity(std::size_t n);
  // np.column_stack: each input vector becomes one column. All must share a length.
  static Matrix from_columns(const std::vector<Vector>& columns);
  static Matrix from_rows(const std::vector<Vector>& rows);

  std::size_t rows() const noexcept { return rows_; }
  std::size_t columns() const noexcept { return columns_; }
  std::size_t size() const noexcept { return data_.size(); }
  bool empty() const noexcept { return data_.empty(); }

  double& operator()(std::size_t row, std::size_t column) noexcept { return data_[row * columns_ + column]; }
  double operator()(std::size_t row, std::size_t column) const noexcept { return data_[row * columns_ + column]; }

  Vector row(std::size_t index) const;
  Vector column(std::size_t index) const;

  Matrix transpose() const;
  // Rows [first, first + count) — the C++ spelling of `matrix[first:first + count]`.
  Matrix rows_slice(std::size_t first, std::size_t count) const;
  // Columns for which `keep[j]` is true — the C++ spelling of `matrix[:, mask]`.
  Matrix select_columns(const std::vector<bool>& keep) const;
  // Leading `count` columns.
  Matrix leading_columns(std::size_t count) const;

 private:
  std::size_t rows_ = 0;
  std::size_t columns_ = 0;
  std::vector<double> data_;
};

Matrix operator*(const Matrix& left, const Matrix& right);
Matrix operator+(const Matrix& left, const Matrix& right);
Matrix operator-(const Matrix& left, const Matrix& right);

// ── column statistics (NumPy's axis=0, population std as NumPy defaults to ddof=0) ──────────────
Vector column_mean(const Matrix& matrix);
Vector column_standard_deviation(const Matrix& matrix);
Vector row_sums(const Matrix& matrix);
Vector column_sums(const Matrix& matrix);

// ── elementwise sanitising (np.nan_to_num / np.clip) ────────────────────────────────────────────
double sanitise(double value, double nan = 0.0, double positive_infinity = std::numeric_limits<double>::max(),
                double negative_infinity = std::numeric_limits<double>::lowest());
void sanitise_in_place(Matrix& matrix, double nan = 0.0, double positive_infinity = std::numeric_limits<double>::max(),
                       double negative_infinity = std::numeric_limits<double>::lowest());
void clip_in_place(Matrix& matrix, double low, double high);
void sanitise_in_place(Vector& vector, double nan = 0.0, double positive_infinity = std::numeric_limits<double>::max(),
                       double negative_infinity = std::numeric_limits<double>::lowest());

// ── decompositions ──────────────────────────────────────────────────────────────────────────────
struct SymmetricEigen {
  Vector values;    // ascending
  Matrix vectors;   // column j is the eigenvector for values[j]
};

// Eigenvalues of a symmetric matrix, ascending. Only the lower triangle is read, as np.linalg does.
Vector symmetric_eigenvalues(const Matrix& matrix);
SymmetricEigen symmetric_eigen(const Matrix& matrix);

// Singular values, descending.
Vector singular_values(const Matrix& matrix);

// Moore-Penrose pseudo-inverse; singular values below `rcond * largest` are treated as zero.
Matrix pseudo_inverse(const Matrix& matrix, double rcond = 1e-15);

// Eigenvalues of a general real matrix, in no particular order.
ComplexVector eigenvalues(const Matrix& matrix);

// Solves `left · X = right` for X by LU decomposition with partial pivoting.
Matrix solve(const Matrix& left, const Matrix& right);

// ── correlation ─────────────────────────────────────────────────────────────────────────────────
// np.corrcoef(matrix, rowvar=False): correlation between columns. Constant columns yield NaN in
// NumPy; the caller decides whether to sanitise, exactly as `m.py` does.
Matrix correlation(const Matrix& matrix);
// np.corrcoef(a, b)[0, 1] for two equal-length series.
double correlation_of(const Vector& first, const Vector& second);

}  // namespace scillion::linalg
