# Scillion

Scillion is a tool for modeling how a system changes over time — a business, a supply chain, a
portfolio — and then asking it the question that actually matters: **what should I change?**

You describe your system as a set of named quantities and the equations that relate them. Scillion
runs that forward in time, and then runs it *backwards* to work out how much each input mattered
to the outcome. 

So instead of "here's a forecast", you get "churn is hurting you three times more than price right
now, and marketing spend has stopped paying for itself after month four".

## The core components

There are only four, and they stack on top of each other.

### `Parameter` — a quantity in your model

Everything in a model is a parameter. Price, headcount, cash, churn rate, revenue, the number of
pallets in a warehouse — all the same kind of object. There's one building block, not a taxonomy
of them.

A parameter is a **name**, a **value**, and optionally a **formula** saying how to work that value
out from other parameters.

```python
price     = Parameter("price", 50)
revenue   = Parameter("revenue", 0, operation=..., operands=[customers, price])
customers = Parameter("customers", 100, operation=..., operands=[customers, acquisition, churn])
```

The only practical difference between them is whether you set the number or the model does.
`price` has no formula, so it holds whatever you give it — it's an input, a dial you can turn, and
it's what the optimizer is allowed to move. `revenue` has one, so it recomputes itself from
`customers` and `price` every step and you never set it by hand.

A formula is written as plain arithmetic over other parameters' names: `customers * price`,
`marketing_spend * conversion_rate - fixed_costs`. The names are resolved against the model when
you save it, so a typo is caught immediately rather than at run time.

Alongside that, a parameter carries a few things that describe the quantity rather than compute it:

- **`unit`** — what the number means (currency, percent, count, …), used for display.
- **`constraints`** — a floor and a ceiling, clamped after every update. Inventory can't go
  negative; a conversion rate can't exceed 1.
- **`dt`** — whether the value is *per unit of time*, and so should scale with how finely you run
  the simulation. A flow of €/day does; a price of €/unit doesn't. Nothing structural tells them
  apart, only meaning, so you say which.
- **`deviation`** — a spread. Give it one and the initial value is drawn randomly around itself at
  the start of each run, which is how you get a distribution of outcomes instead of one line.
- **`data_source`** — where the number comes from, if not from you. An HTTP endpoint or a cell in
  an uploaded spreadsheet, fetched fresh before each run.

One last thing about formulas. A parameter's formula is allowed to mention the parameter itself:

```
customers = customers + acquisition - churn
```

Read plainly, that says the next value of `customers` is its current value plus what it gained and
minus what it lost — so it accumulates, and the model has to remember where it was. That's a
quantity carrying state, and it's just what this formula says; nothing declares it or has to.
Scillion reads it straight off the operands (`stateful = self in self.operands`), and a parameter
that does this is no different in kind from one that doesn't — same object, same loop, just a
formula that happens to point at itself.

### `Axis` — running many versions at once

Say you want the same model for four regions and three sales channels. You add two axes, and every
parameter in the model quietly becomes 12 numbers instead of one, each evolving on its own under
the same equations.

Axes multiply, and values nest one level per axis. You address a single component by its
**coordinate** — one index per axis. If you give a parameter a single number, it's spread across
every component, so you only ever write down the values that actually differ from the rest.

### `State` — the thing that runs

Hand it your parameters and your axes and it sorts out the rest: broadcasts initial values to the
right shape, figures out what depends on what so things get computed in a workable order, and runs
the step loop.

`simulate(steps, dt)` gives you the full trajectory of every parameter. Each step, every parameter
recomputes from its formula; the ones that reference themselves read the value they had a moment
ago.

### `Element` — the math underneath

An `Element` is a number that remembers how it was made. When you multiply two of them, you don't
just get a product — you get a product that holds onto references to both of its parents and knows
the derivative rule for multiplication.

Do that a few thousand times over a simulation and you've built a graph connecting your final cash
number back to every input that touched it. Call `backprop()` on the output and the influence flows
backwards through that graph, leaving `∂output/∂input` sitting on every single input.

The sensitivity analysis, the optimizer, the influence graph, the
calibration — all of them are just different ways of reading those derivatives.

## What you can do with it

- **Simulate** — run forward and see every quantity's trajectory. Runs are queued to a background
  worker, so you can fire off many and watch them land.
- **See the structure** — one object (`services/graph.py`) holds everything about how the model
  hangs together: how much each parameter moves each other one, how that influence shifts as the
  run progresses, which levers overlap with which, where the curvature is. Rendered as a 3D view
  with time on one axis, influence on another, value on the third.
- **Optimize** — point it at a target and a few constants and it climbs towards the best values.
- **Calibrate** — point it at data you've actually observed and it fits the model to it.
- **Connect real data** — wire a parameter to an HTTP endpoint or a spreadsheet and it pulls the
  current value before each run.
- **Let it act** — a run can propose a side effect (an HTTP call to another system) which waits for
  your approval before it fires.
- **Start from a blueprint** — ready-made models in `backend/blueprints/`, loadable in a click.
- **Ask it things** — a Claude agent that reads your model, runs simulations, creates parameters
  and draws charts in the conversation. Also available as an MCP server.
- **Train a surrogate** — the playground fits a small neural net to your simulation output, for
  instant what-ifs without re-running the engine.



## Additional info

**Formulas use names.** You write `population * birth_rate - deaths`, not positional slots. The
operands aren't stored anywhere — they're worked out at runtime by parsing the string and matching
names against the model's parameters. The whole dependency graph is recoverable from the formulas
alone.
