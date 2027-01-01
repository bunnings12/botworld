#!/usr/bin/env python3
"""Builds BotWorld LDtk maps (LDtk 1.5.3 format) from the office layout.

    python3 scripts/make-maps.py            # writes maps/office-default.ldtk and maps/test-6floors.ldtk

office-default.ldtk reproduces the built-in office exactly: the numbers below are the constants in
public/office.js and public/roles.js. Running it twice gives the same files.

Layer scheme (see docs/MAP-BLUEPRINT.md):
  Markers    entities: Floor, Desk, Lift, LiftStop, LiftLanding, BotSpawn, Exit, Prop, CoffeeSpot,
             RoomLabel, Lamp, Window
  Walkable   IntGrid: 1 = front lane, 2 = back lane, 3 = lift shaft
  FrontProps, Props, Signs, Floors, Walls, Background   tile layers (left empty: BotWorld draws its own art)
"""
import json
import math
import sys
import uuid
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "maps"
NS = uuid.UUID("6f1c2a4e-8b3d-4c5e-9f70-b07c0ffee001")

# ---- the built-in office, from public/office.js and public/roles.js ----
WORLD_W, WORLD_H = 640, 360
ELEV_X, ELEV_W = 292, 56
SKY = 36
FLOORS = [
    {"id": "lobby", "label": "LOBBY", "title": "Lobby", "desks": 2, "color": "#f3e6c8"},
    {"id": "engineering", "label": "ENGINEERING", "title": "Engineering", "desks": 6, "color": "#ffb15a"},
    {"id": "research", "label": "RESEARCH", "title": "Research", "desks": 6, "color": "#3ee0d0"},
    {"id": "testing", "label": "TESTING", "title": "Testing", "desks": 4, "color": "#b6f25c"},
    {"id": "rooftop", "label": "ROOFTOP", "title": "Rooftop", "desks": 2, "color": "#d6dee4"},
]
DRESSING = {
    "lobby": [["reception", 102], ["prop_arcade", 170], ["plant", 206], ["plant", 398], ["sofa", 494], ["prop_planter", 548], ["plant", 604]],
    "engineering": [["floor_engineering", 184], ["prop_toolbox", 232], ["prop_toolbox", 396], ["prop_server_wall", 578]],
    "research": [["floor_research", 183], ["prop_globe", 234], ["plant", 398], ["prop_bookshelf", 580], ["plant", 608]],
    "testing": [["prop_checklist", 140], ["floor_testing", 180], ["prop_cone", 236], ["prop_cone", 398], ["server", 536], ["server", 560], ["prop_checklist", 588]],
    "rooftop": [["sofa", 96], ["prop_telescope", 150], ["prop_planter", 186], ["plant", 232], ["plant", 398], ["prop_planter", 492], ["sofa", 540], ["plant", 598]],
}
PROP_SIZES = {  # atlas frame sizes, only used to draw the entity boxes in LDtk
    "reception": (52, 28), "prop_arcade": (24, 44), "plant": (16, 24), "sofa": (40, 24), "prop_planter": (40, 22),
    "floor_engineering": (38, 44), "prop_toolbox": (18, 14), "prop_server_wall": (44, 44), "floor_research": (40, 44),
    "prop_globe": (18, 30), "prop_bookshelf": (28, 44), "prop_checklist": (34, 44), "floor_testing": (44, 44),
    "prop_cone": (14, 16), "server": (22, 40), "prop_telescope": (32, 40), "coffee": (20, 32),
}
LAMPS = [72, 190, 440, 580]
SIGN_X = [ELEV_X - 76, ELEV_X + ELEV_W + 4]
COFFEE_X = [266, 354]


def builtin_layout(floors=FLOORS, world_w=WORLD_W, world_h=WORLD_H, elev_x=ELEV_X, elev_w=ELEV_W):
    """Same maths as layout() in office.js."""
    floor_h = (world_h - SKY - 4) // len(floors)
    out = []
    for i, f in enumerate(floors):
        bottom = world_h - 2 - i * floor_h
        top = bottom - floor_h
        left_count = math.ceil(f["desks"] / 2)
        desks = []
        for d in range(f["desks"]):
            left = d < left_count
            slot = d if left else d - left_count
            x = 32 + slot * 50 if left else 426 + slot * 50
            desks.append({"id": f"{f['id']}-{d}", "x": x, "y": bottom - 10})
        out.append({**f, "index": i, "top": top, "bottom": bottom, "backY": bottom - 18, "frontY": bottom - 7, "deskList": desks})
    return out


