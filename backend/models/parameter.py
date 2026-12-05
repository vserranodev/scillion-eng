from sqlalchemy import Boolean, Column, Integer, String, DateTime, ForeignKey, Text, false
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import relationship
from backend.database import Base
from models.crud.operations_parsing.operations import referenced_names
from sqlalchemy.sql import func


class Parameter(Base):

    __tablename__ = "parameters"

    id          = Column(Integer, primary_key=True)
    state_id    = Column(Integer, ForeignKey("states.id", ondelete="CASCADE"), nullable=False)
    name        = Column(String(120), nullable=False)
    description = Column(Text, nullable=True)
    value       = Column(JSONB, nullable=False, server_default="0")
    deviation   = Column(JSONB, nullable=True)
    operation   = Column(String(500), nullable=True)
    # A bound is a property of the quantity, so it lives on it. It used to be one JSONB object on
    # the state keyed by parameter name — a dictionary pointing back at rows that were right there.
    constraints = Column(JSONB, nullable=True)          # {"min": …, "max": …}
    # Whether this value is PER UNIT OF TIME, and so scales with the run's resolution. Nothing
    # structural distinguishes it: a price (€/unit) and a flow (€/day) are both plain numbers, and
    # only their meaning tells them apart. False for the vast majority, which are levels.
    dt          = Column(Boolean, nullable=False, server_default=false())
    data_source = Column(JSONB, nullable=True)
    unit        = Column(String(20), nullable=True)   # display unit tag: currency | percent | bps | count | ratio
    created_at  = Column(DateTime(timezone=True), server_default=func.now())

    state              = relationship("State", back_populates="parameters")
    optimizations      = relationship("Optimization", back_populates="target_parameter")
    optimization_links = relationship("OptimizationParameter", back_populates="optimization_parameter")

    @property
    def stateful(self) -> bool:
        return True if bool(self.operation) and bool(referenced_names(self.operation, {self.name})) else False

