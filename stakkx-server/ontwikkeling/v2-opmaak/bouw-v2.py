"""Bouwt public/Stakkx-v2.html uit public/Stakkx.html.

Het origineel wordt alleen gelezen, nooit aangepast. De v2 is het origineel
met v2.css onderaan het stijlblad, zodat wijzigingen aan het origineel er
vanzelf in meekomen: draai dit script daarna gewoon opnieuw.

    python ontwikkeling/v2-opmaak/bouw-v2.py
"""
from pathlib import Path

HIER = Path(__file__).resolve().parent
PUBLIC = HIER.parent.parent / "public"

with open(PUBLIC / "Stakkx.html", encoding="utf-8", newline="") as f:
    origineel = f.read()
css = (HIER / "v2.css").read_text(encoding="utf-8")

eind = origineel.find("</style>")
if eind < 0 or origineel.count("<title>Stakkx") != 1:
    raise SystemExit("Stakkx.html ziet er anders uit dan verwacht; v2 niet gebouwd.")

v2 = origineel[:eind] + "\n/* ==== v2 ==== */\n" + css + "\n" + origineel[eind:]
v2 = v2.replace("<title>Stakkx", "<title>Stakkx v2", 1)

with open(PUBLIC / "Stakkx-v2.html", "w", encoding="utf-8", newline="") as f:
    f.write(v2)
print("Klaar: public/Stakkx-v2.html")
