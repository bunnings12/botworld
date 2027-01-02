# Runs inside the Windows AppContainer. The audit hook is an extra layer, not the only boundary.
import sys, os, io, json, builtins, ast, types, traceback, stat

_payload = json.loads(sys.stdin.buffer.read().decode("utf-8"))
_code = _payload["code"]
_work = os.path.realpath(_payload["work"])

import importlib

_ALLOWED = (
    "math", "cmath", "decimal", "fractions", "statistics", "random",
    "itertools", "functools", "collections", "heapq", "bisect",
    "datetime", "time", "json", "re", "string", "textwrap", "hashlib",
    "array", "copy", "enum", "dataclasses", "typing", "pathlib",
    "base64", "zlib", "struct", "csv", "io",
)
_mods = {name: importlib.import_module(name) for name in _ALLOWED}

# Make sure imports that these modules do lazily are already available.
try:
    importlib.import_module("encodings.utf_8")
    importlib.import_module("encodings.ascii")
    importlib.import_module("encodings.cp1252")
    importlib.import_module("encodings.latin_1")
except Exception:
    pass

_real_open = builtins.open
_os_open_flags = os.O_WRONLY | os.O_RDWR | os.O_CREAT | os.O_TRUNC | os.O_APPEND
_join, _abspath, _realpath, _normcase = os.path.join, os.path.abspath, os.path.realpath, os.path.normcase
_fsdecode = os.fsdecode
_Fspath = os.PathLike

def _deny(what):
    raise PermissionError("Sandbox blocked: " + str(what))

def _normal(p):
    if isinstance(p, int):
        _deny("file descriptors")
    if not isinstance(p, (str, bytes, _Fspath)):
        _deny("invalid file path")
    s = _fsdecode(os.fspath(p))
    if "\x00" in s:
        _deny("invalid file path")
    if s.startswith(("\\\\", "//")):
        _deny("network or device path")
    # Reject alternate data streams and drive-relative paths on Windows.
    drive, tail = os.path.splitdrive(s)
    if ":" in tail:
        _deny("alternate data stream")
    if drive and not (tail.startswith("\\") or tail.startswith("/")):
        _deny("drive-relative path")
    full = s if os.path.isabs(s) else _join(_work, s)
    return _realpath(_abspath(full))

def _inside(p):
    full = _normal(p)
    a, b = _normcase(full), _normcase(_work)
    try:
        ok = os.path.commonpath([a, b]) == b
    except ValueError:
        ok = False
    if not ok:
        _deny("access outside the working folder")
    return full

def _check_path(p):
    if p is None:
        return
    _inside(p)

_DENY_PREFIX = (
    "socket.", "subprocess.", "ctypes.", "winreg.", "_winapi.", "mmap.",
    "sqlite3.", "webbrowser.", "urllib.", "http.client.", "ftplib.",
    "smtplib.", "poplib.", "imaplib.", "telnetlib.", "pickle.",
    "cpython.", "os.exec", "os.spawn", "os.fork", "os.posix_spawn",
    "msvcrt.", "winreg", "marshal.", "sys._getframe",
)
_DENY_EXACT = {
    "os.system", "os.startfile", "os.startfile/2", "os.kill", "os.killpg",
    "os.symlink", "os.link", "os.add_dll_directory", "os.putenv", "os.unsetenv",
    "os.chdir", "os.chroot", "sys.settrace", "sys.setprofile", "sys.set_asyncgen_hooks",
    "sys._current_frames", "sys.addaudithook", "gc.get_objects", "gc.get_referrers",
    "gc.get_referents", "builtins.input", "object.__getattr__",
    "function.__new__", "code.__new__", "object.__getattr_new__",
    "os.forkpty", "pty.spawn", "signal.pthread_kill", "faulthandler.read_fault",
    "tempfile.mktemp", "shutil.unpack_archive", "shutil.make_archive",
}
# Normal attribute access and function creation are not forbidden.
_DENY_EXACT -= {"object.__getattr__", "object.__getattr_new__", "function.__new__", "code.__new__"}

_ONE = {
    "os.listdir", "os.scandir", "os.remove", "os.rmdir", "os.mkdir",
    "os.chmod", "os.chown", "os.utime", "os.truncate", "glob.glob",
    "glob.glob/2", "pathlib.Path.glob", "pathlib.Path.rglob",
    "pathlib.Path.walk", "pathlib.Path.expanduser",
}
_TWO = {"os.rename", "shutil.copyfile", "shutil.copymode", "shutil.copystat",
        "shutil.copytree", "shutil.move", "shutil.rmtree"}

