#!/usr/bin/env python3
"""Builds maps/office-v2.ldtk, the seven-floor "deep cutaway" office, and its tileset.

    python3 scripts/make-office-v2.py

Writes public/office/tiles-v2.png (drawn by art/office_tiles_v2.py) and maps/office-v2.ldtk. Running it twice
gives the same files. Don't run it on a map you have edited in LDtk: save your version under another name.

World 928 x 472. The five office floors are 72 px high, the basement and the open rooftop 56. Everything sits on an
8 px grid with 16 px tiles. The rooftop has no ceiling, so the sky and skyline stand behind it.
"""
import importlib.util
import json
import sys
from pathlib import Path

from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "art"))
import office_tiles_v2 as art  # noqa: E402

spec = importlib.util.spec_from_file_location("make_maps", ROOT / "scripts" / "make-maps.py")
maps = importlib.util.module_from_spec(spec)
spec.loader.exec_module(maps)

NAME = "office-v2"
maps.ENTITY_SPECS["KeepClear"] = (16, 16, "#FF7B7B", True, [("floor", "String")], (0, 0))  # name tags step around it
W, H, T, G = 928, 472, 16, 8  # world, tile, layer grid
LIFT_X, LIFT_W = 436, 56
LEFT, RIGHT, WING = 32, 496, 25  # where each wing starts, and how many tiles long it is

# Bottom to top. Desks are x positions; ids run left to right, so every desk id of the old office still exists.
# All positions are in px from the left edge. Tile pieces and windows go on the 8 px grid.
FLOORS = [
    {"id": "servers", "label": "SERVERS", "title": "Server room", "color": "#1aa89c", "height": 56, "desks": [228],
     "wall": "wall_servers", "floor": "floor_servers", "windows": [], "lamps": [114, 246, 714],
     "props": [], "coffee": [],
     "tiles": [("rack", 40), ("rack", 72), ("rack", 136), ("rack", 168), ("rack", 656), ("rack", 688), ("rack", 752), ("rack", 784), ("chiller", 840)],
     "signs": []},
    {"id": "lobby", "label": "LOBBY", "title": "Lobby", "color": "#f3e6c8", "height": 72, "desks": [44, 580],
     "wall": "wall_lobby", "floor": "floor_lobby", "windows": [48, 640], "lamps": [62, 212, 262, 636, 784],
     "props": [("prop_arcade", 256), ("sofa", 312), ("plant", 374), ("plant", 866)],
     "coffee": [(208, "Left", 160), (528, "Right", 560)],
     "tiles": [("coffee_bar", 128), ("glass_wall", 688), ("meeting_table", 720)],
     "signs": [("sign_coffee", 128), ("sign_meeting", 696), ("wall_screen", 816)]},
    {"id": "engineering", "label": "ENGINEERING", "title": "Engineering", "color": "#ffb15a", "height": 72, "desks": [176, 244, 580, 652, 724, 796],
     "wall": "wall_engineering", "floor": "floor_engineering", "windows": [184, 656, 800], "lamps": [130, 262, 636, 780],
     "props": [("prop_toolbox", 326), ("prop_toolbox", 546)],
     "coffee": [(376, "Left", 360), (868, "Right", 850)],
     "tiles": [("workbench", 40), ("printer", 120)],
     "signs": [("sign_workshop", 40), ("poster_gear", 304), ("poster_gear", 848)]},
    {"id": "research", "label": "RESEARCH", "title": "Research", "color": "#3ee0d0", "height": 72, "desks": [44, 116, 188, 580, 656, 732, 804], "ids": {804: "rooftop-1"},
     "wall": "wall_research", "floor": "floor_research", "windows": [56, 160, 664], "lamps": [62, 206, 674, 822],
     "props": [("floor_research", 252), ("prop_globe", 328), ("plant", 784)],
     "coffee": [(376, "Left", 360), (524, "Right", 560)],
     "tiles": [],
     "signs": [("poster_atom", 304), ("clock", 640), ("wall_screen", 848)]},
    {"id": "testing", "label": "TESTING", "title": "Testing", "color": "#b6f25c", "height": 72, "desks": [116, 188, 308, 580, 656], "ids": {308: "rooftop-0"},
     "wall": "wall_testing", "floor": "floor_testing", "windows": [128, 664], "lamps": [56, 206, 326, 674, 806],
     "props": [("floor_testing", 40), ("prop_checklist", 262), ("prop_cone", 730)],
     "coffee": [(376, "Left", 360), (860, "Right", 842)],
     "tiles": [("test_rig", 768)],
     "signs": [("poster_bug", 240), ("clock", 640)]},
    {"id": "library", "label": "LIBRARY", "title": "Library", "color": "#d9c39a", "height": 72, "desks": [180, 580],
     "wall": "wall_library", "floor": "floor_library", "windows": [184, 640], "lamps": [82, 198, 636, 722, 834],
     "props": [("prop_globe", 336), ("plant", 540)],
     "coffee": [],
     "tiles": [("shelf_a", 40), ("shelf_ladder", 72), ("shelf_b", 104), ("reading_nook", 256), ("shelf_b", 696), ("shelf_ladder", 728), ("shelf_a", 760), ("shelf_b", 792), ("shelf_ladder", 824), ("shelf_a", 856)],
     "signs": []},
    {"id": "rooftop", "label": "ROOFTOP", "title": "Rooftop", "color": "#d6dee4", "height": 56, "desks": [],
     "wall": None, "floor": "floor_rooftop", "windows": [], "lamps": [],
     "props": [("prop_telescope", 116), ("sofa", 316), ("plant", 528)],
     "coffee": [],
     "tiles": [("garden_bed", 40), ("bench", 160), ("fire_pit", 216), ("bench", 256), ("cooler", 376), ("bench", 568), ("parasol_table", 640), ("garden_bed", 712), ("solar", 784), ("dish", 848)],
     "signs": []},
]
# The office floors hang their signs right beside the lift, clear of the first desk's name tag. The two low
# floors hang them further out, clear of the bots waiting for the lift.
CLEAR = {"sign": (0, 0, 56, 16), "poster": (1, 14, 14, 20), "clock": (3, 11, 11, 11), "wall": (2, 13, 44, 26)}  # x, y, w, h of each picture


