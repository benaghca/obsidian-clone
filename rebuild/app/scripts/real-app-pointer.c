// A pointer for the private headless sway of the real-app scripts: the headless backend has no
// input devices, so its seat has no pointer and windows get no pointer events. This adds one with
// the wlr virtual-pointer protocol, inside that session only (WAYLAND_DISPLAY must be its socket),
// and moves and clicks it from stdin:
//   move X Y   (layout pixels; the extent is argv's W H)
//   down / up  (the left button)
// Built by real-app-links.sh with the system's wayland-scanner and libwayland-client.
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#include <wayland-client.h>
#include "wlr-virtual-pointer-unstable-v1-client-protocol.h"

static struct wl_seat *seat;
static struct zwlr_virtual_pointer_manager_v1 *manager;

static void global(void *data, struct wl_registry *registry, uint32_t name, const char *iface, uint32_t version) {
  (void)data; (void)version;
  if (!strcmp(iface, wl_seat_interface.name) && !seat) seat = wl_registry_bind(registry, name, &wl_seat_interface, 1);
  else if (!strcmp(iface, zwlr_virtual_pointer_manager_v1_interface.name)) manager = wl_registry_bind(registry, name, &zwlr_virtual_pointer_manager_v1_interface, 1);
}
static void global_remove(void *data, struct wl_registry *registry, uint32_t name) { (void)data; (void)registry; (void)name; }
static const struct wl_registry_listener listener = { global, global_remove };

static uint32_t now(void) {
  struct timespec t;
  clock_gettime(CLOCK_MONOTONIC, &t);
  return (uint32_t)(t.tv_sec * 1000 + t.tv_nsec / 1000000);
}

int main(int argc, char **argv) {
  if (argc != 3) { fprintf(stderr, "usage: %s WIDTH HEIGHT < commands\n", argv[0]); return 2; }
  uint32_t width = (uint32_t)atoi(argv[1]), height = (uint32_t)atoi(argv[2]);
  struct wl_display *display = wl_display_connect(NULL);
  if (!display) { fprintf(stderr, "no Wayland display\n"); return 1; }
  struct wl_registry *registry = wl_display_get_registry(display);
  wl_registry_add_listener(registry, &listener, NULL);
  wl_display_roundtrip(display);
  if (!seat || !manager) { fprintf(stderr, "no seat or no virtual pointer manager\n"); return 1; }
  struct zwlr_virtual_pointer_v1 *pointer = zwlr_virtual_pointer_manager_v1_create_virtual_pointer(manager, seat);
  wl_display_roundtrip(display);
  printf("ready\n");
  fflush(stdout);
  char line[128];
  unsigned x, y;
  while (fgets(line, sizeof line, stdin)) {
    if (sscanf(line, "move %u %u", &x, &y) == 2) zwlr_virtual_pointer_v1_motion_absolute(pointer, now(), x, y, width, height);
    else if (!strncmp(line, "down", 4)) zwlr_virtual_pointer_v1_button(pointer, now(), 0x110 /* BTN_LEFT */, WL_POINTER_BUTTON_STATE_PRESSED);
    else if (!strncmp(line, "up", 2)) zwlr_virtual_pointer_v1_button(pointer, now(), 0x110, WL_POINTER_BUTTON_STATE_RELEASED);
    else continue;
    zwlr_virtual_pointer_v1_frame(pointer);
    wl_display_roundtrip(display);
    printf("%s", line);
    fflush(stdout);
  }
  zwlr_virtual_pointer_v1_destroy(pointer);
  wl_display_roundtrip(display);
  wl_display_disconnect(display);
  return 0;
}