def _audit(event, args):
    if event == "open":
        path, mode, flags = args
        _inside(path)
        return
    if event in _DENY_EXACT or event.startswith(_DENY_PREFIX):
        _deny(event)
    if event in _ONE:
        if args:
            _check_path(args[0])
        return
    if event in _TWO:
        _check_path(args[0])
        if len(args) > 1 and args[1] is not None and event != "shutil.rmtree":
            _check_path(args[1])
        return
    if event == "import":
        name = str(args[0]).split(".")[0]
        if name not in _ALLOWED and name not in sys.modules:
            _deny("import " + str(args[0]))

# Expose only selected public members; never pass a whole live module to user code.
_HIDDEN_NAMES = {
    "os", "sys", "nt", "posix", "subprocess", "ctypes", "builtins", "importlib",
    "gc", "inspect", "codecs", "io", "socket", "winreg", "traceback",
    "warnings", "linecache", "pickle", "marshal", "shutil", "tempfile",
}
_BLOCK_ATTR = {
    "format", "format_map", "mro", "gi_frame", "gi_code", "gi_yieldfrom",
    "cr_frame", "cr_code", "cr_await", "ag_frame", "ag_code", "ag_await",
    "f_globals", "f_locals", "f_builtins", "f_back", "f_code", "f_trace",
    "co_code", "co_consts", "tb_frame", "tb_next", "func_globals",
    "parser", "ntpath", "ospath", "Formatter", "get_field", "vformat", "attrgetter", "methodcaller",
}

def _public_module(name, mod):
    data = {}
    for key in dir(mod):
        if key.startswith("_") or key in _HIDDEN_NAMES or key in _BLOCK_ATTR:
            continue
        try:
            value = getattr(mod, key)
        except Exception:
            continue
        if isinstance(value, types.ModuleType):
            continue
        data[key] = value
    return types.SimpleNamespace(**data)

_exports = {name: _public_module(name, mod) for name, mod in _mods.items()}

# Narrow the broader modules to useful, safe functions.
def _subset(name, names):
    mod = _mods[name]
    _exports[name] = types.SimpleNamespace(**{n: getattr(mod, n) for n in names if hasattr(mod, n)})

_subset("io", ["StringIO", "BytesIO"])
_subset("functools", ["reduce", "partial", "lru_cache", "cache", "cmp_to_key", "wraps", "total_ordering"])
_subset("dataclasses", ["dataclass", "field", "asdict", "astuple", "replace", "is_dataclass", "fields"])
_subset("hashlib", ["md5", "sha1", "sha224", "sha256", "sha384", "sha512", "sha3_256", "sha3_512", "blake2b", "blake2s", "new", "file_digest"])

def _listdir(p="."):
    return [os.fspath(x) for x in os.listdir(_inside(p))]

_exports["os"] = types.SimpleNamespace(
    listdir=_listdir,
    mkdir=lambda p: os.mkdir(_inside(p)),
    remove=lambda p: os.remove(_inside(p)),
    getcwd=lambda: _work,
    sep=os.sep,
    path=types.SimpleNamespace(
        join=os.path.join, basename=os.path.basename, dirname=os.path.dirname,
        splitext=os.path.splitext, split=os.path.split,
        exists=lambda p: os.path.exists(_inside(p)),
        isfile=lambda p: os.path.isfile(_inside(p)),
        isdir=lambda p: os.path.isdir(_inside(p)),
        getsize=lambda p: os.path.getsize(_inside(p)),
    ),
)
for _name in ("system", "popen", "startfile", "fork", "execv", "execve", "spawnv", "spawnl", "kill"):
    def _forbidden(*args, _event="os." + _name, **kwargs):
        _deny(_event)
    setattr(_exports["os"], _name, _forbidden)
_exports["os.path"] = _exports["os"].path

def _import(name, globals=None, locals=None, fromlist=(), level=0):
    if level or name not in _exports:
        _deny("import " + str(name))
    if fromlist:
        for item in fromlist:
            if item == "*":
                continue
            if item.startswith("_"):
                _deny("private import")
    if name == "os.path" and not fromlist:
        return _exports["os"]
    return _exports[name]

def _getattr(obj, name, *default):
    if not isinstance(name, str) or name.startswith("_") or name in _BLOCK_ATTR:
        _deny("attribute access")
    value = getattr(obj, name, *default)
    if isinstance(value, types.ModuleType):
        _deny("module attribute access")
    return value

