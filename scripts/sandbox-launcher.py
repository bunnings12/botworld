# Trusted launcher for LimeLabs. Never executes bot code in this process.
import os, sys, json, time, subprocess, shutil, ctypes as C
from ctypes import wintypes as W

HERE = os.path.dirname(os.path.abspath(__file__))
APP_NAME = "LimeLabs.PythonSandbox"
NO_WINDOW = 0x08000000

if os.name != "nt":
    print(json.dumps({"ok": False, "status": "isolation_error", "exitCode": None,
                      "stdout": "", "stderr": "The LimeLabs sandbox requires Windows and refuses to run without it."}))
    sys.exit(0)

k32 = C.WinDLL("kernel32", use_last_error=True)
adv = C.WinDLL("advapi32", use_last_error=True)
ue = C.WinDLL("userenv", use_last_error=True)

SIZE_T = C.c_size_t
HANDLE = C.c_void_p
LPVOID = C.c_void_p
DWORD = W.DWORD
BOOL = W.BOOL
ULONGLONG = C.c_ulonglong

def api(dll, name, restype, *args):
    f = getattr(dll, name)
    f.restype = restype
    f.argtypes = list(args)
    return f

class SA(C.Structure):
    _fields_ = [("nLength", DWORD), ("lpSecurityDescriptor", LPVOID), ("bInheritHandle", BOOL)]

class STARTUPINFO(C.Structure):
    _fields_ = [
        ("cb", DWORD), ("lpReserved", W.LPWSTR), ("lpDesktop", W.LPWSTR), ("lpTitle", W.LPWSTR),
        ("dwX", DWORD), ("dwY", DWORD), ("dwXSize", DWORD), ("dwYSize", DWORD),
        ("dwXCountChars", DWORD), ("dwYCountChars", DWORD), ("dwFillAttribute", DWORD),
        ("dwFlags", DWORD), ("wShowWindow", W.WORD), ("cbReserved2", W.WORD),
        ("lpReserved2", C.POINTER(C.c_ubyte)), ("hStdInput", HANDLE),
        ("hStdOutput", HANDLE), ("hStdError", HANDLE)]

class STARTUPINFOEX(C.Structure):
    _fields_ = [("StartupInfo", STARTUPINFO), ("lpAttributeList", LPVOID)]

class PROCESS_INFORMATION(C.Structure):
    _fields_ = [("hProcess", HANDLE), ("hThread", HANDLE), ("dwProcessId", DWORD), ("dwThreadId", DWORD)]

class SID_ATTR(C.Structure):
    _fields_ = [("Sid", LPVOID), ("Attributes", DWORD)]

class SECURITY_CAPABILITIES(C.Structure):
    _fields_ = [("AppContainerSid", LPVOID), ("Capabilities", C.POINTER(SID_ATTR)),
                ("CapabilityCount", DWORD), ("Reserved", DWORD)]

class BASIC_LIMIT(C.Structure):
    _fields_ = [("PerProcessUserTimeLimit", C.c_longlong), ("PerJobUserTimeLimit", C.c_longlong),
                ("LimitFlags", DWORD), ("MinimumWorkingSetSize", SIZE_T),
                ("MaximumWorkingSetSize", SIZE_T), ("ActiveProcessLimit", DWORD),
                ("Affinity", SIZE_T), ("PriorityClass", DWORD), ("SchedulingClass", DWORD)]

class IO_COUNTERS(C.Structure):
    _fields_ = [(n, ULONGLONG) for n in (
        "ReadOperationCount", "WriteOperationCount", "OtherOperationCount",
        "ReadTransferCount", "WriteTransferCount", "OtherTransferCount")]

class EXT_LIMIT(C.Structure):
    _fields_ = [("BasicLimitInformation", BASIC_LIMIT), ("IoInfo", IO_COUNTERS),
                ("ProcessMemoryLimit", SIZE_T), ("JobMemoryLimit", SIZE_T),
                ("PeakProcessMemoryUsed", SIZE_T), ("PeakJobMemoryUsed", SIZE_T)]

