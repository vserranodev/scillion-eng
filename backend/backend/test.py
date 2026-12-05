from engine import *

model = Model()
a = model.parameter("a", 1)
b = model.parameter("b", 2)
c = model.parameter("c", 0.0, operation=lambda x, y: x + y, operands=[a, b])
d = model.parameter("d", 0.0, operation=lambda x: x * 3,     operands=[c])
state = model.build()


if __name__ == "__main__":
    for parameter in state.parameters:
        print(f"{parameter.name}: {parameter.value}")
