"""Sentence-level citations: locate the supporting span in each cited chunk and check support.

The support check here is lexical and deliberately conservative about numbers: every number,
code or date in an answer sentence must appear in the text it cites, and most of its content
words must too. It catches the most damaging failure for policy documents (a wrong number or
deadline) without any extra model. It cannot judge paraphrase or negation; an NLI verifier is the
planned replacement and the evaluation reports how often this check is wrong.

Words are compared in any script, not only English: accents and Arabic vowel marks are ignored,
Arabic-Indic digits count as digits, and a sentence with no words to compare is not "supported".
"""

import re
import unicodedata
from dataclasses import dataclass

_TOKEN = re.compile(r"[^\W_]+(?:[.,:/\-][^\W_]+)*")
# A sentence ends at . ! ? ; (and the Arabic ؟ ؛) followed by whitespace, so "1.1" and "e.g.," do
# not split it.
_SENTENCE = re.compile(r"\S.*?(?:[.!?;؟؛](?=\s|$)|\n|$)", re.S)
STOPWORDS = frozenset(
    """a about above after again all also am an and any are as at be because been before being
    below between both but by can could did do does doing down during each either few for from
    further had has have having he her here hers him his how i if in into is it its itself just
    may me might more most must my no nor not now of off on once only or other our out over own
    per same shall she should so some such than that the their them then there these they this
    those through to too under until up upon very was we were what when where which while who
    whom why will with within without would you your according document documents states stated
    says said provided text passage passages""".split()
)
# The same for Arabic, in the spelling _normalise produces.
STOPWORDS_AR = frozenset(
    """من في علي الي عن مع ان او ثم قد هو هي هم هذا هذه ذلك تلك التي الذي الذين كل بعد قبل عند خلال
    بين حتي لا لم لن ليس غير كان كانت يكون تكون يتم تم يجب يمكن ما كما اي اذا وفقا حسب المستند
    الوثيقه النص""".split()
)
# Letters written in more than one way, the stretching mark, and Arabic number punctuation.
_FOLD = str.maketrans({"ى": "ي", "ة": "ه", "ـ": None, "٫": ".", "٬": ",", "٪": "%"})


def _normalise(text: str) -> str:
    # Splitting letters from their marks and dropping the marks makes "café" and "cafe" one word,
    # and does the same for Arabic vowels and for أ إ آ ا.
    text = unicodedata.normalize("NFKD", text).casefold()
    text = "".join(c for c in text if unicodedata.category(c) != "Mn").translate(_FOLD)
    text = "".join(str(unicodedata.digit(c, c)) if c.isdigit() else c for c in text)
    text = re.sub(r"(?<=\d),(?=\d{3}\b)", "", text)  # 1,842 -> 1842
    return text.replace("%", " percent ")


def content_tokens(text: str) -> list[str]:
    return [
        t for t in _TOKEN.findall(_normalise(text)) if t not in STOPWORDS and t not in STOPWORDS_AR
    ]


def number_tokens(text: str) -> set[str]:
    return {t for t in _TOKEN.findall(_normalise(text)) if any(ch.isdigit() for ch in t)}


def _stem(token: str) -> str:
    if "\u0621" <= token[0] <= "\u064a":
        # "the", "and the", "by the" and "for the" are written joined to the Arabic word.
        token = re.sub(r"^[وف]?(?:ال|بال|لل)(?=\w{3})", "", token)
        return re.sub(r"(?<=\w{3})(?:ات|ون|ين|ان|ها|هم|ه|ي)$", "", token)
    for suffix in ("ing", "ed", "es", "s"):
        if len(token) > len(suffix) + 3 and token.endswith(suffix):
            return token[: -len(suffix)]
    return token


@dataclass(frozen=True)
class Span:
    start: int
    end: int
    score: float


def best_span(sentence: str, source: str, max_sentences: int = 2) -> Span:
    """Character range of the one or two consecutive source sentences that share the most content
    words with the answer sentence. Falls back to the whole source when nothing overlaps."""
    wanted = {_stem(t) for t in content_tokens(sentence)}
    pieces = [(m.start(), m.end()) for m in _SENTENCE.finditer(source) if m.group().strip()]
    if not wanted or not pieces:
        return Span(0, len(source), 0.0)
    best = Span(0, len(source), 0.0)
    for i in range(len(pieces)):
        for width in range(1, max_sentences + 1):
            if i + width > len(pieces):
                break
            start, end = pieces[i][0], pieces[i + width - 1][1]
            have = {_stem(t) for t in content_tokens(source[start:end])}
            # Prefer the shortest window with the highest overlap.
            score = len(wanted & have) / len(wanted) - 0.01 * (width - 1)
            if score > best.score:
                best = Span(start, end, score)
    # Trim leading whitespace so highlights start on a character.
    text = source[best.start : best.end]
    lead = len(text) - len(text.lstrip())
    return Span(best.start + lead, best.end, round(max(best.score, 0.0), 3))


@dataclass(frozen=True)
class Support:
    supported: bool
    coverage: float
    missing_numbers: list[str]


def check_support(sentence: str, cited_texts: list[str], min_coverage: float = 0.5) -> Support:
    """Lexical support of one answer sentence by the full text of the chunks it cites."""
    evidence = " ".join(cited_texts)
    have_numbers = number_tokens(evidence)
    missing = sorted(n for n in number_tokens(sentence) if n not in have_numbers)
    words = [_stem(t) for t in content_tokens(sentence) if not any(c.isdigit() for c in t)]
    have = {_stem(t) for t in content_tokens(evidence)}
    if words:
        coverage = sum(1 for w in words if w in have) / len(words)
    else:
        # Only numbers ("365.") can still be checked; nothing at all cannot be.
        coverage = 1.0 if number_tokens(sentence) else 0.0
    return Support(not missing and coverage >= min_coverage, round(coverage, 3), missing)
