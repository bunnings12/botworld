"""CAD Tester check script (deterministic, no model).

Runs a CAD Builder's CadQuery script, checks that it builds a valid solid, measures the
bounding box and compares it with the spec, and writes report.md and report.json.

Usage (with the CadQuery venv python):
  python cad_check.py --job <workshop/cad/job-folder> [--script part.py] [--spec spec.json] [--timeout 120]

Spec (spec.json in the job folder, or --spec):
  { "bbox_mm": [x, y, z], "tolerance_mm": 0.5, "any_orientation": false,
    "solids": 1, "min_volume_mm3": 0, "result": "result" }
Only bbox_mm is required for the size check; without a spec the size check is "not checked".

The script must leave the finished part in a variable named "result" (or the spec's "result"),
or define build() returning it. Exit code 0 = PASS, 1 = FAIL, 2 = could not run the check.
"""
import argparse
import json
import math
import os
import runpy
import sys
import time
import traceback

HERE = os.path.dirname(os.path.abspath(__file__))
WORKSHOP = os.path.normcase(os.path.abspath(os.path.join(HERE, "..", "workshop", "cad")))


def inside_workshop(path):
    full = os.path.normcase(os.path.abspath(path))
    return full == WORKSHOP or full.startswith(WORKSHOP + os.sep)


def shape_of(obj):
    if obj is None:
        return None
    if hasattr(obj, "toCompound") and not hasattr(obj, "BoundingBox"):
        try:
            return obj.toCompound()
        except Exception:
            pass
    if hasattr(obj, "val") and not hasattr(obj, "BoundingBox"):
        try:
            return obj.val()
        except Exception:
            return None
    return obj


def measure(shape):
    bb = shape.BoundingBox()
    solids = shape.Solids() if hasattr(shape, "Solids") else []
    return {
        "bbox_mm": [round(bb.xlen, 3), round(bb.ylen, 3), round(bb.zlen, 3)],
        "volume_mm3": round(float(shape.Volume()), 3) if hasattr(shape, "Volume") else None,
        "solids": len(solids),
        "valid": bool(shape.isValid()) if hasattr(shape, "isValid") else None,
    }


def run_builder(script, result_name):
    """Runs the builder script in this process and returns its result object."""
    old_argv = sys.argv
    sys.argv = [script]
    cwd = os.getcwd()
    folder = os.path.dirname(script)
    try:
        os.chdir(folder)
        sys.path.insert(0, folder)
        namespace = runpy.run_path(script, run_name="__cad_builder__")
    finally:
        sys.argv = old_argv
        os.chdir(cwd)
    if result_name in namespace:
        return namespace[result_name], None
    if callable(namespace.get("build")):
        return namespace["build"](), None
    for alt in ("result", "part", "model", "assembly", "show_object"):
        if alt in namespace and alt != "show_object":
            return namespace[alt], "used variable '%s' instead of '%s'" % (alt, result_name)
    return None, "the script defines no '%s' variable and no build() function" % result_name


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--job", required=True)
    parser.add_argument("--script", default=None)
    parser.add_argument("--spec", default=None)
    parser.add_argument("--timeout", type=float, default=120)
    parser.add_argument("--child", action="store_true", help=argparse.SUPPRESS)
    args = parser.parse_args()

    job = os.path.abspath(args.job)
    if not args.child:
        return parent(args, job)

    checks = []
    report = {"job": job, "script": None, "spec": None, "measured": None, "checks": checks, "verdict": "FAIL"}

    def check(name, ok, measured="", expected="", source=""):
        checks.append({"check": name, "result": "PASS" if ok else "FAIL", "measured": measured, "expected": expected, "source": source})
        return ok

    script = os.path.abspath(args.script) if args.script else None
    if script is None:
        candidates = sorted(
            (os.path.join(job, n) for n in os.listdir(job) if n.lower().endswith(".py")),
            key=lambda p: os.path.getmtime(p),
        ) if os.path.isdir(job) else []
        script = candidates[-1] if candidates else None
    report["script"] = script
    if not script or not os.path.isfile(script):
        check("Script found", False, "none", "a .py script in the job folder", job)
        return finish(report, job, 1)
    if not inside_workshop(script):
        check("Script inside workshop", False, script, WORKSHOP, "workshop rule")
        return finish(report, job, 1)

    spec = None
    spec_path = args.spec or os.path.join(job, "spec.json")
    if os.path.isfile(spec_path):
        try:
            with open(spec_path, encoding="utf-8-sig") as fh:
                spec = json.load(fh)
            report["spec"] = spec
        except Exception as error:
            check("Spec readable", False, str(error), "valid JSON", spec_path)
            return finish(report, job, 1)

    try:
        import cadquery  # noqa: F401
        report["cadquery"] = getattr(cadquery, "__version__", "?")
    except Exception as error:
        check("CadQuery available", False, str(error), "cadquery importable", sys.executable)
        return finish(report, job, 2)

    started = time.time()
    try:
        obj, note = run_builder(script, (spec or {}).get("result", "result"))
    except BaseException:
        check("Script runs", False, traceback.format_exc(limit=6).strip()[-1200:], "no error", script)
        return finish(report, job, 1)
    report["seconds"] = round(time.time() - started, 2)
    check("Script runs", True, "finished in %.2f s" % report["seconds"], "no error", script)
    shape = shape_of(obj)
    if shape is None or not hasattr(shape, "BoundingBox"):
        check("Script builds a part", False, note or "no result object", "a CadQuery result", script)
        return finish(report, job, 1)
    try:
        m = measure(shape)
    except Exception as error:
        check("Script builds a part", False, str(error), "measurable solid", script)
        return finish(report, job, 1)
    report["measured"] = m
    check("Script builds a part", True, note or "result found", "a CadQuery result", script)
    check("Geometry valid", m["valid"] is True and m["solids"] >= 1 and (m["volume_mm3"] or 0) > 0,
          "valid=%s, solids=%s, volume=%s mm3" % (m["valid"], m["solids"], m["volume_mm3"]),
          "valid closed solid with volume above 0", "CadQuery")

    if spec and spec.get("solids") is not None:
        check("Number of solids", m["solids"] == int(spec["solids"]), m["solids"], spec["solids"], os.path.basename(spec_path))

    if spec and spec.get("bbox_mm"):
        expected = [float(v) for v in spec["bbox_mm"]]
        tol = float(spec.get("tolerance_mm", 0.5))
        got = list(m["bbox_mm"])
        if spec.get("any_orientation"):
            got, expected_cmp = sorted(got), sorted(expected)
        else:
            expected_cmp = expected
        ok = len(expected) == 3 and all(abs(g - e) <= tol for g, e in zip(got, expected_cmp))
        check("Bounding box vs spec", ok, " x ".join("%g" % v for v in got) + " mm",
              " x ".join("%g" % v for v in expected_cmp) + " mm (+/- %g)" % tol, os.path.basename(spec_path))
    else:
        checks.append({"check": "Bounding box vs spec", "result": "NOT CHECKED", "measured": " x ".join("%g" % v for v in m["bbox_mm"]) + " mm",
                       "expected": "no bbox_mm in spec", "source": spec_path if spec else "no spec.json"})

    report["verdict"] = "PASS" if all(c["result"] != "FAIL" for c in checks) else "FAIL"
    return finish(report, job, 0 if report["verdict"] == "PASS" else 1)


