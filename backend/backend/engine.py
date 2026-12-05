import numpy as np
from collections.abc import Callable

class Element: 
    def __init__(self, value, operands: tuple = (), operation: str | None = "", label=""):
        self.value = np.asarray(value, dtype=np.float64)
        self.operands = tuple(operands)
        self.operation = operation
        self.gradient = np.zeros_like(self.value, dtype=np.float64)
        self.backpropagation = lambda: None
        self.label = label


    def __add__(self, other):
        other = other if isinstance(other, Element) else Element(other)
        output = Element( 
            self.value + other.value, 
            operands=(self, other), 
            operation="+", 
            label=f"{self.label} + {other.label}"
            )

        def backward():
            self.gradient += Element.shape_gradient(output.gradient, self.value.shape)
            other.gradient += Element.shape_gradient(output.gradient, other.value.shape)

        output.backpropagation = backward
        return output

    def __radd__(self, other):
        return self + other

    #iadd dunder method MUST BE USED ONLY FOR OPTIMIZATION, NOT FOR EQUATIONS, because it 
    # doesn't create a new Element object, it modifies the existing one. AND IF USED IN EQUATIONS
    # WE MIGHT LOSE TRACK OF THE COMPUTATIONAL GRAPH.
    
    def __iadd__(self, other):
        other_value = other.value if isinstance(other, Element) else other
        
        self.value += np.asarray(other_value, dtype=np.float64)
        
        self.operands = ()
        self.operation = None
        
        return self 

    def __mul__(self, other):
        other = other if isinstance(other, Element) else Element(other)
        output = Element(
            self.value * other.value,
            operands=(self, other),
            operation="*",
            label=f"{self.label} * {other.label}"
        )

        def backward():
            grad_self = other.value * output.gradient
            grad_other = self.value * output.gradient
            self.gradient += Element.shape_gradient(grad_self, self.value.shape)
            other.gradient += Element.shape_gradient(grad_other, other.value.shape)

        output.backpropagation = backward
        return output

    def __rmul__(self, other):
        return self * other

    def __sub__(self, other):
        other = other if isinstance(other, Element) else Element(other)
        output = Element(
            self.value - other.value,
            operands=(self, other),
            operation="-",
            label=f"{self.label} - {other.label}"
        )
        def backward():
            self.gradient += Element.shape_gradient(output.gradient, self.value.shape)
            other.gradient += Element.shape_gradient(-output.gradient, other.value.shape)

        output.backpropagation = backward
        return output

    def __rsub__(self, other):
        return Element(other) - self

    def __neg__(self):
        output = Element(-self.value, operands=(self,), operation="neg", label=f"-{self.label}")

        def backward():
            self.gradient += Element.shape_gradient(-output.gradient, self.value.shape)

        output.backpropagation = backward
        return output

    def __abs__(self):
        output = Element(np.abs(self.value), operands=(self,), operation="abs", label=f"abs({self.label})")

        def backward():
            grad_self = np.sign(self.value) * output.gradient
            self.gradient += Element.shape_gradient(grad_self, self.value.shape)

        output.backpropagation = backward
        return output

    def __truediv__(self, other):
        other = other if isinstance(other, Element) else Element(other)
        output = Element(
            self.value / other.value,
            operands=(self, other),
            operation="/",
            label=f"{self.label} / {other.label}"
        )

        def backward():
            grad_self = output.gradient / other.value
            grad_other = (-self.value / (other.value**2)) * output.gradient
            self.gradient += Element.shape_gradient(grad_self, self.value.shape)
            other.gradient += Element.shape_gradient(grad_other, other.value.shape)

        output.backpropagation = backward
        return output

    def __rtruediv__(self, other):
        return Element(other) / self

    def __pow__(self, other):
        other = other if isinstance(other, Element) else Element(other)
        output = Element(
            self.value**other.value,
            operands=(self, other),
            operation="**",
            label=f"{self.label} ** {other.label}"
        )
        def backward():
            grad_self = other.value * (self.value ** (other.value - 1)) * output.gradient
            self.gradient += Element.shape_gradient(grad_self, self.value.shape)

            valid_base = self.value > 0
            other_grad = np.where(valid_base, output.value * np.log(self.value) * output.gradient, 0.0)
            other.gradient += Element.shape_gradient(other_grad, other.value.shape)

        output.backpropagation = backward
        return output

    def __rpow__(self, other):
        return Element(other) ** self

    def __bool__(self):
        """
        In this SDK, comparison operators (==, >, <, etc.) do not return a standard 
        Python True/False. Instead, they return a new 'Element' object containing 
        a NumPy array of 1.0s and 0.0s. This is what allows logic to be 
        "differentiable" and tracked within the computational graph.
        
        The Problem:
        If when using the SDK we write 'if a == b:', Python internally calls __bool__ to decide 
        whether to enter the block. By default, Python would evaluate any existing 
        Element object as 'True', regardless of its internal values. This leads 
        to a slient and catastrophic bug in simulations.
        
        The Solution:
        We explicitly raise a ValueError. This forces the user to choose between:
        1. Python Logic: Using `(a == b).value.all()` to get a single boolean.
        2. Differentiable Logic: Using `(a == b)` as a multiplier in an equation 
           (e.g., `stateless * (stateful > 0)`).
        """
        raise ValueError(
            "The truth value of an Element is ambiguous. "
            "Use `(a == b).value.all()` for Python logic, "
            "or use it directly in mathematical equations for differentiable logic."
        )

    def log(self):
        value = np.log(np.maximum(self.value, 1e-15))
        output = Element(value, operands=(self,), operation="log", label=f"log({self.label})")

        def backward():
            gradient = (1.0 / np.maximum(self.value, 1e-15)) * output.gradient
            self.gradient += Element.shape_gradient(gradient, self.value.shape)

        output.backpropagation = backward
        return output

    def tanh(self):
        function = np.tanh(self.value)
        output = Element(function, operands=(self, ), label="tanh")

        def backward():
            grad_self = (1 - function**2) * output.gradient
            self.gradient += Element.shape_gradient(grad_self, self.value.shape)

        output.backpropagation = backward
        return output

    def __gt__(self, other):
        other = other if isinstance(other, Element) else Element(other)
        output = Element(
            (self.value > other.value).astype(np.float64), 
            operands=(self, other), 
            operation=">", 
            label=f"({self.label} > {other.label})"
        )
        return output

    def __lt__(self, other):
        other = other if isinstance(other, Element) else Element(other)
        output = Element(
            (self.value < other.value).astype(np.float64), 
            operands=(self, other), 
            operation="<", 
            label=f"({self.label} < {other.label})"
        )
        return output

    def __ge__(self, other):
        other = other if isinstance(other, Element) else Element(other)
        output = Element(
            (self.value >= other.value).astype(np.float64), 
            operands=(self, other), 
            operation=">=", 
            label=f"({self.label} >= {other.label})"
        )
        return output

    def __le__(self, other):
        other = other if isinstance(other, Element) else Element(other)
        output = Element(
            (self.value <= other.value).astype(np.float64), 
            operands=(self, other), 
            operation="<=", 
            label=f"({self.label} <= {other.label})"
        )
        return output

    def __eq__(self, other):
        other = other if isinstance(other, Element) else Element(other)
        output = Element(
            (self.value == other.value).astype(np.float64), 
            operands=(self, other), 
            operation="==", 
            label=f"({self.label} == {other.label})"
        )
        return output

    def __ne__(self, other):
        other = other if isinstance(other, Element) else Element(other)
        output = Element(
            (self.value != other.value).astype(np.float64), 
            operands=(self, other), 
            operation="!=", 
            label=f"({self.label} != {other.label})"
        )
        return output

    def backprop(self):
        graph = []
        visited = set()

        def computational_graph(node):
            node_id = id(node)
            if node_id not in visited:
                visited.add(node_id)
                for operand in node.operands:
                    computational_graph(operand)
                graph.append(node)

        computational_graph(self)
        for node in graph:
            node.gradient = np.zeros_like(node.value, dtype=np.float64)

        self.gradient = np.ones_like(self.value, dtype=np.float64)
        
        for node in reversed(graph):
            node.backpropagation()

    @staticmethod
    def shape_gradient(gradient, target_shape):
        """
        Reshape a backward gradient to match the original operand shape.

        Why is this function needed?
        - In forward pass, NumPy broadcasting can expand an operand.
        - In backward pass, the gradient arriving from the output may therefore
          have a larger shape than the original operand.
        - This method "undoes" that expansion by summing the broadcasted axes.

        Example:
        - Original operand shape: ()
        - Upstream gradient shape: (3,)
        - Result after shaping: () with value equal to the sum of 3 entries.
        """
        gradient = np.asarray(gradient, dtype=np.float64)


        while gradient.ndim > len(target_shape):
            gradient = gradient.sum(axis=0)

        for axis, size in enumerate(target_shape):
            if size == 1 and gradient.shape[axis] != 1:
                gradient = gradient.sum(axis=axis, keepdims=True)

        return gradient.reshape(target_shape)

    def __repr__(self):
        result = f"Value: {self.value}"
        if self.operands:
            result += f", Operands: {self.operands}"
        if self.operation is not None:
            result += f", Operation: {self.operation}"
        return result


