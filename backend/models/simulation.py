from sqlalchemy import Column, DateTime, Float, ForeignKey, Integer, JSON, String, Text
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import relationship
from sqlalchemy.sql import func
from backend.database import Base


class BulkSimulation(Base):
    __tablename__ = "bulk_simulations"

    id = Column(Integer, primary_key=True)
    steps = Column(Integer, nullable=False, default=10)
    dt = Column(Float, nullable=False, default=1.0)
    created_at = Column(DateTime(timezone=True), server_default=func.now())

    simulations = relationship("Simulation", back_populates="bulk_simulation")


class Simulation(Base):
    __tablename__ = "simulations"

    id = Column(Integer, primary_key=True)
    state_id = Column(Integer, ForeignKey("states.id"), nullable=False)
    bulk_simulation_id = Column(Integer, ForeignKey("bulk_simulations.id", ondelete="SET NULL"), nullable=True)
    name = Column(String, nullable=True)
    steps = Column(Integer, nullable=False, default=10)
    dt = Column(Float, nullable=False, default=1.0)
    status = Column(String(50), nullable=False, default="pending")
    results = Column(JSON, nullable=True)
    time_config = Column(JSON, nullable=True)
    created_at = Column(DateTime(timezone=True), server_default=func.now())
    finished_at = Column(DateTime(timezone=True), nullable=True)

    state = relationship("State", back_populates="simulations")
    bulk_simulation = relationship("BulkSimulation", back_populates="simulations")
    optimizations = relationship("Optimization", back_populates="simulation", passive_deletes=True)
    actions = relationship("OperationAction", back_populates="operation", cascade="all, delete-orphan")


class Optimization(Base):
    __tablename__ = "optimizations"

    id = Column(Integer, primary_key=True)
    state_id = Column(Integer, ForeignKey("states.id"), nullable=False)
    target_parameter_id = Column(Integer, ForeignKey("parameters.id"), nullable=True)
    simulation_id = Column(Integer, ForeignKey("simulations.id", ondelete="SET NULL"), nullable=True)
    steps = Column(Integer, nullable=False, default=10)
    dt = Column(Float, nullable=False, default=1.0)
    mode = Column(String(20), nullable=False)
    learning_rate = Column(Float, nullable=False, default=0.01)
    epochs = Column(Integer, nullable=False, default=20)
    status = Column(String(50), nullable=False, default="pending")
    optimized_values = Column(JSON, nullable=True)
    created_at = Column(DateTime(timezone=True), server_default=func.now())
    finished_at = Column(DateTime(timezone=True), nullable=True)

    state = relationship("State", back_populates="optimizations")
    target_parameter = relationship("Parameter", back_populates="optimizations")
    simulation = relationship("Simulation", back_populates="optimizations")
    optimization_parameters = relationship("OptimizationParameter", back_populates="optimization", cascade="all, delete-orphan")


class OptimizationParameter(Base):

    __tablename__ = "optimized_parameters"

    id = Column(Integer, primary_key=True)
    optimization_id = Column(Integer, ForeignKey("optimizations.id"), nullable=False)
    optimization_parameter_id = Column(Integer, ForeignKey("parameters.id"), nullable=False)

    optimization = relationship("Optimization", back_populates="optimization_parameters")
    optimization_parameter = relationship("Parameter", back_populates="optimization_links")


class OperationAction(Base):
    __tablename__ = "operation_actions"

    id              = Column(Integer, primary_key=True)
    operation_id    = Column(Integer, ForeignKey("simulations.id", ondelete="CASCADE"), nullable=False)
    name            = Column(String(120), nullable=False)
    description     = Column(Text, nullable=True)
    config            = Column(JSONB, nullable=False)   # ActionConfig — credentials Fernet-encrypted
    status            = Column(String(30), nullable=False, default="ready")
    trigger_condition = Column(JSONB, nullable=True)    # {"parameter": "cash", "operator": "<", "value": 50000}
    trigger_snapshot  = Column(JSONB, nullable=True)    # parameter values captured at trigger time for {{param}} substitution
    trigger_note      = Column(Text, nullable=True)
    executed_at     = Column(DateTime(timezone=True), nullable=True)
    response_status = Column(Integer, nullable=True)
    response_body   = Column(JSONB, nullable=True)
    created_at      = Column(DateTime(timezone=True), server_default=func.now())

    operation = relationship("Simulation", back_populates="actions")
