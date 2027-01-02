"""Canonical Persian spelling shared by registration, editing and lookup."""
import unicodedata

def canonical_name(value: str) -> str:
    text = unicodedata.normalize("NFKC", value).translate(str.maketrans("يىئك", "یییک"))
    return " ".join("".join(ch for ch in text if ch != "ـ" and not unicodedata.combining(ch)).split())


def valid_patient_name(name: str) -> bool:
    """Allow letters and internal word separators only, after normalization."""
    return (
        0 < len(name) <= 120 and name[0].isalpha() and name[-1].isalpha()
        and all(ch.isalpha() or ch in " \u200c" for ch in name)
    )
