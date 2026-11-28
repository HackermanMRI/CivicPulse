"""User-facing words for statuses and flags (UI decisions). Never "true", "false" or "fake" (Q2)."""

STATUS_LABEL = {
    "pending": "Checking…",
    "strongly_supported": "Highly credible",
    "supported": "Credible",
    "uncertain": "Needs more verification",
    "not_supported": "Low credibility",
}

FLAG_LABEL = {
    "duplicate": "Duplicate report",
    "suspicious": "Reused photo",
    "category_mismatch": "Image may not match the category",
    "requires_more_verification": "Needs more verification",
    "price_outlier": "Unusual price",
}


def status_label(status: str | None) -> str:
    return STATUS_LABEL.get(status or "pending", "Checking…")


# Plain words for the two scores, shown under the numbers on the result card. They follow the status thresholds in
# config/civicpulse.yaml, so the words always agree with the status; the thresholds themselves are never shown.
def credibility_level(credibility: float | None, status_cfg) -> str | None:
    if credibility is None:
        return None
    if credibility >= status_cfg.strongly_supported.min_credibility:
        return "High"
    if credibility >= status_cfg.supported.min_credibility:
        return "Fair"
    if credibility > status_cfg.not_supported_max_credibility:
        return "Low"
    return "Very low"


def uncertainty_level(uncertainty: float | None, status_cfg) -> str | None:
    if uncertainty is None:
        return None
    if uncertainty <= status_cfg.strongly_supported.max_uncertainty:
        return "Low"
    if uncertainty <= status_cfg.supported.max_uncertainty:
        return "Medium"
    return "High"
