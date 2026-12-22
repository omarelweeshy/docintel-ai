"""Model-based claim verification on CPU (optional; needs `uv sync --group ml`).

Two small models answer "is this answer supported by these passages?" in different ways:

- LettuceDetect (KRLabsOrg/lettucedect-base-modernbert-en-v1, MIT): a ModernBERT token
  classifier. It reads the question, the passages and the answer, and marks each answer token as
  supported or not, so it can point at the unsupported words.
- HHEM-2.1-Open (vectara/hallucination_evaluation_model, Apache-2.0): a T5-based classifier that
  scores one (premise, hypothesis) pair from 0 (not supported) to 1 (supported). It loads its
  model class from the Hugging Face repository (trust_remote_code), so the revision is pinned to
  the one whose code was reviewed.

The evaluation uses one as the system's verifier and the other as an independent judge, so a
verifier is never graded by itself. Both are English only.
"""

import threading
from collections.abc import Sequence
from dataclasses import dataclass
from functools import lru_cache
from typing import Any

LETTUCE_REPO = "KRLabsOrg/lettucedect-base-modernbert-en-v1"
HHEM_REPO = "vectara/hallucination_evaluation_model"
HHEM_REVISION = "de9a5e6ba9ba49531a022dba17e35ffeb2a6fad8"

# The prompt LettuceDetect was trained with (lettucedetect/prompts/qa_prompt_en.txt).
LETTUCE_PROMPT = (
    "Briefly answer the following question:\n{question}\n"
    "Bear in mind that your response should be strictly based on the following "
    "{count} passages:\n{context}\n"
    "In case the passages do not contain the necessary information to answer the question, "
    'please reply with: "Unable to answer based on given passages."\noutput:'
)


@dataclass(frozen=True)
class UnsupportedSpan:
    start: int
    end: int
    confidence: float


class LettuceDetect:
    def __init__(self, max_length: int = 4096):
        import torch
        from transformers import AutoModelForTokenClassification, AutoTokenizer

        self.torch = torch
        self.tokenizer = AutoTokenizer.from_pretrained(LETTUCE_REPO)  # type: ignore[no-untyped-call, unused-ignore]
        self.model = AutoModelForTokenClassification.from_pretrained(LETTUCE_REPO).eval()
        self.max_length = max_length
        self.lock = threading.Lock()

    def unsupported_spans(
        self, question: str, passages: Sequence[str], answer: str
    ) -> list[UnsupportedSpan]:
        """Character spans of `answer` the model marks as not supported by the passages."""
        context = "\n".join(f"passage {i + 1}: {p}" for i, p in enumerate(passages))
        prompt = LETTUCE_PROMPT.format(question=question, count=len(passages), context=context)
        encoding = self.tokenizer(
            prompt,
            answer,
            truncation="only_first",
            max_length=self.max_length,
            return_offsets_mapping=True,
            return_tensors="pt",
        )
        offsets = encoding.pop("offset_mapping")[0].tolist()
        sequence_ids = encoding.sequence_ids(0)
        with self.lock, self.torch.inference_mode():
            probs = self.torch.softmax(self.model(**encoding).logits[0], dim=-1)[:, 1].tolist()
        spans: list[UnsupportedSpan] = []
        current: list[Any] | None = None
        for (start, end), seq, prob in zip(offsets, sequence_ids, probs, strict=True):
            if seq != 1 or start == end:
                continue
            if prob >= 0.5:
                if current is None:
                    current = [start, end, prob]
                else:
                    current[1], current[2] = end, max(current[2], prob)
            elif current is not None:
                spans.append(UnsupportedSpan(*current))
                current = None
        if current is not None:
            spans.append(UnsupportedSpan(*current))
        return spans


class HHEM:
    def __init__(self) -> None:
        import torch
        from transformers import AutoModelForSequenceClassification

        self.torch = torch
        self.model = AutoModelForSequenceClassification.from_pretrained(
            HHEM_REPO, revision=HHEM_REVISION, trust_remote_code=True
        ).eval()
        self.lock = threading.Lock()

    def scores(self, pairs: Sequence[tuple[str, str]]) -> list[float]:
        """P(supported) for each (premise, hypothesis) pair."""
        with self.lock, self.torch.inference_mode():
            return [float(self.model.predict([pair])[0]) for pair in pairs]


@lru_cache(maxsize=1)
def get_lettuce() -> LettuceDetect:
    return LettuceDetect()


@lru_cache(maxsize=1)
def get_hhem() -> HHEM:
    return HHEM()