class Parameter:
    def __init__(self, name, value, operation: callable = None, operands=None, deviation=0.0, constraints=None, dt:bool = False):
            self.name = name
            self.initial_value = value if isinstance(value, Element) else Element(value, label=name)
            self.value = self.initial_value
            self.operation = operation
            self.operands = operands or []
            self.deviation = deviation
            self.constraints = constraints
            self.dt = dt

    @property
    def stateful(self) -> bool:
        """A parameter that is its own operand reads its previous value to compute the next one.
        That is what carrying state means, and it is the whole definition — nothing declares it."""
        return self in self.operands

    def update(self, attach_graph=False, dt=1.0):
        if self.operation is None:
            if self.dt is True: 
                self.value = self.initial_value * dt
            return

        operand_values = [operand.value if hasattr(operand, "value") else operand for operand in self.operands]
        compute_value = self.operation(*operand_values)
        compute_value = compute_value if isinstance(compute_value, Element) else Element(compute_value, label=self.name)
        value = (compute_value) * dt if self.dt is True else (compute_value) 

        if self.constraints:
            value_copy = value.value
            if "min" in self.constraints:
                value_copy = np.maximum(value_copy, self.constraints["min"])
            if "max" in self.constraints:
                value_copy = np.minimum(value_copy, self.constraints["max"])
            if not np.array_equal(value_copy, value.value):
                value = Element(value_copy, label=self.name)

        if attach_graph:
            self.value = value
        else:
            self.value = Element(value.value, label=self.name)

    
    def reset(self, detach=True):
        if detach:
            self.value = Element(self.initial_value.value.copy(), label=self.name)
        else:
            self.value = self.initial_value


    def __repr__(self):
        return f"self.value.value"
        #return f"Name: {self.name}, Value: {self.value}"
    
    @property
    def gradient(self):
        return self.value.gradient