class ACCOUNTING(C.Structure):
    _fields_ = [("TotalUserTime", C.c_longlong), ("TotalKernelTime", C.c_longlong),
                ("ThisPeriodTotalUserTime", C.c_longlong), ("ThisPeriodTotalKernelTime", C.c_longlong),
                ("TotalPageFaultCount", DWORD), ("TotalProcesses", DWORD),
                ("ActiveProcesses", DWORD), ("TotalTerminatedProcesses", DWORD)]

P = C.POINTER
CreateAppContainerProfile = api(ue, "CreateAppContainerProfile", C.c_long,
    W.LPCWSTR, W.LPCWSTR, W.LPCWSTR, P(SID_ATTR), DWORD, P(LPVOID))
DeriveAppContainerSidFromAppContainerName = api(ue, "DeriveAppContainerSidFromAppContainerName", C.c_long,
    W.LPCWSTR, P(LPVOID))
ConvertSidToStringSid = api(adv, "ConvertSidToStringSidW", BOOL, LPVOID, P(W.LPWSTR))
CreateJobObject = api(k32, "CreateJobObjectW", HANDLE, P(SA), W.LPCWSTR)
SetInformationJobObject = api(k32, "SetInformationJobObject", BOOL, HANDLE, C.c_int, LPVOID, DWORD)
QueryInformationJobObject = api(k32, "QueryInformationJobObject", BOOL, HANDLE, C.c_int, LPVOID, DWORD, P(DWORD))
AssignProcessToJobObject = api(k32, "AssignProcessToJobObject", BOOL, HANDLE, HANDLE)
TerminateJobObject = api(k32, "TerminateJobObject", BOOL, HANDLE, W.UINT)
CloseHandle = api(k32, "CloseHandle", BOOL, HANDLE)
CreateFile = api(k32, "CreateFileW", HANDLE, W.LPCWSTR, DWORD, DWORD, P(SA), DWORD, DWORD, HANDLE)
InitializeProcThreadAttributeList = api(k32, "InitializeProcThreadAttributeList", BOOL, LPVOID, DWORD, DWORD, P(SIZE_T))
UpdateProcThreadAttribute = api(k32, "UpdateProcThreadAttribute", BOOL, LPVOID, DWORD, SIZE_T, LPVOID, SIZE_T, LPVOID, LPVOID)
DeleteProcThreadAttributeList = api(k32, "DeleteProcThreadAttributeList", None, LPVOID)
CreateProcess = api(k32, "CreateProcessW", BOOL, W.LPCWSTR, W.LPWSTR, P(SA), P(SA), BOOL, DWORD,
                    LPVOID, W.LPCWSTR, P(STARTUPINFOEX), P(PROCESS_INFORMATION))
ResumeThread = api(k32, "ResumeThread", DWORD, HANDLE)
WaitForSingleObject = api(k32, "WaitForSingleObject", DWORD, HANDLE, DWORD)
GetExitCodeProcess = api(k32, "GetExitCodeProcess", BOOL, HANDLE, P(DWORD))
TerminateProcess = api(k32, "TerminateProcess", BOOL, HANDLE, W.UINT)
OpenProcessToken = api(adv, "OpenProcessToken", BOOL, HANDLE, DWORD, P(HANDLE))
GetTokenInformation = api(adv, "GetTokenInformation", BOOL, HANDLE, C.c_int, LPVOID, DWORD, P(DWORD))
GetCurrentProcess = api(k32, "GetCurrentProcess", HANDLE)

req = json.loads(sys.stdin.buffer.read().decode("utf-8"))
run_dir = os.path.realpath(req["runDir"])
work = os.path.join(run_dir, "work")
runtime = req["runtime"]
limits = req["limits"]
sysroot = os.environ.get("SystemRoot") or r"C:\Windows"
icacls = os.path.join(sysroot, "System32", "icacls.exe")

def check(ok, what):
    if not ok:
        err = C.get_last_error()
        raise OSError(err, what + ": " + C.FormatError(err).strip())
    return ok

