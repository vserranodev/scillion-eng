from sqlalchemy import Column, DateTime, Float, ForeignKey, Integer, JSON
from sqlalchemy.orm import relationship
from sqlalchemy.sql import func
from backend.database import Base


class Calibration(Base):
    __tablename__ = "calibrations"

    id = Column(Integer, primary_key=True)
    state_id = Column(Integer, ForeignKey("states.id", ondelete="CASCADE"), nullable=False)
    simulation_id = Column(Integer, ForeignKey("simulations.id", ondelete="SET NULL"), nullable=True)
    overall_drift_pct = Column(Float, nullable=False)
    # Attribute renamed to the domain noun; the column keeps its original name so the table is
    # untouched.
    parameter_drifts = Column("variable_drifts", JSON, nullable=True)
    suggestions = Column(JSON, nullable=True)
    applied_updates = Column(JSON, nullable=True)  # populated when apply_calibration is called
    created_at = Column(DateTime(timezone=True), server_default=func.now())

    state = relationship("State", back_populates="calibrations")
