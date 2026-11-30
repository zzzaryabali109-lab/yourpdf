#!/usr/bin/env python3
"""Replace selected PDF text in page content using PyMuPDF redaction and insertion."""

import json
import os
import re
import sys

import pymupdf


def color(value, default):
    if not isinstance(value, str):
        return default
    raw = value.strip()
    match = re.fullmatch(r"#([0-9a-fA-F]{6})", raw)
    if match:
        packed = match.group(1)
        return tuple(int(packed[i : i + 2], 16) / 255 for i in (0, 2, 4))
    match = re.fullmatch(r"rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*[\d.]+)?\s*\)", raw)
    if match:
        return tuple(max(0.0, min(1.0, float(match.group(i)) / 255)) for i in (1, 2, 3))
    return default


def normalize_font_name(value):
    value = re.sub(r"^[A-Z]{6}\+", "", str(value or "")).lower()
    return re.sub(r"[^a-z0-9]", "", value)


def font_supports_text(font_bytes, text):
    try:
        font = pymupdf.Font(fontbuffer=font_bytes)
        return all(font.has_glyph(ord(char)) for char in text if not char.isspace())
    except Exception:
        return False


def find_embedded_font(document, page, edit):
    desired = [normalize_font_name(edit.get("sourceFontName")), normalize_font_name(edit.get("fontFamily"))]
    desired = [name for name in desired if name and name not in ("serif", "sansserif", "monospace")]
    is_bold = bool(edit.get("fontWeight", 400) >= 600)
    is_italic = bool(edit.get("fontItalic"))
    matches = []

    try:
        fonts = page.get_fonts(full=True)
    except Exception:
        fonts = []

    for item in fonts:
        if len(item) < 5:
            continue
        xref, _ext, _font_type, basefont, resource_name = item[:5]
        if not xref:
            continue
        normalized = normalize_font_name(basefont)
        if not normalized:
            continue
        score = 0
        for wanted in desired:
            if wanted == normalized:
                score = max(score, 100)
            elif wanted in normalized or normalized in wanted:
                score = max(score, 75)
            elif wanted[:5] == normalized[:5]:
                score = max(score, 45)
        if score == 0:
            continue
        variant = normalized
        has_bold = any(token in variant for token in ("bold", "demi", "semibold", "black", "heavy"))
        has_italic = any(token in variant for token in ("italic", "oblique", "slanted"))
        if has_bold == is_bold:
            score += 8
        if has_italic == is_italic:
            score += 6
        matches.append((score, xref, str(resource_name or "F0")))

    for _score, xref, resource_name in sorted(matches, reverse=True):
        try:
            extracted = document.extract_font(xref)
            font_bytes = extracted[3] if extracted and len(extracted) > 3 else b""
            if font_bytes and font_supports_text(font_bytes, edit.get("value", "")):
                return font_bytes
        except Exception:
            continue
    return None


def fallback_font_file(weight, italic):
    if weight >= 600:
        filename = "LiberationSans-BoldItalic.ttf" if italic else "LiberationSans-Bold.ttf"
    else:
        filename = "LiberationSans-Italic.ttf" if italic else "LiberationSans-Regular.ttf"
    for directory in (
        "/usr/share/fonts/truetype/liberation2",
        "/usr/share/fonts/truetype/liberation",
    ):
        candidate = os.path.join(directory, filename)
        if os.path.isfile(candidate):
            return candidate
    return None


def add_text(page, rect, edit, font_bytes, fallback_used):
    value = str(edit.get("value", ""))
    if not value:
        return fallback_used

    weight = int(edit.get("fontWeight", 400))
    italic = bool(edit.get("fontItalic"))
    fontname = f"YPDF{int(edit.get('index', 0))}"
    fontfile = None
    if font_bytes:
        try:
            page.insert_font(fontname=fontname, fontbuffer=font_bytes)
        except Exception:
            font_bytes = None

    if not font_bytes:
        fontfile = fallback_font_file(weight, italic)
        if fontfile:
            try:
                page.insert_font(fontname=fontname, fontfile=fontfile)
            except Exception:
                fontfile = None
        if not fontfile:
            fontname = "hebo" if weight >= 600 and italic else "hebi" if weight >= 600 else "heit" if italic else "helv"
        fallback_used = True

    rotate_value = float(edit.get("rotation", 0))
    rotate = (int(round(rotate_value * 180 / 3.141592653589793)) - int(page.rotation)) % 360
    if min(rotate % 90, 90 - rotate % 90) > 1:
        raise ValueError("Text at an angled orientation cannot be replaced directly yet. Set it horizontally and try again.")
    rotate = (round(rotate / 90) * 90) % 360

    requested_size = max(4.5, float(edit.get("fontSize", 12)))
    box_height = max(1.0, rect.height)
    start_size = min(requested_size, max(4.5, box_height * 0.96))
    text_color = color(edit.get("textColor"), (0.08, 0.09, 0.11))
    for scale in (1.0, 0.94, 0.88, 0.82, 0.76, 0.70, 0.64, 0.58, 0.52, 0.46, 0.4):
        size = max(4.2, start_size * scale)
        try:
            spare = page.insert_textbox(
                rect,
                value,
                fontname=fontname,
                fontfile=fontfile,
                fontsize=size,
                lineheight=1.0,
                border_width=0,
                color=text_color,
                rotate=rotate,
                overlay=True,
            )
            if spare >= -0.05:
                return fallback_used
        except Exception:
            continue
    raise ValueError("The replacement text does not fit the selected PDF text area. Select a wider area and try again.")


