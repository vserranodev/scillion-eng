"""
Parse, validate and evaluate the operation expressions attached to parameters.

Why this module exists:
- An operation is stored as a string in the database (for example "stock - consumption").
- Evaluating it with eval() runs database content as Python source: hard to audit, and whatever
  happens to be in scope becomes reachable from a formula.
- AST means "Abstract Syntax Tree": Python turns expression text into a tree of nodes (operators,
  names, calls, constants). We walk that tree, allow only a small grammar, and evaluate it ourselves
  against the operand values.
- This module holds that grammar once. Parameter validation (models/crud/parameter) and the engine's
  runtime evaluation (services/state_builder) both go through it, so what the app accepts when a
  parameter is saved is exactly what the engine can compute — the two cannot drift apart and promise
  the user a function that fails mid-simulation.

Steps: substitute parameter names for placeholders → parse → validate every node → evaluate against
the operand values.
"""
import ast
import re
from functools import reduce
from typing import Callable, Iterable

import numpy as np


_BINARY_OPERATIONS: dict[type[ast.AST], Callable] = {
    ast.Add: lambda a, b: a + b,
    ast.Sub: lambda a, b: a - b,
    ast.Mult: lambda a, b: a * b,
    ast.Div: lambda a, b: a / b,
    ast.Pow: lambda a, b: a**b,
}

_UNARY_OPERATIONS: dict[type[ast.AST], Callable] = {
    ast.UAdd: lambda a: a,
    ast.USub: lambda a: -a,
}

_COMPARE_OPERATIONS: dict[type[ast.AST], Callable] = {
    ast.Gt: lambda a, b: a > b,
    ast.Lt: lambda a, b: a < b,
    ast.GtE: lambda a, b: a >= b,
    ast.LtE: lambda a, b: a <= b,
    ast.Eq: lambda a, b: a == b,
    ast.NotEq: lambda a, b: a != b,
}


# ── The functions an operation may call ──────────────────────────────────────────────────────────

def _absolute(value):
    """abs() on an engine Element routes through Element.__abs__, which carries its gradient; on a
    plain number or a numpy array it is the builtin."""
    return abs(value)


def _maximum(*values):
    """max() written as arithmetic: (a + b + |a - b|) / 2.

    Gating with a comparison would also produce the right number — `a * (a > b) + b * (a <= b)` — but
    a comparison contributes no derivative of its own, so anything the formula sees only through the
    comparison drops out of the gradient. This identity keeps both operands on the arithmetic path
    using addition and abs, which the engine does differentiate, so a floor like
    max(order_quantity, minimum_order_quantity) stays visible to calibration, the influence graph and
    optimisation."""
    return reduce(lambda a, b: (a + b + _absolute(a - b)) * 0.5, values)


def _minimum(*values):
    """min(), by the same identity: (a + b - |a - b|) / 2."""
    return reduce(lambda a, b: (a + b - _absolute(a - b)) * 0.5, values)


def _square_root(value):
    return value ** 0.5


def _logarithm(value):
    """Element.log() floors its input away from zero and carries its gradient; plain numbers and
    arrays go through numpy."""
    return value.log() if hasattr(value, "log") else np.log(value)


def _hyperbolic_tangent(value):
    """A smooth 0..1 gate when a hard comparison would cut the gradient chain."""
    return value.tanh() if hasattr(value, "tanh") else np.tanh(value)


# Differentiability on an Element is the bar for inclusion: the engine's gradients feed calibration,
# the influence graph and optimisation, so a function that broke the chain would quietly degrade all
# three. These names are also refused as parameter names (models/crud/parameter), so a call can
# never be ambiguous with a reference.
SUPPORTED_FUNCTIONS: dict[str, Callable] = {
    "abs": _absolute,
    "min": _minimum,
    "max": _maximum,
    "sqrt": _square_root,
    "log": _logarithm,
    "tanh": _hyperbolic_tangent,
}