class Axis:
    def __init__(self, name, size=None, labels=None):
        if size is None and labels is None:
            raise ValueError(f"Axis '{name}' needs a size or its labels.")
        if labels is not None and size is not None and len(labels) != size:
            raise ValueError(f"Axis '{name}' declares size {size} but carries {len(labels)} labels.")
        self.name = name
        self.labels = list(labels) if labels is not None else None
        self.size = size if size is not None else len(labels)

        def __iter__(self):
            return self
        def __next__(self):
            self.idx += 1
            try:
                return self.data[self.idx-1]
            except IndexError:
                self.idx = 0
                raise StopIteration 

    def __repr__(self):
        return f"Axis({self.name}, size={self.size})"

class State:
    def __init__(self, parameters, axes:list=()):
        self.parameters = parameters if isinstance(parameters, list) else [parameters]
        self.axes = axes 
        self.shape = tuple(axis.size for axis in self.axes)
        self.dynamics = None

        for parameter in self.parameters:
            if parameter.operation and not parameter.stateful:
                continue
            seed = np.broadcast_to(np.asarray(parameter.initial_value.value, float), self.shape).copy()
            deviation = np.broadcast_to(np.asarray(parameter.deviation, float), self.shape)
            parameter.initial_value = Element(np.random.normal(seed, np.abs(seed) * deviation) if np.any(deviation) else seed, label=parameter.name)
            parameter.reset()

        self.parameters = self._topological_order(parameters)

        for parameter in self.parameters:
            if parameter.operation and not parameter.stateful:
                parameter.update()

    def _topological_order(self, parameters):
        ordered = []
        visited = set()

        def visit(parameter):
            if parameter not in visited:
                visited.add(parameter)
                if hasattr(parameter, "operands"):
                    for operand in parameter.operands:
                        if isinstance(operand, Parameter):
                            visit(operand)
                ordered.append(parameter)

        for parameter in parameters:
            visit(parameter)
        return ordered

    def reset(self, detach=True):
        for parameter in self.parameters:
            parameter.reset(detach=detach)
            if parameter.operation and not parameter.stateful:
                parameter.update()

    def step(self, attach_graph=False, dt=1.0):
        for parameter in self.parameters:
            parameter.update(attach_graph=attach_graph, dt=dt)

    def simulate(self, steps, dt=1.0, attach_graph=False, reset=True) -> dict:
        """The trajectory of every parameter from step 0 to `steps`.

        The state it ended in is `self.embedding`, read when a caller wants it — returning it here
        as well would make the return type depend on an argument for no gain."""
        if reset:
            self.reset(detach=not attach_graph)

        dynamics = {p.name: [display_value(p.value.value)] for p in self.parameters if "_coefficient_" not in p.name}

        for _ in range(steps):
            self.step(attach_graph=attach_graph, dt=dt)
            for parameter in self.parameters:
                if parameter.name in dynamics:
                    dynamics[parameter.name].append(display_value(parameter.value.value))

        self.dynamics = dynamics
        return dynamics

    def optimize(self, steps, target_parameter, tunable_parameters, mode, learning_rate=0.001, epochs=20, dt=1.0,
                 beta=0.9, beta_=0.999, epsilon=1e-8):

        for tunable_parameter in tunable_parameters:
            if tunable_parameter.operation is not None:
                raise ValueError(
                    f"Parameter '{tunable_parameter.name}' has an operation and cannot be optimized. "
                    f"Only constant parameters (no operation) are valid optimization targets."
                )

        direction = 1.0 if mode == "maximize" else -1.0

        mean     = [np.zeros_like(tp.initial_value.value) for tp in tunable_parameters]
        variance = [np.zeros_like(tp.initial_value.value) for tp in tunable_parameters]

        epoch_history = {target_parameter.name: []}
        for tunable_parameter in tunable_parameters:
            epoch_history[tunable_parameter.name] = []

        tunable_names = {p.name for p in tunable_parameters}

        for epoch in range(epochs):
            for parameter in self.parameters:
                parameter.reset(detach=parameter.name not in tunable_names)

            self.simulate(steps=steps, dt=dt, attach_graph=True, reset=False)

            epoch_history[target_parameter.name].append(display_value(target_parameter.value.value))
            for tunable_parameter in tunable_parameters:
                epoch_history[tunable_parameter.name].append(display_value(tunable_parameter.initial_value.value))

            target_parameter.value.backprop()

            t = epoch + 1
            for index, tunable_parameter in enumerate(tunable_parameters):
                optimized = tunable_parameter.initial_value
                grad = direction * optimized.gradient

                mean[index] = beta * mean[index] + (1 - beta) * grad
                variance[index] = beta_ * variance[index] + (1 - beta_) * grad ** 2

                mean_hat = mean[index] / (1 - beta ** t)
                variance_hat = variance[index] / (1 - beta_ ** t)

                optimized += learning_rate * mean_hat / (np.sqrt(variance_hat) + epsilon)
                optimized.gradient = np.zeros_like(optimized.gradient)

        return epoch_history

    @property 
    def embedding_init(self):
        return np.stack([np.broadcast_to(p.initial_value.value, self.shape) for p in self.parameters])
    
    @property
    def embedding(self):
        return np.stack([np.broadcast_to(p.value.value, self.shape) for p in self.parameters])
          


