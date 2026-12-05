from sqlalchemy import Column, DateTime, Float, ForeignKey, Integer, JSON, String
from sqlalchemy.orm import relationship
from sqlalchemy.sql import func
from backend.database import Base


class PredictiveModel(Base):

    __tablename__ = "predictive_models"

    id           = Column(Integer, primary_key=True)
    state_id     = Column(Integer, ForeignKey("states.id"), nullable=False)

    # Neural network weights (base64-encoded state_dict)
    model_weights = Column(String, nullable=False)

    # Analytical structural matrix (JSON list of lists)
    dynamics_jacobian_matrix = Column(JSON, nullable=False)   # [[float]] n_vars × n_vars  Jacobian J

    # Scaling parameters — captured at training time, required for consistent inference
    x_min   = Column(JSON, nullable=False)   # [float] n_vars  z-score mean
    x_range = Column(JSON, nullable=False)   # [float] n_vars  z-score std

    # Bounds applied during the training simulation run — replayed at inference
    # [[min|None, max|None]] in parameter_names order; None means unbounded. Attribute renamed to
    # the domain noun; the column keeps its original name so the table is untouched.
    parameter_bounds = Column("variable_bounds", JSON, nullable=True)

    # Simulation runs used for training — null for legacy single-sim models
    simulation_ids  = Column(JSON, nullable=True)   # list[int]

    # Metadata
    name             = Column(String, nullable=False)
    parameter_names  = Column("variable_names", JSON, nullable=False)   # [str]
    n_vars           = Column(Integer, nullable=False)
    steps_trained_on = Column(Integer, nullable=False)
    epochs           = Column(Integer, nullable=False)
    lr               = Column(Float, nullable=False)
    final_loss       = Column(Float, nullable=False)
    trained_at       = Column(DateTime(timezone=True), server_default=func.now())

    state = relationship("State", back_populates="predictive_models")

    def __repr__(self):
        return (
            f"<PredictiveModel(id={self.id}, state_id={self.state_id}, "
            f"n_vars={self.n_vars}, final_loss={self.final_loss:.6f})>"
        )
