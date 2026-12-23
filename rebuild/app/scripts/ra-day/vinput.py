#!/usr/bin/env python3
"""S1208 RA: virtual pointer + US-layout virtual keyboard for a private headless sway.

Stdlib only. Speaks the Wayland wire protocol: binds wl_seat,
zwlr_virtual_pointer_manager_v1 and zwp_virtual_keyboard_manager_v1, uploads a
real US xkb keymap (so event.code matches event.key, unlike wtype's ad-hoc
keymap), then reads commands from a FIFO, one per line:

    move X Y | down [right] | up [right] | click X Y [right] | dbl X Y
    scroll NOTCHES | drag X1 Y1 X2 Y2
    type TEXT...          (literal text, rest of the line; \\n = Enter, \\t = Tab)
    key COMBO [COMBO...]  (e.g. ctrl+p  ctrl+shift+t  Escape  Down  Enter  alt+Left)
    delay MS              (between typed keys; default 30)
    hold MOD | release MOD  (shift, ctrl, alt or super, held across the commands between them:
                          a Ctrl+hover or a Ctrl+click; S1208 SZ)
    sleep MS

    vinput.py FIFO WIDTH HEIGHT KEYMAP.xkb

    mark PATH             (writes PATH once every command before it is delivered)

Refuses to run unless WAYLAND_DISPLAY is an absolute path under /tmp/grove-s1208-<round>-,
so it can never reach the user's own session.
"""
import array, os, select, socket, struct, sys, time

disp = os.environ.get("WAYLAND_DISPLAY", "")
if not disp.startswith("/tmp/grove-s1208-"):
    sys.exit("WAYLAND_DISPLAY must be the private socket path")
fifo, W, H, keymap_path = sys.argv[1], int(sys.argv[2]), int(sys.argv[3]), sys.argv[4]

s = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
s.connect(disp)

def string(v):
    b = v.encode() + b"\0"
    return struct.pack("<I", len(b)) + b + b"\0" * ((4 - len(b) % 4) % 4)

def send(obj, op, payload=b"", fds=None):
    msg = struct.pack("<II", obj, ((8 + len(payload)) << 16) | op) + payload
    if fds:
        s.sendmsg([msg], [(socket.SOL_SOCKET, socket.SCM_RIGHTS, array.array("i", fds))])
    else:
        s.sendall(msg)

buf = b""
def read_events(block=True):
    global buf
    out = []
    while True:
        r, _, _ = select.select([s], [], [], 1.0 if block else 0)
        if not r:
            return out
        chunk = s.recv(65536)
        if not chunk:
            sys.exit("compositor closed the connection")
        buf += chunk
        while len(buf) >= 8:
            obj, so = struct.unpack("<II", buf[:8])
            size = so >> 16
            if len(buf) < size:
                break
            out.append((obj, so & 0xFFFF, buf[8:size]))
            buf = buf[size:]
        block = False

send(1, 1, struct.pack("<I", 2))  # wl_display.get_registry -> 2
send(1, 0, struct.pack("<I", 3))  # wl_display.sync -> 3
globals_ = {}
done = False
while not done:
    for obj, op, data in read_events():
        if obj == 2 and op == 0:
            name, n = struct.unpack("<II", data[:8])
            globals_[data[8:8 + n - 1].decode()] = name
        elif obj == 3:
            done = True
        elif obj == 1 and op == 0:
            sys.exit(f"wayland error {data!r}")

def bind(iface, version, new_id):
    if iface not in globals_:
        sys.exit(f"missing {iface}")
    send(2, 0, struct.pack("<I", globals_[iface]) + string(iface) + struct.pack("<II", version, new_id))

SEAT, PMGR, KMGR, PTR, KBD = 4, 5, 6, 7, 8  # client ids must be allocated in order
bind("wl_seat", 1, SEAT)
bind("zwlr_virtual_pointer_manager_v1", 1, PMGR)
bind("zwp_virtual_keyboard_manager_v1", 1, KMGR)
send(PMGR, 0, struct.pack("<II", SEAT, PTR))
send(KMGR, 0, struct.pack("<II", SEAT, KBD))
send(1, 0, struct.pack("<I", 9))  # sync -> 9: surface any protocol error before the keymap
for obj, op, data in read_events():
    if obj == 1 and op == 0:
        sys.exit(f"wayland error {data!r}")
keymap = open(keymap_path, "rb").read() + b"\0"
fd = os.memfd_create("keymap")
os.write(fd, keymap)
send(KBD, 0, struct.pack("<II", 1, len(keymap)), fds=[fd])  # keymap(format xkb_v1, fd, size)
os.close(fd)

def ms():
    return int(time.monotonic() * 1000) & 0xFFFFFFFF

# --- pointer
def move(x, y):
    send(PTR, 1, struct.pack("<IIIII", ms(), int(float(x)), int(float(y)), W, H)); send(PTR, 4)