def sign_x(height):
    gap = 8 if height > 56 else 64
    return (LIFT_X - gap - 72, LIFT_X + LIFT_W + gap)


def blank_rows():
    """How many empty rows each atlas picture has under its feet, so the map can stand them all on one line."""
    atlas = json.loads((ROOT / "public" / "office" / "atlas.json").read_text())["frames"]
    image = Image.open(ROOT / "public" / "office" / "atlas.png").convert("RGBA")
    return {name: f["h"] - image.crop((f["x"], f["y"], f["x"] + f["w"], f["y"] + f["h"])).getbbox()[3]
            for name, f in atlas.items() if name in maps.PROP_SIZES}


def build():
    base_floors = [{**f, "desks": len(f["desks"])} for f in FLOORS]
    project = maps.build(NAME, base_floors, world_w=W, world_h=H, dressing={}, coffee_x=[])
    level = project["levels"][0]
    layers = {layer["__identifier"]: layer for layer in level["layerInstances"]}
    layer_defs = {d["identifier"]: d for d in project["defs"]["layers"]}

    # ---- settings on the level, editable in LDtk ----
    for name, kind, value in (("botSize", "String", "small"), ("edgeTrim", "Int", 8)):
        maps._uid[0] = project["nextUid"] - 1
        d = maps.field_def(name, kind)
        project["nextUid"] = maps._uid[0] + 1
        project["defs"]["levelFields"].append(d)
        level["fieldInstances"].append({"__identifier": name, "__type": d["__type"], "__value": value, "__tile": None, "defUid": d["uid"],
                                        "realEditorValues": [{"id": "V_Int" if kind == "Int" else "V_String", "params": [value]}]})
    for name, layer in layers.items():
        layer_defs[name]["gridSize"] = layer["__gridSize"] = G
        layer["__cWid"], layer["__cHei"] = W // G, H // G

    # ---- entities ----
    blank = blank_rows()
    defs = {d["identifier"]: d for d in project["defs"]["entities"]}
    ents = []

    def add(kind, x, y, w=None, h=None, **fields):
        d = defs[kind]
        fds = {fd["identifier"]: fd for fd in d["fieldDefs"]}
        values = []
        for name, value in fields.items():
            fd = fds[name]
            values.append({"__identifier": name, "__type": fd["__type"], "__value": value, "defUid": fd["uid"],
                           "realEditorValues": [{"id": "V_Int" if fd["__type"] == "Int" else "V_String", "params": [value]}]})
        ents.append({"__identifier": kind, "__grid": [x // 8, y // 8], "__pivot": [d["pivotX"], d["pivotY"]], "__smartColor": d["color"],
                     "__tags": [], "__tile": None, "defUid": d["uid"], "fieldInstances": values, "height": h or d["height"], "width": w or d["width"],
                     "iid": maps.iid(f"{NAME}/{kind}/{len(ents)}"), "px": [x, y], "__worldX": x, "__worldY": y})

    grid = layers["Walkable"]["intGridCsv"]
    cw = W // G
    grid[:] = [0] * (cw * (H // G))
    bottom = H
    for i, f in enumerate(FLOORS):
        top = bottom - f["height"]
        f["index"], f["top"], f["bottom"] = i, top, bottom
        fid = f["id"]
        add("Floor", 16, top, W - 32, f["height"], index=i, id=fid, label=f["label"], title=f["title"], color=f["color"], backLane=12, frontLane=7)
        named = f.get("ids", {})
        for n, x in enumerate(x for x in f["desks"] if x not in named):
            add("Desk", x, bottom - 26, id=f"{fid}-{n}", floor=fid)
        for x, desk in named.items():  # the two desks that used to be on the rooftop keep their ids
            add("Desk", x, bottom - 26, id=desk, floor=fid)
        add("LiftStop", LIFT_X, bottom - 9, LIFT_W, 4, floor=fid)
        add("LiftLanding", LIFT_X - 22, bottom - 7, floor=fid, side="Left")
        add("LiftLanding", LIFT_X + LIFT_W + 22, bottom - 7, floor=fid, side="Right")
        for x in sign_x(f["height"]):
            add("RoomLabel", x, top + (6 if i == len(FLOORS) - 1 else 3), floor=fid, text=f["label"])
        for x in f["lamps"]:
            add("Lamp", x, top + 3, floor=fid)
        for tx in f["windows"]:  # the glass inside the window tiles, where the city drifts by
            add("Window", tx + 3, top + 16, 42, 21, floor=fid)
        for sprite, x in f["props"]:
            pw, ph = maps.PROP_SIZES.get(sprite, (16, 24))
            add("Prop", x, bottom - 13 + blank[sprite], pw, ph, sprite=sprite, floor=fid)
            if sprite == "prop_arcade":  # its marquee and screen
                add("KeepClear", x + 1, bottom - 13 - ph, pw - 2, 25, floor=fid)
        for sprite, x in f["signs"]:  # wall art that name tags step around
            dx, dy, w, h = CLEAR[sprite.split("_")[0]]
            add("KeepClear", x + dx, top + dy, w, h, floor=fid)
        for x, side, walk in f["coffee"]:
            add("CoffeeSpot", x, bottom - 13 + blank["coffee"], floor=fid, side=side, walkTo=walk)
        for cx in range(LEFT // G, (W - LEFT) // G):
            if not LEFT + WING * T <= cx * G < RIGHT:
                grid[(bottom - 12) // G * cw + cx] = 2
                grid[(bottom - 7) // G * cw + cx] = 1
        for cy in range(top // G, bottom // G):
            for cx in range((LEFT + WING * T) // G, RIGHT // G):
                grid[cy * cw + cx] = 3
        bottom = top
    add("Lift", LIFT_X, 0, LIFT_W, H)
    lobby = FLOORS[1]
    add("BotSpawn", LIFT_X - 22, lobby["bottom"] - 7, floor="lobby")
    add("Exit", -20, lobby["bottom"] - 7, floor="lobby")
    layers["Markers"]["entityInstances"] = ents

    # ---- tileset ----
    places, rows = art.layout()
    image = art.sheet()
    image.save(art.OUT, optimize=True)
    uid = project["nextUid"]
    project["nextUid"] = uid + 1
    rel = "../public/office/tiles-v2.png"
    custom, picks = [], []
    for p in places.values():
        for n in range(p["frames"]):
            ids = [(p["y"] + dy) * art.COLS + p["x"] + n * p["w"] + dx for dy in range(p["h"]) for dx in range(p["w"])]
            if n == 0:
                if len(ids) > 1:
                    picks.append({"ids": ids, "mode": "Stamp"})
                if p["frames"] > 1:
                    custom += [{"tileId": t, "data": f"anim {p['frames']} {p['fps']} {p['w']}"} for t in ids]
    project["defs"]["tilesets"] = [{
        "__cWid": art.COLS, "__cHei": rows, "cachedPixelData": None, "customData": custom, "embedAtlas": None, "enumTags": [],
        "identifier": "Office_v2", "padding": 0, "pxHei": rows * T, "pxWid": art.COLS * T, "relPath": rel, "savedSelections": picks,
        "spacing": 0, "tags": [], "tagsSourceEnumUid": None, "tileGridSize": T, "uid": uid,
    }]
    for name in ("FrontProps", "Props", "Signs", "Floors", "Walls", "Background"):
        layer_defs[name]["tilesetDefUid"] = uid
        layers[name]["__tilesetDefUid"] = uid
        layers[name]["__tilesetRelPath"] = rel
    # Furniture stands 3 px in front of the wall line, like the office's own props.
    layer_defs["Props"]["pxOffsetY"] = 3
    layers["Props"]["__pxTotalOffsetY"] = 3

    def put(layer, name, left, top, flip=False, cols=None):
        """Places a stamp with its top left corner at (left, top) px."""
        p = places[name]
        width = p["w"]
        for dy in range(p["h"]):
            for dx in range(cols or width):
                x, y = left + dx * T, top + dy * T
                if not (0 <= x < W and 0 <= y < H):
                    continue
                sx = p["x"] + (width - 1 - dx if flip else dx)
                sy = p["y"] + dy
                pixels = image.crop((sx * T, sy * T, sx * T + T, sy * T + T))
                if p["frames"] == 1 and not pixels.getextrema()[3][1]:
                    continue  # an empty corner of the stamp
                assert x % G == 0 and y % G == 0, (name, x, y)
                layers[layer]["gridTiles"].append({"px": [x, y], "src": [sx * T, sy * T], "f": 1 if flip else 0,
                                                   "t": sy * art.COLS + sx, "d": [y // G * (W // G) + x // G], "a": 1})

    # ---- outside ----
    street = FLOORS[1]["bottom"]
    roof = FLOORS[-1]["bottom"]
    put("Background", "moon", 800, 0)
    for n, x in enumerate(range(0, W, 256)):
        put("Background", "skyline_b" if n % 2 else "skyline_a", x, roof - 48, flip=n > 1)
    for y in range(street - 128, roof - 64, -64):
        put("Background", "night_tower", 0, y)
        put("Background", "night_tower", W - T, y, flip=True)
    put("Background", "street_left", 0, street - 64)
    put("Background", "street_right", W - T, street - 64)
    put("Background", "earth", 0, street)
    put("Background", "earth", W - T, street, flip=True)
    put("FrontProps", "awning", 0, street - 64)

    # ---- the building ----
    for f in FLOORS:
        top, ground = f["top"], f["bottom"] - T
        for start in (LEFT, RIGHT):
            for n in range(0, WING, 2):
                x, cols = start + n * T, min(2, WING - n)
                if f["wall"]:
                    put("Walls", f["wall"], x, top, cols=cols)
                else:
                    put("Walls", "railing", x, ground - T, cols=cols)
                    put("Signs", "string_lights", x, top, cols=cols)
                put("Floors", f["floor"], x, ground, cols=cols)
        for x in f["windows"]:
            put("Walls", "window", x, top + 8)
        put("Walls", {"rooftop": "headhouse", "servers": "shaft_basement"}.get(f["id"], "shaft"), LEFT + WING * T, top)
        end = {"rooftop": "parapet_end", "servers": "basement_wall"}.get(f["id"], "outer_wall")
        put("Walls", end, LEFT - T, top)  # lobby left column is brick like the rest of the outer wall
        put("Walls", end, W - LEFT, top, flip=True)
        for name, x in f["tiles"]:
            put("Props", name, x, ground - places[name]["h"] * T)
        for name, x in f["signs"]:
            put("Signs", name, x, top + (0 if name.startswith("sign") else 8))
    return project


if __name__ == "__main__":
    out = ROOT / "maps" / f"{NAME}.ldtk"
    out.write_text(json.dumps(build(), indent=1) + "\n")
    print("wrote", out, "and", art.OUT)
