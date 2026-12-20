"""Ask the X11 window manager (EWMH) to put a window into fullscreen: x11fs.py <window-id-hex> [add|remove|toggle]"""
import ctypes, sys
x = ctypes.cdll.LoadLibrary("libX11.so.6")
x.XOpenDisplay.restype = ctypes.c_void_p
x.XOpenDisplay.argtypes = [ctypes.c_char_p]
x.XInternAtom.restype = ctypes.c_ulong
x.XInternAtom.argtypes = [ctypes.c_void_p, ctypes.c_char_p, ctypes.c_int]
x.XDefaultRootWindow.restype = ctypes.c_ulong
x.XDefaultRootWindow.argtypes = [ctypes.c_void_p]

class XClientMessageEvent(ctypes.Structure):
    _fields_ = [("type", ctypes.c_int), ("serial", ctypes.c_ulong), ("send_event", ctypes.c_int),
                ("display", ctypes.c_void_p), ("window", ctypes.c_ulong), ("message_type", ctypes.c_ulong),
                ("format", ctypes.c_int), ("l", ctypes.c_long * 5)]
class XEvent(ctypes.Union):
    _fields_ = [("xclient", XClientMessageEvent), ("pad", ctypes.c_long * 24)]
x.XSendEvent.argtypes = [ctypes.c_void_p, ctypes.c_ulong, ctypes.c_int, ctypes.c_long, ctypes.POINTER(XEvent)]
x.XFlush.argtypes = [ctypes.c_void_p]
x.XCloseDisplay.argtypes = [ctypes.c_void_p]

win = int(sys.argv[1], 16)
action = {"remove": 0, "add": 1, "toggle": 2}[sys.argv[2] if len(sys.argv) > 2 else "add"]
d = x.XOpenDisplay(None)
if not d:
    sys.exit("cannot open X display")
ev = XEvent()
ev.xclient.type = 33  # ClientMessage
ev.xclient.send_event = 1
ev.xclient.display = d
ev.xclient.window = win
ev.xclient.message_type = x.XInternAtom(d, b"_NET_WM_STATE", 0)
ev.xclient.format = 32
ev.xclient.l[0] = action
ev.xclient.l[1] = x.XInternAtom(d, b"_NET_WM_STATE_FULLSCREEN", 0)
ev.xclient.l[2] = 0
ev.xclient.l[3] = 1  # source: application
mask = (1 << 19) | (1 << 20)  # SubstructureNotify | SubstructureRedirect
x.XSendEvent(d, x.XDefaultRootWindow(d), 0, mask, ctypes.byref(ev))
x.XFlush(d)
x.XCloseDisplay(d)
