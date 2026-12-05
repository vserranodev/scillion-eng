
import os
import math
import random
import numpy as np

random.seed(42)

# ── Dataset ───────────────────────────────────────────────────────────────────

if not os.path.exists('input.txt'):
    import urllib.request
    urllib.request.urlretrieve(
        'https://raw.githubusercontent.com/karpathy/makemore/988aa59/names.txt',
        'input.txt'
    )

documents = [line.strip() for line in open('input.txt') if line.strip()]
random.shuffle(documents)
print(f"number of documents: {len(documents)}")

unique_characters = sorted(set(''.join(documents)))
BOS               = len(unique_characters)
vocabulary_size   = len(unique_characters) + 1
print(f"vocabulary size: {vocabulary_size}")


# ── Autograd engine ───────────────────────────────────────────────────────────

def _accumulate_gradient(gradient, target_shape):
    """Reverse NumPy broadcasting: collapse extra dimensions back to the operand shape."""
    gradient = np.asarray(gradient, dtype=np.float64)
    while gradient.ndim > len(target_shape):
        gradient = gradient.sum(axis=0)
    for axis, size in enumerate(target_shape):
        if size == 1 and gradient.shape[axis] != 1:
            gradient = gradient.sum(axis=axis, keepdims=True)
    return gradient.reshape(target_shape)


class Element:
    def __init__(self, value, operands=(), operation=None, label=""):
        self.value          = np.asarray(value, dtype=np.float64)
        self.gradient       = np.zeros_like(self.value)
        self.operands       = tuple(operands)
        self.operation      = operation
        self.backpropagation = lambda: None
        self.label          = label

    # ── Arithmetic ────────────────────────────────────────────────────────────

    def __add__(self, other):
        other  = other if isinstance(other, Element) else Element(other)
        output = Element(self.value + other.value, (self, other), "+")
        def backward():
            self.gradient  += _accumulate_gradient(output.gradient, self.value.shape)
            other.gradient += _accumulate_gradient(output.gradient, other.value.shape)
        output.backpropagation = backward
        return output

    def __radd__(self, other): return self + other

    def __mul__(self, other):
        other  = other if isinstance(other, Element) else Element(other)
        output = Element(self.value * other.value, (self, other), "*")
        def backward():
            self.gradient  += _accumulate_gradient(other.value * output.gradient, self.value.shape)
            other.gradient += _accumulate_gradient(self.value  * output.gradient, other.value.shape)
        output.backpropagation = backward
        return output

    def __rmul__(self, other): return self * other

    def __sub__(self, other):
        other  = other if isinstance(other, Element) else Element(other)
        output = Element(self.value - other.value, (self, other), "-")
        def backward():
            self.gradient  += _accumulate_gradient(output.gradient,  self.value.shape)
            other.gradient += _accumulate_gradient(-output.gradient, other.value.shape)
        output.backpropagation = backward
        return output

    def __rsub__(self, other): return Element(other) - self

    def __neg__(self):
        output = Element(-self.value, (self,), "neg")
        def backward():
            self.gradient += _accumulate_gradient(-output.gradient, self.value.shape)
        output.backpropagation = backward
        return output

    def __truediv__(self, other):
        other  = other if isinstance(other, Element) else Element(other)
        output = Element(self.value / other.value, (self, other), "/")
        def backward():
            self.gradient  += _accumulate_gradient(output.gradient / other.value, self.value.shape)
            other.gradient += _accumulate_gradient(-self.value / other.value ** 2 * output.gradient, other.value.shape)
        output.backpropagation = backward
        return output

    def __rtruediv__(self, other): return Element(other) / self

    def __pow__(self, other):
        other  = other if isinstance(other, Element) else Element(other)
        output = Element(self.value ** other.value, (self, other), "**")
        def backward():
            self.gradient += _accumulate_gradient(
                other.value * self.value ** (other.value - 1) * output.gradient,
                self.value.shape
            )
        output.backpropagation = backward
        return output

    def __rpow__(self, other): return Element(other) ** self

    # ── Activations ───────────────────────────────────────────────────────────

    def relu(self):
        output = Element(np.maximum(0, self.value), (self,), "relu")
        def backward():
            self.gradient += _accumulate_gradient(
                (self.value > 0).astype(np.float64) * output.gradient, self.value.shape
            )
        output.backpropagation = backward
        return output

    def exp(self):
        exponential = np.exp(self.value)
        output      = Element(exponential, (self,), "exp")
        def backward():
            self.gradient += _accumulate_gradient(exponential * output.gradient, self.value.shape)
        output.backpropagation = backward
        return output

    def log(self):
        output = Element(np.log(np.maximum(self.value, 1e-15)), (self,), "log")
        def backward():
            self.gradient += _accumulate_gradient(
                (1.0 / np.maximum(self.value, 1e-15)) * output.gradient, self.value.shape
            )
        output.backpropagation = backward
        return output

    def tanh(self):
        tanh_value = np.tanh(self.value)
        output     = Element(tanh_value, (self,), "tanh")
        def backward():
            self.gradient += _accumulate_gradient((1 - tanh_value ** 2) * output.gradient, self.value.shape)
        output.backpropagation = backward
        return output

    # ── Differentiable comparisons ────────────────────────────────────────────

    def __gt__(self, other):
        other = other if isinstance(other, Element) else Element(other)
        return Element((self.value > other.value).astype(np.float64), (self, other), ">")

    def __lt__(self, other):
        other = other if isinstance(other, Element) else Element(other)
        return Element((self.value < other.value).astype(np.float64), (self, other), "<")

    def __ge__(self, other):
        other = other if isinstance(other, Element) else Element(other)
        return Element((self.value >= other.value).astype(np.float64), (self, other), ">=")

    def __le__(self, other):
        other = other if isinstance(other, Element) else Element(other)
        return Element((self.value <= other.value).astype(np.float64), (self, other), "<=")

    def __eq__(self, other):
        other = other if isinstance(other, Element) else Element(other)
        return Element((self.value == other.value).astype(np.float64), (self, other), "==")

    def __bool__(self):
        raise ValueError(
            "The truth value of an Element is ambiguous. "
            "Use `.value.all()` for Python logic, "
            "or use directly in equations for differentiable logic."
        )

    # ── Backward pass ─────────────────────────────────────────────────────────

    def backprop(self):
        graph   = []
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
            node.gradient = np.zeros_like(node.value)
        self.gradient = np.ones_like(self.value)
        for node in reversed(graph):
            node.backpropagation()

    def __repr__(self):
        return f"Element(value={self.value}, gradient={self.gradient}, operation={self.operation!r})"