def acl(*args):
    r = subprocess.run([icacls, *args], stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                       stderr=subprocess.STDOUT, creationflags=NO_WINDOW, timeout=120)
    if r.returncode:
        raise RuntimeError("Could not set sandbox permissions: " + r.stdout.decode("utf-8", "replace").strip())

def sid_string(sid):
    out = W.LPWSTR()
    check(ConvertSidToStringSid(sid, P(W.LPWSTR)(C.addressof(out)) if False else C.byref(out)), "ConvertSidToStringSid")
    try:
        return out.value
    finally:
        api(k32, "LocalFree", LPVOID, LPVOID)(C.cast(out, LPVOID))

def current_user_sid():
    token = HANDLE()
    check(OpenProcessToken(GetCurrentProcess(), 0x0008, C.byref(token)), "OpenProcessToken")
    try:
        n = DWORD()
        GetTokenInformation(token, 1, None, 0, C.byref(n))
        buf = C.create_unicode_buffer(max(2, n.value // 2 + 2))
        check(GetTokenInformation(token, 1, C.cast(buf, LPVOID), C.sizeof(buf), C.byref(n)), "GetTokenInformation")
        return sid_string(C.cast(buf, P(SID_ATTR)).contents.Sid)
    finally:
        CloseHandle(token)

def ensure_runtime(sid):
    base = sys.base_prefix
    marker = os.path.join(runtime, ".limelabs-runtime.json")
    version = {"python": sys.version, "sid": sid, "layout": 1}
    try:
        with open(marker, "r", encoding="utf-8") as f:
            if json.load(f) == version and os.path.isfile(os.path.join(runtime, "python.exe")):
                return
    except (OSError, ValueError):
        pass
    parent = os.path.dirname(runtime)
    os.makedirs(parent, exist_ok=True)
    if os.path.exists(runtime):
        shutil.rmtree(runtime)
    os.makedirs(runtime)
    for name in os.listdir(base):
        src = os.path.join(base, name)
        if os.path.isfile(src) and (name.lower() in ("python.exe", "license.txt") or name.lower().endswith(".dll")):
            shutil.copy2(src, os.path.join(runtime, name))
    shutil.copytree(os.path.join(base, "DLLs"), os.path.join(runtime, "DLLs"))
    ignored = {"site-packages", "__pycache__", "test", "tests", "idlelib", "tkinter",
               "ensurepip", "venv", "turtledemo", "lib2to3"}
    shutil.copytree(os.path.join(base, "Lib"), os.path.join(runtime, "Lib"),
                    ignore=lambda d, names: [n for n in names if n in ignored or n.endswith(".pyc")])
    acl(runtime, "/grant", "*" + sid + ":(OI)(CI)(RX)", "/T", "/Q")
    with open(marker, "w", encoding="utf-8") as f:
        json.dump(version, f)


ConvertStringSecurityDescriptor = api(adv, "ConvertStringSecurityDescriptorToSecurityDescriptorW", BOOL,
    W.LPCWSTR, DWORD, P(LPVOID), P(DWORD))
CreateDirectory = api(k32, "CreateDirectoryW", BOOL, W.LPCWSTR, P(SA))
LocalFree = api(k32, "LocalFree", LPVOID, LPVOID)

def create_private_work(sid):
    # Create the folder with its permissions from the start.
    # Lowering an existing folder's integrity label with icacls can require admin rights.
    user = current_user_sid()
    base = "D:P(A;OICI;FA;;;" + user + ")(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)(A;OICI;0x1301bf;;;" + sid + ")"
    def create(sddl):
        sd = LPVOID()
        check(ConvertStringSecurityDescriptor(sddl, 1, C.byref(sd), None), "Create security descriptor")
        try:
            sa = SA(C.sizeof(SA), sd, False)
            return bool(CreateDirectory(work, C.byref(sa)))
        finally:
            LocalFree(sd)
    if create(base + "S:(ML;OICI;NW;;;LW)"):
        return
    first = C.get_last_error()
    if not create(base):
        check(False, "Create private working folder")
    # Setting the label through SetNamedSecurityInfo may work for the owner.
    label = LPVOID()
    check(ConvertStringSecurityDescriptor("S:(ML;OICI;NW;;;LW)", 1, C.byref(label), None), "Create integrity label")
    try:
        present = BOOL()
        defaulted = BOOL()
        sacl = LPVOID()
        check(api(adv, "GetSecurityDescriptorSacl", BOOL, LPVOID, P(BOOL), P(LPVOID), P(BOOL))(
            label, C.byref(present), C.byref(sacl), C.byref(defaulted)), "Read integrity label")
        rc = api(adv, "SetNamedSecurityInfoW", DWORD, W.LPWSTR, C.c_int, DWORD, LPVOID, LPVOID, LPVOID, LPVOID)(
            work, 1, 0x00000010, None, None, None, sacl)
        if rc:
            raise OSError(rc, "Could not label working folder low integrity (create error %s)." % first)
    finally:
        LocalFree(label)

def open_handle(path, write=False):
    sa = SA(C.sizeof(SA), None, True)
    access = 0x40000000 if write else 0x80000000
    h = CreateFile(path, access, 1 | 2 | 4, C.byref(sa), 2 if write else 3, 0x80, None)
    if not h or h == C.c_void_p(-1).value:
        check(False, "CreateFile")
    return h

def disk_usage():
    total = 0
    count = 0
    for root, dirs, files in os.walk(work, followlinks=False):
        count += len(dirs) + len(files)
        for name in files:
            try:
                total += os.path.getsize(os.path.join(root, name))
            except OSError:
                pass
        if count > 2000:
            break
    return total, count

def read_output(path):
    try:
        with open(path, "rb") as f:
            return f.read(limits["outputBytes"]).decode("utf-8", "replace")
    except OSError:
        return ""

def main():
    sidp = LPVOID()
    hr = CreateAppContainerProfile(APP_NAME, "LimeLabs Python Sandbox",
                                   "Isolated Python for LimeLabs bots", None, 0, C.byref(sidp))
    if hr != 0:
        if (hr & 0xFFFFFFFF) != 0x800700B7:
            raise RuntimeError("Could not create Windows AppContainer (0x%08X)." % (hr & 0xFFFFFFFF))
        hr = DeriveAppContainerSidFromAppContainerName(APP_NAME, C.byref(sidp))
        if hr != 0:
            raise RuntimeError("Could not open Windows AppContainer.")
    sid = sid_string(sidp)
    ensure_runtime(sid)

    create_private_work(sid)

    worker_name = "sandbox-os-check.py" if req.get("osCheck") is True else "sandbox-worker.py"
    with open(os.path.join(HERE, worker_name), "r", encoding="utf-8") as f:
        worker = f.read()
    stdin_path = os.path.join(run_dir, "stdin.json")
    stdout_path = os.path.join(run_dir, "stdout.txt")
    stderr_path = os.path.join(run_dir, "stderr.txt")
    with open(stdin_path, "w", encoding="utf-8") as f:
        json.dump({"worker": worker, "code": req["code"], "work": work}, f)

    # The trusted bootstrap and user code are passed through an inherited stdin handle.
    bootstrap = (
        "import sys,io,json;"
        "_p=json.loads(sys.stdin.buffer.read().decode('utf-8'));"
        "_w=_p.pop('worker');"
        "sys.stdin=io.TextIOWrapper(io.BytesIO(json.dumps(_p).encode('utf-8')),encoding='utf-8');"
        "exec(compile(_w,'<sandbox-worker>','exec'),{'__name__':'__main__'})"
    )
    exe = os.path.join(runtime, "python.exe")
    command = C.create_unicode_buffer(subprocess.list2cmdline([exe, "-I", "-S", "-B", "-X", "utf8", "-c", bootstrap]))

    env = {
        "SystemRoot": sysroot,
        "WINDIR": sysroot,
        "SystemDrive": os.path.splitdrive(sysroot)[0],
        "PATH": runtime + ";" + os.path.join(sysroot, "System32"),
        "TEMP": work,
        "TMP": work,
        "USERPROFILE": work,
    }
    # Windows AppContainer startup uses LOCALAPPDATA to locate its own profile.
    # Keep the container's location minimal; the Launcher retries below only if Windows requires it.
    def block(e):
        s = "".join(k + "=" + v + "\0" for k, v in sorted(e.items(), key=lambda kv: kv[0].upper())) + "\0"
        return C.create_unicode_buffer(s, len(s))

    job = None
    handles = []
    attrs = None
    pi = PROCESS_INFORMATION()
    started = time.monotonic()
    status = None
    isolation = {}
    try:
        job = check(CreateJobObject(None, None), "CreateJobObject")
        info = EXT_LIMIT()
        b = info.BasicLimitInformation
        b.LimitFlags = (0x00000002 | 0x00000008 | 0x00000100 | 0x00000200 |
                        0x00000400 | 0x00002000)
        b.PerProcessUserTimeLimit = int(limits["cpuSeconds"] * 10_000_000)
        b.ActiveProcessLimit = 1
        info.ProcessMemoryLimit = limits["memoryMB"] * 1024 * 1024
        info.JobMemoryLimit = limits["memoryMB"] * 1024 * 1024
        check(SetInformationJobObject(job, 9, C.byref(info), C.sizeof(info)), "Set job limits")
        ui = DWORD(0xFF)
        check(SetInformationJobObject(job, 4, C.byref(ui), C.sizeof(ui)), "Set UI limits")

        for path, write in ((stdin_path, False), (stdout_path, True), (stderr_path, True)):
            handles.append(open_handle(path, write))

        size = SIZE_T()
        InitializeProcThreadAttributeList(None, 3, 0, C.byref(size))
        attrs = C.create_string_buffer(size.value)
        check(InitializeProcThreadAttributeList(attrs, 3, 0, C.byref(size)), "Initialize process attributes")

        caps = SECURITY_CAPABILITIES(sidp, None, 0, 0)  # No internet, LAN or other capabilities.
        check(UpdateProcThreadAttribute(attrs, 0, 0x00020009, C.byref(caps), C.sizeof(caps), None, None), "Set AppContainer")
        inherited = (HANDLE * 3)(*handles)
        check(UpdateProcThreadAttribute(attrs, 0, 0x00020002, inherited, C.sizeof(inherited), None, None), "Limit inherited handles")
        jobs = (HANDLE * 1)(job)
        check(UpdateProcThreadAttribute(attrs, 0, 0x0002000D, jobs, C.sizeof(jobs), None, None), "Set process job")

        si = STARTUPINFOEX()
        si.StartupInfo.cb = C.sizeof(STARTUPINFOEX)
        si.StartupInfo.dwFlags = 0x00000100 | 0x00000001  # STARTF_USESTDHANDLES | STARTF_USESHOWWINDOW
        si.StartupInfo.wShowWindow = 0
        si.StartupInfo.hStdInput, si.StartupInfo.hStdOutput, si.StartupInfo.hStdError = handles
        si.lpAttributeList = C.cast(attrs, LPVOID)

        flags = 0x00000004 | 0x00000400 | 0x00080000 | NO_WINDOW
        envbuf = block(env)
        ok = CreateProcess(exe, command, None, None, True, flags, C.cast(envbuf, LPVOID), work, C.byref(si), C.byref(pi))
        if not ok:
            first = C.get_last_error()
            # Some Windows versions require LOCALAPPDATA while creating an AppContainer.
            # This is a path only; the AppContainer still cannot read the user's files.
            local = os.environ.get("LOCALAPPDATA")
            if not local:
                C.set_last_error(first)
                check(False, "Create AppContainer process")
            env["LOCALAPPDATA"] = local
            envbuf = block(env)
            ok = CreateProcess(exe, command, None, None, True, flags, C.cast(envbuf, LPVOID), work, C.byref(si), C.byref(pi))
            check(ok, "Create AppContainer process")

        for h in handles:
            CloseHandle(h)
        handles.clear()

        token = HANDLE()
        check(OpenProcessToken(pi.hProcess, 0x0008, C.byref(token)), "Check sandbox token")
        try:
            is_app = DWORD()
            n = DWORD()
            check(GetTokenInformation(token, 29, C.byref(is_app), C.sizeof(is_app), C.byref(n)), "Check AppContainer token")
            if not is_app.value:
                raise RuntimeError("Worker is not in an AppContainer; refusing to run.")
            buf = C.create_string_buffer(256)
            check(GetTokenInformation(token, 25, buf, 256, C.byref(n)), "Check integrity")
            integrity = sid_string(C.cast(buf, P(SID_ATTR)).contents.Sid)
            if not integrity.startswith("S-1-16-") or int(integrity.split("-")[-1]) > 4096:
                raise RuntimeError("Worker is not at low integrity; refusing to run.")
            isolation = {"appContainer": True, "networkCapabilities": 0, "integrity": "low", "jobObject": True}
        finally:
            CloseHandle(token)

        started = time.monotonic()
        check(ResumeThread(pi.hThread) != 0xFFFFFFFF, "Resume sandbox process")

        last_disk = 0
        while True:
            done = WaitForSingleObject(pi.hProcess, 50) == 0
            acc = ACCOUNTING()
            QueryInformationJobObject(job, 1, C.byref(acc), C.sizeof(acc), None)
            cpu = (acc.TotalUserTime + acc.TotalKernelTime) / 10_000_000
            now = time.monotonic()
            out_size = sum(os.path.getsize(p) for p in (stdout_path, stderr_path))
            if out_size > limits["outputBytes"]:
                status = "output_limit"
            elif cpu >= limits["cpuSeconds"]:
                status = "cpu_limit"
            elif not done and now - started >= limits["wallSeconds"]:
                status = "timeout"
            elif now - last_disk > 0.2 or done:
                last_disk = now
                used, count = disk_usage()
                if used > limits["diskBytes"] or count > 2000:
                    status = "disk_limit"
            if status:
                TerminateJobObject(job, 1)
                break
            if done:
                break

        WaitForSingleObject(pi.hProcess, 3000)
        code = DWORD()
        check(GetExitCodeProcess(pi.hProcess, C.byref(code)), "Get exit code")
        acc = ACCOUNTING()
        QueryInformationJobObject(job, 1, C.byref(acc), C.sizeof(acc), None)
        final = EXT_LIMIT()
        QueryInformationJobObject(job, 9, C.byref(final), C.sizeof(final), None)
        stdout, stderr = read_output(stdout_path), read_output(stderr_path)
        if status is None:
            if code.value == 0:
                status = "ok"
            elif "MemoryError" in stderr or code.value in (0xC0000017, 0xC000012D):
                status = "memory_limit"
            elif (acc.TotalUserTime / 10_000_000) >= limits["cpuSeconds"] - 0.2:
                status = "cpu_limit"
            elif "Sandbox blocked:" in stderr or "PermissionError" in stderr:
                status = "blocked"
            else:
                status = "error"
        return {"ok": status == "ok", "status": status, "exitCode": code.value,
                "stdout": stdout, "stderr": stderr, "isolation": isolation,
                "executionMs": round((time.monotonic() - started) * 1000),
                "cpuMs": round((acc.TotalUserTime + acc.TotalKernelTime) / 10000),
                "peakMemoryMB": round(final.PeakProcessMemoryUsed / 1024 / 1024, 1)}
    finally:
        if pi.hProcess:
            if WaitForSingleObject(pi.hProcess, 0) != 0:
                TerminateProcess(pi.hProcess, 1)
                WaitForSingleObject(pi.hProcess, 3000)
        if job:
            TerminateJobObject(job, 1)
            CloseHandle(job)
        if pi.hThread:
            CloseHandle(pi.hThread)
        if pi.hProcess:
            CloseHandle(pi.hProcess)
        for h in handles:
            CloseHandle(h)
        if attrs is not None:
            DeleteProcThreadAttributeList(attrs)

try:
    result = main()
except BaseException as e:
    result = {"ok": False, "status": "isolation_error", "exitCode": None,
              "stdout": "", "stderr": type(e).__name__ + ": " + str(e)}
sys.stdout.buffer.write(json.dumps(result, ensure_ascii=True).encode("utf-8"))
sys.stdout.buffer.flush()
