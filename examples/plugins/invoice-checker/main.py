"""An example plug-in. Every tool in plugin.json is a function here with the same name. It returns text."""

import re
from decimal import Decimal

NUMBER = re.compile(r"(?<![\w.])\d[\d,]*(?:\.\d+)?(?!\w)")
TOTAL = re.compile(r"\b(grand total|total|amount due)\b", re.I)
TAX = re.compile(r"\b(tax|gst|vat)\b", re.I)


def numbers(line: str) -> list[Decimal]:
    return [Decimal(n.replace(",", "")) for n in NUMBER.findall(re.sub(r"\d+(\.\d+)?\s*%", "", line))]


def check_invoice(text: str) -> str:
    items, tax, total, notes = Decimal(0), Decimal(0), None, []
    for line in text.splitlines():
        found = numbers(line)
        if not found:
            continue
        if re.search(r"\bsub-?total\b", line, re.I):
            if found[-1] != items:
                notes.append(f"The subtotal says {found[-1]}, the lines add up to {items}.")
        elif TOTAL.search(line):
            total = found[-1]
        elif TAX.search(line):
            tax += found[-1]
        elif len(found) >= 3:
            quantity, price, amount = found[-3:]
            if quantity * price != amount:
                notes.append(f"“{line.strip()}”: {quantity} × {price} is {quantity * price}, not {amount}.")
            items += amount
    if total is None:
        return "No line with a total was found."
    if total != items + tax:
        notes.append(f"The total says {total}, but the lines and tax add up to {items + tax}.")
    return "\n".join(notes) or f"The invoice is right: {items} plus {tax} tax is {total}."
