"""Ops Copilot endpoint (tool-calling agent)."""

from __future__ import annotations

from fastapi import APIRouter, Depends
from pydantic import BaseModel, Field

from app.security.auth import Principal, require
from app.workflows import copilot

router = APIRouter(prefix="/api/copilot", tags=["copilot"])


class Turn(BaseModel):
    role: str = Field(pattern="^(user|assistant)$")
    content: str = Field(max_length=4000)


class CopilotIn(BaseModel):
    question: str = Field(min_length=2, max_length=1000)
    history: list[Turn] = Field(default=[], max_length=40)


@router.post("")
def ask(body: CopilotIn, user: Principal = Depends(require("assistant:ask"))):
    return copilot.ask(body.question, [t.model_dump() for t in body.history], user.email, user.role)
