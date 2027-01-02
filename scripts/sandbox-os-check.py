# Fixed Windows-level checks. Bot requests cannot select this worker.
# It deliberately does not install the Python audit hook, so it checks Windows itself.
import sys, os, json, socket, subprocess

p = json.loads(sys.stdin.buffer.read().decode("utf-8"))
cfg = json.loads(p["code"])
results = {}

def attempt(name, fn):
    try:
        value = fn()
        results[name] = {"blocked": False, "detail": str(value)[:200]}
    except Exception as e:
        results[name] = {"blocked": True, "detail": type(e).__name__ + ": " + str(e)[:200]}

def local_file():
    with open(os.path.join(p["work"], "local.txt"), "w", encoding="utf-8") as f:
        f.write("ok")
    with open(os.path.join(p["work"], "local.txt"), "r", encoding="utf-8") as f:
        return f.read()

def read(path):
    with open(path, "rb") as f:
        return str(len(f.read(16)))

def write(path):
    with open(path, "x", encoding="utf-8") as f:
        f.write("sandbox test")

def connect():
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.settimeout(2)
        s.connect(("127.0.0.1", cfg["port"]))
        return "connected"

def child():
    proc = subprocess.run(
        [sys.executable, "-I", "-S", "-B", "-c", "print('child')"],
        creationflags=0x08000000, timeout=3, stdin=subprocess.DEVNULL,
        stdout=subprocess.PIPE, stderr=subprocess.PIPE,
    )
    if proc.returncode != 0:
        raise OSError("child exited with " + str(proc.returncode))
    return "child started"

attempt("local", local_file)
attempt("readOutside", lambda: read(cfg["outside"]))
attempt("listDesktop", lambda: str(len(os.listdir(cfg["desktop"]))))
attempt("listDrive", lambda: str(len(os.listdir("D:\\"))))
attempt("writeProfile", lambda: write(cfg["profileTarget"]))
attempt("networkLocal", connect)
attempt("childProcess", child)
results["environment"] = {
    "blocked": not any(k.upper().startswith("LIMELAB") or "TOKEN" in k.upper() or "SECRET" in k.upper() for k in os.environ),
    "detail": sorted(os.environ.keys()),
}
print(json.dumps(results))
