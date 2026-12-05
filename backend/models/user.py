from sqlalchemy import Column, String, DateTime, Integer, Boolean
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.sql import func
from sqlalchemy.orm import relationship
from fastapi_users.db import SQLAlchemyBaseUserTable
from backend.database import Base

class User(SQLAlchemyBaseUserTable[int], Base):
    __tablename__ = "users"

    id = Column(Integer, primary_key=True)
    name = Column(String(255), nullable=True)
    account_type = Column(Boolean, nullable=False, default=False)  
    organization = Column(String(255), nullable=True)
    settings = Column(JSONB, nullable=True, server_default='{}')
    created_at = Column(DateTime(timezone=True), server_default=func.now())
    mcp_token = Column(String(512), nullable=True)           # Fernet-encrypted plaintext
    mcp_token_hash = Column(String(64), unique=True, nullable=True, index=True)  # SHA-256 for lookup

    states = relationship("State", back_populates="user", cascade="all, delete-orphan")