def _normalize_comparison_result(value):
    """
    Normalize comparison outputs for arithmetic gating.

    - Element-like values are returned as-is (their own operators handle math).
    - NumPy/Python bool outputs are converted to float(0/1), preserving shape.
    - Numeric values are returned unchanged.
    """
    if hasattr(value, "value") and hasattr(value, "operands"):
        return value

    array = np.asarray(value)
    if array.dtype == np.bool_:
        return array.astype(np.float64)
    if isinstance(value, (bool, np.bool_)):
        return float(value)
    return value


def _validate_operation_node(node: ast.AST) -> None:
    """
    Validate one AST node recursively against the allowed grammar.

    Allowed expression language:
    - binary ops: +, -, *, /, **
    - unary ops: +x, -x
    - comparison ops: >, <, >=, <=, ==, != — these evaluate to 1.0/0.0, so they gate arithmetic
    - calls to the functions in SUPPORTED_FUNCTIONS
    - names (parameters, or the placeholders substituted for them) and numeric constants

    Everything else (attribute access, indexing, comprehensions, lambdas, …) is rejected, which
    keeps an operation deterministic, side-effect free and differentiable.
    """
    if isinstance(node, ast.Expression):
        _validate_operation_node(node.body)
        return

    if isinstance(node, ast.BinOp):
        if type(node.op) not in _BINARY_OPERATIONS:
            raise ValueError("Unsupported operator in operation expression.")
        _validate_operation_node(node.left)
        _validate_operation_node(node.right)
        return

    if isinstance(node, ast.UnaryOp):
        if type(node.op) not in _UNARY_OPERATIONS:
            raise ValueError("Unsupported unary operator in operation expression.")
        _validate_operation_node(node.operand)
        return

    if isinstance(node, ast.Compare):
        _validate_operation_node(node.left)
        for compare_operator, comparator in zip(node.ops, node.comparators):
            if type(compare_operator) not in _COMPARE_OPERATIONS:
                raise ValueError("Unsupported comparison operator in operation expression.")
            _validate_operation_node(comparator)
        return

    if isinstance(node, ast.Call):
        if not isinstance(node.func, ast.Name):
            raise ValueError("Only a direct call to a supported function is allowed in an operation.")
        if node.func.id not in SUPPORTED_FUNCTIONS:
            raise ValueError(
                f"Operation calls unsupported function '{node.func.id}'. "
                f"Supported functions: {', '.join(sorted(SUPPORTED_FUNCTIONS))}."
            )
        if node.keywords:
            raise ValueError(f"'{node.func.id}' takes positional arguments only.")
        if not node.args:
            raise ValueError(f"'{node.func.id}' needs at least one argument.")
        for argument in node.args:
            _validate_operation_node(argument)
        return

    if isinstance(node, ast.Name):
        # Any valid identifier: a parameter name, or the placeholder substituted for one.
        if not node.id.isidentifier():
            raise ValueError("Variable names must be valid identifiers.")
        return

    if isinstance(node, ast.Constant) and isinstance(node.value, (int, float)):
        return

    raise ValueError("Invalid token in operation expression.")


