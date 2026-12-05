import hashlib
import json
import uuid
from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import StreamingResponse
from slowapi import Limiter
from slowapi.util import get_remote_address
from sqlalchemy import update, select
from sqlalchemy.ext.asyncio import AsyncSession
from services.agent.agent import run_agent, run_agent_stream
from models.crud.agent import get_memory_tool, get_chat, create_chat, list_chats, get_memory_by_chat_id
from models.agent import AgentMemory, Chat
from services.authentication.authentication import current_active_user
from backend.database import get_db
from models.user import User
from schemas.agent import AgentChatRequest, AgentChatResponse, ChatCreate, ChatRead, HermesDialogueRecord


async def _resolve_user(body: AgentChatRequest, db_session: AsyncSession, current_user: User) -> User:
    if not body.mcp_token:
        return current_user
    token_hash = hashlib.sha256(body.mcp_token.encode()).hexdigest()
    result = await db_session.execute(select(User).where(User.mcp_token_hash == token_hash, User.is_active == True))
    user = result.scalar_one_or_none()
    if user is None:
        raise HTTPException(status_code=401, detail="Invalid MCP token")
    return user

router = APIRouter(prefix="/agent", tags=["agent"])
_limiter = Limiter(key_func=get_remote_address)


@router.post("/chat", response_model=AgentChatResponse, operation_id="agentChat")
@_limiter.limit("30/minute")
async def agent_chat(
    request: Request,  # noqa: F841 — required by slowapi
    body: AgentChatRequest,
    db_session: AsyncSession = Depends(get_db),
    current_user: User = Depends(current_active_user),
):
    user = await _resolve_user(body, db_session, current_user)

    memory_record = await get_memory_tool(
        db_session=db_session,
        user_id=user.id,
        session_id=body.session_id,
        chat_id=body.chat_id,
        state_id=body.state_id,
    )

    response = await run_agent(
        db_session=db_session,
        user_id=user.id,
        state_id=body.state_id,
        session_id=body.session_id,
        message=body.message,
        memory=memory_record,
        confirm_action_ids=body.confirm_action_ids,
        cancel_pending=body.cancel_pending,
    )

    # Mirror messages into Chat.messages (the canonical store the UI reads on reload) — the same
    # thing the streaming endpoint does. Without this, a confirm turn's "applied changes" message
    # lives only in AgentMemory and vanishes from the chat when the user reopens it.
    if body.chat_id is not None:
        chat = await get_chat(db_session=db_session, chat_id=body.chat_id, user_id=user.id)
        if chat is not None:
            chat.messages = memory_record.messages

    await db_session.commit()
    response.chat_id = body.chat_id
    return response


@router.post("/chat/stream", operation_id="agentChatStream")
@_limiter.limit("20/minute")
async def agent_chat_stream(
    request: Request,  # noqa: F841 — required by slowapi
    body: AgentChatRequest,
    db_session: AsyncSession = Depends(get_db),
    current_user: User = Depends(current_active_user),
):
    chat_id = body.chat_id
    if chat_id is None:
        chat = await create_chat(
            db_session=db_session,
            user_id=current_user.id,
            name="New chat",
        )
        await db_session.flush()
        chat_id = chat.id
    else:
        chat = await get_chat(db_session=db_session, chat_id=chat_id, user_id=current_user.id)

    memory_record = await get_memory_tool(
        db_session=db_session,
        user_id=current_user.id,
        session_id=body.session_id,
        chat_id=chat_id,
        state_id=body.state_id,
    )
    memory_record.chat_id = chat_id

    async def generate():
        try:
            async for event in run_agent_stream(
                db_session=db_session,
                user_id=current_user.id,
                state_id=body.state_id,
                session_id=body.session_id,
                message=body.message,
                memory=memory_record,
                confirm_action_ids=body.confirm_action_ids,
                cancel_pending=body.cancel_pending,
            ):
                if event.get("type") == "done":
                    event["chat_id"] = chat_id
                    # Mirror messages to Chat.messages — canonical store going forward.
                    # AgentMemory.messages is kept in sync as a fallback.
                    if chat is not None:
                        chat.messages = memory_record.messages
                    # Commit before yielding the done event — the client closes the
                    # SSE connection immediately on receipt, which cancels the uvicorn
                    # task and prevents any commit that comes after the final yield.
                    await db_session.commit()
                yield f"data: {json.dumps(event)}\n\n"
        except GeneratorExit:
            await db_session.rollback()
        except Exception as exc:
            await db_session.rollback()
            yield f"data: {json.dumps({'type': 'error', 'message': str(exc)})}\n\n"

    return StreamingResponse(generate(), media_type="text/event-stream")


@router.post("/chats", response_model=ChatRead, operation_id="createAgentChat")
async def create_agent_chat(
    payload: ChatCreate,
    db_session: AsyncSession = Depends(get_db),
    current_user: User = Depends(current_active_user),
):
    chat = await create_chat(
        db_session=db_session,
        user_id=current_user.id,
        name=payload.name,
        description=payload.description,
        status=payload.status,
    )
    await db_session.commit()
    return ChatRead.model_validate(chat)