# ---- LDtk JSON building blocks ----
_uid = [0]


def uid():
    _uid[0] += 1
    return _uid[0]


def iid(key):
    return str(uuid.uuid5(NS, key))


SIDE_ENUM_UID = None


def field_def(identifier, kind, nullable=True):
    t = {"Int": "Int", "String": "String", "Color": "Color", "Side": "LocalEnum.Side"}[kind]
    return {
        "identifier": identifier, "__type": t, "type": f"F_{t}" if kind != "Side" else f"F_Enum({SIDE_ENUM_UID})",
        "uid": uid(), "isArray": False, "canBeNull": nullable,
        "allowOutOfLevelRef": True, "allowedRefs": "Any", "allowedRefsEntityUid": None, "allowedRefTags": [],
        "autoChainRef": True, "acceptFileTypes": None, "arrayMinLength": None, "arrayMaxLength": None,
        "defaultOverride": None, "doc": None, "editorAlwaysShow": False, "editorCutLongValues": True,
        "editorDisplayMode": "ValueOnly", "editorDisplayPos": "Above", "editorDisplayScale": 1,
        "editorLinkStyle": "StraightArrow", "editorShowInWorld": True, "editorTextPrefix": None,
        "editorTextSuffix": None, "exportToToc": False, "max": None, "min": None, "regex": None,
        "searchable": False, "symmetricalRef": False, "textLanguageMode": None, "tilesetUid": None,
        "useForSmartColor": False,
    }


ENTITY_SPECS = {
    # name: (width, height, colour, resizable, fields[(name, kind)], pivot)
    "Floor": (624, 64, "#314560", True, [("index", "Int"), ("id", "String"), ("label", "String"), ("title", "String"), ("color", "Color"), ("backLane", "Int"), ("frontLane", "Int")], (0, 0)),
    "Desk": (48, 20, "#8C5C38", False, [("id", "String"), ("floor", "String")], (0, 0)),
    "Lift": (56, 320, "#4A6280", True, [], (0, 0)),
    "LiftStop": (56, 4, "#FFE14D", True, [("floor", "String")], (0, 0)),
    "LiftLanding": (8, 8, "#FFE14D", False, [("floor", "String"), ("side", "Side")], (0.5, 0.5)),
    "BotSpawn": (16, 16, "#B6F25C", False, [("floor", "String")], (0.5, 1)),
    "Exit": (16, 16, "#FF7B7B", False, [("floor", "String")], (0.5, 1)),
    "Prop": (16, 24, "#A8B4BE", True, [("sprite", "String"), ("floor", "String")], (0, 1)),
    "CoffeeSpot": (20, 32, "#FFB15A", False, [("floor", "String"), ("side", "Side"), ("walkTo", "Int")], (0, 1)),
    "RoomLabel": (72, 16, "#F3E6C8", False, [("floor", "String"), ("text", "String")], (0, 0)),
    "Lamp": (12, 4, "#FFB15A", False, [("floor", "String")], (0, 0)),
    "Window": (36, 28, "#3EE0D0", True, [("floor", "String")], (0, 0)),
}

LAYER_ORDER = ["Markers", "Walkable", "FrontProps", "Props", "Signs", "Floors", "Walls", "Background"]


