cmake_minimum_required(VERSION 3.20)
project(prometheus_world_model CXX)

set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)

# The world-model layer — the C++ translation of m.py. No external dependencies: the linear algebra
# and the second-order automatic differentiation it needs are both in-tree.
add_library(prometheus_world_model
  linalg.cpp
  engine.cpp
  m.cpp
)

target_include_directories(prometheus_world_model PUBLIC ${CMAKE_CURRENT_SOURCE_DIR})

target_compile_options(prometheus_world_model PRIVATE
  -Wall -Wextra -Wpedantic
  $<$<CONFIG:Release>:-O2>
)