def finish(report, job, code):
    report["exitCode"] = code
    try:
        os.makedirs(job, exist_ok=True)
        with open(os.path.join(job, "report.json"), "w", encoding="utf-8") as fh:
            json.dump(report, fh, indent=2)
        with open(os.path.join(job, "report.md"), "w", encoding="utf-8") as fh:
            fh.write(markdown(report))
    except Exception as error:
        print("Could not write the report: %s" % error, file=sys.stderr)
    print(json.dumps(report))
    return code


def markdown(report):
    lines = ["# CAD Tester report: %s" % os.path.basename(report["job"]), "",
             "**Verdict: %s**" % report["verdict"], "",
             "- Script: %s" % (report.get("script") or "none"),
             "- CadQuery: %s" % report.get("cadquery", "not loaded"), ""]
    lines += ["| Check | Result | Measured | Expected | Source |", "| --- | --- | --- | --- | --- |"]
    for c in report["checks"]:
        cell = lambda v: str(v).replace("|", "/").replace("\n", " ")
        lines.append("| %s | %s | %s | %s | %s |" % (cell(c["check"]), c["result"], cell(c["measured"]), cell(c["expected"]), cell(c["source"])))
    lines += ["", "Checked by the fixed script scripts/cad_check.py. Overlaps, site-fit and render review are not part of this check yet."]
    return "\n".join(lines) + "\n"


def parent(args, job):
    """Runs the check in a child process so a hanging script can be stopped."""
    import subprocess
    if not os.path.isdir(job) and not (args.script and os.path.isfile(args.script)):
        print(json.dumps({"verdict": "FAIL", "error": "job folder not found: %s" % job}))
        return 1
    cmd = [sys.executable, os.path.abspath(__file__), "--child", "--job", job]
    if args.script:
        cmd += ["--script", args.script]
    if args.spec:
        cmd += ["--spec", args.spec]
    try:
        done = subprocess.run(cmd, capture_output=True, text=True, timeout=args.timeout)
    except subprocess.TimeoutExpired:
        report = {"job": job, "script": args.script, "checks": [{"check": "Script runs", "result": "FAIL", "measured": "timed out after %g s" % args.timeout, "expected": "finishes", "source": "timeout"}], "verdict": "FAIL"}
        return finish(report, job, 1)
    sys.stdout.write(done.stdout)
    if done.returncode not in (0, 1) and not done.stdout.strip():
        report = {"job": job, "script": args.script, "checks": [{"check": "Checker runs", "result": "FAIL", "measured": (done.stderr or "").strip()[-1200:], "expected": "checker finishes", "source": "cad_check.py"}], "verdict": "FAIL"}
        return finish(report, job, 2)
    if done.stderr.strip():
        sys.stderr.write(done.stderr[-2000:])
    return done.returncode


if __name__ == "__main__":
    sys.exit(main())