# ── Hyperparameters ───────────────────────────────────────────────────────────

number_of_layers    = 1
embedding_dimension = 16
context_length      = 16
number_of_heads     = 4
head_dimension      = embedding_dimension // number_of_heads


# ── Parameter initialisation ──────────────────────────────────────────────────

def random_matrix(output_size, input_size, standard_deviation=0.08):
    return [
        [Element(random.gauss(0, standard_deviation)) for _ in range(input_size)]
        for _ in range(output_size)
    ]

model_weights = {
    'token_embedding_weights':    random_matrix(vocabulary_size, embedding_dimension),
    'position_embedding_weights': random_matrix(context_length,  embedding_dimension),
    'language_model_head':        random_matrix(vocabulary_size, embedding_dimension),
}
for layer_index in range(number_of_layers):
    model_weights[f'layer{layer_index}.attention_query_weights']  = random_matrix(embedding_dimension,     embedding_dimension)
    model_weights[f'layer{layer_index}.attention_key_weights']    = random_matrix(embedding_dimension,     embedding_dimension)
    model_weights[f'layer{layer_index}.attention_value_weights']  = random_matrix(embedding_dimension,     embedding_dimension)
    model_weights[f'layer{layer_index}.attention_output_weights'] = random_matrix(embedding_dimension,     embedding_dimension)
    model_weights[f'layer{layer_index}.mlp_first_layer_weights']  = random_matrix(4 * embedding_dimension, embedding_dimension)
    model_weights[f'layer{layer_index}.mlp_second_layer_weights'] = random_matrix(embedding_dimension,     4 * embedding_dimension)

all_parameters = [parameter for matrix in model_weights.values() for row in matrix for parameter in row]
print(f"number of parameters: {len(all_parameters)}")


# ── Architecture ──────────────────────────────────────────────────────────────

def linear_layer(input_vector, weight_matrix):
    return [
        sum(weight * activation for weight, activation in zip(row, input_vector))
        for row in weight_matrix
    ]

def softmax(logits):
    max_logit    = max(logit.value.item() for logit in logits)
    exponentials = [(logit - max_logit).exp() for logit in logits]
    total        = sum(exponentials)
    return [exponential / total for exponential in exponentials]

def rmsnorm(input_vector):
    mean_square = sum(element * element for element in input_vector) / len(input_vector)
    scale       = (mean_square + 1e-5) ** -0.5
    return [element * scale for element in input_vector]

