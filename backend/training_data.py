# backend/training_data.py
import re

with open("employeemanual2007.doc.txt", "r", encoding="utf-8") as f:
    handbook_text = f.read()

# Regex to identify section headers like "1. ORIENTATION", "2. EMPLOYEE CLASSIFICATIONS", etc.
section_pattern = re.compile(r"\n\s*(\d+\.\s+[A-Z][^\n]+)\n")

matches = list(section_pattern.finditer(handbook_text))
TRAINING_SECTIONS = []

for i, match in enumerate(matches):
    section_title = match.group(1).strip()
    start = match.end()
    end = matches[i + 1].start() if i + 1 < len(matches) else len(handbook_text)
    content = handbook_text[start:end].strip()
    TRAINING_SECTIONS.append({
        "title": section_title,
        "content": content
    })