@router.get("/chats", response_model=list[ChatRead], operation_id="getAgentChats")
async def get_agent_chats(
    db_session: AsyncSession = Depends(get_db),
    current_user: User = Depends(current_active_user),
):
    chats = await list_chats(db_session=db_session, user_id=current_user.id)
    return [ChatRead.model_validate(chat) for chat in chats]


@router.get("/chats/{chat_id}", response_model=ChatRead, operation_id="getAgentChat")
async def get_agent_chat(
    chat_id: int,
    db_session: AsyncSession = Depends(get_db),
    current_user: User = Depends(current_active_user),
):
    chat = await get_chat(db_session=db_session, chat_id=chat_id, user_id=current_user.id)
    if not chat:
        raise HTTPException(status_code=404, detail="Chat not found")

    memory = await get_memory_by_chat_id(db_session=db_session, chat_id=chat_id, user_id=current_user.id)
    # Prefer Chat.messages (canonical); fall back to AgentMemory.messages
    if chat.messages:
        messages = chat.messages
    elif memory:
        messages = memory.messages
    else:
        messages = []
    return ChatRead.model_validate({**chat.__dict__, "messages": messages})


@router.patch("/chats/{chat_id}", response_model=ChatRead, operation_id="updateAgentChat")
async def update_agent_chat(
    chat_id: int,
    payload: ChatCreate,
    db_session: AsyncSession = Depends(get_db),
    current_user: User = Depends(current_active_user),
):
    chat = await get_chat(db_session=db_session, chat_id=chat_id, user_id=current_user.id)
    if not chat:
        raise HTTPException(status_code=404, detail="Chat not found")

    chat.name = payload.name
    chat.description = payload.description
    chat.status = payload.status
    await db_session.commit()
    await db_session.refresh(chat)
    return ChatRead.model_validate(chat)


@router.post("/chats/{chat_id}/duplicate", response_model=ChatRead, operation_id="duplicateAgentChat")
async def duplicate_agent_chat(
    chat_id: int,
    db_session: AsyncSession = Depends(get_db),
    current_user: User = Depends(current_active_user),
):
    src = await get_chat(db_session=db_session, chat_id=chat_id, user_id=current_user.id)
    if not src:
        raise HTTPException(status_code=404, detail="Chat not found")

    src_memory = await get_memory_by_chat_id(db_session=db_session, chat_id=chat_id, user_id=current_user.id)

    copy_name = f"{src.name} (copy)" if src.name else "Chat (copy)"
    new_chat = Chat(
        user_id=current_user.id,
        name=copy_name,
        description=src.description,
        status=src.status,
        messages=[],
        chat_metadata=dict(src.chat_metadata or {}),
    )
    db_session.add(new_chat)
    await db_session.flush()

    if src_memory:
        new_memory = AgentMemory(
            chat_id=new_chat.id,
            session_id=str(uuid.uuid4()),
            user_id=current_user.id,
            state_id=src_memory.state_id,
            messages=list(src_memory.messages or []),
            context=dict(src_memory.context or {}),
            global_context=dict(src_memory.global_context or {}),
            pending_actions=[],
            metadata_context=dict(src_memory.metadata_context or {}),
        )
        db_session.add(new_memory)

    await db_session.commit()
    await db_session.refresh(new_chat)

    messages = list(src_memory.messages or []) if src_memory else []
    return ChatRead.model_validate({**new_chat.__dict__, "messages": messages})


@router.patch("/chats/{chat_id}/last-message/hermes-dialogue", operation_id="saveHermesDialogue")
async def save_hermes_dialogue(
    chat_id: int,
    hermes_dialogue: HermesDialogueRecord,
    db_session: AsyncSession = Depends(get_db),
    current_user: User = Depends(current_active_user),
):
    chat = await get_chat(db_session=db_session, chat_id=chat_id, user_id=current_user.id)
    if not chat:
        raise HTTPException(status_code=404, detail="Chat not found")
    messages = list(chat.messages or [])
    for i in range(len(messages) - 1, -1, -1):
        if messages[i].get("role") == "assistant":
            messages[i] = {**messages[i], "hermes_dialogue": hermes_dialogue.model_dump()}
            break
    chat.messages = messages
    await db_session.commit()
    return {"ok": True}


@router.get("/hermes-result/{job_id}", operation_id="agentHermesResult")
async def get_hermes_result(
    job_id: str,
    current_user: User = Depends(current_active_user),
):
    from services.agent.agent import _hermes_results
    if job_id not in _hermes_results:
        return {"status": "not_found"}
    result = _hermes_results[job_id]
    if result is None:
        return {"status": "pending"}
    del _hermes_results[job_id]
    if isinstance(result, str) and result.startswith("__error__:"):
        return {"status": "error", "message": result[len("__error__:"):].strip()}
    return {"status": "ready", "result": result}


@router.delete("/chats/{chat_id}", operation_id="deleteAgentChat")
async def delete_agent_chat(
    chat_id: int,
    db_session: AsyncSession = Depends(get_db),
    current_user: User = Depends(current_active_user),
):
    chat = await get_chat(db_session=db_session, chat_id=chat_id, user_id=current_user.id)
    if not chat:
        raise HTTPException(status_code=404, detail="Chat not found")

    await db_session.execute(
        update(AgentMemory).where(AgentMemory.chat_id == chat_id).values(chat_id=None)
    )
    await db_session.delete(chat)
    await db_session.commit()
    return {"message": "Chat deleted"}