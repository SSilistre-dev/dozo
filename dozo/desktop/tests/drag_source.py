"""A small window at the top left of the screen that offers one file to drag, as a file manager
does (text/uri-list). Used by tests/linux_gate.py. Prints "ready" once it is on screen.

Usage: python3 tests/drag_source.py <file>
Needs python3-gi and gir1.2-gtk-3.0.
"""

import pathlib
import sys

import gi

gi.require_version("Gtk", "3.0")
from gi.repository import Gdk, GLib, Gtk  # noqa: E402

uri = pathlib.Path(sys.argv[1]).resolve().as_uri()
window = Gtk.Window(title="drag source")
window.set_default_size(120, 120)
window.move(0, 0)
window.set_keep_above(True)
box = Gtk.EventBox()
box.drag_source_set(Gdk.ModifierType.BUTTON1_MASK, [], Gdk.DragAction.COPY)
box.drag_source_add_uri_targets()
box.connect("drag-data-get", lambda _w, _c, data, _i, _t: data.set_uris([uri]))
window.add(box)
window.connect("destroy", Gtk.main_quit)
window.show_all()
GLib.timeout_add(500, lambda: print("ready", flush=True) and False)
Gtk.main()