def _evaluate_expression(parsed_operation: ast.AST, local_scope: dict[str, object]):
    """
    Evaluate a previously validated AST tree using runtime operand bindings.

    local_scope maps the expression's symbols to values, for example {"v0": 10.0, "v1": 2.5}. Because
    evaluation walks the validated tree, execution stays inside the intended math subset — and the
    values may be engine Elements, numpy arrays or plain numbers, since every operation in the
    grammar is expressed through their shared operators.
    """
    if isinstance(parsed_operation, ast.Expression):
        return _evaluate_expression(parsed_operation.body, local_scope)

    if isinstance(parsed_operation, ast.BinOp):
        left_value = _evaluate_expression(parsed_operation.left, local_scope)
        right_value = _evaluate_expression(parsed_operation.right, local_scope)
        return _BINARY_OPERATIONS[type(parsed_operation.op)](left_value, right_value)

    if isinstance(parsed_operation, ast.UnaryOp):
        operand_value = _evaluate_expression(parsed_operation.operand, local_scope)
        return _UNARY_OPERATIONS[type(parsed_operation.op)](operand_value)

    if isinstance(parsed_operation, ast.Compare):
        left_value = _evaluate_expression(parsed_operation.left, local_scope)
        chained_result = None

        for compare_operator, comparator in zip(parsed_operation.ops, parsed_operation.comparators):
            right_value = _evaluate_expression(comparator, local_scope)
            current_result = _COMPARE_OPERATIONS[type(compare_operator)](left_value, right_value)
            current_result = _normalize_comparison_result(current_result)

            chained_result = (
                current_result if chained_result is None else chained_result * current_result
            )
            left_value = right_value

        return chained_result

    if isinstance(parsed_operation, ast.Call):
        arguments = [_evaluate_expression(argument, local_scope) for argument in parsed_operation.args]
        return SUPPORTED_FUNCTIONS[parsed_operation.func.id](*arguments)

    if isinstance(parsed_operation, ast.Name):
        if parsed_operation.id not in local_scope:
            raise ValueError(
                f"Operation refers to '{parsed_operation.id}', which is not one of its operands."
            )
        return local_scope[parsed_operation.id]

    if isinstance(parsed_operation, ast.Constant):
        return parsed_operation.value

    raise ValueError("Invalid operation expression.")


def normalize_expression(expression: str) -> str:
    """Unicode whitespace — a non-breaking space pasted in from a document, say — becomes a plain
    space, because the parser only accepts ASCII whitespace."""
    return re.sub(r"[^\S ]", " ", expression).strip()


def _name_pattern(name: str) -> str:
    """Match a name only as a whole word, so `cash` is not found inside `cash_flow`."""
    return r"(?<![a-zA-Z0-9_])" + re.escape(name) + r"(?![a-zA-Z0-9_])"


def referenced_names(expression: str, known_names: Iterable[str]) -> list[str]:
    """The known names an expression refers to, longest first.

    Longest first matters twice over: it stops a short name from matching inside a longer one, and it
    fixes the order in which names are substituted for placeholders. This is the single
    implementation — parameter validation, the state builder and the graph all call it.
    """
    return [
        name for name in sorted(known_names, key=len, reverse=True)
        if re.search(_name_pattern(name), expression)
    ]


def compile_operation(expression: str, operand_names: list[str] | None = None) -> Callable:
    """Compile an operation string into a callable that takes its operand values positionally.

    With `operand_names`, each name is substituted for a placeholder first, so the grammar never has
    to parse a parameter name — those are free text and need not be valid Python identifiers. The
    callable's arguments then line up with `operand_names`, which is the order the engine passes its
    operands in (`Stateless.update` and `Stateful.update` both call `operation(*values)`).

    Without `operand_names`, the expression already refers to its arguments as x0, x1, … — that is
    how a bare comparison is compiled for an action's trigger condition.

    Parsing and validation happen once, here: a malformed or unsupported operation raises ValueError
    at build time rather than failing part-way through a simulation. The returned callable only
    evaluates, so it is cheap to call every step.
    """
    normalized = normalize_expression(expression)
    placeholder_prefix = "x" if operand_names is None else "v"

    for index, name in sorted(enumerate(operand_names or []), key=lambda entry: len(entry[1]), reverse=True):
        normalized = re.sub(_name_pattern(name), f"{placeholder_prefix}{index}", normalized)

    try:
        parsed_expression = ast.parse(normalized, mode="eval")
    except SyntaxError as exc:
        raise ValueError(f"Operation has invalid syntax: {expression}") from exc

    _validate_operation_node(parsed_expression)

    def operation(*args):
        return _evaluate_expression(
            parsed_expression,
            {f"{placeholder_prefix}{index}": value for index, value in enumerate(args)},
        )

    return operation