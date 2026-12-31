"""Canonical Persian spelling shared by registration, editing and lookup."""
import unicodedata

def canonical_name(value: str) -> str:
    text = unicodedata.normalize("NFKC", value).translate(str.maketrans("يىئك", "یییک"))
    return " ".join("".join(ch for ch in text if ch != "ـ" and not unicodedata.combining(ch)).split())