def transformer(token_index, position_index, cached_keys, cached_values):
    token_embedding    = model_weights['token_embedding_weights'][token_index]
    position_embedding = model_weights['position_embedding_weights'][position_index]
    hidden_state       = [token + position for token, position in zip(token_embedding, position_embedding)]
    hidden_state       = rmsnorm(hidden_state)

    for layer_index in range(number_of_layers):
        # Multi-head self-attention
        residual     = hidden_state
        hidden_state = rmsnorm(hidden_state)
        query        = linear_layer(hidden_state, model_weights[f'layer{layer_index}.attention_query_weights'])
        key          = linear_layer(hidden_state, model_weights[f'layer{layer_index}.attention_key_weights'])
        value        = linear_layer(hidden_state, model_weights[f'layer{layer_index}.attention_value_weights'])
        cached_keys[layer_index].append(key)
        cached_values[layer_index].append(value)

        attention_output = []
        for head_index in range(number_of_heads):
            head_start  = head_index * head_dimension
            query_head  = query[head_start : head_start + head_dimension]
            key_heads   = [cached_key[head_start   : head_start + head_dimension] for cached_key   in cached_keys[layer_index]]
            value_heads = [cached_value[head_start : head_start + head_dimension] for cached_value in cached_values[layer_index]]

            attention_logits  = [
                sum(query_head[dim] * key_heads[step][dim] for dim in range(head_dimension)) / head_dimension ** 0.5
                for step in range(len(key_heads))
            ]
            attention_weights = softmax(attention_logits)
            head_output       = [
                sum(attention_weights[step] * value_heads[step][dim] for step in range(len(value_heads)))
                for dim in range(head_dimension)
            ]
            attention_output.extend(head_output)

        hidden_state = linear_layer(attention_output, model_weights[f'layer{layer_index}.attention_output_weights'])
        hidden_state = [activation + skip for activation, skip in zip(hidden_state, residual)]

        # MLP block
        residual     = hidden_state
        hidden_state = rmsnorm(hidden_state)
        hidden_state = linear_layer(hidden_state, model_weights[f'layer{layer_index}.mlp_first_layer_weights'])
        hidden_state = [activation.relu() for activation in hidden_state]
        hidden_state = linear_layer(hidden_state, model_weights[f'layer{layer_index}.mlp_second_layer_weights'])
        hidden_state = [activation + skip for activation, skip in zip(hidden_state, residual)]

    return linear_layer(hidden_state, model_weights['language_model_head'])


# ── Training ──────────────────────────────────────────────────────────────────

learning_rate  = 0.01
adam_beta1     = 0.85
adam_beta2     = 0.99
adam_epsilon   = 1e-8
first_moment   = [0.0] * len(all_parameters)
second_moment  = [0.0] * len(all_parameters)
training_steps = 1000

for step in range(training_steps):
    document        = documents[step % len(documents)]
    tokens          = [BOS] + [unique_characters.index(character) for character in document] + [BOS]
    sequence_length = min(context_length, len(tokens) - 1)

    cached_keys   = [[] for _ in range(number_of_layers)]
    cached_values = [[] for _ in range(number_of_layers)]
    token_losses  = []

    for position_index in range(sequence_length):
        token_index   = tokens[position_index]
        target_index  = tokens[position_index + 1]
        logits        = transformer(token_index, position_index, cached_keys, cached_values)
        probabilities = softmax(logits)
        token_loss    = -probabilities[target_index].log()
        token_losses.append(token_loss)

    loss = (1 / sequence_length) * sum(token_losses)
    loss.backprop()

    learning_rate_at_step = learning_rate * (1 - step / training_steps)
    for parameter_index, parameter in enumerate(all_parameters):
        first_moment[parameter_index]  = adam_beta1 * first_moment[parameter_index]  + (1 - adam_beta1) * parameter.gradient
        second_moment[parameter_index] = adam_beta2 * second_moment[parameter_index] + (1 - adam_beta2) * parameter.gradient ** 2

        first_moment_corrected  = first_moment[parameter_index]  / (1 - adam_beta1 ** (step + 1))
        second_moment_corrected = second_moment[parameter_index] / (1 - adam_beta2 ** (step + 1))

        parameter.value    -= learning_rate_at_step * first_moment_corrected / (second_moment_corrected ** 0.5 + adam_epsilon)
        parameter.gradient  = np.zeros_like(parameter.value)

    print(f"step {step + 1:4d} / {training_steps:4d} | loss {loss.value.item():.4f}", end='\r')


# ── Inference ─────────────────────────────────────────────────────────────────

temperature = 0.5
print("\n--- inference (generated names) ---")
for sample_index in range(20):
    cached_keys   = [[] for _ in range(number_of_layers)]
    cached_values = [[] for _ in range(number_of_layers)]
    token_index   = BOS
    generated     = []

    for position_index in range(context_length):
        logits        = transformer(token_index, position_index, cached_keys, cached_values)
        probabilities = softmax([logit / temperature for logit in logits])
        token_index   = random.choices(
            range(vocabulary_size),
            weights=[probability.value.item() for probability in probabilities]
        )[0]
        if token_index == BOS:
            break
        generated.append(unique_characters[token_index])

    print(f"sample {sample_index + 1:2d}: {''.join(generated)}")
