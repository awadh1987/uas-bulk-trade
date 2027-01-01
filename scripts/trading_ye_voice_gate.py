from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any, Callable, Dict, Optional
import shutil
import subprocess
import threading
import time


@dataclass
class PendingActionProposal:
    action_id: str
    title_ar: str
    title_en: str
    summary_ar: str
    summary_en: str
    on_approve: Callable[[], Any]
    on_reject: Optional[Callable[[], Any]] = None
    target: str = "trading-ye"
    impact: str = ""
    risk_level: str = "medium"
    owner_session_hash: Optional[str] = None
    owner_operator_id: Optional[str] = None
    created_at: float = field(default_factory=time.time)
    metadata: Dict[str, Any] = field(default_factory=dict)


class TradingYeVoiceCommandGate:
    """Voice + spoken narration + explicit approval gate for Trading-YE."""

    def __init__(
        self,
        locale: str = "ar",
        muted: bool = False,
        stt_fn: Optional[Callable[[str], str]] = None,
        tts_fn: Optional[Callable[[str, str], None]] = None,
        command_handler: Optional[Callable[[str, str], Any]] = None,
    ) -> None:
        self.locale = "en" if locale.lower().startswith("en") else "ar"
        self.muted = muted
        self._stt_fn = stt_fn
        self._tts_fn = tts_fn
        self._command_handler = command_handler
        self._proposal_lock = threading.Lock()
        self._pending_proposals: Dict[str, PendingActionProposal] = {}
        self.pending_proposal: Optional[PendingActionProposal] = None
        self.last_reasoning: str = ""
        self.last_status: str = ""

    def set_locale(self, locale: str) -> None:
        self.locale = "en" if locale.lower().startswith("en") else "ar"

    def speak(self, text: str, locale: Optional[str] = None) -> None:
        lang = "en" if (locale or self.locale).lower().startswith("en") else "ar"
        cleaned = (text or "").strip()
        if not cleaned or self.muted:
            return

        if self._tts_fn is not None:
            self._tts_fn(cleaned, lang)
            return

        for binary in ("spd-say", "espeak-ng", "espeak"):
            if shutil.which(binary):
                safe_text = cleaned[:1500]
                args = (
                    [binary, "-l", "ar" if lang == "ar" else "en", "--", safe_text]
                    if binary != "spd-say"
                    else [binary, "--", safe_text]
                )
                try:
                    subprocess.run(args, check=False, timeout=15)
                except Exception:
                    pass
                return

    def listen_once(self, locale: Optional[str] = None) -> str:
        lang = "en" if (locale or self.locale).lower().startswith("en") else "ar"
        if self._stt_fn is not None:
            transcript = (self._stt_fn(lang) or "").strip()
            if transcript:
                msg = (
                    f"تم التقاط الأمر الصوتي: {transcript}"
                    if lang == "ar"
                    else f"Captured voice command: {transcript}"
                )
                self.last_status = msg
                self.speak(msg, lang)
            return transcript

        msg = (
            "محرك التعرف الصوتي غير متصل؛ أدخل الأمر نصياً أو مرر دالة STT."
            if lang == "ar"
            else "No STT callback configured; enter text or supply an STT function."
        )
        self.last_status = msg
        return ""

    def submit_command(
        self,
        command_text: str,
        locale: Optional[str] = None,
        proposal: Optional[PendingActionProposal] = None,
        owner_session_hash: Optional[str] = None,
        owner_operator_id: Optional[str] = None,
    ) -> Dict[str, Any]:
        lang = "en" if (locale or self.locale).lower().startswith("en") else "ar"
        cmd = (command_text or "").strip()
        if not cmd:
            status = "الأمر فارغ." if lang == "ar" else "Command is empty."
            self.last_status = status
            return {"status": "empty", "message": status}

        plan = (
            f'تحليل الأمر التجاري: "{cmd}" والتحقق من النطاق والعزل والصلاحيات قبل أي تعديل.'
            if lang == "ar"
            else f'Analyzing commercial command: "{cmd}" and checking scope, isolation, and permissions before any mutation.'
        )
        self.last_reasoning = plan
        self.speak(plan, lang)

        candidate_proposal = proposal
        handler_result: Any = None
        if candidate_proposal is None and self._command_handler is not None:
            handler_result = self._command_handler(cmd, lang)
            if isinstance(handler_result, PendingActionProposal):
                candidate_proposal = handler_result

        if candidate_proposal is not None:
            if owner_session_hash:
                candidate_proposal.owner_session_hash = owner_session_hash
            if owner_operator_id:
                candidate_proposal.owner_operator_id = owner_operator_id
            with self._proposal_lock:
                self._pending_proposals[candidate_proposal.action_id] = candidate_proposal
                self.pending_proposal = candidate_proposal
            title = (
                candidate_proposal.title_ar
                if lang == "ar"
                else candidate_proposal.title_en
            )
            summary = (
                candidate_proposal.summary_ar
                if lang == "ar"
                else candidate_proposal.summary_en
            )
            ask = (
                f"مطلوب اعتمادك قبل التنفيذ: {title}. {summary}"
                if lang == "ar"
                else f"Approval required before execution: {title}. {summary}"
            )
            self.last_status = ask
            self.speak(ask, lang)
            return {
                "status": "approval_required",
                "reasoning": plan,
                "message": ask,
                "proposal": {
                    "action_id": candidate_proposal.action_id,
                    "title": title,
                    "summary": summary,
                    "target": candidate_proposal.target,
                    "impact": candidate_proposal.impact,
                    "risk_level": candidate_proposal.risk_level,
                },
            }

        done_msg = (
            handler_result.strip()
            if isinstance(handler_result, str) and handler_result.strip()
            else (
                "تم إكمال التحليل بدون تعديل على الحالة."
                if lang == "ar"
                else "Analysis completed with no state changes."
            )
        )
        self.last_status = done_msg
        self.speak(done_msg, lang)
        return {
            "status": "completed",
            "reasoning": plan,
            "message": done_msg,
        }

    def approve_pending(
        self,
        locale: Optional[str] = None,
        action_id: Optional[str] = None,
        caller_session_hash: Optional[str] = None,
        caller_operator_id: Optional[str] = None,
    ) -> Dict[str, Any]:
        lang = "en" if (locale or self.locale).lower().startswith("en") else "ar"
        with self._proposal_lock:
            if action_id:
                prop = self._pending_proposals.get(action_id)
            else:
                prop = self.pending_proposal
            if prop is None:
                msg = "لا يوجد إجراء بانتظار الاعتماد." if lang == "ar" else "No pending action to approve."
                self.last_status = msg
                return {"status": "no_pending", "message": msg}
            # HIGH-11: Reject cross-operator approval attempts before clearing/executing
            if prop.owner_session_hash and prop.owner_session_hash != caller_session_hash:
                msg = "مرفوض: لا يمكن اعتماد إجراء صادر عن جلسة مشغل آخر." if lang == "ar" else "Forbidden: cannot approve a proposal created by another operator session."
                return {"status": "forbidden_operator", "message": msg}
            if prop.owner_operator_id and prop.owner_operator_id != caller_operator_id:
                msg = "مرفوض: لا يمكن اعتماد إجراء صادر عن مشغل آخر." if lang == "ar" else "Forbidden: cannot approve a proposal created by another operator."
                return {"status": "forbidden_operator", "message": msg}
            # Clear atomically before executing so concurrent /approve cannot double-execute
            self._pending_proposals.pop(prop.action_id, None)
            if self.pending_proposal is prop:
                self.pending_proposal = next(iter(self._pending_proposals.values()), None)

        title = prop.title_ar if lang == "ar" else prop.title_en
        start_msg = (
            f"تم الاعتماد. جاري تنفيذ: {title}"
            if lang == "ar"
            else f"Approved. Executing: {title}"
        )
        self.speak(start_msg, lang)

        try:
            output = prop.on_approve()
            done_msg = (
                output.strip()
                if isinstance(output, str) and output.strip()
                else (
                    f"تم تنفيذ الإجراء المعتمد: {title}"
                    if lang == "ar"
                    else f"Executed approved action: {title}"
                )
            )
            self.last_status = done_msg
            self.speak(done_msg, lang)
            return {"status": "approved_and_executed", "message": done_msg, "result": output}
        except Exception as exc:
            err_msg = (
                f"تعذر تنفيذ الإجراء ({title}): {exc}"
                if lang == "ar"
                else f"Failed to execute ({title}): {exc}"
            )
            self.last_status = err_msg
            self.speak(err_msg, lang)
            return {"status": "execution_failed", "message": err_msg}

    def reject_pending(
        self,
        locale: Optional[str] = None,
        action_id: Optional[str] = None,
        caller_session_hash: Optional[str] = None,
        caller_operator_id: Optional[str] = None,
    ) -> Dict[str, Any]:
        lang = "en" if (locale or self.locale).lower().startswith("en") else "ar"
        with self._proposal_lock:
            if action_id:
                prop = self._pending_proposals.get(action_id)
            else:
                prop = self.pending_proposal
            if prop is None:
                msg = "لا يوجد إجراء لإلغائه." if lang == "ar" else "No pending action to cancel."
                self.last_status = msg
                return {"status": "no_pending", "message": msg}
            if prop.owner_session_hash and prop.owner_session_hash != caller_session_hash:
                msg = "مرفوض: لا يمكن إلغاء إجراء صادر عن جلسة مشغل آخر." if lang == "ar" else "Forbidden: cannot reject a proposal created by another operator session."
                return {"status": "forbidden_operator", "message": msg}
            if prop.owner_operator_id and prop.owner_operator_id != caller_operator_id:
                msg = "مرفوض: لا يمكن إلغاء إجراء صادر عن مشغل آخر." if lang == "ar" else "Forbidden: cannot reject a proposal created by another operator."
                return {"status": "forbidden_operator", "message": msg}
            self._pending_proposals.pop(prop.action_id, None)
            if self.pending_proposal is prop:
                self.pending_proposal = next(iter(self._pending_proposals.values()), None)

        if prop.on_reject is not None:
            prop.on_reject()
        cancel_msg = (
            "تم رفض وإلغاء الإجراء ولم يتم إجراء أي تعديل."
            if lang == "ar"
            else "Action rejected and cancelled; no changes were made."
        )
        self.last_status = cancel_msg
        self.speak(cancel_msg, lang)
        return {"status": "rejected", "message": cancel_msg}