def display_value(value):
    if value is None:
        return 0.0
    array = np.asarray(value, dtype=np.float64)
    array = np.where(np.isfinite(array), array, 0.0)
    if array.size == 1:
        return float(array.reshape(-1)[0])
    return array.tolist()


class Model:
    def __init__(self):
        self.parameters = {} or dict()

    def parameter(self, name: str, value, operation: callable = None, operands=None, deviation=0.0, constraints=None, dt=False):
        parameter = Parameter(name, value, operation=operation, operands=operands, deviation=deviation, constraints=constraints, dt=dt)
        self.parameters[name] = parameter
        return parameter

    def build(self, axes=()):
        return State(list(self.parameters.values()), axes=axes)



if __name__ == "__main__":

    # height(cm),  maturity(1-10), age

   axis_people = Axis(name="People", size=10, labels=["A", "B", "C", "D", "E", "F", "G", "H", "I", "J"])

   height = Parameter(name="height", value=150)
   weight = Parameter(name="weight", value=150)

   state = State(
       parameters=[height, weight], 
       axes=[axis_people]
       )

   labels=["A", "B", "C", "D", "E", "F", "G", "H", "I", "J"]
   names = {label:label for label in labels}
   

   height.value.value = 120
   
   print(f"{state.embedding_init} \n \n ")
   print(state.embedding)
   print({key:value for key, value in names.items()})