def button(down, btn=0x110):
    send(PTR, 2, struct.pack("<III", ms(), btn, 1 if down else 0)); send(PTR, 4)

def scroll(notches):
    send(PTR, 5, struct.pack("<I", 0))  # axis_source wheel
    send(PTR, 7, struct.pack("<IIii", ms(), 0, int(notches * 15 * 256), int(notches)))  # axis_discrete
    send(PTR, 4)

# --- keyboard (evdev codes, US layout)
CODES = {c: k for c, k in zip("1234567890", range(2, 12))}
CODES.update({c: k for c, k in zip("qwertyuiop", range(16, 26))})
CODES.update({c: k for c, k in zip("asdfghjkl", range(30, 39))})
CODES.update({c: k for c, k in zip("zxcvbnm", range(44, 51))})
CODES.update({"-": 12, "=": 13, "[": 26, "]": 27, ";": 39, "'": 40, "`": 41, "\\": 43, ",": 51, ".": 52, "/": 53, " ": 57, "\n": 28, "\t": 15})
SHIFTED = dict(zip('!@#$%^&*()_+{}:"~|<>?', '1234567890-=[];\'`\\,./'))
NAMED = {"escape": 1, "backspace": 14, "tab": 15, "enter": 28, "return": 28, "space": 57, "up": 103, "down": 108, "left": 105, "right": 106,
         "home": 102, "end": 107, "pageup": 104, "pagedown": 109, "delete": 111, "insert": 110,
         **{f"f{i}": 58 + i for i in range(1, 11)}, "f11": 87, "f12": 88}
MODS = {"shift": (42, 1), "ctrl": (29, 4), "alt": (56, 8), "super": (125, 64)}
mask = 0
delay = 0.03

def key(code, down):
    send(KBD, 1, struct.pack("<III", ms(), code, 1 if down else 0))

def set_mods(m):
    global mask
    mask = m
    send(KBD, 2, struct.pack("<IIII", m, 0, 0, 0))

def tap(code, mods=()):
    mods = [m for m in mods if not mask & MODS[m][1]]  # one already held (`hold`) stays held
    for m in mods:
        key(MODS[m][0], True); set_mods(mask | MODS[m][1])
    key(code, True); time.sleep(0.008); key(code, False)
    for m in reversed(mods):
        key(MODS[m][0], False); set_mods(mask & ~MODS[m][1])

def char(c):
    if c in CODES:
        tap(CODES[c])
    elif c.lower() in CODES and c.isalpha():
        tap(CODES[c.lower()], ("shift",))
    elif c in SHIFTED:
        tap(CODES[SHIFTED[c]], ("shift",))
    else:
        print(f"cannot type {c!r}", flush=True)

def combo(spec):
    parts = spec.split("+")
    mods, k = parts[:-1], parts[-1]
    code = NAMED.get(k.lower()) or CODES.get(k.lower())
    if code is None:
        print(f"unknown key {spec!r}", flush=True); return
    tap(code, tuple(m.lower() for m in mods))

if not os.path.exists(fifo):
    os.mkfifo(fifo)
print("ready", flush=True)
while True:
    with open(fifo) as f:
        for line in f:
            line = line.rstrip("\n")
            cmd, _, rest = line.partition(" ")
            p = rest.split()
            btn = 0x111 if p and p[-1] == "right" else 0x110
            if cmd == "move":
                move(p[0], p[1])
            elif cmd == "down":
                button(True, btn)
            elif cmd == "up":
                button(False, btn)
            elif cmd == "click":
                move(p[0], p[1]); time.sleep(0.03); button(True, btn); time.sleep(0.03); button(False, btn)
            elif cmd == "dbl":
                move(p[0], p[1]); time.sleep(0.03)
                for _ in range(2):
                    button(True); time.sleep(0.02); button(False); time.sleep(0.05)
            elif cmd == "scroll":
                scroll(float(p[0]))
            elif cmd == "drag":
                x1, y1, x2, y2 = map(float, p[:4])
                move(x1, y1); time.sleep(0.05); button(True); time.sleep(0.05)
                for i in range(1, 16):
                    move(x1 + (x2 - x1) * i / 15, y1 + (y2 - y1) * i / 15); time.sleep(0.02)
                time.sleep(0.05); button(False)
            elif cmd == "type":
                for c in rest.replace("\\n", "\n").replace("\\t", "\t"):
                    char(c); time.sleep(delay)
            elif cmd == "key":
                for spec in p:
                    combo(spec); time.sleep(delay)
            elif cmd in ("hold", "release") and p and p[0].lower() in MODS:
                code, bit = MODS[p[0].lower()]
                key(code, cmd == "hold"); set_mods(mask | bit if cmd == "hold" else mask & ~bit)
            elif cmd == "delay":
                delay = int(p[0]) / 1000
            elif cmd == "sleep":
                time.sleep(int(p[0]) / 1000)
            elif cmd == "mark":
                read_events(block=False)
                open(rest, "w").close()
            read_events(block=False)