def main():
    if len(sys.argv) != 4:
        raise ValueError("Usage: pdf_direct_text_edit.py input.pdf edits.json output.pdf")

    input_path, edits_path, output_path = sys.argv[1:]
    with open(edits_path, "r", encoding="utf-8") as stream:
        payload = json.load(stream)
    edits = payload.get("edits", []) if isinstance(payload, dict) else []
    redactions = payload.get("redactions", []) if isinstance(payload, dict) else []
    if not isinstance(edits, list) or not isinstance(redactions, list) or not edits and not redactions:
        raise ValueError("No PDF page changes were provided.")

    document = pymupdf.open(input_path)
    if document.is_encrypted:
        raise ValueError("This PDF is password-protected. Unlock it before editing text.")

    prepared = []
    for index, edit in enumerate(edits):
        page_number = int(edit["pageNumber"])
        if page_number < 1 or page_number > document.page_count:
            raise ValueError("A text edit points to a page that is not in this PDF.")
        page = document[page_number - 1]
        box = edit["rect"]
        x = float(box["x"])
        y = float(box["y"])
        width = float(box["width"])
        height = float(box["height"])
        if not all(map(lambda number: abs(number) < 1e7, (x, y, width, height))) or width <= 0 or height <= 0:
            raise ValueError("A text edit contains invalid page coordinates.")
        rect = pymupdf.Rect(x, y, x + width, y + height) * page.transformation_matrix
        unrotated_bounds = pymupdf.Rect(0, 0, page.cropbox.width, page.cropbox.height)
        rect = rect & unrotated_bounds
        if rect.is_empty or rect.is_infinite or rect.width < 0.5 or rect.height < 0.5:
            raise ValueError("A text edit is outside the PDF page bounds.")
        font_bytes = find_embedded_font(document, page, edit)
        prepared.append({
            "index": index,
            "page": page,
            "rect": rect,
            "edit": edit,
            "font_bytes": font_bytes,
        })

    # Remove only old text glyphs for replacements and keep the underlying page art.
    pages = {}
    for entry in prepared:
        page = entry["page"]
        pages.setdefault(page.number, {"page": page, "entries": []})["entries"].append(entry)
    for index, redaction in enumerate(redactions):
        page_number = int(redaction["pageNumber"])
        if page_number < 1 or page_number > document.page_count:
            raise ValueError("A redaction points to a page that is not in this PDF.")
        page = document[page_number - 1]
        box = redaction["rect"]
        x, y = float(box["x"]), float(box["y"])
        width, height = float(box["width"]), float(box["height"])
        if not all(map(lambda number: abs(number) < 1e7, (x, y, width, height))) or width <= 0 or height <= 0:
            raise ValueError("A redaction contains invalid page coordinates.")
        rect = pymupdf.Rect(x, y, x + width, y + height) * page.transformation_matrix
        unrotated_bounds = pymupdf.Rect(0, 0, page.cropbox.width, page.cropbox.height)
        rect = rect & unrotated_bounds
        if rect.is_empty or rect.is_infinite or rect.width < 0.5 or rect.height < 0.5:
            raise ValueError("A redaction is outside the PDF page bounds.")
        prepared_redaction = {"index": index, "page": page, "rect": rect, "fill": color(redaction.get("fillColor"), (1.0, 1.0, 1.0))}
        pages.setdefault(page.number, {"page": page, "entries": [], "redactions": []}).setdefault("redactions", []).append(prepared_redaction)

    for page_data in pages.values():
        page = page_data["page"]
        native_entries = [entry for entry in page_data["entries"] if not entry["edit"].get("manual")]
        manual_entries = [entry for entry in page_data["entries"] if entry["edit"].get("manual")]
        for entry in native_entries:
            fill = color(entry["edit"].get("backgroundColor"), (1.0, 1.0, 1.0))
            page.add_redact_annot(entry["rect"], fill=fill, cross_out=False)
        if native_entries:
            page.apply_redactions(images=0, graphics=0, text=0)
        for entry in manual_entries:
            fill = color(entry["edit"].get("backgroundColor"), (1.0, 1.0, 1.0))
            page.add_redact_annot(entry["rect"], fill=fill, cross_out=False)
        if manual_entries:
            page.apply_redactions(images=2, graphics=2, text=0)

    fallback_used = False
    for entry in prepared:
        fallback_used = add_text(
            entry["page"],
            entry["rect"],
            entry["edit"],
            entry["font_bytes"],
            fallback_used,
        )

    # Apply user-requested erase/redact areas after replacement text is inserted,
    # so a redaction that overlaps an edit remains securely covered.
    for page_data in pages.values():
        if not page_data.get("redactions"):
            continue
        page = page_data["page"]
        for redaction in page_data["redactions"]:
            page.add_redact_annot(redaction["rect"], fill=redaction["fill"], cross_out=False)
        page.apply_redactions(images=2, graphics=2, text=0)

    document.save(output_path, garbage=4, deflate=True, clean=True)
    document.close()
    print(json.dumps({"usedFallbackFont": fallback_used}, ensure_ascii=False))


if __name__ == "__main__":
    try:
        main()
    except Exception as error:
        print(json.dumps({"error": str(error)}, ensure_ascii=False), file=sys.stderr)
        sys.exit(1)