def build(name, floors_spec, *, world_w=WORLD_W, world_h=WORLD_H, elev_x=ELEV_X, elev_w=ELEV_W, dressing=None, coffee_x=None, lamps=None, sign_x=None, desk_lists=None):
    global SIDE_ENUM_UID
    _uid[0] = 0
    floors = builtin_layout(floors_spec, world_w, world_h, elev_x, elev_w)
    if desk_lists:
        for f in floors:
            f["deskList"] = desk_lists[f["id"]]
    dressing = DRESSING if dressing is None else dressing
    coffee_x = COFFEE_X if coffee_x is None else coffee_x
    lamps = LAMPS if lamps is None else lamps
    sign_x = [elev_x - 76, elev_x + elev_w + 4] if sign_x is None else sign_x

    side_uid = uid()
    SIDE_ENUM_UID = side_uid
    enums = [{
        "identifier": "Side", "uid": side_uid, "tags": [], "externalRelPath": None, "externalFileChecksum": None, "iconTilesetUid": None,
        "values": [{"id": "Left", "color": 0x3EE0D0, "tileId": None, "tileRect": None, "__tileSrcRect": None},
                   {"id": "Right", "color": 0xFFB15A, "tileId": None, "tileRect": None, "__tileSrcRect": None}],
    }]

    entity_defs = {}
    field_uids = {}
    entities_def = []
    for ename, (w, h, colour, resizable, fields, pivot) in ENTITY_SPECS.items():
        fds = []
        for fname, kind in fields:
            fd = field_def(fname, kind)
            fds.append(fd)
            field_uids[(ename, fname)] = (fd["uid"], fd["__type"])
        ed = {
            "identifier": ename, "uid": uid(), "width": w, "height": h, "color": colour,
            "pivotX": pivot[0], "pivotY": pivot[1], "resizableX": resizable, "resizableY": resizable,
            "fieldDefs": fds, "allowOutOfBounds": True, "exportToToc": False, "fillOpacity": 0.12 if ename in ("Floor", "Lift") else 0.5,
            "hollow": ename in ("Floor", "Lift"), "keepAspectRatio": False, "limitBehavior": "MoveLastOne", "limitScope": "PerLevel",
            "lineOpacity": 1, "maxCount": 0, "nineSliceBorders": [], "renderMode": "Rectangle", "showName": True,
            "tags": [], "tileOpacity": 1, "tileRenderMode": "FitInside", "tileId": None, "tilesetId": None, "tileRect": None,
            "doc": None,
        }
        entity_defs[ename] = ed
        entities_def.append(ed)

    layer_defs = {}
    layers_def = []
    for lname in LAYER_ORDER:
        kind = "Entities" if lname == "Markers" else "IntGrid" if lname == "Walkable" else "Tiles"
        ld = {
            "identifier": lname, "__type": kind, "type": kind, "uid": uid(), "gridSize": 16 if lname != "Markers" else 8,
            "displayOpacity": 1, "intGridValues": ([{"value": 1, "identifier": "front_lane", "color": "#B6F25C", "groupUid": 0, "tile": None},
                                                     {"value": 2, "identifier": "back_lane", "color": "#3EE0D0", "groupUid": 0, "tile": None},
                                                     {"value": 3, "identifier": "lift_shaft", "color": "#FFE14D", "groupUid": 0, "tile": None}] if kind == "IntGrid" else []),
            "intGridValuesGroups": [], "parallaxFactorX": 0, "parallaxFactorY": 0, "parallaxScaling": True,
            "pxOffsetX": 0, "pxOffsetY": 0, "autoRuleGroups": [], "canSelectWhenInactive": True, "excludedTags": [],
            "guideGridHei": 0, "guideGridWid": 0, "hideFieldsWhenInactive": False, "hideInList": False, "inactiveOpacity": 1,
            "renderInWorldView": True, "requiredTags": [], "tilePivotX": 0, "tilePivotY": 0, "uiFilterTags": [], "useAsyncRender": False,
            "tilesetDefUid": None, "autoSourceLayerDefUid": None, "autoTilesetDefUid": None, "biomeFieldUid": None,
            "uiColor": None, "doc": None,
        }
        layer_defs[lname] = ld
        layers_def.append(ld)

    # ---- entities ----
    ents = []
    counter = [0]

    def add(ename, x, y, w=None, h=None, **fields):
        ed = entity_defs[ename]
        w = ed["width"] if w is None else w
        h = ed["height"] if h is None else h
        px_x, px_y = ed["pivotX"], ed["pivotY"]
        counter[0] += 1
        fis = []
        for fname, value in fields.items():
            fu, ft = field_uids[(ename, fname)]
            real = [] if value is None else [{"id": "V_Int" if ft == "Int" else "V_String", "params": [value]}]
            fis.append({"__identifier": fname, "__type": ft, "__value": value, "defUid": fu, "realEditorValues": real})
        ents.append({
            "__identifier": ename, "__grid": [int(x // 8), int(y // 8)], "__pivot": [px_x, px_y], "__smartColor": ed["color"],
            "__tags": [], "__tile": None, "defUid": ed["uid"], "fieldInstances": fis, "height": int(h), "width": int(w),
            "iid": iid(f"{name}/{ename}/{counter[0]}"), "px": [int(round(x)), int(round(y))],
            "__worldX": int(round(x)), "__worldY": int(round(y)),
        })

    centre = elev_x + elev_w / 2
    for f in floors:
        add("Floor", 8, f["top"], world_w - 16, f["bottom"] - f["top"], index=f["index"], id=f["id"], label=f["label"],
            title=f["title"], color=f["color"], backLane=f["bottom"] - f["backY"], frontLane=f["bottom"] - f["frontY"])
        for d in f["deskList"]:
            add("Desk", d["x"], d["y"] - 16, id=d["id"], floor=f["id"])
        add("LiftStop", elev_x, f["frontY"] - 2, elev_w, 4, floor=f["id"])
        add("LiftLanding", elev_x - 22, f["frontY"], floor=f["id"], side="Left")
        add("LiftLanding", elev_x + elev_w + 22, f["frontY"], floor=f["id"], side="Right")
        for sx in sign_x:
            add("RoomLabel", sx, f["top"] + 3, floor=f["id"], text=f["label"])
        for lx in lamps:
            add("Lamp", lx, f["top"] + 3, floor=f["id"])
        for wx in ((84, 476) if f["index"] % 2 else (134, 526)):
            hgt = max(22, min(36, (f["bottom"] - f["top"]) - 36))
            add("Window", wx, f["top"] + 12, 36, hgt, floor=f["id"])
        for sprite, x in dressing.get(f["id"], []):
            pw, ph = PROP_SIZES.get(sprite, (16, 24))
            add("Prop", x, f["bottom"] - 13, pw, ph, sprite=sprite, floor=f["id"])
        for k, x in enumerate(coffee_x):
            side = "Left" if x + 10 < centre else "Right"
            add("CoffeeSpot", x, f["bottom"] - 13, floor=f["id"], side=side, walkTo=(250 if side == "Left" else 388))
    top_of_building = floors[-1]["top"]
    add("Lift", elev_x, top_of_building, elev_w, (world_h - 2) - top_of_building)
    lobby = floors[0]
    add("BotSpawn", elev_x - 22, lobby["frontY"], floor=lobby["id"])
    add("Exit", -20, lobby["frontY"], floor=lobby["id"])

    # ---- IntGrid ----
    gs = 16
    cw, ch = math.ceil(world_w / gs), math.ceil(world_h / gs)
    grid = [0] * (cw * ch)

    def mark(x, y, value):
        cx, cy = int(x // gs), int(y // gs)
        if 0 <= cx < cw and 0 <= cy < ch:
            grid[cy * cw + cx] = value

    for f in floors:
        for x in range(16, world_w - 16, 4):
            if elev_x <= x < elev_x + elev_w:
                continue
            mark(x, f["frontY"], 1)
            mark(x, f["backY"], 2)
        for y in range(f["top"], f["bottom"], 4):
            mark(elev_x + elev_w / 2, y, 3)

    def layer_instance(lname):
        ld = layer_defs[lname]
        g = ld["gridSize"]
        return {
            "__identifier": lname, "__type": ld["type"], "__cWid": math.ceil(world_w / g), "__cHei": math.ceil(world_h / g),
            "__gridSize": g, "__opacity": 1, "__pxTotalOffsetX": 0, "__pxTotalOffsetY": 0, "iid": iid(f"{name}/layer/{lname}"),
            "layerDefUid": ld["uid"], "levelId": 0, "pxOffsetX": 0, "pxOffsetY": 0, "visible": True, "seed": 1234567,
            "autoLayerTiles": [], "gridTiles": [], "entityInstances": ents if lname == "Markers" else [],
            "intGridCsv": grid if lname == "Walkable" else [], "optionalRules": [], "overrideTilesetUid": None,
            "__tilesetDefUid": None, "__tilesetRelPath": None,
        }

    level = {
        "identifier": "Office", "iid": iid(f"{name}/level"), "uid": 0, "worldX": 0, "worldY": 0, "worldDepth": 0,
        "pxWid": world_w, "pxHei": world_h, "__bgColor": "#050814", "bgColor": None, "useAutoIdentifier": False,
        "bgRelPath": None, "bgPos": None, "bgPivotX": 0.5, "bgPivotY": 0.5, "__smartColor": "#ADADB5", "__bgPos": None,
        "externalRelPath": None, "fieldInstances": [], "layerInstances": [layer_instance(n) for n in LAYER_ORDER],
        "__neighbours": [],
    }
    project = {
        "__header__": {"fileType": "LDtk Project JSON", "app": "LDtk", "doc": "https://ldtk.io/json",
                       "schema": "https://ldtk.io/files/JSON_SCHEMA.json", "appAuthor": "Sebastien 'deepnight' Benard",
                       "appVersion": "1.5.3", "url": "https://ldtk.io"},
        "iid": iid(f"{name}/project"), "jsonVersion": "1.5.3", "appBuildId": 473703, "nextUid": _uid[0] + 1,
        "identifierStyle": "Free", "toc": [], "worldLayout": "Free", "worldGridWidth": world_w, "worldGridHeight": world_h,
        "defaultLevelWidth": world_w, "defaultLevelHeight": world_h, "defaultPivotX": 0, "defaultPivotY": 0,
        "defaultGridSize": 16, "defaultEntityWidth": 16, "defaultEntityHeight": 16, "bgColor": "#40465B",
        "defaultLevelBgColor": "#050814", "minifyJson": False, "externalLevels": False, "exportTiled": False,
        "simplifiedExport": False, "imageExportMode": "None", "exportLevelBg": True, "pngFilePattern": None,
        "backupOnSave": False, "backupLimit": 10, "backupRelPath": None, "levelNamePattern": "Level_%idx",
        "tutorialDesc": None, "customCommands": [], "flags": [],
        "defs": {"layers": layers_def, "entities": entities_def, "tilesets": [], "enums": enums, "externalEnums": [], "levelFields": []},
        "levels": [level], "worlds": [], "dummyWorldIid": iid(f"{name}/world"),
    }
    return project


def six_floors():
    floors = [
        {"id": "lobby", "label": "LOBBY", "title": "Lobby", "desks": 3, "color": "#f3e6c8"},
        {"id": "engineering", "label": "ENGINEERING", "title": "Engineering", "desks": 4, "color": "#ffb15a"},
        {"id": "research", "label": "RESEARCH", "title": "Research", "desks": 4, "color": "#3ee0d0"},
        {"id": "testing", "label": "TESTING", "title": "Testing", "desks": 3, "color": "#b6f25c"},
        {"id": "library", "label": "LIBRARY", "title": "Library", "desks": 2, "color": "#d6dee4"},
        {"id": "rooftop", "label": "ROOFTOP", "title": "Rooftop", "desks": 2, "color": "#d6dee4"},
    ]
    dressing = {
        "lobby": DRESSING["lobby"], "engineering": DRESSING["engineering"], "research": DRESSING["research"],
        "testing": DRESSING["testing"], "library": [["prop_bookshelf", 180], ["plant", 232], ["prop_bookshelf", 398], ["plant", 580]],
        "rooftop": DRESSING["rooftop"],
    }
    # Desks: left wing from x 32, right wing ends at x 574 (desk right edge), 50 apart.
    lists = {}
    for f in floors:
        n = f["desks"]
        left = math.ceil(n / 2)
        right = n - left
        items = [{"id": f"{f['id']}-{d}", "x": 32 + d * 50} for d in range(left)]
        items += [{"id": f"{f['id']}-{left + k}", "x": 526 - (right - 1 - k) * 50} for k in range(right)]
        lists[f["id"]] = items
    return floors, dressing, lists


def main():
    OUT.mkdir(exist_ok=True)
    default = build("office-default", FLOORS)
    (OUT / "office-default.ldtk").write_text(json.dumps(default, indent=1) + "\n")
    floors, dressing, lists = six_floors()
    # fill desk y from the floor bottoms
    layout = builtin_layout(floors)
    for f in layout:
        for d in lists[f["id"]]:
            d["y"] = f["bottom"] - 10
    six = build("test-6floors", floors, dressing=dressing, desk_lists=lists)
    (OUT / "test-6floors.ldtk").write_text(json.dumps(six, indent=1) + "\n")
    print("wrote", OUT / "office-default.ldtk", "and", OUT / "test-6floors.ldtk")


if __name__ == "__main__":
    main()
