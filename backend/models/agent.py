from sqlalchemy import Column, Integer, String, ForeignKey, DateTime
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.sql import func
import pgvector
from pgvector.sqlalchemy import Vector
from backend.database import Base


class Chat(Base):
    __tablename__ = "chats"

    id = Column(Integer, primary_key=True)
    user_id = Column(Integer, ForeignKey("users.id"), index=True, nullable=False)
    name = Column(String, nullable=False, server_default="Untitled chat")
    description = Column(String, nullable=True)
    status = Column(String, nullable=False, server_default="active")
    messages = Column(JSONB, server_default='[]')
    chat_metadata = Column(JSONB, server_default='{}')
    created_at = Column(DateTime, server_default=func.now())
    updated_at = Column(DateTime, server_default=func.now(), onupdate=func.now())


class AgentMemory(Base):
    __tablename__ = "agent_memory"

    id = Column(Integer, primary_key=True)
    chat_id = Column(Integer, ForeignKey("chats.id"), index=True, nullable=True)
    session_id = Column(String, index=True, nullable=False)
    user_id = Column(Integer, ForeignKey("users.id"), index=True)
    state_id = Column(Integer, ForeignKey("states.id", ondelete="CASCADE"), index=True, nullable=True)

    messages = Column(JSONB, server_default='[]')
    context = Column(JSONB, server_default='{}')
    global_context = Column(JSONB, server_default='{}')

    pending_actions = Column(JSONB, server_default='[]')
    metadata_context = Column(JSONB, server_default='{}')

    vectorized_messages = Column(Vector(1536), nullable=True)
    vectorized_logic = Column(Vector(1536), nullable=True)
    vectorized_context = Column(Vector(1536), nullable=True)

    updated_at = Column(DateTime, server_default=func.now(), onupdate=func.now())