def _setattr(obj, name, value):
    if not isinstance(name, str) or name.startswith("_") or name in _BLOCK_ATTR:
        _deny("attribute assignment")
    setattr(obj, name, value)

def _check_tree(tree):
    for node in ast.walk(tree):
        if isinstance(node, (ast.Import, ast.ImportFrom)):
            if isinstance(node, ast.Import):
                names = [a.name for a in node.names]
            else:
                if node.level:
                    _deny("relative import")
                names = [node.module or ""]
                for a in node.names:
                    if a.name.startswith("_") or a.name in _BLOCK_ATTR:
                        _deny("private import")
            for name in names:
                if name not in _exports:
                    _deny("import " + name)
        elif isinstance(node, ast.Attribute):
            if node.attr.startswith("_") or node.attr in _BLOCK_ATTR:
                _deny("attribute " + node.attr)
        elif isinstance(node, ast.Name):
            if node.id.startswith("__"):
                _deny("name " + node.id)
        elif isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
            if node.name.startswith("__"):
                _deny("name " + node.name)
        elif isinstance(node, ast.MatchClass):
            for a in node.kwd_attrs:
                if a.startswith("_") or a in _BLOCK_ATTR:
                    _deny("attribute " + a)
        elif isinstance(node, (ast.Global, ast.Nonlocal)):
            for a in node.names:
                if a.startswith("__"):
                    _deny("name " + a)

def _open(file, mode="r", buffering=-1, encoding=None, errors=None, newline=None):
    return _real_open(_inside(file), mode, buffering, encoding, errors, newline)

_SAFE = """
abs all any ascii bin bool bytearray bytes callable chr classmethod complex dict divmod
enumerate filter float format frozenset hasattr hash hex id int isinstance issubclass iter
len list map max min next object oct ord pow print property range repr reversed round
set slice sorted staticmethod str sum super tuple type zip
ArithmeticError AssertionError AttributeError BaseException EOFError Exception
FileExistsError FileNotFoundError FloatingPointError ImportError IndexError IsADirectoryError
KeyError KeyboardInterrupt LookupError MemoryError ModuleNotFoundError NameError
NotADirectoryError NotImplementedError OSError OverflowError PermissionError RuntimeError
StopIteration StopAsyncIteration SyntaxError SystemExit TimeoutError TypeError
UnicodeDecodeError UnicodeEncodeError UnicodeError ValueError ZeroDivisionError
NotImplemented Ellipsis
""".split()

_b = {n: getattr(builtins, n) for n in _SAFE}
# 'type' with three arguments could create classes; harmless enough, but keep one-argument use.
def _type(obj, *rest):
    if rest:
        _deny("dynamic type creation")
    return type(obj)

def _hasattr(obj, name):
    try:
        _getattr(obj, name)
        return True
    except AttributeError:
        return False

_b.update({
    "__import__": _import, "__build_class__": builtins.__build_class__,
    "__name__": "builtins", "open": _open, "getattr": _getattr,
    "setattr": _setattr, "hasattr": _hasattr, "type": _type,
})

class _EnumSafe:
    pass

# typing and enum can expose other modules through submodules; public wrappers removed those.
sys.stdout.reconfigure(encoding="utf-8", errors="replace", line_buffering=True)
sys.stderr.reconfigure(encoding="utf-8", errors="replace", line_buffering=True)

_exit = 0
try:
    _tree = ast.parse(_code, filename="<bot-code>", mode="exec")
    _check_tree(_tree)
    _compiled = compile(_tree, "<bot-code>", "exec")
    _g = {"__builtins__": _b, "__name__": "__main__"}
    os.chdir(_work)
    sys.addaudithook(_audit)
    exec(_compiled, _g, _g)
except SystemExit as e:
    if e.code is None:
        _exit = 0
    elif isinstance(e.code, int):
        _exit = e.code
    else:
        print(str(e.code), file=sys.stderr)
        _exit = 1
except BaseException as e:
    tb = e.__traceback__
    lines = [f for f in traceback.extract_tb(tb) if f.filename == "<bot-code>"]
    if lines:
        print("Traceback (bot code):", file=sys.stderr)
        for f in lines[-8:]:
            print(f'  line {f.lineno}, in {f.name}', file=sys.stderr)
    if isinstance(e, SyntaxError) and e.lineno:
        print(f"  line {e.lineno}", file=sys.stderr)
    print(type(e).__name__ + ": " + str(e), file=sys.stderr)
    _exit = 1

sys.stdout.flush()
sys.stderr.flush()
os._exit(_exit & 255)
