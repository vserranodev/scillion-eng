from sqlalchemy import Column, Integer, String, DateTime, ForeignKey, Text
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import relationship
from backend.database import Base
from sqlalchemy.sql import func

class State(Base):

    __tablename__ = "states"

    id = Column(Integer, primary_key=True)
    user_id = Column(Integer, ForeignKey("users.id"), nullable=False)
    name = Column(String(120), nullable=False)
    description = Column(Text, nullable=True)
    axes = Column(JSONB, nullable=False, server_default="[]")
    created_at = Column(DateTime(timezone=True), server_default=func.now())
    last_opened_at = Column(DateTime(timezone=True), nullable=True)

    user = relationship("User", back_populates="states")
    parameters  = relationship("Parameter", back_populates="state", cascade="all, delete-orphan")
    simulations = relationship("Simulation", back_populates="state", cascade="all, delete-orphan")
    optimizations     = relationship("Optimization", back_populates="state", cascade="all, delete-orphan")
    predictive_models = relationship("PredictiveModel", back_populates="state", cascade="all, delete-orphan")
    calibrations      = relationship("Calibration", back_populates="state", cascade="all, delete-orphan")
    source_files      = relationship("SourceFile", back_populates="state", cascade="all, delete-orphan")

    def __repr__(self):
        return f"<State(id={self.id}, name='{self.name}', description='{self.description}', created_at='{self.created_at}')>"
    
